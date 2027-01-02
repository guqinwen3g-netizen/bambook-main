import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAuthService } from '../auth/service';
import { createAdminRouter } from './route';
import { tenantSurfaceGuard } from '../auth/tenantSurfaceGuard';
import { isTokenRevoked } from '../auth/sessionRevocation';

function adminToken() {
  return createAuthService().signToken({
    userId: 'owner-1',
    displayName: 'Owner',
    roles: ['owner'],
    permissions: ['users:read', 'users:write', 'users:admin', 'users:delete', 'roles:read', 'roles:write'],
    departmentIds: [],
  });
}

/** 非 owner 的 admin 身份（SuperAdmin 防线回归：admin 不得自我提权） */
function plainAdminToken() {
  return createAuthService().signToken({
    userId: 'admin-1',
    displayName: 'Admin',
    roles: ['admin'],
    permissions: ['users:read', 'users:write', 'users:admin', 'roles:read', 'roles:write'],
    departmentIds: [],
  });
}

function makeApp(prisma: any) {
  const app = express();
  app.use(express.json());
  app.use('/admin', createAdminRouter({ prisma }));
  return app;
}

describe('admin user status management', () => {
  it('keeps disabled users visible in admin user lists', async () => {
    const disabledUser = {
      id: 'user-disabled',
      displayName: 'Disabled User',
      email: 'disabled@example.com',
      status: 'disabled',
      roles: [],
      primaryDeptId: null,
      primaryDepartment: null,
      metadata: { deletedAt: '2026-01-01T00:00:00.000Z' },
      lastLoginAt: null,
      lastLoginIp: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-02T00:00:00Z'),
      deletedAt: BigInt(123),
    };
    const erasedUser = {
      ...disabledUser,
      id: 'user-erased',
      metadata: { erased: true },
    };
    const prisma = {
      userAccount: {
        findMany: vi.fn().mockResolvedValue([disabledUser, erasedUser]),
      },
      department: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'dept-sales', name: '业务部', parentId: 'dept-company' },
          { id: 'dept-finance', name: '财务部', parentId: 'dept-company' },
        ]),
      },
    };

    const res = await request(makeApp(prisma))
      .get('/admin/users')
      .set('Authorization', `Bearer ${adminToken()}`);

    expect(res.status).toBe(200);
    expect(prisma.userAccount.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { AND: [{ OR: [{ deletedAt: null }, { status: 'disabled' }] }, { id: { not: 'system' } }] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));
    expect(res.body.users).toHaveLength(1);
    expect(res.body.users[0]).toMatchObject({ id: 'user-disabled', status: 'disabled' });
    // 部门选项随用户列表下发，前端表单下拉数据源（parentId 供树序+层级缩进渲染）
    expect(res.body.departments).toEqual([
      { id: 'dept-sales', name: '业务部', parentId: 'dept-company' },
      { id: 'dept-finance', name: '财务部', parentId: 'dept-company' },
    ]);
  });

  it('W157 P2-1: GET /admin/users strictly whitelist-projects metadata and strips internal secrets/hashes', async () => {
    const prisma = {
      userAccount: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'u-sensitive',
            displayName: '敏感字段测试',
            email: 'u@example.test',
            status: 'active',
            roles: [],
            primaryDeptId: null,
            primaryDepartment: null,
            metadata: {
              mfa: { enabled: true, secret: 'JBSWY3DPEHPK3PXP', recoveryCodes: ['hash1'] },
              credentialVersion: 'cv-secret-123',
              sessionsRevokedAt: '2026-12-01T00:00:00.000Z',
              registeredIp: '203.0.113.9',
              accountMailWindow: { startedAt: 1000, lastAt: 2000, count: 3 },
              joinCompanyId: '00000000-0000-4000-8000-000000000099',
              disabledBy: 'platform-admin-1',
              internalNote: 'should-not-leak',
              accountInvitation: { status: 'sending', at: '2026-12-01T01:00:00.000Z', requestId: 'a'.repeat(64) },
              forceChangePassword: true,
              forceChangeReason: 'invite',
              requestedRole: 'role-sales',
              emailVerified: false,
              registeredAt: '2026-11-30T00:00:00.000Z',
              selfRegistration: 'join',
            },
            lastLoginAt: null,
            lastLoginIp: null,
            createdAt: new Date('2026-11-30T00:00:00Z'),
            updatedAt: new Date('2026-12-01T00:00:00Z'),
            deletedAt: null,
          },
          {
            id: 'u-null-meta',
            displayName: '空元数据',
            email: 'null@example.test',
            status: 'active',
            roles: [],
            primaryDeptId: null,
            primaryDepartment: null,
            metadata: ['unexpected-array'],
            lastLoginAt: null,
            lastLoginIp: null,
            createdAt: new Date('2026-11-30T00:00:00Z'),
            updatedAt: new Date('2026-12-01T00:00:00Z'),
            deletedAt: null,
          },
        ]),
      },
      department: { findMany: vi.fn().mockResolvedValue([]) },
    };

    const res = await request(makeApp(prisma))
      .get('/admin/users')
      .set('Authorization', `Bearer ${adminToken()}`);

    expect(res.status).toBe(200);
    expect(res.body.users[0].metadata).toEqual({
      forceChangePassword: true,
      forceChangeReason: 'invite',
      requestedRole: 'role-sales',
      emailVerified: false,
      registeredAt: '2026-11-30T00:00:00.000Z',
      selfRegistration: 'join',
      accountInvitation: { status: 'sending', at: '2026-12-01T01:00:00.000Z' },
    });
    expect(JSON.stringify(res.body.users[0])).not.toMatch(/JBSWY3DPEHPK3PXP|cv-secret-123|sessionsRevokedAt|203\.0\.113\.9|accountMailWindow|joinCompanyId|platform-admin-1|disabledBy|should-not-leak|requestId/);
    expect(res.body.users[1].metadata).toBeNull();
  });

  it('W157 P2-6: GET /admin/users enforces take+1 lookahead, caps take=1000 & skip<=100000, adds id tie-breaker, and pushes down status filters', async () => {
    const prisma = {
      userAccount: { findMany: vi.fn().mockResolvedValue([]) },
      department: { findMany: vi.fn().mockResolvedValue([]) },
      companyMember: { findUnique: vi.fn().mockResolvedValue(null) },
    };
    const app = makeApp(prisma);
    const auth = `Bearer ${adminToken()}`;

    const def = await request(app).get('/admin/users').set('Authorization', auth);
    expect(def.status).toBe(200);
    expect(def.body).toMatchObject({ hasMore: false, pagination: { take: 500, skip: 0, hasMore: false } });
    expect(prisma.userAccount.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      take: 501,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));
    expect(prisma.userAccount.findMany.mock.calls.at(-1)![0]).not.toHaveProperty('skip');

    const paged = await request(app).get('/admin/users?take=25&skip=50').set('Authorization', auth);
    expect(paged.status).toBe(200);
    expect(prisma.userAccount.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 26, skip: 50 }));

    const maxSkip = await request(app).get('/admin/users?skip=100000').set('Authorization', auth);
    expect(maxSkip.status).toBe(200);
    expect(prisma.userAccount.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 501, skip: 100_000 }));

    const capped = await request(app).get('/admin/users?take=5000').set('Authorization', auth);
    expect(capped.status).toBe(200);
    expect(prisma.userAccount.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 1001 }));

    for (const bad of ['take=0', 'take=-1', 'take=abc', 'take=1.5', 'skip=-1', 'skip=xyz', 'skip=100001', 'skip=2147483648']) {
      const res = await request(app).get(`/admin/users?${bad}`).set('Authorization', auth);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('INVALID_PAGINATION');
    }

    // take=2 且查询返回 3 行 → 截取前 2 行并标记 hasMore=true
    const mkUser = (id: string, status = 'active') => ({
      id,
      displayName: id,
      email: `${id}@example.test`,
      status,
      roles: [],
      primaryDeptId: null,
      primaryDepartment: null,
      metadata: {},
      lastLoginAt: null,
      lastLoginIp: null,
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-01T00:00:00Z'),
      deletedAt: null,
    });
    prisma.userAccount.findMany.mockResolvedValueOnce([mkUser('u1'), mkUser('u2'), mkUser('u3')]);
    const more = await request(app).get('/admin/users?take=2&skip=0').set('Authorization', auth);
    expect(more.status).toBe(200);
    expect(more.body.users.map((u: any) => u.id)).toEqual(['u1', 'u2']);
    expect(more.body.hasMore).toBe(true);
    expect(more.body.pagination).toEqual({ take: 2, skip: 0, hasMore: true });

    // ?status=pending&take=20&skip=0 在 SQL 层按 status=pending 过滤，不被前 20 条 active 挤掉
    prisma.userAccount.findMany.mockResolvedValueOnce([mkUser('p1', 'pending')]);
    const pending = await request(app).get('/admin/users?status=pending&take=20&skip=0').set('Authorization', auth);
    expect(pending.status).toBe(200);
    expect(prisma.userAccount.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { AND: [{ status: 'pending' }, { id: { not: 'system' } }] },
      take: 21,
      skip: 0,
    }));
    expect(pending.body.users.map((u: any) => u.id)).toEqual(['p1']);
    expect(pending.body.hasMore).toBe(false);

    // 公司会话下 ?status=disabled 映射到 member.status='suspended' OR user.status='disabled'；
    // ?status=pending 映射到 user.status='pending' AND member.status IN ['active', 'pending']。
    const companyId = '00000000-0000-4000-8000-000000000011';
    const companyAuth = `Bearer ${createAuthService().signToken({ userId: 'owner-1', roles: ['owner'], permissions: ['users:admin'], departmentIds: [], companyId })}`;
    prisma.userAccount.findMany.mockResolvedValueOnce([]);
    expect((await request(app).get('/admin/users?status=disabled&take=20&skip=0').set('Authorization', companyAuth)).status).toBe(200);
    expect(prisma.userAccount.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: {
        AND: [
          { OR: [{ deletedAt: null }, { status: 'disabled' }] },
          { id: { not: 'system' } },
          { companyMembers: { some: { companyId, status: { in: ['active', 'pending', 'suspended'] } } } },
          { OR: [{ companyMembers: { some: { companyId, status: 'suspended' } } }, { status: 'disabled' }] },
        ],
      },
      take: 21,
      skip: 0,
    }));
    prisma.userAccount.findMany.mockResolvedValueOnce([]);
    expect((await request(app).get('/admin/users?status=pending&take=20&skip=0').set('Authorization', companyAuth)).status).toBe(200);
    expect(prisma.userAccount.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: {
        AND: [
          { OR: [{ deletedAt: null }, { status: 'disabled' }] },
          { id: { not: 'system' } },
          { companyMembers: { some: { companyId, status: { in: ['active', 'pending', 'suspended'] } } } },
          { AND: [{ status: 'pending' }, { companyMembers: { some: { companyId, status: { in: ['active', 'pending'] } } } }] },
        ],
      },
      take: 21,
      skip: 0,
    }));

    // W159: 非字符串 status 查询参数（如 ?status[]=active 或重复参数）不得传入 Prisma where 触发 500
    prisma.userAccount.findMany.mockResolvedValueOnce([mkUser('u1', 'active')]);
    const arrayStatusRes = await request(app).get('/admin/users?status[]=active&take=20&skip=0').set('Authorization', auth);
    expect(arrayStatusRes.status).toBe(200);
    expect(prisma.userAccount.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { AND: [{ OR: [{ deletedAt: null }, { status: 'disabled' }] }, { id: { not: 'system' } }] },
      take: 21,
      skip: 0,
    }));
    prisma.userAccount.findMany.mockResolvedValueOnce([mkUser('u1', 'active')]);
    const dupStatusRes = await request(app).get('/admin/users?status=active&status=pending&take=20&skip=0').set('Authorization', companyAuth);
    expect(dupStatusRes.status).toBe(200);
    expect(prisma.userAccount.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: {
        AND: [
          { OR: [{ deletedAt: null }, { status: 'disabled' }] },
          { id: { not: 'system' } },
          { companyMembers: { some: { companyId, status: { in: ['active', 'pending', 'suspended'] } } } },
        ],
      },
      take: 21,
      skip: 0,
    }));
  });

  it('W157 P2-4: sensitive account mutations write audit logs through tx inside the same transaction', async () => {
    const txAuditCreate = vi.fn().mockResolvedValue({});
    const outerAuditCreate = vi.fn().mockResolvedValue({});
    const makeTxPrisma = (overrides: Record<string, any> = {}) => {
      const tx: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        userAccount: {
          findUnique: vi.fn().mockResolvedValue({ id: 'u-1', displayName: '员工', email: 'u1@example.test', status: 'active', metadata: {} }),
          update: vi.fn().mockResolvedValue({ id: 'u-1' }),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          create: vi.fn().mockResolvedValue({ id: 'u-new' }),
        },
        userVerificationCode: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
        userRole: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn().mockResolvedValue({ count: 0 }), create: vi.fn().mockResolvedValue({}) },
        role: { findUnique: vi.fn().mockResolvedValue({ id: 'role-sales', name: '业务员' }), findFirst: vi.fn().mockResolvedValue(null) },
        agentToolRun: { deleteMany: vi.fn().mockResolvedValue({}) },
        agentMemory: { deleteMany: vi.fn().mockResolvedValue({}) },
        agentMessage: { deleteMany: vi.fn().mockResolvedValue({}) },
        agentSession: { deleteMany: vi.fn().mockResolvedValue({}) },
        auditLog: { create: txAuditCreate },
        ...overrides,
      };
      return {
        ...tx,
        department: { findUnique: vi.fn().mockResolvedValue({ id: 'dept-1', name: '业务部', parentId: 'root', status: 'active' }) },
        role: { findUnique: vi.fn().mockResolvedValue({ id: 'role-sales', name: '业务员' }), findFirst: vi.fn().mockResolvedValue(null) },
        auditLog: { create: outerAuditCreate },
        $transaction: vi.fn(async (fn: any) => fn(tx)),
      };
    };
    const auth = `Bearer ${adminToken()}`;

    await request(makeApp(makeTxPrisma())).patch('/admin/users/u-1').set('Authorization', auth).send({ displayName: '新名' }).expect(200);
    await request(makeApp(makeTxPrisma())).post('/admin/users/u-1/reset-password').set('Authorization', auth).send({}).expect(200);
    await request(makeApp(makeTxPrisma())).post('/admin/users/u-1/disable-account').set('Authorization', auth).send({}).expect(200);
    await request(makeApp(makeTxPrisma())).post('/admin/users/u-1/erase-personal-data').set('Authorization', auth).send({}).expect(200);
    await request(makeApp(makeTxPrisma())).patch('/admin/users/u-1/roles').set('Authorization', auth).send({ roles: ['role-sales'] }).expect(200);
    const pendingPrisma = makeTxPrisma({
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u-p', displayName: '待审', email: null, status: 'pending', primaryDeptId: 'dept-1', metadata: {} }),
        update: vi.fn().mockResolvedValue({ id: 'u-p' }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    });
    await request(makeApp(pendingPrisma)).post('/admin/users/u-p/approve').set('Authorization', auth).send({ roles: ['role-sales'], departmentId: 'dept-1' }).expect(200);
    await request(makeApp(pendingPrisma)).post('/admin/users/u-p/reject').set('Authorization', auth).send({ reason: '不符合' }).expect(200);

    expect(txAuditCreate.mock.calls.map(c => c[0].data.action)).toEqual([
      'update_user',
      'reset_password',
      'disable_account',
      'erase_personal_data',
      'update_roles',
      'approve_register',
      'reject_register',
    ]);
    expect(outerAuditCreate).not.toHaveBeenCalled();
  });

  it('rejects user writes referencing a non-existent department', async () => {
    const prisma = {
      userAccount: {
        update: vi.fn().mockResolvedValue({}),
      },
      department: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({}),
      },
    };

    const res = await request(makeApp(prisma))
      .patch('/admin/users/user-1')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ departmentId: 'dept-nope' });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ ok: false, error: 'INVALID_DEPARTMENT' });
    expect(prisma.userAccount.update).not.toHaveBeenCalled();
  });

  it('reactivates a disabled existing account instead of failing duplicate creation', async () => {
    const existing = {
      id: 'user-111',
      displayName: 'Old 111',
      email: '111@example.com',
      status: 'disabled',
      primaryDeptId: null,
      metadata: { deletedAt: '2026-01-01T00:00:00.000Z' },
      deletedAt: BigInt(123),
    };
    const prisma = {
      userAccount: {
        findFirst: vi.fn().mockResolvedValue(existing),
        update: vi.fn().mockResolvedValue({ ...existing, displayName: '111', status: 'active', deletedAt: null }),
      },
      userRole: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        create: vi.fn().mockResolvedValue({}),
      },
      role: {
        findFirst: vi.fn().mockResolvedValue({ id: 'role-viewer', name: 'viewer' }),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({}),
      },
    };
    // Account update and role replacement commit in one transaction.
    (prisma as any).$transaction = vi.fn(async (callback: any) => callback(prisma));

    const res = await request(makeApp(prisma))
      .post('/admin/users')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ displayName: '111', email: '111@example.com', password: 'secret111', roles: 'viewer' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, userId: 'user-111', reactivated: true });
    expect(prisma.userAccount.update).toHaveBeenCalledWith({
      where: { id: 'user-111' },
      data: expect.objectContaining({
        displayName: '111',
        email: '111@example.com',
        status: 'active',
        primaryDeptId: null,
        deletedAt: null,
      }),
    });
    expect(prisma.userRole.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-111' } });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'reactivate_user', targetId: 'user-111' }),
    });
  });

  it('does not tombstone users when status is changed to disabled', async () => {
    const prisma = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ status: 'active', metadata: { keep: 1 } }),
        update: vi.fn().mockResolvedValue({}),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({}),
      },
    };

    const res = await request(makeApp(prisma))
      .patch('/admin/users/user-1')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ status: 'disabled' });

    expect(res.status).toBe(200);
    const { data } = prisma.userAccount.update.mock.calls[0][0];
    expect(data).not.toHaveProperty('deletedAt');
    expect(data).toMatchObject({ status: 'disabled', metadata: { keep: 1, credentialVersion: expect.any(String), sessionsRevokedAt: expect.any(String) } });
  });

  it('disables accounts without deleting roles, password, or email occupancy', async () => {
    const target = {
      id: 'user-1',
      displayName: 'User One',
      email: 'one@example.com',
      status: 'active',
      metadata: {},
    };
    const prisma = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue(target),
        update: vi.fn().mockResolvedValue({ ...target, status: 'disabled' }),
      },
      userRole: {
        deleteMany: vi.fn(),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({}),
      },
    };

    const res = await request(makeApp(prisma))
      .post('/admin/users/user-1/disable-account')
      .set('Authorization', `Bearer ${adminToken()}`);

    expect(res.status).toBe(200);
    expect(prisma.userRole.deleteMany).not.toHaveBeenCalled();
    expect(prisma.userAccount.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: {
        status: 'disabled',
        metadata: expect.objectContaining({
          disabledBy: 'owner-1',
          disabledAt: expect.any(String),
        }),
      },
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'disable_account', targetId: 'user-1' }),
    });
  });

  it('erases personal data and releases the original email slot', async () => {
    const target = {
      id: 'user-erase',
      displayName: 'Erase Me',
      email: 'erase@example.com',
      status: 'active',
      metadata: {},
      lastLoginAt: new Date('2026-01-01T00:00:00Z'),
      lastLoginIp: '127.0.0.1',
    };
    const prisma = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue(target),
        update: vi.fn().mockResolvedValue({}),
      },
      agentToolRun: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      agentMemory: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      agentMessage: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      agentSession: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      userRole: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      $transaction: vi.fn(async (fnOrOps: any) => typeof fnOrOps === 'function' ? fnOrOps(prisma) : Promise.all(fnOrOps)),
    };

    const res = await request(makeApp(prisma))
      .post('/admin/users/user-erase/erase-personal-data')
      .set('Authorization', `Bearer ${adminToken()}`);

    expect(res.status).toBe(200);
    expect(prisma.userAccount.update).toHaveBeenCalledWith({
      where: { id: 'user-erase' },
      data: expect.objectContaining({
        displayName: '已抹除用户 -erase',
        email: null,
        passwordHash: '',
        status: 'disabled',
        primaryDeptId: null,
        lastLoginAt: null,
        lastLoginIp: null,
        metadata: expect.objectContaining({
          erased: true,
          deletionMode: 'erase-personal-data',
        }),
      }),
    });
  });
});

