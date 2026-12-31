import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'wave-cc2-test-jwt-secret-0123456789abcdef';
});
import express from 'express';
import request from 'supertest';
import { createHash } from 'node:crypto';
import { createMistState, applyMistCommand } from '../shared/mistWorkspace';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { CompanyAccessError } from '../auth/companyAccess';
import { SYSTEM_AUDIT_ACTOR } from '../audit/routeAudit';
import { createAuthService, type TokenPayload } from '../auth/service';
import { supplierAuthorityScope, setSupplierApprovalAuthority } from '../procurement/supplierCommitmentAuthority';
import { createSupplierApprovalAuthorityRouter } from '../procurement/supplierApprovalAuthorityRoute';
import { orderApprovalCompanyScope } from '../orders/orderMainApprovalService';
import { createClaimVisibility, ClaimVisibilityError } from '../claims/claimVisibility';
import { agentCommandSources } from './agentReadCommandSources';
import { agentGet, agentQuery } from './agentRead';
import { buildDailyBriefFacts } from './dailyBrief';
import { erpReadKeys } from './repository';
import { applyMarketCommand } from '../shared/mistMarket';
import { createAccountAccessService } from '../auth/accountAccess';
import { assertPlannedMoqRequestFact, currentOrderMoqReasons } from '../orderChanges/quantityPlanMoqGate';
import { assertFabricBatchEvidence, assertFabricSealEligible } from '../development/fabricBatchHistory';
import { readOrderMainRejection } from '../orders/orderMainApprovalEvidence';
import { applyPlatformCommand } from '../shared/mistPlatform';
import { applyInternalFabricCommand } from '../shared/mistInternalFabric';
import { applyStockOperationCommand } from '../shared/mistStockOperations';
import { trimTaskReadKeys } from '../shared/mistGarmentTrimTasks';

const makeCtx = (overrides: Record<string, unknown> = {}) => {
  let n = 0;
  return {
    id: () => `cc2-${++n}`,
    now: '2026-12-31T08:00:00.000Z',
    actorId: 'u-1',
    actorName: '林澈',
    can: () => true,
    members: [{ id: 'u-1', name: '林澈', active: true, groups: ['garment', 'fabric'] }],
    ...overrides,
  } as any;
};

const emptyState = () => createMistState(makeCtx(), 'empty');

const actorWith = (permissions: string[], overrides: Partial<TokenPayload> = {}): TokenPayload => ({
  userId: 'u-test',
  displayName: '测试员',
  companyId: 'co-1',
  roles: ['sales'],
  roleIds: ['role_sales@co-1'],
  permissions,
  departmentIds: ['dept-1'],
  authorizationLoaded: true,
  ...overrides,
});

