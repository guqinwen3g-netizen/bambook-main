import { describe, expect, it, vi } from 'vitest';
import { createAccountStatusGuard, invalidateAccountStatusCache } from '../auth/accountStatusGuard';
import { createPublicEntryHostGuard } from '../auth/publicEntryHostGuard';
import { createAuthService } from '../auth/service';
import { createLoginRateLimiter } from '../auth/loginRateLimiter';
import { createPermissionService } from '../auth/permissionService';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { createDbVerificationStore } from '../auth/verificationDb';
import { saveCompanyAccountAssignment } from '../admin/companyAccountAssignment';
import { resolveLlmProviderChain } from '../ai/llmProviders';
import { getMistAssistantStatus } from '../mist/assistant';
import { Semaphore } from '../ai/runtime';
import { attachPrismaSlowQueryLogger } from '../lib/requestTiming';
import { logger } from '../lib/logger';
import { installEntityRefPurge } from '../entities/entityRefPurgeMiddleware';
import { synthesizeTtsSpeech } from '../ai/tts';

function mockRes() {
  const res: any = {
    statusCode: 200,
    headers: new Map<string, string>(),
    body: undefined as any,
    clearedCookie: false,
    set(k: string, v: string) { res.headers.set(k.toLowerCase(), v); return res; },
    setHeader(k: string, v: string) { res.headers.set(k.toLowerCase(), v); return res; },
    clearCookie() { res.clearedCookie = true; return res; },
    status(code: number) { res.statusCode = code; return res; },
    json(payload: any) { res.body = payload; return res; },
  };
  return res;
}

