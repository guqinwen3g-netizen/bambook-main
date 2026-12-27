import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { normalizeGuardPath } from '../normalizeGuardPath';
import { createPublicEntryHostGuard } from '../publicEntryHostGuard';
import { tenantSurfaceGuard } from '../tenantSurfaceGuard';
import { createAuthorizationSnapshotGuard } from '../authorizationSnapshotGuard';
import { isPublicSessionPath } from '../publicSessionPaths';
import { createPermissionService, loadEffectivePermissionScopes } from '../permissionService';
import { buildAuthTokenPayload, companyScopedUser, serializeAuthUser } from '../tokenHelpers';
import { runWithCompanyContext } from '../requestCompanyContext';
import { createAccountAccessService } from '../accountAccess';
import { createAuthRouter } from '../route';
import { createAuthService } from '../service';
import { createVerificationStore } from '../verification';
import { logger } from '../../lib/logger';
import { sessionRevocationStore } from './sessionRevocationStore';

describe('W65-Fix-A normalizeGuardPath and guard parity', () => {
  it('lowercases, collapses repeated slashes, strips trailing slashes and preserves root', () => {
    expect(normalizeGuardPath('')).toBe('/');
    expect(normalizeGuardPath('///')).toBe('/');
    expect(normalizeGuardPath('/Auth//Register/Company/')).toBe('/auth/register/company');
    expect(normalizeGuardPath('/HR/teams/t1/Overview/?x=1')).toBe('/hr/teams/t1/overview');
  });

  it('blocks mixed-case and trailing-slash register/send-code on the platform host', async () => {
    const app = express();
    app.use('/api', createPublicEntryHostGuard('main'));
    app.use((_req, res) => res.json({ ok: true }));
    const adminHost = 'bambook-admin.sylway.cloud';
    for (const path of ['/api/auth/Register/company', '/api/auth//Send-Code/', '/api/auth/SEND-CODE']) {
      expect((await request(app).post(path).set('Host', adminHost)).status).toBe(403);
    }
    expect((await request(app).get('/api/Platform/companies/').set('Host', 'bambook.sylway.cloud')).status).toBe(403);
  });

  it('blocks mixed-case /Overview and non-GET /Grants while allowing company-scoped GET /hr/teams/:id/grants', () => {
    const run = (path: string, method = 'GET') => {
      const res: any = { status: vi.fn(() => res), json: vi.fn(() => res) };
      const next = vi.fn();
      tenantSurfaceGuard({ path, method, actor: { companyId: 'co-1' } } as any, res, next);
      return next.mock.calls.length ? 'next' : res.json.mock.calls[0][0].error;
    };
    expect(run('/hr/teams/t1/Overview')).toBe('TENANT_ROUTE_UNAVAILABLE');
    expect(run('/hr/teams/t1/Grants/', 'POST')).toBe('TENANT_ROUTE_UNAVAILABLE');
    expect(run('/hr/teams/t1/Grants', 'DELETE')).toBe('TENANT_ROUTE_UNAVAILABLE');
    expect(run('/hr/teams/t1/Grants/', 'GET')).toBe('next');
    expect(run('/HR/Departments/')).toBe('next');
    expect(run('/Admin/Permissions/')).toBe('next');
  });

  it('skips authorizationSnapshotGuard for mixed-case/trailing-slash public auth routes and normalizes platform check', async () => {
    const user = {
      id: 'plat-1',
      status: 'active',
      deletedAt: null,
      platformRole: 'platform_admin',
      metadata: {},
      roles: [],
    };
    const prisma: any = {
      userAccount: { findFirst: vi.fn(async () => user) },
      companyMember: { findFirst: vi.fn(async () => null) },
      company: { count: vi.fn(async () => 1) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
    };
    const token = createAuthService().signToken({ userId: 'plat-1', roles: [], permissions: [], departmentIds: [] } as any);
    const app = express();
    app.use('/api', createAuthorizationSnapshotGuard({ prisma }));
    app.use((req, res) => res.json({ ok: true, actor: (req as any).actor ?? null }));

    await request(app).post('/api/auth//Send-Code/').set('Authorization', `Bearer ${token}`).expect(200);
    expect(prisma.userAccount.findFirst).not.toHaveBeenCalled();

    const platRes = await request(app).get('/api/Platform//Companies/').set('Authorization', `Bearer ${token}`).expect(200);
    expect(platRes.body.actor).toMatchObject({ platformOnly: true, permissions: [], roles: [] });
  });

  it('P2-8 allows self-registration subroutes through publicSessionPaths and authorizationSnapshotGuard even with revoked cookies', async () => {
    for (const p of [
      '/api/auth/register',
      '/api/auth/register/company',
      '/api/auth/register/join',
      '/api/auth/register/companies',
      '/bambook/api/auth/register/company/',
    ]) {
      expect(isPublicSessionPath(p), p).toBe(true);
    }
    for (const bad of [
      '/api/auth/register/other',
      '/api/auth/register/company-evil',
      '/api/auth/register/company/evil',
      '/api/auth/register/companies2',
    ]) {
      expect(isPublicSessionPath(bad), bad).toBe(false);
    }

    const revokedUser = {
      id: 'rev-1',
      status: 'active',
      deletedAt: null,
      platformRole: null,
      metadata: { sessionsRevokedAt: new Date(Date.now() + 60_000).toISOString() },
      roles: [],
    };
    const prisma: any = {
      userAccount: { findFirst: vi.fn(async () => revokedUser) },
      companyMember: { findFirst: vi.fn(async () => null) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
    };
    const token = createAuthService().signToken({ userId: 'rev-1', roles: [], permissions: [], departmentIds: [] } as any);
    const app = express();
    app.use('/api', createAuthorizationSnapshotGuard({ prisma }));
    app.use((_req, res) => res.json({ ok: true }));

    for (const sub of ['/api/auth/register/company', '/api/auth/register/join', '/api/auth/register/companies']) {
      await request(app).post(sub).set('Authorization', `Bearer ${token}`).expect(200);
    }
    expect(prisma.userAccount.findFirst).not.toHaveBeenCalled();
  });
});

describe('W65-Fix-A companyId null fail-closed and subtree scoping', () => {
  it('passes companyId into recursive collectSubtreeDeptIds and fails closed on null', async () => {
    const findMany = vi.fn()
      .mockResolvedValueOnce([{ id: 'dept-child' }])
      .mockResolvedValueOnce([]);
    const prisma: any = { department: { findMany } };
    const svc = createPermissionService({ prisma });

    const ids = await svc._internal_collectSubtreeDeptIds(['dept-root'], 'co-1');
    expect(ids).toEqual(['dept-root', 'dept-child']);
    expect(findMany.mock.calls[0][0].where).toEqual({
      parentId: { in: ['dept-root'] },
      status: 'active',
      companyId: 'co-1',
    });

    findMany.mockClear();
    expect(await svc._internal_collectSubtreeDeptIds(['dept-root'], null)).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('returns empty scopes/roles/departments when companyId is explicitly null', async () => {
    const overrideFindMany = vi.fn(async () => [{ scope: 'orders:write' }]);
    const prisma: any = {
      userPermissionOverrides: { findMany: overrideFindMany },
      userAccount: {
        findUnique: vi.fn(async () => ({
          id: 'u-1',
          status: 'active',
          primaryDeptId: 'dept-a',
          primaryDepartment: { id: 'dept-a', companyId: 'co-1', name: '业务部' },
          platformRole: null,
          roles: [{
            roleId: 'role-sales@co-1',
            departmentId: 'dept-a',
            role: { id: 'role-sales@co-1', companyId: 'co-1', permissions: [{ permission: { scope: 'orders:read' } }] },
          }],
        })),
      },
      department: { findMany: vi.fn(async () => []) },
    };

    expect(await loadEffectivePermissionScopes(prisma, 'u-1', ['orders:read'], null)).toEqual(['orders:read', 'orders:write']);
    expect(overrideFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyId: null }),
    }));

    const user = await prisma.userAccount.findUnique();
    expect(companyScopedUser(user, null)).toMatchObject({ roles: [], primaryDepartment: null, primaryDeptId: null });
    expect(buildAuthTokenPayload(user, null)).toMatchObject({ roles: [], roleIds: [], permissions: [], departmentIds: [] });
    expect(serializeAuthUser(user, [], [], [], { companyId: null })).toMatchObject({ companyId: null, department: null });

    const ctx = await runWithCompanyContext(null, () => createPermissionService({ prisma }).getUserPermissionContext('u-1'));
    expect(ctx).toMatchObject({ roleIds: [], legacyRoleCodes: [], scopes: [], departmentIds: [], departmentSubtreeIds: [] });
  });
});

