import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createPlatformRouter } from './route';
import { createAuthService } from '../auth/service';
import { SYSTEM_ROLE_IDS, SYSTEM_ROLE_META } from '../_shared/rolePermissionMatrix';

function createProvisioningFixture() {
  const companies: any[] = [];
  const users: any[] = [
    {
      id: 'platform-admin',
      platformRole: 'platform_admin',
      status: 'active',
      deletedAt: null,
      displayName: 'Platform Admin',
      email: 'platform@example.invalid',
      passwordHash: 'hash',
      metadata: {},
      companyMembers: [],
      roles: [],
    },
  ];
  const createdRoles: any[] = [];
  const createdUserRoles: any[] = [];
  const createdMembers: any[] = [];
  const permissions: any[] = [];
  const departments: any[] = [];

  const db: any = {
    $queryRawUnsafe: vi.fn(async () => []),
    $executeRaw: vi.fn(async () => 0),
    systemConfig: {
      findUnique: vi.fn(async () => null),
    },
    company: {
      findUnique: vi.fn(async ({ where }: any) => companies.find(c => (where.id ? c.id === where.id : c.slug === where.slug)) ?? null),
      create: vi.fn(async ({ data }: any) => {
        companies.push(data);
        return data;
      }),
    },
    userAccount: {
      findUnique: vi.fn(async ({ where }: any) => users.find(u => u.id === where.id) ?? null),
      findFirst: vi.fn(async ({ where }: any) => users.find(u => u.email.toLowerCase() === where.email.equals.toLowerCase() && u.deletedAt === null) ?? null),
      create: vi.fn(async ({ data }: any) => {
        const user = { ...data, deletedAt: null, platformRole: null, companyMembers: [], roles: [] };
        users.push(user);
        return user;
      }),
    },
    role: {
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: any) => {
        createdRoles.push(data);
        return data;
      }),
    },
    permission: {
      createMany: vi.fn(async ({ data }: any) => {
        for (const item of data) {
          if (!permissions.some(p => p.scope === item.scope)) permissions.push(item);
        }
        return { count: data.length };
      }),
      findMany: vi.fn(async ({ where }: any) => permissions.filter(p => where.scope.in.includes(p.scope))),
    },
    rolePermission: {
      createMany: vi.fn(async () => ({ count: 0 })),
    },
    department: {
      upsert: vi.fn(async ({ create }: any) => {
        departments.push(create);
        return create;
      }),
    },
    companyMember: {
      upsert: vi.fn(async ({ create }: any) => {
        createdMembers.push(create);
        return create;
      }),
    },
    userRole: {
      create: vi.fn(async ({ data }: any) => {
        createdUserRoles.push(data);
        return data;
      }),
    },
    auditLog: {
      create: vi.fn(async ({ data }: any) => data),
    },
  };
  db.$transaction = vi.fn(async (work: any) => work(db));

  const app = express();
  app.use(express.json());
  app.use(
    '/api/platform',
    createPlatformRouter({
      prisma: db,
      publicUrl: 'https://example.invalid',
      email: { isReal: true, send: vi.fn(async () => undefined) } as any,
    }),
  );
  const auth = createAuthService();
  const token = auth.signToken({
    userId: 'platform-admin',
    roles: [],
    permissions: ['*'],
    departmentIds: [],
  });
  const createCompany = (body: Record<string, unknown>) =>
    request(app)
      .post('/api/platform/companies')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: '示例外贸公司',
        slug: 'demo-trade-co',
        ownerName: '张负责',
        ownerEmail: 'owner@demo-trade.invalid',
        deliveryMode: 'password',
        initialPassword: 'SafePassword123!',
        ...body,
      });

  return { db, companies, createdUserRoles, createdMembers, createCompany };
}

describe('platform company provisioning ownerRoleCode validation (P2-3)', () => {
  it.each([
    [SYSTEM_ROLE_IDS.ADMIN, '已停用'],
    [SYSTEM_ROLE_IDS.SALES_MANAGER, '已停用'],
    [SYSTEM_ROLE_IDS.SALES, '业务部门'],
    ['role-unknown', '有效的业务岗位'],
    ['super-admin', '有效的业务岗位'],
  ])('rejects disallowed ownerRoleCode=%s with 400 INVALID_ROLE without opening a transaction', async (ownerRoleCode, expectedHint) => {
    const f = createProvisioningFixture();
    const res = await f.createCompany({ ownerRoleCode });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ ok: false, error: 'INVALID_ROLE' });
    expect(String(res.body.message)).toContain(expectedHint);
    expect(f.db.$transaction).not.toHaveBeenCalled();
    expect(f.db.company.create).not.toHaveBeenCalled();
    expect(f.db.userRole.create).not.toHaveBeenCalled();
  });

  it.each([
    SYSTEM_ROLE_IDS.SUPER_ADMIN,
    SYSTEM_ROLE_IDS.FINANCE,
    SYSTEM_ROLE_IDS.QC,
    SYSTEM_ROLE_IDS.LOGISTICS,
  ])('allows valid top-level ownerRoleCode=%s and assigns it to the company root department', async (ownerRoleCode) => {
    const f = createProvisioningFixture();
    const res = await f.createCompany({ slug: `co-${ownerRoleCode}`, ownerRoleCode });
    expect(res.status).toBe(201);
    expect(res.body.ok).toBe(true);
    expect(f.createdUserRoles).toHaveLength(1);
    expect(f.createdUserRoles[0]).toMatchObject({
      roleId: `${ownerRoleCode}@${res.body.company.id}`,
      departmentId: `dept-company@${res.body.company.id}`,
    });
    expect(f.createdMembers[0].jobTitle).toBe(SYSTEM_ROLE_META[ownerRoleCode].name);
  });

  it.each(['', undefined])('allows blank/omitted ownerRoleCode (%j) without assigning a root-department role', async (ownerRoleCode) => {
    const f = createProvisioningFixture();
    const payload: Record<string, unknown> = { slug: ownerRoleCode === '' ? 'co-empty-role' : 'co-omitted-role' };
    if (ownerRoleCode !== undefined) payload.ownerRoleCode = ownerRoleCode;
    const res = await f.createCompany(payload);
    expect(res.status).toBe(201);
    expect(res.body.ok).toBe(true);
    expect(f.createdUserRoles).toHaveLength(0);
    expect(f.db.userRole.create).not.toHaveBeenCalled();
    expect(f.createdMembers[0].jobTitle).toBeNull();
  });
});
