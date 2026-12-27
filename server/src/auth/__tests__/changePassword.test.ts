import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('../tokenHelpers', async (orig) => ({
  ...(await orig<typeof import('../tokenHelpers')>()),
  loadUserWithRoles: async (_p: unknown, id: string) => (id === user?.id ? structuredClone(user) : null),
  buildLoadedAuthTokenPayload: async (_p: unknown, u: any) => ({ userId: u.id, displayName: 'U', roles: ['viewer'], roleIds: [], permissions: [], departmentIds: [], authorizationLoaded: true }),
}));
import { createAuthRouter } from '../route';
import {sessionRevocationStore} from './sessionRevocationStore';
import { createAuthService } from '../service';

const auth = createAuthService();
let user: any; let updates: any[];
function app() {
  const prisma = {authSessionRevocation:sessionRevocationStore(), userAccount: {
    findUnique: async ({ where }: any) => (where.id === user.id ? structuredClone(user) : null),
    update: async ({ where, data }: any) => { if (where.id !== user.id) throw new Error('unexpected user'); updates.push(structuredClone(data)); Object.assign(user, data); return structuredClone(user); },
  }, auditLog: { create: async ({ data }: any) => data } };
  const a = express(); a.use(cookieParser()); a.use(express.json());
  a.use('/auth', createAuthRouter({ prisma: prisma as any, loginRateLimit: false, requireEmailVerification: false }));
  return a;
}
const token = () => auth.signToken({ userId: user.id, displayName: 'U', roles: ['viewer'], roleIds: [], permissions: [], departmentIds: [] } as any);
beforeEach(async () => { user = { id: 'u1', status: 'active', passwordHash: await auth.hashPassword('Temp-pass-1'), metadata: { forceChangePassword: true, forceChangeReason: 'initial', passwordResetAt: '2026-10-15T00:00:00Z', note: 'keep' } }; updates = []; });

it('本人改密后清除管理员重置留下的 forceChangePassword，其余 metadata 保留', async () => {
  const res = await request(app()).post('/auth/change-password').set('Authorization', `Bearer ${token()}`).send({ currentPassword: 'Temp-pass-1', newPassword: 'New-pass-22' });
  expect(res.status).toBe(200);
  expect(updates).toHaveLength(1);
  expect(updates[0].metadata).toMatchObject({ forceChangePassword: false, passwordResetAt: '2026-10-15T00:00:00Z', note: 'keep' });
  expect(updates[0].metadata).not.toHaveProperty('forceChangeReason');
  expect(await auth.verifyPassword('New-pass-22', user.passwordHash)).toBe(true);
});
it('新密码与当前密码相同时拒绝，强制改密标记保留', async () => {
  const res = await request(app()).post('/auth/change-password').set('Authorization', `Bearer ${token()}`).send({ currentPassword: 'Temp-pass-1', newPassword: 'Temp-pass-1' });
  expect(res.status).toBe(400); expect(res.body.error).toBe('SAME_PASSWORD'); expect(updates).toEqual([]);
});
it('当前密码错误时不改任何字段；无重置标记时只更新密码', async () => {
  const wrong = await request(app()).post('/auth/change-password').set('Authorization', `Bearer ${token()}`).send({ currentPassword: 'nope', newPassword: 'New-pass-22' });
  expect(wrong.status).toBe(401); expect(updates).toEqual([]);
  user.metadata = null;
  const ok = await request(app()).post('/auth/change-password').set('Authorization', `Bearer ${token()}`).send({ currentPassword: 'Temp-pass-1', newPassword: 'New-pass-22' });
  expect(ok.status).toBe(200); expect(Object.keys(updates[0]).sort()).toEqual(['metadata', 'passwordHash']);
  expect(updates[0].metadata.forceChangePassword).toBeUndefined();
});
it('改密让其他设备旧会话失效，当前设备拿到新令牌（签发秒不早于撤销秒）', async () => {
  const res = await request(app()).post('/auth/change-password').set('Authorization', `Bearer ${token()}`).send({ currentPassword: 'Temp-pass-1', newPassword: 'New-pass-22' });
  expect(res.status).toBe(200);
  expect(res.body.otherSessionsRevoked).toBe(true);
  const revokedSec = Math.floor(Date.parse(updates[0].metadata.sessionsRevokedAt) / 1000);
  const fresh = auth.verifyToken(res.body.token) as any;
  expect(fresh.userId).toBe('u1'); expect(fresh.iat).toBeGreaterThanOrEqual(revokedSec);
  expect(String(res.headers['set-cookie'] ?? '')).toContain('bambook_token=');
});
it('退出所有设备：写入 sessionsRevokedAt、保留其余 metadata 并清除 cookie', async () => {
  const res = await request(app()).post('/auth/logout-all').set('Authorization', `Bearer ${token()}`);
  expect(res.status).toBe(200);
  expect(updates).toHaveLength(1);
  expect(updates[0].metadata).toMatchObject({ forceChangePassword: true, note: 'keep' });
  expect(Date.parse(updates[0].metadata.sessionsRevokedAt)).toBeGreaterThan(0);
  expect(String(res.headers['set-cookie'] ?? '')).toContain('Expires=Thu, 01 Jan 1970');
  expect((await request(app()).post('/auth/logout-all')).status).toBe(401);
});