describe('admin route error guard（P1 DoS 面：假 ID P2025 → 404，异常 → 500 不进程崩溃）', () => {
  it('PATCH /users/:id 假 ID（Prisma P2025）→ 404 NOT_FOUND，请求有响应不崩溃', async () => {
    const prisma = {
      userAccount: {
        update: vi.fn().mockRejectedValue(Object.assign(new Error('Record to update not found.'), { code: 'P2025' })),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const res = await request(makeApp(prisma))
      .patch('/admin/users/user-nope')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ displayName: 'Ghost' });

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ ok: false, error: 'NOT_FOUND' });
  });

  it('PATCH /users/:id 非 P2025 异常 → 500 INTERNAL_ERROR（不当 unhandledRejection 打崩进程）', async () => {
    const prisma = {
      userAccount: {
        update: vi.fn().mockRejectedValue(new Error('DB_CONN_LOST')),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const res = await request(makeApp(prisma))
      .patch('/admin/users/user-1')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ displayName: 'X' });

    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ ok: false, error: 'INTERNAL_ERROR' });
  });

  it('PATCH /users/:id/roles 用户不存在 → 404 NOT_FOUND，不清空角色（此前静默 200）', async () => {
    const prisma = {
      userAccount: { findUnique: vi.fn().mockResolvedValue(null) },
      userRole: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), create: vi.fn() },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const res = await request(makeApp(prisma))
      .patch('/admin/users/user-nope/roles')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ roles: ['role-sales'] });

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ ok: false, error: 'NOT_FOUND' });
    expect(prisma.userRole.deleteMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('PATCH /users/:id/roles 用户存在 + roles:[] → 200 清空语义保留（deleteMany 后不再建）', async () => {
    // 事务化后 deleteMany/create 在 tx 上执行——mock 直接把同一组 fn 引用透传给 tx
    const userRole = {
      deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
      create: vi.fn(),
    };
    const auditLog = { create: vi.fn().mockResolvedValue({}) };
    const prisma = {
      userAccount: { findUnique: vi.fn().mockResolvedValue({ id: 'user-1', status: 'active' }) },
      userRole,
      auditLog,
      $transaction: vi.fn(async (fn: any) => fn({ userRole, auditLog })),
    };

    const res = await request(makeApp(prisma))
      .patch('/admin/users/user-1/roles')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ roles: [] });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(userRole.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
    expect(userRole.create).not.toHaveBeenCalled();
  });

  it('PATCH /users/:id/roles 非法角色 → 400 且不写库（事务原子：不再留「已清空未重建」半失败态）', async () => {
    const userRole = {
      deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
      create: vi.fn(),
    };
    const role = {
      // id 优先解析：未知 id 走 findFirst name 兜底也无命中
      findFirst: vi.fn().mockResolvedValue(null),
    };
    const prisma = {
      userAccount: { findUnique: vi.fn().mockResolvedValue({ id: 'user-1', status: 'active' }) },
      role,
      userRole,
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      $transaction: vi.fn(async (fn: any) => fn({ role, userRole })),
    };

    const res = await request(makeApp(prisma))
      .patch('/admin/users/user-1/roles')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ roles: ['role-nope'] });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ ok: false, error: 'INVALID_ROLE' });
    // 校验前置：写入根本没发生（此前实现会先 deleteMany 再 400 留半失败态）
    expect(userRole.deleteMany).not.toHaveBeenCalled();
    expect(userRole.create).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('POST /users 与注册审批：非 owner 管理员不能授予 SuperAdmin，且不写账号', async () => {
    const superRole = { id: 'role-super-admin', name: '超级管理员', isSystem: true };
    const prisma: any = {
      department: { findUnique: vi.fn().mockResolvedValue({ id: 'dept-1', parentId: 'company', status: 'active' }), findFirst: vi.fn().mockResolvedValue({ id: 'dept-1', parentId: 'company', status: 'active' }) },
      userAccount: { findFirst: vi.fn().mockResolvedValue(null), findUnique: vi.fn().mockResolvedValue({ id: 'pending-1', status: 'pending', primaryDeptId: 'dept-1', metadata: {} }), create: vi.fn(), update: vi.fn() },
      role: { findUnique: vi.fn().mockResolvedValue(superRole), findFirst: vi.fn().mockResolvedValue(superRole) },
      userRole: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn(), create: vi.fn() },
      auditLog: { create: vi.fn() },
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };
    const created = await request(makeApp(prisma)).post('/admin/users').set('Authorization', `Bearer ${plainAdminToken()}`)
      .send({ displayName: '新人', email: 'new@example.com', password: 'secret-123', roles: ['role-super-admin'], departmentId: 'dept-1' });
    expect(created.status).toBe(403);
    const approved = await request(makeApp(prisma)).post('/admin/users/pending-1/approve').set('Authorization', `Bearer ${plainAdminToken()}`)
      .send({ roles: ['role-super-admin'], departmentId: 'dept-1' });
    expect(approved.status).toBe(403);
    expect(prisma.userAccount.create).not.toHaveBeenCalled();
    expect(prisma.userAccount.update).not.toHaveBeenCalled();
    expect(prisma.userRole.create).not.toHaveBeenCalled();
  });

  it('PATCH /users/:id/roles admin（非 owner）授予 SuperAdmin 角色 → 403（自我提权防线）', async () => {
    const userRole = {
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      create: vi.fn(),
    };
    const auditLog = { create: vi.fn().mockResolvedValue({}) };
    const role = {
      findFirst: vi.fn().mockResolvedValue({ id: 'role-super-admin', name: '超级管理员', isSystem: true }),
    };
    const prisma = {
      userAccount: { findUnique: vi.fn().mockResolvedValue({ id: 'user-1', status: 'active' }) },
      role,
      userRole,
      auditLog,
      $transaction: vi.fn(async (fn: any) => fn({ role, userRole, auditLog })),
    };

    const res = await request(makeApp(prisma))
      .patch('/admin/users/user-1/roles')
      .set('Authorization', `Bearer ${plainAdminToken()}`)
      .send({ roles: ['role-super-admin'] });

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ ok: false, error: 'FORBIDDEN' });
    expect(userRole.deleteMany).not.toHaveBeenCalled();
    expect(userRole.create).not.toHaveBeenCalled();
  });

  it('PATCH /users/:id/roles owner 授予 SuperAdmin 角色 → 200（防线只挡非 owner）', async () => {
    const userRole = {
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      create: vi.fn().mockResolvedValue({}),
    };
    const auditLog = { create: vi.fn().mockResolvedValue({}) };
    const role = {
      findFirst: vi.fn().mockResolvedValue({ id: 'role-super-admin', name: '超级管理员', isSystem: true }),
    };
    const prisma = {
      userAccount: { findUnique: vi.fn().mockResolvedValue({ id: 'user-1', status: 'active' }) },
      role,
      userRole,
      auditLog,
      $transaction: vi.fn(async (fn: any) => fn({ role, userRole, auditLog })),
    };

    const res = await request(makeApp(prisma))
      .patch('/admin/users/user-1/roles')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ roles: ['role-super-admin'] });

    expect(res.status).toBe(200);
    expect(userRole.create).toHaveBeenCalledTimes(1);
  });
});

