import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { describe, expect, it, vi } from 'vitest';
import { createAuthService } from './service';
import { createAuthRouter } from './route';
import {sessionRevocationStore} from './__tests__/sessionRevocationStore';

function authToken() {
  return createAuthService().signToken({
    userId: 'u1',
    displayName: 'User One',
    roles: ['viewer'],
    permissions: ['orders:read'],
    departmentIds: ['company'],
  });
}

function makeApp(prisma: any, routerOptions: Partial<Parameters<typeof createAuthRouter>[0]> = {}) {
  const app = express();
  app.use(cookieParser());
  app.use(express.json({ limit: '10mb' }));
  app.use('/auth', createAuthRouter({
    prisma: { ...prisma, authSessionRevocation: sessionRevocationStore() },
    requireEmailVerification: false,
    ...routerOptions,
  }));
  return app;
}

describe('auth profile avatar', () => {
  it('updates and returns the current user circular avatar data url', async () => {
    const prisma = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u1', status: 'active', deletedAt: null, metadata: {} }),
        update: vi.fn().mockResolvedValue({
          id: 'u1',
          displayName: 'User One',
          status: 'active',
          email: 'user@example.com',
          avatarUrl: 'data:image/webp;base64,next',
          primaryDeptId: null,
          primaryDepartment: { name: 'Company' },
          roles: [{
            roleId: 'viewer', // Genuine historical role identity; Role.name alone grants no authority.
            departmentId: 'company',
            role: {
              name: 'viewer',
              isSystem: false,
              permissions: [{ permission: { scope: 'orders:read' } }],
            },
          }],
        }),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({}),
      },
      userPermissionOverrides: { findMany: vi.fn().mockResolvedValue([]) },
    };

    const res = await request(makeApp(prisma))
      .patch('/auth/me')
      .set('Authorization', `Bearer ${authToken()}`)
      .send({ avatarUrl: 'data:image/webp;base64,next' });

    expect(res.status).toBe(200);
    expect(prisma.userAccount.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'u1' },
      data: { avatarUrl: 'data:image/webp;base64,next' },
    }));
    expect(res.body.user).toMatchObject({
      id: 'u1',
      avatarUrl: 'data:image/webp;base64,next',
      department: 'Company',
      roles: ['viewer'],
      permissions: ['orders:read'],
    });
  });

  it('rejects oversized or non-image avatar payloads', async () => {
    const prisma = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u1', status: 'active', deletedAt: null, metadata: {} }),
        update: vi.fn(),
      },
      auditLog: { create: vi.fn() },
    };

    const res = await request(makeApp(prisma))
      .patch('/auth/me')
      .set('Authorization', `Bearer ${authToken()}`)
      .send({ avatarUrl: 'data:text/plain;base64,nope' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('INVALID_AVATAR');
    expect(prisma.userAccount.update).not.toHaveBeenCalled();
  });
});

describe('editable avatar profile identities',()=>{
  it.each(['initials:v1:clay','initials:v1:pearl','initials:v1:charcoal','dicebear:v1:gaze:pcharcoal_v13_12_12_test-0:still','dicebear:v1:gaze:ppearl_v13_12_12_test-0:still','person','pattern'])('saves a validated %s avatar on the authenticated account only',async kind=>{
    const {defaultPersonAvatar,personIdentity}=await import('../shared/avatarAppearance');
    const avatarUrl=kind==='person'?personIdentity({...defaultPersonAvatar('u1'),hair:'bun'}):kind==='pattern'?'dicebear:v1:gaze:pblue_v14_12_12_test-0:still':kind;
    const prisma={userAccount:{findUnique:vi.fn().mockResolvedValue({id:'u1',status:'active',deletedAt:null,metadata:{}}),update:vi.fn().mockImplementation(async({data})=>({id:'u1',displayName:'One',status:'active',email:'one@example.com',roles:[],primaryDeptId:null,primaryDepartment:null,...data}))},auditLog:{create:vi.fn().mockResolvedValue({})},userPermissionOverrides:{findMany:vi.fn().mockResolvedValue([])}};
    const response=await request(makeApp(prisma)).patch('/auth/me').set('Authorization',`Bearer ${authToken()}`).send({avatarUrl,userId:'someone-else'});
    expect(response.status).toBe(200);expect(response.body.user.avatarUrl).toBe(avatarUrl);
    expect(prisma.userAccount.update).toHaveBeenCalledWith(expect.objectContaining({where:{id:'u1'},data:{avatarUrl}}));
  });
  it.each(['initials:v1:unknown','dicebear:v1:glass:punknown_v8_12_12_test-0:still','dicebear:v1:glass:punknown_v9_12_12_test-0:still','person:v1:%XX','person:v1:'+encodeURIComponent('{"seed":"test","svg":"<script>"}')])('rejects malformed custom identities: %s',async avatarUrl=>{
    const prisma={userAccount:{findUnique:vi.fn().mockResolvedValue({id:'u1',status:'active',deletedAt:null,metadata:{}}),update:vi.fn()},auditLog:{create:vi.fn()}};
    const response=await request(makeApp(prisma)).patch('/auth/me').set('Authorization',`Bearer ${authToken()}`).send({avatarUrl});
    expect(response.status).toBe(400);expect(prisma.userAccount.update).not.toHaveBeenCalled();
  });
});

