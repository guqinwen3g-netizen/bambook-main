import express from 'express';
import { randomBytes } from 'node:crypto';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/logger', () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock('../tokenHelpers', async orig => ({
  ...(await orig<typeof import('../tokenHelpers')>()),
  loadUserWithRoles: async (_p: unknown, id: string) => (id === mockUser?.id ? structuredClone(mockUser) : null),
  buildLoadedAuthTokenPayload: async (_p: unknown, u: any) => {
    if (u.status !== 'active' || u.deletedAt != null) throw new Error('AUTHORIZATION_ACCOUNT_INACTIVE');
    return {
      userId: u.id,
      displayName: u.displayName || 'U',
      roles: ['viewer'],
      roleIds: [],
      permissions: ['orders:read'],
      departmentIds: [],
      authorizationLoaded: true,
      ...(typeof u.metadata?.credentialVersion === 'string' ? { credentialVersion: u.metadata.credentialVersion } : {}),
    };
  },
}));

import { clearSessionCookie, newSession, writeSession } from '../sessionLifetime';
import { createAccountStatusGuard, invalidateAccountStatusCache } from '../accountStatusGuard';
import { createAuthorizationSnapshotGuard } from '../authorizationSnapshotGuard';
import { createAuthRouter } from '../route';
import { createAuthService } from '../service';
import { createAccountAccessService } from '../accountAccess';

const auth = createAuthService();
const DAY = 24 * 3600;
let mockUser: any;
let revoked: Map<string, any>;

const cookieOf = (res: request.Response): string =>
  ([] as string[]).concat(res.headers['set-cookie'] ?? []).find(c => c.startsWith('bambook_token=')) ?? '';

