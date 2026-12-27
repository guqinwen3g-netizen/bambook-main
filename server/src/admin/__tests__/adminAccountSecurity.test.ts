import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAuthService } from '../../auth/service';
import { createAdminRouter } from '../route';

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';
const SALES_A = `role-sales@${COMPANY_A}`;
const SALES_B = `role-sales@${COMPANY_B}`;

function ownerToken(companyId = COMPANY_A) {
  return createAuthService().signToken({
    userId: 'owner-a',
    displayName: '总经理甲',
    roles: ['owner'],
    companyId,
    permissions: ['users:read', 'users:write', 'users:admin', 'roles:read', 'roles:write'],
    departmentIds: [],
  } as any);
}

function makeFixture(opts: {
  existing?: any;
  memberships?: Array<{ companyId: string; status: string }>;
  existingRoles?: Array<{ roleId: string; role: { id: string; name: string; companyId: string | null } | null }>;
  seatLimit?: number | null;
  activeSeats?: number;
  createError?: any;
} = {}) {
  const existing = opts.existing ?? null;
  const memberships = opts.memberships ?? [];
  const existingRoles = opts.existingRoles ?? [];
  const salesRole = { id: SALES_A, name: '业务员', isSystem: true, companyId: COMPANY_A };
  const rawSqlCalls: string[] = [];

  const tx: any = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      rawSqlCalls.push(strings.join('?') + ' :: ' + values.map(String).join(','));
      return [];
    }),
    company: {
      findUnique: vi.fn(async () => ({ id: COMPANY_A, name: '甲公司', seatLimit: opts.seatLimit === undefined ? 5 : opts.seatLimit, settings: {} })),
      findUniqueOrThrow: vi.fn(async () => ({ id: COMPANY_A, name: '甲公司', seatLimit: opts.seatLimit === undefined ? 5 : opts.seatLimit, settings: {} })),
      update: vi.fn(async () => ({})),
    },
    companyMember: {
      findMany: vi.fn(async () => memberships),
      findUnique: vi.fn(async () => null),
      count: vi.fn(async () => opts.activeSeats ?? 1),
      upsert: vi.fn(async ({ create }: any) => create),
      update: vi.fn(async ({ data }: any) => data),
    },
    userAccount: {
      findFirst: vi.fn(async () => existing),
      findUnique: vi.fn(async ({ where }: any) => (existing && where?.id === existing.id ? existing : null)),
      create: vi.fn(async ({ data }: any) => {
        if (opts.createError) throw opts.createError;
        return { id: 'user_created_1', ...data };
      }),
      update: vi.fn(async ({ where, data }: any) => ({ id: where.id, ...data })),
    },
    userRole: {
      findMany: vi.fn(async () => existingRoles),
      deleteMany: vi.fn(async () => ({ count: 1 })),
      create: vi.fn(async ({ data }: any) => data),
    },
    role: {
      findUnique: vi.fn(async ({ where }: any) => (where?.id === SALES_A ? salesRole : null)),
      findFirst: vi.fn(async () => null),
    },
    department: {
      findUnique: vi.fn(async () => ({ id: 'dept-a', parentId: `root@${COMPANY_A}`, status: 'active', companyId: COMPANY_A })),
    },
    auditLog: {
      create: vi.fn(async () => ({})),
    },
  };

  const prisma: any = {
    ...tx,
    $transaction: vi.fn(async (fn: any) => fn(tx)),
  };

  const app = express();
  app.use(express.json());
  app.use('/admin', createAdminRouter({ prisma }));
  return { app, prisma, tx, rawSqlCalls };
}

const baseBody = {
  displayName: '新成员',
  email: 'Member@Example.COM',
  password: 'SafePassword123',
  roles: [SALES_A],
  departmentId: 'dept-a',
};