describe('auth write rate limiting and handler-level revocation hardening', () => {
  it('blocks login password spraying across distinct accounts from the same IP with 429', async () => {
    const prisma = {
      userAccount: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    };
    const app = makeApp(prisma, {
      loginRateLimit: { windowMs: 60_000, maxFailures: 5, ipWindowMs: 60_000, ipMaxFailures: 3 },
    });

    for (let i = 0; i < 3; i += 1) {
      const r = await request(app).post('/auth/login').send({ email: `spray-${i}@example.test`, password: 'WrongPassword1' });
      expect(r.status).toBe(401);
    }
    const blocked = await request(app).post('/auth/login').send({ email: 'brand-new-target@example.test', password: 'WrongPassword1' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe('RATE_LIMITED');
    expect(blocked.headers['retry-after']).toBeTruthy();
    expect(prisma.userAccount.findFirst).toHaveBeenCalledTimes(3);
  });

  it('rate limits POST /register per IP via registerRateLimit', async () => {
    const prisma = {
      userAccount: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation(async ({ data }: any) => data),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const app = makeApp(prisma, { registerRateLimit: { windowMs: 60_000, maxRequests: 2 } });

    const r1 = await request(app).post('/auth/register').send({ email: 'reg1@example.test', password: 'Password123', displayName: 'Reg One' });
    const r2 = await request(app).post('/auth/register').send({ email: 'reg2@example.test', password: 'Password123', displayName: 'Reg Two' });
    const r3 = await request(app).post('/auth/register').send({ email: 'reg3@example.test', password: 'Password123', displayName: 'Reg Three' });
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
    expect(r3.body.error).toBe('RATE_LIMITED');
    expect(prisma.userAccount.create).toHaveBeenCalledTimes(2);
  });

  it('rate limits repeated wrong currentPassword across POST /change-password and POST /change-email', async () => {
    const auth = createAuthService();
    const passwordHash = await auth.hashPassword('CorrectPass123');
    const user = {
      id: 'u-rate',
      email: 'rate@example.test',
      displayName: 'Rate User',
      status: 'active',
      deletedAt: null,
      passwordHash,
      metadata: {},
    };
    const prisma = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue(user),
        findFirst: vi.fn().mockResolvedValue(null),
        update: vi.fn().mockResolvedValue(user),
      },
    };
    const app = makeApp(prisma, { passwordVerifyRateLimit: { windowMs: 60_000, maxFailures: 3 } });
    const token = auth.signToken({
      userId: user.id,
      displayName: user.displayName,
      roles: ['viewer'],
      permissions: [],
      departmentIds: [],
    });

    // 2 failures on change-password + 1 failure on change-email reaches shared threshold 3
    for (let i = 0; i < 2; i += 1) {
      const r = await request(app)
        .post('/auth/change-password')
        .set('Authorization', `Bearer ${token}`)
        .send({ currentPassword: 'WrongPassword1', newPassword: 'NewPassword456' });
      expect(r.status).toBe(401);
    }
    const r3 = await request(app)
      .post('/auth/change-email')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'WrongPassword1', newEmail: 'next@example.test', code: '123456' });
    expect(r3.status).toBe(401);

    // 4th attempt on either endpoint is blocked with 429 before password verification
    const blockedPwd = await request(app)
      .post('/auth/change-password')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'CorrectPass123', newPassword: 'NewPassword456' });
    expect(blockedPwd.status).toBe(429);
    expect(blockedPwd.body.error).toBe('RATE_LIMITED');

    const blockedEmail = await request(app)
      .post('/auth/change-email')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'CorrectPass123', newEmail: 'next@example.test', code: '123456' });
    expect(blockedEmail.status).toBe(429);
    expect(blockedEmail.body.error).toBe('RATE_LIMITED');
    expect(prisma.userAccount.update).not.toHaveBeenCalled();
  });

  it.each([
    ['disabled', { status: 'disabled', deletedAt: null, metadata: {} }, 'UNAUTHORIZED'],
    ['deleted', { status: 'active', deletedAt: new Date(), metadata: {} }, 'UNAUTHORIZED'],
    ['credentialVersion_mismatch', { status: 'active', deletedAt: null, metadata: { credentialVersion: 'v2' } }, 'SESSION_REVOKED'],
    ['credentialIssuedAt_revoked', { status: 'active', deletedAt: null, metadata: { sessionsRevokedAt: new Date(Date.now() - 60_000).toISOString() } }, 'SESSION_REVOKED'],
  ])('immediately rejects %s token at PATCH /me, POST /change-password, and POST /change-email', async (mode, accountState, expectedError) => {
    const auth = createAuthService();
    const passwordHash = await auth.hashPassword('CorrectPass123');
    const nowSec = Math.floor(Date.now() / 1000);
    const token = auth.signToken({
      userId: 'u-rev',
      displayName: 'Revoked User',
      roles: ['viewer'],
      permissions: [],
      departmentIds: [],
      credentialVersion: 'v1',
      // 模拟续签令牌：iat 是当前秒，但原始 credentialIssuedAt 早于 sessionsRevokedAt
      credentialIssuedAt: mode === 'credentialIssuedAt_revoked' ? nowSec - 120 : nowSec,
    } as any);
    const prisma = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'u-rev',
          email: 'rev@example.test',
          passwordHash,
          ...accountState,
        }),
        update: vi.fn(),
      },
    };
    const app = makeApp(prisma);

    const patchMe = await request(app)
      .patch('/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ displayName: 'Should Fail' });
    expect(patchMe.status).toBe(401);
    expect(patchMe.body.error).toBe(expectedError);

    const changePwd = await request(app)
      .post('/auth/change-password')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'CorrectPass123', newPassword: 'NewPassword456' });
    expect(changePwd.status).toBe(401);
    expect(changePwd.body.error).toBe(expectedError);

    const changeEmail = await request(app)
      .post('/auth/change-email')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'CorrectPass123', newEmail: 'new@example.test', code: '123456' });
    expect(changeEmail.status).toBe(401);
    expect(changeEmail.body.error).toBe(expectedError);

    expect(prisma.userAccount.update).not.toHaveBeenCalled();
  });
});

