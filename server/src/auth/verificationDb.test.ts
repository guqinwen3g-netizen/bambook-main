import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createDbVerificationStore } from './verificationDb';
import { createVerificationStore } from './verification';

type StoredRow = {
  id: string;
  email: string;
  purpose: string;
  codeHash: string;
  issuedAt: Date;
  expiresAt: Date;
  attempts: number;
  consumedAt: Date | null;
};

/** 忠实模拟 UserVerificationCode 表的 @@unique([email, purpose]) 约束（重发即覆盖同行）。 */
function makeMockPrisma(initialRows: StoredRow[] = []) {
  const rows = new Map<string, StoredRow>();
  for (const r of initialRows) rows.set(`${r.email}|${r.purpose}`, r);

  return {
    rows,
    userVerificationCode: {
      async findUnique({ where: { email_purpose } }: any) {
        return rows.get(`${email_purpose.email}|${email_purpose.purpose}`) ?? null;
      },
      async count({ where }: any) {
        let n = 0;
        for (const r of rows.values()) {
          if (r.email === where.email && r.purpose === where.purpose && r.issuedAt >= where.issuedAt.gte) n += 1;
        }
        return n;
      },
      async upsert({ where: { email_purpose }, create, update }: any) {
        const key = `${email_purpose.email}|${email_purpose.purpose}`;
        const existing = rows.get(key);
        if (existing) {
          const next: StoredRow = { ...existing, ...update };
          rows.set(key, next);
          return next;
        }
        const created: StoredRow = {
          id: create.id,
          email: create.email,
          purpose: create.purpose,
          codeHash: create.codeHash,
          issuedAt: create.issuedAt ?? new Date(),
          expiresAt: create.expiresAt,
          attempts: 0,
          consumedAt: null,
        };
        rows.set(key, created);
        return created;
      },
      async update({ where: { id }, data }: any) {
        for (const [k, r] of rows.entries()) {
          if (r.id === id) {
            const next = { ...r, attempts: r.attempts + (data.attempts?.increment ?? 0) };
            rows.set(k, next);
            return next;
          }
        }
        throw new Error('not found');
      },
      async updateMany({ where, data }: any) {
        let count = 0;
        for (const [k, r] of Array.from(rows.entries())) {
          if (where.id !== undefined && r.id !== where.id) continue;
          if (where.email !== undefined && r.email !== where.email) continue;
          if (where.purpose !== undefined && r.purpose !== where.purpose) continue;
          if (where.codeHash !== undefined && r.codeHash !== where.codeHash) continue;
          if (where.consumedAt === null && r.consumedAt !== null) continue;
          if (where.expiresAt?.gte && r.expiresAt.getTime() < where.expiresAt.gte.getTime()) continue;
          if (where.expiresAt?.lt && !(r.expiresAt.getTime() < where.expiresAt.lt.getTime())) continue;
          if (where.attempts?.lt !== undefined && !(r.attempts < where.attempts.lt)) continue;
          if (where.attempts?.lte !== undefined && !(r.attempts <= where.attempts.lte)) continue;
          if (where.attempts?.gte !== undefined && !(r.attempts >= where.attempts.gte)) continue;
          const next: StoredRow = {
            ...r,
            attempts: r.attempts + (data.attempts?.increment ?? 0),
          };
          rows.set(k, next);
          count += 1;
        }
        return { count };
      },
      async delete({ where: { id } }: any) {
        for (const [k, r] of rows.entries()) {
          if (r.id === id) {
            rows.delete(k);
            return r;
          }
        }
        throw new Error('not found');
      },
      async deleteMany({ where }: any) {
        let count = 0;
        for (const [k, r] of Array.from(rows.entries())) {
          if (where.id !== undefined && r.id !== where.id) continue;
          if (where.email !== undefined && r.email !== where.email) continue;
          if (where.purpose !== undefined && r.purpose !== where.purpose) continue;
          if (where.codeHash !== undefined && r.codeHash !== where.codeHash) continue;
          if (where.consumedAt === null && r.consumedAt !== null) continue;
          if (where.expiresAt?.gte && r.expiresAt.getTime() < where.expiresAt.gte.getTime()) continue;
          if (where.expiresAt?.lt && !(r.expiresAt.getTime() < where.expiresAt.lt.getTime())) continue;
          if (where.attempts?.lt !== undefined && !(r.attempts < where.attempts.lt)) continue;
          if (where.attempts?.lte !== undefined && !(r.attempts <= where.attempts.lte)) continue;
          if (where.attempts?.gte !== undefined && !(r.attempts >= where.attempts.gte)) continue;
          rows.delete(k);
          count += 1;
        }
        return { count };
      },
    },
  };
}

