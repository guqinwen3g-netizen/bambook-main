import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createPlatformRouter } from './route';
import { MAX_SEAT_LIMIT } from './settings';
import { createPlatformCompanySettings } from './companySettings';
import { createCompany } from './companyProvisioning';
import { setCompanyAccountAccess } from '../admin/companyAccountLifecycle';
import { createAuthService, type TokenPayload } from '../auth/service';
import { createMistState } from '../shared/mistWorkspace';
import { logger } from '../lib/logger';

const COMPANY_ID = '00000000-0000-4000-8000-000000000101';

function buildPlatformApp() {
  const companies: any[] = [
    {
      id: COMPANY_ID,
      name: '示例公司',
      slug: 'sample-co',
      status: 'active',
      plan: 'standard',
      seatLimit: 10,
      settings: { administratorIds: ['owner-1'] },
      createdAt: new Date(0),
    },
  ];
  const users: any[] = [
    {
      id: 'platform-1',
      platformRole: 'platform_admin',
      status: 'active',
      deletedAt: null,
      displayName: '平台管理员',
      email: 'platform@example.invalid',
      passwordHash: 'h',
      metadata: {},
      companyMembers: [],
      roles: [],
    },
    {
      id: 'owner-1',
      platformRole: null,
      status: 'active',
      deletedAt: null,
      displayName: '管理员甲',
      email: 'owner@example.invalid',
      passwordHash: 'h',
      metadata: { credentialVersion: 'v-owner' },
      primaryDeptId: null,
      primaryDepartment: null,
      companyMembers: [],
      roles: [],
    },
    {
      id: 'member-1',
      platformRole: null,
      status: 'active',
      deletedAt: null,
      displayName: '成员乙',
      email: 'member@example.invalid',
      passwordHash: 'h',
      metadata: { credentialVersion: 'v-member-1', lastPasswordResetAt: '2026-12-01T00:00:00Z' },
      primaryDeptId: null,
      primaryDepartment: null,
      companyMembers: [],
      roles: [],
    },
    {
      id: 'left-1',
      platformRole: null,
      status: 'active',
      deletedAt: null,
      displayName: '已移出丙',
      email: 'left@example.invalid',
      passwordHash: 'h',
      metadata: { credentialVersion: 'v-left-1' },
      primaryDeptId: null,
      primaryDepartment: null,
      companyMembers: [],
      roles: [],
    },
  ];
  const memberships: any[] = [
    { companyId: COMPANY_ID, userId: 'owner-1', status: 'active' },
    { companyId: COMPANY_ID, userId: 'member-1', status: 'active' },
    { companyId: COMPANY_ID, userId: 'left-1', status: 'left' },
  ];
  const rawSqlCalls: string[] = [];

  const db: any = {
    $queryRawUnsafe: vi.fn(async (sql: string) => {
      rawSqlCalls.push(sql);
      return [];
    }),
    $executeRaw: vi.fn(async () => 0),
    systemConfig: {
      findUnique: vi.fn(async () => null),
      upsert: vi.fn(async ({ create, update }: any) => ({ ...create, ...update, version: 1 })),
    },
    company: {
      findUnique: vi.fn(async ({ where }: any) => companies.find(c => (where.id ? c.id === where.id : c.slug === where.slug)) ?? null),
      findUniqueOrThrow: vi.fn(async ({ where }: any) => {
        const c = companies.find(row => row.id === where.id);
        if (!c) throw { code: 'P2025' };
        return c;
      }),
      findFirst: vi.fn(async ({ where }: any) => companies.find(c => c.id === where.id) ?? null),
      findMany: vi.fn(async () => companies.map(c => ({ ...c, _count: { members: 2, workspaces: 1 } }))),
      create: vi.fn(async ({ data }: any) => {
        companies.push(data);
        return data;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const c = companies.find(row => row.id === where.id);
        if (!c) throw { code: 'P2025' };
        return Object.assign(c, data);
      }),
    },
    userAccount: {
      findUnique: vi.fn(async ({ where }: any) => {
        const u = users.find(row => row.id === where.id);
        return u ? structuredClone(u) : null;
      }),
      findUniqueOrThrow: vi.fn(async ({ where }: any) => {
        const u = users.find(row => row.id === where.id);
        if (!u) throw { code: 'P2025' };
        return structuredClone(u);
      }),
      findFirst: vi.fn(async ({ where }: any) => {
        const u = users.find(row => {
          if (where.id) return row.id === where.id;
          if (where.email?.equals) return row.email.toLowerCase() === where.email.equals.toLowerCase() && (where.deletedAt === undefined || row.deletedAt === where.deletedAt);
          return false;
        });
        return u ? structuredClone(u) : null;
      }),
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: any) => {
        const u = { ...data, deletedAt: null, platformRole: null, companyMembers: [], roles: [] };
        users.push(u);
        return u;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const u = users.find(row => row.id === where.id);
        if (!u) throw { code: 'P2025' };
        return Object.assign(u, data);
      }),
    },
    companyMember: {
      findUnique: vi.fn(async ({ where }: any) => {
        const m = memberships.find(row => row.companyId === where.companyId_userId.companyId && row.userId === where.companyId_userId.userId);
        return m ? { ...m } : null;
      }),
      findMany: vi.fn(async ({ where }: any) => memberships.filter(m => m.companyId === where.companyId && (!where.status || m.status === where.status))),
      count: vi.fn(async ({ where }: any) => memberships.filter(m => m.companyId === where.companyId && m.status === 'active' && (!where.userId?.not || m.userId !== where.userId.not)).length),
      upsert: vi.fn(async ({ where, create, update }: any) => {
        const m = memberships.find(row => row.companyId === where.companyId_userId.companyId && row.userId === where.companyId_userId.userId);
        if (m) return Object.assign(m, update);
        memberships.push(create);
        return create;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const m = memberships.find(row => row.companyId === where.companyId_userId.companyId && row.userId === where.companyId_userId.userId);
        if (!m) throw { code: 'P2025' };
        return Object.assign(m, data);
      }),
    },
    role: { findMany: vi.fn(async () => []), create: vi.fn(async ({ data }: any) => data) },
    permission: { createMany: vi.fn(async () => ({ count: 0 })), findMany: vi.fn(async () => []) },
    rolePermission: { createMany: vi.fn(async () => ({ count: 0 })) },
    department: { upsert: vi.fn(async ({ create }: any) => create), findFirst: vi.fn(async () => null), updateMany: vi.fn(async () => ({ count: 0 })) },
    userRole: { findFirst: vi.fn(async () => null), create: vi.fn(async ({ data }: any) => data), deleteMany: vi.fn(async () => ({ count: 0 })) },
    teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
    team: { updateMany: vi.fn(async () => ({ count: 0 })) },
    orderApprovalAuthority: { updateMany: vi.fn(async () => ({ count: 0 })) },
    userPermissionOverrides: { updateMany: vi.fn(async () => ({ count: 0 })) },
    auditLog: {
      count: vi.fn(async () => 0),
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: any) => data),
    },
  };
  db.$transaction = vi.fn(async (work: any) => (Array.isArray(work) ? Promise.all(work) : work(db)));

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
  const token = auth.signToken({ userId: 'platform-1', roles: [], permissions: ['*'], departmentIds: [] });
  const call = (method: 'get' | 'post' | 'patch' | 'delete', path: string) =>
    request(app)[method]('/api/platform' + path).set('Authorization', `Bearer ${token}`);

  return { db, users, companies, memberships, rawSqlCalls, call };
}

