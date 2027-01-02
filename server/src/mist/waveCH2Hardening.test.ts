import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { assertDevelopmentExpenseAccess, assertDevelopmentFinanceRecipient } from '../development/developmentExpenseAccess';
import { loadOrderQueryReadAccess } from '../orders/orderQueryReadAccess';
import { currentOrderLineWriteActor } from '../orders/orderLineWriteAccess';
import { lockAndValidateQuantityPlan } from '../orderChanges/orderLineQuantityPlan';
import { createClaimVisibility } from '../claims/claimVisibility';
import { freshSupplierActor } from '../procurement/supplierContractAccess';
import { buildDailyBriefFacts } from './dailyBrief';
import { claimSupplierFileIds, sensitiveOriginalFileIds } from './filePrivacy';
import { projectState } from './access';
import { readableCommand } from './agentAuditRead';
import { composeMail } from './mail/transport';
import { erpReadKeys, shipmentReadKeys } from './repository';
import { applyMistCommand, createMistState, mistCommandPermission, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyStockOperation } from '../shared/mistStockOperations';
import { readOrderMainRejection, readOrderMainWithdrawal } from '../orders/orderMainApprovalEvidence';
import { assertFabricCurrentWrite } from '../development/fabricBatchHistory';
import { SYSTEM_AUDIT_ACTOR } from '../audit/routeAudit';

function makeCtx(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 0;
  return {
    id: () => `ch2-${++seq}`,
    now: '2026-05-15T08:00:00.000Z',
    actorName: '测试经办',
    actorId: 'u-actor',
    can: () => true,
    ...overrides,
  };
}

function makeEmptyState(): MistState {
  return createMistState(makeCtx(), 'empty');
}

function makeActor(permissions: string[], userId = 'u-1'): any {
  return {
    userId,
    displayName: '测试员',
    roles: [],
    departmentIds: [],
    authorizationLoaded: true,
    permissions,
  };
}