function expectClearedCookie(setCookie: string, expectSecure: boolean) {
  expect(setCookie).toContain('bambook_token=;');
  expect(setCookie).toMatch(/Path=\//);
  expect(setCookie).toMatch(/Expires=Thu, 01 Jan 1970/);
  expect(setCookie).toMatch(/HttpOnly/);
  expect(setCookie).toMatch(/SameSite=Lax/);
  if (expectSecure) expect(setCookie).toMatch(/;\s*Secure(?:;|$)/);
  else expect(setCookie).not.toMatch(/;\s*Secure(?:;|$)/);
}

function makePrisma() {
  return {
    authSessionRevocation: {
      findUnique: async ({ where }: any) => revoked.get(where.id) ?? null,
      createMany: async ({ data }: any) => {
        let count = 0;
        for (const row of data) {
          if (!revoked.has(row.id)) {
            revoked.set(row.id, structuredClone(row));
            count++;
          }
        }
        return { count };
      },
    },
    userAccount: {
      findFirst: async () => structuredClone(mockUser),
      findUnique: async ({ where }: any) => (where.id === mockUser?.id ? structuredClone(mockUser) : null),
      update: async ({ data }: any) => {
        Object.assign(mockUser, structuredClone(data));
        return structuredClone(mockUser);
      },
    },
    companyMember: { findMany: async () => [], count: async () => 0, findFirst: async () => null },
    auditLog: { create: async () => ({}) },
  } as any;
}

describe('W38-4.3 · 统一 clearSessionCookie 属性对齐（writeSession / guards / auth routes）', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalJwtSecret = process.env.JWT_SECRET;

  beforeEach(async () => {
    revoked = new Map();
    invalidateAccountStatusCache('u-w38');
    mockUser = {
      id: 'u-w38',
      email: 'w38@example.test',
      displayName: '张测试',
      status: 'active',
      deletedAt: null,
      platformRole: null,
      roles: [],
      primaryDepartment: null,
      passwordHash: await auth.hashPassword('Current-pass-1'),
      metadata: { credentialVersion: 'v1' },
    };
  });

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
    invalidateAccountStatusCache('u-w38');
  });

  it.each(['production', 'test'] as const)('clearSessionCookie 在 NODE_ENV=%s 下与 writeSession 属性严格一致', async env => {
    process.env.NODE_ENV = env;
    const expectSecure = env === 'production';

    const app = express();
    app.get('/write', (_req, res) => {
      writeSession(res, auth, { userId: 'u-w38', roles: [], permissions: [], departmentIds: [] }, newSession(true));
      res.json({ ok: true });
    });
    app.get('/clear', (_req, res) => {
      clearSessionCookie(res);
      res.json({ ok: true });
    });

    const written = await request(app).get('/write');
    const writtenCookie = cookieOf(written);
    expect(writtenCookie).toMatch(/Path=\//);
    expect(writtenCookie).toMatch(/HttpOnly/);
    expect(writtenCookie).toMatch(/SameSite=Lax/);
    if (expectSecure) expect(writtenCookie).toMatch(/;\s*Secure(?:;|$)/);
    else expect(writtenCookie).not.toMatch(/;\s*Secure(?:;|$)/);

    const cleared = await request(app).get('/clear');
    expectClearedCookie(cookieOf(cleared), expectSecure);
  });

  it('accountStatusGuard 在生产环境下停用/凭据代次变化/全部退出均以统一安全属性清除 Cookie', async () => {
    process.env.NODE_ENV = 'production';
    const prisma = makePrisma();
    const app = express();
    app.use(cookieParser());
    app.use(createAccountStatusGuard(prisma));
    app.get('/api/orders', (_req, res) => res.json({ ok: true }));

    const issuedSec = Math.floor(Date.now() / 1000) - 120;
    const token = auth.signToken({
      userId: 'u-w38',
      roles: ['viewer'],
      permissions: ['orders:read'],
      departmentIds: [],
      credentialVersion: 'v1',
      iat: issuedSec,
    } as any);

    // 1. 账号停用
    mockUser.status = 'disabled';
    invalidateAccountStatusCache('u-w38');
    const disabledRes = await request(app).get('/api/orders').set('Cookie', `bambook_token=${token}`);
    expect(disabledRes.status).toBe(401);
    expect(disabledRes.body.error).toBe('ACCOUNT_DISABLED');
    expectClearedCookie(cookieOf(disabledRes), true);

    // 2. credentialVersion 变化（改密/重置）
    mockUser.status = 'active';
    mockUser.metadata = { credentialVersion: 'v2' };
    invalidateAccountStatusCache('u-w38');
    const versionRes = await request(app).get('/api/orders').set('Cookie', `bambook_token=${token}`);
    expect(versionRes.status).toBe(401);
    expect(versionRes.body.error).toBe('SESSION_REVOKED');
    expectClearedCookie(cookieOf(versionRes), true);

    // 3. sessionsRevokedAt 退出所有设备
    mockUser.metadata = { credentialVersion: 'v1', sessionsRevokedAt: new Date((issuedSec + 60) * 1000).toISOString() };
    invalidateAccountStatusCache('u-w38');
    const revokedAllRes = await request(app).get('/api/orders').set('Cookie', `bambook_token=${token}`);
    expect(revokedAllRes.status).toBe(401);
    expect(revokedAllRes.body.error).toBe('SESSION_REVOKED');
    expectClearedCookie(cookieOf(revokedAllRes), true);
  });

  it('authorizationSnapshotGuard 在生产环境下停用与撤销均以统一安全属性清除 Cookie', async () => {
    process.env.NODE_ENV = 'production';
    const prisma = makePrisma();
    const app = express();
    app.use(cookieParser());
    app.use(createAuthorizationSnapshotGuard({ prisma }));
    app.get('/orders', (_req, res) => res.json({ ok: true }));

    const token = auth.signToken({
      userId: 'u-w38',
      roles: ['viewer'],
      permissions: ['orders:read'],
      departmentIds: [],
      credentialVersion: 'v1',
    });

    // 1. 停用
    mockUser.status = 'disabled';
    const disabledRes = await request(app).get('/orders').set('Cookie', `bambook_token=${token}`);
    expect(disabledRes.status).toBe(401);
    expect(disabledRes.body.error).toBe('ACCOUNT_DISABLED');
    expectClearedCookie(cookieOf(disabledRes), true);

    // 2. 令牌已撤销
    mockUser.status = 'active';
    mockUser.metadata = { credentialVersion: 'v2' };
    const revokedRes = await request(app).get('/orders').set('Cookie', `bambook_token=${token}`);
    expect(revokedRes.status).toBe(401);
    expect(revokedRes.body.error).toBe('SESSION_REVOKED');
    expectClearedCookie(cookieOf(revokedRes), true);
  });

  it('auth route 的 /logout、/logout-all、/me 与 /refresh 失效分支均以统一安全属性清除 Cookie', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    const prodAuth = createAuthService();
    const prisma = makePrisma();
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/auth', createAuthRouter({ prisma, loginRateLimit: false, requireEmailVerification: false }));

    // 1. 登录并退出当前设备
    const loggedIn = await request(app).post('/auth/login').send({ email: 'w38@example.test', password: 'Current-pass-1', remember: true });
    expect(loggedIn.status).toBe(200);
    const cookieHeader = cookieOf(loggedIn).split(';')[0];
    expect(cookieOf(loggedIn)).toMatch(/;\s*Secure(?:;|$)/);

    const logoutRes = await request(app).post('/auth/logout').set('Cookie', cookieHeader);
    expect(logoutRes.status).toBe(200);
    expectClearedCookie(cookieOf(logoutRes), true);

    // 2. 再次登录并 /logout-all
    const loggedIn2 = await request(app).post('/auth/login').send({ email: 'w38@example.test', password: 'Current-pass-1', remember: true });
    const cookieHeader2 = cookieOf(loggedIn2).split(';')[0];
    const logoutAllRes = await request(app).post('/auth/logout-all').set('Cookie', cookieHeader2);
    expect(logoutAllRes.status).toBe(200);
    expectClearedCookie(cookieOf(logoutAllRes), true);

    // 3. /me 遇到无效 Cookie
    const meInvalid = await request(app).get('/auth/me').set('Cookie', 'bambook_token=corrupt-jwt');
    expect(meInvalid.status).toBe(401);
    expectClearedCookie(cookieOf(meInvalid), true);

    // 4. /refresh 超过 90 天绝对上限
    const expiredMaxAgeToken = prodAuth.signToken({
      userId: 'u-w38',
      roles: [],
      permissions: [],
      departmentIds: [],
      credentialVersion: mockUser.metadata.credentialVersion,
      remember: true,
      sessionId: 's-90d',
      authTime: Math.floor(Date.now() / 1000) - 91 * DAY,
    } as any);
    const refreshExpired = await request(app).post('/auth/refresh').set('Cookie', `bambook_token=${expiredMaxAgeToken}`);
    expect(refreshExpired.status).toBe(401);
    expect(refreshExpired.body.error).toBe('SESSION_EXPIRED');
    expectClearedCookie(cookieOf(refreshExpired), true);

    // 验证签发 token 本身携带有效 JWT（sanity check）
    expect((jwt.decode(loggedIn.body.token) as any).remember).toBe(true);
  });
});