describe('W65-Fix-A accountAccess timing-safe hash check and change-email cleanup logging', () => {
  it('safely rejects invalid and mismatched-length codeHash values without throwing', async () => {
    const token = 'A'.repeat(43);
    const shortHash = 'abcd';
    const user = {
      id: 'u-1',
      email: 'user@example.test',
      status: 'active',
      deletedAt: null,
      platformRole: null,
      companyMembers: [{ status: 'active', company: { status: 'active' } }],
      roles: [{ roleId: 'role-sales' }],
      metadata: {},
    };
    const db: any = {
      $executeRaw: vi.fn(async () => 0),
      userAccount: {
        findFirst: vi.fn(async () => user),
        findUnique: vi.fn(async () => user),
        update: vi.fn(),
      },
      userVerificationCode: {
        findUnique: vi.fn(async () => ({
          id: 'access:recovery:u-1',
          codeHash: shortHash,
          issuedAt: new Date(Date.now() - 1000),
          expiresAt: new Date(Date.now() + 60_000),
          attempts: 0,
          consumedAt: null,
        })),
        deleteMany: vi.fn(),
      },
      auditLog: { create: vi.fn() },
      $transaction: vi.fn(async (fn: any) => fn(db)),
    };
    const svc = createAccountAccessService(db, { publicUrl: 'https://example.test' });
    const badLen = await svc.complete({ email: 'user@example.test', kind: 'recovery', token, password: 'ValidPassword123!' });
    expect(badLen).toMatchObject({ ok: false, code: 'ACCESS_LINK_INVALID' });

    const wrongHash = createHash('sha256').update('B'.repeat(43)).digest('hex');
    db.userVerificationCode.findUnique.mockResolvedValueOnce({
      id: 'access:recovery:u-1',
      codeHash: wrongHash,
      issuedAt: new Date(Date.now() - 1000),
      expiresAt: new Date(Date.now() + 60_000),
      attempts: 0,
      consumedAt: null,
    });
    const wrong = await svc.complete({ email: 'user@example.test', kind: 'recovery', token, password: 'ValidPassword123!' });
    expect(wrong).toMatchObject({ ok: false, code: 'ACCESS_LINK_INVALID' });
    expect(db.userAccount.update).not.toHaveBeenCalled();
  });

  it('logs a warning when change-email verification code cleanup fails', async () => {
    const auth = createAuthService();
    const verification = createVerificationStore();
    const passwordHash = await auth.hashPassword('Pass123456');
    const user = {
      id: 'u-email',
      email: 'old@example.test',
      displayName: 'Test User',
      status: 'active',
      deletedAt: null,
      passwordHash,
      primaryDeptId: null,
      metadata: {},
      roles: [],
    };
    const prisma: any = {
      authSessionRevocation: sessionRevocationStore(),
      userAccount: {
        findUnique: vi.fn(async () => ({ ...user })),
        findFirst: vi.fn(async () => null),
        update: vi.fn(async () => ({ ...user, email: 'new@example.test' })),
      },
      userVerificationCode: {
        deleteMany: vi.fn().mockRejectedValue(new Error('cleanup db timeout')),
      },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
    };
    const email = { isReal: true, describe: () => 'mock', send: vi.fn(async () => undefined) };
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    try {
      const app = express();
      app.use(cookieParser());
      app.use(express.json());
      app.use('/api/auth', createAuthRouter({ prisma, verification, email, loginRateLimit: false }));

      const token = auth.signToken({ userId: 'u-email', email: 'old@example.test', displayName: 'Test User', roles: [], permissions: [], departmentIds: [] });
      await request(app).post('/api/auth/send-code').set('Authorization', `Bearer ${token}`).send({ email: 'new@example.test', purpose: 'change_email' }).expect(200);
      const sentText = (email.send.mock.calls[0][0] as { text: string }).text;
      const code = /验证码：(\d{6})/.exec(sentText)![1];

      const res = await request(app)
        .post('/api/auth/change-email')
        .set('Authorization', `Bearer ${token}`)
        .send({ currentPassword: 'Pass123456', newEmail: 'new@example.test', code });
      expect(res.status).toBe(200);
      expect(warnSpy).toHaveBeenCalledWith(
        '[auth] change-email access code cleanup failed',
        expect.objectContaining({ userId: 'u-email', error: 'cleanup db timeout' }),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('POST /switch-company verifies token before body validation and returns 401 SESSION_REVOKED before 403 COMPANY_ACCESS_DENIED', async () => {
    const auth = createAuthService();
    const revokedAt = new Date(Date.now() + 60_000).toISOString();
    const revokedUser = {
      id: 'u-rev',
      email: 'rev@example.test',
      displayName: 'Revoked User',
      status: 'active',
      deletedAt: null,
      passwordHash: '',
      primaryDeptId: null,
      platformRole: null,
      metadata: { sessionsRevokedAt: revokedAt },
      roles: [],
    };
    const companyFindFirst = vi.fn(async () => null);
    const prisma: any = {
      authSessionRevocation: sessionRevocationStore(),
      userAccount: {
        findFirst: vi.fn(async () => ({ ...revokedUser })),
        findUnique: vi.fn(async () => ({ ...revokedUser })),
      },
      companyMember: {
        findFirst: companyFindFirst,
      },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
    };
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/api/auth', createAuthRouter({ prisma, loginRateLimit: false }));

    const badBodyRes = await request(app)
      .post('/api/auth/switch-company')
      .set('Authorization', 'Bearer not-a-valid-token')
      .send({});
    expect(badBodyRes.status).toBe(401);
    expect(badBodyRes.body.error).toBe('UNAUTHORIZED');
    expect(prisma.userAccount.findFirst).not.toHaveBeenCalled();
    expect(prisma.userAccount.findUnique).not.toHaveBeenCalled();

    const revokedToken = auth.signToken({
      userId: 'u-rev',
      email: 'rev@example.test',
      displayName: 'Revoked User',
      roles: [],
      permissions: [],
      departmentIds: [],
    });
    const revokedRes = await request(app)
      .post('/api/auth/switch-company')
      .set('Authorization', `Bearer ${revokedToken}`)
      .send({ companyId: 'co-unauthorized' });
    expect(revokedRes.status).toBe(401);
    expect(revokedRes.body.error).toBe('SESSION_REVOKED');
    expect(companyFindFirst).not.toHaveBeenCalled();
  });
});