describe('W177 platform locks, bounds, races, pagination and redaction', () => {
  describe('[P1] Company serialization uses FOR NO KEY UPDATE to avoid 40P01 deadlocks', () => {
    it('PATCH /companies/:id locks Company FOR NO KEY UPDATE', async () => {
      const f = buildPlatformApp();
      const res = await f.call('patch', `/companies/${COMPANY_ID}`).send({ name: '新公司名' });
      expect(res.status).toBe(200);
      expect(f.rawSqlCalls).toEqual([
        expect.stringMatching(/FROM "Company".*FOR NO KEY UPDATE/),
      ]);
    });

    it('POST /companies/:id/members locks Company FOR NO KEY UPDATE then UserAccount FOR UPDATE', async () => {
      const f = buildPlatformApp();
      const res = await f.call('post', `/companies/${COMPANY_ID}/members`).send({ email: 'left@example.invalid' });
      expect(res.status).toBe(200);
      expect(f.rawSqlCalls).toHaveLength(2);
      expect(f.rawSqlCalls[0]).toMatch(/FROM "Company".*FOR NO KEY UPDATE/);
      expect(f.rawSqlCalls[1]).toMatch(/FROM "UserAccount".*FOR NO KEY UPDATE/);
    });

    it('DELETE /companies/:id/members/:userId locks Company -> Department -> Team -> UserAccount FOR NO KEY UPDATE', async () => {
      const f = buildPlatformApp();
      const res = await f.call('delete', `/companies/${COMPANY_ID}/members/member-1`);
      expect(res.status).toBe(200);
      expect(f.rawSqlCalls).toHaveLength(4);
      expect(f.rawSqlCalls[0]).toMatch(/FROM "Company".*FOR NO KEY UPDATE/);
      expect(f.rawSqlCalls[1]).toMatch(/FROM "Department".*ORDER BY "id" ASC FOR NO KEY UPDATE/);
      expect(f.rawSqlCalls[2]).toMatch(/FROM "Team".*ORDER BY "id" ASC FOR NO KEY UPDATE/);
      expect(f.rawSqlCalls[3]).toMatch(/FROM "UserAccount".*FOR NO KEY UPDATE/);
    });

    it('companySettings.update locks Company FOR NO KEY UPDATE', async () => {
      const rawSqlCalls: string[] = [];
      const ctx = { id: () => 'id-1', now: '2026-12-01T00:00:00Z', actorId: 'owner-1', actorName: 'Owner', can: () => true };
      const row: any = { id: 'ws-1', ownerId: 'owner-1', companyId: COMPANY_ID, revision: 1, state: createMistState(ctx, 'empty') };
      const user: any = { id: 'platform-1', displayName: '平台', status: 'active', platformRole: 'platform_admin', deletedAt: null, roles: [], companyMembers: [], metadata: {} };
      const db: any = {
        $queryRawUnsafe: vi.fn(async (sql: string) => {
          rawSqlCalls.push(sql);
          return [];
        }),
        userAccount: { findFirst: vi.fn(async () => user) },
        company: { findFirst: vi.fn(async () => ({ id: COMPANY_ID, name: '示例', status: 'active', settings: {} })) },
        mistWorkspace: {
          findMany: vi.fn(async () => [row]),
          findFirst: vi.fn(async () => row),
          update: vi.fn(async ({ data }: any) => Object.assign(row, data)),
        },
        mistCommandReceipt: { findUnique: vi.fn(async () => null), create: vi.fn(async ({ data }: any) => data) },
        auditLog: { create: vi.fn(async () => ({})) },
      };
      db.$transaction = async (work: any) => work(db);
      const prior: TokenPayload = { userId: 'platform-1', roles: [], permissions: [], departmentIds: [], platformOnly: true };
      const svc = createPlatformCompanySettings(db);
      await svc.update(prior, COMPANY_ID, { requestId: 'req-w177-001', expectedRevision: 1, patch: { workspaceName: '雾织新名' } });
      expect(rawSqlCalls[0]).toMatch(/FROM "Company".*FOR NO KEY UPDATE/);
    });

    it('setCompanyAccountAccess locks Company FOR NO KEY UPDATE', async () => {
      const sqlChunks: string[] = [];
      const db: any = {
        $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
          sqlChunks.push(strings.join('?'));
          return [{ id: COMPANY_ID }];
        }),
        companyMember: {
          findUnique: vi.fn(async () => ({
            id: 'cm-1',
            status: 'active',
            company: { id: COMPANY_ID, status: 'active', seatLimit: 5 },
            user: { id: 'member-1', status: 'active', deletedAt: null, metadata: {} },
          })),
          update: vi.fn(async () => ({})),
        },
        department: { updateMany: vi.fn(async () => ({ count: 0 })) },
        team: { updateMany: vi.fn(async () => ({ count: 0 })) },
        userAccount: { update: vi.fn(async () => ({})) },
        auditLog: { create: vi.fn(async () => ({})) },
      };
      db.$transaction = async (work: any) => work(db);
      await setCompanyAccountAccess(db, { companyId: COMPANY_ID, userId: 'member-1', actorId: 'owner-1', enabled: false });
      expect(sqlChunks[0]).toMatch(/FROM "Company".*FOR NO KEY UPDATE/);
    });
  });

  describe('[P1] seatLimit <= INT4_MAX (2_147_483_647)', () => {
    it('rejects seatLimit above INT4_MAX and accepts INT4_MAX on POST /companies, PATCH /companies/:id, and PATCH /settings', async () => {
      const f = buildPlatformApp();
      const baseCompany = {
        name: '边界公司',
        slug: 'bound-co',
        ownerName: '负责人',
        ownerEmail: 'bound-owner@example.invalid',
        deliveryMode: 'password',
        initialPassword: 'SafePassword123!',
      };

      expect((await f.call('post', '/companies').send({ ...baseCompany, seatLimit: MAX_SEAT_LIMIT + 1 })).status).toBe(400);
      expect((await f.call('post', '/companies').send({ ...baseCompany, seatLimit: MAX_SEAT_LIMIT })).status).toBe(201);

      expect((await f.call('patch', `/companies/${COMPANY_ID}`).send({ seatLimit: MAX_SEAT_LIMIT + 1 })).status).toBe(400);
      expect((await f.call('patch', `/companies/${COMPANY_ID}`).send({ seatLimit: MAX_SEAT_LIMIT })).status).toBe(200);

      expect((await f.call('patch', '/settings').send({ plan: 'standard', seatLimit: MAX_SEAT_LIMIT + 1, version: 0 })).status).toBe(400);
      expect((await f.call('patch', '/settings').send({ plan: 'standard', seatLimit: MAX_SEAT_LIMIT, version: 0 })).status).toBe(200);
    });
  });

  describe('[P2] In-tx UserAccount recheck, locked metadata merge, and duplicate-remove guard', () => {
    it.each([
      ['disabled', { status: 'disabled', deletedAt: null, platformRole: null }, 409, 'ACCOUNT_INACTIVE'],
      ['deleted', { status: 'active', deletedAt: new Date(), platformRole: null }, 404, 'ACCOUNT_NOT_FOUND'],
      ['platform_admin', { status: 'active', deletedAt: null, platformRole: 'platform_admin' }, 403, 'PLATFORM_IDENTITY_ONLY'],
    ])('POST /companies/:id/members rechecks UserAccount inside tx after lock (%s)', async (_label, nextState, expectedStatus, expectedError) => {
      const f = buildPlatformApp();
      f.db.$queryRawUnsafe.mockImplementationOnce(async (sql: string) => {
        f.rawSqlCalls.push(sql);
        return [];
      }).mockImplementationOnce(async (sql: string) => {
        f.rawSqlCalls.push(sql);
        // Simulate concurrent update before UserAccount lock is acquired
        Object.assign(f.users.find(u => u.id === 'left-1')!, nextState);
        return [];
      });

      const res = await f.call('post', `/companies/${COMPANY_ID}/members`).send({ email: 'left@example.invalid' });
      expect(res.status).toBe(expectedStatus);
      expect(res.body.error).toBe(expectedError);
      expect(f.db.companyMember.upsert).not.toHaveBeenCalled();
      expect(f.db.userAccount.update).not.toHaveBeenCalled();
    });

    it('POST /companies/:id/members merges metadata from the locked row when re-adding a left member', async () => {
      const f = buildPlatformApp();
      f.db.$queryRawUnsafe.mockImplementation(async (sql: string) => {
        f.rawSqlCalls.push(sql);
        if (sql.includes('FROM "UserAccount"')) {
          const target = f.users.find(u => u.id === 'left-1')!;
          target.metadata = { ...target.metadata, passwordResetMarker: 'reset-during-race' };
        }
        return [];
      });

      const res = await f.call('post', `/companies/${COMPANY_ID}/members`).send({ email: 'left@example.invalid' });
      expect(res.status).toBe(200);
      const updated = f.users.find(u => u.id === 'left-1')!;
      expect(updated.metadata.passwordResetMarker).toBe('reset-during-race');
      expect(updated.metadata.credentialVersion).not.toBe('v-left-1');
    });

    it('DELETE /companies/:id/members/:userId rejects already-left member with 409 without revoking sessions', async () => {
      const f = buildPlatformApp();
      const res = await f.call('delete', `/companies/${COMPANY_ID}/members/left-1`);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('ALREADY_REMOVED');
      expect(f.db.userAccount.update).not.toHaveBeenCalled();
      expect(f.db.companyMember.update).not.toHaveBeenCalled();
      expect(f.db.userRole.deleteMany).not.toHaveBeenCalled();
      expect(f.db.auditLog.create).not.toHaveBeenCalled();
    });

    it('DELETE /companies/:id/members/:userId returns 404 for missing membership without revoking sessions', async () => {
      const f = buildPlatformApp();
      const res = await f.call('delete', `/companies/${COMPANY_ID}/members/nonexistent-user`);
      expect(res.status).toBe(404);
      expect(res.body.error).toBe('NOT_FOUND');
      expect(f.db.userAccount.update).not.toHaveBeenCalled();
      expect(f.db.companyMember.update).not.toHaveBeenCalled();
    });

    it('DELETE /companies/:id/members/:userId merges metadata from the locked row', async () => {
      const f = buildPlatformApp();
      f.db.$queryRawUnsafe.mockImplementation(async (sql: string) => {
        f.rawSqlCalls.push(sql);
        if (sql.includes('FROM "UserAccount"')) {
          const target = f.users.find(u => u.id === 'member-1')!;
          target.metadata = { ...target.metadata, concurrentResetAt: '2026-12-20T00:00:00Z' };
        }
        return [];
      });

      const res = await f.call('delete', `/companies/${COMPANY_ID}/members/member-1`);
      expect(res.status).toBe(200);
      const updated = f.users.find(u => u.id === 'member-1')!;
      expect(updated.metadata.concurrentResetAt).toBe('2026-12-20T00:00:00Z');
      expect(updated.metadata.lastPasswordResetAt).toBe('2026-12-01T00:00:00Z');
      expect(updated.metadata.credentialVersion).not.toBe('v-member-1');
    });

    it('createCompany rechecks owner status, deletedAt, and platformRole inside tx', async () => {
      const makeTx = (owner: any) => ({
        userAccount: { findUnique: vi.fn(async () => owner) },
        company: { create: vi.fn(async () => ({ id: COMPANY_ID })) },
      }) as any;

      await expect(createCompany(makeTx({ status: 'disabled', deletedAt: null, platformRole: null }), { slug: 'a-co', name: 'A', ownerUserId: 'u-1' })).rejects.toThrow('负责人账号不可用或未启用');
      await expect(createCompany(makeTx({ status: 'active', deletedAt: new Date(), platformRole: null }), { slug: 'a-co', name: 'A', ownerUserId: 'u-1' })).rejects.toThrow('负责人账号不可用或未启用');
      await expect(createCompany(makeTx({ status: 'active', deletedAt: null, platformRole: 'platform_admin' }), { slug: 'a-co', name: 'A', ownerUserId: 'u-1' })).rejects.toThrow('平台人员账号不能成为公司负责人');
    });
  });

  describe('[P2] Pagination & deep-page caps on /staff and /audit', () => {
    it('GET /staff enforces take+1 lookahead, caps take=1000 & skip<=100000, adds id tie-breaker, keeps staff array shape', async () => {
      const f = buildPlatformApp();
      expect((await f.call('get', '/staff?take=0')).status).toBe(400);
      expect((await f.call('get', '/staff?skip=100001')).status).toBe(400);

      f.db.userAccount.findMany.mockResolvedValueOnce([
        { id: 's1', displayName: 'A', email: 'a@example.invalid', status: 'active', lastLoginAt: null, metadata: {} },
        { id: 's2', displayName: 'B', email: 'b@example.invalid', status: 'active', lastLoginAt: null, metadata: {} },
      ]);
      const paged = await f.call('get', '/staff?take=1&skip=0');
      expect(paged.status).toBe(200);
      expect(paged.body.staff).toHaveLength(1);
      expect(paged.body.hasMore).toBe(true);
      expect(paged.body.pagination).toEqual({ take: 1, skip: 0, hasMore: true });
      expect(f.db.userAccount.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 2,
        skip: 0,
      }));

      await f.call('get', '/staff?take=5000');
      expect(f.db.userAccount.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 1001 }));
    });

    it('GET /audit caps page at 1000', async () => {
      const f = buildPlatformApp();
      expect((await f.call('get', '/audit?page=1000')).status).toBe(200);
      expect((await f.call('get', '/audit?page=1001')).status).toBe(400);
      expect((await f.call('get', '/audit?page=100000')).status).toBe(400);
    });
  });

  describe('[NIT] Redacted logs, blank name rejection, and companySettings auth hardening', () => {
    it('PATCH /companies/:id rejects blank or non-string name with 400', async () => {
      const f = buildPlatformApp();
      for (const badName of ['', '   ', 123]) {
        const res = await f.call('patch', `/companies/${COMPANY_ID}`).send({ name: badName });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('VALIDATION_FAILED');
      }
      expect(f.db.company.update).not.toHaveBeenCalled();
    });

    it('redacts credentials in platform route error logs', async () => {
      const f = buildPlatformApp();
      const spy = vi.spyOn(logger, 'error').mockImplementation(() => {});
      f.db.company.findMany.mockRejectedValueOnce(new Error('connect postgres://admin:s3cr3tPass@db.internal:5432/app Bearer tok123456'));
      try {
        const res = await f.call('get', '/companies');
        expect(res.status).toBe(500);
        const logged = JSON.stringify(spy.mock.calls);
        expect(logged).not.toContain('s3cr3tPass');
        expect(logged).not.toContain('tok123456');
        expect(logged).toContain('***');
      } finally {
        spy.mockRestore();
      }
    });

    it('companySettings rejects platform account holding companyMembers/roles and honors credentialIssuedAt', async () => {
      const makeDb = (user: any, memberCheck: any = { companyMembers: [] }) => {
        const db: any = {
          userAccount: {
            findFirst: vi.fn(async ({ select }: any) => (select?.companyMembers ? memberCheck : user)),
          },
          company: { findFirst: vi.fn(async () => ({ id: COMPANY_ID, name: '示例', status: 'active' })) },
          mistWorkspace: { findMany: vi.fn(async () => []) },
        };
        db.$transaction = async (work: any) => work(db);
        return db;
      };
      const baseUser = { id: 'p-1', status: 'active', deletedAt: null, platformRole: 'platform_admin', metadata: {}, roles: [] };
      const prior: TokenPayload = { userId: 'p-1', roles: [], permissions: [], departmentIds: [], platformOnly: true, credentialIssuedAt: 100 };

      await expect(createPlatformCompanySettings(makeDb({ ...baseUser, roles: [{ id: 'ur-1' }] })).read(prior, COMPANY_ID))
        .rejects.toMatchObject({ code: 'PLATFORM_IDENTITY_ONLY', status: 403 });

      await expect(createPlatformCompanySettings(makeDb(baseUser, { companyMembers: [{ id: 'cm-1' }] })).read(prior, COMPANY_ID))
        .rejects.toMatchObject({ code: 'PLATFORM_IDENTITY_ONLY', status: 403 });

      await expect(createPlatformCompanySettings(makeDb({ ...baseUser, metadata: { sessionsRevokedAt: new Date(200_000).toISOString() } })).read(prior, COMPANY_ID))
        .rejects.toMatchObject({ code: 'SESSION_REVOKED', status: 401 });
    });
  });
});
