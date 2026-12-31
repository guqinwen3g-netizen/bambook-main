import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { CompanyAccessError } from '../auth/companyAccess';
import { currentOrderLineWriteActor } from '../orders/orderLineWriteAccess';
import { loadOrderQueryReadAccess } from '../orders/orderQueryReadAccess';
import { lockAndValidateQuantityPlan } from '../orderChanges/orderLineQuantityPlan';
import { assertFabricCurrentWrite } from '../development/fabricBatchHistory';
import { assertDevelopmentExpenseAccess, assertDevelopmentFinanceRecipient } from '../development/developmentExpenseAccess';
import { assertClaimDecisionAuthority, readClaimApprovedFact } from '../claims/claimApprovalFact';
import { assertActorBusinessTeam, hasAllInternalBusinessTeams } from '../orders/internalOrderFacts';
import { resolveQuotationBusinessLeader, canSelfConfirmQuotation } from '../approvals/quotationBusinessLeader';
import { createApprovalCreateService } from '../approvals/approvalCreateService';
import { freshMistAuthority } from './authority';
import { collectPureSupplierRelationIds, isPureSupplierRisk, projectState } from './access';
import { createMistState, applyMistCommand, type MistContext } from '../shared/mistWorkspace';
import { applyStockOperation } from '../shared/mistStockOperations';
import { applyPlatformCommand } from '../shared/mistPlatform';
import { handleMcpMessage, type McpRepository } from './agentMcp';
import { MistApiError } from './errors';
import { erpReadKeys } from './repository';
import { assertCurrentMoqApproval } from '../moq/moqApprovalBasis';
import { assertOriginalQuantityDecision, requireProposedPlanMoq } from '../orderChanges/quantityPlanMoqGate';
import { readOrderMainWithdrawal } from '../orders/orderMainApprovalEvidence';
import { SYSTEM_AUDIT_ACTOR } from '../audit/routeAudit';
import { accountAccessRouter } from '../auth/accountAccess';
import { beginSupplierCommand } from '../procurement/supplierContractCommandReceipt';

const ctx: MistContext = {
  now: '2026-06-01T08:00:00.000Z',
  actorId: 'u-1',
  actorName: '合成测试员',
  id: (() => {
    let i = 0;
    return () => `id-cd2-${++i}`;
  })(),
  can: () => true,
  authority: { businessReviewerIds: ['u-reviewer'] },
};

