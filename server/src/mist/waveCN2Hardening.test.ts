import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAuthService, type TokenPayload } from '../auth/service';
import { withVerifiedSession } from '../auth/sessionLifetime';
import { createAuthorizationSnapshotGuard } from '../auth/authorizationSnapshotGuard';
import { createAuthRouter } from '../auth/route';
import { createAdminRouter } from '../admin/route';
import { setDefaultAgentApiKeyActors } from '../auth/agentPrincipal';
import { freshSupplierActor } from '../procurement/supplierContractAccess';
import { createPlatformRouter } from '../platform/route';
import { createPlatformCompanySettings } from '../platform/companySettings';
import { updateOrganizationDepartment, retireOrganizationDepartment, OrganizationError } from '../hr/organizationService';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { companyDataScope, companyRoster, companyTeams, companyTeamIds, managedDepartmentIds } from './companyLibrary';
import { MistRepository } from './repository';
import { MistApiError } from './errors';
import { projectState } from './access';
import { agentGet, agentQuery } from './agentRead';
import { runQuoteCostAdvisor } from './quoteCostAdvisor';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';

const COMPANY_ID = '00000000-0000-4000-8000-0000000000c1';
const WS_ID = '00000000-0000-4000-8000-0000000000d1';

function makeActor(permissions: string[], extra: Partial<TokenPayload> & { actorKind?: 'agent' } = {}): TokenPayload {
  return {
    userId: extra.userId ?? 'u-cn2',
    displayName: extra.displayName ?? '测试账号',
    roles: extra.roles ?? [],
    permissions,
    departmentIds: extra.departmentIds ?? [],
    companyId: extra.companyId ?? COMPANY_ID,
    authorizationLoaded: true,
    ...(extra.actorKind ? { actorKind: extra.actorKind } : {}),
  } as TokenPayload;
}

function makeState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `cn2-${++seq}`, now: '2026-06-15T04:00:00Z', actorName: '测试员', actorId: 'u-cn2' };
  const s = createMistState(ctx, 'empty');
  s.customers = [
    { id: 'c-1', code: 'C-1', name: 'NordicSilk AB', country: 'Sweden', city: 'Stockholm', currency: 'USD', creditLimit: 0, status: 'active' } as any,
  ];
  s.market.suppliers = [
    { id: 's-ok', code: 'S-OK', name: '盛泽精纺厂', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-3pl', code: 'S-3PL', name: '华东三方仓储', type: '服务商', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-paused', code: 'S-PAU', name: '暂停印染厂', type: '印染厂', country: '中国', defaultCurrency: 'CNY', status: 'paused', statusFrom: '2026-05-01', blockReason: '整改中', contacts: [] } as any,
    { id: 's-arch', code: 'S-ARC', name: '归档外协厂', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-held', code: 'S-HLD', name: '冻结外协厂', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
  ];
  s.market.relations = [
    { id: 'rel-c1', name: 'NordicSilk AB', category: 'Customer', customerId: 'c-1', supplierId: '', status: 'active', aliases: ['NordicAlias'] } as any,
    { id: 'rel-s-ok', name: '盛泽精纺厂', category: 'Supplier', customerId: '', supplierId: 's-ok', status: 'active', aliases: ['ShengzeMill'] } as any,
    { id: 'rel-s-3pl', name: '华东三方仓储', category: 'Supplier', customerId: '', supplierId: 's-3pl', status: 'active', aliases: [] } as any,
    { id: 'rel-s-arch', name: '归档外协厂', category: 'Supplier', customerId: '', supplierId: 's-arch', status: 'archived', aliases: [] } as any,
    { id: 'rel-s-held', name: '冻结外协厂', category: 'Supplier', customerId: '', supplierId: 's-held', status: 'active', hold: { reason: '合规冻结', at: '2026-06-01T00:00:00Z', actor: '主管' }, aliases: [] } as any,
  ];
  return s;
}