describe('POST /admin/users 多租户账号安全防线与席位控制', () => {
  it('统一将邮箱 trim().toLowerCase() 并以大小写不敏感条件查重', async () => {
    const f = makeFixture();
    const res = await request(f.app)
      .post('/admin/users')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .send({ ...baseBody, email: '  Alice.Wu@Example.COM  ' });

    expect(res.status).toBe(200);
    expect(f.prisma.userAccount.findFirst).toHaveBeenCalledWith({
      where: { email: { equals: 'alice.wu@example.com', mode: 'insensitive' } },
    });
    expect(f.tx.userAccount.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ email: 'alice.wu@example.com' }),
      }),
    );
  });

  it('命中他司停用账号时返回 409，绝不改密、重激活或删除角色', async () => {
    const f = makeFixture({
      existing: { id: 'u-other', email: 'member@example.com', status: 'disabled', deletedAt: null, platformRole: null, metadata: {} },
      memberships: [{ companyId: COMPANY_B, status: 'suspended' }],
      existingRoles: [{ roleId: SALES_B, role: { id: SALES_B, name: '业务员', companyId: COMPANY_B } }],
    });

    const res = await request(f.app)
      .post('/admin/users')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .send(baseBody);

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('CROSS_TENANT_ACCOUNT_CONFLICT');
    expect(f.tx.userAccount.update).not.toHaveBeenCalled();
    expect(f.tx.userRole.deleteMany).not.toHaveBeenCalled();
    expect(f.tx.companyMember.upsert).not.toHaveBeenCalled();
  });

  it('命中曾在其他公司任职过的历史账号（即使已 left）时拒绝重激活并返回 409', async () => {
    const f = makeFixture({
      existing: { id: 'u-multi', email: 'member@example.com', status: 'disabled', deletedAt: null, platformRole: null, metadata: {} },
      memberships: [
        { companyId: COMPANY_A, status: 'suspended' },
        { companyId: COMPANY_B, status: 'left' },
      ],
      existingRoles: [{ roleId: SALES_A, role: { id: SALES_A, name: '业务员', companyId: COMPANY_A } }],
    });

    const res = await request(f.app)
      .post('/admin/users')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .send(baseBody);

    expect(res.status).toBe(409);
    expect(f.tx.userAccount.update).not.toHaveBeenCalled();
    expect(f.tx.userRole.deleteMany).not.toHaveBeenCalled();
  });

  it('命中带跨公司或全局角色的停用账号时拒绝重激活并返回 409', async () => {
    const f = makeFixture({
      existing: { id: 'u-foreign-role', email: 'member@example.com', status: 'disabled', deletedAt: null, platformRole: null, metadata: {} },
      memberships: [{ companyId: COMPANY_A, status: 'suspended' }],
      existingRoles: [{ roleId: 'role-legacy-global', role: { id: 'role-legacy-global', name: '旧全局', companyId: null } }],
    });

    const res = await request(f.app)
      .post('/admin/users')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .send(baseBody);

    expect(res.status).toBe(409);
    expect(f.tx.userAccount.update).not.toHaveBeenCalled();
    expect(f.tx.userRole.deleteMany).not.toHaveBeenCalled();
  });

  it('命中无任何公司归属的软删历史账号时拒绝重激活并返回 409', async () => {
    const f = makeFixture({
      existing: { id: 'u-orphan', email: 'member@example.com', status: 'disabled', deletedAt: BigInt(1700000000000), platformRole: null, metadata: {} },
      memberships: [],
      existingRoles: [],
    });

    const res = await request(f.app)
      .post('/admin/users')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .send(baseBody);

    expect(res.status).toBe(409);
    expect(f.tx.userAccount.update).not.toHaveBeenCalled();
    expect(f.tx.userRole.deleteMany).not.toHaveBeenCalled();
  });

  it('命中停用的平台账号时拒绝重激活', async () => {
    const f = makeFixture({
      existing: { id: 'u-plat', email: 'member@example.com', status: 'disabled', deletedAt: null, platformRole: 'platform_admin', metadata: {} },
    });

    const res = await request(f.app)
      .post('/admin/users')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .send(baseBody);

    expect(res.status).toBe(403);
    expect(res.body.error).toBe('PLATFORM_IDENTITY_ONLY');
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('仅归属本公司的停用账号允许重激活，且 userRole.deleteMany 严格限定当前公司', async () => {
    const f = makeFixture({
      existing: { id: 'u-same', email: 'MEMBER@example.com', status: 'disabled', deletedAt: null, platformRole: null, metadata: { keep: true } },
      memberships: [{ companyId: COMPANY_A, status: 'suspended' }],
      existingRoles: [{ roleId: SALES_A, role: { id: SALES_A, name: '业务员', companyId: COMPANY_A } }],
      seatLimit: 5,
      activeSeats: 2,
    });

    const res = await request(f.app)
      .post('/admin/users')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .send(baseBody);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, userId: 'u-same', reactivated: true });
    expect(f.tx.userRole.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u-same', role: { companyId: COMPANY_A } },
    });
    expect(f.tx.userAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'u-same' },
        data: expect.objectContaining({ email: 'member@example.com', status: 'active' }),
      }),
    );
  });

  it('普通公司建号在事务内锁 Company 行并校验有效席位上限，满额返回 409', async () => {
    const f = makeFixture({ seatLimit: 3, activeSeats: 3 });

    const res = await request(f.app)
      .post('/admin/users')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .send(baseBody);

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('SEAT_LIMIT_REACHED');
    expect(f.rawSqlCalls.some(sql => sql.includes('FROM "Company"') && sql.includes('FOR NO KEY UPDATE'))).toBe(true);
    expect(f.tx.companyMember.count).toHaveBeenCalledWith({
      where: { companyId: COMPANY_A, status: 'active', user: { status: 'active', deletedAt: null } },
    });
    expect(f.tx.userAccount.create).not.toHaveBeenCalled();
    expect(f.tx.companyMember.upsert).not.toHaveBeenCalled();
  });

  it('唯一键冲突 P2002 返回 409 DUPLICATE 而非 500', async () => {
    const f = makeFixture({
      createError: Object.assign(new Error('Unique constraint failed on the fields: (`email`)'), { code: 'P2002' }),
    });

    const res = await request(f.app)
      .post('/admin/users')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .send(baseBody);

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ ok: false, error: 'DUPLICATE', field: 'email' });
  });
});

