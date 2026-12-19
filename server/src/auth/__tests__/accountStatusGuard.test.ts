/**
 * REQ2-13 停用即时失效守卫测试（DR-056-③ 根因修复）
 *
 * 既有缺口：extractActorFromRequest 仅 jwt.verify 验签——停用后旧 token 在 7 天 TTL 内仍有效。
 * 覆盖：
 *   1. active 账号放行 / disabled / suspended / pending / inactive / 软删 / 不存在 → 401 ACCOUNT_DISABLED
 *   2. DB 异常 / 守卫异常 → fail-closed 503 AUTHORIZATION_UNAVAILABLE（带 no-store，不缓存异常或不存在账号）
 *   3. DB 故障时 /api/health 与 /api/auth/logout 携有效 JWT 仍放行
 *   4. 30s TTL 缓存生效（同账号重复请求不重复打库）
 *   5. invalidateAccountStatusCache → 同进程即时失效（改状态后立刻 401）
 *   6. LRU 缓存淘汰保留最新热键
 *   7. 匿名请求 / 无效 token 直接放行（交由下游守卫）
 */
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import jwt from 'jsonwebtoken';

vi.mock('../../lib/logger', () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

import { createAccountStatusGuard, invalidateAccountStatusCache } from '../accountStatusGuard';

const SECRET = process.env.JWT_SECRET || 'change-me-in-production-at-least-32-chars';
const tokenOf = (userId: string) => jwt.sign({ userId, roles: ['owner'] }, SECRET);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

function makeApp(userRow: any | Error) {
  const findUnique = userRow instanceof Error
    ? vi.fn().mockRejectedValue(userRow)
    : vi.fn().mockResolvedValue(userRow);
  const prisma: any = { userAccount: { findUnique } };
  const app = express();
  app.use(createAccountStatusGuard(prisma));
  app.get('/probe', (_req, res) => res.json({ ok: true }));
  return { app, findUnique };
}

describe('REQ2-13 · accountStatusGuard（停用即时失效）', () => {
  it('still permits current-device logout for a disabled account without authorizing business access',async()=>{
    const{app,findUnique}=makeApp({status:'disabled',deletedAt:null});app.post('/api/auth/logout',(_req,res)=>res.json({ok:true}));expect((await request(app).post('/api/auth/logout').set(auth(tokenOf('disabled-logout')))).status).toBe(200);expect(findUnique).not.toHaveBeenCalled();expect((await request(app).get('/probe').set(auth(tokenOf('disabled-logout')))).status).toBe(401);
  });
  // 模块级状态缓存跨用例共享：每例前失效，保证从 DB 真值起测
  beforeEach(() => { invalidateAccountStatusCache('u1'); });

  it('active 账号放行', async () => {
    const { app } = makeApp({ status: 'active', deletedAt: null });
    const res = await request(app).get('/probe').set(auth(tokenOf('u1')));
    expect(res.status).toBe(200);
  });

  it.each(['disabled', 'suspended', 'pending', 'inactive'] as const)('%s 账号 → 401 ACCOUNT_DISABLED（非 active 状态一律拦截）', async (status) => {
    const { app } = makeApp({ status, deletedAt: null });
    const res = await request(app).get('/probe').set(auth(tokenOf('u1')));
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('ACCOUNT_DISABLED');
  });

  it('软删账号 → 401', async () => {
    const { app } = makeApp({ status: 'active', deletedAt: new Date() });
    const res = await request(app).get('/probe').set(auth(tokenOf('u1')));
    expect(res.status).toBe(401);
  });

  it('用户不存在 → 401 ACCOUNT_DISABLED 且不写入缓存；DB 异常 → fail-closed 503 AUTHORIZATION_UNAVAILABLE（no-store，不缓存）', async () => {
    const missingFind = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ status: 'active', deletedAt: null });
    const missingApp = express();
    missingApp.use(createAccountStatusGuard({ userAccount: { findUnique: missingFind } } as any));
    missingApp.get('/probe', (_req, res) => res.json({ ok: true }));

    const missing = await request(missingApp).get('/probe').set(auth(tokenOf('u1')));
    expect(missing.status).toBe(401);
    expect(missing.body.error).toBe('ACCOUNT_DISABLED');
    // 未缓存缺失结果：账号存在后下一次请求立即放行
    expect((await request(missingApp).get('/probe').set(auth(tokenOf('u1')))).status).toBe(200);
    expect(missingFind).toHaveBeenCalledTimes(2);

    invalidateAccountStatusCache('u1');
    const findUnique = vi.fn()
      .mockRejectedValueOnce(new Error('connection refused'))
      .mockResolvedValueOnce({ status: 'active', deletedAt: null });
    const app = express();
    app.use(createAccountStatusGuard({ userAccount: { findUnique } } as any));
    app.get('/probe', (_req, res) => res.json({ ok: true }));

    const failed = await request(app).get('/probe').set(auth(tokenOf('u1')));
    expect(failed.status).toBe(503);
    expect(failed.headers['cache-control']).toBe('private, no-store');
    expect(failed.body.error).toBe('AUTHORIZATION_UNAVAILABLE');
    expect(failed.body.code).toBe('AUTHORIZATION_UNAVAILABLE');

    // DB 恢复后未缓存失败结果，下一次请求立即恢复放行
    const recovered = await request(app).get('/probe').set(auth(tokenOf('u1')));
    expect(recovered.status).toBe(200);
    expect(findUnique).toHaveBeenCalledTimes(2);
  });

  it('DB 故障时 GET /api/health 与 POST /api/auth/logout 携有效 JWT 仍放行（不返 503）', async () => {
    const findUnique = vi.fn().mockRejectedValue(new Error('db down'));
    const app = express();
    app.use(createAccountStatusGuard({ userAccount: { findUnique } } as any));
    app.get('/api/health', (_req, res) => res.json({ ok: true }));
    app.post('/api/auth/logout', (_req, res) => res.json({ ok: true }));
    app.get('/api/orders', (_req, res) => res.json({ ok: true }));

    const t = tokenOf('u1');
    expect((await request(app).get('/api/health').set(auth(t))).status).toBe(200);
    expect((await request(app).post('/api/auth/logout').set(auth(t))).status).toBe(200);
    expect(findUnique).not.toHaveBeenCalled();

    const blocked = await request(app).get('/api/orders').set(auth(t));
    expect(blocked.status).toBe(503);
    expect(blocked.headers['cache-control']).toBe('private, no-store');
    expect(blocked.body.code).toBe('AUTHORIZATION_UNAVAILABLE');
  });

  it('守卫内部异常 → fail-closed 503 AUTHORIZATION_UNAVAILABLE（no-store）', async () => {
    const prisma: any = {};
    Object.defineProperty(prisma, 'userAccount', {
      get() { throw new Error('unexpected getter failure'); },
    });
    const app = express();
    app.use(createAccountStatusGuard(prisma));
    app.get('/probe', (_req, res) => res.json({ ok: true }));

    const res = await request(app).get('/probe').set(auth(tokenOf('u1')));
    expect(res.status).toBe(503);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body.error).toBe('AUTHORIZATION_UNAVAILABLE');
    expect(res.body.code).toBe('AUTHORIZATION_UNAVAILABLE');
  });

  it('LRU 缓存淘汰：超过容量时淘汰最老冷键，保留最新热键', async () => {
    const calls = new Map<string, number>();
    const findUnique = vi.fn(async ({ where }: any) => {
      calls.set(where.id, (calls.get(where.id) ?? 0) + 1);
      return { status: 'active', deletedAt: null };
    });
    const guard = createAccountStatusGuard({ userAccount: { findUnique } } as any);
    const hit = (userId: string) => new Promise<number>((resolve, reject) => {
      const req: any = { originalUrl: '/probe', url: '/probe', headers: { authorization: `Bearer ${tokenOf(userId)}` } };
      let status = 200;
      const res: any = {
        headersSent: false,
        status(code: number) { status = code; return res; },
        json() { res.headersSent = true; resolve(status); return res; },
        clearCookie() { return res; },
      };
      guard(req, res, (err?: unknown) => (err ? reject(err) : resolve(status)));
    });

    const prefix = 'lru-w101-';
    const hotId = `${prefix}hot`;
    const coldId = `${prefix}cold`;
    const overflowId = `${prefix}overflow`;
    const fillerCount = 4_998; // hot + cold + 4998 = 5000 (CACHE_MAX_ENTRIES)
    try {
      expect(await hit(hotId)).toBe(200);
      expect(await hit(coldId)).toBe(200);
      for (let i = 0; i < fillerCount; i++) {
        await hit(`${prefix}${i}`);
      }
      // 刷新 hotId 热度，使 coldId 成为最老键
      expect(await hit(hotId)).toBe(200);
      expect(calls.get(hotId)).toBe(1);

      // 插入第 5001 个键触发淘汰，应淘汰 coldId 而保留 hotId
      expect(await hit(overflowId)).toBe(200);
      expect(await hit(hotId)).toBe(200);
      expect(calls.get(hotId)).toBe(1);

      expect(await hit(coldId)).toBe(200);
      expect(calls.get(coldId)).toBe(2);
    } finally {
      invalidateAccountStatusCache(hotId);
      invalidateAccountStatusCache(coldId);
      invalidateAccountStatusCache(overflowId);
      for (let i = 0; i < fillerCount; i++) invalidateAccountStatusCache(`${prefix}${i}`);
    }
  });

  it('匿名 / 无效 token 直接放行（交由下游守卫处理）', async () => {
    const { app, findUnique } = makeApp({ status: 'disabled', deletedAt: null });
    expect((await request(app).get('/probe')).status).toBe(200);
    expect((await request(app).get('/probe').set(auth('not-a-jwt'))).status).toBe(200);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('30s TTL 缓存：同账号重复请求不重复打库', async () => {
    const { app, findUnique } = makeApp({ status: 'active', deletedAt: null });
    await request(app).get('/probe').set(auth(tokenOf('u1')));
    await request(app).get('/probe').set(auth(tokenOf('u1')));
    await request(app).get('/probe').set(auth(tokenOf('u1')));
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it('invalidateAccountStatusCache：停用后同进程即时失效（不等 TTL）', async () => {
    let row: any = { status: 'active', deletedAt: null };
    const findUnique = vi.fn().mockImplementation(async () => row);
    const app = express();
    app.use(createAccountStatusGuard({ userAccount: { findUnique } } as any));
    app.get('/probe', (_req, res) => res.json({ ok: true }));

    const t = tokenOf('u1');
    expect((await request(app).get('/probe').set(auth(t))).status).toBe(200);
    // TTL 内改状态：缓存仍放行（跨进程兜底语义）
    row = { status: 'disabled', deletedAt: null };
    expect((await request(app).get('/probe').set(auth(t))).status).toBe(200);
    // 停用路径主动失效缓存 → 立即 401
    invalidateAccountStatusCache('u1');
    expect((await request(app).get('/probe').set(auth(t))).status).toBe(401);
  });
});

describe('会话撤销与强制改密', () => {
  beforeEach(() => { invalidateAccountStatusCache('u1'); });
  const app = (metadata: any) => {
    const prisma: any = { userAccount: { findUnique: vi.fn().mockResolvedValue({ status: 'active', deletedAt: null, metadata }) } };
    const a = express();
    a.use(createAccountStatusGuard(prisma));
    a.get('/probe', (_req, res) => res.json({ ok: true }));
    a.post('/api/orders', (_req, res) => res.json({ ok: true }));
    a.post('/api/auth/change-password', (_req, res) => res.json({ ok: true }));
    a.get('/api/auth/me', (_req, res) => res.json({ ok: true }));
    a.get('/bambook/api/hr/teams/mine', (_req, res) => res.json({ ok: true }));
    return a;
  };
  const tokenAt = (iat: number, extra: Record<string, unknown> = {}) => jwt.sign({ userId: 'u1', roles: ['owner'], iat, ...extra }, SECRET);

  it('令牌签发早于 sessionsRevokedAt → 401 SESSION_REVOKED；之后签发的令牌放行', async () => {
    const at = new Date('2026-10-16T04:00:00Z');
    const a = app({ sessionsRevokedAt: at.toISOString() });
    const old = await request(a).get('/probe').set(auth(tokenAt(Math.floor(at.getTime() / 1000) - 60)));
    expect(old.status).toBe(401); expect(old.body.error).toBe('SESSION_REVOKED');
    invalidateAccountStatusCache('u1');
    const fresh = await request(a).get('/probe').set(auth(tokenAt(Math.floor(at.getTime() / 1000) + 5)));
    expect(fresh.status).toBe(200);
  });

  it('续签令牌优先按 credentialIssuedAt 判定撤销，防止较新 iat 绕过强制踢下线', async () => {
    const at = new Date('2026-10-16T04:00:00Z');
    const revokedSec = Math.floor(at.getTime() / 1000);
    const a = app({ sessionsRevokedAt: at.toISOString() });

    // 续签后 iat 晚于撤销时间，但原始 credentialIssuedAt 早于撤销时间 → 必须拦截
    const renewedOldSession = tokenAt(revokedSec + 120, { credentialIssuedAt: revokedSec - 30 });
    const blocked = await request(a).get('/probe').set(auth(renewedOldSession));
    expect(blocked.status).toBe(401);
    expect(blocked.body.error).toBe('SESSION_REVOKED');

    // 重新登录后 credentialIssuedAt 晚于撤销时间 → 放行
    invalidateAccountStatusCache('u1');
    const freshCredential = tokenAt(revokedSec + 120, { credentialIssuedAt: revokedSec + 10 });
    expect((await request(a).get('/probe').set(auth(freshCredential))).status).toBe(200);

    // 非有限数字的 credentialIssuedAt 回退到 iat 判定
    invalidateAccountStatusCache('u1');
    const fallbackBlocked = tokenAt(revokedSec - 15, { credentialIssuedAt: 'invalid' });
    expect((await request(a).get('/probe').set(auth(fallbackBlocked))).status).toBe(401);
  });

  it('待强制改密：只能走 /api/auth/*，业务接口的读写都 403 PASSWORD_CHANGE_REQUIRED', async () => {
    const a = app({ forceChangePassword: true });
    const t = tokenOf('u1');
    expect((await request(a).get('/probe').set(auth(t))).status).toBe(200);
    const write = await request(a).post('/api/orders').set(auth(t));
    expect(write.status).toBe(403); expect(write.body.error).toBe('PASSWORD_CHANGE_REQUIRED');
    const read = await request(a).get('/bambook/api/hr/teams/mine').set(auth(t));
    expect(read.status).toBe(403); expect(read.body.error).toBe('PASSWORD_CHANGE_REQUIRED');
    expect((await request(a).get('/api/auth/me').set(auth(t))).status).toBe(200);
    expect((await request(a).post('/api/auth/change-password').set(auth(t))).status).toBe(200);
  });

  it('强制改密提示按原因区分首次登录与管理员重置', async () => {
    const t = tokenOf('u1');
    const first = await request(app({ forceChangePassword: true, forceChangeReason: 'initial' })).post('/api/orders').set(auth(t));
    expect(first.body.message).toBe('首次登录请先修改初始密码。');
    invalidateAccountStatusCache('u1');
    const reset = await request(app({ forceChangePassword: true })).post('/api/orders').set(auth(t));
    expect(reset.body.message).toBe('管理员已重置你的密码，请先修改登录密码。');
  });
});