describe('login anti-enumeration and duplicate displayName protection', () => {
  function makeLoginPrisma(users: Array<Record<string, any>>) {
    const matchOr = (u: Record<string, any>, orList: any[] = []) =>
      orList.some((clause) => {
        if (clause.email?.equals) {
          return String(u.email || '').toLowerCase() === String(clause.email.equals).toLowerCase();
        }
        if (clause.displayName?.equals) {
          return String(u.displayName || '').toLowerCase() === String(clause.displayName.equals).toLowerCase();
        }
        return false;
      });

    const filterUsers = (where: any) =>
      users
        .filter((u) => {
          if (where.deletedAt === null && u.deletedAt != null) return false;
          if (typeof where.status === 'string' && u.status !== where.status) return false;
          if (where.status?.not !== undefined && u.status === where.status.not) return false;
          if (where.email?.equals && String(u.email || '').toLowerCase() !== String(where.email.equals).toLowerCase()) return false;
          if (Array.isArray(where.OR) && !matchOr(u, where.OR)) return false;
          return true;
        })
        .sort((a, b) => {
          const ta = a.createdAt instanceof Date ? a.createdAt.getTime() : 0;
          const tb = b.createdAt instanceof Date ? b.createdAt.getTime() : 0;
          if (ta !== tb) return ta - tb;
          return String(a.id).localeCompare(String(b.id));
        });

    return {
      userAccount: {
        findFirst: vi.fn(async ({ where }: any) => filterUsers(where)[0] ?? null),
        findMany: vi.fn(async ({ where, take }: any) => {
          const matched = filterUsers(where);
          return typeof take === 'number' ? matched.slice(0, take) : matched;
        }),
        findUnique: vi.fn(async ({ where }: any) => users.find((u) => u.id === where.id) ?? null),
        update: vi.fn(async ({ where, data }: any) => {
          const target = users.find((u) => u.id === where.id);
          if (target) Object.assign(target, data);
          return target;
        }),
      },
      companyMember: {
        findMany: vi.fn(async () => []),
        count: vi.fn(async () => 0),
      },
      auditLog: { create: vi.fn(async () => ({})) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      userPermissionGrant: { findMany: vi.fn(async () => []) },
      personalPermissionGrant: { findMany: vi.fn(async () => []) },
    };
  }

  it.each([
    ['pending', 'PENDING_APPROVAL'],
    ['rejected', 'REJECTED'],
    ['disabled', 'DISABLED'],
    ['suspended', 'INACTIVE'],
  ])('checks password before revealing %s account status and rate-limits wrong guesses', async (status, expectedError) => {
    const passwordHash = bcrypt.hashSync('RealPassword123!', 4);
    const prisma = makeLoginPrisma([
      {
        id: `u-${status}`,
        email: `${status}@example.test`,
        displayName: `User ${status}`,
        status,
        deletedAt: null,
        passwordHash,
        roles: [],
        primaryDepartment: null,
        metadata: {},
      },
    ]);
    const app = makeApp(prisma, {
      loginRateLimit: { windowMs: 60_000, maxFailures: 2, ipWindowMs: 60_000, ipMaxFailures: 10 },
    });

    // 错误密码：绝不能泄露账号状态，统一返回 401 INVALID_CREDENTIALS，并计入限流
    const wrong1 = await request(app).post('/auth/login').send({ email: `${status}@example.test`, password: 'WrongPassword1' });
    expect(wrong1.status).toBe(401);
    expect(wrong1.body.error).toBe('INVALID_CREDENTIALS');

    const wrong2 = await request(app).post('/auth/login').send({ email: `${status}@example.test`, password: 'WrongPassword2' });
    expect(wrong2.status).toBe(401);
    expect(wrong2.body.error).toBe('INVALID_CREDENTIALS');

    // 第 3 次被限流拦截（429），证明错误密码对非活跃账号也严格执行防爆破限流
    const rateLimited = await request(app).post('/auth/login').send({ email: `${status}@example.test`, password: 'RealPassword123!' });
    expect(rateLimited.status).toBe(429);
    expect(rateLimited.body.error).toBe('RATE_LIMITED');

    // 换未限流实例：输入正确密码后才返回具体账号状态提示
    const freshApp = makeApp(prisma, { loginRateLimit: false });
    const right = await request(freshApp).post('/auth/login').send({ email: `${status}@example.test`, password: 'RealPassword123!' });
    expect(right.status).toBe(403);
    expect(right.body.error).toBe(expectedError);
  });

  it('prevents pending/rejected/disabled same-name accounts (e.g. /register/join) from hijacking or DoSing an active owner login', async () => {
    const ownerHash = bcrypt.hashSync('OwnerSecret123!', 4);
    const attackerHash = bcrypt.hashSync('AttackerPass123!', 4);
    const prisma = makeLoginPrisma([
      // id 字典序更靠前的恶意 pending 账号和离职 disabled/rejected 账号
      {
        id: 'u-001-attacker-pending',
        email: 'attacker@evil.test',
        displayName: '王总',
        status: 'pending',
        deletedAt: null,
        passwordHash: attackerHash,
        roles: [],
        primaryDepartment: null,
        metadata: {},
      },
      {
        id: 'u-002-old-disabled',
        email: 'old-wang@company.test',
        displayName: '王总',
        status: 'disabled',
        deletedAt: null,
        passwordHash: attackerHash,
        roles: [],
        primaryDepartment: null,
        metadata: {},
      },
      {
        id: 'u-003-rejected',
        email: 'rej-wang@company.test',
        displayName: '王总',
        status: 'rejected',
        deletedAt: null,
        passwordHash: attackerHash,
        roles: [],
        primaryDepartment: null,
        metadata: {},
      },
      {
        id: 'u-999-real-owner',
        email: 'boss@company.test',
        displayName: '王总',
        status: 'active',
        deletedAt: null,
        passwordHash: ownerHash,
        roles: [],
        primaryDepartment: null,
        metadata: {},
      },
    ]);
    const app = makeApp(prisma, { loginRateLimit: false });

    // 老板用姓名登录完全不受同名 pending/disabled/rejected 账号干扰
    const ownerLogin = await request(app).post('/auth/login').send({ identifier: '王总', password: 'OwnerSecret123!' });
    expect(ownerLogin.status).toBe(200);
    expect(ownerLogin.body.user.id).toBe('u-999-real-owner');

    // 攻击者用老板姓名 + 攻击者自己的密码登录：仅命中 active 老板并验密失败，不泄露 pending 状态
    const attackerTry = await request(app).post('/auth/login').send({ identifier: '王总', password: 'AttackerPass123!' });
    expect(attackerTry.status).toBe(401);
    expect(attackerTry.body.error).toBe('INVALID_CREDENTIALS');
  });

  it('allows an active owner to log in by displayName even when an attacker creates an active same-name account (e.g. /register/company or rename), and prevents cross-tenant oracle on wrong passwords', async () => {
    const ownerPass = bcrypt.hashSync('OwnerRealPass123!', 4);
    const attackerPass = bcrypt.hashSync('AttackerShellPass123!', 4);
    const prisma = makeLoginPrisma([
      {
        id: 'u-001-attacker-active',
        email: 'shell@attacker.test',
        displayName: '张伟',
        status: 'active',
        deletedAt: null,
        passwordHash: attackerPass,
        roles: [],
        primaryDepartment: null,
        metadata: {},
      },
      {
        id: 'u-999-owner-active',
        email: 'owner@company-a.test',
        displayName: '张伟',
        status: 'active',
        deletedAt: null,
        passwordHash: ownerPass,
        roles: [],
        primaryDepartment: null,
        metadata: {},
      },
    ]);
    const app = makeApp(prisma, {
      loginRateLimit: { windowMs: 60_000, maxFailures: 2, ipWindowMs: 60_000, ipMaxFailures: 10 },
    });

    // ① 攻击者建活跃同名账号存在时，真老板仍可用姓名+正确密码登录到自己账号
    const ownerLogin = await request(app).post('/auth/login').send({ identifier: '张伟', password: 'OwnerRealPass123!' });
    expect(ownerLogin.status).toBe(200);
    expect(ownerLogin.body.user.id).toBe('u-999-owner-active');
    expect(prisma.userAccount.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 5,
    }));

    // ② 错误密码时响应与「无此人」完全一致（401 INVALID_CREDENTIALS），绝不在验密前泄露 409，并计入限流
    const wrongForDuplicate = await request(app).post('/auth/login').send({ identifier: '张伟', password: 'WrongPassword1!' });
    const wrongForMissing = await request(app).post('/auth/login').send({ identifier: '查无此人', password: 'WrongPassword1!' });
    expect(wrongForDuplicate.status).toBe(401);
    expect(wrongForMissing.status).toBe(401);
    expect(wrongForDuplicate.body).toEqual(wrongForMissing.body);
    expect(wrongForDuplicate.body.error).toBe('INVALID_CREDENTIALS');

    const wrongSecond = await request(app).post('/auth/login').send({ identifier: '张伟', password: 'WrongPassword2!' });
    expect(wrongSecond.status).toBe(401);
    const blockedThird = await request(app).post('/auth/login').send({ identifier: '张伟', password: 'OwnerRealPass123!' });
    expect(blockedThird.status).toBe(429);
    expect(blockedThird.body.error).toBe('RATE_LIMITED');
  });

  it('returns 409 AMBIGUOUS_LOGIN_IDENTIFIER only when >= 2 active same-name accounts both match the password, and allows email login', async () => {
    const sharedHash = bcrypt.hashSync('SamePassword123!', 4);
    const prisma = makeLoginPrisma([
      {
        id: 'u-a',
        email: 'lihua@company-a.test',
        displayName: '李华',
        status: 'active',
        deletedAt: null,
        passwordHash: sharedHash,
        roles: [],
        primaryDepartment: null,
        metadata: {},
      },
      {
        id: 'u-b',
        email: 'lihua@company-b.test',
        displayName: '李华',
        status: 'active',
        deletedAt: null,
        passwordHash: sharedHash,
        roles: [],
        primaryDepartment: null,
        metadata: {},
      },
    ]);
    const app = makeApp(prisma, { loginRateLimit: false });

    // ③ 两个活跃同名且密码都对才返回 409，彻底杜绝串号
    const ambiguous = await request(app).post('/auth/login').send({ identifier: '李华', password: 'SamePassword123!' });
    expect(ambiguous.status).toBe(409);
    expect(ambiguous.body.error).toBe('AMBIGUOUS_LOGIN_IDENTIFIER');
    expect(ambiguous.body.message).toContain('邮箱');

    // 改用邮箱登录精确命中对应租户账号
    const byEmailB = await request(app).post('/auth/login').send({ identifier: 'lihua@company-b.test', password: 'SamePassword123!' });
    expect(byEmailB.status).toBe(200);
    expect(byEmailB.body.user.id).toBe('u-b');
  });

  it('keeps earliest-created owner inside the 5-candidate window even when 6 newer active same-name shell accounts are registered', async () => {
    const ownerHash = bcrypt.hashSync('EarliestOwnerPass123!', 4);
    const shellHash = bcrypt.hashSync('ShellAccountPass123!', 4);
    const baseTime = Date.UTC(2026, 0, 1);
    const shells = Array.from({ length: 6 }, (_, i) => ({
      // 故意让空壳号 id 字典序靠前，验证真正按 createdAt 升序保护老账号而非随机 UUID 字典序
      id: `000-shell-${i}`,
      email: `shell-${i}@attacker.test`,
      displayName: '陈总',
      status: 'active',
      deletedAt: null,
      createdAt: new Date(baseTime + (i + 1) * 60_000),
      passwordHash: shellHash,
      roles: [],
      primaryDepartment: null,
      metadata: {},
    }));
    const owner = {
      id: 'zzz-real-owner',
      email: 'owner@real-company.test',
      displayName: '陈总',
      status: 'active',
      deletedAt: null,
      createdAt: new Date(baseTime),
      passwordHash: ownerHash,
      roles: [],
      primaryDepartment: null,
      metadata: {},
    };
    const prisma = makeLoginPrisma([...shells, owner]);
    const app = makeApp(prisma, { loginRateLimit: false });

    // 最早创建的真老板仍在前 5 候选窗内，用姓名 + 正确密码直接 200 登录成功
    const ownerRes = await request(app).post('/auth/login').send({ identifier: '陈总', password: 'EarliestOwnerPass123!' });
    expect(ownerRes.status).toBe(200);
    expect(ownerRes.body.user.id).toBe('zzz-real-owner');

    // 错误密码仍与无此人返回完全一致的 401
    const wrongRes = await request(app).post('/auth/login').send({ identifier: '陈总', password: 'WrongPassword1!' });
    const missingRes = await request(app).post('/auth/login').send({ identifier: '不存在的名字', password: 'WrongPassword1!' });
    expect(wrongRes.status).toBe(401);
    expect(wrongRes.body).toEqual(missingRes.body);

    // 落在 5 个候选窗之外的第 6+ 个后建账号，使用邮箱仍可正常登录
    const lateShellByEmail = await request(app).post('/auth/login').send({ identifier: 'shell-5@attacker.test', password: 'ShellAccountPass123!' });
    expect(lateShellByEmail.status).toBe(200);
    expect(lateShellByEmail.body.user.id).toBe('000-shell-5');
  });

  it('does not disclose duplicate inactive displayNames before password verification', async () => {
    const pass = bcrypt.hashSync('InactivePass123!', 4);
    const prisma = makeLoginPrisma([
      {
        id: 'u-inact-1',
        email: 'one@example.test',
        displayName: '重名离职',
        status: 'disabled',
        deletedAt: null,
        passwordHash: pass,
        roles: [],
        primaryDepartment: null,
        metadata: {},
      },
      {
        id: 'u-inact-2',
        email: 'two@example.test',
        displayName: '重名离职',
        status: 'pending',
        deletedAt: null,
        passwordHash: pass,
        roles: [],
        primaryDepartment: null,
        metadata: {},
      },
    ]);
    const app = makeApp(prisma, { loginRateLimit: false });

    const res = await request(app).post('/auth/login').send({ identifier: '重名离职', password: 'WrongPassword1' });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('INVALID_CREDENTIALS');
  });

  it('rejects non-string password payloads with 400 VALIDATION_FAILED', async () => {
    const prisma = makeLoginPrisma([]);
    const app = makeApp(prisma, { loginRateLimit: false });
    const res = await request(app).post('/auth/login').send({ email: 'a@b.test', password: { $ne: '' } });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('VALIDATION_FAILED');
  });
});

