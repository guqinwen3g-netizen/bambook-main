import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAdminRouter } from '../route';
import { createAuthService } from '../../auth/service';
import { logger } from '../../lib/logger';

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';

function sign(opts: { userId?: string; roles?: string[]; permissions?: string[]; companyId?: string | null }) {
  return createAuthService().signToken({
    userId: opts.userId ?? 'owner-a',
    displayName: 'Owner A',
    roles: opts.roles ?? ['owner'],
    permissions: opts.permissions ?? ['users:read', 'users:write', 'users:admin', 'roles:read', 'roles:write', 'audit:export'],
    departmentIds: [],
    ...(opts.companyId !== undefined ? { companyId: opts.companyId } : {}),
  } as any);
}

function makeApp(prisma: any, extra: { email?: any } = {}) {
  const app = express();
  app.use(express.json());
  app.use('/admin', createAdminRouter({ prisma, email: extra.email, auditExportRateLimit: false }));
  return app;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('W131 Pkg-B: admin audit companyId, DELETE role TOCTOU, permission validation, and log redaction', () => {
  it('writes actor companyId on all company admin audit mutations and keeps cross-company reads isolated', async () => {
    const audits: any[] = [];
    const roleA = {
      id: `role-custom-a`,
      name: '样衣跟单',
      description: '旧描述',
      isSystem: false,
      companyId: COMPANY_A,
      updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    };
    const roleGmA = {
      id: `role-super-admin@${COMPANY_A}`,
      name: '总经理',
      description: null,
      isSystem: true,
      companyId: COMPANY_A,
    };
    const permOrdersRead = { id: 'perm-1', scope: 'orders:read', description: null };

    const prisma: any = {
      company: {
        findUnique: vi.fn().mockResolvedValue({ id: COMPANY_A, name: '公司A', status: 'active', seatLimit: 50, settings: { administratorIds: ['admin-a'] } }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({ id: COMPANY_A, name: '公司A', status: 'active', seatLimit: 50, settings: { administratorIds: ['admin-a'] } }),
        update: vi.fn().mockResolvedValue({}),
      },
      companyMember: {
        findMany: vi.fn().mockResolvedValue([{ companyId: COMPANY_A, status: 'active' }]),
        findUnique: vi.fn(async ({ where }: any) => {
          if (where?.companyId_userId?.userId === 'owner-a') {
            return {
              id: 'cm-owner',
              companyId: COMPANY_A,
              userId: 'owner-a',
              status: 'active',
              company: { id: COMPANY_A, name: '公司A', status: 'active', seatLimit: 50, settings: { administratorIds: ['admin-a'] } },
              user: { status: 'active', deletedAt: null },
            };
          }
          if (where?.companyId_userId?.userId === 'admin-a') {
            return {
              id: 'cm-admin',
              companyId: COMPANY_A,
              userId: 'admin-a',
              status: 'active',
              company: { id: COMPANY_A, name: '公司A', status: 'active', seatLimit: 50, settings: { administratorIds: ['admin-a'] } },
              user: { status: 'active', deletedAt: null },
            };
          }
          return { id: 'cm-1', companyId: COMPANY_A, userId: 'u-pending', status: 'pending' };
        }),
        count: vi.fn().mockResolvedValue(1),
        update: vi.fn().mockResolvedValue({}),
        upsert: vi.fn().mockResolvedValue({}),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      department: {
        findUnique: vi.fn().mockResolvedValue({ id: 'dept-a', name: '业务部', parentId: 'root-a', status: 'active', companyId: COMPANY_A }),
      },
      userAccount: {
        findFirst: vi.fn().mockResolvedValue(null),
        findUnique: vi.fn(async ({ where }: any) => {
          if (where.id === 'owner-a') return { id: 'owner-a', displayName: 'Owner A', email: 'owner@example.com', status: 'active', deletedAt: null, platformRole: null, metadata: {} };
          if (where.id === 'admin-a') return { id: 'admin-a', displayName: 'Admin A', email: 'admin@example.com', status: 'active', deletedAt: null, platformRole: null, metadata: {} };
          if (where.id === 'u-pending') return { id: 'u-pending', displayName: '待审员工', email: 'p@example.com', status: 'pending', metadata: {}, primaryDeptId: 'dept-a' };
          if (where.id === 'u-reset') return { id: 'u-reset', displayName: '重置员工', email: 'r@example.com', status: 'active', metadata: {} };
          if (where.id === 'u-new') return { id: 'u-new', displayName: '新员工', email: 'new@example.com', status: 'active', metadata: {} };
          return null;
        }),
        create: vi.fn().mockResolvedValue({ id: 'u-new' }),
        update: vi.fn().mockResolvedValue({}),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      userRole: {
        findFirst: vi.fn(async ({ where }: any) => (
          where?.userId === 'owner-a' ? { id: 'ur-owner-a' } : null
        )),
        findMany: vi.fn(async ({ where }: any) => (
          where?.userId === 'owner-a'
            ? [{ userId: 'owner-a', roleId: roleGmA.id, role: roleGmA }]
            : []
        )),
        count: vi.fn().mockResolvedValue(0),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        create: vi.fn().mockResolvedValue({}),
      },
      role: {
        findUnique: vi.fn(async ({ where }: any) => {
          if (where.id === roleA.id) return roleA;
          if (where.id === roleGmA.id) return roleGmA;
          return null;
        }),
        findMany: vi.fn().mockResolvedValue([roleA]),
        create: vi.fn().mockResolvedValue(roleA),
        update: vi.fn().mockResolvedValue(roleA),
        delete: vi.fn().mockResolvedValue(roleA),
      },
      permission: {
        findMany: vi.fn().mockResolvedValue([permOrdersRead]),
        findUnique: vi.fn().mockResolvedValue(permOrdersRead),
      },
      rolePermission: {
        create: vi.fn().mockResolvedValue({}),
        upsert: vi.fn().mockResolvedValue({}),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      knowledgeAcl: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      agentPolicy: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      auditLog: {
        create: vi.fn(async ({ data }: any) => { audits.push(data); return data; }),
        findMany: vi.fn(async ({ where }: any) => {
          const targetCompany = where?.AND?.find((c: any) => 'companyId' in c)?.companyId;
          return audits.filter(row => !targetCompany || row.companyId === targetCompany);
        }),
        count: vi.fn(async ({ where }: any) => {
          const targetCompany = where?.AND?.find((c: any) => 'companyId' in c)?.companyId;
          return audits.filter(row => !targetCompany || row.companyId === targetCompany).length;
        }),
      },
      $queryRaw: vi.fn().mockResolvedValue([]),
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };

    const emailSvc = { send: vi.fn().mockResolvedValue(undefined) };
    const app = makeApp(prisma, { email: emailSvc });
    const tokenA = `Bearer ${sign({ companyId: COMPANY_A })}`;
    const tokenB = `Bearer ${sign({ userId: 'owner-b', companyId: COMPANY_B })}`;

    // Trigger all key admin writes in company A
    expect((await request(app).post('/admin/users').set('Authorization', tokenA).send({
      displayName: '新员工', email: 'new@example.com', password: 'StrongPassword#2026', departmentId: 'dept-a', roles: [roleA.id],
    })).status).toBe(200);
    expect((await request(app).post('/admin/users/u-reset/reset-password').set('Authorization', tokenA).send({})).status).toBe(200);
    expect((await request(app).post('/admin/users/u-pending/approve').set('Authorization', tokenA).send({ roles: [roleA.id], departmentId: 'dept-a' })).status).toBe(200);
    expect((await request(app).post('/admin/users/u-pending/reject').set('Authorization', tokenA).send({ reason: '资料不全' })).status).toBe(200);
    expect((await request(app).post('/admin/roles').set('Authorization', tokenA).send({ name: '新岗位', permissions: ['orders:read'] })).status).toBe(201);
    expect((await request(app).patch(`/admin/roles/${roleA.id}`).set('Authorization', tokenA).send({ name: '新样衣跟单' })).status).toBe(200);
    expect((await request(app).patch(`/admin/roles/${roleA.id}/permissions`).set('Authorization', tokenA).send({ addPermissions: ['orders:read'], removePermissions: ['orders:read'] })).status).toBe(200);
    expect((await request(app).delete(`/admin/roles/${roleA.id}`).set('Authorization', tokenA)).status).toBe(200);

    // Also trigger appoint_initial_general_manager (explicit target companyId inside tx)
    expect((await request(app).post('/admin/users').set('Authorization', `Bearer ${sign({ userId: 'admin-a', roles: ['admin'], companyId: COMPANY_A })}`).send({
      displayName: '首位总', email: 'gm@example.com', password: 'StrongPassword#2026', departmentId: 'dept-a', roles: [roleGmA.id], appointInitialGeneralManager: true,
    })).status).toBe(200);

    const actions = audits.map(a => a.action);
    expect(actions).toEqual(expect.arrayContaining([
      'create_user',
      'reset_password',
      'approve_register',
      'reject_register',
      'create_role',
      'update_role',
      'update_role_permissions',
      'delete_role',
      'appoint_initial_general_manager',
    ]));
    for (const entry of audits) {
      expect(entry.companyId).toBe(COMPANY_A);
    }

    // Company A sees all its own audit records
    const listA = await request(app).get('/admin/audit-logs').set('Authorization', tokenA);
    expect(listA.status).toBe(200);
    expect(listA.body.total).toBe(audits.length);
    expect(listA.body.logs.map((l: any) => l.action)).toEqual(expect.arrayContaining(['reset_password', 'approve_register', 'reject_register', 'create_role', 'update_role', 'update_role_permissions', 'delete_role', 'appoint_initial_general_manager']));

    // Company B strictly sees zero records from company A
    const listB = await request(app).get('/admin/audit-logs').set('Authorization', tokenB);
    expect(listB.status).toBe(200);
    expect(listB.body.total).toBe(0);
    expect(listB.body.logs).toEqual([]);

    // Export in company B also strictly filters by companyId = COMPANY_B
    const exportB = await request(app).get('/admin/audit-logs/export').set('Authorization', tokenB);
    expect(exportB.status).toBe(200);
    const exportCallWhere = prisma.auditLog.findMany.mock.calls.at(-1)[0].where;
    expect(exportCallWhere).toEqual({ AND: [expect.anything(), { companyId: COMPANY_B }] });
  });

  it('keeps platform-level create_permission audit without a tenant companyId', async () => {
    const audits: any[] = [];
    const prisma: any = {
      permission: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({}) },
      auditLog: { create: vi.fn(async ({ data }: any) => { audits.push(data); return data; }) },
    };
    const res = await request(makeApp(prisma))
      .post('/admin/permissions')
      .set('Authorization', `Bearer ${sign({ companyId: null })}`)
      .send({ scope: 'reports:audit_test' });
    expect(res.status).toBe(200);
    expect(audits[0]).toMatchObject({ action: 'create_permission' });
    expect(audits[0].companyId).toBeUndefined();
  });

  it('DELETE /roles/:id locks the role row FOR UPDATE before checking holders inside $transaction and aborts with 409 on TOCTOU race', async () => {
    const role = { id: 'role-race', name: '临时岗位', description: null, isSystem: false, companyId: COMPANY_A };
    const callOrder: string[] = [];

    const tx = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = strings.join('?');
        if (sql.includes('"Company"')) {
          expect(sql).toContain('FOR NO KEY UPDATE');
          expect(values).toContain(COMPANY_A);
          callOrder.push('lock_company');
          return [{ id: COMPANY_A }];
        }
        expect(sql).toContain('FOR UPDATE');
        expect(sql).toContain('"Role"');
        expect(values).toContain('role-race');
        callOrder.push('lock_role');
        return [{ id: 'role-race' }];
      }),
      role: {
        findUnique: vi.fn(async () => {
          callOrder.push('reload_role');
          return role;
        }),
        delete: vi.fn(async () => { callOrder.push('delete_role'); }),
      },
      userRole: {
        count: vi.fn(async () => {
          // Simulate a concurrent PATCH /users/:id/roles inserting a holder before lock acquisition.
          callOrder.push('tx_count_holders');
          return 1;
        }),
        findMany: vi.fn(async () => {
          callOrder.push('tx_find_holders');
          return [{ user: { displayName: '并发新增员工' } }];
        }),
      },
      knowledgeAcl: { deleteMany: vi.fn() },
      agentPolicy: { deleteMany: vi.fn() },
      auditLog: { create: vi.fn() },
    };

    const prisma: any = {
      role: { findUnique: vi.fn().mockResolvedValue(role) },
      // Outside tx returns 0 — if check were outside tx it would falsely delete!
      userRole: {
        count: vi.fn().mockResolvedValue(0),
        findMany: vi.fn().mockResolvedValue([]),
      },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };

    const res = await request(makeApp(prisma))
      .delete('/admin/roles/role-race')
      .set('Authorization', `Bearer ${sign({ companyId: COMPANY_A })}`);

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ ok: false, error: 'ROLE_IN_USE' });
    expect(res.body.message).toContain('并发新增员工');
    expect(prisma.userRole.count).not.toHaveBeenCalled();
    expect(callOrder).toEqual(['lock_company', 'lock_role', 'reload_role', 'tx_count_holders', 'tx_find_holders']);
    expect(tx.knowledgeAcl.deleteMany).not.toHaveBeenCalled();
    expect(tx.agentPolicy.deleteMany).not.toHaveBeenCalled();
    expect(tx.role.delete).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('PATCH /roles/:id/permissions rejects non-string, non-array, or blank removePermissions with 400', async () => {
    const role = { id: 'role-sales', name: '业务员', description: null, isSystem: true, companyId: COMPANY_A };
    const prisma: any = {
      role: { findUnique: vi.fn().mockResolvedValue(role) },
      permission: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null) },
      rolePermission: { upsert: vi.fn(), deleteMany: vi.fn() },
      auditLog: { create: vi.fn() },
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${sign({ companyId: COMPANY_A })}`;

    for (const bad of ['orders:read', [123], [null], ['orders:read', '   '], {}]) {
      const res = await request(app)
        .patch('/admin/roles/role-sales/permissions')
        .set('Authorization', auth)
        .send({ removePermissions: bad });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ ok: false, error: 'INVALID_PERMISSION' });
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('redacts raw error messages and SMTP recipient details in logger calls', async () => {
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined as any);
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined as any);

    // 1. withRouteErrorGuard unexpected error
    const secretMsg = 'postgres://user:super-secret@db/prod duplicate secret@corp.example';
    const boomErr = Object.assign(new Error(secretMsg), { code: 'ECONNRESET' });
    const prismaBoom: any = {
      role: { findMany: vi.fn().mockRejectedValue(boomErr) },
    };
    const resBoom = await request(makeApp(prismaBoom))
      .get('/admin/roles')
      .set('Authorization', `Bearer ${sign({ companyId: COMPANY_A })}`);
    expect(resBoom.status).toBe(500);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const loggedErrorPayload = JSON.stringify(errorSpy.mock.calls[0]);
    expect(loggedErrorPayload).not.toContain(secretMsg);
    expect(loggedErrorPayload).not.toContain('super-secret');
    expect(loggedErrorPayload).not.toContain('secret@corp.example');
    expect(errorSpy.mock.calls[0][1]).toMatchObject({ path: '/roles', errorName: 'Error', code: 'ECONNRESET' });

    // 2. approve email failure
    const smtpSecret = '550 Rejected recipient=vip.employee@company.test auth=smtp-pass-999';
    const smtpErr = Object.assign(new Error(smtpSecret), { code: 'EAUTH' });
    const prismaApprove: any = {
      company: { findUnique: vi.fn().mockResolvedValue({ id: COMPANY_A, seatLimit: 50 }) },
      companyMember: {
        findMany: vi.fn().mockResolvedValue([{ companyId: COMPANY_A, status: 'active' }]),
        findUnique: vi.fn().mockResolvedValue({ id: 'cm-1', companyId: COMPANY_A, userId: 'u-p', status: 'pending' }),
        count: vi.fn().mockResolvedValue(1),
        update: vi.fn().mockResolvedValue({}),
      },
      department: {
        findUnique: vi.fn().mockResolvedValue({ id: 'dept-a', name: '业务部', parentId: 'root-a', status: 'active', companyId: COMPANY_A }),
      },
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u-p', displayName: '员工甲', email: 'vip.employee@company.test', status: 'pending', metadata: {}, primaryDeptId: 'dept-a' }),
        update: vi.fn().mockResolvedValue({}),
      },
      userRole: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn().mockResolvedValue({}), create: vi.fn().mockResolvedValue({}) },
      role: { findUnique: vi.fn().mockResolvedValue({ id: 'role-sales', name: '业务员', companyId: COMPANY_A }) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      $queryRaw: vi.fn().mockResolvedValue([]),
      $transaction: vi.fn(async (fn: any) => fn(prismaApprove)),
    };
    const resApprove = await request(makeApp(prismaApprove, { email: { send: vi.fn().mockRejectedValue(smtpErr) } }))
      .post('/admin/users/u-p/approve')
      .set('Authorization', `Bearer ${sign({ companyId: COMPANY_A })}`)
      .send({ roles: ['role-sales'], departmentId: 'dept-a' });
    expect(resApprove.status).toBe(200);
    expect(resApprove.body.emailStatus).toBe('failed');
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const loggedWarnPayload = JSON.stringify(warnSpy.mock.calls[0]);
    expect(loggedWarnPayload).not.toContain(smtpSecret);
    expect(loggedWarnPayload).not.toContain('vip.employee@company.test');
    expect(loggedWarnPayload).not.toContain('smtp-pass-999');
    expect(warnSpy.mock.calls[0][1]).toMatchObject({ userId: 'u-p', errorName: 'Error', code: 'EAUTH' });
  });

  it('supports optional expectedUpdatedAt optimistic locking on PATCH /roles/:id and PATCH /roles/:id/permissions', async () => {
    const t1 = new Date('2026-12-01T00:00:00.000Z');
    const t2 = new Date('2026-12-02T00:00:00.000Z');
    const role = { id: 'role-opt', name: '优化岗位', description: null, isSystem: false, companyId: COMPANY_A, updatedAt: t2 };
    const prisma: any = {
      role: {
        findUnique: vi.fn().mockResolvedValue(role),
        findMany: vi.fn().mockResolvedValue([role]),
        update: vi.fn().mockResolvedValue(role),
      },
      permission: { findMany: vi.fn().mockResolvedValue([{ id: 'p1', scope: 'orders:read' }]), findUnique: vi.fn().mockResolvedValue({ id: 'p1', scope: 'orders:read' }) },
      rolePermission: { upsert: vi.fn().mockResolvedValue({}), deleteMany: vi.fn().mockResolvedValue({}) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'role-opt' }]),
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${sign({ companyId: COMPANY_A })}`;

    // Invalid timestamp -> 400 (including numeric strings, timezone-less local timestamps, and rolled-over/out-of-range dates)
    for (const badTs of [
      'not-a-date',
      123,
      '123',
      '2026-12-01',
      '2026-12-01T00:00:00',
      '2026-02-31T00:00:00Z',
      '2026-02-29T00:00:00Z',
      '2026-04-31T00:00:00Z',
      '2026-12-01T24:00:00Z',
      '2026-12-01T00:00:00+99:99',
    ]) {
      expect((await request(app).patch('/admin/roles/role-opt').set('Authorization', auth).send({ name: '新名', expectedUpdatedAt: badTs })).status).toBe(400);
      expect((await request(app).patch('/admin/roles/role-opt/permissions').set('Authorization', auth).send({ addPermissions: ['orders:read'], expectedUpdatedAt: badTs })).status).toBe(400);
    }

    // Stale timestamp -> 409 VERSION_CONFLICT without writes
    const conflictEdit = await request(app).patch('/admin/roles/role-opt').set('Authorization', auth).send({ name: '新名', expectedUpdatedAt: t1.toISOString() });
    expect(conflictEdit.status).toBe(409);
    expect(conflictEdit.body.error).toBe('VERSION_CONFLICT');
    expect(prisma.role.update).not.toHaveBeenCalled();

    const conflictPerm = await request(app).patch('/admin/roles/role-opt/permissions').set('Authorization', auth).send({ addPermissions: ['orders:read'], expectedUpdatedAt: t1.toISOString() });
    expect(conflictPerm.status).toBe(409);
    expect(conflictPerm.body.error).toBe('VERSION_CONFLICT');
    expect(prisma.rolePermission.upsert).not.toHaveBeenCalled();

    // Missing updatedAt in tx row -> fail-closed 409 VERSION_CONFLICT
    const noUpdatedAtPrisma: any = {
      ...prisma,
      role: {
        ...prisma.role,
        findUnique: vi.fn()
          .mockResolvedValueOnce(role) // pre-tx lookup
          .mockResolvedValueOnce({ ...role, updatedAt: null }), // in-tx lookup
      },
      $transaction: vi.fn(async (fn: any) => fn(noUpdatedAtPrisma)),
    };
    const noTsEdit = await request(makeApp(noUpdatedAtPrisma)).patch('/admin/roles/role-opt').set('Authorization', auth).send({ name: '新名', expectedUpdatedAt: t2.toISOString() });
    expect([noTsEdit.status, noTsEdit.body.error]).toEqual([409, 'VERSION_CONFLICT']);

    const noUpdatedAtPermPrisma: any = {
      ...prisma,
      role: {
        ...prisma.role,
        findUnique: vi.fn()
          .mockResolvedValueOnce(role) // pre-tx lookup
          .mockResolvedValueOnce({ ...role, updatedAt: undefined }), // in-tx lookup
      },
      $transaction: vi.fn(async (fn: any) => fn(noUpdatedAtPermPrisma)),
    };
    const noTsPerm = await request(makeApp(noUpdatedAtPermPrisma)).patch('/admin/roles/role-opt/permissions').set('Authorization', auth).send({ addPermissions: ['orders:read'], expectedUpdatedAt: t2.toISOString() });
    expect([noTsPerm.status, noTsPerm.body.error]).toEqual([409, 'VERSION_CONFLICT']);

    // In-tx isSystem flip -> 409 SYSTEM_ROLE on PATCH /roles/:id
    const sysFlipPrisma: any = {
      ...prisma,
      role: {
        ...prisma.role,
        findUnique: vi.fn()
          .mockResolvedValueOnce(role) // pre-tx: custom role
          .mockResolvedValueOnce({ ...role, isSystem: true }), // in-tx: became system role
        update: vi.fn(),
      },
      $transaction: vi.fn(async (fn: any) => fn(sysFlipPrisma)),
    };
    const sysFlipRes = await request(makeApp(sysFlipPrisma)).patch('/admin/roles/role-opt').set('Authorization', auth).send({ name: '新名', expectedUpdatedAt: t2.toISOString() });
    expect([sysFlipRes.status, sysFlipRes.body.error]).toEqual([409, 'SYSTEM_ROLE']);
    expect(sysFlipPrisma.role.update).not.toHaveBeenCalled();

    // Matching timestamp (Z and numeric offset) -> 200 and writes proceed
    const okEdit = await request(app).patch('/admin/roles/role-opt').set('Authorization', auth).send({ name: '新名', expectedUpdatedAt: t2.toISOString() });
    expect(okEdit.status).toBe(200);
    expect(prisma.role.update).toHaveBeenCalledTimes(1);

    const t2Plus8 = '2026-12-02T08:00:00+08:00';
    const okPerm = await request(app).patch('/admin/roles/role-opt/permissions').set('Authorization', auth).send({ addPermissions: ['orders:read'], expectedUpdatedAt: t2Plus8 });
    expect(okPerm.status).toBe(200);
    expect(prisma.rolePermission.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.role.update).toHaveBeenCalledWith({ where: { id: 'role-opt' }, data: { updatedAt: expect.any(Date) } });
  });

  it('sanitizes abnormal errorName in safeLogErrorMeta fallback to Error', async () => {
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined as any);
    const badNameErr = Object.assign(new Error('secret details'), { name: 'Bad Name\nWithInjected: token@corp.example', code: 'ECONNRESET' });
    const prismaBoom: any = {
      role: { findMany: vi.fn().mockRejectedValue(badNameErr) },
    };
    const res = await request(makeApp(prismaBoom))
      .get('/admin/roles')
      .set('Authorization', `Bearer ${sign({ companyId: COMPANY_A })}`);
    expect(res.status).toBe(500);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0][1]).toMatchObject({ path: '/roles', errorName: 'Error', code: 'ECONNRESET' });
    expect(JSON.stringify(errorSpy.mock.calls[0])).not.toContain('token@corp.example');
  });

  it('re-checks role guards inside transaction even when expectedUpdatedAt is omitted', async () => {
    const auth = `Bearer ${sign({ companyId: COMPANY_A })}`;

    // 1. PATCH /roles/:id without expectedUpdatedAt still locks FOR UPDATE and rejects in-tx isSystem flip
    const customRole = { id: 'role-custom-tx', name: '业务跟单', description: null, isSystem: false, companyId: COMPANY_A, updatedAt: new Date('2026-12-01T00:00:00.000Z') };
    const prismaSysFlip: any = {
      role: {
        findUnique: vi.fn()
          .mockResolvedValueOnce(customRole)
          .mockResolvedValueOnce({ ...customRole, isSystem: true }),
        findMany: vi.fn().mockResolvedValue([customRole]),
        update: vi.fn(),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ id: customRole.id }]),
      $transaction: vi.fn(async (fn: any) => fn(prismaSysFlip)),
    };
    const sysFlipNoTs = await request(makeApp(prismaSysFlip))
      .patch(`/admin/roles/${customRole.id}`)
      .set('Authorization', auth)
      .send({ name: '改名后' });
    expect([sysFlipNoTs.status, sysFlipNoTs.body.error]).toEqual([409, 'SYSTEM_ROLE']);
    // Locks Company first, then Role FOR UPDATE
    expect(prismaSysFlip.$queryRaw).toHaveBeenCalledTimes(2);
    expect(prismaSysFlip.role.update).not.toHaveBeenCalled();

    // 2. PATCH /roles/:id/permissions on system role with non-* permissions -> 200
    const sysRole = { id: 'role-sales', name: '业务员', description: null, isSystem: true, companyId: COMPANY_A, updatedAt: new Date('2026-12-01T00:00:00.000Z') };
    const prismaSysPerm: any = {
      role: {
        findUnique: vi.fn().mockResolvedValue(sysRole),
        update: vi.fn().mockResolvedValue(sysRole),
      },
      permission: { findMany: vi.fn().mockResolvedValue([{ id: 'p1', scope: 'orders:read' }]), findUnique: vi.fn().mockResolvedValue({ id: 'p1', scope: 'orders:read' }) },
      rolePermission: { upsert: vi.fn().mockResolvedValue({}), deleteMany: vi.fn().mockResolvedValue({}) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      $queryRaw: vi.fn().mockResolvedValue([{ id: sysRole.id }]),
      $transaction: vi.fn(async (fn: any) => fn(prismaSysPerm)),
    };
    const sysPermRes = await request(makeApp(prismaSysPerm))
      .patch('/admin/roles/role-sales/permissions')
      .set('Authorization', auth)
      .send({ addPermissions: ['orders:read'] });
    expect(sysPermRes.status).toBe(200);
    // Locks Company FOR NO KEY UPDATE first, then Role FOR UPDATE
    expect(prismaSysPerm.$queryRaw).toHaveBeenCalledTimes(2);
    expect(prismaSysPerm.rolePermission.upsert).toHaveBeenCalledTimes(1);
    expect(prismaSysPerm.role.findUnique).toHaveBeenLastCalledWith({
      where: { id: 'role-sales' },
      select: { updatedAt: true, companyId: true, name: true },
    });

    // 3. PATCH /roles/:id/permissions without expectedUpdatedAt rejects addPermissions:['*'] if role name flips in-tx
    // Pre-tx isSuperAdminRole matches SUPER_ADMIN_ROLE_NAMES ('老板')
    const namedBoss = { id: 'role-named-gm', name: '老板', description: null, isSystem: false, companyId: COMPANY_A, updatedAt: new Date('2026-12-01T00:00:00.000Z') };
    const prismaNameFlip: any = {
      role: {
        findUnique: vi.fn()
          .mockResolvedValueOnce(namedBoss)
          .mockResolvedValueOnce({ ...namedBoss, name: '普通岗位' }),
        update: vi.fn(),
      },
      permission: { findMany: vi.fn().mockResolvedValue([{ id: 'p-star', scope: '*' }]), findUnique: vi.fn().mockResolvedValue({ id: 'p-star', scope: '*' }) },
      rolePermission: { upsert: vi.fn(), deleteMany: vi.fn() },
      auditLog: { create: vi.fn() },
      $queryRaw: vi.fn().mockResolvedValue([{ id: namedBoss.id }]),
      $transaction: vi.fn(async (fn: any) => fn(prismaNameFlip)),
    };
    const nameFlipRes = await request(makeApp(prismaNameFlip))
      .patch(`/admin/roles/${namedBoss.id}/permissions`)
      .set('Authorization', auth)
      .send({ addPermissions: ['*'] });
    expect([nameFlipRes.status, nameFlipRes.body.error]).toEqual([400, 'INVALID_PERMISSION']);
    // Locks Company FOR NO KEY UPDATE first, then Role FOR UPDATE
    expect(prismaNameFlip.$queryRaw).toHaveBeenCalledTimes(2);
    expect(prismaNameFlip.rolePermission.upsert).not.toHaveBeenCalled();
    expect(prismaNameFlip.role.update).not.toHaveBeenCalled();
  });
});