describe('W38-4.3 · accountAccess 邮件发送失败回退 60 秒冷却并保留每小时次数上限', () => {
  let user: any;
  let db: any;
  let records: Map<string, any>;
  let messages: any[];

  const matchesWhere = (record: any, where: any): boolean => {
    if (!where) return true;
    if (Array.isArray(where.OR)) return where.OR.some((branch: any) => matchesWhere(record, branch));
    if (where.id !== undefined && record.id !== where.id) return false;
    if (where.email !== undefined && record.email !== where.email) return false;
    if (where.purpose !== undefined && record.purpose !== where.purpose) return false;
    return true;
  };

  beforeEach(() => {
    messages = [];
    records = new Map();
    user = {
      id: 'emp-w38',
      email: 'emp@example.test',
      status: 'active',
      deletedAt: null,
      platformRole: null,
      companyMembers: [{ status: 'active', company: { status: 'active' } }],
      roles: [{ roleId: 'staff' }],
      metadata: { forceChangePassword: true },
      passwordHash: 'old',
    };
    db = {
      $executeRaw: vi.fn(async () => 0),
      userAccount: {
        findUnique: vi.fn(async () => structuredClone(user)),
        update: vi.fn(async ({ data }: any) => {
          Object.assign(user, structuredClone(data));
          return structuredClone(user);
        }),
      },
      userVerificationCode: {
        create: vi.fn(async ({ data }: any) => {
          const row = { issuedAt: new Date(), attempts: 0, consumedAt: null, ...data };
          records.set(`${row.email}:${row.purpose}`, row);
          return row;
        }),
        deleteMany: vi.fn(async ({ where }: any) => {
          let count = 0;
          for (const [k, row] of [...records.entries()]) {
            if (matchesWhere(row, where)) {
              records.delete(k);
              count++;
            }
          }
          return { count };
        }),
      },
      auditLog: { create: vi.fn(async ({ data }: any) => data) },
    };
    db.$transaction = vi.fn(async (fn: any) => fn(db));
  });

  it('找回密码邮件瞬时失败后立即回退 60s 冷却锁，允许立刻重发；成功后仍强制 60s 冷却', async () => {
    let shouldFail = true;
    const email = {
      isReal: true,
      send: vi.fn(async (msg: any) => {
        if (shouldFail) throw new Error('SMTP connection reset');
        messages.push(msg);
      }),
    } as any;
    const service = createAccountAccessService(db, { publicUrl: 'https://bambook.sylway.cloud', email });

    // 第一次发送失败 → unconfirmed，且 lastAt 已回退为 0，但 count 保留为 1
    const first = await service.deliver(user.id, 'recovery');
    expect(first.status).toBe('unconfirmed');
    expect(user.metadata.accountMailWindow.count).toBe(1);
    expect(user.metadata.accountMailWindow.lastAt).toBe(0);
    expect(Number.isFinite(user.metadata.accountMailWindow.startedAt)).toBe(true);

    // 无需等待 60 秒，立即重发成功 → sent，count 递增为 2，且写入新的 lastAt
    shouldFail = false;
    const second = await service.deliver(user.id, 'recovery');
    expect(second.status).toBe('sent');
    expect(messages).toHaveLength(1);
    expect(user.metadata.accountMailWindow.count).toBe(2);
    expect(user.metadata.accountMailWindow.lastAt).toBeGreaterThan(0);

    // 成功发送后 60 秒冷却严格生效
    const third = await service.deliver(user.id, 'recovery');
    expect(third.status).toBe('cooldown');
    expect(messages).toHaveLength(1);
  });

  it('邀请邮件瞬时失败后同时更新 accountInvitation=unconfirmed 并回退 60s 冷却，立即重发可成功', async () => {
    let attempt = 0;
    const email = {
      isReal: true,
      send: vi.fn(async (msg: any) => {
        attempt += 1;
        if (attempt === 1) throw new Error('SMTP 421 temporary failure');
        messages.push(msg);
      }),
    } as any;
    const service = createAccountAccessService(db, { publicUrl: 'https://bambook.sylway.cloud', email });

    const failed = await service.deliver(user.id, 'invite', 'admin-1', '测试公司');
    expect(failed.status).toBe('unconfirmed');
    expect(user.metadata.accountInvitation).toMatchObject({ status: 'unconfirmed' });
    expect(user.metadata.accountMailWindow.lastAt).toBe(0);
    expect(user.metadata.accountMailWindow.count).toBe(1);

    const resent = await service.deliver(user.id, 'invite', 'admin-1', '测试公司');
    expect(resent.status).toBe('sent');
    expect(user.metadata.accountInvitation).toMatchObject({ status: 'sent' });
    expect(user.metadata.accountMailWindow.count).toBe(2);
    expect(messages).toHaveLength(1);
  });

  it('连续投递失败仍受每小时最多 5 次上限约束，防止 SMTP 异常时无限刷发', async () => {
    const email = {
      isReal: true,
      send: vi.fn(async () => {
        throw new Error('SMTP unreachable');
      }),
    } as any;
    const service = createAccountAccessService(db, { publicUrl: 'https://bambook.sylway.cloud', email });

    for (let i = 1; i <= 5; i++) {
      const res = await service.deliver(user.id, 'recovery');
      expect(res.status).toBe('unconfirmed');
      expect(user.metadata.accountMailWindow.count).toBe(i);
    }

    // 第 6 次即使 lastAt 已回退，也必须被每小时 5 次硬上限拦下
    const sixth = await service.deliver(user.id, 'recovery');
    expect(sixth.status).toBe('cooldown');
    expect(email.send).toHaveBeenCalledTimes(5);
  });

  it('延迟返回的旧失败收尾事务不会覆盖后来成功请求的新 60s 冷却时间', async () => {
    let rejectFirst!: (err: Error) => void;
    let call = 0;
    const email = {
      isReal: true,
      send: vi.fn(async (msg: any) => {
        call += 1;
        if (call === 1) {
          return new Promise<void>((_resolve, reject) => {
            rejectFirst = reject;
          });
        }
        messages.push(msg);
      }),
    } as any;
    const service = createAccountAccessService(db, { publicUrl: 'https://bambook.sylway.cloud', email });

    const firstPending = service.deliver(user.id, 'recovery');
    // 等待第一次事务写入并卡在 email.send
    await vi.waitFor(() => expect(email.send).toHaveBeenCalledTimes(1));
    const firstLastAt = user.metadata.accountMailWindow.lastAt;

    // 模拟 65 秒后第二次发送成功并写入更新的 lastAt
    user.metadata.accountMailWindow.lastAt = firstLastAt - 65_000;
    const second = await service.deliver(user.id, 'recovery');
    expect(second.status).toBe('sent');
    const secondLastAt = user.metadata.accountMailWindow.lastAt;
    expect(secondLastAt).toBeGreaterThan(firstLastAt - 65_000);

    // 现在第一次请求最终超时失败 → CAS 检查发现 lastAt 已不是第一次的 attemptAt，绝不能回退第二次的冷却锁
    rejectFirst(new Error('late timeout'));
    const first = await firstPending;
    expect(first.status).toBe('unconfirmed');
    expect(user.metadata.accountMailWindow.lastAt).toBe(secondLastAt);

    // 紧接着请求仍受第二次成功发送的 60s 冷却保护
    const third = await service.deliver(user.id, 'recovery');
    expect(third.status).toBe('cooldown');
  });
});