describe('Wave CH2 后端 0-DDL 深度加固回归 (CH2-01..CH2-10)', () => {
  it('CH2-01: 6 个核心权限/数据守卫对 ALS=null 与显式 companyId=null 严格 fail-closed', async () => {
    const fakeTx: any = {
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u1', status: 'active', deletedAt: null, roles: [], permissions: [] }),
        findFirst: vi.fn().mockResolvedValue({ id: 'u1', displayName: '测试', status: 'active', deletedAt: null }),
      },
    };
    const priorNull: any = { userId: 'u1', companyId: null, permissions: ['products:read', 'orders:read', 'orders:write', 'procurement:read', 'aftersales:read'], authorizationLoaded: true };
    const priorValid: any = { userId: 'u1', permissions: ['products:read', 'orders:read', 'orders:write', 'procurement:read', 'aftersales:read'], authorizationLoaded: true };

    // 1. developmentExpenseAccess
    await expect(assertDevelopmentExpenseAccess(fakeTx, priorNull, 'case-1', 'read')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(runWithCompanyContext(null, () => assertDevelopmentExpenseAccess(fakeTx, priorValid, 'case-1', 'read'))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(assertDevelopmentFinanceRecipient(fakeTx, 'case-1', 'u1', { companyId: null })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(runWithCompanyContext(null, () => assertDevelopmentFinanceRecipient(fakeTx, 'case-1', 'u1'))).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // 2. orderQueryReadAccess
    await expect(loadOrderQueryReadAccess(fakeTx, { actor: priorNull })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(runWithCompanyContext(null, () => loadOrderQueryReadAccess(fakeTx, { actor: priorValid }))).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // 3. orderLineWriteAccess
    await expect(currentOrderLineWriteActor(fakeTx, priorNull, 'update')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(runWithCompanyContext(null, () => currentOrderLineWriteActor(fakeTx, priorValid, 'update'))).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // 4. orderLineQuantityPlan
    await expect(lockAndValidateQuantityPlan(fakeTx, 'o1', {}, priorNull, 'order:change_request:create')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(runWithCompanyContext(null, () => lockAndValidateQuantityPlan(fakeTx, 'o1', {}, priorValid, 'order:change_request:create'))).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // 5. claimVisibility
    const visNull = createClaimVisibility(fakeTx, priorNull);
    await expect(visNull.caseScopeWhere()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const visCtxNull = createClaimVisibility(fakeTx, priorValid);
    await expect(runWithCompanyContext(null, () => visCtxNull.caseScopeWhere())).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // 6. supplierContractAccess (空白 companyId 与跨公司失配以 403 拒绝；ALS=null 且无 companyId 时透传 null 至 validateCompanySession，在多租户库返回 401 COMPANY_SELECTION_REQUIRED)
    await expect(freshSupplierActor(fakeTx, { ...priorValid, companyId: '   ' }, 'read')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const multiTenantTx: any = {
      userAccount: { findFirst: vi.fn().mockResolvedValue({ id: 'u1', status: 'active', deletedAt: null, roles: [] }) },
      companyMember: { findFirst: vi.fn().mockResolvedValue({ userId: 'u1', companyId: 'co-a', status: 'active' }) },
    };
    await expect(runWithCompanyContext(null, () => freshSupplierActor(multiTenantTx, priorValid, 'read'))).rejects.toMatchObject({ code: 'COMPANY_SELECTION_REQUIRED', statusCode: 401 });
    await expect(runWithCompanyContext('co-a', () => freshSupplierActor(fakeTx, priorNull, 'read'))).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // A-5: fabricBatchHistory.assertFabricCurrentWrite 前置短路拒绝 null companyId，不打 DB
    const noDbTx: any = { userAccount: { findFirst: vi.fn() } };
    await expect(assertFabricCurrentWrite(noDbTx, 'case-1', 'u1', priorNull)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(runWithCompanyContext(null, () => assertFabricCurrentWrite(noDbTx, 'case-1', 'u1', priorValid))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(noDbTx.userAccount.findFirst).not.toHaveBeenCalled();
  });

  it('CH2-02: dailyBrief 使用投影前 extraHiddenNames 脱敏邮件/逾期任务/在途开发，并按 source.kind 过滤客户风险', () => {
    const state = makeEmptyState();
    // 模拟投影后 customers/suppliers 已被裁剪为 []
    state.customers = [];
    state.market.suppliers = [];
    state.platform.risks = [
      { id: 'r-cust', title: '秘密客户甲 信用告警', basis: '超限', level: 'critical', state: 'Open', owner: '测试员', source: { kind: 'customer', id: 'c1' }, createdAt: '2026-05-01T00:00:00Z', updatedAt: '2026-05-01T00:00:00Z' } as any,
      { id: 'r-ord', title: '秘密客户甲 订单交期风险', basis: '延期', level: 'warning', state: 'Open', owner: '测试员', source: { kind: 'order', id: 'o1' }, createdAt: '2026-05-01T00:00:00Z', updatedAt: '2026-05-01T00:00:00Z' } as any,
    ];
    state.email = {
      accounts: [{ id: 'acc-1', kind: 'shared', ownerId: 'u-1', email: 'sales@example.test', connection: 'imap' } as any],
      messages: [{ id: 'm-1', accountId: 'acc-1', folder: 'inbox', read: false, subject: '来自 秘密客户甲 的急件', from: { name: '秘密客户甲', address: 'c@example.test' }, at: '2026-05-14T00:00:00Z' } as any],
      sends: [],
      drafts: [],
    } as any;
    state.tasks = [
      { id: 't-1', kind: 'personal', title: '跟进 秘密工厂乙 样品进度', due: '2026-05-10', done: false, assigneeIds: ['u-1'], target: { view: 'cockpit' } } as any,
    ];
    state.devs = [
      { id: 'd-1', code: 'DEV-01', name: '秘密客户甲 定制羊绒外套', stage: 1 } as any,
    ];
    state.productions = [
      { id: 'pr-1', code: '秘密客户甲 逾期批次', name: '秘密工厂乙 针织', orderId: 'o1', lineId: 'l1', factory: '秘密工厂乙', due: '2026-05-10', col: 'making' } as any,
    ];

    const actor = makeActor(['risk:read', 'emails:read', 'products:read', 'orders:read', 'production:read'], 'u-1');
    const facts = buildDailyBriefFacts(
      { id: 'ws-1', name: '测试公司', revision: 1, state } as any,
      actor,
      '2026-05-15',
      'zh-CN',
      { extraHiddenNames: ['秘密客户甲', '秘密工厂乙'] },
    );
    const json = JSON.stringify(facts);
    expect(json).not.toContain('秘密客户甲');
    expect(json).not.toContain('秘密工厂乙');
    // r-cust 客户风险应被过滤，仅保留 r-ord
    const riskItem = facts.facts.find(i => i.category === 'risks');
    expect(riskItem?.target?.id).toBe('r-ord');
  });

  it('CH2-03: filePrivacy 与 access.projectState 在无 suppliers:read 时隔离索赔返修/通知附件与位置/参考号', () => {
    const state = makeEmptyState();
    state.market.suppliers = [{ id: 'sup-1', code: 'S1', name: '测试保密染厂', type: '染厂', country: 'CN', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any];
    state.platform.claims = [{
      id: 'cl-1',
      code: 'CL-1',
      coordination: {
        notices: [{ id: 'n-1', factoryChannel: '测试保密染厂', fileIds: ['f-notice-1'] }],
        recoveries: [{ id: 'rec-1', supplierId: 'sup-1', supplierName: '测试保密染厂', fileIds: ['f-rec-1'], settlements: [{ id: 'st-1', fileIds: ['f-settle-1'] }] }],
      },
    } as any];
    state.platform.claimGoods = [{
      id: 'cg-1',
      claimId: 'cl-1',
      repairDispatches: [{
        id: 'rd-1',
        supplierId: 'sup-1',
        supplierName: '测试保密染厂',
        originWarehouseName: '测试保密染厂 主仓',
        originLocation: '测试保密染厂 1号位',
        location: '测试保密染厂 二号车间',
        reference: '测试保密染厂 返修单01',
        fileIds: ['f-disp-1'],
        returned: {
          location: '测试保密染厂 回交口',
          reference: '测试保密染厂 回单02',
          fileIds: ['f-ret-1'],
        },
      }],
      repairs: [{
        id: 'rp-1',
        supplierId: 'sup-1',
        supplierName: '测试保密染厂',
        fileIds: ['f-rep-1'],
        qc: { basis: '测试保密染厂复检', fileIds: ['f-rep-qc-1'] },
      }],
    } as any];

    const supFiles = claimSupplierFileIds(state);
    expect([...supFiles].sort()).toEqual(['f-disp-1', 'f-notice-1', 'f-rec-1', 'f-rep-1', 'f-ret-1', 'f-settle-1']);
    const sensitiveAll = sensitiveOriginalFileIds(state);
    for (const fid of supFiles) expect(sensitiveAll.has(fid)).toBe(true);

    const projected = projectState(state, makeActor(['aftersales:read', 'inventory:read']), makeEmptyState, 'member').state;
    const coord = projected.platform.claims[0].coordination!;
    expect((coord.notices[0] as any).fileIds).toEqual([]);
    expect((coord.recoveries[0] as any).fileIds).toEqual([]);
    expect((coord.recoveries[0].settlements![0] as any).fileIds).toEqual([]);
    const cg = projected.platform.claimGoods[0];
    expect(cg.repairDispatches![0].fileIds).toEqual([]);
    expect((cg.repairDispatches![0] as any).originWarehouseName).not.toContain('测试保密染厂');
    expect((cg.repairDispatches![0] as any).originLocation).not.toContain('测试保密染厂');
    expect((cg.repairDispatches![0] as any).location).not.toContain('测试保密染厂');
    expect((cg.repairDispatches![0] as any).reference).not.toContain('测试保密染厂');
    expect(cg.repairDispatches![0].returned?.fileIds).toEqual([]);
    expect((cg.repairDispatches![0].returned as any).location).not.toContain('测试保密染厂');
    expect(cg.repairs![0].fileIds).toEqual([]);
    expect((cg.repairs![0].qc as any).fileIds).toEqual(['f-rep-qc-1']);
  });

  it('CH2-04: 4 个审计证据文件全面拒止 SYSTEM_AUDIT_ACTOR（含 readOrderMainRejection 与 readOrderMainWithdrawal）', async () => {
    const fakeTx: any = {
      auditLog: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'aud-1',
            actorId: SYSTEM_AUDIT_ACTOR,
            createdAt: new Date('2026-05-10T00:00:00Z'),
            detail: {
              unknownActorClaim: SYSTEM_AUDIT_ACTOR,
              after: {
                rejectionReason: '伪造退回',
                withdrawnBy: SYSTEM_AUDIT_ACTOR,
                commandAck: { approvalId: 'ap-1', actorId: SYSTEM_AUDIT_ACTOR, status: 'cancelled' },
              },
            },
          },
        ]),
      },
    };
    const rej = await readOrderMainRejection(fakeTx, { id: 'ap-1', status: 'rejected', reviewerId: SYSTEM_AUDIT_ACTOR });
    expect(rej).toEqual({ rejectionReason: null, requestedChanges: null });

    const wd = await readOrderMainWithdrawal(fakeTx, { id: 'ap-1', status: 'cancelled' });
    expect(wd).toEqual({ withdrawnBy: null, withdrawnAt: null, withdrawalReason: null });

    for (const rel of [
      '../development/developmentVersionGate.ts',
      '../development/fabricBatchHistory.ts',
      '../orders/orderMainApprovalService.ts',
      '../orders/orderMainApprovalEvidence.ts',
    ]) {
      const content = fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
      expect(content).toMatch(/===\s*SYSTEM_AUDIT_ACTOR/);
    }
  });

  it('CH2-05 & CH2-06: mistFulfillment/mistMarket 预变异原子性与已取消订单/已归档供应商关系前置阻断', () => {
    const state = makeEmptyState();
    state.orders = [
      { id: 'o-open', code: 'SO-OPEN', customerId: 'c1', customer: '客户', type: 'garment', currency: 'USD', amount: 100, due: '2026-06-01', owner: '测试员', ownerId: 'u-actor', state: '执行中' } as any,
      { id: 'o-cancel', code: 'SO-CAN', customerId: 'c1', customer: '客户', type: 'garment', currency: 'USD', amount: 100, due: '2026-06-01', owner: '测试员', ownerId: 'u-actor', state: '已取消', governance: { status: 'cancelled', contract: { kind: 'external', quantityBasis: 'total', quantityBasisNote: '总件数' } } } as any,
    ];
    state.productions = [
      { id: 'p-open', code: 'PR-1', orderId: 'o-open', lineId: 'l1', name: '款1', factory: '甲厂', qty: 10, due: '2026-06-01', pct: 0, col: 'making' } as any,
      { id: 'p-cancel', code: 'PR-2', orderId: 'o-cancel', lineId: 'l2', name: '款2', factory: '甲厂', qty: 10, due: '2026-06-01', pct: 0, col: 'making' } as any,
    ];
    state.fulfillment.productionFacts = [
      { productionId: 'p-open', sizes: [], release: { at: '2026-05-01T00:00:00Z', actor: 'u' }, revision: 1 } as any,
      { productionId: 'p-cancel', sizes: [], release: { at: '2026-05-01T00:00:00Z', actor: 'u' }, revision: 1 } as any,
    ];

    // CH2-05: fulfillment.qc.patrol 缺 purpose 抛错且不得提前向 qcTasks push
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.qc.patrol',
      payload: { productionId: 'p-open', location: '车间', contact: '张工', due: '2026-05-20', purpose: '' },
    } as any, makeCtx())).toThrow(/巡检目的/);
    expect(state.fulfillment.qcTasks).toHaveLength(0);

    // CH2-06: 已取消订单阻断 qc.patrol 与 shipments.sourceTerms
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.qc.patrol',
      payload: { productionId: 'p-cancel', location: '车间', contact: '张工', due: '2026-05-20', purpose: '例行巡检' },
    } as any, makeCtx())).toThrow(/取消|作废/);
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.shipments.sourceTerms',
      payload: { orderId: 'o-cancel', consignee: '收货方', partialAllowed: true, mode: 'sea', confirmedAt: '2026-05-10', evidence: '合同' },
    } as any, makeCtx())).toThrow(/取消|作废/);

    // CH2-06: market.relation.linkSupplier 阻断已归档客户关系档案与已停用供应商（保留 mistRelationIdentity 归档独立供方关系并入活跃客户的拆分还原契约）
    state.customers = [{ id: 'c1', code: 'C1', name: '客户1', country: 'US', city: 'NY', currency: 'USD', creditLimit: 0, status: 'active' } as any];
    state.market.suppliers = [{ id: 'sup-1', code: 'S1', name: '甲厂', type: '面料厂', country: 'CN', defaultCurrency: 'CNY', status: 'blocked', contacts: [] } as any];
    state.market.relations = [
      { id: 'rel-c1', category: 'Customer', customerId: 'c1', supplierId: '', name: '客户1', country: 'US', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: '2026-05-01', updatedAt: '2026-05-01' } as any,
    ];
    expect(() => applyMistCommand(state, {
      type: 'market.relation.linkSupplier',
      payload: { id: 'rel-c1', supplierId: 'sup-1' },
    } as any, makeCtx())).toThrow(/停用/);
  });

  it('CH2-07: JSONB 数组上限 (f.stock/reversedCompletions/postReceiptRejections/returns/shipmentLinkHistory/recoveryHistory/factoryHandoverHistory/returnHistory) 且保留豁免', () => {
    const state = makeEmptyState();
    state.orders = [{ id: 'o1', code: 'SO-1', customerId: 'c1', customer: '客户', type: 'fabric', currency: 'USD', amount: 100, due: '2026-06-01', owner: 'u', ownerId: 'u-actor', state: '执行中' } as any];
    state.orderLines = [{ id: 'l1', orderId: 'o1', style: 'ST1', name: '布', qty: 100, unit: '米', price: 1 } as any];
    // 1. f.stock >= 20000 阻断 receiveOther，但不阻断已有批次 reserve
    state.fulfillment.stock = Array.from({ length: 20000 }, (_, i) => ({
      id: `st-${i}`,
      orderId: 'o1',
      lineId: 'l1',
      name: '布',
      unit: '米',
      quantity: 10,
      available: 10,
      location: 'A1',
      positions: [{ location: 'A1', available: 10 }],
      owner: '公司',
      createdAt: '2026-05-01',
    })) as any;
    expect(() => applyStockOperation(state, {
      type: 'fulfillment.stock.receiveOther',
      payload: { orderId: 'o1', lineId: 'l1', reason: 'leftover', source: '来源', evidence: '依据', name: '布', quantity: 5, unit: '米', location: 'A1' },
    } as any, makeCtx())).toThrow(/20000/);
    expect(() => applyStockOperation(state, {
      type: 'fulfillment.stock.reserve',
      payload: { stockId: 'st-0', orderId: 'o1', lineId: 'l1', quantity: 2, purpose: '备料' },
    } as any, makeCtx())).not.toThrow();

    // 2. reversedCompletions >= 100 阻断 complete
    state.fulfillment.stock = [];
    state.orders[0].season = 'SS26';
    const sampleGate = { pioneerRequired: false, headSampleRequired: false, note: '老品免样' };
    (state.orderLines[0] as any).img = '';
    (state.orderLines[0] as any).sampleGate = sampleGate;
    const approvedContract = { kind: 'external', paymentMethod: 'TT', depositPercent: 0, quantityBasis: 'total', quantityBasisNote: '总米数' };
    state.orders[0].governance = {
      status: 'approved',
      contract: approvedContract,
      approvedSnapshot: {
        orderId: 'o1',
        code: 'SO-1',
        type: 'fabric',
        customerId: 'c1',
        customer: '客户',
        season: 'SS26',
        currency: 'USD',
        due: '2026-06-01',
        contract: approvedContract,
        lines: [{ id: 'l1', name: '布', style: 'ST1', img: '', qty: 100, unit: '米', price: 1, sampleGate }],
      },
    } as any;
    state.productions = [{ id: 'p1', code: 'PR-1', orderId: 'o1', lineId: 'l1', name: '布', factory: '甲厂', qty: 100, due: '2026-06-01', pct: 0, col: 'making' } as any];
    state.fulfillment.productionFacts = [{
      productionId: 'p1',
      sizes: [],
      release: { at: '2026-05-01T00:00:00Z', actor: 'u' },
      reversedCompletions: Array.from({ length: 100 }, () => ({ id: 'rc' })),
      revision: 1,
    } as any];
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.production.complete',
      payload: { productionId: 'p1', quantity: 100, date: '2026-05-10', evidence: '完工单' },
    } as any, makeCtx())).toThrow(/100/);

    // A-2: fulfillment.shipments.return 达到 100 次历史仍豁免退回（不死锁），上限挂在 shipments.save 重提
    state.fulfillment.shipments = [{
      id: 'sh-1',
      code: 'SHP-1',
      customerId: 'c1',
      customer: '客户',
      domain: 'fabric',
      consignee: '收货方',
      mode: 'sea',
      portOfLoading: 'SH',
      portOfDischarge: 'NY',
      incoterm: 'FOB',
      plannedDate: '2026-05-20',
      booking: '',
      lines: [{ orderId: 'o1', lineId: 'l1', quantity: 10 }],
      note: '',
      fileIds: [],
      state: 'preparing',
      handoff: { at: '2026-05-01T00:00:00Z', actor: 'u', scope: true, terms: true, payment: true },
      returnHistory: Array.from({ length: 100 }, () => ({ at: '2026-05-01T00:00:00Z', actor: 'u', reason: 'r' })),
      requestedBy: 'u',
      requesterId: 'u-actor',
      createdAt: '2026-05-01T00:00:00Z',
    } as any];
    const retRes = applyMistCommand(state, {
      type: 'fulfillment.shipments.return',
      payload: { id: 'sh-1', reason: '资料有误需退回' },
    } as any, makeCtx());
    expect(retRes.state.fulfillment.shipments[0].returned?.reason).toBe('资料有误需退回');
    expect(retRes.state.fulfillment.shipments[0].returnHistory?.length).toBe(101);
  });

  it('CH2-08: erpReadKeys 与 shipmentReadKeys 覆盖 production.complete QC、sourceTerms shipments、claim 同源索赔与 writeoff 关联键', () => {
    const state = makeEmptyState();
    state.productions = [{ id: 'p1', orderId: 'o1', lineId: 'l1', sourcePurchaseId: 'po1' } as any];
    state.fulfillment.qcTasks = [{ id: 'qc-1', kind: 'production', source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1', productionId: 'p1' } } as any];
    const compKeys = erpReadKeys(state, { type: 'fulfillment.production.complete', payload: { productionId: 'p1' } } as any);
    expect(compKeys).toContainEqual(['k:fulfillment', 'k:qcTasks', 'i:qc-1']);

    const termsKeys = shipmentReadKeys(state, { type: 'fulfillment.shipments.sourceTerms', payload: { orderId: 'o1' } } as any);
    expect(termsKeys).toContainEqual(['k:fulfillment', 'k:shipments']);

    state.platform.claims = [
      { id: 'cl-1', orderId: 'o1', invoiceId: 'inv-1', dispositions: [{ id: 'disp-1' }] } as any,
      { id: 'cl-2', orderId: 'o1', invoiceId: 'inv-1', dispositions: [] } as any,
    ];
    const claimKeys = erpReadKeys(state, { type: 'platform.claim.execute', payload: { id: 'disp-1' } } as any);
    expect(claimKeys).toContainEqual(['k:platform', 'k:claims', 'i:cl-2']);
    expect(claimKeys).toContainEqual(['k:platform', 'k:credits']);

    state.invoices = [{ id: 'inv-1', orderId: 'o1' } as any];
    state.orderFunding = { assignments: [{ id: 'asg-1', orderId: 'o1' } as any] } as any;
    const woKeys = erpReadKeys(state, { type: 'finance.receivable.writeoff', payload: { invoiceId: 'inv-1' } } as any);
    expect(woKeys).toContainEqual(['k:platform', 'k:claims', 'i:cl-1']);
    expect(woKeys).toContainEqual(['k:orderFunding', 'k:assignments', 'i:asg-1']);
  });

  it('CH2-09: agentAuditRead 补齐 account.assign/opening.payable/供应商索赔仓门禁 & mail transport 阻断 U+2028/引号/冒号/括号注入', async () => {
    const perm = (c: any) => mistCommandPermission(c);
    expect(readableCommand({ type: 'finance.account.assign', payload: {} } as any, makeActor(['vouchers:write']), perm)).toBe(false);
    expect(readableCommand({ type: 'finance.account.assign', payload: {} } as any, makeActor(['vouchers:write', 'invoices:read']), perm)).toBe(true);
    expect(readableCommand({ type: 'opening.payable.import', payload: {} } as any, makeActor(['invoices:read', 'vouchers:read']), perm)).toBe(false);
    expect(readableCommand({ type: 'opening.payable.import', payload: {} } as any, makeActor(['invoices:read', 'vouchers:read', 'suppliers:read']), perm)).toBe(true);
    expect(readableCommand({ type: 'fulfillment.claimInventory.warehouse.save', payload: { custodian: 'supplier' } } as any, makeActor(['inventory:read']), perm)).toBe(false);
    expect(readableCommand({ type: 'fulfillment.claimInventory.warehouse.save', payload: { custodian: 'supplier' } } as any, makeActor(['inventory:read', 'suppliers:read']), perm)).toBe(true);
    expect(readableCommand({ type: 'fulfillment.claimInventory.warehouse.save', payload: { kind: 'supplier', supplierId: 's1' } } as any, makeActor(['inventory:read']), perm)).toBe(false);
    expect(readableCommand({ type: 'fulfillment.claimInventory.warehouse.save', payload: { kind: 'supplier', supplierId: 's1' } } as any, makeActor(['inventory:read', 'suppliers:read']), perm)).toBe(true);

    // mail transport 防注入
    await expect(composeMail({
      from: { name: 'A', address: 'user(comment)@example.test' },
      to: ['to@example.test'],
      cc: [],
      subject: 'ok',
      text: 'hi',
      messageId: '<m1@example.test>',
      date: new Date('2026-05-15T00:00:00Z'),
      attachments: [],
    })).rejects.toThrow(/Invalid From address/);

    const raw = (await composeMail({
      from: { name: 'A\u2028B', address: 'from@example.test' },
      to: ['to@example.test'],
      cc: [],
      subject: 'Line1\u2029Line2',
      text: 'body',
      messageId: '<m2@example.test>',
      date: new Date('2026-05-15T00:00:00Z'),
      attachments: [],
    })).toString('utf8');
    expect(raw).not.toContain('\u2028');
    expect(raw).not.toContain('\u2029');
  });

  it('CH2-10: CRM/主单审批/MOQ/索赔/knowledge-acl 有界 findMany 与 deletedAt:null 守卫', () => {
    const crmSrc = fs.readFileSync(path.resolve(__dirname, '../crm/crmService.ts'), 'utf8');
    expect(crmSrc).toContain('where: { id: { in: chunk }, isOrganization: false, deletedAt: null }');
    expect(crmSrc).toContain('const PIPELINE_SCAN_CAP = 5000;');
    expect(crmSrc).toContain("orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: PIPELINE_SCAN_CAP + 1");

    const adminSrc = fs.readFileSync(path.resolve(__dirname, '../admin/route.ts'), 'utf8');
    expect(adminSrc).toContain('where: { document: { deletedAt: null } }');
    expect(adminSrc).toContain('document: { select: { title: true } }');

    for (const rel of [
      '../orders/orderMainApprovalService.ts',
      '../claims/claimApprovalFact.ts',
    ]) {
      const src = fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
      expect(src).toMatch(/take:\s*20[01]/);
    }
    expect(fs.readFileSync(path.resolve(__dirname, '../moq/moqApprovalBasis.ts'), 'utf8')).toContain('take: MOQ_APPROVAL_CAP + 1');
    expect(fs.readFileSync(path.resolve(__dirname, '../moq/moqValidationService.ts'), 'utf8')).toContain('take: MOQ_PENDING_CAP + 1');
  });
});
