import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createPlatformRouter } from './route';
import { createAuthService } from '../auth/service';
import { validateCompanySession } from '../auth/companyAccess';
import { isTokenRevoked } from '../auth/sessionRevocation';
import { MAX_SESSION_AGE_SECONDS } from '../auth/sessionLifetime';
import { logger } from '../lib/logger';

// Pure in-memory REST scenarios: no Prisma client or external mail transport is opened.
const COMPANY = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
function fixture() {
  const companies: any[] = [COMPANY, OTHER].map((id, i) => ({ id, name: `模拟公司${i}`, slug: `company-${i}`, status: 'active', plan: 'standard', seatLimit: 2, settings: { administratorIds: ['owner'] }, createdAt: new Date(0), secretBusinessData: 'private-orders' }));
  const users: any[] = [
    { id: 'platform', platformRole: 'platform_admin', roles: [], companyMembers: [] },
    { id: 'owner', roles: [{ role: { companyId: COMPANY, code: 'role-super-admin', name: '总经理' } }] },
    { id: 'member', roles: [] },
    { id: 'outsider', roles: [] },
  ].map(user => ({ status: 'active', deletedAt: null, platformRole: null, displayName: user.id, email: user.id + '@example.invalid', passwordHash: 'unchanged-password-hash', metadata: {}, ...user }));
  const memberships: any[] = [
    { companyId: COMPANY, userId: 'owner', status: 'active' },
    { companyId: COMPANY, userId: 'member', status: 'active' },
    { companyId: OTHER, userId: 'outsider', status: 'active' },
  ];
  const codes = new Map<string, any>(), messages: any[] = [];
  const db: any = {
    $queryRawUnsafe: vi.fn(async () => []), $executeRaw: vi.fn(async () => 0),
    company: {
      findUnique: vi.fn(async ({ where }: any) => companies.find(row => where.id ? row.id === where.id : row.slug === where.slug) ?? null),
      findUniqueOrThrow: vi.fn(async ({ where }: any) => { const row = companies.find(row => row.id === where.id); if (!row) throw { code: 'P2025' }; return row; }),
      findMany: vi.fn(async () => companies.map(row => ({ ...row, _count: { members: memberships.filter(m => m.companyId === row.id && m.status === 'active').length, workspaces: 1 } }))),
      update: vi.fn(async ({ where, data }: any) => { const row = companies.find(row => row.id === where.id); if (!row) throw { code: 'P2025' }; return Object.assign(row, data); }),
    },
    userAccount: {
      findFirst: vi.fn(async ({ where }: any) => users.find(row => where.id ? row.id === where.id : row.email.toLowerCase() === where.email.equals.toLowerCase()) ?? null),
      findUnique: vi.fn(async ({ where, include }: any) => { const row = users.find(row => row.id === where.id); return row && include ? { ...row, companyMembers: memberships.filter(m => m.userId === row.id).map(m => ({ ...m, company: companies.find(c => c.id === m.companyId) })) } : row; }),
      findUniqueOrThrow: vi.fn(async ({ where }: any) => users.find(row => row.id === where.id)),
      update: vi.fn(async ({ where, data }: any) => Object.assign(users.find(row => row.id === where.id), data)),
    },
    companyMember: {
      findFirst: vi.fn(async ({ where }: any) => {
        const row = memberships.find(m => m.companyId === where.companyId && m.userId === where.userId && m.status === where.status);
        const company = companies.find(c => c.id === where.companyId);
        return row && (!where.company || company.status === where.company.status) ? { ...row, company } : null;
      }),
      findMany: vi.fn(async ({ where }: any) => memberships.filter(m => m.companyId === where.companyId && (!where.status || m.status === where.status))),
      findUnique: vi.fn(async ({ where }: any) => structuredClone(memberships.find(m => m.companyId === where.companyId_userId.companyId && m.userId === where.companyId_userId.userId) ?? null)),
      count: vi.fn(async ({ where }: any) => memberships.filter(m => m.companyId === where.companyId && m.status === 'active' && (!where.userId?.not || m.userId !== where.userId.not)).length),
      upsert: vi.fn(async ({ where, create, update }: any) => { const row = memberships.find(m => m.companyId === where.companyId_userId.companyId && m.userId === where.companyId_userId.userId); if (row) return Object.assign(row, update); memberships.push(create); return create; }),
      update: vi.fn(async ({ where, data }: any) => { const row = memberships.find(m => m.companyId === where.companyId_userId.companyId && m.userId === where.companyId_userId.userId); if (!row) throw { code: 'P2025' }; return Object.assign(row, data); }),
    },
    userRole: { findFirst: vi.fn(async () => null), deleteMany: vi.fn(async () => ({ count: 0 })) },
    teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
    team: { updateMany: vi.fn(async () => ({ count: 0 })) },
    department: { findFirst: vi.fn(async () => null), updateMany: vi.fn(async () => ({ count: 0 })) },
    orderApprovalAuthority: { updateMany: vi.fn(async () => ({ count: 0 })) },
    userPermissionOverrides: { updateMany: vi.fn(async () => ({ count: 0 })) },
    auditLog: { create: vi.fn(async ({ data }: any) => data) },
    userVerificationCode: { upsert: vi.fn(async ({ where, create, update }: any) => { const key = where.email_purpose.email; const row = codes.has(key) ? { ...codes.get(key), ...update } : create; codes.set(key, row); return row; }) },
  };
  db.$transaction = vi.fn(async (work: any) => work(db));
  const app = express(); app.use(express.json());
  app.use('/api/platform', createPlatformRouter({ prisma: db, publicUrl: 'https://example.invalid', email: { isReal: true, send: vi.fn(async message => { messages.push(message); }) } as any }));
  const auth = createAuthService();
  const token = (id = 'platform') => auth.signToken({ userId: id, companyId: id === 'platform' ? undefined : COMPANY, roles: [], permissions: ['*'], departmentIds: [] });
  const call = (method: 'get' | 'post' | 'patch' | 'delete', path: string, id = 'platform') => request(app)[method]('/api/platform' + path).set('Authorization', 'Bearer ' + token(id));
  return { app, db, companies, users, memberships, codes, messages, call, token };
}

