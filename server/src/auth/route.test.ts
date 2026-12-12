import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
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