describe('Wave CN2 Backend 0-DDL Hardening (CN2-01..CN2-10)', () => {
  it('CN2-01: withVerifiedSession and authorizationSnapshotGuard preserve actorKind=agent and block platform elevation for agent JWTs', async () => {
    const authority = makeActor(['orders:read']);
    const verified = makeActor(['orders:read'], { actorKind: 'agent' });
    const merged = withVerifiedSession(authority, verified as any);
    expect((merged as any).actorKind).toBe('agent');

    const auth = createAuthService();
    const agentJwt = auth.signToken({
      userId: 'u-agent',
      displayName: 'Agent',
      roles: ['owner'],
      permissions: ['orders:read'],
      departmentIds: [],
      companyId: COMPANY_ID,
      actorKind: 'agent',
      platformCompany: { companyId: COMPANY_ID, companyName: 'Co', startedAt: new Date().toISOString() },
    } as any);
    const makeGuardPrisma = (platformRole: string | null): any => ({
      company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active' })) },
      userAccount: {
        findFirst: vi.fn(async () => ({
          id: 'u-agent',
          displayName: 'Agent',
          status: 'active',
          deletedAt: null,
          platformRole,
          metadata: {},
          roles: platformRole ? [] : [{ departmentId: null, role: { name: 'owner', companyId: COMPANY_ID, permissions: [{ permission: { scope: 'orders:read' } }] } }],
        })),
      },
      companyMember: { findFirst: vi.fn(async () => ({ companyId: COMPANY_ID, status: 'active', company: { id: COMPANY_ID, status: 'active' } })) },
      employeeProfile: { findMany: vi.fn(async () => [{ employmentStatus: 'Regular' }]) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
    });
    const tenantGuard = createAuthorizationSnapshotGuard({ prisma: makeGuardPrisma(null) });

    // Agent JWT on tenant request keeps actorKind='agent' and strips platformCompany
    const tenantReq: any = {
      path: '/mist/workspaces',
      originalUrl: '/api/mist/workspaces',
      method: 'GET',
      headers: { authorization: `Bearer ${agentJwt}` },
    };
    const tenantRes: any = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), clearCookie: vi.fn() };
    const nextTenant = vi.fn();
    await tenantGuard(tenantReq, tenantRes, nextTenant);
    expect(nextTenant).toHaveBeenCalledTimes(1);
    expect(tenantReq.actor.actorKind).toBe('agent');
    expect(tenantReq.actor.platformCompany).toBeUndefined();

    // Agent JWT hitting /platform/* with platformRole='platform_admin' never elevates to platformRequest (platformCompany stays undefined; company membership check rejects 403 or actorKind stays 'agent')
    const platGuard = createAuthorizationSnapshotGuard({ prisma: makeGuardPrisma('platform_admin') });
    const platReq: any = {
      path: '/platform/companies',
      originalUrl: '/api/platform/companies',
      method: 'GET',
      headers: { authorization: `Bearer ${agentJwt}` },
    };
    const platRes: any = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), clearCookie: vi.fn() };
    const nextPlat = vi.fn();
    await platGuard(platReq, platRes, nextPlat);
    expect(nextPlat).not.toHaveBeenCalled();
    expect(platRes.status).toHaveBeenCalledWith(403);

    // Part A: API-Key principal (no Bearer JWT) with platform_admin user never elevates to platformRequest and keeps actorKind='agent'
    const apiKeyBoundGuard = createAuthorizationSnapshotGuard({
      prisma: makeGuardPrisma('platform_admin'),
      apiKeys: new Set(['k-1']),
      apiKeyActors: new Map([['k-1', makeActor(['orders:read'], { userId: 'u-agent', actorKind: 'agent' })]]),
    });
    const apiKeyReq: any = {
      path: '/platform/companies',
      originalUrl: '/api/platform/companies',
      method: 'GET',
      headers: { 'x-bambook-api-key': 'k-1' },
    };
    const apiKeyRes: any = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), clearCookie: vi.fn() };
    const nextApiKey = vi.fn();
    await apiKeyBoundGuard(apiKeyReq, apiKeyRes, nextApiKey);
    expect(nextApiKey).not.toHaveBeenCalled();
    expect(apiKeyRes.status).toHaveBeenCalledWith(403);
  });

  it('CN2-02: admin router rejects API-Key agent principals, cross-company platformCompany mismatch, and invalid companyId types while preserving single-tenant and entered platform sessions', async () => {
    const auth = createAuthService();
    const prisma: any = {
      role: { findMany: vi.fn(async () => []) },
      permission: { findMany: vi.fn(async () => []) },
    };
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      if (req.headers['x-bambook-api-key'] === 'cn2-admin-key') {
        (req as any).authSource = 'api-key';
        (req as any).actor = { userId: 'u-key', displayName: 'APIKey', roles: ['admin'], permissions: ['users:admin', 'roles:read'], departmentIds: [], companyId: COMPANY_ID };
      }
      next();
    });
    app.use('/admin', createAdminRouter({ prisma, apiKeys: new Set(['cn2-admin-key']) }));

    const keyRes = await request(app).get('/admin/roles').set('x-bambook-api-key', 'cn2-admin-key');
    expect(keyRes.status).toBe(403);

    const mismatchTok = auth.signToken({
      userId: 'u-split',
      displayName: 'SplitAdmin',
      roles: ['admin'],
      permissions: ['users:admin', 'roles:read'],
      departmentIds: [],
      platformCompany: { companyId: COMPANY_ID, companyName: 'CoA', startedAt: new Date().toISOString() },
      companyId: '00000000-0000-4000-8000-0000000000f9',
    } as any);
    const mismatchRes = await request(app).get('/admin/roles').set('Authorization', `Bearer ${mismatchTok}`);
    expect(mismatchRes.status).toBe(403);

    // Part A: platformCompany + companyId: null split-brain MUST be rejected 403
    const nullSplitTok = auth.signToken({
      userId: 'u-split-null',
      displayName: 'SplitNullAdmin',
      roles: ['admin'],
      permissions: ['users:admin', 'roles:read'],
      departmentIds: [],
      platformCompany: { companyId: COMPANY_ID, companyName: 'CoA', startedAt: new Date().toISOString() },
      companyId: null,
    } as any);
    const nullSplitRes = await request(app).get('/admin/roles').set('Authorization', `Bearer ${nullSplitTok}`);
    expect(nullSplitRes.status).toBe(403);

    const invalidTypeTok = auth.signToken({
      userId: 'u-num',
      displayName: 'BadType',
      roles: ['admin'],
      permissions: ['users:admin', 'roles:read'],
      departmentIds: [],
      companyId: 12345 as any,
    } as any);
    const invalidTypeRes = await request(app).get('/admin/roles').set('Authorization', `Bearer ${invalidTypeTok}`);
    expect(invalidTypeRes.status).toBe(403);

    // Single-tenant without platformCompany and companyId: undefined stays allowed
    const singleTok = auth.signToken({
      userId: 'u-single',
      displayName: 'SingleAdmin',
      roles: ['admin'],
      permissions: ['users:admin', 'roles:read'],
      departmentIds: [],
    });
    const singleRes = await request(app).get('/admin/roles').set('Authorization', `Bearer ${singleTok}`);
    expect(singleRes.status).toBe(200);
  });

  it('CN2-03: freshSupplierActor rejects globally revoked tokens and single-device revoked sessions inside tx while keeping internal candidate probes compatible', async () => {
    const futureExpiry = new Date(Date.now() + 3600_000);
    const baseTx = (revokedRow: any, metadata: any = {}): any => {
      const userObj = {
        id: 'u-sup',
        displayName: '采购员',
        status: 'active',
        deletedAt: null,
        primaryDeptId: 'd-1',
        metadata,
        roles: [{ departmentId: 'd-1', role: { name: 'buyer', companyId: COMPANY_ID, permissions: [{ permission: { scope: 'procurement:read' } }] } }],
      };
      return {
        $queryRaw: vi.fn(async () => [{ id: 'u-sup' }]),
        company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active' })) },
        userAccount: {
          findFirst: vi.fn(async () => userObj),
          findUnique: vi.fn(async () => userObj),
        },
        companyMember: { findFirst: vi.fn(async () => ({ companyId: COMPANY_ID, status: 'active', company: { id: COMPANY_ID, status: 'active' } })) },
        employeeProfile: { findMany: vi.fn(async () => [{ employmentStatus: 'Regular' }]) },
        userPermissionOverrides: { findMany: vi.fn(async () => []) },
        authSessionRevocation: { findUnique: vi.fn(async () => revokedRow) },
      };
    };

    // Globally revoked via sessionsRevokedAt
    await expect(
      freshSupplierActor(
        baseTx(null, { sessionsRevokedAt: '2026-06-15T05:00:00Z' }),
        { userId: 'u-sup', displayName: '采购员', roles: ['buyer'], permissions: ['procurement:read'], departmentIds: ['d-1'], companyId: COMPANY_ID, iat: Math.floor(new Date('2026-06-15T04:00:00Z').getTime() / 1000) } as any,
        'read',
      ),
    ).rejects.toMatchObject({ code: 'SESSION_REVOKED' });

    // Single-device revoked via authSessionRevocation
    await expect(
      freshSupplierActor(
        baseTx({ expiresAt: futureExpiry }),
        { userId: 'u-sup', displayName: '采购员', roles: ['buyer'], permissions: ['procurement:read'], departmentIds: ['d-1'], companyId: COMPANY_ID, sessionId: 'sess-revoked' } as any,
        'read',
      ),
    ).rejects.toMatchObject({ code: 'SESSION_REVOKED' });

    // Internal candidate probe without iat/credentialVersion/sessionId stays allowed
    const probe = await freshSupplierActor(
      baseTx(null, { sessionsRevokedAt: '2026-06-15T05:00:00Z' }),
      { userId: 'u-sup', displayName: '采购员', roles: ['buyer'], permissions: ['procurement:read'], departmentIds: ['d-1'], companyId: COMPANY_ID },
      'read',
    );
    expect(probe.userId).toBe('u-sup');
  });

  it('CN2-04: auth routes enforce single-device revocation on /companies, /switch-company, /refresh, PATCH /me and cap loadCompanyMemberships at 200', async () => {
    const auth = createAuthService();
    const token = auth.signToken({
      userId: 'u-1',
      displayName: '测试用户',
      roles: ['staff'],
      permissions: ['orders:read'],
      departmentIds: [],
      companyId: COMPANY_ID,
      sessionId: 'sess-1',
      remember: false,
      authTime: Math.floor(Date.now() / 1000),
    } as any);

    const makeApp = (opts: { revoked?: boolean; membershipCount?: number; revErr?: boolean }) => {
      const memberships = Array.from({ length: opts.membershipCount ?? 1 }, (_, i) => ({
        companyId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
        company: { id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, name: `Co ${i}`, slug: `co-${i}`, status: 'active' },
      }));
      const tx: any = {
        $queryRaw: vi.fn(async () => [{ id: 'u-1' }]),
        userAccount: {
          findUnique: vi.fn(async () => ({ id: 'u-1', username: 'u1', displayName: '测试用户', email: 'u1@example.test', status: 'active', deletedAt: null, forceChangePassword: false, metadata: {}, primaryDeptId: null, roles: [] })),
          update: vi.fn(async ({ data }: any) => ({ id: 'u-1', username: 'u1', displayName: data.displayName ?? '测试用户', email: 'u1@example.test', status: 'active', forceChangePassword: false })),
        },
        authSessionRevocation: {
          findUnique: vi.fn(async () => {
            if (opts.revErr) throw new Error('db down');
            return opts.revoked ? { expiresAt: new Date(Date.now() + 3600_000) } : null;
          }),
        },
        companyMember: { findMany: vi.fn(async () => memberships), findFirst: vi.fn(async () => memberships[0]) },
      };
      const prisma: any = {
        ...tx,
        $transaction: vi.fn(async (fn: any) => fn(tx)),
      };
      const app = express();
      app.use(express.json());
      app.use('/auth', createAuthRouter({ prisma, authService: auth }));
      return app;
    };

    const revokedApp = makeApp({ revoked: true });
    expect((await request(revokedApp).get('/auth/companies').set('Authorization', `Bearer ${token}`)).status).toBe(401);
    expect((await request(revokedApp).post('/auth/switch-company').set('Authorization', `Bearer ${token}`).send({ companyId: COMPANY_ID })).status).toBe(401);
    expect((await request(revokedApp).post('/auth/refresh').set('Authorization', `Bearer ${token}`)).status).toBe(401);
    expect((await request(revokedApp).patch('/auth/me').set('Authorization', `Bearer ${token}`).send({ displayName: '新名字' })).status).toBe(401);

    const errApp = makeApp({ revErr: true });
    expect((await request(errApp).get('/auth/companies').set('Authorization', `Bearer ${token}`)).status).toBe(503);

    const capApp = makeApp({ membershipCount: 201 });
    expect((await request(capApp).get('/auth/companies').set('Authorization', `Bearer ${token}`)).status).toBe(503);

    // Part A: POST /login returns 503 JSON when user belongs to > 200 companies instead of 500
    const bcryptMod = await import('bcryptjs');
    const pwHash = await bcryptMod.hash('SecretPass123!', 4);
    const loginMemberships = Array.from({ length: 201 }, (_, i) => ({
      companyId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      company: { id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, name: `Co ${i}`, slug: `co-${i}`, status: 'active' },
    }));
    const loginPrisma: any = {
      userAccount: {
        findFirst: vi.fn(async () => ({
          id: 'u-over', username: 'overuser', displayName: 'Over', email: 'over@example.test',
          passwordHash: pwHash, status: 'active', deletedAt: null, forceChangePassword: false,
          platformRole: null, metadata: {}, primaryDeptId: null, roles: [],
        })),
      },
      companyMember: { findMany: vi.fn(async () => loginMemberships) },
    };
    const loginApp = express();
    loginApp.use(express.json());
    loginApp.use('/auth', createAuthRouter({ prisma: loginPrisma, authService: auth }));
    const loginCapRes = await request(loginApp).post('/auth/login').send({ email: 'over@example.test', password: 'SecretPass123!' });
    expect(loginCapRes.status).toBe(503);
    expect(loginCapRes.body?.error).toBe('AUTHORIZATION_UNAVAILABLE');
  });

  it('CN2-05: agentQuery & agentGet project risk rows across all 7 scopes and close search oracles', () => {
    const state = makeState();
    state.platform = {
      ...(state.platform as any),
      risks: [
        {
          id: 'r-1',
          code: 'RSK-001',
          title: '订单风险：盛泽精纺厂报价 CNY 42/m，NordicSilk AB 毛利率 18.5%',
          basis: '核价标准「盛泽专属标准」进项税 13%，建议扣款 USD 1200',
          resolution: '联系盛泽精纺厂调整采购价 USD 9.5/m，维持毛利 18.5%',
          plan: '避免向 NordicSilk AB 暴露成本 USD 8.2/m',
          source: { kind: 'order', id: 'o-1', label: '盛泽精纺厂 · NordicSilk AB' },
          decision: { note: '毛利率 18.5% 偏低，联系盛泽精纺厂' },
          escalations: [
            {
              id: 'esc-1',
              reason: '盛泽精纺厂交期延误，毛利率 18.5%',
              decisionNote: 'NordicSilk AB 接受延迟',
              snapshot: [
                { label: '供应商', value: '盛泽精纺厂' },
                { label: '客户', value: 'NordicSilk AB' },
                { label: '毛利率', value: '18.5%' },
              ],
            },
          ],
          state: 'open',
        } as any,
      ],
    };
    const restrictedActor = makeActor(['risk:read']);

    // Search oracle: querying hidden supplier/customer/margin keywords must return 0 matches
    expect(agentQuery(state, restrictedActor, { type: 'risk', q: '盛泽精纺厂' }).results).toHaveLength(0);
    expect(agentQuery(state, restrictedActor, { type: 'risk', q: 'NordicSilk' }).results).toHaveLength(0);
    expect(agentQuery(state, restrictedActor, { type: 'risk', q: '18.5%' }).results).toHaveLength(0);

    // Direct agentGet must return redacted fields across all scopes
    const detail = agentGet(state, restrictedActor, 'risk', 'r-1');
    const serialized = JSON.stringify(detail.data);
    expect(serialized).not.toContain('盛泽精纺厂');
    expect(serialized).not.toContain('NordicSilk AB');
    expect(serialized).not.toContain('18.5%');
    expect(serialized).not.toContain('盛泽专属标准');
  });

  it('CN2-06: access.ts and agentRead.ts redact purchase description/destination/terms/documents[].fileName, production risk/note, and materialDelivery.supplier under !suppliers:read', () => {
    const state = makeState();
    state.fulfillment.purchases = [
      {
        id: 'po-1',
        code: 'PO-2026-001',
        orderId: 'o-1',
        lineId: 'l-1',
        kind: 'material',
        domain: 'fabric',
        supplierId: 's-ok',
        supplier: '盛泽精纺厂',
        description: '盛泽精纺厂 300T 涤塔夫胚布',
        destination: '发往盛泽精纺厂北门外协仓',
        terms: '盛泽精纺厂月结30天',
        stageTerms: { deliverToSupplierId: 's-ok', deliverToSupplier: '盛泽精纺厂' },
        quantity: 1000,
        unit: 'm',
        price: 12,
        currency: 'CNY',
        due: '2026-07-01',
        note: '盛泽精纺厂优先排产',
        fileIds: ['f-po-doc'],
        state: 'approved',
        requesterId: 'u-1',
        createdBy: '测试',
        createdAt: '2026-06-01T00:00:00Z',
        reviewerIds: [],
        configVersions: {},
        received: 0,
        revisionHistory: [
          {
            revision: 1,
            submittedAt: '2026-06-01T00:00:00Z',
            requesterId: 'u-1',
            reviewerIds: [],
            configVersions: {},
            snapshot: {
              orderId: 'o-1', lineId: 'l-1', kind: 'material', supplierId: 's-ok', supplier: '盛泽精纺厂',
              description: '盛泽精纺厂初版描述', destination: '盛泽精纺厂旧仓', terms: '盛泽精纺厂旧条款',
              stageTerms: { deliverToSupplierId: 's-ok', deliverToSupplier: '盛泽精纺厂' },
              quantity: 1000, unit: 'm', price: 12, currency: 'CNY', due: '2026-07-01', note: '旧备注', fileIds: [],
            },
          },
        ],
        documents: [
          {
            id: 'doc-1', purchaseId: 'po-1', revision: 1, fileId: 'f-po-doc',
            fileName: 'PO-2026-001-盛泽精纺厂-v1.pdf',
            sha256: 'abc', bytes: 100, snapshotFingerprint: 'fp',
            snapshot: {
              contract: { supplier: '盛泽精纺厂', terms: '盛泽精纺厂合同条款', destination: '盛泽精纺厂交货地', note: '盛泽精纺厂备注', stageTerms: { deliverToSupplierId: 's-ok', deliverToSupplier: '盛泽精纺厂' } },
              lines: [{ description: '盛泽精纺厂胚布明细', stageTerms: '盛泽精纺厂交货条款' }],
            } as any,
            generatedAt: '2026-06-01T00:00:00Z', generatedBy: '测试',
          },
        ],
      } as any,
    ];
    state.productions = [
      {
        id: 'pr-1', code: 'PR-1', orderId: 'o-1', lineId: 'l-1', order: 'SO-1', name: '成衣批次',
        factory: '盛泽精纺厂', factoryId: 's-ok', qty: 500, due: '2026-07-10', pct: 30, img: { kind: 'placeholder', label: 'A' } as any,
        col: 'sew', risk: '盛泽精纺厂二车间停电风险', note: '盛泽精纺厂加急跟单',
      } as any,
    ];
    state.fulfillment.receipts = [
      { id: 'rc-1', purchaseId: 'po-1', quantity: 100, rejected: 0, destination: 'warehouse', location: 'A1', materialDelivery: { supplier: '隐身染整联营厂' } } as any,
    ];
    state.productions.push({
      id: 'pr-2', code: 'PR-2', orderId: 'o-1', lineId: 'l-1', order: 'SO-1', name: '面料二批',
      factory: '隐身染整联营厂', qty: 200, due: '2026-07-12', pct: 10, img: { kind: 'placeholder', label: 'B' } as any,
      col: 'cut', risk: '隐身染整联营厂色差风险',
    } as any);

    state.files = [
      { id: 'f-po-doc', name: 'PO-2026-001-盛泽精纺厂-v1.pdf', mimeType: 'application/pdf', size: 100, sha256: 'abc', uploadedAt: '2026-06-01T00:00:00Z', uploadedBy: '测试', scope: 'workspace' } as any,
    ];
    // Grant procurement:write (so price isn't stripped) while omitting suppliers:read to verify CN2-06 supplier redaction
    const noSupActor = makeActor(['orders:read', 'procurement:read', 'procurement:write', 'production:read', 'inventory:read']);
    const proj = projectState(state, noSupActor, () => makeState()).state;
    const projPo = proj.fulfillment.purchases[0];
    expect(projPo.description).not.toContain('盛泽精纺厂');
    expect(projPo.destination).not.toContain('盛泽精纺厂');
    expect(projPo.terms).not.toContain('盛泽精纺厂');
    expect(JSON.stringify((projPo as any).stageTerms)).not.toContain('盛泽精纺厂');
    expect((projPo as any).stageTerms?.deliverToSupplierId).toBe('');
    expect(projPo.revisionHistory?.[0].snapshot.description).not.toContain('盛泽精纺厂');
    expect(projPo.revisionHistory?.[0].snapshot.destination).not.toContain('盛泽精纺厂');
    expect(projPo.revisionHistory?.[0].snapshot.terms).not.toContain('盛泽精纺厂');
    expect(JSON.stringify((projPo.revisionHistory?.[0].snapshot as any).stageTerms)).not.toContain('盛泽精纺厂');
    expect(projPo.documents?.[0].fileName).toBe('PO-2026-001-V1.pdf');
    expect(JSON.stringify(projPo.documents?.[0].snapshot)).not.toContain('盛泽精纺厂');
    expect(proj.productions[0].risk).not.toContain('盛泽精纺厂');
    expect((proj.productions[0] as any).note).not.toContain('盛泽精纺厂');
    expect(proj.productions[1].risk).not.toContain('隐身染整联营厂');

    const agentPo = agentGet(state, noSupActor, 'purchase', 'po-1');
    expect(JSON.stringify(agentPo.data)).not.toContain('盛泽精纺厂');
    expect((agentPo.data.documents as any[])[0].fileName).toBe('PO-2026-001-V1.pdf');
    expect(JSON.stringify(agentPo.attachments)).not.toContain('盛泽精纺厂');

    const agentProd = agentGet(state, noSupActor, 'production', 'pr-1');
    expect(JSON.stringify(agentProd.data)).not.toContain('盛泽精纺厂');
    const agentProd2 = agentGet(state, noSupActor, 'production', 'pr-2');
    expect(JSON.stringify(agentProd2.data)).not.toContain('隐身染整联营厂');
  });

  it('CN2-07: quoteCostAdvisor redacts history profit/marginFloor and customer names; downloadCreditDocument uses projected safe filename', async () => {
    const state = makeState();
    const { quotationCostingTarget } = await import('../shared/mistQuotationCosting');
    const { quotationHistorySource } = await import('../shared/mistQuotationHistoryEvidence');
    const histQuote: any = {
      id: 'q-hist', code: 'QT-HIST', customerId: 'c-1', currency: 'USD', status: 'Sent', revision: 1,
      createdAt: '2026-05-01T00:00:00Z', validUntil: '2026-08-01',
      deliveryTerms: 'FOB Shanghai for NordicSilk AB', paymentTerms: 'T/T 30 days NordicAlias',
      lines: [{ id: 'ql-h', style: 'ST-1', name: 'NordicSilk AB 专属缎面', specification: '19mm', qty: '100', unit: 'm', price: '15.00', cost: '10', marginFloor: 25 }],
      costingSnapshots: [],
      feedback: [{
        id: 'fb-1',
        input: {
          kind: 'price', receivedOn: '2026-05-10', evidence: 'NordicSilk AB 邮件确认毛利 22%',
          reasonOrigin: 'customer', reasons: ['price'], reasonDetail: 'NordicAlias 希望毛利率 18%',
          requestedTerms: 'FOB NordicSilk AB', lines: [{ lineId: 'ql-h', conditions: 'NordicSilk AB 毛利 20%' }],
        },
      }],
    };
    histQuote.costingSnapshots = [{
      id: 'cs-1', lineId: 'ql-h', modelVersion: 'v1', active: true,
      target: {
        customerId: 'c-1', currency: 'USD', deliveryTerms: histQuote.deliveryTerms, paymentTerms: histQuote.paymentTerms,
        line: { id: 'ql-h', style: 'ST-1', name: histQuote.lines[0].name, specification: '19mm', qty: '100', unit: 'm', price: '15.00' },
      },
      input: { basis: 'NordicSilk AB 毛利率 22% 历史核价' },
      result: { cost: '10' },
    }];
    state.market.quotations = [
      histQuote,
      {
        id: 'q-cur', code: 'QT-CUR', customerId: 'c-1', currency: 'USD', status: 'Draft', revision: 1,
        createdAt: '2026-06-01T00:00:00Z', validUntil: '2026-09-01',
        deliveryTerms: 'CIF NordicSilk AB', paymentTerms: 'LC NordicAlias',
        lines: [{ id: 'ql-c', style: 'ST-1', name: 'NordicSilk AB 新款', specification: '22mm', qty: '100', unit: 'm', price: '16.00', cost: '10' } as any],
      } as any,
    ];
    let capturedPrompt = '';
    const actor = makeActor(['ai:chat', 'quotations:read', 'quotations:write', 'sensitive:cost']);
    const histExpected = JSON.stringify(quotationHistorySource(state, state.market.quotations[0], state.market.quotations[0].lines[0], { hideTrialCost: true, hideCustomerName: true }));

    await runQuoteCostAdvisor(
      {
        workspace: { id: WS_ID, ownerId: actor.userId, revision: 1, state, access: { role: 'member' } } as any,
        actor,
        body: {
          quotationId: 'q-cur',
          lineId: 'ql-c',
          expectedRevision: 1,
          expectedTarget: quotationCostingTarget(state.market.quotations[1], state.market.quotations[1].lines[0], { hideTrialCost: true }),
          consent: true,
          input: {
            mode: 'breakdown',
            currency: 'USD',
            unit: 'm',
            sourceSpecification: '缎面',
            supplierId: '',
            supplierPrice: '',
            sourceDate: '2026-06-01',
            sourceValidUntil: '',
            sourceTerms: 'FOB',
            basis: '手工测算',
            fileIds: [],
            components: [
              { kind: 'fabric', description: '胚布', quantity: '1', unit: 'm', unitPrice: '10', lossPercent: '0', basis: '基准', outsideSupplierPrice: false },
            ],
            method: 'markup',
            targetPercent: '20',
            strategyBasis: '人工讨论',
            proposedPrice: '16',
          },
          historyReference: { quotationId: 'q-hist', lineId: 'ql-h', expectedSource: histExpected, reason: '参考 NordicSilk AB 历史毛利率 22%', confirmed: true },
        },
      },
      {
        complete: async ({ messages }: any) => {
          capturedPrompt = JSON.stringify(messages);
          return JSON.stringify({ summary: '已核查', risks: [], questions: [], evidenceIds: ['quote-line:q-cur:ql-c'], strategy: null });
        },
      } as any,
    );
    expect(capturedPrompt).not.toContain('NordicSilk AB');
    expect(capturedPrompt).not.toContain('NordicAlias');
    expect(capturedPrompt).not.toContain('22%');
    expect(capturedPrompt).not.toContain('marginFloor');

    // downloadCreditDocument returns projected safe filename when actor lacks relations:read
    const { creditSourceFingerprint, creditDocumentFingerprint } = await import('../shared/mistCreditDocuments');
    const sourceVer: any = { id: 'sv-1', version: 1, customerName: 'NordicSilk AB', currency: 'USD', lines: [{ id: 'cl-1', description: 'Allowance', amount: 100 }] };
    const srcFp = creditSourceFingerprint(sourceVer);
    const snap: any = { creditId: 'cr-1', sourceVersionId: 'sv-1', sourceFingerprint: srcFp, printRevision: 2, sourceVersion: 1, templateId: 'credit-v1', templateVersion: '1', sourceLines: sourceVer.lines };
    const pdfBytes = Buffer.from('%PDF-1.4\n%%EOF');
    const cryptoMod = await import('node:crypto');
    const pdfSha = cryptoMod.createHash('sha256').update(pdfBytes).digest('hex');
    state.orders = [{ id: 'o-cn', code: 'SO-CN', customerId: 'c-1', customer: 'NordicSilk AB', ownerId: 'u-cn2', type: 'fabric', status: 'In Production', currency: 'USD' } as any];
    state.platform = {
      ...(state.platform as any),
      claims: [{ id: 'cl-cn', code: 'CLM-1', orderId: 'o-cn', customerId: 'c-1', state: 'Open', dispositions: [], fileIds: [] } as any],
      credits: [
        {
          id: 'cr-1', code: 'CN-2026-001', claimId: 'cl-cn', customerId: 'c-1', customer: 'NordicSilk AB', currency: 'USD', amount: 100,
          sourceVersions: [sourceVer],
          printVersions: [{
            id: 'pv-1', version: 2, sourceVersionId: 'sv-1',
            sourceFingerprint: srcFp,
            templateId: 'credit-v1', templateVersion: '1',
            snapshotFingerprint: creditDocumentFingerprint(snap),
            snapshot: snap,
            fileId: 'f-cn-1', fileName: 'CN-2026-001-NordicSilk AB-v2.pdf',
            bytes: pdfBytes.length, sha256: pdfSha, generatedAt: '2026-06-10T00:00:00Z',
          }],
        } as any,
      ],
    };
    state.files = [
      { id: 'f-cn-1', name: 'CN-2026-001-NordicSilk AB-v2.pdf', mimeType: 'application/pdf', size: pdfBytes.length, sha256: pdfSha, uploadedAt: '2026-06-10T00:00:00Z', uploadedBy: '测试', scope: 'workspace' } as any,
    ];
    const dlTx: any = {
      company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active' })) },
      companyMember: { findFirst: vi.fn(async () => ({ companyId: COMPANY_ID, status: 'active', company: { id: COMPANY_ID, status: 'active' } })) },
      employeeProfile: { findMany: vi.fn(async () => [{ employmentStatus: 'Regular' }]) },
      userAccount: {
        findFirst: vi.fn(async () => ({
          id: 'u-cn2', displayName: '测试账号', status: 'active', deletedAt: null, platformRole: null, metadata: {},
          roles: [{ departmentId: null, role: { name: 'aftersales', companyId: COMPANY_ID, permissions: [{ permission: { scope: 'aftersales:read' } }] } }],
        })),
      },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      mistWorkspace: {
        findFirst: vi.fn(async () => ({ id: WS_ID, ownerId: 'u-cn2', companyId: COMPANY_ID, state, revision: 1, memberIds: ['u-cn2'] })),
        findUnique: vi.fn(async () => ({ id: WS_ID, ownerId: 'u-cn2', companyId: COMPANY_ID, state, revision: 1, memberIds: ['u-cn2'] })),
      },
      mistFile: { findFirst: vi.fn(async () => ({ id: 'f-cn-1', name: 'CN-2026-001-NordicSilk AB-v2.pdf', mimeType: 'application/pdf', size: pdfBytes.length, sha256: pdfSha, content: pdfBytes })) },
      mistWorkspaceMember: { findMany: vi.fn(async () => []) },
    };
    const repo = new MistRepository(
      { ...dlTx, $transaction: vi.fn(async (fn: any) => fn(dlTx)) } as any,
      { createMistState } as any,
      {
        read: vi.fn(async () => pdfBytes),
        knownDigest: vi.fn(() => pdfSha),
        readBytes: vi.fn(async () => pdfBytes),
        get: vi.fn(async () => ({ content: pdfBytes, bytes: pdfBytes, sha256: pdfSha, size: pdfBytes.length })),
      } as any,
    );
    const aftersalesOnly = makeActor(['aftersales:read']);
    const downloaded = await repo.downloadCreditDocument(aftersalesOnly, WS_ID, 'cr-1', 'pv-1');
    expect(downloaded.name).toBe('CN-2026-001-v2.pdf');
    expect(downloaded.name).not.toContain('NordicSilk');
  });

  it('CN2-08: companyLibrary and repository.memberDirectory bound all 6 findMany sites with deterministic orderBy, 200-item chunking, and fail-closed 503', async () => {
    const tooManyMembers = Array.from({ length: 5001 }, (_, i) => ({ userId: `u-${i}`, createdAt: new Date(), user: { id: `u-${i}`, displayName: `U${i}` } }));
    await expect(companyRoster({ companyMember: { findMany: vi.fn(async () => tooManyMembers) } }, COMPANY_ID)).rejects.toMatchObject({ status: 503, code: 'AUTHORIZATION_UNAVAILABLE' });

    const tooManyTeams = Array.from({ length: 2001 }, (_, i) => ({ id: `t-${i}`, name: `T${i}`, departmentId: null }));
    await expect(companyTeams({ team: { findMany: vi.fn(async () => tooManyTeams) } }, COMPANY_ID)).rejects.toMatchObject({ status: 503, code: 'AUTHORIZATION_UNAVAILABLE' });

    const tooManyDepts = Array.from({ length: 2001 }, (_, i) => ({ id: `d-${i}` }));
    await expect(managedDepartmentIds({ department: { findMany: vi.fn(async () => tooManyDepts) } }, COMPANY_ID, makeActor([]))).rejects.toMatchObject({ status: 503, code: 'AUTHORIZATION_UNAVAILABLE' });

    const tooManyTeamMembers = Array.from({ length: 501 }, (_, i) => ({ teamId: `t-${i}` }));
    await expect(companyTeamIds({ teamMember: { findMany: vi.fn(async () => tooManyTeamMembers) } }, COMPANY_ID, 'u-1')).rejects.toMatchObject({ status: 503, code: 'AUTHORIZATION_UNAVAILABLE' });

    // companyDataScope chunks led department IDs > 200 in 200-item batches
    const ledDepts = Array.from({ length: 205 }, (_, i) => ({ id: `d-${String(i).padStart(3, '0')}`, parentId: null, headId: 'u-lead' }));
    const userFindMany = vi.fn(async (args: any) => {
      const chunkLen = args?.where?.OR?.[0]?.primaryDeptId?.in?.length ?? 0;
      return chunkLen > 0 ? [{ id: `m-${chunkLen}` }] : [];
    });
    const scopeState = makeState();
    scopeState.memberIds = ['u-lead', 'm-200', 'm-5'];
    const scope = await companyDataScope(
      {
        department: { findMany: vi.fn(async () => ledDepts) },
        teamMember: { findMany: vi.fn(async () => []) },
        userAccount: { findMany: userFindMany },
      },
      { companyId: COMPANY_ID, state: scopeState },
      makeActor(['orders:read'], { userId: 'u-lead' }),
    );
    expect(scope?.userIds.includes('u-lead')).toBe(true);
    expect(scope?.userIds.includes('m-200')).toBe(true);
    expect(scope?.userIds.includes('m-5')).toBe(true);
    expect(userFindMany).toHaveBeenCalledTimes(2); // 200 + 5 chunks

    // repository.memberDirectory rejects > 5000 ids with 503
    const memDb: any = { userAccount: { findMany: vi.fn(async () => []) } };
    const repo = new MistRepository(memDb);
    const overIds = Array.from({ length: 5001 }, (_, i) => `u-${i}`);
    const overState = makeState();
    overState.memberIds = overIds;
    await expect((repo as any).memberDirectory(memDb, { id: WS_ID, ownerId: 'u-0', companyId: COMPANY_ID, state: overState }, makeActor([]))).rejects.toMatchObject({ status: 503, code: 'AUTHORIZATION_UNAVAILABLE' });
  });

  it('CN2-09: platform/route, platform/companySettings, admin/route, and hr/organizationService bound findMany with 503 overflow and chunk by 200', async () => {
    // platform/companySettings findWorkspace cap > 200 -> 503
    const settingsTx: any = {
      $queryRaw: vi.fn(async () => [{ id: 'u-plat' }]),
      userAccount: { findFirst: vi.fn(async () => ({ id: 'u-plat', status: 'active', deletedAt: null, platformRole: 'platform_admin', companyMembers: [], metadata: {}, roles: [] })) },
      company: { findFirst: vi.fn(async () => ({ id: COMPANY_ID, name: 'TestCo', slug: 'testco', status: 'active', maxSeats: 50, updatedAt: new Date() })) },
      mistWorkspace: {
        findMany: vi.fn(async () => Array.from({ length: 201 }, (_, i) => ({ id: `w-${i}`, state: {} }))),
      },
    };
    const settings = createPlatformCompanySettings({
      ...settingsTx,
      $transaction: vi.fn(async (fn: any) => fn(settingsTx)),
    } as any);
    await expect(
      settings.read(makeActor([], { userId: 'u-plat', platformAdmin: true } as any), COMPANY_ID),
    ).rejects.toMatchObject({ status: 503, code: 'WORKSPACE_CAP_EXCEEDED' });

    // platform/route PATCH /companies/:id member cap > 5000 -> 503
    const auth = createAuthService();
    const platTok = auth.signToken({
      userId: 'u-plat', displayName: 'PlatAdmin', roles: ['platform_admin'], permissions: [], departmentIds: [], platformRole: 'platform_admin', platformAdmin: true,
    } as any);
    const platTx: any = {
      $queryRaw: vi.fn(async () => [{ id: COMPANY_ID }]),
      $queryRawUnsafe: vi.fn(async () => [{ id: COMPANY_ID }]),
      company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, name: 'TestCo', slug: 'testco', status: 'active', maxSeats: 50, updatedAt: new Date() })), update: vi.fn() },
      companyMember: { findMany: vi.fn(async () => Array.from({ length: 5001 }, (_, i) => ({ userId: `u-${i}` }))), count: vi.fn(async () => 0) },
      userAccount: {
        findFirst: vi.fn(async () => ({ id: 'u-plat', status: 'active', deletedAt: null, platformRole: 'platform_admin', companyMembers: [], metadata: {}, roles: [] })),
        findUnique: vi.fn(async () => ({ id: 'u-plat', status: 'active', deletedAt: null, platformRole: 'platform_admin', companyMembers: [], metadata: {}, roles: [] })),
        findMany: vi.fn(async () => []),
        update: vi.fn(),
      },
    };
    const platApp = express();
    platApp.use(express.json());
    platApp.use('/platform', createPlatformRouter({ prisma: { ...platTx, $transaction: vi.fn(async (fn: any) => fn(platTx)) } as any, authService: auth }));
    const platRes = await request(platApp)
      .patch(`/platform/companies/${COMPANY_ID}`)
      .set('Authorization', `Bearer ${platTok}`)
      .send({ status: 'suspended' });
    expect(platRes.status).toBe(503);
    expect(platTx.company.update).not.toHaveBeenCalled();

    // admin/route PATCH /roles/:id/permissions member cap > 5000 -> 503
    const adminTok = auth.signToken({
      userId: 'u-adm', displayName: 'Admin', roles: ['owner'], permissions: ['users:admin', 'roles:write'], departmentIds: [], companyId: COMPANY_ID,
    });
    const adminTx: any = {
      $queryRaw: vi.fn(async () => [{ id: 'role-1' }]),
      role: { findUnique: vi.fn(async () => ({ id: 'role-1', name: 'buyer', companyId: COMPANY_ID, isSystem: false, permissions: [{ permission: { scope: 'orders:read' } }] })), update: vi.fn() },
      permission: { findUnique: vi.fn(async () => ({ id: 'p-1', scope: 'orders:read' })) },
      rolePermission: { deleteMany: vi.fn(async () => ({ count: 1 })) },
      userRole: { findMany: vi.fn(async () => Array.from({ length: 5001 }, (_, i) => ({ userId: `u-${i}` }))) },
      userAccount: { findMany: vi.fn(async () => []), update: vi.fn() },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const adminApp = express();
    adminApp.use(express.json());
    adminApp.use('/admin', createAdminRouter({ prisma: { ...adminTx, $transaction: vi.fn(async (fn: any) => fn(adminTx)) } as any, authService: auth }));
    const adminRes = await request(adminApp)
      .patch('/admin/roles/role-1/permissions')
      .set('Authorization', `Bearer ${adminTok}`)
      .send({ removePermissions: ['orders:read'] });
    expect(adminRes.status).toBe(503);

    // hr/organizationService updateOrganizationDepartment & retireOrganizationDepartment cap > 5000 -> 503
    const now = new Date('2026-06-15T00:00:00Z');
    const orgTx: any = {
      $queryRaw: vi.fn(async () => [{ id: 'dept-1' }]),
      department: {
        findUnique: vi.fn(async ({ where }: any) => ({ id: where.id, name: where.id, parentId: 'root', companyId: COMPANY_ID, status: 'active', headId: null, metadata: { businessAttributes: ['fabric'] }, updatedAt: now })),
        findFirst: vi.fn(async () => null),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      team: { count: vi.fn(async () => 0), updateMany: vi.fn(async () => ({ count: 0 })) },
      jobPosition: { count: vi.fn(async () => 0), updateMany: vi.fn(async () => ({ count: 0 })) },
      userAccount: {
        count: vi.fn(async () => 1),
        findMany: vi.fn(async () => Array.from({ length: 5001 }, (_, i) => ({ id: `u-${i}` }))),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      userRole: {
        findMany: vi.fn(async () => Array.from({ length: 5001 }, (_, i) => ({ userId: `u-${i}` }))),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      employeeProfile: { findMany: vi.fn(async () => []) },
    };
    const orgPrisma: any = { $transaction: vi.fn(async (fn: any) => fn(orgTx)) };
    await expect(
      runWithCompanyContext(COMPANY_ID, () =>
        updateOrganizationDepartment(orgPrisma, 'dept-1', { businessAttributes: ['garment'], expectedUpdatedAt: now.toISOString() }),
      ),
    ).rejects.toBeInstanceOf(OrganizationError);
    await expect(
      runWithCompanyContext(COMPANY_ID, () =>
        retireOrganizationDepartment(orgPrisma, 'dept-1', { targetDepartmentId: 'dept-2', expectedUpdatedAt: now.toISOString() }),
      ),
    ).rejects.toMatchObject({ status: 503, code: 'ORG_MEMBER_CAP_EXCEEDED' });
  });

  it('CN2-10: blocks receiveOther to unavailable/archived/held supplier warehouses and prepayment plans/requests while preserving exemptions', () => {
    const state = makeState();
    let seq = 0;
    const ctx: MistContext = {
      id: () => `op-${++seq}`,
      now: '2026-06-15T04:00:00Z',
      actorName: '操作员',
      actorId: 'u-op',
      authority: {
        orderReviewerIds: { fabric: ['u-rev'], garment: ['u-rev'] },
        paymentApproval: { directorIds: ['u-rev'], financeManagerIds: ['u-rev'], bossIds: ['u-rev'], thresholdCny: 50000 },
      } as any,
    };
    state.orders = [{ id: 'o-1', code: 'SO-1', customerId: 'c-1', customer: 'NordicSilk AB', type: 'fabric', status: 'In Production', currency: 'USD' } as any];
    state.orderLines = [{ id: 'l-1', orderId: 'o-1', style: 'ST-1', qty: 1000, unit: 'm', price: 10, state: 'open' } as any];
    state.fulfillment.warehouses = [
      { id: 'wh-co', code: 'WH-CO', name: '公司主仓', custodian: 'company', address: '上海', active: true } as any,
      { id: 'wh-3pl', code: 'WH-3PL', name: '华东三方仓储', custodian: 'supplier', supplierId: 's-3pl', address: '苏州', active: true } as any,
      { id: 'wh-paused', code: 'WH-PAU', name: '暂停印染外协仓', custodian: 'supplier', supplierId: 's-paused', address: '湖州', active: true } as any,
      { id: 'wh-arch', code: 'WH-ARC', name: '归档外协仓', custodian: 'supplier', supplierId: 's-arch', address: '吴江', active: true } as any,
      { id: 'wh-held', code: 'WH-HLD', name: '冻结外协仓', custodian: 'supplier', supplierId: 's-held', address: '绍兴', active: true } as any,
    ];

    const recvPayload = (warehouseId?: string) => ({
      type: 'fulfillment.stock.receiveOther' as const,
      payload: {
        orderId: 'o-1', lineId: 'l-1', reason: 'leftover' as const, source: '余料入库',
        name: '胚布', unit: 'm', quantity: 10, location: 'A-01', evidence: '盘点余料',
        ...(warehouseId ? { warehouseId } : {}),
      },
    });
    // Blocked: paused / archived / held supplier warehouses
    expect(() => applyMistCommand(state, recvPayload('wh-paused'), ctx)).toThrow(/暂停|停用/);
    expect(() => applyMistCommand(state, recvPayload('wh-arch'), ctx)).toThrow(/归档/);
    expect(() => applyMistCommand(state, recvPayload('wh-held'), ctx)).toThrow(/冻结/);
    // Exempt: active 3PL ('服务商') hosted warehouse, company warehouse, and unspecified warehouseId
    expect((applyMistCommand(state, recvPayload('wh-3pl'), ctx) as any).result?.id).toBeTruthy();
    expect((applyMistCommand(state, recvPayload('wh-co'), ctx) as any).result?.id).toBeTruthy();
    expect((applyMistCommand(state, recvPayload(undefined), ctx) as any).result?.id).toBeTruthy();

    // Prepayment plan & request guards vs progress/final exemptions
    const makePo = (id: string, supplierId: string, supplier: string) => ({
      id, code: `PO-${id}`, orderId: 'o-1', lineId: 'l-1', kind: 'material', domain: 'fabric',
      supplierId, supplier, description: '面料采购', quantity: 100, unit: 'm', price: 100, currency: 'CNY',
      due: '2026-07-01', terms: '预付30%', destination: '上海', note: '', fileIds: [], state: 'approved',
      requesterId: 'u-op', createdBy: '操作员', createdAt: '2026-06-01T00:00:00Z', reviewerIds: [], configVersions: {}, received: 0,
    } as any);
    state.fulfillment.purchases = [
      makePo('po-paused', 's-paused', '暂停印染厂'),
      makePo('po-arch', 's-arch', '归档外协厂'),
      makePo('po-held', 's-held', '冻结外协厂'),
    ];

    // Prepayment plan blocked for paused / archived / held suppliers
    expect(() => applyMistCommand(state, {
      type: 'payable.plan.register',
      payload: { purchaseId: 'po-paused', stage: 'prepayment', amount: 1000, trigger: '签约', basis: '合同约定' },
    } as any, ctx)).toThrow(/暂停|停用/);
    expect(() => applyMistCommand(state, {
      type: 'payable.plan.register',
      payload: { purchaseId: 'po-arch', stage: 'prepayment', amount: 1000, trigger: '签约', basis: '合同约定' },
    } as any, ctx)).toThrow(/归档/);
    expect(() => applyMistCommand(state, {
      type: 'payable.plan.register',
      payload: { purchaseId: 'po-held', stage: 'prepayment', amount: 1000, trigger: '签约', basis: '合同约定' },
    } as any, ctx)).toThrow(/冻结/);

    // Progress & final plans strictly exempt even when supplier is paused/archived/held
    expect((applyMistCommand(state, {
      type: 'payable.plan.register',
      payload: { purchaseId: 'po-paused', stage: 'progress', amount: 1000, trigger: '到货', basis: '合同约定' },
    } as any, ctx) as any).result?.id).toBeTruthy();
    expect((applyMistCommand(state, {
      type: 'payable.plan.register',
      payload: { purchaseId: 'po-arch', stage: 'final', amount: 1000, trigger: '验货', basis: '合同约定' },
    } as any, ctx) as any).result?.id).toBeTruthy();

    // Existing active prepayment plan on paused/archived supplier: submit prepayment request blocked, cancel plan exempt
    state.payables = {
      ...(state.payables as any),
      plans: [
        { id: 'ppl-pau', code: 'PPL-1', stage: 'prepayment', purchaseId: 'po-paused', purchaseCode: 'PO-po-paused', supplierId: 's-paused', supplier: '暂停印染厂', currency: 'CNY', amount: 1000, trigger: '签约', basis: '合同', due: '', note: '', state: 'active', registeredAt: '2026-06-01T00:00:00Z', registeredBy: '财务' },
        { id: 'ppl-arc', code: 'PPL-2', stage: 'prepayment', purchaseId: 'po-arch', purchaseCode: 'PO-po-arch', supplierId: 's-arch', supplier: '归档外协厂', currency: 'CNY', amount: 1000, trigger: '签约', basis: '合同', due: '', note: '', state: 'active', registeredAt: '2026-06-01T00:00:00Z', registeredBy: '财务' },
      ],
      bills: [], settlements: [], requests: [], payments: [], allocations: [], deductions: [], prepaymentMoves: [],
    } as any;
    expect(() => applyMistCommand(state, {
      type: 'payable.request.submit',
      payload: { purpose: 'prepayment', planId: 'ppl-pau', amount: 500, reason: '预付', fileIds: [] },
    } as any, ctx)).toThrow(/暂停|停用/);
    expect(() => applyMistCommand(state, {
      type: 'payable.request.submit',
      payload: { purpose: 'prepayment', planId: 'ppl-arc', amount: 500, reason: '预付', fileIds: [] },
    } as any, ctx)).toThrow(/归档/);
    // Cancel prepayment plan strictly exempt
    expect((applyMistCommand(state, {
      type: 'payable.plan.cancel',
      payload: { id: 'ppl-pau', reason: '供应商已暂停，取消预付计划' },
    } as any, ctx) as any).result?.id).toBe('ppl-pau');
  });
});