it('改密在事务内用 FOR UPDATE 重读合并并发 metadata（不将 bcrypt 放入事务）', async () => {
  const events: string[] = [];
  const origCompare = bcrypt.compare.bind(bcrypt);
  const origHash = bcrypt.hash.bind(bcrypt);
  const compareSpy = vi.spyOn(bcrypt, 'compare').mockImplementation(async (s, h) => {
    events.push('bcrypt:compare');
    return origCompare(s as string, h as string);
  });
  const hashSpy = vi.spyOn(bcrypt, 'hash').mockImplementation(async (s, salt) => {
    events.push('bcrypt:hash');
    return origHash(s as string, salt as any);
  });
  let findCalls = 0;
  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      events.push(`lock:${strings.join('?')}:${values.join(',')}`);
      return [{ id: user.id }];
    }),
    userAccount: {
      findUnique: async ({ where }: any) => {
        events.push('tx:findUnique');
        return where.id === user.id ? structuredClone(user) : null;
      },
      update: async ({ where, data }: any) => {
        if (where.id !== user.id) throw new Error('unexpected user');
        events.push('tx:update');
        updates.push(structuredClone(data));
        Object.assign(user, data);
        return structuredClone(user);
      },
    },
  };
  const prisma = {
    authSessionRevocation: sessionRevocationStore(),
    userAccount: {
      findUnique: async ({ where }: any) => {
        findCalls += 1;
        if (findCalls === 1) {
          const snapshot = structuredClone(user);
          // 模拟 bcrypt 计算期间并发写入其他 metadata 字段
          user.metadata = { ...user.metadata, concurrentNote: 'kept-from-tx' };
          return snapshot;
        }
        return where.id === user.id ? structuredClone(user) : null;
      },
    },
    auditLog: { create: async ({ data }: any) => data },
    $transaction: vi.fn(async (fn: any) => {
      events.push('tx:begin');
      const out = await fn(tx);
      events.push('tx:end');
      return out;
    }),
  };
  const a = express(); a.use(cookieParser()); a.use(express.json());
  a.use('/auth', createAuthRouter({ prisma: prisma as any, loginRateLimit: false, requireEmailVerification: false }));
  try {
    const res = await request(a).post('/auth/change-password').set('Authorization', `Bearer ${token()}`).send({ currentPassword: 'Temp-pass-1', newPassword: 'New-pass-22' });
    expect(res.status).toBe(200);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(updates[0].metadata).toMatchObject({ concurrentNote: 'kept-from-tx', note: 'keep', forceChangePassword: false });
    const txBeginIdx = events.indexOf('tx:begin');
    expect(events.indexOf('bcrypt:compare')).toBeGreaterThanOrEqual(0);
    expect(events.indexOf('bcrypt:compare')).toBeLessThan(txBeginIdx);
    expect(events.indexOf('bcrypt:hash')).toBeGreaterThanOrEqual(0);
    expect(events.indexOf('bcrypt:hash')).toBeLessThan(txBeginIdx);
    expect(events.some((e) => e.includes('FOR NO KEY UPDATE') && e.includes('UserAccount'))).toBe(true);
  } finally {
    compareSpy.mockRestore();
    hashSpy.mockRestore();
  }
});