describe('createDbVerificationStore 小时发送上限与防绕过', () => {
  it('即使 DB @@unique([email, purpose]) 覆盖同一行，仍严格执行每小时最多 5 次发送上限', async () => {
    let now = 1_700_000_000_000;
    const prisma = makeMockPrisma();
    const store = createDbVerificationStore({
      prisma: prisma as any,
      cooldownMs: 60_000,
      maxPerHour: 5,
      now: () => now,
    });

    for (let i = 0; i < 5; i += 1) {
      const res = await store.issueCode('User@Example.com', 'register');
      expect(res.ok).toBe(true);
      // 库里始终只有 1 行（被 upsert 覆盖）
      expect(prisma.rows.size).toBe(1);
      now += 61_000;
    }

    // 第 6 次必须触发 RATE_LIMITED
    const sixth = await store.issueCode('user@example.com', 'register');
    expect(sixth.ok).toBe(false);
    if (!sixth.ok) {
      expect(sixth.error).toBe('RATE_LIMITED');
      expect(sixth.retryAfterMs).toBeGreaterThan(0);
      expect(sixth.retryAfterMs).toBeLessThanOrEqual(60 * 60 * 1000);
    }

    // 同邮箱不同用途互不干扰
    const resetRes = await store.issueCode('user@example.com', 'reset_password');
    expect(resetRes.ok).toBe(true);

    // 超过首次发送 1 小时后，窗口滑出并恢复放行
    now = 1_700_000_000_000 + 60 * 60 * 1000 + 1_000;
    const seventh = await store.issueCode('user@example.com', 'register');
    expect(seventh.ok).toBe(true);
  });

  it('核销删除行或 5 次错码删行后，无法绕过冷却时间与小时上限', async () => {
    let now = 1_700_000_000_000;
    const prisma = makeMockPrisma();
    const store = createDbVerificationStore({
      prisma: prisma as any,
      cooldownMs: 60_000,
      maxPerHour: 2,
      maxAttempts: 2,
      now: () => now,
    });

    const first = await store.issueCode('attack@example.com', 'reset_password');
    expect(first.ok).toBe(true);
    // 故意输错 2 次使 DB 行被惰性删除
    await store.verifyCode('attack@example.com', '000000', 'reset_password');
    await store.verifyCode('attack@example.com', '000000', 'reset_password');
    const exhausted = await store.verifyCode('attack@example.com', '000000', 'reset_password');
    expect(exhausted.ok).toBe(false);
    expect(prisma.rows.size).toBe(0);

    // 冷却期内即使 DB 行已被删，依然返回 COOLDOWN
    now += 10_000;
    const duringCooldown = await store.issueCode('attack@example.com', 'reset_password');
    expect(duringCooldown.ok).toBe(false);
    if (!duringCooldown.ok) expect(duringCooldown.error).toBe('COOLDOWN');

    // 冷却过后发第 2 次并正常核销删行
    now += 60_000;
    const second = await store.issueCode('attack@example.com', 'reset_password');
    expect(second.ok).toBe(true);
    if (second.ok) {
      const verified = await store.verifyCode('attack@example.com', second.code, 'reset_password');
      expect(verified.ok).toBe(true);
    }

    // 冷却过后再发第 3 次：虽然库已空，小时上限（2 次）仍拦截
    now += 61_000;
    const third = await store.issueCode('attack@example.com', 'reset_password');
    expect(third.ok).toBe(false);
    if (!third.ok) expect(third.error).toBe('RATE_LIMITED');
  });

  it('重启后新建实例读取到库内近期行，仍计入冷却与小时窗口', async () => {
    let now = 1_700_000_000_000;
    const prisma = makeMockPrisma([
      {
        id: 'vcode__existing',
        email: 'reboot@example.com',
        purpose: 'register',
        codeHash: 'hash',
        issuedAt: new Date(now - 120_000), // 2 分钟前已发过 1 次
        expiresAt: new Date(now + 480_000),
        attempts: 0,
        consumedAt: null,
      },
    ]);

    const restarted = createDbVerificationStore({
      prisma: prisma as any,
      cooldownMs: 60_000,
      maxPerHour: 2,
      now: () => now,
    });
    // 重启前已有 1 次，重启后仅允许再发 1 次即达上限 2
    expect((await restarted.issueCode('reboot@example.com', 'register')).ok).toBe(true);
    now += 61_000;
    const blocked = await restarted.issueCode('reboot@example.com', 'register');
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error).toBe('RATE_LIMITED');
  });

  it('有界内存跟踪 maxTrackedKeys 防大量邮箱键泄漏，且不再执行冗余 count 查询', async () => {
    const now = 1_700_000_000_000;
    const prisma = makeMockPrisma();
    let countCalls = 0;
    const origCount = prisma.userVerificationCode.count;
    prisma.userVerificationCode.count = async (args: any) => {
      countCalls += 1;
      return origCount(args);
    };
    const store = createDbVerificationStore({
      prisma: prisma as any,
      maxTrackedKeys: 3,
      now: () => now,
    });
    for (let i = 0; i < 6; i += 1) {
      const r = await store.issueCode(`u${i}@example.com`, 'register');
      expect(r.ok).toBe(true);
    }
    expect(countCalls).toBe(0);
  });

  it('并发核销同一验证码时通过原子 deleteMany(count===1) 仅放行 1 次，阻断 TOCTOU 重放', async () => {
    const now = 1_700_000_000_000;
    const prisma = makeMockPrisma();
    const store = createDbVerificationStore({
      prisma: prisma as any,
      now: () => now,
    });

    const issued = await store.issueCode('race@example.com', 'register');
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    // 构造并发屏障：保证两次 verifyCode 同时通过 findUnique 读取到同一活跃行，再进入原子 deleteMany
    const origFindUnique = prisma.userVerificationCode.findUnique;
    let arrived = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    prisma.userVerificationCode.findUnique = async (args: any) => {
      const row = await origFindUnique(args);
      arrived += 1;
      if (arrived === 2) release();
      await gate;
      return row ? { ...row } : null;
    };

    const [r1, r2] = await Promise.all([
      store.verifyCode('race@example.com', issued.code, 'register'),
      store.verifyCode('race@example.com', issued.code, 'register'),
    ]);

    const okCount = [r1, r2].filter((r) => r.ok).length;
    const failResults = [r1, r2].filter((r) => !r.ok);
    expect(okCount).toBe(1);
    expect(failResults).toHaveLength(1);
    if (!failResults[0].ok) {
      expect(failResults[0].error).toBe('CODE_NOT_FOUND');
    }
    expect(prisma.rows.size).toBe(0);
  });

  it('核销窗口内若验证码被重发覆盖（codeHash 变化），旧码 deleteMany 命中 0 行且不误删新码', async () => {
    let now = 1_700_000_000_000;
    const prisma = makeMockPrisma();
    const store = createDbVerificationStore({
      prisma: prisma as any,
      cooldownMs: 1_000,
      now: () => now,
    });

    const first = await store.issueCode('reissue@example.com', 'reset_password');
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    // 在旧码 findUnique 之后、deleteMany 之前插入重发覆盖
    const origFindUnique = prisma.userVerificationCode.findUnique;
    let secondCode = '';
    let injected = false;
    prisma.userVerificationCode.findUnique = async (args: any) => {
      const row = await origFindUnique(args);
      if (!injected && row) {
        injected = true;
        const snapshot = { ...row };
        now += 2_000;
        const reissued = await store.issueCode('reissue@example.com', 'reset_password');
        if (reissued.ok) secondCode = reissued.code;
        return snapshot;
      }
      return row;
    };

    const staleVerify = await store.verifyCode('reissue@example.com', first.code, 'reset_password');
    expect(staleVerify.ok).toBe(false);
    // 新码未被旧码误删，仍可正常核销一次
    expect(secondCode).toMatch(/^\d{6}$/);
    const freshVerify = await store.verifyCode('reissue@example.com', secondCode, 'reset_password');
    expect(freshVerify.ok).toBe(true);
  });

  it('兼容未实现 deleteMany 的旧 mock Prisma，双并发同样仅放行 1 次', async () => {
    const now = 1_700_000_000_000;
    const prisma = makeMockPrisma();
    delete (prisma.userVerificationCode as any).deleteMany;
    const store = createDbVerificationStore({
      prisma: prisma as any,
      now: () => now,
    });

    const issued = await store.issueCode('legacy-mock@example.com', 'register');
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    const origFindUnique = prisma.userVerificationCode.findUnique;
    let arrived = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    prisma.userVerificationCode.findUnique = async (args: any) => {
      const row = await origFindUnique(args);
      arrived += 1;
      if (arrived === 2) release();
      await gate;
      return row ? { ...row } : null;
    };

    const [r1, r2] = await Promise.all([
      store.verifyCode('legacy-mock@example.com', issued.code, 'register'),
      store.verifyCode('legacy-mock@example.com', issued.code, 'register'),
    ]);
    expect([r1, r2].filter((r) => r.ok)).toHaveLength(1);
  });

  it('10 路并发错猜时通过原子 updateMany 占位最多允许 5 次尝试，阻断并发绕过上限', async () => {
    const now = 1_700_000_000_000;
    const prisma = makeMockPrisma();
    const store = createDbVerificationStore({
      prisma: prisma as any,
      maxAttempts: 5,
      now: () => now,
    });

    const issued = await store.issueCode('burst@example.com', 'register');
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    // 屏障保证 10 路并发全部在 findUnique 时读到 attempts=0，再同时冲击原子占位 updateMany
    const origFindUnique = prisma.userVerificationCode.findUnique;
    let arrived = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    prisma.userVerificationCode.findUnique = async (args: any) => {
      const row = await origFindUnique(args);
      if (arrived < 10) {
        arrived += 1;
        if (arrived === 10) release();
        await gate;
      }
      return row ? { ...row } : null;
    };

    const wrongCode = issued.code === '000000' ? '111111' : '000000';
    const results = await Promise.all(
      Array.from({ length: 10 }, () => store.verifyCode('burst@example.com', wrongCode, 'register')),
    );

    const mismatch = results.filter((r) => !r.ok && r.error === 'CODE_MISMATCH');
    const tooMany = results.filter((r) => !r.ok && r.error === 'TOO_MANY_ATTEMPTS');
    expect(mismatch).toHaveLength(5);
    expect(tooMany).toHaveLength(5);
    // 库中 attempts 严格止步于 5，不会因并发超额累加
    const stored = prisma.rows.get('burst@example.com|register');
    expect(stored?.attempts).toBe(5);
    // 即使此后提交正确码也已被上限拦截，并触发惰性清理
    const afterExhausted = await store.verifyCode('burst@example.com', issued.code, 'register');
    expect(afterExhausted.ok).toBe(false);
    if (!afterExhausted.ok) expect(afterExhausted.error).toBe('TOO_MANY_ATTEMPTS');
    expect(prisma.rows.size).toBe(0);
  });

  it('前 4 次错猜后，合法第 5 次输入正确码仍可通过 attempts <= maxAttempts 原子消费', async () => {
    const now = 1_700_000_000_000;
    const prisma = makeMockPrisma();
    const store = createDbVerificationStore({
      prisma: prisma as any,
      maxAttempts: 5,
      now: () => now,
    });

    const issued = await store.issueCode('fifth@example.com', 'reset_password');
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    const wrongCode = issued.code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i += 1) {
      const r = await store.verifyCode('fifth@example.com', wrongCode, 'reset_password');
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toBe('CODE_MISMATCH');
    }

    const fifth = await store.verifyCode('fifth@example.com', issued.code, 'reset_password');
    expect(fifth.ok).toBe(true);
    expect(prisma.rows.size).toBe(0);
  });

  it('并发突刺中第 5 个名额为正确码时，溢出并发分支不误删行，正确码照常核销且总尝试不超 5 次', async () => {
    const now = 1_700_000_000_000;
    const prisma = makeMockPrisma();
    const store = createDbVerificationStore({
      prisma: prisma as any,
      maxAttempts: 5,
      now: () => now,
    });

    const issued = await store.issueCode('fifth-race@example.com', 'register');
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    const origFindUnique = prisma.userVerificationCode.findUnique;
    let arrived = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    prisma.userVerificationCode.findUnique = async (args: any) => {
      const row = await origFindUnique(args);
      if (arrived < 10) {
        arrived += 1;
        if (arrived === 10) release();
        await gate;
      }
      return row ? { ...row } : null;
    };

    const wrongCode = issued.code === '000000' ? '111111' : '000000';
    // 前 4 个错码 + 第 5 个正确码 + 后 5 个错码同时冲击
    const inputs = [
      wrongCode, wrongCode, wrongCode, wrongCode,
      issued.code,
      wrongCode, wrongCode, wrongCode, wrongCode, wrongCode,
    ];
    const results = await Promise.all(
      inputs.map((c) => store.verifyCode('fifth-race@example.com', c, 'register')),
    );

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.error === 'CODE_MISMATCH')).toHaveLength(4);
    expect(results.filter((r) => !r.ok && (r.error === 'TOO_MANY_ATTEMPTS' || r.error === 'CODE_NOT_FOUND'))).toHaveLength(5);
    expect(prisma.rows.size).toBe(0);
  });

  it('兼容未实现 updateMany 的旧 mock Prisma，10 路并发错猜同样最多允许 5 次尝试', async () => {
    const now = 1_700_000_000_000;
    const prisma = makeMockPrisma();
    delete (prisma.userVerificationCode as any).updateMany;
    const store = createDbVerificationStore({
      prisma: prisma as any,
      maxAttempts: 5,
      now: () => now,
    });

    const issued = await store.issueCode('legacy-burst@example.com', 'register');
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    const origFindUnique = prisma.userVerificationCode.findUnique;
    let arrived = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    prisma.userVerificationCode.findUnique = async (args: any) => {
      const row = await origFindUnique(args);
      if (arrived < 10) {
        arrived += 1;
        if (arrived === 10) release();
        await gate;
      }
      return row ? { ...row } : null;
    };

    const wrongCode = issued.code === '000000' ? '111111' : '000000';
    const results = await Promise.all(
      Array.from({ length: 10 }, () => store.verifyCode('legacy-burst@example.com', wrongCode, 'register')),
    );

    expect(results.filter((r) => !r.ok && r.error === 'CODE_MISMATCH')).toHaveLength(5);
    expect(results.filter((r) => !r.ok && r.error === 'TOO_MANY_ATTEMPTS')).toHaveLength(5);
  });

  it('P2-7 内存版与落库版均使用 crypto.randomInt 生成验证码，内存版使用 crypto.timingSafeEqual 比较哈希', async () => {
    const randomIntSpy = vi.spyOn(crypto, 'randomInt');
    const timingSafeSpy = vi.spyOn(crypto, 'timingSafeEqual');
    try {
      const mem = createVerificationStore();
      const memIssued = await mem.issueCode('timing@example.com', 'register');
      expect(memIssued.ok).toBe(true);
      expect(randomIntSpy).toHaveBeenCalledWith(0, 1_000_000);
      if (!memIssued.ok) return;

      const mismatch = await mem.verifyCode('timing@example.com', memIssued.code === '000000' ? '111111' : '000000', 'register');
      expect(mismatch).toMatchObject({ ok: false, error: 'CODE_MISMATCH' });
      expect(timingSafeSpy).toHaveBeenCalledTimes(1);

      const ok = await mem.verifyCode('timing@example.com', memIssued.code, 'register');
      expect(ok).toEqual({ ok: true });
      expect(timingSafeSpy).toHaveBeenCalledTimes(2);

      randomIntSpy.mockClear();
      const dbStore = createDbVerificationStore({ prisma: makeMockPrisma() as any });
      const dbIssued = await dbStore.issueCode('db-rand@example.com', 'register');
      expect(dbIssued.ok).toBe(true);
      expect(randomIntSpy).toHaveBeenCalledWith(0, 1_000_000);
    } finally {
      randomIntSpy.mockRestore();
      timingSafeSpy.mockRestore();
    }
  });
});