describe('POST /admin/users/:id/approve 席位并发锁与有效用户口径', () => {
  function makeApproveFixture(opts: { seatLimit: number | null; activeSeats: number }) {
    const salesRole = { id: SALES_A, name: '业务员', isSystem: true, companyId: COMPANY_A };
    const rawSqlCalls: string[] = [];
    const applicants: Record<string, { user: any; member: any }> = {
      'app-1': {
        user: { id: 'app-1', status: 'pending', primaryDeptId: null, metadata: {}, email: 'a1@example.test', displayName: '申请人一' },
        member: { id: 'cm-1', companyId: COMPANY_A, userId: 'app-1', status: 'pending' },
      },
      'app-2': {
        user: { id: 'app-2', status: 'pending', primaryDeptId: null, metadata: {}, email: 'a2@example.test', displayName: '申请人二' },
        member: { id: 'cm-2', companyId: COMPANY_A, userId: 'app-2', status: 'pending' },
      },
    };
    let activeSeats = opts.activeSeats;
    let lockChain = Promise.resolve();

    const tx: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
        rawSqlCalls.push(strings.join('?') + ' :: ' + values.map(String).join(','));
        return [];
      }),
      company: {
        findUnique: vi.fn(async () => ({ seatLimit: opts.seatLimit })),
      },
      companyMember: {
        findMany: vi.fn(async ({ where }: any) => {
          const entry = applicants[where.userId];
          return entry ? [{ companyId: entry.member.companyId }] : [];
        }),
        findUnique: vi.fn(async ({ where }: any) => applicants[where.companyId_userId.userId]?.member ?? null),
        count: vi.fn(async () => activeSeats),
        update: vi.fn(async ({ where, data }: any) => {
          const entry = Object.values(applicants).find(a => a.member.id === where.id)!;
          if (entry.member.status !== 'active' && data.status === 'active') activeSeats += 1;
          Object.assign(entry.member, data);
          return entry.member;
        }),
      },
      userAccount: {
        findUnique: vi.fn(async ({ where }: any) => applicants[where.id]?.user ?? null),
        update: vi.fn(async ({ where, data }: any) => Object.assign(applicants[where.id].user, data)),
      },
      department: {
        findUnique: vi.fn(async () => ({ id: 'dept-a', name: '业务部', parentId: `root@${COMPANY_A}`, status: 'active', companyId: COMPANY_A })),
      },
      role: {
        findUnique: vi.fn(async () => salesRole),
        findFirst: vi.fn(async () => salesRole),
      },
      userRole: {
        deleteMany: vi.fn(async () => ({ count: 0 })),
        create: vi.fn(async () => ({})),
      },
      auditLog: {
        create: vi.fn(async () => ({})),
      },
    };

    const prisma: any = {
      ...tx,
      // 模拟 Company 行锁导致的事务串行化，验证并发审批仅允许 1 人通过
      $transaction: vi.fn(async (fn: any) => {
        const run = lockChain.then(() => fn(tx));
        lockChain = run.then(() => undefined, () => undefined);
        return run;
      }),
    };

    const app = express();
    app.use(express.json());
    app.use('/admin', createAdminRouter({ prisma }));
    return { app, prisma, tx, rawSqlCalls };
  }

  it('审批事务先锁 Company 行再锁 UserAccount 行，并按有效在用账号口径计数', async () => {
    const f = makeApproveFixture({ seatLimit: 5, activeSeats: 2 });
    const res = await request(f.app)
      .post('/admin/users/app-1/approve')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .send({ roles: [SALES_A], departmentId: 'dept-a' });

    expect(res.status).toBe(200);
    const companyLockIdx = f.rawSqlCalls.findIndex(sql => sql.includes('FROM "Company"') && sql.includes('FOR NO KEY UPDATE'));
    const userLockIdx = f.rawSqlCalls.findIndex(sql => sql.includes('FROM "UserAccount"') && sql.includes('FOR NO KEY UPDATE'));
    expect(companyLockIdx).toBeGreaterThanOrEqual(0);
    expect(userLockIdx).toBeGreaterThan(companyLockIdx);
    expect(f.tx.companyMember.count).toHaveBeenCalledWith({
      where: {
        companyId: COMPANY_A,
        status: 'active',
        user: { status: 'active', deletedAt: null },
      },
    });
  });

  it('仅剩 1 个席位时并发审批 2 个待审批申请，只能通过 1 个、另 1 个返回 409 SEAT_LIMIT_REACHED', async () => {
    const f = makeApproveFixture({ seatLimit: 3, activeSeats: 2 });
    const [r1, r2] = await Promise.all([
      request(f.app).post('/admin/users/app-1/approve').set('Authorization', `Bearer ${ownerToken()}`).send({ roles: [SALES_A], departmentId: 'dept-a' }),
      request(f.app).post('/admin/users/app-2/approve').set('Authorization', `Bearer ${ownerToken()}`).send({ roles: [SALES_A], departmentId: 'dept-a' }),
    ]);

    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const rejected = r1.status === 409 ? r1 : r2;
    expect(rejected.body.error).toBe('SEAT_LIMIT_REACHED');
  });
});