describe('admin SuperAdmin 角色权限编辑防线', () => {
  function makeRolePrisma(role: any) {
    const prisma: any = {
      role: {
        findUnique: vi.fn().mockResolvedValue(role),
      },
      permission: {
        findUnique: vi.fn().mockResolvedValue({ id: 'perm_orders_read', scope: 'orders:read' }),
      },
      rolePermission: {
        upsert: vi.fn().mockResolvedValue({}),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction = vi.fn(async (fn: any) => fn(prisma));
    return prisma;
  }

  it('PATCH /roles/:id/permissions admin（非 owner）改 SuperAdmin 角色 → 403 不落权限变更', async () => {
    const prisma = makeRolePrisma({ id: 'role-super-admin', name: '超级管理员', isSystem: true });

    const res = await request(makeApp(prisma))
      .patch('/admin/roles/role-super-admin/permissions')
      .set('Authorization', `Bearer ${plainAdminToken()}`)
      .send({ addPermissions: ['orders:read'] });

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ ok: false, error: 'FORBIDDEN' });
    expect(prisma.rolePermission.upsert).not.toHaveBeenCalled();
    expect(prisma.rolePermission.deleteMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('PATCH /roles/:id/permissions owner 改 SuperAdmin 角色 → 200 放行并在事务内落库', async () => {
    const prisma = makeRolePrisma({ id: 'role-super-admin', name: '超级管理员', isSystem: true });

    const res = await request(makeApp(prisma))
      .patch('/admin/roles/role-super-admin/permissions')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ addPermissions: ['orders:read'] });

    expect(res.status).toBe(200);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.rolePermission.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it('PATCH /roles/:id/permissions admin（非 owner）改普通角色 → 403 阻止借普通角色自我提权', async () => {
    const prisma = makeRolePrisma({ id: 'role-sales', name: '业务员', isSystem: true });

    const res = await request(makeApp(prisma))
      .patch('/admin/roles/role-sales/permissions')
      .set('Authorization', `Bearer ${plainAdminToken()}`)
      .send({ addPermissions: ['orders:read', 'sensitive:salary'] });

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ ok: false, error: 'FORBIDDEN' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.rolePermission.upsert).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('PATCH /roles/:id/permissions owner 改普通角色 → 200 在单事务内增删权限并审计', async () => {
    const prisma = makeRolePrisma({ id: 'role-sales', name: '业务员', isSystem: true });

    const res = await request(makeApp(prisma))
      .patch('/admin/roles/role-sales/permissions')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ addPermissions: ['orders:read'], removePermissions: ['orders:read'] });

    expect(res.status).toBe(200);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.rolePermission.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.rolePermission.deleteMany).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
  });
});

/** Administrative transport uses the same business ownership and atomic audit rules. */
describe('admin custom roles', () => {
  function makeStore() {
    const roles = new Map<string, any>([
      ['role-super-admin', { id: 'role-super-admin', name: '老板', description: null, isSystem: true }],
      ['role-sales', { id: 'role-sales', name: '业务员', description: null, isSystem: true }],
    ]);
    const permissions = ['orders:read', 'orders:write', 'quotations:read', '*'].map(scope => ({ id: 'perm_' + scope, scope, description: null }));
    const rolePermissions: any[] = [{ id: 'rp1', roleId: 'role-sales', permissionId: 'perm_orders:read' }];
    const userRoles: any[] = [];
    const audits: any[] = [];
    const prisma: any = {
      role: {
        findMany: vi.fn(async (args?: any) => [...roles.values()].map(r => args?.include ? { ...r, permissions: rolePermissions.filter(rp => rp.roleId === r.id).map(rp => ({ permission: permissions.find(p => p.id === rp.permissionId) })) } : r)),
        findUnique: vi.fn(async ({ where }: any) => roles.get(where.id) ?? null),
        create: vi.fn(async ({ data }: any) => { roles.set(data.id, { ...data }); return data; }),
        update: vi.fn(async ({ where, data }: any) => { const next = { ...roles.get(where.id), ...data }; roles.set(where.id, next); return next; }),
        delete: vi.fn(async ({ where }: any) => { roles.delete(where.id); for (let i = rolePermissions.length - 1; i >= 0; i--) if (rolePermissions[i].roleId === where.id) rolePermissions.splice(i, 1); return {}; }),
      },
      permission: {
        findMany: vi.fn(async ({ where }: any) => permissions.filter(p => where.scope.in.includes(p.scope))),
        findUnique: vi.fn(async ({ where }: any) => permissions.find(p => p.scope === where.scope) ?? null),
      },
      rolePermission: {
        create: vi.fn(async ({ data }: any) => { rolePermissions.push(data); return data; }),
        upsert: vi.fn(async ({ create }: any) => { rolePermissions.push(create); return create; }),
        deleteMany: vi.fn(async () => ({ count: 0 })),
      },
      userRole: {
        count: vi.fn(async ({ where }: any) => userRoles.filter(ur => ur.roleId === where.roleId && ['active', 'pending', 'suspended'].includes(ur.user.status)).length),
        findMany: vi.fn(async ({ where }: any) => userRoles.filter(ur => ur.roleId === where.roleId && ['active', 'pending', 'suspended'].includes(ur.user.status))),
      },
      knowledgeAcl: { deleteMany: vi.fn(async () => ({ count: 1 })) },
      agentPolicy: { deleteMany: vi.fn(async () => ({ count: 0 })) },
      auditLog: { create: vi.fn(async ({ data }: any) => { audits.push(data); return data; }) },
    };
    prisma.$transaction = vi.fn(async (fn: any) => fn(prisma));
    return { prisma, roles, rolePermissions, userRoles, audits };
  }
  const owner = () => `Bearer ${adminToken()}`;

  it('owner creates a custom role combining existing permissions, recorded in audit', async () => {
    const { prisma, roles, rolePermissions, audits } = makeStore();
    const res = await request(makeApp(prisma)).post('/admin/roles').set('Authorization', owner())
      .send({ name: '  跟单员 ', description: '只跟进订单', permissions: ['orders:read', 'orders:write', 'orders:read'] });
    expect(res.status).toBe(201);
    expect(res.body.role).toMatchObject({ name: '跟单员', description: '只跟进订单', isSystem: false, permissions: ['orders:read', 'orders:write'] });
    const id = res.body.role.id as string;
    expect(id).toMatch(/^role-custom-[0-9a-f]{12}$/);
    expect(roles.get(id)).toMatchObject({ name: '跟单员', isSystem: false });
    expect(rolePermissions.filter(rp => rp.roleId === id).map(rp => rp.permissionId).sort()).toEqual(['perm_orders:read', 'perm_orders:write']);
    expect(audits).toEqual([expect.objectContaining({ action: 'create_role', targetType: 'Role', targetId: id, actorId: 'owner-1' })]);

    const list = await request(makeApp(prisma)).get('/admin/roles').set('Authorization', owner());
    expect(list.body.roles.map((r: any) => [r.id, r.isSystem])).toEqual([['role-sales', true], ['role-super-admin', true], [id, false]]);
  });

  it('rejects non-owner, duplicate or reserved names, the wildcard, unknown and empty permissions without writing', async () => {
    const { prisma, roles, audits } = makeStore();
    const app = makeApp(prisma);
    const cases: Array<[string, any, number, string]> = [
      [`Bearer ${plainAdminToken()}`, { name: '跟单员', permissions: ['orders:read'] }, 403, 'FORBIDDEN'],
      [owner(), { name: ' 业务员 ', permissions: ['orders:read'] }, 409, 'DUPLICATE_ROLE_NAME'],
      [owner(), { name: '老板', permissions: ['orders:read'] }, 409, 'DUPLICATE_ROLE_NAME'],
      [owner(), { name: '全能', permissions: ['*'] }, 400, 'INVALID_PERMISSION'],
      [owner(), { name: '跟单员', permissions: ['orders:read', 'made:up'] }, 400, 'INVALID_PERMISSION'],
      [owner(), { name: '跟单员', permissions: [] }, 400, 'VALIDATION_FAILED'],
      [owner(), { name: '   ', permissions: ['orders:read'] }, 400, 'VALIDATION_FAILED'],
      [owner(), { name: 'x'.repeat(41), permissions: ['orders:read'] }, 400, 'VALIDATION_FAILED'],
    ];
    for (const [auth, body, status, error] of cases) {
      const res = await request(app).post('/admin/roles').set('Authorization', auth).send(body);
      expect([res.status, res.body.error], JSON.stringify(body)).toEqual([status, error]);
    }
    expect(roles.size).toBe(2);
    expect(prisma.role.create).not.toHaveBeenCalled();
    expect(audits).toEqual([]);
  });

  it('renames a custom role but never a system role', async () => {
    const { prisma, roles, audits } = makeStore();
    roles.set('role-custom-a', { id: 'role-custom-a', name: '跟单员', description: null, isSystem: false });
    const app = makeApp(prisma);
    const ok = await request(app).patch('/admin/roles/role-custom-a').set('Authorization', owner()).send({ name: '资深跟单', description: '大客户订单' });
    expect(ok.status).toBe(200);
    expect(roles.get('role-custom-a')).toMatchObject({ name: '资深跟单', description: '大客户订单' });
    expect(audits[0]).toMatchObject({ action: 'update_role', detail: { before: { name: '跟单员' }, after: { name: '资深跟单' } } });
    const system = await request(app).patch('/admin/roles/role-sales').set('Authorization', owner()).send({ name: '销售' });
    expect([system.status, system.body.error]).toEqual([409, 'SYSTEM_ROLE']);
    const clash = await request(app).patch('/admin/roles/role-custom-a').set('Authorization', owner()).send({ name: '业务员' });
    expect([clash.status, clash.body.error]).toEqual([409, 'DUPLICATE_ROLE_NAME']);
    const admin = await request(app).patch('/admin/roles/role-custom-a').set('Authorization', `Bearer ${plainAdminToken()}`).send({ name: '改名' });
    expect(admin.status).toBe(403);
    expect(roles.get('role-sales')!.name).toBe('业务员');
    expect(roles.get('role-custom-a')!.name).toBe('资深跟单');
    expect(audits).toHaveLength(1);
  });

  it('deletes an unused custom role with its role-scoped grants, but blocks roles still held by accounts and system roles', async () => {
    const { prisma, roles, userRoles, audits } = makeStore();
    roles.set('role-custom-a', { id: 'role-custom-a', name: '跟单员', description: null, isSystem: false });
    userRoles.push({ roleId: 'role-custom-a', user: { status: 'active', displayName: '周敏' } });
    const app = makeApp(prisma);
    const held = await request(app).delete('/admin/roles/role-custom-a').set('Authorization', owner());
    expect([held.status, held.body.error]).toEqual([409, 'ROLE_IN_USE']);
    expect(held.body.message).toContain('周敏');
    expect(roles.has('role-custom-a')).toBe(true);

    userRoles[0].user.status = 'disabled';
    const done = await request(app).delete('/admin/roles/role-custom-a').set('Authorization', owner());
    expect(done.status).toBe(200);
    expect(roles.has('role-custom-a')).toBe(false);
    expect(prisma.knowledgeAcl.deleteMany).toHaveBeenCalledWith({ where: { roleId: 'role-custom-a' } });
    expect(prisma.agentPolicy.deleteMany).toHaveBeenCalledWith({ where: { roleId: 'role-custom-a' } });
    expect(audits).toEqual([expect.objectContaining({ action: 'delete_role', targetId: 'role-custom-a', detail: { name: '跟单员', description: null } })]);

    const system = await request(app).delete('/admin/roles/role-sales').set('Authorization', owner());
    expect([system.status, system.body.error]).toEqual([409, 'SYSTEM_ROLE']);
    const missing = await request(app).delete('/admin/roles/role-custom-a').set('Authorization', owner());
    expect(missing.status).toBe(404);
    roles.set('role-custom-b', { id: 'role-custom-b', name: '单证', description: null, isSystem: false });
    const admin = await request(app).delete('/admin/roles/role-custom-b').set('Authorization', `Bearer ${plainAdminToken()}`);
    expect(admin.status).toBe(403);
    expect(roles.has('role-custom-b')).toBe(true);
  });

  it('never adds the wildcard permission to a role other than 老板', async () => {
    const { prisma, rolePermissions } = makeStore();
    const res = await request(makeApp(prisma)).patch('/admin/roles/role-sales/permissions').set('Authorization', owner()).send({ addPermissions: ['*'] });
    expect([res.status, res.body.error]).toEqual([400, 'INVALID_PERMISSION']);
    expect(rolePermissions).toHaveLength(1);
  });
});

describe('F2 后台安全加固：erase-personal-data、权限目录写禁令、邮件错误脱敏与审计导出限流', () => {
  it('erase-personal-data 拦截非老板抹除老板账号（403）且不写库', async () => {
    const prisma: any = {
      userRole: { findMany: vi.fn().mockResolvedValue([{ role: { id: 'role-super-admin', name: '总经理' } }]) },
      userAccount: { findUnique: vi.fn(), update: vi.fn() },
      $transaction: vi.fn(),
    };
    const res = await request(makeApp(prisma))
      .post('/admin/users/boss-1/erase-personal-data')
      .set('Authorization', `Bearer ${plainAdminToken()}`);
    expect(res.status).toBe(403);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.userAccount.update).not.toHaveBeenCalled();
  });

  it('erase-personal-data 保护公司最后一位总经理或管理员（409），并对普通员工写入 revokeAllSessions', async () => {
    const companyId = '00000000-0000-4000-8000-000000000011';
    const companyOwnerToken = createAuthService().signToken({
      userId: 'owner-actor',
      displayName: 'Owner',
      roles: ['owner'],
      companyId,
      permissions: ['users:admin'],
      departmentIds: [],
    } as any);
    const events: string[] = [];
    const prisma: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        if (sql.includes('FROM "Company"') && sql.includes('FOR NO KEY UPDATE')) events.push('lock:company');
        if (sql.includes('FROM "UserAccount"') && sql.includes('FOR NO KEY UPDATE')) events.push('lock:user');
        return [];
      }),
      companyMember: {
        findMany: vi.fn().mockResolvedValue([{ companyId }]),
        count: vi.fn(async () => { events.push('count:members'); return 0; }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      company: {
        findUnique: vi.fn().mockResolvedValue({ settings: { administratorIds: ['last-gm'] } }),
      },
      userRole: {
        findMany: vi.fn().mockResolvedValue([{ role: { id: `role-super-admin@${companyId}`, name: '总经理' } }]),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'last-gm', displayName: 'GM', email: 'gm@co.test', metadata: { secret: 'old' } }),
        update: vi.fn().mockResolvedValue({}),
      },
      agentToolRun: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      agentMemory: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      agentMessage: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      agentSession: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      $transaction: vi.fn(async (fnOrOps: any) => typeof fnOrOps === 'function' ? fnOrOps(prisma) : Promise.all(fnOrOps)),
    };

    const blocked = await request(makeApp(prisma))
      .post('/admin/users/last-gm/erase-personal-data')
      .set('Authorization', `Bearer ${companyOwnerToken}`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toBe('LAST_OWNER');
    expect(events[0]).toBe('lock:company');
    expect(events.indexOf('lock:company')).toBeLessThan(events.indexOf('count:members'));
    expect(prisma.userAccount.update).not.toHaveBeenCalled();

    // 当存在其他总经理/管理员且目标为普通员工时，放行并写入 revokeAllSessions + 停用公司成员
    prisma.userRole.findMany.mockResolvedValue([{ role: { id: `role-sales@${companyId}`, name: '业务员' } }]);
    prisma.company.findUnique.mockResolvedValue({ settings: { administratorIds: ['owner-actor'] } });
    const ok = await request(makeApp(prisma))
      .post('/admin/users/staff-1/erase-personal-data')
      .set('Authorization', `Bearer ${companyOwnerToken}`);
    expect(ok.status).toBe(200);
    const updatedMeta = prisma.userAccount.update.mock.calls[0][0].data.metadata;
    expect(updatedMeta.erased).toBe(true);
    expect(updatedMeta.secret).toBeUndefined();
    expect(typeof updatedMeta.credentialVersion).toBe('string');
    expect(typeof updatedMeta.sessionsRevokedAt).toBe('string');
    expect(isTokenRevoked(updatedMeta, Math.floor(Date.now() / 1000) - 60, 'old-ver')).toBe(true);
    expect(prisma.companyMember.updateMany).toHaveBeenCalledWith({
      where: { companyId, userId: 'staff-1' },
      data: { status: 'left' },
    });
  });

  it('禁止公司租户写入 POST /admin/permissions（tenantSurfaceGuard 与路由双重拦截），仅允许 GET 读取', async () => {
    const companyId = '00000000-0000-4000-8000-000000000022';
    const companyOwnerToken = createAuthService().signToken({
      userId: 'owner-co',
      displayName: 'Owner',
      roles: ['owner'],
      companyId,
      permissions: ['users:admin'],
      departmentIds: [],
    } as any);
    const prisma: any = {
      permission: {
        findMany: vi.fn().mockResolvedValue([{ id: 'p1', scope: 'orders:read', description: null }]),
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn(),
      },
    };
    // 1. 经 tenantSurfaceGuard 拦截写，放行读
    const guarded = express();
    guarded.use(express.json());
    guarded.use((req, _res, next) => {
      const authHeader = req.headers.authorization;
      if (authHeader?.startsWith('Bearer ')) (req as any).actor = createAuthService().verifyToken(authHeader.slice(7));
      next();
    });
    guarded.use(tenantSurfaceGuard);
    guarded.use('/admin', createAdminRouter({ prisma }));

    const getRes = await request(guarded).get('/admin/permissions').set('Authorization', `Bearer ${companyOwnerToken}`);
    expect(getRes.status).toBe(200);
    const postBlockedByGuard = await request(guarded)
      .post('/admin/permissions')
      .set('Authorization', `Bearer ${companyOwnerToken}`)
      .send({ scope: 'evil:backdoor' });
    expect(postBlockedByGuard.status).toBe(403);
    expect(prisma.permission.create).not.toHaveBeenCalled();

    // 2. 即使绕过 tenantSurfaceGuard 直连 admin router，公司会话仍被 403 拒绝
    const postBlockedByRoute = await request(makeApp(prisma))
      .post('/admin/permissions')
      .set('Authorization', `Bearer ${companyOwnerToken}`)
      .send({ scope: 'evil:backdoor' });
    expect(postBlockedByRoute.status).toBe(403);
    expect(prisma.permission.create).not.toHaveBeenCalled();

    // 3. 普通非 owner admin 亦不可新增全局权限
    const postBlockedByNonOwner = await request(makeApp(prisma))
      .post('/admin/permissions')
      .set('Authorization', `Bearer ${plainAdminToken()}`)
      .send({ scope: 'evil:backdoor' });
    expect(postBlockedByNonOwner.status).toBe(403);
    expect(prisma.permission.create).not.toHaveBeenCalled();
  });

  it('POST /users/:id/approve 邮件发送失败时脱敏 emailError，不泄露 SMTP/Resend 内部异常', async () => {
    const prisma: any = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'pending-1',
          displayName: '新员工',
          email: 'newbie@co.test',
          status: 'pending',
          primaryDeptId: 'dept-1',
          metadata: {},
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      department: {
        findUnique: vi.fn().mockResolvedValue({ id: 'dept-1', name: '业务部', parentId: 'root', status: 'active' }),
      },
      role: {
        findUnique: vi.fn().mockResolvedValue({ id: 'role-sales', name: '业务员' }),
      },
      userRole: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        create: vi.fn().mockResolvedValue({}),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      $queryRaw: vi.fn().mockResolvedValue([]),
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };
    const app = express();
    app.use(express.json());
    app.use('/admin', createAdminRouter({
      prisma,
      email: {
        isReal: true,
        describe: () => 'smtp',
        send: vi.fn().mockRejectedValue(new Error('535 5.7.8 Auth failed for smtp.internal.secret:587 token=re_live_secret_xyz')),
      },
    }));

    const res = await request(app)
      .post('/admin/users/pending-1/approve')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ roles: ['role-sales'], departmentId: 'dept-1' });
    expect(res.status).toBe(200);
    expect(res.body.emailStatus).toBe('failed');
    expect(res.body.emailError).toBeTruthy();
    expect(res.body.emailError).not.toContain('535');
    expect(res.body.emailError).not.toContain('smtp.internal.secret');
    expect(res.body.emailError).not.toContain('re_live_secret_xyz');
  });

  it('GET /audit-logs/export 按用户每分钟限流，超限返回 429 与 Retry-After', async () => {
    const prisma: any = {
      auditLog: {
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({}),
      },
    };
    const app = express();
    app.use(express.json());
    app.use('/admin', createAdminRouter({ prisma, auditExportRateLimit: { windowMs: 60_000, maxPerWindow: 2 } }));
    const exportToken = (userId: string) => createAuthService().signToken({
      userId,
      displayName: userId,
      roles: ['owner'],
      permissions: ['users:admin', 'audit:export'],
      departmentIds: [],
    } as any);

    expect((await request(app).get('/admin/audit-logs/export').set('Authorization', `Bearer ${exportToken('u-a')}`)).status).toBe(200);
    expect((await request(app).get('/admin/audit-logs/export').set('Authorization', `Bearer ${exportToken('u-a')}`)).status).toBe(200);
    const third = await request(app).get('/admin/audit-logs/export').set('Authorization', `Bearer ${exportToken('u-a')}`);
    expect(third.status).toBe(429);
    expect(third.body.error).toBe('RATE_LIMITED');
    expect(Number(third.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    // 不同用户互不影响
    expect((await request(app).get('/admin/audit-logs/export').set('Authorization', `Bearer ${exportToken('u-b')}`)).status).toBe(200);
  });

  it('W180-A: GET /audit-logs/export refreshes LRU order on rate-limited hits so active offenders stay throttled', async () => {
    const prisma: any = {
      auditLog: {
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({}),
      },
    };
    const app = express();
    app.use(express.json());
    app.use('/admin', createAdminRouter({ prisma, auditExportRateLimit: { windowMs: 60_000, maxPerWindow: 1, maxTrackedKeys: 2 } }));
    const exportToken = (userId: string) => createAuthService().signToken({
      userId,
      displayName: userId,
      roles: ['owner'],
      permissions: ['users:admin', 'audit:export'],
      departmentIds: [],
    } as any);
    const exportAs = (userId: string) =>
      request(app).get('/admin/audit-logs/export').set('Authorization', `Bearer ${exportToken(userId)}`);

    expect((await exportAs('u-a')).status).toBe(200); // map: [u-a]
    expect((await exportAs('u-b')).status).toBe(200); // map: [u-a, u-b]
    const limited = await exportAs('u-a'); // LRU refresh -> map: [u-b, u-a]
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe('RATE_LIMITED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect((await exportAs('u-c')).status).toBe(200); // evicts u-b (oldest), keeps u-a -> map: [u-a, u-c]
    const stillLimited = await exportAs('u-a'); // active offender u-a remains throttled
    expect(stillLimited.status).toBe(429);
    expect(Number(stillLimited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  });
});

describe('Wave 28 Track 1: PATCH /admin/users/:id 邮箱大小写查重、P2002→409 兜底与验证码清理', () => {
  it('rejects case-insensitive duplicate email with 409 DUPLICATE without updating account', async () => {
    const prisma: any = {
      userAccount: {
        findFirst: vi.fn().mockResolvedValue({ id: 'other-user' }),
        findUnique: vi.fn().mockResolvedValue({ status: 'active', metadata: {}, email: 'old@example.test' }),
        update: vi.fn(),
      },
      auditLog: { create: vi.fn() },
    };

    const res = await request(makeApp(prisma))
      .patch('/admin/users/user-1')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ email: 'Taken@Example.Test' });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ ok: false, error: 'DUPLICATE', field: 'email' });
    expect(prisma.userAccount.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { email: { equals: 'taken@example.test', mode: 'insensitive' }, id: { not: 'user-1' } },
    }));
    expect(prisma.userAccount.update).not.toHaveBeenCalled();
  });

  it('maps Prisma P2002 on PATCH /users/:id to 409 DUPLICATE via withRouteErrorGuard', async () => {
    const prisma: any = {
      userAccount: {
        findFirst: vi.fn().mockResolvedValue(null),
        findUnique: vi.fn().mockResolvedValue({ status: 'active', metadata: {}, email: 'old@example.test' }),
        update: vi.fn().mockRejectedValue(Object.assign(new Error('Unique constraint failed'), { code: 'P2002', meta: { target: ['email'] } })),
      },
      auditLog: { create: vi.fn() },
    };

    const res = await request(makeApp(prisma))
      .patch('/admin/users/user-1')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ email: 'race@example.test' });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ ok: false, error: 'DUPLICATE', field: 'email' });
  });

  it('normalizes email to lowercase and cleans up access:* verification codes on valid email update', async () => {
    const prisma: any = {
      userAccount: {
        findFirst: vi.fn().mockResolvedValue(null),
        findUnique: vi.fn().mockResolvedValue({ status: 'active', metadata: {}, email: 'Old@Example.Test' }),
        update: vi.fn().mockResolvedValue({}),
      },
      userVerificationCode: {
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const res = await request(makeApp(prisma))
      .patch('/admin/users/user-1')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ email: '  New@Example.Test  ' });

    expect(res.status).toBe(200);
    expect(prisma.userAccount.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: {
        email: 'new@example.test',
        metadata: expect.objectContaining({
          credentialVersion: expect.any(String),
          sessionsRevokedAt: expect.any(String),
        }),
      },
    });
    expect(prisma.userVerificationCode.deleteMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { id: { in: ['access:invite:user-1', 'access:recovery:user-1'] } },
          { email: 'old@example.test', purpose: { in: ['account-access-invite', 'account-access-recovery'] } },
        ],
      },
    });
  });
});