describe('platform company REST scenarios without a database', () => {
  it.each([
    ['get', '/companies'], ['post', '/companies'], ['patch', `/companies/${COMPANY}`],
    ['get', `/companies/${COMPANY}/members`], ['post', `/companies/${COMPANY}/members`],
    ['delete', `/companies/${COMPANY}/members/member`], ['post', `/companies/${COMPANY}/invitations/member`],
    ['get', `/companies/${COMPANY}/settings`], ['patch', `/companies/${COMPANY}/settings`],
  ] as const)('rejects company administrators at %s %s before touching tenant data', async (method, path) => {
    const f = fixture();
    expect((await f.call(method, path, 'owner').send({ name: 'Denied', plan: 'team', email: 'member@example.invalid' })).status).toBe(403);
    expect(f.db.$transaction).not.toHaveBeenCalled(); expect(f.db.company.findMany).not.toHaveBeenCalled();
  });

  it.each(['disabled', 'mixed'])('rejects a %s platform identity even with a signed token', async mode => {
    const f = fixture(), platform = f.users[0];
    if (mode === 'disabled') platform.status = 'disabled';
    else platform.companyMembers = [{ id: 'customer-membership' }];
    expect((await f.call('get', '/companies')).status).toBe(mode === 'disabled' ? 401 : 403);
    expect(f.db.company.findMany).not.toHaveBeenCalled();
  });

  it('does not remove the final configured company administrator', async () => {
    const f = fixture(); f.db.companyMember.count.mockResolvedValue(0);
    const result = await f.call('delete', `/companies/${COMPANY}/members/owner`);
    expect(result.status).toBe(409); expect(result.body.error).toBe('LAST_OWNER');
    expect(f.db.companyMember.update).not.toHaveBeenCalled();
  });

  it('does not serialize business data or credentials in the company list', async () => {
    const f = fixture(), result = await f.call('get', '/companies');
    expect(result.status).toBe(200); expect(result.body.companies).toHaveLength(2);
    expect(result.headers['cache-control']).toContain('no-store');
    expect(result.body.companies[0]).toMatchObject({ members: 2, plan: 'standard', seatLimit: 2 });
    expect(JSON.stringify(result.body)).not.toMatch(/secretBusinessData|private-orders|passwordHash|settings/);
  });

  it('rejects capacity reductions below usage and permits exactly the current usage', async () => {
    const f = fixture();
    expect((await f.call('patch', `/companies/${COMPANY}`).send({ seatLimit: 1 })).body.error).toBe('SEAT_LIMIT_BELOW_USAGE');
    expect(f.db.company.update).not.toHaveBeenCalled();
    expect((await f.call('patch', `/companies/${COMPANY}`).send({ seatLimit: 2 })).status).toBe(200);
  });

  it.each(['', '   ', 'x'.repeat(81), 42, null])('rejects invalid service plans (%j) without changing the company', async plan => {
    const f = fixture(), response = await f.call('patch', `/companies/${COMPANY}`).send({ plan, status: 'suspended' });
    expect(response.status).toBe(400); expect(f.db.company.update).not.toHaveBeenCalled();
    expect(f.companies[0].status).toBe('active');
  });

  it('normalizes a valid service plan before persistence', async () => {
    const f = fixture(), result = await f.call('patch', `/companies/${COMPANY}`).send({ plan: ' team ' });
    expect(result.status).toBe(200); expect(result.body.company.plan).toBe('team');
  });

  it('does not duplicate an existing membership even when all seats are occupied', async () => {
    const f = fixture();
    for (let i = 0; i < 2; i++) expect((await f.call('post', `/companies/${COMPANY}/members`).send({ email: ' MEMBER@EXAMPLE.INVALID ' })).status).toBe(200);
    expect(f.memberships.filter(m => m.companyId === COMPANY)).toHaveLength(2);
    expect((await f.call('post', `/companies/${COMPANY}/members`).send({ email: 'outsider@example.invalid' })).body.error).toBe('SEAT_LIMIT_REACHED');
  });

  it('suspends login/session reload and writes, then restores the existing membership', async () => {
    const f = fixture(), member = f.users.find(u => u.id === 'member');
    for (const status of ['suspended', 'closed']) {
      expect((await f.call('patch', `/companies/${COMPANY}`).send({ status })).status).toBe(200);
      await expect(validateCompanySession(f.db, member, COMPANY)).rejects.toMatchObject({ code: 'COMPANY_ACCESS_DENIED' });
      expect((await f.call('post', `/companies/${COMPANY}/members`).send({ email: member.email })).body.error).toBe('COMPANY_UNAVAILABLE');
    }
    expect((await f.call('patch', `/companies/${COMPANY}`).send({ status: 'active' })).status).toBe(200);
    await expect(validateCompanySession(f.db, member, COMPANY)).resolves.toBeUndefined();
  });

  it('removal denies the old company session and rejoining cannot resurrect the old credential', async () => {
    const f = fixture(), member = f.users.find(u => u.id === 'member');
    const prior = createAuthService().verifyToken(f.token('member'));
    expect((await f.call('delete', `/companies/${COMPANY}/members/member`)).status).toBe(200);
    await expect(validateCompanySession(f.db, member, COMPANY)).rejects.toMatchObject({ code: 'COMPANY_ACCESS_DENIED' });
    expect((await f.call('post', `/companies/${COMPANY}/members`).send({ email: member.email })).status).toBe(200);
    expect(isTokenRevoked(member.metadata, (prior as any).iat, prior.credentialVersion)).toBe(true);
  });

  it('does not remove or invite a user using another company membership id', async () => {
    const f = fixture();
    expect((await f.call('delete', `/companies/${COMPANY}/members/outsider`)).status).toBe(404);
    expect((await f.call('post', `/companies/${COMPANY}/invitations/outsider`)).status).toBe(404);
    expect(f.memberships.find(m => m.userId === 'outsider')?.status).toBe('active');
    expect(f.messages).toEqual([]); expect(f.db.userAccount.update).not.toHaveBeenCalled();
  });

  it('resends setup invitations without changing passwords or exposing tokens, and invalidates the previous link', async () => {
    const f = fixture(), member = f.users.find(u => u.id === 'member');
    member.metadata = { forceChangePassword: true };
    const first = await f.call('post', `/companies/${COMPANY}/invitations/member`);
    expect(first.status).toBe(200); expect(first.body.invitation.status).toBe('sent');
    const oldHash = f.codes.get(member.email).codeHash;
    member.metadata.accountMailWindow.lastAt = Date.now() - 61000;
    const second = await f.call('post', `/companies/${COMPANY}/invitations/member`);
    expect(second.body.invitation.status).toBe('sent'); expect(f.messages).toHaveLength(2);
    expect(f.codes.get(member.email).codeHash).not.toBe(oldHash);
    expect(member.passwordHash).toBe('unchanged-password-hash');
    const rawToken = new URL(f.messages[1].text.match(/https:\/\/example\.invalid\/\S+/)[0]).hash.slice(1);
    expect(rawToken).toHaveLength(43);
    expect(JSON.stringify([first.body, second.body, f.db.auditLog.create.mock.calls])).not.toContain(rawToken);
    expect(JSON.stringify(second.body)).not.toMatch(/passwordHash|codeHash|credentialVersion/);
  });

  it('rejects non-UUID company :id parameters with 404 before querying PostgreSQL ::uuid casts', async () => {
    const f = fixture();
    expect((await f.call('patch', '/companies/not-a-uuid').send({ name: 'X' })).status).toBe(404);
    expect((await f.call('get', '/companies/not-a-uuid/members')).status).toBe(404);
    expect((await f.call('post', '/companies/not-a-uuid/members').send({ email: 'member@example.invalid' })).status).toBe(404);
    expect((await f.call('delete', '/companies/not-a-uuid/members/member')).status).toBe(404);
    expect((await f.call('get', '/companies/not-a-uuid/settings')).status).toBe(404);
    expect((await f.call('patch', '/companies/not-a-uuid/settings').send({})).status).toBe(404);
    expect(f.db.$queryRawUnsafe).not.toHaveBeenCalled();
    expect(f.db.company.update).not.toHaveBeenCalled();
  });

  it('forwards unexpected async auth DB errors via asyncHandler instead of unhandledRejection', async () => {
    const f = fixture();
    f.db.userAccount.findUnique.mockRejectedValueOnce(new Error('DB_TRANSIENT_FAILURE'));
    const res = await f.call('get', '/companies');
    expect(res.status).toBe(500);
  });

  it('immediately revokes platform admin JWT on credentialVersion mismatch or sessionsRevokedAt (aligning credentialIssuedAt ?? iat)', async () => {
    const f = fixture();
    const platform = f.users[0];
    const auth = createAuthService();
    const nowSec = Math.floor(Date.now() / 1000);

    // 1. 改密/全端退出更新了 credentialVersion → 旧 token 0 秒立即 401
    platform.metadata = { credentialVersion: 'ver-2' };
    const staleVersionToken = auth.signToken({
      userId: 'platform',
      roles: [],
      permissions: ['*'],
      departmentIds: [],
      credentialVersion: 'ver-1',
    } as any);
    const r1 = await request(f.app)
      .get('/api/platform/companies')
      .set('Authorization', `Bearer ${staleVersionToken}`);
    expect(r1.status).toBe(401);
    expect(r1.body.error).toBe('SESSION_REVOKED');
    expect(f.db.company.findMany).not.toHaveBeenCalled();

    // 2. 续签后 iat 晚于 sessionsRevokedAt，但原始 credentialIssuedAt 早于撤销秒 → 仍必须 0 秒 401
    platform.metadata = { credentialVersion: 'ver-2', sessionsRevokedAt: new Date((nowSec - 30) * 1000).toISOString() };
    const renewedOldToken = auth.signToken({
      userId: 'platform',
      roles: [],
      permissions: ['*'],
      departmentIds: [],
      credentialVersion: 'ver-2',
      credentialIssuedAt: nowSec - 120,
    } as any);
    const r2 = await request(f.app)
      .get('/api/platform/companies')
      .set('Authorization', `Bearer ${renewedOldToken}`);
    expect(r2.status).toBe(401);
    expect(r2.body.error).toBe('SESSION_REVOKED');
    expect(f.db.company.findMany).not.toHaveBeenCalled();

    // 3. 撤销后新签发的匹配 token → 正常 200
    const freshToken = auth.signToken({
      userId: 'platform',
      roles: [],
      permissions: ['*'],
      departmentIds: [],
      credentialVersion: 'ver-2',
      credentialIssuedAt: nowSec,
    } as any);
    const r3 = await request(f.app)
      .get('/api/platform/companies')
      .set('Authorization', `Bearer ${freshToken}`);
    expect(r3.status).toBe(200);
    expect(f.db.company.findMany).toHaveBeenCalledTimes(1);
  });

  it('includes legacy underscore platform company audit actions in GET /audit (P1-2)', async () => {
    const f = fixture();
    f.db.auditLog.count = vi.fn(async () => 0);
    f.db.auditLog.findMany = vi.fn(async () => []);
    f.db.$transaction = vi.fn(async (arg: any) => Array.isArray(arg) ? Promise.all(arg) : arg(f.db));
    const res = await f.call('get', '/audit?page=1');
    expect(res.status).toBe(200);
    const expectedWhere = {
      OR: [
        { action: { startsWith: 'platform.' } },
        { action: { in: ['platform_company_enter', 'platform_company_exit', 'platform_company_settings_update'] } },
      ],
    };
    expect(f.db.auditLog.count).toHaveBeenCalledWith({ where: expectedWhere });
    expect(f.db.auditLog.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expectedWhere }));
  });

  it('writes tenant/member audit logs inside the transaction with UUID ids and propagates failures to roll back (P1-3)', async () => {
    const f = fixture();
    const txAuditCreate = vi.fn(async () => { throw new Error('AUDIT_DB_DOWN'); });
    const outerAuditCreate = f.db.auditLog.create;
    f.db.company.create = vi.fn(async ({ data }: any) => data);
    f.db.role = { findMany: vi.fn(async () => []), create: vi.fn(async ({ data }: any) => data) };
    f.db.permission = { createMany: vi.fn(async () => ({ count: 0 })), findMany: vi.fn(async () => []) };
    f.db.rolePermission = { createMany: vi.fn(async () => ({ count: 0 })) };
    f.db.department.upsert = vi.fn(async ({ create }: any) => create);
    f.db.userAccount.create = vi.fn(async ({ data }: any) => { const row = { ...data, deletedAt: null, platformRole: null }; f.users.push(row); return row; });
    f.db.$transaction = vi.fn(async (work: any) => work({ ...f.db, auditLog: { create: txAuditCreate } }));
    f.db.systemConfig = { findUnique: vi.fn(async () => null) };

    const resCreate = await f.call('post', '/companies').send({
      name: '事务测试公司',
      slug: 'tx-audit-co',
      ownerEmail: 'txowner@example.invalid',
      deliveryMode: 'password',
      initialPassword: 'SafePassword123!',
    });
    expect(resCreate.status).toBe(500);
    expect(txAuditCreate).toHaveBeenCalledTimes(1);
    expect(txAuditCreate.mock.calls[0][0].data.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(outerAuditCreate).not.toHaveBeenCalled();

    txAuditCreate.mockClear();
    const resPatch = await f.call('patch', `/companies/${COMPANY}`).send({ plan: 'pro' });
    expect(resPatch.status).toBe(500);
    expect(txAuditCreate).toHaveBeenCalledTimes(1);
    expect(outerAuditCreate).not.toHaveBeenCalled();

    txAuditCreate.mockClear();
    f.companies[0].seatLimit = 5;
    const resAdd = await f.call('post', `/companies/${COMPANY}/members`).send({ email: 'outsider@example.invalid' });
    expect(resAdd.status).toBe(500);
    expect(txAuditCreate).toHaveBeenCalledTimes(1);
    expect(outerAuditCreate).not.toHaveBeenCalled();

    txAuditCreate.mockClear();
    const resDel = await f.call('delete', `/companies/${COMPANY}/members/member`);
    expect(resDel.status).toBe(500);
    expect(txAuditCreate).toHaveBeenCalledTimes(1);
    expect(outerAuditCreate).not.toHaveBeenCalled();
  });

  it('fails closed with 503 AUDIT_UNAVAILABLE on enter/exit session audit errors without issuing cookie/token, and returns 401 SESSION_EXPIRED on SessionExpiredError (W157 P2-4)', async () => {
    const f = fixture();
    const auth = createAuthService();
    f.db.company.findFirst = vi.fn(async ({ where }: any) => f.companies.find(c => c.id === where.id) ?? null);
    f.db.auditLog.create.mockRejectedValue(new Error('AUDIT_TEMP_OUTAGE'));
    const logSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
    try {
      const enter = await f.call('post', `/companies/${COMPANY}/management-session`);
      expect(enter.status).toBe(503);
      expect(enter.body).toMatchObject({ ok: false, error: 'AUDIT_UNAVAILABLE' });
      expect(enter.body.token).toBeUndefined();
      expect(enter.headers['set-cookie']).toBeUndefined();
      expect(logSpy).toHaveBeenCalledWith('[platform] session audit write failed', expect.objectContaining({ action: 'platform_company_enter' }));

      const enteredToken = auth.signToken({
        userId: 'platform',
        companyId: COMPANY,
        roles: [],
        permissions: ['*'],
        departmentIds: [],
        platformCompany: { companyId: COMPANY, companyName: '模拟公司0', startedAt: '2026-12-01T00:00:00.000Z' },
      } as any);
      const exit = await request(f.app)
        .post('/api/platform/management-session/exit')
        .set('Authorization', `Bearer ${enteredToken}`);
      expect(exit.status).toBe(503);
      expect(exit.body).toMatchObject({ ok: false, error: 'AUDIT_UNAVAILABLE' });
      expect(exit.body.token).toBeUndefined();
      expect(exit.headers['set-cookie']).toBeUndefined();
      expect(logSpy).toHaveBeenCalledWith('[platform] session audit write failed', expect.objectContaining({ action: 'platform_company_exit' }));

      f.db.auditLog.create.mockClear();
      const expiredToken = auth.signToken({
        userId: 'platform',
        roles: [],
        permissions: ['*'],
        departmentIds: [],
        authTime: Math.floor(Date.now() / 1000) - MAX_SESSION_AGE_SECONDS - 60,
      } as any);
      const expiredEnter = await request(f.app)
        .post(`/api/platform/companies/${COMPANY}/management-session`)
        .set('Authorization', `Bearer ${expiredToken}`);
      expect(expiredEnter.status).toBe(401);
      expect(expiredEnter.body.error).toBe('SESSION_EXPIRED');
      expect(String(expiredEnter.headers['set-cookie']?.[0] || '')).toContain('bambook_token=;');
      expect(f.db.auditLog.create).not.toHaveBeenCalled();

      const expiredExit = await request(f.app)
        .post('/api/platform/management-session/exit')
        .set('Authorization', `Bearer ${expiredToken}`);
      expect(expiredExit.status).toBe(401);
      expect(expiredExit.body.error).toBe('SESSION_EXPIRED');
      expect(String(expiredExit.headers['set-cookie']?.[0] || '')).toContain('bambook_token=;');
      expect(f.db.auditLog.create).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });

  it('W157 P2-6: enforces take+1 lookahead, caps take=1000 & skip<=100000, adds id tie-breaker on /companies and /companies/:id/members', async () => {
    const f = fixture();
    f.db.companyMember.findMany = vi.fn(async () => []);

    for (const [path, spy, expectedOrder] of [
      ['/companies', f.db.company.findMany, [{ createdAt: 'desc' }, { id: 'desc' }]],
      [`/companies/${COMPANY}/members`, f.db.companyMember.findMany, [{ createdAt: 'asc' }, { id: 'asc' }]],
    ] as const) {
      const def = await f.call('get', path);
      expect(def.status).toBe(200);
      expect(def.body.pagination).toEqual({ take: 500, skip: 0, hasMore: false });
      expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ take: 501, orderBy: expectedOrder }));
      expect(spy.mock.calls.at(-1)![0]).not.toHaveProperty('skip');

      expect((await f.call('get', `${path}?take=20&skip=40`)).status).toBe(200);
      expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ take: 21, skip: 40 }));

      expect((await f.call('get', `${path}?skip=100000`)).status).toBe(200);
      expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ take: 501, skip: 100_000 }));

      expect((await f.call('get', `${path}?take=5000`)).status).toBe(200);
      expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ take: 1001 }));

      for (const bad of ['take=0', 'take=-1', 'take=abc', 'take=1.5', 'skip=-1', 'skip=xyz', 'skip=100001', 'skip=2147483648']) {
        const res = await f.call('get', `${path}?${bad}`);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('INVALID_PAGINATION');
      }
    }

    // take=2 且共返回 3 条 → 返回前 2 条 + hasMore=true
    const mkCompany = (idx: number) => ({
      id: `00000000-0000-4000-8000-00000000000${idx}`,
      slug: `co-${idx}`,
      name: `公司${idx}`,
      legalName: null,
      status: 'active',
      plan: 'standard',
      seatLimit: 10,
      createdAt: new Date(0),
      _count: { members: 1, workspaces: 1 },
    });
    f.db.company.findMany.mockResolvedValueOnce([mkCompany(1), mkCompany(2), mkCompany(3)]);
    const moreCompanies = await f.call('get', '/companies?take=2&skip=0');
    expect(moreCompanies.status).toBe(200);
    expect(moreCompanies.body.companies).toHaveLength(2);
    expect(moreCompanies.body.hasMore).toBe(true);
    expect(moreCompanies.body.pagination).toEqual({ take: 2, skip: 0, hasMore: true });

    const mkMember = (idx: number) => ({
      userId: `u-${idx}`,
      status: 'active',
      joinedAt: new Date(0),
      user: { id: `u-${idx}`, displayName: `成员${idx}`, email: `u${idx}@example.invalid`, status: 'active', metadata: {}, roles: [] },
    });
    f.db.companyMember.findMany.mockResolvedValueOnce([mkMember(1), mkMember(2), mkMember(3)]);
    const moreMembers = await f.call('get', `/companies/${COMPANY}/members?take=2&skip=0`);
    expect(moreMembers.status).toBe(200);
    expect(moreMembers.body.members).toHaveLength(2);
    expect(moreMembers.body.hasMore).toBe(true);
    expect(moreMembers.body.pagination).toEqual({ take: 2, skip: 0, hasMore: true });
  });

  it('enforces slug length message, safe integer seatLimit, field lengths, and clarified soft-deleted email P2002 error (P2-1)', async () => {
    const f = fixture();
    const base = {
      name: '示例公司',
      slug: 'valid-slug',
      ownerName: '负责人',
      ownerEmail: 'new-owner@example.invalid',
      deliveryMode: 'password',
      initialPassword: 'SafePassword123!',
    };
    const badSlug = await f.call('post', '/companies').send({ ...base, slug: 'ab' });
    expect(badSlug.status).toBe(400);
    expect(String(badSlug.body.message)).toContain('3–50');

    expect((await f.call('post', '/companies').send({ ...base, seatLimit: Number.MAX_SAFE_INTEGER + 1 })).status).toBe(400);
    expect((await f.call('patch', `/companies/${COMPANY}`).send({ seatLimit: Number.MAX_SAFE_INTEGER + 1 })).status).toBe(400);
    expect((await f.call('post', '/companies').send({ ...base, name: 'x'.repeat(121) })).status).toBe(400);
    expect((await f.call('patch', `/companies/${COMPANY}`).send({ name: 'x'.repeat(121) })).status).toBe(400);
    expect((await f.call('post', '/companies').send({ ...base, legalName: 'x'.repeat(121) })).status).toBe(400);
    expect((await f.call('post', '/companies').send({ ...base, englishName: 'x'.repeat(121) })).status).toBe(400);
    expect((await f.call('post', '/companies').send({ ...base, ownerName: 'x'.repeat(121) })).status).toBe(400);
    expect((await f.call('post', '/companies').send({ ...base, plan: 'x'.repeat(81) })).status).toBe(400);
    expect((await f.call('post', '/companies').send({ ...base, ownerEmail: `${'a'.repeat(245)}@example.invalid` })).status).toBe(400);

    f.db.systemConfig = { findUnique: vi.fn(async () => null) };
    f.db.userAccount.create = vi.fn(async () => { throw Object.assign(new Error('Unique constraint'), { code: 'P2002', meta: { target: ['email'] } }); });
    const emailConflict = await f.call('post', '/companies').send(base);
    expect(emailConflict.status).toBe(409);
    expect(emailConflict.body.error).toBe('ACCOUNT_EMAIL_OCCUPIED');
    expect(String(emailConflict.body.message)).toContain('已删除');
  });
});