describe('Wave 28 Track 1: PATCH /me tenant/platformCompany context & POST /logout-all revocation hardening', () => {
  it('PATCH /me succeeds for a multi-tenant member without AsyncLocalStorage context and preserves session cookie', async () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    const roleId = `role-sales@${companyId}`;
    const token = createAuthService().signToken({
      userId: 'u1',
      companyId,
      displayName: '旧名',
      roles: ['sales'],
      roleIds: [roleId],
      permissions: ['orders:read'],
      departmentIds: ['dept-1'],
    });
    const prisma = {
      companyMember: {
        findFirst: vi.fn(async ({ where }: any) => (
          where.userId === 'u1' && where.companyId === companyId && where.status === 'active'
            ? { companyId, userId: 'u1', status: 'active', company: { id: companyId, name: '甲公司', status: 'active' } }
            : where.userId === 'u1' && !where.companyId
              ? { companyId, userId: 'u1', status: 'active' }
              : null
        )),
      },
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u1', status: 'active', deletedAt: null, metadata: {} }),
        update: vi.fn().mockResolvedValue({
          id: 'u1',
          displayName: '林新名',
          status: 'active',
          deletedAt: null,
          email: 'sales@company-a.test',
          avatarUrl: null,
          primaryDeptId: 'dept-1',
          primaryDepartment: { id: 'dept-1', companyId, name: '业务部' },
          metadata: {},
          roles: [{
            roleId,
            departmentId: 'dept-1',
            department: { id: 'dept-1', companyId, name: '业务部' },
            role: {
              id: roleId,
              companyId,
              code: 'role-sales',
              name: '业务员',
              isSystem: true,
              permissions: [{ permission: { scope: 'orders:read' } }],
            },
          }],
        }),
      },
      userPermissionOverrides: { findMany: vi.fn().mockResolvedValue([]) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    // 不包 runWithCompanyContext（复现 Mist 独立服务无 AsyncLocalStorage 租户上下文的场景）
    const res = await request(makeApp(prisma))
      .patch('/auth/me')
      .set('Cookie', `bambook_token=${token}`)
      .send({ displayName: '林新名' });

    expect(res.status).toBe(200);
    expect(String(res.headers['set-cookie'] ?? '')).not.toContain('Expires=Thu, 01 Jan 1970');
    expect(res.body.user).toMatchObject({
      id: 'u1',
      companyId,
      displayName: '林新名',
      roleIds: [roleId],
      roleLabels: [{ id: roleId, name: '业务员' }],
      permissions: ['orders:read'],
    });
    expect(prisma.companyMember.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: 'u1', companyId, status: 'active' }),
    }));
  });

  it('PATCH /me preserves platformCompany context and platform admin roleLabels during management session', async () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    const platformCompany = { companyId, companyName: '甲公司', startedAt: '2026-12-01T00:00:00Z' };
    const token = createAuthService().signToken({
      userId: 'p1',
      companyId,
      platformCompany,
      displayName: '平台原名',
      roles: ['owner', 'admin'],
      roleIds: [`role-super-admin@${companyId}`],
      permissions: ['users:admin'],
      departmentIds: [],
    });
    const prisma = {
      company: {
        findFirst: vi.fn(async ({ where }: any) => (where.id === companyId ? { id: companyId, name: '甲公司', status: 'active' } : null)),
      },
      companyMember: { findFirst: vi.fn(async () => null) },
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'p1', status: 'active', deletedAt: null, platformRole: 'platform_admin', metadata: {} }),
        update: vi.fn().mockResolvedValue({
          id: 'p1',
          displayName: '平台新名',
          email: 'platform@sylway.test',
          avatarUrl: null,
          status: 'active',
          deletedAt: null,
          platformRole: 'platform_admin',
          primaryDeptId: null,
          primaryDepartment: null,
          metadata: {},
          roles: [],
        }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const res = await request(makeApp(prisma))
      .patch('/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ displayName: '平台新名' });

    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({
      id: 'p1',
      companyId,
      displayName: '平台新名',
      platformRole: 'platform_admin',
      platformCompany,
      roleIds: [`role-super-admin@${companyId}`],
      roleLabels: [{ id: `role-super-admin@${companyId}`, name: '平台管理员' }],
    });
  });

  it('POST /logout-all rejects revoked JWTs (credentialVersion mismatch & sessionsRevokedAt) with 401 SESSION_REVOKED without mutating DB', async () => {
    const auth = createAuthService();
    const nowSec = Math.floor(Date.now() / 1000);
    const currentMetadata = {
      credentialVersion: 'ver-2',
      sessionsRevokedAt: new Date((nowSec - 30) * 1000).toISOString(),
    };
    const prisma = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u1', status: 'active', deletedAt: null, metadata: currentMetadata }),
        update: vi.fn(),
      },
      auditLog: { create: vi.fn() },
    };
    const app = makeApp(prisma);

    // 1. 旧 credentialVersion 泄露令牌不得触发全设备登出 DoS
    const oldVersionToken = auth.signToken({
      userId: 'u1',
      roles: ['viewer'],
      permissions: [],
      departmentIds: [],
      credentialVersion: 'ver-1',
    } as any);
    const r1 = await request(app).post('/auth/logout-all').set('Authorization', `Bearer ${oldVersionToken}`);
    expect(r1.status).toBe(401);
    expect(r1.body.error).toBe('SESSION_REVOKED');

    // 2. 续签过但 credentialIssuedAt 早于 sessionsRevokedAt 的旧令牌同样被拒
    const oldIssuedToken = auth.signToken({
      userId: 'u1',
      roles: ['viewer'],
      permissions: [],
      departmentIds: [],
      credentialVersion: 'ver-2',
      credentialIssuedAt: nowSec - 120,
    } as any);
    const r2 = await request(app).post('/auth/logout-all').set('Authorization', `Bearer ${oldIssuedToken}`);
    expect(r2.status).toBe(401);
    expect(r2.body.error).toBe('SESSION_REVOKED');

    expect(prisma.userAccount.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('POST /logout-all rejects customer tokens and disabled/deleted/missing accounts without writing to DB', async () => {
    const auth = createAuthService();
    const prisma = {
      userAccount: {
        findUnique: vi.fn(),
        update: vi.fn(),
      },
      auditLog: { create: vi.fn() },
    };
    const app = makeApp(prisma);

    // 1. 客户门户令牌（即使伪造 userId 字段）被拒，不触库
    const customerToken = auth.signToken({
      kind: 'customer',
      customerUserId: 'cu1',
      userId: 'u1',
      roles: [],
      permissions: [],
      departmentIds: [],
    } as any);
    const rCustomer = await request(app).post('/auth/logout-all').set('Authorization', `Bearer ${customerToken}`);
    expect(rCustomer.status).toBe(401);
    expect(rCustomer.body.error).toBe('UNAUTHORIZED');
    expect(prisma.userAccount.findUnique).not.toHaveBeenCalled();

    // 2. 停用、软删、不存在账号均返回 401 且禁止写库
    const validToken = authToken();
    for (const account of [
      { id: 'u1', status: 'disabled', deletedAt: null, metadata: {} },
      { id: 'u1', status: 'active', deletedAt: BigInt(12345), metadata: {} },
      null,
    ]) {
      prisma.userAccount.findUnique.mockResolvedValueOnce(account);
      const res = await request(app).post('/auth/logout-all').set('Authorization', `Bearer ${validToken}`);
      expect(res.status).toBe(401);
      expect(res.body.error).toBe('UNAUTHORIZED');
    }
    expect(prisma.userAccount.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('returns user-facing Chinese messages without raw English leaks on auth errors', async () => {
    const auth = createAuthService();
    const passwordHash = await auth.hashPassword('CorrectPass123');
    const prisma = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'u1',
          email: 'u1@test.local',
          status: 'active',
          deletedAt: null,
          passwordHash,
          metadata: {},
        }),
      },
    };
    const app = makeApp(prisma);

    const noLogin = await request(app).get('/auth/me');
    expect(noLogin.status).toBe(401);
    expect(noLogin.body.error).toBe('UNAUTHORIZED');
    expect(noLogin.body.message).toBe('请先登录。');

    const badToken = await request(app).get('/auth/me').set('Authorization', 'Bearer invalid.jwt.token');
    expect(badToken.status).toBe(401);
    expect(badToken.body.error).toBe('UNAUTHORIZED');
    expect(badToken.body.message).toContain('登录凭证已过期或无效');

    const missingCreds = await request(app).post('/auth/login').send({ email: '', password: '' });
    expect(missingCreds.status).toBe(400);
    expect(missingCreds.body.error).toBe('VALIDATION_FAILED');
    expect(missingCreds.body.message).toBe('请填写姓名/邮箱和密码。');

    const wrongPwd = await request(app)
      .post('/auth/change-password')
      .set('Authorization', `Bearer ${authToken()}`)
      .send({ currentPassword: 'WrongPassword1', newPassword: 'NewPassword22' });
    expect(wrongPwd.status).toBe(401);
    expect(wrongPwd.body.error).toBe('INVALID_CREDENTIALS');
    expect(wrongPwd.body.message).toBe('当前密码不正确。');

    prisma.userAccount.findUnique.mockResolvedValueOnce({ id: 'u1', status: 'disabled', deletedAt: null, metadata: {} });
    const disabledMe = await request(app).get('/auth/me').set('Authorization', `Bearer ${authToken()}`);
    expect(disabledMe.status).toBe(401);
    expect(disabledMe.body.error).toBe('UNAUTHORIZED');
    expect(disabledMe.body.message).toContain('账号已被停用');
  });

  it('validates displayName type, non-empty trim, and max length (120) on POST /register and PATCH /me', async () => {
    const prisma: any = {
      userAccount: {
        findFirst: vi.fn().mockResolvedValue(null),
        findUnique: vi.fn().mockResolvedValue({ id: 'u1', status: 'active', deletedAt: null, metadata: {} }),
        create: vi.fn().mockImplementation(async ({ data }: any) => ({ id: 'u-new', ...data })),
        update: vi.fn().mockImplementation(async ({ data }: any) => ({
          id: 'u1',
          email: 'u1@example.test',
          status: 'active',
          roles: [],
          primaryDeptId: null,
          primaryDepartment: null,
          ...data,
        })),
      },
      userPermissionOverrides: { findMany: vi.fn().mockResolvedValue([]) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const app = makeApp(prisma);

    for (const bad of [123, ['数组'], { name: 'obj' }, '   ', '名'.repeat(121)]) {
      const regRes = await request(app)
        .post('/auth/register')
        .send({ email: 'valid@example.test', password: 'Password123', displayName: bad });
      expect(regRes.status).toBe(400);
      expect(regRes.body.error).toBe('VALIDATION_FAILED');

      const patchRes = await request(app)
        .patch('/auth/me')
        .set('Authorization', `Bearer ${authToken()}`)
        .send({ displayName: bad });
      expect(patchRes.status).toBe(400);
      expect(patchRes.body.error).toBe('VALIDATION_FAILED');
    }
    expect(prisma.userAccount.create).not.toHaveBeenCalled();
    expect(prisma.userAccount.update).not.toHaveBeenCalled();

    const okReg = await request(app)
      .post('/auth/register')
      .send({ email: 'trim@example.test', password: 'Password123', displayName: '  林澈  ' });
    expect(okReg.status).toBe(200);
    expect(prisma.userAccount.create.mock.calls[0][0].data.displayName).toBe('林澈');

    const okPatch = await request(app)
      .patch('/auth/me')
      .set('Authorization', `Bearer ${authToken()}`)
      .send({ displayName: '  林澄  ' });
    expect(okPatch.status).toBe(200);
    expect(prisma.userAccount.update.mock.calls[0][0].data.displayName).toBe('林澄');
  });
});