describe('W114: admin findMany take bounds and audit export quota', () => {
  it('bounds role, permission, department, knowledgeDocument, agentTool and userRole findMany calls', async () => {
    const prisma: any = {
      role: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue({ id: 'role-custom-1', name: '临时岗', isSystem: false, companyId: null }),
        delete: vi.fn().mockResolvedValue({}),
      },
      userRole: { count: vi.fn().mockResolvedValue(0), findMany: vi.fn().mockResolvedValue([]) },
      knowledgeAcl: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn().mockResolvedValue({}) },
      knowledgeDocument: { findMany: vi.fn().mockResolvedValue([]) },
      department: { findMany: vi.fn().mockResolvedValue([]) },
      permission: { findMany: vi.fn().mockResolvedValue([]) },
      agentTool: { findMany: vi.fn().mockResolvedValue([]) },
      agentPolicy: { deleteMany: vi.fn().mockResolvedValue({}) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };
    const app = makeApp(prisma);
    const ownerAuth = `Bearer ${createAuthService().signToken({
      userId: 'owner-1',
      displayName: 'Owner',
      roles: ['owner'],
      permissions: ['users:admin', 'knowledge:admin'],
      departmentIds: [],
    } as any)}`;

    expect((await request(app).get('/admin/roles').set('Authorization', ownerAuth)).status).toBe(200);
    expect(prisma.role.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 501, orderBy: { id: 'asc' } }));

    expect((await request(app).delete('/admin/roles/role-custom-1').set('Authorization', ownerAuth)).status).toBe(200);
    expect(prisma.userRole.count).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { roleId: 'role-custom-1', user: { deletedAt: null, status: { in: ['active', 'pending', 'suspended'] } } },
    }));
    expect(prisma.userRole.findMany).not.toHaveBeenCalled();

    prisma.userRole.count.mockResolvedValueOnce(12);
    prisma.userRole.findMany.mockResolvedValueOnce([{ user: { displayName: '账号甲' } }]);
    expect((await request(app).delete('/admin/roles/role-custom-1').set('Authorization', ownerAuth)).status).toBe(409);
    expect(prisma.userRole.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 5, orderBy: { id: 'asc' } }));

    expect((await request(app).get('/admin/knowledge-acl').set('Authorization', ownerAuth)).status).toBe(200);
    expect(prisma.knowledgeDocument.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 501, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }));
    expect(prisma.role.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 501, orderBy: { id: 'asc' } }));
    expect(prisma.department.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 1001, orderBy: [{ name: 'asc' }, { id: 'asc' }] }));

    expect((await request(app).get('/admin/permissions').set('Authorization', ownerAuth)).status).toBe(200);
    expect(prisma.permission.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 1001, orderBy: [{ scope: 'asc' }, { id: 'asc' }] }));

    expect((await request(app).get('/admin/tool-permissions').set('Authorization', ownerAuth)).status).toBe(200);
    expect(prisma.agentTool.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 501, orderBy: { id: 'asc' } }));
    expect(prisma.role.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 501, orderBy: { id: 'asc' } }));

    expect((await request(app).get('/admin/knowledge-documents').set('Authorization', ownerAuth)).status).toBe(200);
    expect(prisma.knowledgeDocument.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 501, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }));
  });

  it('GET /audit-logs/export stops at MAX without over-fetching a full extra page', async () => {
    const makeDataset = (count: number) => Array.from({ length: count }, (_, i) => ({
      id: `log-${String(count - i).padStart(6, '0')}`,
      actorId: 'u1',
      action: 'test_action',
      targetType: 'Order',
      targetId: `o-${i}`,
      detail: {},
      createdAt: new Date('2026-10-18T00:00:00Z'),
      actor: { id: 'u1', displayName: 'U1', email: 'u1@example.test' },
    }));

    const runCase = async (totalRows: number) => {
      const dataset = makeDataset(totalRows);
      const takes: number[] = [];
      let totalFetched = 0;
      const create = vi.fn().mockResolvedValue({});
      const prisma: any = {
        auditLog: {
          findMany: vi.fn(async ({ take, where }: { take: number; where?: any }) => {
            takes.push(take);
            const cursorBranch = Array.isArray(where?.AND) ? where.AND.find((clause: any) => Array.isArray(clause?.OR))?.OR : undefined;
            const filtered = cursorBranch
              ? dataset.filter(row => {
                  const ltDate = cursorBranch[0]?.createdAt?.lt;
                  const eqDate = cursorBranch[1]?.createdAt;
                  const ltId = cursorBranch[1]?.id?.lt;
                  const rowTime = row.createdAt.getTime();
                  return (ltDate && rowTime < new Date(ltDate).getTime())
                    || (eqDate && rowTime === new Date(eqDate).getTime() && row.id < ltId);
                })
              : dataset;
            const slice = filtered.slice(0, take);
            totalFetched += slice.length;
            return slice;
          }),
          create,
        },
      };
      const app = express();
      app.use(express.json());
      app.use('/admin', createAdminRouter({ prisma, auditExportRateLimit: false }));
      const auth = `Bearer ${createAuthService().signToken({
        userId: 'exporter',
        displayName: 'Exporter',
        roles: ['owner'],
        permissions: ['users:admin', 'audit:export'],
        departmentIds: [],
      } as any)}`;
      const res = await request(app).get('/admin/audit-logs/export').set('Authorization', auth);
      expect(res.status).toBe(200);
      return { takes, totalFetched, detail: create.mock.calls[0][0].data.detail };
    };

    const exact = await runCase(5000);
    expect(exact.detail).toMatchObject({ rowCount: 5000, truncated: false });
    expect(exact.totalFetched).toBe(5000);
    expect(exact.takes).toEqual([...Array(10).fill(500), 1]);

    const over = await runCase(5600);
    expect(over.detail).toMatchObject({ rowCount: 5000, truncated: true });
    expect(over.totalFetched).toBe(5001);
    expect(over.takes).toEqual([...Array(10).fill(500), 1]);
  });
});