describe('Wave CC2 — Supplier/Order/Claim ALS isolation, Dev close-plan & agentRead/dailyBrief masking, procurement/dev rebase keys, archived supplier link guard, access-link attempt lockout, MOQ/audit guards & zero pre-mutation', () => {
  it('CC2-01: rejects blank/ALS-mismatched companyId in supplierAuthorityScope, derives configId from started.actor.companyId, and uses freshSupplierActor in GET route', async () => {
    expect(() => supplierAuthorityScope('   ')).toThrow(/公司上下文无效/);
    await runWithCompanyContext('co-a', async () => {
      expect(() => supplierAuthorityScope('co-b')).toThrow(/跨公司会话/);
      expect(() => supplierAuthorityScope(null)).toThrow(/跨公司会话/);
      expect(supplierAuthorityScope(undefined)).toEqual({ companyId: 'co-a', scope: 'company:co-a' });
    });

    // setSupplierApprovalAuthority derives configId AFTER beginSupplierCommand from started.actor.companyId (ALS = co-a)
    let queriedConfigId = '';
    const userRowFor = (id: string) => ({
      id,
      displayName: '管理员甲',
      email: 'admin@example.invalid',
      status: 'active',
      deletedAt: null,
      platformRole: null,
      primaryDeptId: null,
      primaryDepartment: null,
      roles: [{
        roleId: 'role-super-admin@co-a',
        departmentId: null,
        department: null,
        role: {
          id: 'role-super-admin@co-a',
          code: 'role-super-admin',
          name: '管理员',
          companyId: 'co-a',
          isSystem: true,
          permissions: [{ permission: { scope: '*' } }, { permission: { scope: 'dictionary:write' } }, { permission: { scope: 'procurement:approve' } }],
        },
      }],
      departments: [],
      permissionGrants: [],
      companyMembers: [{ companyId: 'co-a', status: 'active', company: { id: 'co-a', status: 'active', name: '示范公司甲' } }],
    });
    const fakeTx: any = {
      $queryRaw: vi.fn(async () => []),
      userAccount: {
        findUnique: vi.fn(async ({ where }: any) => userRowFor(where.id)),
        findFirst: vi.fn(async ({ where }: any) => userRowFor(where.id)),
      },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      companyMember: { findFirst: vi.fn(async () => ({ userId: 'u-admin', companyId: 'co-a', status: 'active', company: { id: 'co-a', status: 'active', name: '示范公司甲' } })) },
      company: {
        count: vi.fn(async () => 1),
        findFirst: vi.fn(async () => ({ id: 'co-a', status: 'active' })),
        findUnique: vi.fn(async () => ({ id: 'co-a', status: 'active' })),
      },
      departmentPermission: { findMany: vi.fn(async () => []) },
      role: { findMany: vi.fn(async () => []) },
      supplierContractCommandReceipt: { findUnique: vi.fn(async () => null), create: vi.fn(async ({ data }: any) => data) },
      systemConfig: {
        findUnique: vi.fn(async ({ where }: any) => { queriedConfigId = where.id; return null; }),
        upsert: vi.fn(async ({ create }: any) => ({ ...create })),
      },
      systemConfigHistory: { create: vi.fn(async ({ data }: any) => data) },
    };
    const fakePrisma: any = { $transaction: vi.fn(async (fn: any) => fn(fakeTx)) };

    await runWithCompanyContext('co-a', async () => {
      await setSupplierApprovalAuthority({
        prisma: fakePrisma,
        actor: { userId: 'u-admin', roles: ['admin'], permissions: ['*'], departmentIds: [] }, // no companyId on input actor; inherited from ALS via beginSupplierCommand
        kind: 'purchase',
        family: 'fabric',
        requestKey: 'req-cc2-01',
        userIds: ['u-admin'],
        expectedConfigVersion: 0,
        reason: '初始化名单',
      });
    });
    expect(queriedConfigId).toBe('company:co-a::supplierCommitment.approvers.purchase.fabric');

    // GET route uses freshSupplierActor's companyId (even when a company-bound token loads co-a; omitted companyId for company member is rejected with 401 COMPANY_SELECTION_REQUIRED; blank companyId is rejected with 403)
    let getConfigId = '';
    const routeTx: any = {
      ...fakeTx,
      systemConfig: {
        findUnique: vi.fn(async ({ where }: any) => { getConfigId = where.id; return { version: 2, value: { schemaVersion: 1, userIds: ['u-admin'] } }; }),
      },
    };
    const routePrisma: any = { $transaction: vi.fn(async (fn: any) => fn(routeTx)) };
    const token = createAuthService().signToken({ userId: 'u-admin', companyId: 'co-a', roles: ['admin'], permissions: ['*'], departmentIds: [] });
    const app = express();
    app.use('/authority', createSupplierApprovalAuthorityRouter({ prisma: routePrisma, requireAuth: false, apiKeys: new Set() }));
    const res = await request(app).get('/authority/purchase/fabric').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(getConfigId).toBe('company:co-a::supplierCommitment.approvers.purchase.fabric');

    // Token omitting companyId for a company member cannot inherit stray outer ALS and is rejected by validateCompanySession (401)
    const noCompanyToken = createAuthService().signToken({ userId: 'u-admin', roles: ['admin'], permissions: ['*'], departmentIds: [] });
    const noCompanyRes = await request(app).get('/authority/purchase/fabric').set('Authorization', `Bearer ${noCompanyToken}`);
    expect(noCompanyRes.status).toBe(401);

    // Blank companyId on actor rejected directly by freshSupplierActor with 403 (cannot silently fall back to global)
    const blankToken = createAuthService().signToken({ userId: 'u-admin', companyId: '   ', roles: ['admin'], permissions: ['*'], departmentIds: [] });
    const blankRes = await request(app).get('/authority/purchase/fabric').set('Authorization', `Bearer ${blankToken}`);
    expect(blankRes.status).toBe(403);
  });

  it('CC2-02: orderApprovalCompanyScope and createClaimVisibility enforce ALS mismatch / blank companyId 403 and map CompanyAccessError to 403 FORBIDDEN', async () => {
    expect(() => orderApprovalCompanyScope('')).toThrow(expect.objectContaining({ code: 'FORBIDDEN', statusCode: 403 }));
    await runWithCompanyContext('co-a', async () => {
      expect(() => orderApprovalCompanyScope('co-b')).toThrow(expect.objectContaining({ code: 'FORBIDDEN', statusCode: 403 }));
      expect(() => orderApprovalCompanyScope(null)).toThrow(expect.objectContaining({ code: 'FORBIDDEN', statusCode: 403 }));
      expect(orderApprovalCompanyScope(undefined)).toBe('co-a');
    });

    const userRow = {
      id: 'u-1',
      status: 'active',
      deletedAt: null,
      roles: [],
      departments: [],
      permissionGrants: [],
      companyMembers: [],
    };
    const mockPrisma: any = {
      userAccount: { findUnique: vi.fn(async () => userRow) },
      companyMember: { findFirst: vi.fn(async () => null) },
      company: { findUnique: vi.fn(async () => ({ id: 'co-a', status: 'active' })), count: vi.fn(async () => 1) },
      teamMember: { findMany: vi.fn(async () => []) },
    };

    const blankVis = createClaimVisibility(mockPrisma, actorWith(['aftersales:read'], { companyId: '   ' }));
    await expect(blankVis.candidateOrders({})).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    await runWithCompanyContext('co-a', async () => {
      const mismatchVis = createClaimVisibility(mockPrisma, actorWith(['aftersales:read'], { companyId: 'co-b' }));
      await expect(mismatchVis.candidateOrders({})).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    });

    const deniedPrisma: any = {
      userAccount: {
        findFirst: vi.fn(async () => { throw new CompanyAccessError('COMPANY_ACCESS_DENIED', '非本公司成员', 403); }),
        findUnique: vi.fn(async () => { throw new CompanyAccessError('COMPANY_ACCESS_DENIED', '非本公司成员', 403); }),
      },
    };
    const deniedVis = createClaimVisibility(deniedPrisma, actorWith(['aftersales:read'], { companyId: 'co-a' }));
    await expect(deniedVis.candidateOrders({})).rejects.toSatisfy(
      (err: unknown) => err instanceof ClaimVisibilityError && err.code === 'FORBIDDEN' && err.statusCode === 403,
    );
  });

  it('CC2-03: agentCommandSources masks developmentTaskClosePlans factory/factoryId when !suppliers:read and preserves when permitted', () => {
    const state = emptyState();
    state.devs.push({ id: 'dev-1', code: 'DEV-1', name: '示例成衣', versionIds: ['ver-1'], values: { domain: 'garment' } } as any);
    state.versions.push({ id: 'ver-1', devId: 'dev-1', label: 'R1-A', factoryId: 'sup-1', factory: '沧海示范织厂', minor: false } as any);
    const context = {
      developmentTaskClosePlans: {
        'dev-1': {
          tasks: [{ versionId: 'ver-1', label: 'R1-A', factory: '沧海示范织厂', factoryId: 'sup-1', canComplete: true, qcCount: 0, originalLoanCount: 0 } as any],
          followups: { qcCount: 0, originalLoanCount: 0, financialPending: false },
        },
      },
    };
    const noSupActor = actorWith(['products:read', 'products:write']);
    const masked = agentCommandSources(state, noSupActor, 'development', state.devs[0], context);
    expect(masked.taskClosePlan?.tasks[0]?.factory).toBe('已隐藏');
    expect((masked.taskClosePlan?.tasks[0] as any)?.factoryId).toBe('');

    const withSupActor = actorWith(['products:read', 'products:write', 'suppliers:read']);
    const visible = agentCommandSources(state, withSupActor, 'development', state.devs[0], context);
    expect(visible.taskClosePlan?.tasks[0]?.factory).toBe('沧海示范织厂');
  });

  it('CC2-04: agentRead masks development_draft & sample and filters pure-supplier risks in both agentRead and dailyBrief without suppliers:read', () => {
    const state = emptyState();
    state.market.relations.push(
      { id: 'rel-sup', category: 'Supplier', customerId: '', supplierId: 'sup-1', name: '海川示范染厂', status: 'active', aliases: [], fileIds: [], contacts: [], createdAt: '2026-12-31T00:00:00Z', updatedAt: '2026-12-31T00:00:00Z' } as any,
      { id: 'rel-cust', category: 'Customer', customerId: 'cust-1', supplierId: '', name: '明月示范客户', status: 'active', aliases: [], fileIds: [], contacts: [], createdAt: '2026-12-31T00:00:00Z', updatedAt: '2026-12-31T00:00:00Z' } as any,
    );
    state.drafts.push({
      id: 'dr-1',
      updatedAt: '2026-12-31T08:00:00Z',
      values: {
        name: '示例草稿',
        customer: '明月示范客户',
        customerId: 'cust-1',
        factories: ['sup-1'],
        stages: [{ process: '织造', factoryId: 'sup-1', factory: '海川示范染厂' }],
      },
    } as any);
    state.fulfillment.samples.push({
      id: 'smp-1',
      code: 'SMP-01',
      name: '示例来样',
      category: '面料',
      form: '米样',
      unit: '米',
      quantity: 2,
      available: 2,
      location: 'A1',
      source: { kind: 'manual', description: '手工' },
      manualLinks: { customerId: 'cust-1', supplierId: 'sup-1' },
      incoming: { providerKind: 'supplier', providerName: '海川示范染厂', contact: '张女士', receivedAt: '2026-12-30' },
      materialPlan: [{ supplierId: 'sup-1', supplier: '海川示范染厂', name: '坯布' }],
      fileIds: [],
      createdAt: '2026-12-30T08:00:00Z',
    } as any);
    state.platform.risks.push(
      { id: 'rk-sup', code: 'RK-1', title: '海川示范染厂交期预警', basis: '交期偏慢', level: 'critical', state: 'Open', source: { kind: 'supplier', id: 'sup-1', label: '海川示范染厂' }, createdAt: '2026-12-30T08:00:00Z' } as any,
      { id: 'rk-rel-sup', code: 'RK-2', title: '供应商关系预警', basis: '待复查', level: 'warning', state: 'Open', source: { kind: 'relation', id: 'rel-sup', label: '海川示范染厂' }, createdAt: '2026-12-30T08:00:00Z' } as any,
      { id: 'rk-rel-projected', code: 'RK-3', title: '已投影供应商关系预警', basis: '待复查', level: 'warning', state: 'Open', source: { kind: 'relation', id: '', label: '已隐藏' }, createdAt: '2026-12-30T08:00:00Z' } as any,
      { id: 'rk-cust', code: 'RK-4', title: '明月示范客户回款预警', basis: '逾期', level: 'critical', state: 'Open', source: { kind: 'relation', id: 'rel-cust', label: '明月示范客户' }, createdAt: '2026-12-30T08:00:00Z' } as any,
    );

    const restricted = actorWith(['products:read', 'risk:read']);
    const draftRes = agentGet(state, restricted, 'development_draft', 'dr-1');
    expect((draftRes.data as any).values.factories).toEqual([]);
    expect((draftRes.data as any).values.stages[0]).toMatchObject({ factoryId: '', factory: '已隐藏' });

    const sampleRes = agentGet(state, restricted, 'sample', 'smp-1');
    expect((sampleRes.data as any).manualLinks).toMatchObject({ supplierId: '', customerId: '' });
    expect((sampleRes.data as any).incoming).toMatchObject({ providerName: '已隐藏', contact: '' });
    expect((sampleRes.data as any).materialPlan[0]).toMatchObject({ supplierId: '', supplier: '已隐藏' });

    // Also covers JSON string materialPlan (real FulfillmentSample.materialPlan runtime type)
    (state.fulfillment.samples[0] as any).materialPlan = JSON.stringify({ supplierId: 'sup-1', supplier: '海川示范染厂', note: '胚布' });
    const sampleStrRes = agentGet(state, restricted, 'sample', 'smp-1');
    expect(String((sampleStrRes.data as any).materialPlan)).not.toContain('海川示范染厂');
    expect(String((sampleStrRes.data as any).materialPlan)).not.toContain('sup-1');
    expect(String((sampleStrRes.data as any).materialPlan)).toContain('已隐藏');

    const riskQueryNoRel = agentQuery(state, restricted, { type: 'risk' });
    expect(riskQueryNoRel.results.map(r => r.id)).toEqual([]);

    const briefNoRel = buildDailyBriefFacts({ id: 'ws-1', state, revision: 1, access: { role: 'member', canManageMembers: false, canManageCompany: false, hidden: [] } } as any, restricted, '2026-12-31', 'zh-CN');
    expect(briefNoRel.facts.find(f => f.category === 'risks')).toBeUndefined();

    const withRelationsNoSup = actorWith(['products:read', 'risk:read', 'relations:read']);
    const riskQuery = agentQuery(state, withRelationsNoSup, { type: 'risk' });
    expect(riskQuery.results.map(r => r.id)).toEqual(['rk-cust']);
    const brief = buildDailyBriefFacts({ id: 'ws-1', state, revision: 1, access: { role: 'member', canManageMembers: false, canManageCompany: false, hidden: [] } } as any, withRelationsNoSup, '2026-12-31', 'zh-CN');
    const riskFact = brief.facts.find(f => f.category === 'risks');
    expect(riskFact?.title).toContain('1 项风险');
    expect(riskFact?.detail).not.toContain('海川示范染厂');
  });

  it('CC2-05: erpReadKeys covers sibling purchases, productions/productionFacts, stageTerms sub-suppliers, relations, suppliers & files for amend.decide/send/confirm/withdraw', () => {
    const state = emptyState();
    state.fulfillment.purchases.push(
      {
        id: 'po-1', code: 'CG-1', orderId: 'ord-1', lineId: 'line-1', groupId: 'grp-1', supplierId: 'sup-1',
        stageTerms: { deliverToSupplierId: 'sup-2' },
        amendments: [{ id: 'amd-1', state: 'pending' }],
      } as any,
      { id: 'po-2', code: 'CG-2', orderId: 'ord-2', lineId: 'line-2', groupId: 'grp-1', supplierId: 'sup-3' } as any,
      { id: 'po-3', code: 'CG-3', orderId: 'ord-1', lineId: 'line-1', supplierId: 'sup-4' } as any,
    );
    state.productions.push(
      { id: 'prod-1', orderId: 'ord-1', lineId: 'line-1', sourcePurchaseId: 'po-1' } as any,
      { id: 'prod-2', orderId: 'ord-2', lineId: 'line-2', sourcePurchaseId: 'po-2' } as any,
    );

    const hasPath = (keys: string[][], target: string[]) => keys.some(k => k.join('|') === target.join('|'));

    const amendKeys = erpReadKeys(state, { type: 'fulfillment.procurement.amend.decide', payload: { id: 'amd-1', decision: 'approved', note: 'ok' } } as any);
    expect(hasPath(amendKeys, ['k:fulfillment', 'k:purchases', 'i:po-2'])).toBe(true);
    expect(hasPath(amendKeys, ['k:fulfillment', 'k:purchases', 'i:po-3'])).toBe(true);
    expect(hasPath(amendKeys, ['k:market', 'k:suppliers', 'i:sup-2'])).toBe(true);
    expect(hasPath(amendKeys, ['k:productions', 'i:prod-1'])).toBe(true);
    expect(hasPath(amendKeys, ['k:fulfillment', 'k:productionFacts', 'i:prod-1'])).toBe(true);

    const sendKeys = erpReadKeys(state, { type: 'fulfillment.procurement.send', payload: { id: 'po-1', fileIds: ['f-1'] } } as any);
    expect(hasPath(sendKeys, ['k:market', 'k:relations'])).toBe(true);
    expect(hasPath(sendKeys, ['k:fulfillment', 'k:purchases', 'i:po-2'])).toBe(true);
    expect(hasPath(sendKeys, ['k:orders', 'i:ord-2'])).toBe(true);
    expect(hasPath(sendKeys, ['k:orderLines', 'i:line-2'])).toBe(true);
    expect(hasPath(sendKeys, ['k:market', 'k:suppliers', 'i:sup-1'])).toBe(true);
    expect(hasPath(sendKeys, ['k:market', 'k:suppliers', 'i:sup-2'])).toBe(true);
    expect(hasPath(sendKeys, ['k:market', 'k:suppliers', 'i:sup-3'])).toBe(true);
    expect(hasPath(sendKeys, ['k:productions', 'i:prod-2'])).toBe(true);
    expect(hasPath(sendKeys, ['k:fulfillment', 'k:productionFacts', 'i:prod-2'])).toBe(true);
    expect(hasPath(sendKeys, ['k:files', 'i:f-1'])).toBe(true);

    const withdrawKeys = erpReadKeys(state, { type: 'fulfillment.procurement.withdraw', payload: { id: 'po-1' } } as any);
    expect(hasPath(withdrawKeys, ['k:fulfillment', 'k:purchases', 'i:po-2'])).toBe(true);
    expect(hasPath(withdrawKeys, ['k:orders', 'i:ord-2'])).toBe(true);
    expect(hasPath(withdrawKeys, ['k:orderLines', 'i:line-2'])).toBe(true);
    expect(hasPath(withdrawKeys, ['k:market', 'k:suppliers', 'i:sup-3'])).toBe(true);
  });

  it('CC2-06: market.relation.linkCustomer rejects archived supplier relation and linkSupplier rejects archived customer relation (PRECONDITION)', () => {
    const state = emptyState();
    state.customers.push({ id: 'cust-1', code: 'C01', name: '示例客户甲', country: 'US', currency: 'USD', creditLimit: 0, owner: '林澈', ownerId: 'u-1', status: 'active' } as any);
    state.market.suppliers.push({ id: 'sup-1', code: 'S01', name: '示例供应商甲', country: 'CN', status: 'active', contacts: [] } as any);
    state.market.relations.push(
      { id: 'rel-c', category: 'Customer', customerId: 'cust-1', supplierId: '', name: '示例客户甲', status: 'active', aliases: [], fileIds: [], contacts: [], createdAt: '2026-12-30T00:00:00Z', updatedAt: '2026-12-30T00:00:00Z' } as any,
      { id: 'rel-s', category: 'Supplier', customerId: '', supplierId: 'sup-1', name: '示例供应商甲', status: 'archived', aliases: [], fileIds: [], contacts: [], createdAt: '2026-12-30T00:00:00Z', updatedAt: '2026-12-30T00:00:00Z' } as any,
    );

    expect(() => applyMarketCommand(state, { type: 'market.relation.linkCustomer', payload: { id: 'rel-s', customerId: 'cust-1' } } as any, makeCtx()))
      .toThrow(expect.objectContaining({ code: 'PRECONDITION' }));
    state.market.relations[0].status = 'archived';
    expect(() => applyMarketCommand(state, { type: 'market.relation.linkSupplier', payload: { id: 'rel-c', supplierId: 'sup-1' } } as any, makeCtx()))
      .toThrow(expect.objectContaining({ code: 'PRECONDITION' }));
  });

  it('CC2-07: accountAccess.complete() increments attempts on token mismatch inside transaction with identical ACCESS_LINK_INVALID response and locks after 5 attempts', async () => {
    const validToken = 'A'.repeat(43);
    const wrongToken = 'B'.repeat(43);
    const validHash = createHash('sha256').update(validToken).digest('hex');
    const rec = {
      id: 'access:recovery:u-1',
      email: 'user@example.invalid',
      purpose: 'account-access-recovery',
      codeHash: validHash,
      consumedAt: null as Date | null,
      expiresAt: new Date(Date.now() + 600_000),
      issuedAt: new Date(Date.now() - 1_000),
      attempts: 4,
    };
    const updateCalls: any[] = [];
    const fakeTx: any = {
      $executeRaw: vi.fn(async () => 0),
      $queryRaw: vi.fn(async () => [{ id: 'u-1' }]),
      userAccount: {
        findFirst: vi.fn(async () => ({ id: 'u-1' })),
        findUnique: vi.fn(async () => ({ id: 'u-1', status: 'active', deletedAt: null, platformRole: null, email: 'user@example.invalid', metadata: {}, roles: [], companyMembers: [{ status: 'active', company: { status: 'active' } }] })),
        update: vi.fn(async () => ({})),
      },
      userVerificationCode: {
        findUnique: vi.fn(async () => ({ ...rec })),
        update: vi.fn(async (arg: any) => { updateCalls.push(arg); rec.attempts += arg.data.attempts.increment; return { ...rec }; }),
        deleteMany: vi.fn(async () => ({ count: 0 })),
      },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const fakeDb: any = { $transaction: vi.fn(async (fn: any) => fn(fakeTx)) };
    const svc = createAccountAccessService(fakeDb, {
      auth: { hashPassword: async () => 'hashed-pw' } as any,
      email: { isReal: true, sendMail: vi.fn() } as any,
    });

    const badRes = await svc.complete({ email: 'user@example.invalid', kind: 'recovery', token: wrongToken, password: 'ValidPassword!123' });
    expect(badRes).toEqual({ ok: false, code: 'ACCESS_LINK_INVALID', message: '链接已失效，请重新申请。' });
    expect(updateCalls).toHaveLength(1);
    expect(rec.attempts).toBe(5);

    // 5th attempt exhausted -> even the real token must now be rejected with identical message
    const lockedRes = await svc.complete({ email: 'user@example.invalid', kind: 'recovery', token: validToken, password: 'ValidPassword!123' });
    expect(lockedRes).toEqual({ ok: false, code: 'ACCESS_LINK_INVALID', message: '链接已失效，请重新申请。' });
  });

  it('CC2-08: forwards companyId in currentOrderMoqReasons, guards empty actor strings in MOQ/fabricBatch/orderMainRejection, and picks deterministic newest rejection', async () => {
    // 1. assertPlannedMoqRequestFact rejects undefined creationActorId even if system audit has no unknownActorClaim
    const fakeMoqTx: any = {
      auditLog: {
        findMany: vi.fn(async () => [{
          id: 'a-1',
          actorId: SYSTEM_AUDIT_ACTOR,
          action: 'request_quantity_plan_moq_exemption',
          detail: {
            source: 'service:order-change:quantity-moq',
            plannedQuantityMoqRequestFact: {
              schemaVersion: 1,
              changeRequestId: 'cr-1',
              orderId: 'ord-1',
              requesterId: 'u-1',
              creationActorId: undefined,
              lineQuantityPlanHash: 'h1',
              originalMoqBasisHash: 'h2',
              proposedMoqBasisHash: 'h3',
              contentFingerprint: 'fp',
              authority: { scope: 'order:change_request:apply' },
            },
          },
        }]),
      },
    };
    await expect(assertPlannedMoqRequestFact(fakeMoqTx, {
      id: 'ap-1',
      payload: {
        moqBasisHash: 'h3',
        contentFingerprint: 'fp',
        plannedQuantityChange: { changeRequestId: 'cr-1', lineQuantityPlanHash: 'h1', originalMoqBasisHash: 'h2' },
      },
    }, { id: 'cr-1', orderId: 'ord-1', requesterId: 'u-1' })).rejects.toThrow(/legacy_unverified/);

    // 2. currentOrderMoqReasons accepts companyId without crashing when order is missing
    const missingOrderTx: any = { order: { findUnique: vi.fn(async () => null) } };
    expect(await currentOrderMoqReasons(missingOrderTx, 'ord-missing', 'co-1')).toEqual(['MOQ 原订单不可用']);

    // 3. fabricBatchHistory guards whitespace actorId against undefined/blank system audit bypass
    const findFirstSpy = vi.fn(async () => ({ id: 'aud-1', actorId: SYSTEM_AUDIT_ACTOR, detail: { after: { roundFact: { kind: 'approve', before: {}, after: {} } } } }));
    const fabricDb: any = { auditLog: { findFirst: findFirstSpy } };
    await expect(assertFabricBatchEvidence(fabricDb, {
      id: 'b-1',
      round: 1,
      status: 'approved',
      confirmStatus: 'confirmed',
      approvedAt: '2026-12-30T00:00:00Z',
      confirmedAt: '2026-12-30T00:00:00Z',
      attachments: { fabricHistory: { schemaVersion: 1, revision: 1, events: [{ id: 'e-1', kind: 'approve', round: 1, actorId: '   ', auditId: 'aud-1', before: {}, after: {} }] } },
    })).rejects.toThrow(/审计依据缺失/);
    expect(findFirstSpy).not.toHaveBeenCalled();

    const sealDb: any = {
      sealSampleBatch: { findMany: vi.fn(async () => [{ sampleBatchId: 'b-1' }]) },
      sampleBatch: { findMany: vi.fn(async () => [{ id: 'b-1', developmentCaseId: 'd-1', round: 1, status: 'approved', confirmStatus: 'confirmed', approvedAt: '2026-12-30T00:00:00Z', confirmedAt: '2026-12-30T00:00:00Z', attachments: { fabricHistory: { schemaVersion: 1, revision: 2, events: [
        { id: 'e-1', kind: 'approve', round: 1, actorId: 'u-1', auditId: 'aud-ok', before: { s: 1 }, after: { s: 2 } },
        { id: 'e-2', kind: 'seal', round: 1, actorId: '   ', auditId: 'aud-seal', before: { s: 2 }, after: { sealId: 'seal-1' } },
      ] } } }]) },
      auditLog: {
        findFirst: vi.fn(async ({ where }: any) => {
          if (where.id === 'aud-ok' && where.actorId === 'u-1') return { id: 'aud-ok', actorId: 'u-1', detail: { after: { roundFact: { kind: 'approve', before: { s: 1 }, after: { s: 2 } } } } };
          return { id: 'aud-seal', actorId: SYSTEM_AUDIT_ACTOR, detail: { after: { batchFacts: [{ batchId: 'b-1', snapshot: { s: 2 } }] } } };
        }),
      },
    };
    await expect(assertFabricSealEligible(sealDb, { id: 'seal-1', developmentCaseId: 'd-1', status: 'confirmed' })).rejects.toThrow(/审计依据缺失/);

    // 4. readOrderMainRejection guards blank reviewerId and picks deterministically newer via findMany (and findFirst fallback)
    const rejQueries: any[] = [];
    const rejTx: any = {
      auditLog: {
        findMany: vi.fn(async (arg: any) => {
          rejQueries.push(arg);
          return [
            { id: 'a-old', actorId: 'u-rev', createdAt: new Date('2026-12-30T01:00:00Z'), detail: { after: { rejectionReason: '旧退回', requestedChanges: '旧整改' } } },
            { id: 'a-other', actorId: SYSTEM_AUDIT_ACTOR, createdAt: new Date('2026-12-30T03:00:00Z'), detail: { unknownActorClaim: 'u-someone-else', after: { rejectionReason: '他人的', requestedChanges: '干扰' } } },
            { id: 'a-new', actorId: SYSTEM_AUDIT_ACTOR, createdAt: new Date('2026-12-30T02:00:00Z'), detail: { unknownActorClaim: 'u-rev', after: { rejectionReason: '新退回', requestedChanges: '新整改' } } },
          ];
        }),
      },
    };
    expect(await readOrderMainRejection(rejTx, { id: 'ap-0', status: 'rejected', reviewerId: '' })).toEqual({ rejectionReason: null, requestedChanges: null });
    expect(rejQueries).toHaveLength(0);
    const res = await readOrderMainRejection(rejTx, { id: 'ap-1', status: 'rejected', reviewerId: 'u-rev' });
    expect(res).toEqual({ rejectionReason: '新退回', requestedChanges: '新整改' });
  });

  it('CC2-09: eliminates pre-validation container mutation in applyPlatformCommand, applyInternalFabricCommand, createRound, and fulfillment.stock.transfer', () => {
    // 1. applyPlatformCommand
    const s1 = emptyState();
    delete (s1 as any).platform;
    expect(() => applyPlatformCommand(s1 as any, { type: 'platform.invoice.save', payload: { orderId: 'missing', due: '2026-12-31', amount: 100 } } as any, makeCtx())).toThrow();
    expect((s1 as any).platform).toBeUndefined();

    // 2. applyInternalFabricCommand
    const s2 = emptyState();
    delete (s2 as any).internalFabricAllocations;
    expect(() => applyInternalFabricCommand(s2, { type: 'order.fabric.cancel', payload: { id: 'missing', expectedRevision: 0 } } as any, makeCtx())).toThrow();
    expect(s2.internalFabricAllocations).toBeUndefined();

    // 3. createRound via development.round.create
    const s3 = emptyState();
    s3.devs.push({ id: 'dev-1', code: 'DEV-1', name: '测试款', versionIds: [], values: { domain: 'garment' } } as any);
    delete (s3 as any).rounds;
    expect(() => applyMistCommand(s3, { type: 'development.round.create', payload: { devId: 'dev-1', factories: [], requirements: 'x', targetDate: '2026-12-31' } } as any, makeCtx())).toThrow();
    expect(s3.rounds).toBeUndefined();

    // 4. fulfillment.stock.transfer with invalid sourceLocation does not initialize stockTransfers/stockCounts
    const s4 = emptyState();
    s4.fulfillment.warehouses = [
      { id: 'wh-1', code: 'W1', name: '一号仓', kind: 'own', status: 'active' } as any,
      { id: 'wh-2', code: 'W2', name: '二号仓', kind: 'own', status: 'active' } as any,
    ];
    s4.fulfillment.stock.push({
      id: 'st-1', code: 'ST-1', name: '示例面料', unit: '米', quantity: 10, available: 10,
      location: 'A1', positions: [{ location: 'A1', available: 10 }], warehouseId: 'wh-1',
    } as any);
    delete (s4.fulfillment as any).stockTransfers;
    delete (s4.fulfillment as any).stockCounts;
    expect(() => applyStockOperationCommand(s4, {
      type: 'fulfillment.stock.transfer',
      payload: { stockId: 'st-1', quantity: 5, sourceLocation: 'MISSING-LOC', toWarehouseId: 'wh-2', toLocation: 'B1', carrier: '专车', note: '调拨' },
    } as any, makeCtx())).toThrow();
    expect((s4.fulfillment as any).stockTransfers).toBeUndefined();
    expect((s4.fulfillment as any).stockCounts).toBeUndefined();
  });

  it('CC2-10: trimTaskReadKeys falls back to k:market/k:relations when no relation matches; development submit/update/round.create collect stages[].factoryId; development.billing.issue includes k:market/k:relations', () => {
    const state = emptyState();
    state.devs.push({ id: 'dev-1', code: 'DEV-1', name: '示例成衣', versionIds: [], values: { domain: 'garment' } } as any);
    const hasPath = (keys: string[][], target: string[]) => keys.some(k => k.join('|') === target.join('|'));

    const trimKeys = trimTaskReadKeys(state, { type: 'development.trimTask.save', payload: { devId: 'dev-1', supplierId: 'sup-no-rel' } });
    expect(hasPath(trimKeys, ['k:market', 'k:relations'])).toBe(true);

    const roundKeys = erpReadKeys(state, { type: 'development.round.create', payload: { devId: 'dev-1', stages: [{ process: '织造', factoryId: 'sup-st-1' }, { process: '染整', factoryId: 'sup-st-2' }] } } as any);
    expect(hasPath(roundKeys, ['k:market', 'k:suppliers', 'i:sup-st-1'])).toBe(true);
    expect(hasPath(roundKeys, ['k:market', 'k:suppliers', 'i:sup-st-2'])).toBe(true);

    const submitKeys = erpReadKeys(state, { type: 'development.submit', payload: { values: { stages: [{ process: '后整理', factoryId: 'sup-st-3' }] } } } as any);
    expect(hasPath(submitKeys, ['k:market', 'k:suppliers', 'i:sup-st-3'])).toBe(true);

    const updateKeys = erpReadKeys(state, { type: 'development.update', payload: { devId: 'dev-1', patch: { stages: [{ process: '复合', factoryId: 'sup-st-4' }] } } } as any);
    expect(hasPath(updateKeys, ['k:market', 'k:suppliers', 'i:sup-st-4'])).toBe(true);

    const billingKeys = erpReadKeys(state, { type: 'development.billing.issue', payload: { devId: 'dev-1' } } as any);
    expect(hasPath(billingKeys, ['k:market', 'k:relations'])).toBe(true);
  });
});