describe('Wave O2 后端双进程缓存、跨入口隔离、权限与基础设施回归防护', () => {
  it('O2 P0-1: accountStatusGuard 命中陈旧缓存即将踢下线时回查 DB 最新态，避免双进程改密后误删新 Cookie', async () => {
    const auth = createAuthService();
    const userId = 'usr-o2-dual-proc';
    invalidateAccountStatusCache(userId);
    let currentCredVer = 'v1';
    const findUnique = vi.fn(async () => ({
      status: 'active',
      deletedAt: null,
      metadata: { credentialVersion: currentCredVer },
    }));
    const prisma: any = { userAccount: { findUnique } };
    const guard = createAccountStatusGuard(prisma);

    // 第 1 次：v1 令牌命中 DB 并写入 30s 缓存
    const tokV1 = auth.signToken({ userId, role: 'sales' as any, roles: ['sales'], permissions: [], credentialVersion: 'v1' });
    const next1 = vi.fn();
    await guard({ originalUrl: '/api/mist/workspaces', method: 'GET', headers: { authorization: `Bearer ${tokV1}` }, cookies: {} } as any, mockRes(), next1);
    expect(next1).toHaveBeenCalledTimes(1);
    expect(findUnique).toHaveBeenCalledTimes(1);

    // 模拟 8081 改密升级为 v2 并下发新令牌；同进程 8082 仍有 v1 缓存
    currentCredVer = 'v2';
    const tokV2 = auth.signToken({ userId, role: 'sales' as any, roles: ['sales'], permissions: [], credentialVersion: 'v2' });
    const res2 = mockRes();
    const next2 = vi.fn();
    await guard({ originalUrl: '/api/mist/workspaces', method: 'GET', headers: { authorization: `Bearer ${tokV2}` }, cookies: {} } as any, res2, next2);
    expect(next2).toHaveBeenCalledTimes(1);
    expect(res2.clearedCookie).toBe(false);
    expect(findUnique).toHaveBeenCalledTimes(2);

    // cacheTtlMs: 0 时每次直查 DB
    const noCacheGuard = createAccountStatusGuard(prisma, { cacheTtlMs: 0 });
    const next3 = vi.fn();
    await noCacheGuard({ originalUrl: '/api/mist/workspaces', method: 'GET', headers: { authorization: `Bearer ${tokV2}` }, cookies: {} } as any, mockRes(), next3);
    expect(next3).toHaveBeenCalledTimes(1);
    expect(findUnique).toHaveBeenCalledTimes(3);
  });

  it('O2 P0-2: publicEntryHostGuard 在 req.actor 未填充时从 JWT 回退识别主体，封堵跨入口并放行平台管理员换绑邮箱', () => {
    const auth = createAuthService();
    const guard = createPublicEntryHostGuard('main');
    const companyTok = auth.signToken({ userId: 'u-co', role: 'sales' as any, roles: ['sales'], permissions: [], companyId: 'co-1' });
    const platformTok = auth.signToken({ userId: 'u-plat', role: 'admin' as any, roles: ['admin'], permissions: [], platformOnly: true });

    // 1) 公司令牌在平台入口调用 /auth/switch-company（即使 req.actor 为 undefined）必须被 403 拦截
    const resCross = mockRes();
    const nextCross = vi.fn();
    guard({
      headers: { host: 'bambook-admin.sylway.cloud', authorization: `Bearer ${companyTok}` },
      path: '/auth/switch-company',
      cookies: {},
      body: {},
    } as any, resCross, nextCross);
    expect(nextCross).not.toHaveBeenCalled();
    expect(resCross.statusCode).toBe(403);
    expect(resCross.body?.error).toBe('COMPANY_ENTRY_ONLY');

    // 2) 平台管理员在平台入口调用 /auth/send-code (change_email) 即使 req.actor 为 undefined 也应放行
    const resPlat = mockRes();
    const nextPlat = vi.fn();
    guard({
      headers: { host: 'bambook-admin.sylway.cloud', authorization: `Bearer ${platformTok}` },
      path: '/auth/send-code',
      cookies: {},
      body: { purpose: 'change_email', email: 'new@example.invalid' },
    } as any, resPlat, nextPlat);
    expect(nextPlat).toHaveBeenCalledTimes(1);
  });

  it('O2 P1-3: 同时调整部门并降权非管理岗时，同步清空本公司内全部 Department.headId 与 Team.leaderId', async () => {
    const deptUpdates: any[] = [];
    const teamUpdates: any[] = [];
    const tx: any = {
      $queryRaw: vi.fn(async () => []),
      userAccount: {
        findUnique: vi.fn(async () => ({
          id: 'u-1', displayName: '员工甲', email: 'a@example.invalid', status: 'active', deletedAt: null, primaryDeptId: 'dept-1',
        })),
        findFirst: vi.fn(async () => null),
        update: vi.fn(async () => ({})),
      },
      companyMember: {
        findUnique: vi.fn(async ({ where }: any) => {
          const uid = where?.companyId_userId?.userId;
          return {
            companyId: 'c1',
            userId: uid,
            status: 'active',
            user: { status: 'active', deletedAt: null },
          };
        }),
        count: vi.fn(async () => 1),
      },
      employeeProfile: {
        findFirst: vi.fn(async () => null),
      },
      department: {
        findFirst: vi.fn(async ({ where }: any) => {
          if (where?.parentId === null) return null;
          return (where?.id === 'dept-2' || where?.id === 'dept-1') ? { id: where.id, companyId: 'c1', status: 'active', parentId: 'dept-root' } : null;
        }),
        updateMany: vi.fn(async (args: any) => { deptUpdates.push(args); return { count: 1 }; }),
      },
      role: {
        findMany: vi.fn(async () => [{ id: 'role-sales@c1', code: 'SALES', name: '业务员', companyId: 'c1' }]),
      },
      userRole: {
        findMany: vi.fn(async () => [{ roleId: 'role-sales-manager@c1', departmentId: 'dept-1' }]),
        deleteMany: vi.fn(async () => ({ count: 1 })),
        create: vi.fn(async () => ({})),
      },
      teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
      team: { updateMany: vi.fn(async (args: any) => { teamUpdates.push(args); return { count: 1 }; }) },
      orderApprovalAuthority: { updateMany: vi.fn(async () => ({ count: 1 })) },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const prisma: any = { $transaction: async (fn: any) => fn(tx) };

    await saveCompanyAccountAssignment(prisma, {
      companyId: 'c1',
      actorId: 'owner-1',
      actorIsOwner: true,
      userId: 'u-1',
      departmentId: 'dept-2',
      roles: ['role-sales@c1'],
    });

    // 必须存在一次不带 id.not 过滤的全公司 headId / leaderId 清零调用
    expect(deptUpdates.some(u => u.where?.companyId === 'c1' && u.where?.headId === 'u-1' && !u.where?.id)).toBe(true);
    expect(teamUpdates.some(u => u.where?.leaderId === 'u-1' && u.where?.department?.companyId === 'c1' && !u.where?.departmentId)).toBe(true);
  });

  it('O2 P1-5: 平台模型/订阅存储损坏时故障转移至环境变量兜底链，且 getMistAssistantStatus 不崩溃', () => {
    const brokenStore = {
      chain: () => { throw new Error('corrupt platform-api-providers.json'); },
    };
    expect(() => resolveLlmProviderChain(brokenStore as any)).not.toThrow();
    const status = getMistAssistantStatus({
      providers: () => { throw new Error('store read error'); },
      subscription: () => { throw new Error('decrypt error'); },
    });
    expect(status).toEqual({ configured: false, models: [], mode: 'read_only' });
  });

  it('O2 P1-6: loginRateLimiter 对超长 Key 做 SHA-256 归一化并保持封锁语义', () => {
    const limiter = createLoginRateLimiter({ maxFailures: 2, windowMs: 60_000 });
    try {
      const hugeKey = `127.0.0.1|${'x'.repeat(200_000)}@example.invalid`;
      expect(limiter.recordFailure(hugeKey).blocked).toBe(false);
      expect(limiter.recordFailure(hugeKey).blocked).toBe(true);
      expect(limiter.check(hugeKey).blocked).toBe(true);
      limiter.reset(hugeKey);
      expect(limiter.check(hugeKey).blocked).toBe(false);
    } finally {
      limiter.dispose();
    }
  });

  it('O2 P1-7: attachPrismaSlowQueryLogger 不再输出明文 SQL params', () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger);
    let listener: any;
    try {
      attachPrismaSlowQueryLogger({ $on: (_ev, cb) => { listener = cb; } }, { slowQueryMs: 10 });
      listener({ duration: 50, query: 'SELECT * FROM "UserAccount" WHERE email = $1', params: '["secret@example.invalid","$2b$10$hash"]' });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const meta = warnSpy.mock.calls[0][1] as Record<string, unknown>;
      expect('params' in meta).toBe(false);
      expect(meta.paramsLength).toBeGreaterThan(0);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('O2 P1-8: Semaphore.drain 在任务同步抛错时释放并发名额并正常调度后续任务', async () => {
    const sem = new Semaphore('test-sync-throw', 1);
    await expect(sem.run(() => { throw new Error('sync boom'); })).rejects.toThrow('sync boom');
    const ok = await sem.run(async () => 'recovered');
    expect(ok).toBe('recovered');
    expect(sem.snapshot().running).toBe(0);
  });

  it('O2 P1-9: entityRefPurgeMiddleware 在 runInTransaction=true 时不跨连接删图谱引用', async () => {
    let middleware: any;
    const refDelete = vi.fn(async () => ({ count: 0 }));
    const linkDelete = vi.fn(async () => ({ count: 0 }));
    const prisma: any = {
      $use: (fn: any) => { middleware = fn; },
      entityReference: { deleteMany: refDelete },
      entityLink: { deleteMany: linkDelete },
    };
    installEntityRefPurge(prisma);
    await middleware({ model: 'Order', action: 'delete', runInTransaction: true, args: { where: { id: 'o-1' } } }, async () => ({ id: 'o-1' }));
    expect(refDelete).not.toHaveBeenCalled();
    expect(linkDelete).not.toHaveBeenCalled();
  });

  it('O2 P1-10: permissionService 在平台管理会话下正常解析普通员工，并在非活跃 CompanyMember 时拒绝', async () => {
    let memberActive = true;
    const prisma: any = {
      userAccount: {
        findUnique: vi.fn(async () => ({
          id: 'emp-1', primaryDeptId: null, primaryDepartment: null, status: 'active', platformRole: null,
          roles: [{ roleId: 'r1', departmentId: null, department: null, role: { id: 'r1', permissions: [{ permission: { scope: 'orders:read' } }] } }],
        })),
      },
      companyMember: {
        findFirst: vi.fn(async () => memberActive ? { id: 'cm-1', company: { status: 'active' } } : null),
      },
      department: { findMany: vi.fn(async () => []) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
    };
    const svc = createPermissionService({ prisma });

    // 平台管理会话期间查询普通员工权限不应被误杀为 null
    const ctxInMgmt = await runWithCompanyContext(
      'co-1',
      () => svc.getUserPermissionContext('emp-1'),
      { companyId: 'co-1', companyName: 'Test Co', startedAt: new Date().toISOString() },
    );
    expect(ctxInMgmt?.scopes).toContain('orders:read');

    // 该账号在本公司已非 active 成员时必须返回 null
    memberActive = false;
    const ctxSuspended = await runWithCompanyContext('co-1', () => svc.getUserPermissionContext('emp-1'));
    expect(ctxSuspended).toBeNull();
  });

  it('O2 P2-12: verificationDb 并发 issueCode 串行互斥阻止并发绕过 60 秒冷却', async () => {
    let stored: any = null;
    const prisma: any = {
      userVerificationCode: {
        findUnique: vi.fn(async () => stored),
        upsert: vi.fn(async ({ create }: any) => {
          await new Promise(r => setTimeout(r, 15));
          stored = { ...create, attempts: 0, consumedAt: null };
          return stored;
        }),
      },
    };
    const store = createDbVerificationStore({ prisma, cooldownMs: 60_000, now: () => 1_700_000_000_000 });
    const [r1, r2, r3] = await Promise.all([
      store.issueCode('burst@example.invalid', 'register'),
      store.issueCode('burst@example.invalid', 'register'),
      store.issueCode('burst@example.invalid', 'register'),
    ]);
    const okCount = [r1, r2, r3].filter(r => r.ok).length;
    expect(okCount).toBe(1);
    expect(prisma.userVerificationCode.upsert).toHaveBeenCalledTimes(1);
  });

  it('O2 P2-15: tts 对已中止的 AbortSignal 快速抛出 AbortError 而不发起 fetch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const prev = process.env.BAMBOOK_TTS_PROVIDER;
    process.env.BAMBOOK_TTS_PROVIDER = 'melo';
    try {
      const ac = new AbortController();
      ac.abort();
      await expect(synthesizeTtsSpeech({ text: '你好' }, ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      if (prev === undefined) delete process.env.BAMBOOK_TTS_PROVIDER;
      else process.env.BAMBOOK_TTS_PROVIDER = prev;
      fetchSpy.mockRestore();
    }
  });
});
