import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAuthService } from '../service';
import { createAuthRouter } from '../route';
import { createVerificationStore } from '../verification';
import { sessionRevocationStore } from './sessionRevocationStore';

vi.mock('../tokenHelpers', async (orig) => ({
  ...(await orig<typeof import('../tokenHelpers')>()),
  loadUserWithRoles: async (_p: unknown, id: string) => (id === 'user-1' ? { id: 'user-1', email: 'new@panda.test', displayName: 'Kevin Gu', status: 'active' } : null),
  buildLoadedAuthTokenPayload: async (_p: unknown, u: any) => ({ userId: u.id, email: u.email, displayName: u.displayName, roles: ['role-sales'], roleIds: [], permissions: [], departmentIds: [], authorizationLoaded: true }),
}));

function createApp(initialEmail = 'old@panda.test') {
  const auth = createAuthService();
  const verification = createVerificationStore();
  let user = {
    id: 'user-1',
    email: initialEmail,
    displayName: 'Kevin Gu',
    status: 'active',
    deletedAt: null as Date | null,
    passwordHash: '',
    primaryDeptId: null,
    metadata: {},
  };
  let duplicateCheck: ((email: string) => any) | null = null;
  const prisma: any = {
    authSessionRevocation: sessionRevocationStore(),
    userAccount: {
      findUnique: vi.fn(async ({ where }: any) => (where.id === user.id ? { ...user } : null)),
      findFirst: vi.fn(async ({ where }: any) => {
        const target = where?.email?.equals?.toLowerCase?.();
        if (target === user.email.toLowerCase() && where?.id?.not !== user.id) return { ...user };
        return duplicateCheck?.(target) ?? null;
      }),
      update: vi.fn(async ({ data }: any) => {
        user = { ...user, ...data };
        return { ...user };
      }),
    },
    userVerificationCode: { deleteMany: vi.fn(async () => ({ count: 1 })) },
    auditLog: { create: vi.fn(async ({ data }: any) => data) },
    userRole: { findMany: vi.fn(async () => []) },
    department: { findMany: vi.fn(async () => []) },
    companyMember: { findFirst: vi.fn(async () => null) },
  };
  const email = {
    isReal: true,
    describe: () => 'mock-smtp',
    send: vi.fn(async () => {}),
  };
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use('/api/auth', createAuthRouter({ prisma, verification, email, loginRateLimit: false }));
  return {
    app,
    auth,
    email,
    prisma,
    setPasswordHash: (hash: string) => { user.passwordHash = hash; },
    setDuplicate: (fn: (email: string) => any) => { duplicateCheck = fn; },
    getUser: () => user,
  };
}

describe('self-service change email (/auth/change-email)', () => {
  it('verifies password, uniqueness, and verification code before updating email and reissuing token', async () => {
    const f = createApp('old@panda.test');
    f.setPasswordHash(await f.auth.hashPassword('Pass123456'));
    const token = f.auth.signToken({
      userId: 'user-1',
      email: 'old@panda.test',
      displayName: 'Kevin Gu',
      roles: ['role-sales'],
      permissions: [],
      departmentIds: [],
    });

    // Reject duplicate email on send-code (change_email requires active authenticated session)
    f.setDuplicate(target => (target === 'taken@panda.test' ? { id: 'user-2', email: 'taken@panda.test' } : null));
    await request(f.app)
      .post('/api/auth/send-code')
      .set('Authorization', `Bearer ${token}`)
      .send({ email: 'taken@panda.test', purpose: 'change_email' })
      .expect(409);

    // Issue code for new email
    await request(f.app)
      .post('/api/auth/send-code')
      .set('Authorization', `Bearer ${token}`)
      .send({ email: 'new@panda.test', purpose: 'change_email' })
      .expect(200);
    expect(f.email.send).toHaveBeenCalledTimes(1);
    const sentText = (f.email.send.mock.calls[0][0] as { text: string }).text;
    const codeMatch = /验证码：(\d{6})/.exec(sentText);
    expect(codeMatch).toBeTruthy();
    const code = codeMatch![1];

    // Wrong password rejected
    await request(f.app)
      .post('/api/auth/change-email')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'WrongPass1', newEmail: 'new@panda.test', code })
      .expect(401);

    // Wrong code rejected
    await request(f.app)
      .post('/api/auth/change-email')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'Pass123456', newEmail: 'new@panda.test', code: '000000' })
      .expect(400);

    // Valid password + code updates email and returns fresh token
    const res = await request(f.app)
      .post('/api/auth/change-email')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'Pass123456', newEmail: 'new@panda.test', code })
      .expect(200);

    expect(res.body.ok).toBe(true);
    expect(res.body.email).toBe('new@panda.test');
    expect(res.body.token).toBeTruthy();
    expect(f.getUser().email).toBe('new@panda.test');
    expect(f.prisma.userVerificationCode.deleteMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        OR: expect.arrayContaining([
          { id: { in: ['access:invite:user-1', 'access:recovery:user-1'] } },
        ]),
      },
    }));
    expect(f.prisma.auditLog.create).toHaveBeenCalledTimes(1);
    const auditData = f.prisma.auditLog.create.mock.calls[0][0].data;
    expect(auditData).toMatchObject({
      actorId: 'user-1',
      action: 'change_email',
      targetType: 'UserAccount',
      targetId: 'user-1',
      operationType: 'update',
      fieldPath: 'email',
    });
    const auditJson = JSON.stringify(auditData);
    expect(auditJson).not.toContain('Pass123456');
    expect(auditJson).not.toContain(code);
    expect(auditJson).not.toContain('new@panda.test');
    expect(auditJson).not.toContain('old@panda.test');
  });

  it('maps concurrent P2002 unique email conflict to 409 DUPLICATE instead of 500', async () => {
    const f = createApp('old@panda.test');
    f.setPasswordHash(await f.auth.hashPassword('Pass123456'));
    const token = f.auth.signToken({
      userId: 'user-1',
      email: 'old@panda.test',
      displayName: 'Kevin Gu',
      roles: ['role-sales'],
      permissions: [],
      departmentIds: [],
    });
    await request(f.app).post('/api/auth/send-code').set('Authorization', `Bearer ${token}`).send({ email: 'race@panda.test', purpose: 'change_email' }).expect(200);
    const code = /验证码：(\d{6})/.exec((f.email.send.mock.calls[0][0] as { text: string }).text)![1];
    f.prisma.userAccount.update.mockRejectedValueOnce(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }));

    const res = await request(f.app)
      .post('/api/auth/change-email')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'Pass123456', newEmail: 'race@panda.test', code });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('DUPLICATE');
  });

  it('rejects invalid token with 401 before validating request body', async () => {
    const f = createApp('old@panda.test');
    const res = await request(f.app)
      .post('/api/auth/change-email')
      .set('Authorization', 'Bearer invalid.jwt.token')
      .send({});
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('UNAUTHORIZED');
    expect(f.prisma.userAccount.findUnique).not.toHaveBeenCalled();
  });
});