describe('Wave CD2: multi-tenant ALS/blank guards, draft/sample/risk masking, calc oracle, quote/contact archive, readKeys, MOQ/audit, rate-limit & global lock', () => {
  it('CD2-01: rejects blank companyId/ALS with 403 before normalize and maps CompanyAccessError to 403 FORBIDDEN in orderLineWriteAccess', async () => {
    const activeUser = { id: 'u-1', status: 'active', deletedAt: null, roles: [] };
    const tx = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue(activeUser),
        findFirst: vi.fn().mockResolvedValue(activeUser),
      },
      company: {
        findUnique: vi.fn().mockResolvedValue({ id: 'co-a', status: 'active' }),
        findFirst: vi.fn().mockResolvedValue({ id: 'co-a', status: 'active' }),
      },
      companyMember: {
        findUnique: vi.fn().mockResolvedValue(null),
        findFirst: vi.fn().mockResolvedValue(null),
      },
    } as any;

    await expect(
      runWithCompanyContext('   ', () => currentOrderLineWriteActor(tx, { userId: 'u-1', companyId: 'co-a' } as any, 'update')),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    await expect(
      currentOrderLineWriteActor(tx, { userId: 'u-1', companyId: '   ' } as any, 'update'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    await expect(
      runWithCompanyContext('co-a', () => currentOrderLineWriteActor(tx, { userId: 'u-1', companyId: 'co-a' } as any, 'update')),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    await expect(
      runWithCompanyContext('   ', () => loadOrderQueryReadAccess(tx, { actor: { userId: 'u-1', companyId: 'co-a' } as any })),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    await expect(
      runWithCompanyContext('   ', () => lockAndValidateQuantityPlan(tx, 'ord-1', {}, { userId: 'u-1', companyId: 'co-a' } as any, 'order:change_request:create')),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    await expect(
      runWithCompanyContext('   ', () => assertFabricCurrentWrite(tx, 'dev-1', 'u-1', { userId: 'u-1', companyId: 'co-a' } as any)),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    await expect(
      runWithCompanyContext('   ', () => assertDevelopmentExpenseAccess(tx, { userId: 'u-1', companyId: 'co-a', permissions: ['products:read'], authorizationLoaded: true } as any, 'dev-1', 'read')),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    await expect(
      runWithCompanyContext('   ', () => assertDevelopmentFinanceRecipient(tx, 'dev-1', 'u-fin', { companyId: 'co-a' })),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
  });

  it('CD2-02: enforces blank & ALS mismatch fail-closed across claimApprovalFact, internalOrderFacts, quotationBusinessLeader, approvalCreateService & freshMistAuthority', async () => {
    const dispositionRow = { id: 'd1', claimCaseId: 'cc1', status: 'Draft', deletedAt: null, kind: 'Credit', amount: 100, currency: 'USD', quantity: null, returnDisposition: null, materialCode: null, unit: null };
    const claimCaseRow = { id: 'cc1', status: 'Open', deletedAt: null };
    const claimTx = {
      claimDisposition: { findUnique: vi.fn().mockResolvedValue(dispositionRow) },
      claimCase: { findUnique: vi.fn().mockResolvedValue(claimCaseRow) },
    } as any;
    const { buildClaimApprovalPayload } = await import('../claims/claimApprovalFact');
    const claimPayload = buildClaimApprovalPayload(dispositionRow, claimCaseRow);
    await expect(
      runWithCompanyContext('co-b', () => assertClaimDecisionAuthority(
        claimTx,
        { actionType: 'aftersales:claim-disposition', targetType: 'ClaimDisposition', targetId: 'd1', status: 'pending', requesterId: 'u-req', payload: claimPayload },
        { userId: 'u-boss' },
        'normal',
        { companyId: 'co-a' },
      )),
    ).rejects.toMatchObject({ code: 'CLAIM_LEADER_REQUIRED', statusCode: 403 });

    const superActor: any = { userId: 'u-sa', companyId: 'co-a', authorizationLoaded: true, roleIds: ['role_super_admin@co-a'] };
    expect(runWithCompanyContext('co-b', () => hasAllInternalBusinessTeams(superActor, 'co-a'))).toBe(false);
    expect(runWithCompanyContext('   ', () => hasAllInternalBusinessTeams(superActor, 'co-a'))).toBe(false);
    await expect(
      runWithCompanyContext('co-b', () => assertActorBusinessTeam({} as any, superActor, 'fabric', 'co-a')),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    await expect(
      runWithCompanyContext('co-b', () => resolveQuotationBusinessLeader({} as any, 'q1', { companyId: 'co-a' })),
    ).rejects.toMatchObject({ code: 'NO_REVIEWER_RESOLVED' });
    expect(
      await runWithCompanyContext('co-b', () => canSelfConfirmQuotation({} as any, { actionType: 'quotation:total_approve', targetType: 'Quotation', requesterId: 'u1', reviewerId: 'u1', targetId: 'q1', companyId: 'co-a' }, 'u1', { companyId: 'co-a' })),
    ).toBe(false);

    const approvalSvc = createApprovalCreateService({ prisma: {} as any, routingService: {} as any });
    await expect(
      runWithCompanyContext('co-b', () => approvalSvc.createBusinessApproval({
        requesterId: 'u-1',
        actionType: 'order:main_approval',
        targetType: 'Order',
        targetId: 'ord-1',
        companyId: 'co-a',
      })),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    await expect(
      runWithCompanyContext('co-b', () => approvalSvc.createBusinessApproval({
        requesterId: 'u-1',
        actionType: 'order:main_approval',
        targetType: 'Order',
        targetId: 'ord-1',
        companyId: '   ',
      })),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    await expect(
      runWithCompanyContext('   ', () => approvalSvc.createBusinessApproval({
        requesterId: 'u-1',
        actionType: 'order:main_approval',
        targetType: 'Order',
        targetId: 'ord-1',
      })),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    const authDb = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u-1', status: 'active', deletedAt: null, roles: [], metadata: {} }),
        findFirst: vi.fn().mockResolvedValue({ id: 'u-1', status: 'active', deletedAt: null, roles: [], metadata: {} }),
      },
      authSession: { findUnique: vi.fn().mockResolvedValue(null) },
    } as any;
    await expect(
      runWithCompanyContext('co-b', () => freshMistAuthority(authDb, { userId: 'u-1', companyId: 'co-a' } as any)),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
    await expect(
      freshMistAuthority(authDb, { userId: 'u-1', companyId: '   ' } as any),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
  });

  it('CD2-03: projectMistWorkspace masks drafts factories/stages and samples manualLinks/incoming/materialPlan on !suppliers:read and !relations:read while keeping products:read customer contract', () => {
    const state = createMistState(ctx);
    state.drafts = [{
      id: 'dr-1',
      updatedAt: '2026-06-01T00:00:00Z',
      values: {
        name: '草稿 A',
        customer: '保密客户名',
        factories: ['sup-1'],
        factory: '保密染厂',
        factoryId: 'sup-1',
        supplier: '保密供应商',
        supplierId: 'sup-1',
        stages: [{ name: '打样', factoryId: 'sup-1', factory: '保密染厂', supplierId: 'sup-2', supplier: '保密印染' }],
      } as any,
      fileIds: [],
    }];
    state.market.products = [{ id: 'prod-cd2', code: 'P-CD2', name: '样布产品', category: '面料', unit: '米', status: 'active' } as any];
    state.fulfillment.samples = [
      {
        id: 'smp-sup',
        code: 'SMP-1',
        name: '来样 1',
        category: '面料',
        form: '样布',
        unit: '米',
        quantity: 2,
        available: 2,
        location: 'A1',
        source: { kind: 'manual', description: '手工' },
        manualLinks: { productId: 'prod-cd2', customerId: 'c-1', supplierId: 'sup-1' },
        incoming: { providerKind: 'supplier', providerId: 'sup-1', providerName: '保密来样厂', contact: '13800000000', receivedAt: '2026-06-01' },
        materialPlan: [{ supplierId: 'sup-1', supplier: '保密辅料商', supplierName: '保密全称', factoryId: 'sup-2', factory: '保密工厂', factoryName: '保密厂全称' }],
        fileIds: [],
      } as any,
      {
        id: 'smp-cust',
        code: 'SMP-2',
        name: '客来样',
        category: '面料',
        form: '样布',
        unit: '米',
        quantity: 1,
        available: 1,
        location: 'A2',
        source: { kind: 'developmentIncoming', devId: 'dev-1', receiptId: 'r-1' },
        manualLinks: { customerId: 'c-1', supplierId: 'sup-1' },
        incoming: { providerKind: 'customer', providerName: '客户寄样人', contact: 'cust@example.com', receivedAt: '2026-06-01' },
        materialPlan: JSON.stringify([{ supplierId: 'sup-9', supplier: 'JSON供应商' }]),
        fileIds: [],
      } as any,
    ];

    const productsOnlyActor: any = { userId: 'u-prod', permissions: ['products:read'], authorizationLoaded: true, roles: [] };
    const projected = projectState(state, productsOnlyActor, () => createMistState(ctx)).state;
    const drVals: any = projected.drafts[0].values;
    expect(drVals.factories).toEqual([]);
    expect(drVals.factory).toBe('已隐藏');
    expect(drVals.factoryId).toBe('');
    expect(drVals.supplier).toBe('已隐藏');
    expect(drVals.supplierId).toBe('');
    expect(drVals.stages[0]).toMatchObject({ factoryId: '', factory: '已隐藏', supplierId: '', supplier: '已隐藏' });
    // products:read keeps customer-side draft/incoming per agentRead.complete & agentIncomingRead contract
    expect(drVals.customer).toBe('保密客户名');

    const smpSup: any = projected.fulfillment.samples.find(s => s.id === 'smp-sup');
    expect(smpSup.manualLinks).toEqual({ productId: 'prod-cd2' });
    expect(smpSup.incoming).toMatchObject({ providerId: '', providerName: '已隐藏', contact: '' });
    expect(smpSup.materialPlan[0]).toMatchObject({ supplierId: '', supplier: '已隐藏', supplierName: '已隐藏', factoryId: '', factory: '已隐藏', factoryName: '已隐藏' });

    const smpCust: any = projected.fulfillment.samples.find(s => s.id === 'smp-cust');
    expect(smpCust.manualLinks).toBeUndefined();
    expect(smpCust.incoming.providerName).toBe('客户寄样人');
    expect(JSON.parse(smpCust.materialPlan)[0]).toMatchObject({ supplierId: '', supplier: '已隐藏' });
  });

  it('CD2-04: shared isPureSupplierRisk filters supplier risks cleanly across all signal prefixes and projected masked relation sources', () => {
    const state = createMistState(ctx);
    state.market.relations = [
      { id: 'rel-pure-sup', name: '纯供应商', category: 'Supplier', customerId: '', supplierId: 'sup-1', status: 'active' } as any,
      { id: 'rel-dual', name: '双身份', category: 'Customer', customerId: 'c-1', supplierId: 'sup-1', status: 'active' } as any,
    ];
    const ids = collectPureSupplierRelationIds(state);
    expect(ids.has('rel-pure-sup')).toBe(true);
    expect(ids.has('rel-dual')).toBe(false);
    expect(isPureSupplierRisk({ source: { kind: 'supplier', id: 'sup-1', label: 'X' } }, ids)).toBe(true);
    expect(isPureSupplierRisk({ source: { kind: 'relation', id: 'rel-pure-sup', label: '纯供应商' } }, ids)).toBe(true);
    expect(isPureSupplierRisk({ source: { kind: 'relation', id: '', label: '已隐藏' } }, ids)).toBe(true);
    expect(isPureSupplierRisk({ signalKey: 'cert-expired:sup-1' }, ids)).toBe(true);
    expect(isPureSupplierRisk({ signalKey: 'supplier-blocked:sup-1' }, ids)).toBe(true);
    expect(isPureSupplierRisk({ source: { kind: 'relation', id: 'rel-dual', label: '双身份' } }, ids)).toBe(false);
  });

  it('CD2-05: bambook_fabric_cost_calc rejects selector.supplierName with 403 when caller lacks suppliers:read', async () => {
    const std = {
      id: 'std-cd2',
      supplierId: 'sup-cd2',
      supplierName: '保密染织厂 CD2',
      version: 1,
      active: true,
      effectiveFrom: '2026-01-01',
      orderTiers: [{ id: 't1', label: '标准', colorCondition: { maxColors: 2 }, minMeters: 100, processingAdjustment: 0, normalYieldFactor: 1.1 }],
      baseFeeMatrix: { primaryFiberThreshold: 50, primaryFiberKeys: ['fiber_a'], yarnCountTiers: [{ yarnCount: 20, highTierFee: 20, blendTierFee: 20 }] },
      weightRules: { baseMinGsm: 200, baseMaxGsm: 500, heavyTiers: [] },
      seriesAddons: [],
      specialBlendAddons: [],
      finishAddons: [],
      updatedAt: '2026-01-01T00:00:00Z',
      updatedBy: 'admin',
    };
    const mats = [{ id: 'm1', name: '主料', fiberKey: 'fiber_a', pricePerKg: 100, currency: 'CNY' as const, updatedAt: '2026-01-01T00:00:00Z', updatedBy: 'admin' }];
    const costOnlyActor: any = { userId: 'u-cost', permissions: ['pricing:read', 'sensitive:cost'], actorKind: 'agent', agentMode: 'read' };
    const repo = {
      getForAgent: vi.fn().mockResolvedValue({
        workspace: { id: 'ws-1', name: '租户', revision: 1, state: { platform: { fabricCostStandards: [std], fabricCostMaterials: mats } } },
        actor: costOnlyActor,
      }),
    } as unknown as McpRepository;

    const denied = await handleMcpMessage(
      repo,
      costOnlyActor,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'bambook_fabric_cost_calc',
          arguments: {
            workspaceId: 'ws-1',
            supplierName: '保密染织厂 CD2',
            meterWeightGsm: 300,
            yarnCount: 20,
            colorCount: 1,
            orderMeters: 200,
            compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
          },
        },
      },
      err => (err instanceof MistApiError ? `${err.status} ${err.message}` : String(err)),
    ) as any;
    expect(denied.result.isError).toBe(true);
    expect(denied.result.content[0].text).toContain('403');
  });

  it('CD2-06: mistMarket blocks archived/held customer on quotation.submit and archived supplier relation on market.contact.save while exempting delete/void', () => {
    const state = createMistState(ctx);
    state.customers = [{ id: 'c-1', code: 'C1', name: '客户 1', country: 'US', city: '', owner: '我', ownerId: 'u-1' } as any];
    state.market.suppliers = [{ id: 's-1', code: 'S1', name: '供应商 1', status: 'active', contacts: [{ id: 'ct-1', name: '旧联系人', role: '', email: '', phone: '', primary: false }] } as any];
    state.market.relations = [
      { id: 'rel-c1', name: '客户 1', category: 'Customer', customerId: 'c-1', supplierId: '', status: 'archived', contacts: [], aliases: [], fileIds: [] } as any,
      { id: 'rel-s1', name: '供应商 1', category: 'Supplier', customerId: '', supplierId: 's-1', status: 'archived', contacts: [], aliases: [], fileIds: [] } as any,
    ];
    state.market.quotations = [{
      id: 'q-1',
      code: 'QT-1',
      customerId: 'c-1',
      currency: 'USD',
      season: 'SS26',
      validUntil: '2026-12-31',
      deliveryTerms: 'FOB',
      paymentTerms: 'TT',
      status: 'Draft',
      lines: [{ id: 'ql-1', style: 'ST1', name: '面料', qty: '100', unit: '米', price: '10', amount: '1000', cost: '6' }],
      total: '1000',
      fileIds: [],
    } as any];

    expect(() => applyMistCommand(state, { type: 'market.quotation.submit', payload: { id: 'q-1' } }, ctx))
      .toThrow(/客户已停用/);

    // Hold customer (not archived) also blocked on submit, while void remains allowed
    state.market.relations[0].status = 'active';
    state.market.relations[0].hold = { kind: 'credit', reason: '超期冻结', at: '2026-06-01T00:00:00Z', actor: '风控' } as any;
    expect(() => applyMistCommand(state, { type: 'market.quotation.submit', payload: { id: 'q-1' } }, ctx))
      .toThrow(/冻结/);

    const voided = applyMistCommand(state, { type: 'market.quotation.void', payload: { id: 'q-1', reason: '取消作废' } }, ctx);
    expect(voided.state.market.quotations[0].status).toBe('Voided');

    expect(() => applyMistCommand(state, {
      type: 'market.contact.save',
      payload: { kind: 'supplier', parentId: 's-1', name: '新联系人', role: '经理', email: '', phone: '', primary: false },
    }, ctx)).toThrow(/已归档供应商关系档案/);

    // Delete remains strictly exempt on archived supplier
    const deleted = applyMistCommand(state, {
      type: 'market.contact.delete',
      payload: { kind: 'supplier', parentId: 's-1', id: 'ct-1' },
    }, ctx);
    expect(deleted.state.market.suppliers[0].contacts).toHaveLength(0);
  });

  it('CD2-07: erpReadKeys includes supplier relation keys/fallbacks for costing.save, contact.save, and development.saveDraft', () => {
    const state = createMistState(ctx);
    state.customers = [{ id: 'c-1', code: 'C1', name: '客户甲', country: 'US', city: '', owner: '我', ownerId: 'u-1' } as any];
    state.market.suppliers = [{ id: 's-1', code: 'S1', name: '染厂甲', status: 'active', contacts: [] } as any];
    state.market.relations = [{ id: 'rel-s1', name: '染厂甲', category: 'Supplier', customerId: '', supplierId: 's-1', status: 'active' } as any];

    const costingKeys = erpReadKeys(state, {
      type: 'market.quotation.costing.save',
      payload: { quotationId: 'q-1', input: { supplierId: 's-1' } },
    } as any);
    expect(costingKeys).toContainEqual(['k:market', 'k:relations', 'i:rel-s1']);

    const costingFallbackKeys = erpReadKeys(state, {
      type: 'market.quotation.costing.save',
      payload: { quotationId: 'q-1', input: { supplierId: 's-missing' } },
    } as any);
    expect(costingFallbackKeys).toContainEqual(['k:market', 'k:relations']);

    const contactFallbackKeys = erpReadKeys(state, {
      type: 'market.contact.save',
      payload: { kind: 'supplier', parentId: 's-missing' },
    } as any);
    expect(contactFallbackKeys).toContainEqual(['k:market', 'k:relations']);

    const draftKeys = erpReadKeys(state, {
      type: 'development.saveDraft',
      payload: {
        draftId: 'd-1',
        values: {
          customer: '客户甲',
          sourceProductId: 'prod-src-1',
          factories: ['s-1'],
          stages: [{ factoryId: 's-unlinked' }],
        },
      },
    } as any);
    expect(draftKeys).toContainEqual(['k:customers', 'i:c-1']);
    expect(draftKeys).toContainEqual(['k:market', 'k:products', 'i:prod-src-1']);
    expect(draftKeys).toContainEqual(['k:market', 'k:suppliers', 'i:s-1']);
    expect(draftKeys).toContainEqual(['k:market', 'k:relations', 'i:rel-s1']);
    expect(draftKeys).toContainEqual(['k:market', 'k:relations']);
  });

  it('CD2-08: MOQ & audit evidence enforce ALS/blank guards, trimmed unknownActorClaim, and findMany newest valid withdrawal selection', async () => {
    const moqTx = {
      order: { findUnique: vi.fn().mockResolvedValue({ id: 'o1', deletedAt: null, companyId: 'co-a', lines: [] }) },
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u1', status: 'active', deletedAt: null, userRoles: [] }),
        findFirst: vi.fn().mockResolvedValue({ id: 'u1', status: 'active', deletedAt: null, userRoles: [] }),
      },
    } as any;
    const { hashMoqBasis } = await import('../moq/moqApprovalBasis');
    const basis = { version: 1, lines: [] };
    const hash = hashMoqBasis(basis);
    await expect(
      runWithCompanyContext('co-b', () => assertCurrentMoqApproval(moqTx, {
        actionType: 'order:moq-exemption',
        targetType: 'Order',
        targetId: 'o1',
        requesterId: 'u1',
        companyId: 'co-a',
        payload: { moqBasisVersion: 1, moqBasis: basis, moqBasisHash: hash, contentFingerprint: hash },
      })),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    const decidedAt = new Date('2026-06-01T10:00:00.000Z');
    const { withQuantityApprovalFingerprint, requireProposedPlanMoq } = await import('../orderChanges/quantityPlanMoqGate');
    await expect(
      runWithCompanyContext('co-b', () => requireProposedPlanMoq({} as any, { id: 'cr-1', orderId: 'o1', requesterId: 'u1' }, { actor: { userId: 'u1', companyId: 'co-a' }, order: { id: 'o1', companyId: 'co-a' }, actual: [] }, {} as any)),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    await expect(
      requireProposedPlanMoq({} as any, { id: 'cr-1', orderId: 'o1', requesterId: 'u1' }, { actor: { userId: 'u1', companyId: '   ' }, order: { id: 'o1' }, actual: [] }, {} as any),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    const qtyPayload = withQuantityApprovalFingerprint({ changeType: 'quantity', lines: [{ id: 'l1', qty: 10 }] });
    await expect(assertOriginalQuantityDecision({
      auditLog: {
        findMany: vi.fn().mockResolvedValue([{
          actorId: SYSTEM_AUDIT_ACTOR,
          detail: {
            unknownActorClaim: '  u-rev  ',
            approvalDecisionFact: {
              schemaVersion: 1,
              status: 'approved',
              actionType: 'order:change_request:approve',
              targetType: 'OrderChangeRequest',
              targetId: 'cr-1',
              decisionActorId: 'u-rev',
              decidedAt: decidedAt.toISOString(),
              contentFingerprint: qtyPayload.contentFingerprint,
            },
          },
        }]),
      },
    }, {
      id: 'ap-1',
      status: 'approved',
      actionType: 'order:change_request:approve',
      targetType: 'OrderChangeRequest',
      targetId: 'cr-1',
      reviewerId: '  u-rev  ',
      decidedAt,
      payload: qtyPayload,
    })).resolves.toBeUndefined();

    // readOrderMainWithdrawal selects valid older row even when a malformed newer audit exists, and trims unknownActorClaim
    const withdrawal = await readOrderMainWithdrawal({
      auditLog: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'a-malformed-newer',
            actorId: 'u-other',
            createdAt: new Date('2026-06-02T00:00:00.000Z'),
            detail: { after: { withdrawnBy: 'wrong' } },
          },
          {
            id: 'a-valid-sys',
            actorId: SYSTEM_AUDIT_ACTOR,
            createdAt: new Date('2026-06-01T12:00:00.000Z'),
            detail: {
              unknownActorClaim: '  u-req  ',
              after: {
                withdrawnBy: 'u-req',
                reason: '更正条文',
                commandAck: { approvalId: 'ap-w1', actorId: 'u-req', status: 'cancelled' },
              },
            },
          },
        ]),
      },
    }, { id: 'ap-w1', status: 'cancelled' });
    expect(withdrawal).toMatchObject({ withdrawnBy: 'u-req', withdrawalReason: '更正条文' });
  });

  it('CD2-09: stock.transfer duplicate-warehouse conflict never evaporates stock; assistant.saveDraft preserves null platform & does not evict on cap failure', () => {
    const state = createMistState(ctx);
    state.fulfillment.warehouses = [
      { id: 'w1', code: 'W1', name: '上海仓', active: true } as any,
      { id: 'w2', code: 'W2', name: '上海仓', active: true } as any,
      { id: 'w3', code: 'W3', name: '宁波仓', active: true } as any,
    ];
    state.fulfillment.stock = [{
      id: 'st-1',
      orderId: 'o1',
      lineId: 'l1',
      name: '面料 A',
      unit: '米',
      quantity: 50,
      available: 50,
      warehouseId: 'w1',
      location: '上海仓 · A1',
      positions: [{ location: '上海仓 · A1', available: 50 }],
      createdAt: '2026-06-01T00:00:00Z',
    } as any];

    expect(() => applyStockOperation(state, {
      type: 'fulfillment.stock.transfer',
      payload: { stockId: 'st-1', quantity: 10, sourceLocation: '上海仓 · A1', toWarehouseId: 'w3', toLocation: 'N1', carrier: '顺丰', note: '调拨' },
    }, ctx)).toThrow(/重名冲突/);
    expect(state.fulfillment.stock[0].available).toBe(50);
    expect(state.fulfillment.stock[0].positions?.[0].available).toBe(50);

    // Null platform preserved when saveDraft fails before mutation
    const nullPlatformRoot: any = createMistState(ctx);
    nullPlatformRoot.platform = null;
    expect(() => applyPlatformCommand(nullPlatformRoot, {
      type: 'platform.assistant.saveDraft',
      payload: { title: '', content: '内容', orderId: '' },
    }, ctx)).toThrow();
    expect(nullPlatformRoot.platform).toBeNull();
  });

  it('CD2-10: accountAccess POST /complete 429 includes Retry-After + RATE_LIMITED; beginSupplierCommand locks global (actorId, requestKey) while fingerprinting companyId', async () => {
    const app = express();
    app.use(express.json());
    const dbMock = {
      userAccount: { findFirst: vi.fn().mockResolvedValue(null) },
    } as any;
    const router = accountAccessRouter(dbMock, {
      sendMail: vi.fn(async () => undefined),
      publicUrl: 'https://example.test',
      requestTimingFloorMs: 0,
    });
    app.use('/auth', router);
    let lastRes: any;
    for (let i = 0; i < 12; i++) {
      lastRes = await request(app).post('/auth/complete').send({
        kind: 'recovery',
        email: 'syn@example.com',
        token: 'tok-1',
        password: 'Password!123',
      });
      if (lastRes.status === 429) break;
    }
    expect(lastRes.status).toBe(429);
    expect(Number(lastRes.headers['retry-after'])).toBeGreaterThan(0);
    expect(lastRes.body).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    expect(lastRes.body.retryAfterSeconds).toBeGreaterThan(0);

    // beginSupplierCommand advisory lock key must NOT embed companyId while fingerprint MUST differ by companyId
    const queries: string[] = [];
    const makeSupUser = () => ({
      id: 'u-sup',
      status: 'active',
      deletedAt: null,
      roles: [
        {
          roleId: 'role_procurement@co-a',
          departmentId: null,
          role: {
            id: 'role_procurement@co-a',
            code: 'procurement',
            companyId: 'co-a',
            isSystem: true,
            permissions: [{ permission: { scope: 'procurement:write' } }, { permission: { scope: 'orders:read' } }],
          },
        },
        {
          roleId: 'role_procurement@co-b',
          departmentId: null,
          role: {
            id: 'role_procurement@co-b',
            code: 'procurement',
            companyId: 'co-b',
            isSystem: true,
            permissions: [{ permission: { scope: 'procurement:write' } }, { permission: { scope: 'orders:read' } }],
          },
        },
      ],
    });
    const supUser = makeSupUser();
    const mockTx: any = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue(supUser),
        findFirst: vi.fn().mockResolvedValue(supUser),
      },
      userPermissionOverrides: { findMany: vi.fn().mockResolvedValue([]) },
      department: { findMany: vi.fn().mockResolvedValue([]) },
      companyMember: {
        findFirst: vi.fn(async ({ where }: any) => ({
          id: `cm-${where?.companyId}`,
          companyId: where?.companyId,
          status: 'active',
          company: { id: where?.companyId, status: 'active' },
        })),
      },
      $queryRaw: vi.fn(async (sql: any) => {
        queries.push(JSON.stringify(sql?.values ?? sql));
        return [{ '?column?': 1 }];
      }),
    };
    const rA = await beginSupplierCommand(mockTx, {
      actor: { userId: 'u-sup', companyId: 'co-a', roles: [], permissions: ['procurement:write'] } as any,
      requestKey: 'rk-shared',
      operation: 'purchase.create',
      kind: 'purchase',
      targetId: null,
      input: { qty: 1 },
    });
    const rB = await beginSupplierCommand(mockTx, {
      actor: { userId: 'u-sup', companyId: 'co-b', roles: [], permissions: ['procurement:write'] } as any,
      requestKey: 'rk-shared',
      operation: 'purchase.create',
      kind: 'purchase',
      targetId: null,
      input: { qty: 1 },
    });
    expect(queries[0]).toContain('supplier-command:u-sup:rk-shared');
    expect(queries[0]).not.toContain('co-a');
    expect(queries[1]).toContain('supplier-command:u-sup:rk-shared');
    expect(queries[1]).not.toContain('co-b');
    expect(rA.fingerprint).not.toBe(rB.fingerprint);
  });
});