it('改密并发检测到 passwordHash 或 credentialVersion 已变时返回 409 CREDENTIAL_CONFLICT', async () => {
  const concurrentHash = await auth.hashPassword('Other-pass-99');
  let findCalls = 0;
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: user.id }]),
    userAccount: {
      findUnique: async () => structuredClone(user),
      update: vi.fn(async ({ data }: any) => { updates.push(data); return user; }),
    },
  };
  const prisma = {
    authSessionRevocation: sessionRevocationStore(),
    userAccount: {
      findUnique: async () => {
        findCalls += 1;
        const snapshot = structuredClone(user);
        if (findCalls === 1) {
          user.passwordHash = concurrentHash;
        }
        return snapshot;
      },
    },
    auditLog: { create: async ({ data }: any) => data },
    $transaction: vi.fn(async (fn: any) => fn(tx)),
  };
  const a = express(); a.use(cookieParser()); a.use(express.json());
  a.use('/auth', createAuthRouter({ prisma: prisma as any, loginRateLimit: false, requireEmailVerification: false }));
  const res = await request(a).post('/auth/change-password').set('Authorization', `Bearer ${token()}`).send({ currentPassword: 'Temp-pass-1', newPassword: 'New-pass-22' });
  expect(res.status).toBe(409);
  expect(res.body.error).toBe('CREDENTIAL_CONFLICT');
  expect(tx.userAccount.update).not.toHaveBeenCalled();
  expect(updates).toEqual([]);
});

it('改密事务锁内检测到会话已撤销时返回 401 SESSION_REVOKED 并清 Cookie', async () => {
  let findCalls = 0;
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: user.id }]),
    userAccount: {
      findUnique: async () => structuredClone(user),
      update: vi.fn(),
    },
  };
  const prisma = {
    authSessionRevocation: sessionRevocationStore(),
    userAccount: {
      findUnique: async () => {
        findCalls += 1;
        const snapshot = structuredClone(user);
        if (findCalls === 1) {
          user.metadata = { ...user.metadata, credentialVersion: 'revoked-concurrently' };
        }
        return snapshot;
      },
    },
    auditLog: { create: async ({ data }: any) => data },
    $transaction: vi.fn(async (fn: any) => fn(tx)),
  };
  const a = express(); a.use(cookieParser()); a.use(express.json());
  a.use('/auth', createAuthRouter({ prisma: prisma as any, loginRateLimit: false, requireEmailVerification: false }));
  const res = await request(a).post('/auth/change-password').set('Authorization', `Bearer ${token()}`).send({ currentPassword: 'Temp-pass-1', newPassword: 'New-pass-22' });
  expect(res.status).toBe(401);
  expect(res.body.error).toBe('SESSION_REVOKED');
  expect(String(res.headers['set-cookie'] ?? '')).toContain('Expires=Thu, 01 Jan 1970');
  expect(tx.userAccount.update).not.toHaveBeenCalled();
});

it('NIT-5 改密先验 JWT 再验密码策略；P2-6 改密写入不含明文秘密的 AuditLog', async () => {
  const invalid = await request(app())
    .post('/auth/change-password')
    .set('Authorization', 'Bearer invalid.jwt.token')
    .send({ currentPassword: 'x', newPassword: '123' });
  expect(invalid.status).toBe(401);
  expect(invalid.body.error).toBe('UNAUTHORIZED');

  const auditLogs: any[] = [];
  const prisma = {
    authSessionRevocation: sessionRevocationStore(),
    userAccount: {
      findUnique: async ({ where }: any) => (where.id === user.id ? structuredClone(user) : null),
      update: async ({ data }: any) => { Object.assign(user, data); return structuredClone(user); },
    },
    auditLog: { create: vi.fn(async ({ data }: any) => { auditLogs.push(data); return data; }) },
  };
  const a = express(); a.use(cookieParser()); a.use(express.json());
  a.use('/auth', createAuthRouter({ prisma: prisma as any, loginRateLimit: false, requireEmailVerification: false }));
  const res = await request(a).post('/auth/change-password').set('Authorization', `Bearer ${token()}`).send({ currentPassword: 'Temp-pass-1', newPassword: 'New-pass-22' });
  expect(res.status).toBe(200);
  expect(auditLogs).toHaveLength(1);
  expect(auditLogs[0]).toMatchObject({
    actorId: 'u1',
    action: 'change_password',
    targetType: 'UserAccount',
    targetId: 'u1',
    operationType: 'update',
    fieldPath: 'passwordHash',
  });
  const serialized = JSON.stringify(auditLogs[0]);
  expect(serialized).not.toContain('Temp-pass-1');
  expect(serialized).not.toContain('New-pass-22');
  expect(serialized).not.toContain(user.passwordHash);
});