describe('W157 auth security hardening regressions', () => {
  it('GET /companies and POST /switch-company reject customer and empty-userId tokens with 401 (guard + handler fallback)', async () => {
    const auth = createAuthService();
    const prisma: any = {
      userAccount: { findUnique: vi.fn() },
      companyMember: { findMany: vi.fn(), findFirst: vi.fn() },
    };
    const app = makeApp(prisma);
    const badTokens = [
      auth.signToken({ userId: '', roles: [], permissions: [], departmentIds: [] } as any),
      auth.signToken({ userId: '   ', roles: [], permissions: [], departmentIds: [] } as any),
      auth.signToken({ userId: 'cust-1', kind: 'customer', roles: [], permissions: [], departmentIds: [] } as any),
    ];
    for (const bad of badTokens) {
      const companiesRes = await request(app).get('/auth/companies').set('Authorization', `Bearer ${bad}`);
      expect(companiesRes.status).toBe(401);
      expect(companiesRes.body.error).toBe('UNAUTHORIZED');

      const switchRes = await request(app)
        .post('/auth/switch-company')
        .set('Authorization', `Bearer ${bad}`)
        .send({ companyId: 'co-1' });
      expect(switchRes.status).toBe(401);
      expect(switchRes.body.error).toBe('UNAUTHORIZED');
    }
    expect(prisma.userAccount.findUnique).not.toHaveBeenCalled();
    expect(prisma.companyMember.findFirst).not.toHaveBeenCalled();

    // Also verify handler-level fallback directly (in case createCurrentSessionGuard is bypassed)
    const router = createAuthRouter({
      prisma: { ...prisma, authSessionRevocation: sessionRevocationStore() },
      requireEmailVerification: false,
    });
    const layers = (router as any).stack.filter((l: any) => l.route?.path === '/companies' || l.route?.path === '/switch-company');
    expect(layers).toHaveLength(2);
    for (const bad of badTokens) {
      for (const layer of layers) {
        const setCookieCalls: unknown[][] = [];
        let statusCode = 200;
        let body: any = null;
        const req: any = {
          headers: { authorization: `Bearer ${bad}` },
          cookies: {},
          body: { companyId: 'co-1' },
        };
        const res: any = {
          status(code: number) { statusCode = code; return this; },
          json(payload: any) { body = payload; return this; },
          cookie(...args: unknown[]) { setCookieCalls.push(args); return this; },
          clearCookie(...args: unknown[]) { setCookieCalls.push(['clear', ...args]); return this; },
          set() { return this; },
        };
        await new Promise<void>((resolve, reject) => {
          layer.route.stack[0].handle(req, res, (err: any) => (err ? reject(err) : resolve()));
          setImmediate(resolve);
        });
        expect(statusCode).toBe(401);
        expect(body?.error).toBe('UNAUTHORIZED');
        expect(setCookieCalls.length).toBeGreaterThan(0);
      }
    }
    expect(prisma.userAccount.findUnique).not.toHaveBeenCalled();
    expect(prisma.companyMember.findFirst).not.toHaveBeenCalled();
  });

  it('POST /refresh returns serialized user DTO without leaking internal JWT fields', async () => {
    const auth = createAuthService();
    const userRow = {
      id: 'u-ref',
      displayName: 'Refresh User',
      email: 'refresh@example.test',
      avatarUrl: null,
      status: 'active',
      deletedAt: null,
      platformRole: null,
      primaryDeptId: null,
      primaryDepartment: null,
      metadata: { credentialVersion: 'cv-secret-123' },
      roles: [{
        roleId: 'role-sales',
        departmentId: null,
        department: null,
        role: {
          id: 'role-sales',
          name: '销售',
          isSystem: true,
          permissions: [{ permission: { scope: 'orders:read' } }],
        },
      }],
    };
    const prisma: any = {
      userAccount: { findFirst: vi.fn().mockResolvedValue(userRow) },
      userPermissionOverrides: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const app = makeApp(prisma);
    const token = auth.signToken({
      userId: userRow.id,
      displayName: userRow.displayName,
      roles: ['sales'],
      roleIds: ['role-sales'],
      permissions: ['orders:read'],
      departmentIds: ['company'],
      credentialVersion: 'cv-secret-123',
      sessionId: 'sess-secret-456',
      authTime: Math.floor(Date.now() / 1000) - 60,
      remember: true,
      permissionCeiling: ['orders:read'],
    } as any);

    const res = await request(app).post('/auth/refresh').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({
      id: 'u-ref',
      displayName: 'Refresh User',
      email: 'refresh@example.test',
      roles: ['sales'],
      roleIds: ['role-sales'],
      permissions: ['orders:read'],
      permissionCeiling: ['orders:read'],
      authorizationLoaded: true,
    });
    for (const leakedField of ['credentialVersion', 'sessionId', 'authTime', 'iat', 'exp', 'remember', 'userId']) {
      expect(res.body.user).not.toHaveProperty(leakedField);
    }
  });

  it('logs structured warnings when auditLog.create fails on login and PATCH /me without blocking responses', async () => {
    const { logger } = await import('../lib/logger');
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const auth = createAuthService();
    const passwordHash = await auth.hashPassword('CorrectPass123');
    const userRow = {
      id: 'u-audit',
      displayName: 'Audit User',
      email: 'audit@example.test',
      passwordHash,
      status: 'active',
      deletedAt: null,
      primaryDeptId: null,
      primaryDepartment: null,
      metadata: {},
      roles: [],
    };
    const prisma: any = {
      userAccount: {
        findFirst: vi.fn().mockResolvedValue(userRow),
        findUnique: vi.fn().mockResolvedValue(userRow),
        update: vi.fn().mockResolvedValue(userRow),
      },
      userPermissionOverrides: { findMany: vi.fn().mockResolvedValue([]) },
      auditLog: { create: vi.fn().mockRejectedValue(new Error('audit db timeout')) },
    };
    const app = makeApp(prisma, { loginRateLimit: false });
    try {
      const loginRes = await request(app)
        .post('/auth/login')
        .send({ email: userRow.email, password: 'CorrectPass123' });
      expect(loginRes.status).toBe(200);
      expect(warnSpy).toHaveBeenCalledWith(
        '[auth] login auditLog create failed',
        expect.objectContaining({ userId: 'u-audit', action: 'login', error: 'audit db timeout' }),
      );

      warnSpy.mockClear();
      const patchRes = await request(app)
        .patch('/auth/me')
        .set('Authorization', `Bearer ${loginRes.body.token}`)
        .send({ displayName: 'Renamed Audit User' });
      expect(patchRes.status).toBe(200);
      expect(warnSpy).toHaveBeenCalledWith(
        '[auth] update_profile auditLog create failed',
        expect.objectContaining({ userId: 'u-audit', action: 'update_profile', error: 'audit db timeout' }),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });
});
