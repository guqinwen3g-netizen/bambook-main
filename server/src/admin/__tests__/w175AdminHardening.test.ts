import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAdminRouter } from '../route';
import { createAuthService } from '../../auth/service';
import { saveCompanyAccountAssignment } from '../companyAccountAssignment';
import * as accountStatusGuard from '../../auth/accountStatusGuard';

const COMPANY_A = '11111111-1111-4111-8111-111111111111';

function makeToken(opts: {
  userId?: string;
  roles?: string[];
  permissions?: string[];
  companyId?: string | null;
} = {}) {
  return createAuthService().signToken({
    userId: opts.userId ?? 'owner-1',
    displayName: 'Test Owner',
    roles: opts.roles ?? ['owner'],
    permissions: opts.permissions ?? ['users:read', 'users:write', 'users:admin', 'roles:read', 'roles:write', 'audit:export'],
    departmentIds: [],
    ...(opts.companyId !== undefined ? { companyId: opts.companyId } : {}),
  } as any);
}

function makeApp(prisma: any, opts: { email?: any } = {}) {
  const app = express();
  app.use(express.json());
  app.use('/admin', createAdminRouter({ prisma, email: opts.email, auditExportRateLimit: false }));
  return app;
}

describe('W175-BE-AdminHardening', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('[P1-1] GET /admin/users does not expose lastLoginIp', async () => {
    const prisma: any = {
      userAccount: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'u-1',
            displayName: 'Test User',
            email: 'user1@example.test',
            status: 'active',
            roles: [],
            primaryDeptId: null,
            primaryDepartment: null,
            metadata: {},
            lastLoginAt: new Date('2026-12-01T00:00:00.000Z'),
            lastLoginIp: '198.51.100.10',
            createdAt: new Date('2026-11-01T00:00:00.000Z'),
            updatedAt: new Date('2026-12-01T00:00:00.000Z'),
            _count: { companyMembers: 1 },
          },
        ]),
      },
      department: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const res = await request(makeApp(prisma))
      .get('/admin/users')
      .set('Authorization', `Bearer ${makeToken()}`);
    expect(res.status).toBe(200);
    expect(res.body.users).toHaveLength(1);
    expect(res.body.users[0]).not.toHaveProperty('lastLoginIp');
    expect(res.body.users[0]).toHaveProperty('lastLoginAt');
  });

  it('[P1-2] non-company PATCH /users/:id validates displayName and status, and locks inside $transaction', async () => {
    const callOrder: string[] = [];
    const invalidateSpy = vi.spyOn(accountStatusGuard, 'invalidateAccountStatusCache');
    const tx: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        callOrder.push(strings.join('?').trim());
        return [{ id: 'u-target' }];
      }),
      userAccount: {
        findUnique: vi.fn(async () => {
          callOrder.push('tx.findUnique');
          return { status: 'active', email: 'u@example.test', metadata: { freshFlag: 'from-lock' } };
        }),
        findFirst: vi.fn().mockResolvedValue(null),
        update: vi.fn(async () => {
          callOrder.push('tx.update');
          return {};
        }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const prisma: any = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ status: 'active', email: 'u@example.test', metadata: { freshFlag: 'stale' } }),
      },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${makeToken()}`;

    for (const badName of ['', '   ', 123, 'x'.repeat(121)]) {
      const res = await request(app).patch('/admin/users/u-target').set('Authorization', auth).send({ displayName: badName });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ ok: false, error: 'VALIDATION_FAILED', field: 'displayName' });
    }
    for (const badStatus of ['banned', 'deleted', 123, null]) {
      const res = await request(app).patch('/admin/users/u-target').set('Authorization', auth).send({ status: badStatus });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ ok: false, error: 'INVALID_STATUS', field: 'status' });
    }
    const badDept = await request(app).patch('/admin/users/u-target').set('Authorization', auth).send({ departmentId: { nested: true } });
    expect(badDept.status).toBe(400);
    expect(badDept.body.error).toBe('INVALID_DEPARTMENT');
    expect(badDept.body.message).not.toContain('[object Object]');
    expect(tx.userAccount.update).not.toHaveBeenCalled();

    const ok = await request(app).patch('/admin/users/u-target').set('Authorization', auth).send({ displayName: '  Trimmed Name  ', status: 'disabled' });
    expect(ok.status).toBe(200);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // Only rejectIfSuperAdminTarget selects platformRole outside tx; metadata read happens inside tx after FOR UPDATE.
    for (const [arg] of prisma.userAccount.findUnique.mock.calls) {
      expect(arg.select).toEqual({ platformRole: true });
    }
    expect(callOrder[0]).toContain('FOR NO KEY UPDATE');
    expect(callOrder[1]).toBe('tx.findUnique');
    expect(callOrder[2]).toBe('tx.update');
    expect(tx.userAccount.update).toHaveBeenCalledWith({
      where: { id: 'u-target' },
      data: expect.objectContaining({
        displayName: 'Trimmed Name',
        status: 'disabled',
        metadata: expect.objectContaining({ freshFlag: 'from-lock', sessionsRevokedAt: expect.any(String) }),
      }),
    });
    expect(invalidateSpy).toHaveBeenCalledWith('u-target');

    // Missing row inside locked tx -> 404 without cache invalidation
    invalidateSpy.mockClear();
    tx.userAccount.findUnique.mockResolvedValueOnce(null);
    const missing = await request(app).patch('/admin/users/u-missing').set('Authorization', auth).send({ status: 'active' });
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe('NOT_FOUND');
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('[P1-3] POST /users and POST /users/:id/approve reject invalid roles/departmentId types with 400', async () => {
    const prisma: any = {
      userAccount: {
        findFirst: vi.fn().mockResolvedValue(null),
        findUnique: vi.fn().mockResolvedValue({ id: 'u-p', status: 'pending', primaryDeptId: null, metadata: {}, displayName: 'Pending', email: null }),
      },
      role: { findUnique: vi.fn(), findFirst: vi.fn() },
      department: { findUnique: vi.fn().mockResolvedValue({ id: 'dept-1', parentId: 'root', status: 'active' }) },
      $transaction: vi.fn(),
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${makeToken()}`;
    const baseUser = { displayName: 'New User', email: 'new@example.test', password: 'StrongPassword#2026' };

    for (const badRoles of [[123], [null], ['  '], [{ id: 'role-sales' }], 123, { a: 1 }]) {
      const r1 = await request(app).post('/admin/users').set('Authorization', auth).send({ ...baseUser, roles: badRoles });
      expect(r1.status).toBe(400);
      expect(r1.body.error).toBe('INVALID_ROLE');
      expect(r1.body.message).not.toContain('[object Object]');
    }
    for (const badRoles of [[123], [null], ['  '], 'role-sales', 123]) {
      const r2 = await request(app).post('/admin/users/u-p/approve').set('Authorization', auth).send({ roles: badRoles });
      expect(r2.status).toBe(400);
      expect(r2.body.error).toBe('INVALID_ROLE');
      expect(r2.body.message).not.toContain('[object Object]');
    }
    const badDeptCreate = await request(app).post('/admin/users').set('Authorization', auth).send({ ...baseUser, departmentId: { bad: 1 } });
    expect(badDeptCreate.status).toBe(400);
    expect(badDeptCreate.body.error).toBe('INVALID_DEPARTMENT');
    expect(badDeptCreate.body.message).not.toContain('[object Object]');

    const badDeptApprove = await request(app).post('/admin/users/u-p/approve').set('Authorization', auth).send({ departmentId: { bad: 1 } });
    expect(badDeptApprove.status).toBe(400);
    expect(badDeptApprove.body.error).toBe('INVALID_DEPARTMENT');
    expect(badDeptApprove.body.message).not.toContain('[object Object]');

    expect(prisma.role.findUnique).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('[P1-4] non-company PATCH /users/:id/roles uses tx, locks row, preserves primaryDeptId, and blocks self owner removal', async () => {
    const outerRole = { findUnique: vi.fn(), findFirst: vi.fn() };
    const txRole = {
      findUnique: vi.fn(async ({ where }: any) => {
        if (where.id === 'role-sales') return { id: 'role-sales', name: '业务员' };
        if (where.id === 'role-super-admin') return { id: 'role-super-admin', name: '老板' };
        return null;
      }),
      findFirst: vi.fn().mockResolvedValue(null),
    };
    const tx: any = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'u-1' }]),
      userAccount: { findUnique: vi.fn().mockResolvedValue({ id: 'u-1', primaryDeptId: 'dept-keep' }) },
      role: txRole,
      userRole: {
        findMany: vi.fn().mockResolvedValue([]),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn().mockResolvedValue({}),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const prisma: any = {
      userAccount: { findUnique: vi.fn().mockResolvedValue({ id: 'u-1', primaryDeptId: 'dept-stale', platformRole: null }) },
      role: outerRole,
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${makeToken({ userId: 'owner-self', roles: ['owner'] })}`;

    // Omitting departmentId preserves locked primaryDeptId
    const res = await request(app).patch('/admin/users/u-1/roles').set('Authorization', auth).send({ roles: ['role-sales'] });
    expect(res.status).toBe(200);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(outerRole.findUnique).not.toHaveBeenCalled();
    expect(txRole.findUnique).toHaveBeenCalledWith({ where: { id: 'role-sales' } });
    expect(tx.userRole.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ departmentId: 'dept-keep' }),
    }));

    // Non-string role does not leak [object Object]
    const badRole = await request(app).patch('/admin/users/u-1/roles').set('Authorization', auth).send({ roles: [{ nope: true }] });
    expect(badRole.status).toBe(400);
    expect(badRole.body.error).toBe('INVALID_ROLE');
    expect(badRole.body.message).not.toContain('[object Object]');

    // Self removal of SuperAdmin is blocked with 409 SELF_OWNER_REQUIRED
    tx.userRole.deleteMany.mockClear();
    tx.userRole.findMany.mockResolvedValueOnce([{ roleId: 'role-super-admin', role: { id: 'role-super-admin', name: '老板' } }]);
    const selfDemote = await request(app).patch('/admin/users/owner-self/roles').set('Authorization', auth).send({ roles: ['role-sales'] });
    expect(selfDemote.status).toBe(409);
    expect(selfDemote.body.error).toBe('SELF_OWNER_REQUIRED');
    expect(tx.userRole.deleteMany).not.toHaveBeenCalled();
  });

  it('[P2-5] POST /users uses locked metadata on reactivation and tx for generateUserAccountId', async () => {
    const outerFindUnique = vi.fn().mockResolvedValue(null);
    const txFindUnique = vi.fn().mockResolvedValue(null);
    const tx: any = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'u-old' }]),
      userAccount: {
        findUnique: txFindUnique,
        create: vi.fn(async ({ data }: any) => ({ id: data.id, ...data })),
        update: vi.fn(async ({ data }: any) => ({ id: 'u-old', ...data })),
      },
      userRole: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), create: vi.fn().mockResolvedValue({}) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const prisma: any = {
      userAccount: { findFirst: vi.fn().mockResolvedValue(null), findUnique: outerFindUnique },
      role: { findUnique: vi.fn().mockResolvedValue({ id: 'role-sales', name: '业务员' }) },
      department: { findUnique: vi.fn().mockResolvedValue({ id: 'dept-1', parentId: 'root', status: 'active' }) },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${makeToken()}`;

    // New user: generateUserAccountId checks uniqueness on tx, not outer prisma
    const created = await request(app).post('/admin/users').set('Authorization', auth).send({
      displayName: 'Brand New',
      email: 'brandnew@example.test',
      password: 'StrongPassword#2026',
      roles: ['role-sales'],
      departmentId: 'dept-1',
    });
    expect(created.status).toBe(200);
    expect(txFindUnique).toHaveBeenCalled();
    expect(outerFindUnique).not.toHaveBeenCalled();

    // Reactivation: metadata comes from locked tx row, not stale pre-tx row
    prisma.userAccount.findFirst.mockResolvedValueOnce({
      id: 'u-old',
      status: 'disabled',
      deletedAt: BigInt(1),
      platformRole: null,
      metadata: { deletedAt: 1, staleOnly: true },
    });
    txFindUnique.mockResolvedValueOnce({
      id: 'u-old',
      status: 'disabled',
      deletedAt: BigInt(1),
      platformRole: null,
      metadata: { deletedAt: 1, deletedBy: 'admin-x', deletionMode: 'soft', personnelOnly: true, concurrentNote: 'kept' },
    });
    const reactivated = await request(app).post('/admin/users').set('Authorization', auth).send({
      displayName: 'Returning',
      email: 'return@example.test',
      password: 'StrongPassword#2026',
      roles: ['role-sales'],
      departmentId: 'dept-1',
    });
    expect(reactivated.status).toBe(200);
    const meta = tx.userAccount.update.mock.calls[0][0].data.metadata;
    expect(meta).toMatchObject({ concurrentNote: 'kept', forceChangePassword: true });
    expect(meta).not.toHaveProperty('staleOnly');
    expect(meta).not.toHaveProperty('deletedAt');
    expect(meta).not.toHaveProperty('deletedBy');
    expect(meta).not.toHaveProperty('deletionMode');
    expect(meta).not.toHaveProperty('personnelOnly');
  });

  it('[P2-6] non-company disable-account locks and reads row inside $transaction', async () => {
    const invalidateSpy = vi.spyOn(accountStatusGuard, 'invalidateAccountStatusCache');
    const order: string[] = [];
    const tx: any = {
      $queryRaw: vi.fn(async () => { order.push('lock'); return [{ id: 'u-2' }]; }),
      userAccount: {
        findUnique: vi.fn(async () => { order.push('tx.read'); return { id: 'u-2', status: 'active', metadata: { keep: 'fresh' } }; }),
        update: vi.fn(async () => { order.push('tx.update'); return {}; }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const prisma: any = {
      userAccount: { findUnique: vi.fn().mockResolvedValue({ platformRole: null }) },
      userRole: { findMany: vi.fn().mockResolvedValue([]) },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${makeToken({ userId: 'owner-1', roles: ['owner'] })}`;

    const ok = await request(app).post('/admin/users/u-2/disable-account').set('Authorization', auth);
    expect(ok.status).toBe(200);
    expect(order).toEqual(['lock', 'tx.read', 'tx.update']);
    expect(tx.userAccount.update.mock.calls[0][0].data.metadata).toMatchObject({ keep: 'fresh' });
    expect(invalidateSpy).toHaveBeenCalledWith('u-2');

    invalidateSpy.mockClear();
    tx.userAccount.findUnique.mockResolvedValueOnce(null);
    const missing = await request(app).post('/admin/users/u-gone/disable-account').set('Authorization', auth);
    expect(missing.status).toBe(404);
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('[P2-7] audit log list and export order by [{ createdAt: desc }, { id: desc }]', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const prisma: any = {
      auditLog: {
        findMany,
        count: vi.fn().mockResolvedValue(0),
        create: vi.fn().mockResolvedValue({}),
      },
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${makeToken()}`;
    expect((await request(app).get('/admin/audit-logs').set('Authorization', auth)).status).toBe(200);
    expect(findMany.mock.calls[0][0].orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect((await request(app).get('/admin/audit-logs/export').set('Authorization', auth)).status).toBe(200);
    expect(findMany.mock.calls[1][0].orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
  });

  it('[P2-8] roleNameConflict compares lowercase reserved names and re-checks uniqueness inside tx with Company lock', async () => {
    const customRole = { id: 'role-custom-1', name: '样衣助理', description: null, isSystem: false, companyId: COMPANY_A, updatedAt: new Date('2026-12-01T00:00:00.000Z') };
    const lockOrder: string[] = [];
    const tx: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        lockOrder.push(strings.join('?'));
        return [{ id: COMPANY_A }];
      }),
      role: {
        findUnique: vi.fn().mockResolvedValue(customRole),
        findMany: vi.fn().mockResolvedValue([{ id: 'role-other', name: '并发新岗位' }]),
        create: vi.fn(),
        update: vi.fn(),
      },
      auditLog: { create: vi.fn() },
    };
    const prisma: any = {
      role: {
        findUnique: vi.fn().mockResolvedValue(customRole),
        findMany: vi.fn().mockResolvedValue([customRole]),
      },
      permission: { findMany: vi.fn().mockResolvedValue([{ id: 'p-1', scope: 'orders:read' }]) },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${makeToken({ companyId: COMPANY_A })}`;

    for (const reserved of ['SUPERADMIN', 'superadmin', 'Super-Admin']) {
      const rCreate = await request(app).post('/admin/roles').set('Authorization', auth).send({ name: reserved, permissions: ['orders:read'] });
      expect([rCreate.status, rCreate.body.error]).toEqual([409, 'DUPLICATE_ROLE_NAME']);
      const rPatch = await request(app).patch(`/admin/roles/${customRole.id}`).set('Authorization', auth).send({ name: reserved });
      expect([rPatch.status, rPatch.body.error]).toEqual([409, 'DUPLICATE_ROLE_NAME']);
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();

    // Concurrent duplicate appears only inside tx on POST /roles
    const raceCreate = await request(app).post('/admin/roles').set('Authorization', auth).send({ name: '并发新岗位', permissions: ['orders:read'] });
    expect([raceCreate.status, raceCreate.body.error]).toEqual([409, 'DUPLICATE_ROLE_NAME']);
    expect(lockOrder[0]).toContain('"Company"');
    expect(tx.role.create).not.toHaveBeenCalled();

    // Concurrent duplicate appears only inside tx on PATCH /roles/:id (locks Company then Role)
    lockOrder.length = 0;
    const racePatch = await request(app).patch(`/admin/roles/${customRole.id}`).set('Authorization', auth).send({ name: '并发新岗位' });
    expect([racePatch.status, racePatch.body.error]).toEqual([409, 'DUPLICATE_ROLE_NAME']);
    expect(lockOrder[0]).toContain('"Company"');
    expect(lockOrder[1]).toContain('"Role"');
    expect(tx.role.update).not.toHaveBeenCalled();
  });

  it('[P2-9] saveCompanyAccountAssignment enforces displayName <= 120 and locks UserAccount FOR UPDATE', async () => {
    const queries: string[] = [];
    const tx: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        queries.push(strings.join('?'));
        return [{ id: 'ok' }];
      }),
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u-1', displayName: 'Old', email: 'u1@example.test', primaryDeptId: null }),
        update: vi.fn().mockResolvedValue({}),
      },
      companyMember: {
        findUnique: vi.fn().mockResolvedValue({ companyId: COMPANY_A, userId: 'u-1', status: 'active' }),
        count: vi.fn().mockResolvedValue(1),
      },
      userRole: {
        findMany: vi.fn().mockResolvedValue([{ roleId: `role-sales@${COMPANY_A}`, departmentId: null }]),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn().mockResolvedValue({}),
      },
      role: { findMany: vi.fn().mockResolvedValue([{ id: `role-sales@${COMPANY_A}`, companyId: COMPANY_A, code: 'role-sales' }]) },
      employeeProfile: { findFirst: vi.fn().mockResolvedValue(null) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const prisma: any = { $transaction: vi.fn(async (fn: any) => fn(tx)) };

    await expect(saveCompanyAccountAssignment(prisma, {
      companyId: COMPANY_A,
      userId: 'u-1',
      actorId: 'owner-1',
      actorIsOwner: true,
      displayName: 'a'.repeat(121),
    })).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });
    expect(prisma.$transaction).not.toHaveBeenCalled();

    await saveCompanyAccountAssignment(prisma, {
      companyId: COMPANY_A,
      userId: 'u-1',
      actorId: 'owner-1',
      actorIsOwner: true,
      displayName: 'New Valid Name',
    });
    expect(queries).toHaveLength(2);
    expect(queries[0]).toContain('"Company"');
    expect(queries[0]).toContain('FOR NO KEY UPDATE');
    expect(queries[1]).toContain('"UserAccount"');
    expect(queries[1]).toContain('FOR NO KEY UPDATE');
  });

  it('[P2-10] POST /users/:id/reject validates reason and POST /permissions validates description', async () => {
    const prisma: any = {
      userAccount: { findUnique: vi.fn().mockResolvedValue({ id: 'u-p', status: 'pending', metadata: {} }) },
      permission: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({}) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${makeToken()}`;

    for (const badReason of [123, { text: 'no' }, 'r'.repeat(501)]) {
      const res = await request(app).post('/admin/users/u-p/reject').set('Authorization', auth).send({ reason: badReason });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ ok: false, error: 'VALIDATION_FAILED', field: 'reason' });
    }
    for (const badDesc of [123, ['x'], 'd'.repeat(201)]) {
      const res = await request(app).post('/admin/permissions').set('Authorization', auth).send({ scope: 'orders:test_perm', description: badDesc });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ ok: false, error: 'VALIDATION_FAILED', field: 'description' });
    }
    expect(prisma.permission.create).not.toHaveBeenCalled();

    const okPerm = await request(app).post('/admin/permissions').set('Authorization', auth).send({ scope: 'orders:test_perm', description: '  说明  ' });
    expect(okPerm.status).toBe(200);
    expect(prisma.permission.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ scope: 'orders:test_perm', description: '说明' }),
    });
  });

  it('[NIT-11] POST /users/:id/approve preserves explicit null departmentId and invalidates account status cache', async () => {
    const invalidateSpy = vi.spyOn(accountStatusGuard, 'invalidateAccountStatusCache');
    const tx: any = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'u-p' }]),
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u-p', status: 'pending', primaryDeptId: 'dept-old', metadata: {} }),
        update: vi.fn().mockResolvedValue({}),
      },
      userRole: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), create: vi.fn().mockResolvedValue({}) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const prisma: any = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u-p', status: 'pending', primaryDeptId: 'dept-old', metadata: {}, displayName: 'Pending', email: null }),
      },
      role: { findUnique: vi.fn().mockResolvedValue({ id: 'role-sales', name: '业务员' }) },
      department: { findUnique: vi.fn() },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const app = makeApp(prisma);
    const res = await request(app)
      .post('/admin/users/u-p/approve')
      .set('Authorization', `Bearer ${makeToken()}`)
      .send({ roles: ['role-sales'], departmentId: null });
    expect(res.status).toBe(200);
    expect(tx.userAccount.update).toHaveBeenCalledWith({
      where: { id: 'u-p' },
      data: { status: 'active', primaryDeptId: null },
    });
    expect(tx.userRole.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ departmentId: null }),
    }));
    expect(invalidateSpy).toHaveBeenCalledWith('u-p');
  });

  it('[RedTeam BLOCKER] POST /roles and PATCH /roles/:id lock Company FOR NO KEY UPDATE (avoiding AuditLog FK 40P01 deadlock)', async () => {
    const customRole = { id: 'role-custom-lock', name: '旧名', description: '旧说明', isSystem: false, companyId: COMPANY_A, updatedAt: new Date('2026-12-01T00:00:00.000Z') };
    const lockSql: string[] = [];
    const audits: any[] = [];
    const tx: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        lockSql.push(strings.join('?'));
        return [{ id: 'ok' }];
      }),
      role: {
        findUnique: vi.fn().mockResolvedValue({ ...customRole, name: '锁定前名', description: '锁定前说明' }),
        findMany: vi.fn().mockResolvedValue([customRole]),
        create: vi.fn().mockResolvedValue({}),
        update: vi.fn().mockResolvedValue({}),
      },
      rolePermission: { create: vi.fn().mockResolvedValue({}) },
      auditLog: { create: vi.fn(async ({ data }: any) => { audits.push(data); return data; }) },
    };
    const prisma: any = {
      role: {
        findUnique: vi.fn().mockResolvedValue(customRole),
        findMany: vi.fn().mockResolvedValue([customRole]),
      },
      permission: { findMany: vi.fn().mockResolvedValue([{ id: 'p-1', scope: 'orders:read' }]) },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${makeToken({ companyId: COMPANY_A })}`;

    const createRes = await request(app).post('/admin/roles').set('Authorization', auth).send({ name: '新自定义岗', permissions: ['orders:read'] });
    expect(createRes.status).toBe(201);
    expect(lockSql[0]).toContain('FROM "Company"');
    expect(lockSql[0]).toContain('FOR NO KEY UPDATE');

    lockSql.length = 0;
    const patchRes = await request(app).patch(`/admin/roles/${customRole.id}`).set('Authorization', auth).send({ name: '新名称', description: '新说明' });
    expect(patchRes.status).toBe(200);
    expect(lockSql[0]).toContain('FROM "Company"');
    expect(lockSql[0]).toContain('FOR NO KEY UPDATE');
    expect(lockSql[1]).toContain('FROM "Role"');
    expect(lockSql[1]).toContain('FOR UPDATE');
    // [RedTeam NIT #4] PATCH /roles/:id selects locked name/description for audit `before` snapshot
    expect(tx.role.findUnique).toHaveBeenCalledWith({
      where: { id: customRole.id },
      select: { name: true, description: true, updatedAt: true, companyId: true, isSystem: true },
    });
    expect(audits[1].detail.before).toEqual({ name: '锁定前名', description: '锁定前说明' });
    expect(audits[1].detail.after).toEqual({ name: '新名称', description: '新说明' });
  });

  it('[RedTeam SHOULD_FIX #1] enforces MAX_USER_ROLES=50 across admin role endpoints and company assignment', async () => {
    const tooManyRoles = Array.from({ length: 51 }, (_, i) => `role-${i}`);
    const prisma: any = {
      userAccount: {
        findFirst: vi.fn().mockResolvedValue(null),
        findUnique: vi.fn().mockResolvedValue({ id: 'u-1', status: 'pending', primaryDeptId: null, metadata: {}, displayName: 'U', email: null }),
      },
      role: { findUnique: vi.fn(), findFirst: vi.fn() },
      department: { findUnique: vi.fn().mockResolvedValue({ id: 'dept-1', parentId: 'root', status: 'active' }) },
      $transaction: vi.fn(),
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${makeToken()}`;

    const rCreate = await request(app).post('/admin/users').set('Authorization', auth).send({
      displayName: 'Many Roles', email: 'many@example.test', password: 'StrongPassword#2026', roles: tooManyRoles,
    });
    expect([rCreate.status, rCreate.body.error]).toEqual([400, 'INVALID_ROLE']);

    const rApprove = await request(app).post('/admin/users/u-1/approve').set('Authorization', auth).send({ roles: tooManyRoles });
    expect([rApprove.status, rApprove.body.error]).toEqual([400, 'INVALID_ROLE']);

    const rPatchRoles = await request(app).patch('/admin/users/u-1/roles').set('Authorization', auth).send({ roles: tooManyRoles });
    expect([rPatchRoles.status, rPatchRoles.body.error]).toEqual([400, 'INVALID_ROLE']);

    await expect(saveCompanyAccountAssignment(prisma, {
      companyId: COMPANY_A,
      userId: 'u-1',
      actorId: 'owner-1',
      actorIsOwner: true,
      roles: tooManyRoles,
    })).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_ROLE' });

    expect(prisma.role.findUnique).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('[RedTeam SHOULD_FIX #2] blocks NFKC/zero-width/separator reserved role name bypasses and 总经理', async () => {
    const prisma: any = {
      role: {
        findMany: vi.fn().mockResolvedValue([{ id: 'role-existing', name: '样衣跟单' }]),
        findUnique: vi.fn().mockResolvedValue({ id: 'role-existing', name: '样衣跟单', description: null, isSystem: false, companyId: null }),
      },
      permission: { findMany: vi.fn().mockResolvedValue([{ id: 'p-1', scope: 'orders:read' }]) },
      $transaction: vi.fn(),
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${makeToken()}`;

    for (const bypass of ['ｓｕｐｅｒ\u200Badmin', 'Super_Admin', 'super admin', 'super-admin', '总\uFEFF经理', '总经理', '老\u00AD板', '超级_管理员']) {
      const res = await request(app).post('/admin/roles').set('Authorization', auth).send({ name: bypass, permissions: ['orders:read'] });
      expect([res.status, res.body.error], bypass).toEqual([409, 'DUPLICATE_ROLE_NAME']);
    }
    const blankInvisible = await request(app).post('/admin/roles').set('Authorization', auth).send({ name: '\u200B\u200C\uFEFF\u00AD', permissions: ['orders:read'] });
    expect([blankInvisible.status, blankInvisible.body.error]).toEqual([400, 'VALIDATION_FAILED']);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('[RedTeam SHOULD_FIX #3 & NIT #1/#2/#3] enforces POST /users limits, trims reject reason, and trims assignment departmentId', async () => {
    const tx: any = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'ok' }]),
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u-p', status: 'pending', displayName: 'Old', email: 'u@example.test', primaryDeptId: null, metadata: {} }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn().mockResolvedValue({}),
      },
      companyMember: { findUnique: vi.fn().mockResolvedValue({ companyId: COMPANY_A, userId: 'u-p', status: 'active' }), count: vi.fn().mockResolvedValue(1) },
      userRole: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn().mockResolvedValue({ count: 0 }), create: vi.fn().mockResolvedValue({}) },
      role: { findMany: vi.fn().mockResolvedValue([{ id: `role-sales@${COMPANY_A}`, companyId: COMPANY_A, code: 'role-sales' }]) },
      department: {
        findFirst: vi.fn().mockResolvedValue({ id: 'dept-trimmed', companyId: COMPANY_A, status: 'active', parentId: 'root' }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      employeeProfile: { findFirst: vi.fn().mockResolvedValue(null) },
      teamMember: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      team: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const prisma: any = {
      userAccount: {
        findFirst: vi.fn().mockResolvedValue(null),
        findUnique: vi.fn().mockResolvedValue({ id: 'u-p', status: 'pending', metadata: {} }),
      },
      department: { findUnique: vi.fn().mockResolvedValue({ id: 'dept-1', parentId: 'root', status: 'active' }) },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${makeToken()}`;

    // SHOULD_FIX #3: POST /users displayName > 120 chars
    const longName = await request(app).post('/admin/users').set('Authorization', auth).send({
      displayName: 'n'.repeat(121), email: 'long@example.test', password: 'StrongPassword#2026',
    });
    expect(longName.status).toBe(400);
    expect(longName.body).toMatchObject({ ok: false, error: 'VALIDATION_FAILED', field: 'displayName' });

    // NIT #1: POST /users whitespace-only string roles
    const blankRole = await request(app).post('/admin/users').set('Authorization', auth).send({
      displayName: 'Valid', email: 'blankrole@example.test', password: 'StrongPassword#2026', roles: '   ',
    });
    expect(blankRole.status).toBe(400);
    expect(blankRole.body.error).toBe('INVALID_ROLE');

    // NIT #2: POST /users/:id/reject trims reason and normalizes blank to null
    expect((await request(app).post('/admin/users/u-p/reject').set('Authorization', auth).send({ reason: '  资料不全  ' })).status).toBe(200);
    expect(tx.userAccount.updateMany.mock.calls[0][0].data.metadata.rejectReason).toBe('资料不全');
    expect((await request(app).post('/admin/users/u-p/reject').set('Authorization', auth).send({ reason: '   ' })).status).toBe(200);
    expect(tx.userAccount.updateMany.mock.calls[1][0].data.metadata.rejectReason).toBeNull();

    // NIT #3: saveCompanyAccountAssignment trims departmentId before lookup/write
    await saveCompanyAccountAssignment(prisma, {
      companyId: COMPANY_A,
      userId: 'u-p',
      actorId: 'owner-1',
      actorIsOwner: true,
      roles: [`role-sales@${COMPANY_A}`],
      departmentId: '  dept-trimmed  ',
    });
    expect(tx.department.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'dept-trimmed' }),
    }));
    expect(tx.userRole.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ departmentId: 'dept-trimmed' }),
    }));
  });
});
