import { describe, expect, it } from 'vitest';
import { createDbVerificationStore } from './verificationDb';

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
      async delete({ where: { id } }: any) {
        for (const [k, r] of rows.entries()) {
          if (r.id === id) {
            rows.delete(k);
            return r;
          }
        }
        throw new Error('not found');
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
});
