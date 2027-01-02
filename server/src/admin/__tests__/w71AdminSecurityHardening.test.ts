import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAuthService } from '../../auth/service';
import { createAdminRouter } from '../route';

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function makeToken(payload: Record<string, unknown>) {
  return createAuthService().signToken({
    userId: 'actor-1',
    displayName: 'Actor',
    roles: ['owner'],
    permissions: ['users:admin', 'knowledge:admin'],
    departmentIds: [],
    ...payload,
  } as any);
}

function makeApp(prisma: any) {
  const app = express();
  app.use(express.json());
  app.use('/admin', createAdminRouter({ prisma }));
  return app;
}

describe('W71-Fix-B admin/route.ts security and fail-closed hardening', () => {
  it('blocks company-scoped sessions directly on legacy unscoped routes without tenantSurfaceGuard', async () => {
    const prisma: any = {
      agentSuggestion: { findMany: vi.fn(), update: vi.fn() },
      knowledgeAcl: { findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
      agentTool: { findMany: vi.fn() },
      agentToolPermission: { upsert: vi.fn(), update: vi.fn(), delete: vi.fn() },
      knowledgeDocument: { findMany: vi.fn() },
      role: { findMany: vi.fn() },
      department: { findMany: vi.fn() },
      auditLog: { create: vi.fn() },
    };
    const app = makeApp(prisma);
    const companyToken = makeToken({ companyId: COMPANY_A });
    const enteredToken = makeToken({
      platformCompany: { companyId: COMPANY_B, companyName: 'Company B', startedAt: new Date().toISOString() },
    });

    const cases: Array<['get' | 'post' | 'patch' | 'delete', string, object?]> = [
      ['get', '/admin/suggestions'],
      ['get', '/admin/SUGGESTIONS/'],
      ['patch', '/admin/suggestions/sug-1', { status: 'accepted' }],
      ['get', '/admin/knowledge-acl'],
      ['post', '/admin/knowledge-acl', { documentId: 'd1', scope: 's1', access: 'read' }],
      ['patch', '/admin/Knowledge-Acl//acl-1/', { access: 'write' }],
      ['delete', '/admin/knowledge-acl/acl-1'],
      ['get', '/admin/tool-permissions'],
      ['post', '/admin/tool-permissions', { toolId: 't1', roleId: 'r1', access: 'read', riskMode: 'approval' }],
      ['patch', '/admin/TOOL-PERMISSIONS/tp-1', { access: 'none' }],
      ['delete', '/admin/tool-permissions/tp-1'],
      ['get', '/admin/knowledge-documents'],
      ['get', '/admin/knowledge-documents/'],
    ];

    for (const tok of [companyToken, enteredToken]) {
      for (const [method, path, body] of cases) {
        const req = request(app)[method](path).set('Authorization', `Bearer ${tok}`);
        const res = body ? await req.send(body) : await req;
        expect(res.status, `${method.toUpperCase()} ${path}`).toBe(403);
        expect(res.body.error).toBe('TENANT_ROUTE_UNAVAILABLE');
      }
    }

    expect(prisma.agentSuggestion.findMany).not.toHaveBeenCalled();
    expect(prisma.agentSuggestion.update).not.toHaveBeenCalled();
    expect(prisma.knowledgeAcl.findMany).not.toHaveBeenCalled();
    expect(prisma.knowledgeAcl.create).not.toHaveBeenCalled();
    expect(prisma.knowledgeAcl.update).not.toHaveBeenCalled();
    expect(prisma.knowledgeAcl.delete).not.toHaveBeenCalled();
    expect(prisma.agentTool.findMany).not.toHaveBeenCalled();
    expect(prisma.agentToolPermission.upsert).not.toHaveBeenCalled();
    expect(prisma.agentToolPermission.update).not.toHaveBeenCalled();
    expect(prisma.agentToolPermission.delete).not.toHaveBeenCalled();
    expect(prisma.knowledgeDocument.findMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('rejects invalid or missing access/riskMode with 400 instead of failing open', async () => {
    const prisma: any = {
      knowledgeAcl: { create: vi.fn(), update: vi.fn() },
      agentToolPermission: { upsert: vi.fn(), update: vi.fn() },
      auditLog: { create: vi.fn() },
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${makeToken({})}`;

    for (const bad of [undefined, null, '', 'super', 123]) {
      const r1 = await request(app).post('/admin/knowledge-acl').set('Authorization', auth)
        .send({ documentId: 'd1', scope: 's1', ...(bad === undefined ? {} : { access: bad }) });
      expect(r1.status).toBe(400);
      expect(r1.body.error).toBe('INVALID_ACCESS');

      if (bad !== undefined) {
        const r2 = await request(app).patch('/admin/knowledge-acl/k1').set('Authorization', auth).send({ access: bad });
        expect(r2.status).toBe(400);
        expect(r2.body.error).toBe('INVALID_ACCESS');
      }

      const r3 = await request(app).post('/admin/tool-permissions').set('Authorization', auth)
        .send({ toolId: 't1', roleId: 'r1', riskMode: 'approval', ...(bad === undefined ? {} : { access: bad }) });
      expect(r3.status).toBe(400);
      expect(r3.body.error).toBe('INVALID_ACCESS');

      const r4 = await request(app).post('/admin/tool-permissions').set('Authorization', auth)
        .send({ toolId: 't1', roleId: 'r1', access: 'read', ...(bad === undefined ? {} : { riskMode: bad }) });
      expect(r4.status).toBe(400);
      expect(r4.body.error).toBe('INVALID_RISK_MODE');

      if (bad !== undefined) {
        const r5 = await request(app).patch('/admin/tool-permissions/tp1').set('Authorization', auth).send({ access: bad });
        expect(r5.status).toBe(400);
        expect(r5.body.error).toBe('INVALID_ACCESS');
        const r6 = await request(app).patch('/admin/tool-permissions/tp1').set('Authorization', auth).send({ riskMode: bad });
        expect(r6.status).toBe(400);
        expect(r6.body.error).toBe('INVALID_RISK_MODE');
      }
    }

    expect(prisma.knowledgeAcl.create).not.toHaveBeenCalled();
    expect(prisma.knowledgeAcl.update).not.toHaveBeenCalled();
    expect(prisma.agentToolPermission.upsert).not.toHaveBeenCalled();
    expect(prisma.agentToolPermission.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('POST /tool-permissions audits and returns saved.id on upsert update', async () => {
    const prisma: any = {
      agentToolPermission: {
        upsert: vi.fn().mockResolvedValue({ id: 'tp_existing_real_id', toolId: 't1', roleId: 'r1', access: 'read', riskMode: 'approval' }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const res = await request(makeApp(prisma))
      .post('/admin/tool-permissions')
      .set('Authorization', `Bearer ${makeToken({})}`)
      .send({ toolId: 't1', roleId: 'r1', access: 'read', riskMode: 'approval' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, id: 'tp_existing_real_id' });
    expect(prisma.agentToolPermission.upsert.mock.calls[0][0].create.id.replace(/^tp_/, '')).toMatch(UUID_RE);
    const auditData = prisma.auditLog.create.mock.calls[0][0].data;
    expect(auditData.targetId).toBe('tp_existing_real_id');
    expect(auditData.id.replace(/^alog_/, '')).toMatch(UUID_RE);
  });

  it('blocks non-owner admin from stripping super-admin roles on PATCH /users/:id/roles', async () => {
    const userRole = {
      findMany: vi.fn().mockResolvedValue([{ role: { id: 'role-super-admin', name: '老板' } }]),
      deleteMany: vi.fn(),
      create: vi.fn(),
    };
    const prisma: any = {
      userAccount: { findUnique: vi.fn().mockResolvedValue({ id: 'boss-1', platformRole: null, status: 'active' }) },
      userRole,
      $transaction: vi.fn(),
      auditLog: { create: vi.fn() },
    };
    const res = await request(makeApp(prisma))
      .patch('/admin/users/boss-1/roles')
      .set('Authorization', `Bearer ${makeToken({ userId: 'admin-1', roles: ['admin'] })}`)
      .send({ roles: [] });

    expect(res.status).toBe(403);
    expect(res.body.error).toBe('FORBIDDEN');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(userRole.deleteMany).not.toHaveBeenCalled();
    expect(userRole.create).not.toHaveBeenCalled();
  });

  it('blocks non-owner admin from approving or rejecting super-admin / platform_admin targets', async () => {
    const prisma: any = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'boss-pending', status: 'pending', platformRole: null, metadata: {} }),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
      userRole: {
        findMany: vi.fn().mockResolvedValue([{ role: { id: 'role-super-admin', name: '老板' } }]),
      },
      $transaction: vi.fn(),
      auditLog: { create: vi.fn() },
    };
    const auth = `Bearer ${makeToken({ userId: 'admin-1', roles: ['admin'] })}`;
    const app = makeApp(prisma);

    expect((await request(app).post('/admin/users/boss-pending/approve').set('Authorization', auth).send({ roles: ['role-sales'] })).status).toBe(403);
    expect((await request(app).post('/admin/users/boss-pending/reject').set('Authorization', auth).send({ reason: 'x' })).status).toBe(403);

    prisma.userAccount.findUnique.mockResolvedValue({ id: 'plat-pending', status: 'pending', platformRole: 'platform_admin', metadata: {} });
    prisma.userRole.findMany.mockResolvedValue([]);
    expect((await request(app).post('/admin/users/plat-pending/approve').set('Authorization', auth).send({ roles: ['role-sales'] })).status).toBe(403);
    expect((await request(app).post('/admin/users/plat-pending/reject').set('Authorization', auth).send({ reason: 'x' })).status).toBe(403);

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.userAccount.update).not.toHaveBeenCalled();
    expect(prisma.userAccount.updateMany).not.toHaveBeenCalled();
  });

  it('re-reads metadata inside locked tx for reset-password and reject', async () => {
    const rawCalls: string[] = [];
    let resetReads = 0;
    const resetTx: any = {
      $queryRaw: vi.fn(async (s: TemplateStringsArray) => { rawCalls.push(s.join('?')); return []; }),
      userAccount: {
        findUnique: vi.fn(async () => {
          resetReads += 1;
          return resetReads === 1
            ? { id: 'u1', email: 'u1@example.test', platformRole: null, metadata: { stale: true } }
            : { email: 'u1@example.test', metadata: { fromTx: 'keep' } };
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const resetPrisma: any = {
      userAccount: resetTx.userAccount,
      userRole: { findMany: vi.fn().mockResolvedValue([]) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      $transaction: vi.fn(async (fn: any) => fn(resetTx)),
    };

    const rRes = await request(makeApp(resetPrisma))
      .post('/admin/users/u1/reset-password')
      .set('Authorization', `Bearer ${makeToken({})}`)
      .send({});
    expect(rRes.status).toBe(200);
    expect(rawCalls.some(sql => sql.includes('FOR NO KEY UPDATE'))).toBe(true);
    const resetMeta = resetTx.userAccount.update.mock.calls[0][0].data.metadata;
    expect(resetMeta.fromTx).toBe('keep');
    expect(resetMeta.stale).toBeUndefined();

    let rejectReads = 0;
    const rejectTx: any = {
      $queryRaw: vi.fn(async () => []),
      userAccount: {
        findUnique: vi.fn(async () => {
          rejectReads += 1;
          return rejectReads === 1
            ? { id: 'u2', status: 'pending', platformRole: null, metadata: { stale: true } }
            : { id: 'u2', status: 'pending', metadata: { latest: 'yes' } };
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const rejectPrisma: any = {
      userAccount: rejectTx.userAccount,
      userRole: { findMany: vi.fn().mockResolvedValue([]) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      $transaction: vi.fn(async (fn: any) => fn(rejectTx)),
    };

    const jRes = await request(makeApp(rejectPrisma))
      .post('/admin/users/u2/reject')
      .set('Authorization', `Bearer ${makeToken({})}`)
      .send({ reason: 'not eligible' });
    expect(jRes.status).toBe(200);
    const rejectMeta = rejectTx.userAccount.updateMany.mock.calls[0][0].data.metadata;
    expect(rejectMeta.latest).toBe('yes');
    expect(rejectMeta.stale).toBeUndefined();
  });

  it('DELETE /roles/:id blocks deleting a role held by suspended accounts', async () => {
    const role = { id: 'role-custom-1', name: '临时岗', description: null, isSystem: false, companyId: null };
    const tx: any = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'role-custom-1' }]),
      role: {
        findUnique: vi.fn().mockResolvedValue(role),
        delete: vi.fn(),
      },
      userRole: {
        count: vi.fn().mockResolvedValue(1),
        findMany: vi.fn().mockResolvedValue([{ user: { displayName: '暂停账号甲' } }]),
      },
      knowledgeAcl: { deleteMany: vi.fn() },
      agentPolicy: { deleteMany: vi.fn() },
      auditLog: { create: vi.fn() },
    };
    const prisma: any = {
      role: { findUnique: vi.fn().mockResolvedValue(role) },
      userRole: tx.userRole,
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const res = await request(makeApp(prisma))
      .delete('/admin/roles/role-custom-1')
      .set('Authorization', `Bearer ${makeToken({})}`);

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('ROLE_IN_USE');
    expect(res.body.message).toContain('暂停账号甲');
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.userRole.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { roleId: 'role-custom-1', user: { deletedAt: null, status: { in: ['active', 'pending', 'suspended'] } } },
    }));
    expect(tx.role.delete).not.toHaveBeenCalled();
    expect(tx.knowledgeAcl.deleteMany).not.toHaveBeenCalled();
    expect(tx.agentPolicy.deleteMany).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('POST /permissions validates scope format and generates UUID IDs', async () => {
    const prisma: any = {
      permission: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({}) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${makeToken({})}`;

    for (const badScope of ['', '   ', '*', 'admin', 'Orders:Read', 'orders:read bad', 'orders:', ':read', `a:${'b'.repeat(100)}`, 123]) {
      const res = await request(app).post('/admin/permissions').set('Authorization', auth).send({ scope: badScope });
      expect(res.status, `scope=${String(badScope)}`).toBe(400);
      expect(res.body.error).toBe('VALIDATION_FAILED');
    }
    expect(prisma.permission.create).not.toHaveBeenCalled();

    const ok = await request(app).post('/admin/permissions').set('Authorization', auth).send({ scope: ' orders:custom_v2.read ', description: 'desc' });
    expect(ok.status).toBe(200);
    expect(ok.body.id.replace(/^perm_/, '')).toMatch(UUID_RE);
    expect(prisma.permission.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ scope: 'orders:custom_v2.read', description: 'desc' }),
    });
  });

  it('erase-personal-data refuses to wipe a user with active membership in another company', async () => {
    const tokenB = makeToken({ userId: 'owner-b', companyId: COMPANY_B });
    const makeErasePrisma = (middlewareRows: Array<{ companyId: string }>, txRows: Array<{ companyId: string }>) => {
      const tx: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        companyMember: {
          findMany: vi.fn().mockResolvedValue(txRows),
          count: vi.fn().mockResolvedValue(1),
          updateMany: vi.fn(),
        },
        userRole: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn() },
        userAccount: { update: vi.fn() },
        agentToolRun: { deleteMany: vi.fn() },
        agentMemory: { deleteMany: vi.fn() },
        agentMessage: { deleteMany: vi.fn() },
        agentSession: { deleteMany: vi.fn() },
      };
      return {
        tx,
        prisma: {
          userAccount: { findUnique: vi.fn().mockResolvedValue({ id: 'u-multi', platformRole: null, metadata: {} }) },
          companyMember: { findMany: vi.fn().mockResolvedValue(middlewareRows) },
          $transaction: vi.fn(async (fn: any) => fn(tx)),
          auditLog: { create: vi.fn() },
        },
      };
    };

    // Race / guard drift: user is left in B (only A is active) when erase runs in B's tx.
    const leftInB = makeErasePrisma([{ companyId: COMPANY_B }], [{ companyId: COMPANY_A }]);
    const r1 = await request(makeApp(leftInB.prisma))
      .post('/admin/users/u-multi/erase-personal-data')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(r1.status).toBe(403);
    expect(r1.body.error).toBe('PLATFORM_ACCOUNT_REQUIRED');
    expect(leftInB.tx.userAccount.update).not.toHaveBeenCalled();
    expect(leftInB.tx.userRole.deleteMany).not.toHaveBeenCalled();
    expect(leftInB.tx.agentSession.deleteMany).not.toHaveBeenCalled();
    expect(leftInB.tx.companyMember.updateMany).not.toHaveBeenCalled();

    // Race: user became active in both A and B between middleware and tx.
    const bothActive = makeErasePrisma([{ companyId: COMPANY_B }], [{ companyId: COMPANY_A }, { companyId: COMPANY_B }]);
    const r2 = await request(makeApp(bothActive.prisma))
      .post('/admin/users/u-multi/erase-personal-data')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(r2.status).toBe(403);
    expect(r2.body.error).toBe('PLATFORM_ACCOUNT_REQUIRED');
    expect(bothActive.tx.userAccount.update).not.toHaveBeenCalled();

    // User left B and has no active membership in any company.
    const onlyLeft = makeErasePrisma([{ companyId: COMPANY_B }], []);
    const r3 = await request(makeApp(onlyLeft.prisma))
      .post('/admin/users/u-multi/erase-personal-data')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(r3.status).toBe(404);
    expect(r3.body.error).toBe('NOT_FOUND');
    expect(onlyLeft.tx.userAccount.update).not.toHaveBeenCalled();
  });

  it('POST /knowledge-acl and PATCH /users/:id/roles generate UUID-based IDs', async () => {
    const userRole = {
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      create: vi.fn().mockResolvedValue({}),
    };
    const auditLog = { create: vi.fn().mockResolvedValue({}) };
    const role = { findUnique: vi.fn().mockResolvedValue({ id: 'role-sales', name: '业务员' }) };
    const knowledgeAcl = { create: vi.fn().mockResolvedValue({}) };
    const prisma: any = {
      knowledgeAcl,
      userAccount: { findUnique: vi.fn().mockResolvedValue({ id: 'u1', status: 'active', platformRole: null }) },
      role,
      userRole,
      auditLog,
      $transaction: vi.fn(async (fn: any) => fn({ knowledgeAcl, role, userRole, auditLog })),
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${makeToken({})}`;

    const aclRes = await request(app).post('/admin/knowledge-acl').set('Authorization', auth)
      .send({ documentId: 'd1', scope: 's1', access: 'read' });
    expect(aclRes.status).toBe(200);
    expect(aclRes.body.id.replace(/^kacl_/, '')).toMatch(UUID_RE);

    const roleRes = await request(app).patch('/admin/users/u1/roles').set('Authorization', auth)
      .send({ roles: ['role-sales'] });
    expect(roleRes.status).toBe(200);
    const urId: string = userRole.create.mock.calls[0][0].data.id;
    expect(urId.replace(/^ur_u1_role-sales_/, '')).toMatch(UUID_RE);
  });

  it('W126: blocks platformOnly session across all admin routes even with malformed companyId when mounted without tenantSurfaceGuard', async () => {
    const prisma: any = {
      userAccount: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
      role: { findMany: vi.fn() },
      auditLog: { findMany: vi.fn(), create: vi.fn() },
      companyMember: { findMany: vi.fn() },
    };
    const app = makeApp(prisma);
    const platformOnlyTokens = [
      makeToken({ platformOnly: true }),
      makeToken({ platformOnly: true, companyId: 'malformed-company-id' }),
    ];
    for (const tok of platformOnlyTokens) {
      for (const [method, path, body] of [
        ['get', '/admin/users'],
        ['get', '/admin/roles'],
        ['get', '/admin/audit-logs'],
        ['patch', '/admin/users/u-target', { displayName: 'Should Fail' }],
      ] as const) {
        const req = request(app)[method](path).set('Authorization', `Bearer ${tok}`);
        const res = body ? await req.send(body) : await req;
        expect(res.status, `${method.toUpperCase()} ${path}`).toBe(403);
        expect(res.body.error).toBe('COMPANY_SELECTION_REQUIRED');
      }
    }
    expect(prisma.userAccount.findMany).not.toHaveBeenCalled();
    expect(prisma.userAccount.update).not.toHaveBeenCalled();
    expect(prisma.role.findMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.findMany).not.toHaveBeenCalled();
    expect(prisma.companyMember.findMany).not.toHaveBeenCalled();
  });
});
