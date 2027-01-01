import { describe, expect, it, vi } from 'vitest';
import type { TokenPayload } from '../auth/service';
import { createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { createTeamShareService } from '../teams/teamShareService';
import { applyPayablesCommand } from '../shared/mistPayables';
import {
  collectPureCustomerRelationIds,
  isPureCustomerRisk,
  isPureSupplierRisk,
  maskCommandOutputResult,
  maskSensitiveCommandInput,
  projectReviewTask,
  projectState,
} from './access';
import { agentGet, agentQuery } from './agentRead';
import { moqActorHasScope } from '../moq/moqConfigService';
import { readableCommand } from './agentAuditRead';
import { erpReadKeys } from './repository';
import { issueWarehouseShipment, replaceWarehouseShipmentReservations } from '../shared/mistStockOperations';
import { applyRfqCommand } from '../shared/mistSourcing';
import { applySampleRequestCommand } from '../shared/mistSampleRequests';
import { applyLcCommand } from '../shared/mistLetterOfCredit';
import { createClaimVisibility } from '../claims/claimVisibility';
import { createExceptionService } from '../exceptions/exceptionService';
import { runWithCompanyContext } from '../auth/requestCompanyContext';

let seq = 0;
const makeCtx = (actorId = 'u-1', actorName = '测试员'): MistContext => ({
  id: () => `ci2-${++seq}`,
  now: '2026-06-15T04:00:00Z',
  actorId,
  actorName,
});

function baseActor(overrides: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: 'u-1',
    username: 'tester',
    roles: ['sales'],
    roleIds: ['role-sales'],
    departmentIds: ['d-1'],
    permissions: ['orders:read', 'risk:read', 'inventory:read', 'aftersales:read', 'relations:read', 'suppliers:read'],
    authorizationLoaded: true,
    companyId: 'co-1',
    ...overrides,
  };
}

function makeBaseState(): MistState {
  const s = createMistState(makeCtx(), 'empty');
  s.customers = [
    { id: 'c1', code: 'C-01', name: '示例私密客户甲', country: 'US', city: 'NY', currency: 'USD', creditLimit: 10000, status: 'active' } as any,
  ];
  s.market.suppliers = [
    { id: 's1', code: 'S-01', name: '示例私密工厂乙', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
  ];
  s.market.relations = [
    { id: 'rel-cust', name: '示例私密客户甲', category: 'Customer', customerId: 'c1', status: 'active', aliases: ['私密甲简称'] } as any,
    { id: 'rel-sup', name: '示例私密工厂乙', category: 'Supplier', supplierId: 's1', status: 'active', aliases: ['私密乙简称'] } as any,
  ];
  return s;
}

describe('Wave CI2 后端 0-DDL 权限隔离、事务原子性、上限豁免与查询边界回归 (CI2-01..CI2-10)', () => {
  it('CI2-01: teamShareService hasManagerRole 拦截 platformOnly/permissionCeiling/authorizationLoaded/跨租户@companyId 后缀并保留单租户契约', async () => {
    const teamUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma: any = {
      team: {
        findUnique: vi.fn().mockResolvedValue({ id: 't1', deletedAt: null, status: 'active', updatedAt: new Date(), department: { companyId: 'co-1' } }),
        findFirst: vi.fn().mockResolvedValue({ id: 't1', deletedAt: null, status: 'active', updatedAt: new Date(), department: { companyId: 'co-1' } }),
        updateMany: teamUpdateMany,
      },
      teamMember: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
      teamDataGrant: { findMany: vi.fn().mockResolvedValue([]), updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };
    const svc = createTeamShareService(prisma);

    // 1. platformOnly 必须拒绝
    const rPlatform = await svc.dissolveTeam({ userId: 'u-p', roles: ['admin'], roleIds: ['role-admin'], permissions: ['*'], platformOnly: true } as any, 't1');
    expect(rPlatform.ok).toBe(false);
    expect(rPlatform.error?.code).toBe('FORBIDDEN');

    // 2. permissionCeiling 收敛时禁止 legacy/roleId 越权
    const rCeiling = await svc.dissolveTeam({ userId: 'u-c', companyId: 'co-1', roles: ['admin'], roleIds: ['role-admin'], permissions: ['*'], permissionCeiling: ['orders:read'] } as any, 't1');
    expect(rCeiling.ok).toBe(false);
    expect(rCeiling.error?.code).toBe('FORBIDDEN');

    // 3. authorizationLoaded=true 时以已加载权限集为准，不回退 legacy/roleIds
    const rLoaded = await svc.dissolveTeam({ userId: 'u-l', companyId: 'co-1', roles: ['admin'], roleIds: ['role-sales-manager@co-1'], permissions: ['relations:read'], authorizationLoaded: true } as any, 't1');
    expect(rLoaded.ok).toBe(false);
    expect(rLoaded.error?.code).toBe('FORBIDDEN');

    // 4. 跨租户 @companyId 角色后缀不可用于其他公司
    const rCross = await svc.dissolveTeam({ userId: 'u-x', companyId: 'co-2', roles: [], roleIds: ['role-sales-manager@co-1'], permissions: [] } as any, 't1');
    expect(rCross.ok).toBe(false);
    expect(rCross.error?.code).toBe('FORBIDDEN');

    // 5. 显式 companyId: null 必须拒绝
    const rNull = await svc.dissolveTeam({ userId: 'u-n', companyId: null, roles: ['admin'], roleIds: ['role-admin'], permissions: ['*'] } as any, 't1');
    expect(rNull.ok).toBe(false);
    expect(rNull.error?.code).toBe('FORBIDDEN');

    // 6. 单租户兼容契约（companyId undefined + @co-1 角色）继续成立
    const rSingle = await svc.dissolveTeam({ userId: 'u-s', roles: [], roleIds: ['role-sales-manager@co-1'], permissions: [] } as any, 't1');
    expect(rSingle.ok).toBe(true);
  });

  it('CI2-02: mistPayables.settlement.reverse 与 payment.backfill 在校验/分配失败时零脏写回滚', () => {
    const state = makeBaseState();
    state.payables.settlements.push({
      id: 'st-1',
      code: 'ST-001',
      purchaseId: 'po-1',
      purchaseCode: 'PO-001',
      supplierId: 's1',
      supplier: '示例私密工厂乙',
      currency: 'CNY',
      receiptIds: [],
      grossAmount: 1000,
      deductionAmount: 0,
      netAmount: 1000,
      amount: 1000,
      prepaymentApplied: 0,
      final: false,
      state: 'confirmed',
      submittedAt: '2026-05-01T00:00:00Z',
      submittedBy: '测试员',
      submittedById: 'u-1',
      confirmation: { at: '2026-05-05T00:00:00Z', actor: '财务', actorId: 'u-fin', prepaymentApplied: 0, net: 1000 },
    } as any);

    // 缺少 reason 抛出时，st.state 必须保持 confirmed，绝不能提前改成 reversed
    expect(() =>
      applyPayablesCommand(state, { type: 'payable.settlement.reverse', payload: { id: 'st-1', reason: '   ' } }, makeCtx()),
    ).toThrow();
    expect(state.payables.settlements[0].state).toBe('confirmed');
    expect(state.payables.settlements[0].reversed).toBeUndefined();

    // payable.allocation.reverse 触及已结账同结算兄弟票据变更时，s.reversals 必须原子回滚
    state.periodCloses = [{ month: '2026-05', closedAt: '2026-06-01T00:00:00Z', closedBy: '财务' } as any];
    state.payables.settlements[0].netAmount = 1000;
    state.payables.settlements[0].grossAmount = 1000;
    state.payables.payments.push(
      { id: 'sp-adv', code: 'PAY-ADV', supplierId: 's1', supplier: '示例私密工厂乙', date: '2026-05-10', amount: 200, currency: 'CNY', reference: 'ADV-1', fileIds: [], note: '', createdAt: '2026-05-10T00:00:00Z', actor: '财务', actorId: 'u-fin', purpose: 'settlement', settlementId: 'st-1' } as any,
      { id: 'sp-1', code: 'PAY-1', supplierId: 's1', supplier: '示例私密工厂乙', date: '2026-06-05', amount: 500, currency: 'CNY', reference: 'PAY-REF-1', fileIds: [], note: '', createdAt: '2026-06-05T00:00:00Z', actor: '财务', actorId: 'u-fin', purpose: 'bill' } as any,
    );
    state.payables.bills.push(
      { id: 'b-open', code: 'AP-OPEN', supplierId: 's1', supplier: '示例私密工厂乙', invoiceNo: 'INV-O', currency: 'CNY', amount: 500, due: '2026-06-30', dueBasis: '合同', invoiceDate: '2026-06-02', registeredAt: '2026-05-10T00:00:00Z', state: 'open', lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-001', settlementId: 'st-1', amount: 500 }] } as any,
      { id: 'b-closed', code: 'AP-CLOSED', supplierId: 's1', supplier: '示例私密工厂乙', invoiceNo: 'INV-C', currency: 'CNY', amount: 500, due: '2026-05-30', dueBasis: '合同', invoiceDate: '2026-05-20', registeredAt: '2026-05-20T00:00:00Z', state: 'open', lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-001', settlementId: 'st-1', amount: 500 }] } as any,
    );
    state.payables.allocations.push(
      { id: 'al-open', supplierPaymentId: 'sp-1', billId: 'b-open', amount: 500, currency: 'CNY', at: '2026-06-05T00:00:00Z', actor: '财务' } as any,
    );
    const prevRevLen = state.payables.reversals.length;
    expect(() =>
      applyPayablesCommand(
        state,
        { type: 'payable.allocation.reverse', payload: { allocationId: 'al-open', reason: '误分配测试' } },
        makeCtx(),
      ),
    ).toThrow(/已结账月份/);
    expect(state.payables.reversals.length).toBe(prevRevLen);

    // payable.payment.reverse 同样在已结账兄弟票据受影响时原子回滚 s.reversals
    expect(() =>
      applyPayablesCommand(
        state,
        { type: 'payable.payment.reverse', payload: { supplierPaymentId: 'sp-1', reason: '误付款测试' } },
        makeCtx(),
      ),
    ).toThrow(/已结账月份/);
    expect(state.payables.reversals.length).toBe(prevRevLen);
  });

  it('CI2-03: maskSensitiveCommandInput 与 maskCommandOutputResult 覆盖真实命令名 fulfillment.samples.move 与 development.*', () => {
    const noSupActor = baseActor({ permissions: ['products:read', 'samples:read'] });

    const maskedMoveIn = maskSensitiveCommandInput(noSupActor, 'fulfillment.samples.move', {
      id: 'sm-1',
      kind: 'returnFactory',
      person: '张厂长',
      factory: '示例私密工厂乙',
      supplierId: 's1',
      quantity: 2,
    });
    expect(maskedMoveIn.person).toBeUndefined();
    expect(maskedMoveIn.factory).toBeUndefined();
    expect(maskedMoveIn.supplierId).toBeUndefined();
    expect(JSON.stringify(maskedMoveIn)).not.toContain('张厂长');
    expect(JSON.stringify(maskedMoveIn)).not.toContain('示例私密工厂乙');

    const maskedMoveOut = maskCommandOutputResult(noSupActor, 'agent.proposal.create', {
      kind: 'returnFactory',
      person: '张厂长',
      factory: '示例私密工厂乙',
      offerSupplierId: 's1',
      manufacturerName: '隐秘代工厂',
      ok: true,
    }) as Record<string, unknown>;
    expect(maskedMoveOut.person).toBeUndefined();
    expect(maskedMoveOut.factory).toBeUndefined();
    expect(maskedMoveOut.offerSupplierId).toBeUndefined();
    expect(maskedMoveOut.manufacturerName).toBeUndefined();

    for (const cmdType of [
      'development.submit',
      'development.update',
      'development.notice.generate',
      'development.stage.handover',
      'development.task.end',
      'development.task.reopen',
      'development.material.add',
    ]) {
      const maskedDev = maskSensitiveCommandInput(noSupActor, cmdType, {
        devId: 'd-1',
        factory: '示例私密工厂乙',
        factoryId: 's1',
        supplierName: '示例私密工厂乙',
        offerSupplierId: 's1',
        manufacturerName: '隐秘代工厂',
      });
      expect(maskedDev.factory, cmdType).toBeUndefined();
      expect(maskedDev.factoryId, cmdType).toBeUndefined();
      expect(maskedDev.supplierName, cmdType).toBeUndefined();
      expect(maskedDev.offerSupplierId, cmdType).toBeUndefined();
      expect(maskedDev.manufacturerName, cmdType).toBeUndefined();
    }
  });

  it('CI2-04: 无 relations:read 时投影/检索均脱敏与过滤纯客户风险，无 suppliers:read 时仓库读脱敏代管仓名称与地址', () => {
    const state = makeBaseState();
    state.platform.risks = [
      {
        id: 'rk-cust',
        code: 'RK-C1',
        title: '示例私密客户甲 信用超额',
        basis: '示例私密客户甲 应收逾期',
        resolution: '',
        state: 'Open',
        level: 'warning',
        ownerId: 'u-1',
        signalKey: 'credit-overlimit:c1',
        source: { kind: 'customer', id: 'c1', label: '示例私密客户甲' },
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      } as any,
      {
        id: 'rk-ord',
        code: 'RK-O1',
        title: '订单 SO-001 涉及 示例私密客户甲 交期延误',
        basis: '客户 示例私密客户甲 催交',
        resolution: '',
        state: 'Open',
        level: 'warning',
        ownerId: 'u-1',
        source: { kind: 'order', id: 'o1', label: 'SO-001' },
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      } as any,
    ];
    state.fulfillment.warehouses = [
      { id: 'wh-sup', code: 'WH-S', name: '示例私密工厂乙代管仓', custodian: 'supplier', supplierId: 's1', address: '盛泽工业园88号', active: true } as any,
      { id: 'wh-self', code: 'WH-0', name: '上海自有主仓', custodian: 'self', address: '上海市闵行区', active: true } as any,
    ];

    const noCustActor = baseActor({ permissions: ['risk:read', 'suppliers:read', 'orders:read'] });
    const { state: projected } = projectState(state, noCustActor, () => createMistState(makeCtx(), 'empty'));
    const projCustRisk = projected.platform.risks.find(r => r.id === 'rk-cust')!;
    expect(projCustRisk.title).not.toContain('示例私密客户甲');
    expect(projCustRisk.basis).not.toContain('示例私密客户甲');
    expect(projCustRisk.source?.label).toBe('已隐藏');
    expect(projCustRisk.signalKey).toBe('');
    const projOrdRisk = projected.platform.risks.find(r => r.id === 'rk-ord')!;
    expect(projOrdRisk.title).not.toContain('示例私密客户甲');

    const pureCustIds = collectPureCustomerRelationIds(state);
    expect(isPureCustomerRisk(state.platform.risks[0], pureCustIds)).toBe(true);
    expect(isPureCustomerRisk({ signalKey: 'credit-over:c1' }, pureCustIds)).toBe(true);
    expect(isPureSupplierRisk({ signalKey: 'over-loss:po1' }, null)).toBe(true);
    expect(isPureCustomerRisk(state.platform.risks[1], pureCustIds)).toBe(false);

    // A-3: projectReviewTask('risk') 在无 relations:read 时脱敏客户名
    const projectedRiskReview = projectReviewTask(
      state,
      {
        id: 'risk:esc-1',
        kind: 'risk',
        entityId: 'esc-1',
        title: '风险升级 · 示例私密客户甲 超额',
        requesterId: 'u-2',
        reviewerIds: ['u-1'],
        status: 'pending',
        submittedAt: '2026-06-15T00:00:00Z',
        requiredPermission: 'risk:write',
        target: { view: 'risks', id: 'rk-cust' },
        details: [
          { label: '来源', value: '示例私密客户甲' },
          { label: '说明', value: '客户 示例私密客户甲 逾期' },
        ],
        decision: { actor: '主管', at: '2026-06-15T01:00:00Z', note: '示例私密客户甲 核查' },
      },
      noCustActor,
    );
    expect(projectedRiskReview.title).not.toContain('示例私密客户甲');
    expect(projectedRiskReview.details[0].value).toBe('已隐藏');
    expect(projectedRiskReview.details[1].value).not.toContain('示例私密客户甲');
    expect(projectedRiskReview.decision?.note).not.toContain('示例私密客户甲');

    const queriedRisks = agentQuery(state, noCustActor, { type: 'risk' });
    expect(queriedRisks.results.some((r: any) => r.id === 'rk-cust')).toBe(false);
    expect(queriedRisks.results.some((r: any) => r.id === 'rk-ord')).toBe(true);

    const noSupActor = baseActor({ permissions: ['inventory:read', 'relations:read'] });
    const { state: projNoSup } = projectState(state, noSupActor, () => createMistState(makeCtx(), 'empty'));
    expect(projNoSup.fulfillment.warehouses.find(w => w.id === 'wh-sup')?.address).toBe('已隐藏');
    const wh = agentGet(state, noSupActor, 'warehouse', 'wh-sup');
    expect(wh.data.supplierId).toBe('');
    expect(wh.data.name).toBe('已隐藏');
    expect(wh.data.address).toBe('已隐藏');
    expect(wh.data.supplierMasked).toBe(true);
    const whSelf = agentGet(state, noSupActor, 'warehouse', 'wh-self');
    expect(whSelf.data.name).toBe('上海自有主仓');
  });

  it('CI2-05: moqActorHasScope 对显式 companyId: null 必须 fail-closed，保留 undefined 单租户契约', () => {
    expect(
      moqActorHasScope({ userId: 'u-1', companyId: null, roles: ['admin'], roleIds: ['role-admin'], permissions: ['settings:moq:write'], authorizationLoaded: true }, 'settings:moq:write'),
    ).toBe(false);
    expect(
      moqActorHasScope({ userId: 'u-1', companyId: undefined, roles: ['admin'], roleIds: ['role-admin'], permissions: ['settings:moq:write'], authorizationLoaded: true }, 'settings:moq:write'),
    ).toBe(true);
    expect(
      runWithCompanyContext('co-1', () =>
        moqActorHasScope({ userId: 'u-1', companyId: 'co-1', roles: ['admin'], roleIds: ['role-admin'], permissions: ['settings:moq:write'], authorizationLoaded: true }, 'settings:moq:write'),
      ),
    ).toBe(true);
  });

  it('CI2-06: agentAuditRead readableCommand 对工厂索赔通知/追偿/维修命令强制要求 suppliers:read', () => {
    const perm = () => 'aftersales:write';
    const noSup = baseActor({ permissions: ['aftersales:read', 'aftersales:write', 'inventory:read'] });
    const withSup = baseActor({ permissions: ['aftersales:read', 'aftersales:write', 'inventory:read', 'suppliers:read'] });

    for (const type of [
      'platform.claim.notify',
      'platform.claim.recovery.save',
      'platform.claim.recovery.settle',
      'fulfillment.claimInventory.repair.dispatch',
      'fulfillment.claimInventory.repair.return',
      'fulfillment.claimInventory.repair.record',
    ]) {
      expect(readableCommand({ type, payload: {} }, noSup, perm), `${type} noSup`).toBe(false);
      expect(readableCommand({ type, payload: {} }, withSup, perm), `${type} withSup`).toBe(true);
    }
  });

  it('CI2-07: erpReadKeys 补齐 finance.allocation.reverse、finance.receivable.writeoff.reverse 与 fulfillment.qc.patrol 并发基线', () => {
    const state = makeBaseState();
    state.orders.push({ id: 'o1', code: 'SO-1', customerId: 'c1', customer: '示例私密客户甲', type: 'fabric', currency: 'USD', amount: 1000, due: '2026-07-01', state: '执行中' } as any);
    state.invoices.push(
      { id: 'inv-1', code: 'INV-1', orderId: 'o1', customer: '示例私密客户甲', amount: 500, open: 100, currency: 'USD', state: 'issued' } as any,
      { id: 'inv-2', code: 'INV-2', orderId: 'o1', customer: '示例私密客户甲', amount: 500, open: 500, currency: 'USD', state: 'issued' } as any,
    );
    state.receipts.push({ id: 'rc-1', code: 'RC-1', date: '2026-06-01', payer: '示例私密客户甲', amount: 400, remaining: 0, currency: 'USD', state: 'matched' } as any);
    state.allocations.push({ id: 'al-1', receiptId: 'rc-1', invoiceId: 'inv-1', amount: 400, currency: 'USD', at: '2026-06-01', actor: '财务' } as any);
    state.orderFunding = { assignments: [{ id: 'asg-1', orderId: 'o1', receiptId: 'rc-1', amount: 400, currency: 'USD', state: 'active' } as any] } as any;
    state.platform.creditApplications = [{ id: 'ca-1', invoiceId: 'inv-1', creditId: 'cr-1', amount: 10 } as any];

    const allocRevKeys = erpReadKeys(state, { type: 'finance.allocation.reverse', payload: { allocationId: 'al-1', reason: '误核销' } } as any).map(k => k.join('/'));
    expect(allocRevKeys).toContain('k:fxRevaluations');
    expect(allocRevKeys).toContain('k:orders/i:o1');
    expect(allocRevKeys).toContain('k:invoices/i:inv-2');
    expect(allocRevKeys).toContain('k:orderFunding/k:assignments/i:asg-1');
    expect(allocRevKeys).toContain('k:platform/k:creditApplications/i:ca-1');

    const woRevKeys = erpReadKeys(state, { type: 'finance.receivable.writeoff.reverse', payload: { invoiceId: 'inv-1', writeoffId: 'wo-1', reason: '更正' } } as any).map(k => k.join('/'));
    expect(woRevKeys).toContain('k:receipts/i:rc-1');
    expect(woRevKeys).toContain('k:orders/i:o1');
    expect(woRevKeys).toContain('k:orderFunding/k:assignments/i:asg-1');

    state.fulfillment.qcTasks = Array.from({ length: 19995 }, (_, i) => ({ id: `qc-${i}` })) as any;
    const patrolKeys = erpReadKeys(state, { type: 'fulfillment.qc.patrol', payload: { productionId: 'p1' } } as any).map(k => k.join('/'));
    expect(patrolKeys).toContain('k:fulfillment/k:qcTasks');
  });

  it('CI2-08: stockOperations 仓库交运(100)/预留(500 缩减释放豁免) 与 rfq.award changes(200, unaward/cancel 豁免) 上限防护', () => {
    const state = makeBaseState();
    state.orders.push({ id: 'o1', code: 'SO-1', customerId: 'c1', customer: '示例私密客户甲', type: 'fabric', currency: 'USD', amount: 1000, due: '2026-07-01', state: '执行中' } as any);
    state.orderLines.push({ id: 'l1', orderId: 'o1', name: '面料', unit: '米', quantity: 100 } as any);
    state.fulfillment.purchases.push({ id: 'po-1', code: 'PO-1', orderId: 'o1', lineId: 'l1', supplierId: 's1', supplier: '示例私密工厂乙', unit: '米', quantity: 100, price: 10, currency: 'CNY', state: 'approved' } as any);
    state.fulfillment.receipts.push({ id: 'rcpt-1', purchaseId: 'po-1', destination: 'warehouse', quantity: 100, date: '2026-06-01' } as any);
    state.productions.push({ id: 'pr-1', code: 'PR-1', orderId: 'o1', lineId: 'l1', sourcePurchaseId: 'po-1', factory: '示例私密工厂乙', qty: 100, closed: false } as any);
    const stock: any = {
      id: 'st-1',
      code: 'STK-1',
      orderId: 'o1',
      lineId: 'l1',
      purchaseId: 'po-1',
      receiptId: 'rcpt-1',
      name: '现货面料',
      unit: '米',
      quantity: 100,
      available: 100,
      onHand: 100,
      location: 'A1',
      positions: [{ location: 'A1', available: 100 }],
      reservations: Array.from({ length: 500 }, (_, i) => ({
        id: `res-${i}`,
        shipmentId: `old-${i}`,
        orderId: 'o1',
        lineId: 'l1',
        purpose: '历史',
        quantity: 1,
        at: '2026-01-01',
        actor: '历史',
        releasedAt: '2026-01-02',
      })),
    };
    state.fulfillment.stock.push(stock);

    // 净新增预留超 500 上限被拒绝，且不破坏原有状态
    const shipNew: any = {
      id: 'sh-new',
      code: 'SHP-NEW',
      state: 'planned',
      lines: [{ orderId: 'o1', lineId: 'l1', productionId: 'pr-1', quantity: 10, sources: [{ kind: 'warehouse', stockId: 'st-1', quantity: 10 }] }],
    };
    expect(() => replaceWarehouseShipmentReservations(state, shipNew, makeCtx())).toThrow(/500/);

    // 既有预留缩减/释放必须豁免上限
    stock.reservations.push({
      id: 'res-active',
      shipmentId: 'sh-shrink',
      orderId: 'o1',
      lineId: 'l1',
      purpose: 'SHP-SHRINK 出运',
      quantity: 20,
      at: '2026-06-01',
      actor: '测试员',
    });
    const shipShrink: any = {
      id: 'sh-shrink',
      code: 'SHP-SHRINK',
      state: 'planned',
      lines: [{ orderId: 'o1', lineId: 'l1', productionId: 'pr-1', quantity: 10, sources: [{ kind: 'warehouse', stockId: 'st-1', quantity: 10 }] }],
    };
    expect(() => replaceWarehouseShipmentReservations(state, shipShrink, makeCtx())).not.toThrow();

    // A-6: shipment.warehouseIssues 满 100 时，非终态批次被拦截，终态收口批次豁免
    const stock2: any = {
      ...stock,
      id: 'st-2',
      code: 'STK-2',
      reservations: [
        { id: 'res-s2', shipmentId: 'sh-shrink', orderId: 'o1', lineId: 'l1', purpose: 'SHP-SHRINK 出运', quantity: 10, at: '2026-06-01', actor: '测试员' },
      ],
    };
    state.fulfillment.stock.push(stock2);
    shipShrink.lines.push({ orderId: 'o1', lineId: 'l1', productionId: 'pr-1', quantity: 10, sources: [{ kind: 'warehouse', stockId: 'st-2', quantity: 10 }] });
    shipShrink.warehouseIssues = Array.from({ length: 100 }, (_, i) => ({ stockId: `other-${i}`, at: '2026-06-01', actor: '测试', actorId: 'u-1', evidence: '单' }));
    expect(() => issueWarehouseShipment(state, shipShrink, 'st-1', makeCtx(), '交运单')).toThrow(/100/);

    // A-6: rfq.award 仅对 unaward 循环计数 100 拦截，正常 200 次 edit 后仍可定标，且 rfq.cancel 豁免
    state.devs.push({ id: 'dev-1', code: 'DEV-1', name: '开发', values: { domain: 'fabric' } } as any);
    state.rfqs = [
      {
        id: 'rfq-1',
        code: 'RFQ-1',
        devId: 'dev-1',
        orderId: '',
        lineId: '',
        kind: 'material',
        domain: 'fabric',
        description: '面料',
        quantity: 100,
        unit: '米',
        currency: 'CNY',
        due: '2026-07-10',
        destination: '上海',
        deadline: '2026-06-25',
        supplierIds: ['s1'],
        quotes: [{ id: 'q-1', supplierId: 's1', supplier: '示例私密工厂乙', declined: false, declineReason: '', price: 10, currency: 'CNY', moq: 10, promisedDue: '2026-07-05', terms: '月结', validUntil: '2026-07-20', note: '', fileIds: [], at: '2026-06-10', actor: '测试' }],
        changes: Array.from({ length: 100 }, (_, i) => ({ kind: 'unaward', note: `n-${i}`, at: '2026-06-01', actor: '测试' })),
        note: '',
        state: 'open',
        createdAt: '2026-06-01',
        actor: '测试',
      } as any,
    ];
    expect(() => applyRfqCommand(state, { type: 'rfq.award', payload: { id: 'rfq-1', quoteId: 'q-1', reason: '单一来源' } }, makeCtx())).toThrow(/100/);
    expect(() => applyRfqCommand(state, { type: 'rfq.cancel', payload: { id: 'rfq-1', reason: '取消清理' } }, makeCtx())).not.toThrow();
  });

  it('CI2-09: sampleRequest.shipments(200)、payables.deductions(10000) 与 lc.receipt.link(200) 均在终态结清时豁免上限，非终态严格拦截', () => {
    const state = makeBaseState();
    state.fulfillment.samples.push({
      id: 'smp-1',
      code: 'SMP-1',
      name: '样品',
      unit: '米',
      quantity: 100,
      available: 100,
      location: 'A1',
      positions: [{ location: 'A1', available: 100 }],
      source: { kind: 'manual' },
    } as any);
    state.sampleRequests = [
      {
        id: 'sr-1',
        code: 'SR-1',
        customerId: 'c1',
        customer: '示例私密客户甲',
        recipient: '收件人',
        address: '地址',
        quantity: 202,
        unit: '米',
        state: 'open',
        shipments: Array.from({ length: 200 }, (_, i) => ({ sampleId: 'smp-1', sampleCode: 'SMP-1', movementId: `m-${i}`, quantity: 1, unit: '米', carrier: '', trackingNo: '', at: '2026-06-01', actor: '测试' })),
      } as any,
    ];
    // 非终态（寄出 1 米 < 剩余 2 米）被 200 上限拦截
    const fulfillCtx = { ...makeCtx(), can: () => true };
    expect(() =>
      applySampleRequestCommand(state, { type: 'sample.request.fulfill', payload: { id: 'sr-1', sampleId: 'smp-1', quantity: 1 } }, fulfillCtx),
    ).toThrow(/200/);
    // 终态结清（寄出剩余全部 2 米）豁免上限并完结申请
    expect(() =>
      applySampleRequestCommand(state, { type: 'sample.request.fulfill', payload: { id: 'sr-1', sampleId: 'smp-1', quantity: 2 } }, fulfillCtx),
    ).not.toThrow();
    expect(state.sampleRequests[0].state).toBe('sent');

    // payables.deductions 满 10000 时非终态拦截，终态结清豁免
    state.platform.claims.push({
      id: 'cl-1',
      code: 'CLM-1',
      state: 'Approved',
      coordination: {
        recoveries: [{ id: 'rec-1', supplierId: 's1', supplier: '示例私密工厂乙', currency: 'CNY', method: 'deduction', agreed: 100, state: 'Agreed', events: [] }],
      },
    } as any);
    state.payables.bills.push({
      id: 'b-ded',
      code: 'AP-DED',
      supplierId: 's1',
      supplier: '示例私密工厂乙',
      invoiceNo: 'INV-DED',
      currency: 'CNY',
      amount: 500,
      due: '2026-06-30',
      dueBasis: '合同',
      state: 'open',
      lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-001', amount: 500 }],
    } as any);
    state.payables.deductions = Array.from({ length: 10000 }, (_, i) => ({
      id: `dd-${i}`,
      code: `DD-${i}`,
      supplierId: 's1',
      supplier: '示例私密工厂乙',
      currency: 'CNY',
      amount: 1,
      claimId: 'other-cl',
      claimCode: 'CLM-0',
      recoveryId: 'other-rec',
      billId: 'other-bill',
      billCode: 'AP-0',
      reference: 'R',
      note: '',
      at: '2026-06-01T00:00:00Z',
      actor: '历史',
      actorId: 'u-0',
    })) as any;
    expect(() =>
      applyPayablesCommand(
        state,
        { type: 'payable.deduction.register', payload: { claimId: 'cl-1', recoveryId: 'rec-1', billId: 'b-ded', amount: 50, reference: '扣款单1' } },
        makeCtx(),
      ),
    ).toThrow(/10000/);
    expect(() =>
      applyPayablesCommand(
        state,
        { type: 'payable.deduction.register', payload: { claimId: 'cl-1', recoveryId: 'rec-1', billId: 'b-ded', amount: 100, reference: '扣款终态结清' } },
        makeCtx(),
      ),
    ).not.toThrow();
    expect(state.platform.claims[0].coordination!.recoveries[0].state).toBe('Settled');

    // LC receipt.link：满 200 条时非终态拦截，结清全部承付额豁免
    state.orders.push({ id: 'o1', code: 'SO-1', customerId: 'c1', customer: '示例私密客户甲', type: 'fabric', currency: 'USD', amount: 1000, due: '2026-07-01', state: '执行中' } as any);
    state.receipts.push(
      { id: 'rc-partial', code: 'RC-P', date: '2026-06-10', payer: '示例私密客户甲', amount: 50, remaining: 50, currency: 'USD', state: 'unmatched' } as any,
      { id: 'rc-final', code: 'RC-F', date: '2026-06-10', payer: '示例私密客户甲', amount: 100, remaining: 100, currency: 'USD', state: 'unmatched' } as any,
    );
    state.letterOfCredits = [
      {
        id: 'lc-1',
        lcNo: 'LC-001',
        customerId: 'c1',
        customer: '示例私密客户甲',
        orderIds: ['o1'],
        currency: 'USD',
        amount: 1000,
        issueDate: '2026-05-01',
        expiryDate: '2026-08-01',
        latestShipmentDate: '2026-07-15',
        fileIds: [],
        presentations: [
          {
            id: 'pr-1',
            no: 1,
            amount: 100,
            honouredAmount: 100,
            result: 'honoured',
            receiptIds: Array.from({ length: 200 }, (_, i) => `old-rc-${i}`),
          },
        ],
      } as any,
    ];
    expect(() =>
      applyLcCommand(state, { type: 'lc.receipt.link', payload: { id: 'lc-1', presentationId: 'pr-1', receiptId: 'rc-partial' } }, makeCtx()),
    ).toThrow(/200/);
    expect(() =>
      applyLcCommand(state, { type: 'lc.receipt.link', payload: { id: 'lc-1', presentationId: 'pr-1', receiptId: 'rc-final' } }, makeCtx()),
    ).not.toThrow();
  });

  it('CI2-10: claimVisibility 与 exceptionService.hasActiveException 均具备有界 take 与确定性 orderBy', async () => {
    const orderFindMany = vi.fn().mockResolvedValue([{ id: 'o1' }]);
    const invoiceFindMany = vi.fn().mockResolvedValue([{ id: 'i1' }]);
    const claimFindMany = vi.fn().mockResolvedValue([{ id: 'c1' }]);
    const user = { id: 'u-1', status: 'active', deletedAt: null, roles: [{ roleId: 'role-sales', role: { id: 'role-sales', permissions: [] } }] };
    const claimPrisma: any = {
      userAccount: { findFirst: vi.fn().mockResolvedValue(user), findUnique: vi.fn().mockResolvedValue(user) },
      userPermissionOverrides: { findMany: vi.fn().mockResolvedValue([]) },
      relation: { findMany: vi.fn().mockResolvedValue([{ id: 'r1' }]) },
      teamMember: { findMany: vi.fn().mockResolvedValue([]) },
      teamDataGrant: { findMany: vi.fn().mockResolvedValue([]) },
      order: { findMany: orderFindMany },
      invoice: { findMany: invoiceFindMany },
      claimCase: { findMany: claimFindMany, findFirst: vi.fn().mockResolvedValue(null) },
    };
    const vis = createClaimVisibility(claimPrisma, baseActor({ permissions: ['aftersales:read'] }));
    await vis.caseScopeWhere();
    await vis.creditNoteScopeWhere();
    expect(orderFindMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { id: 'asc' }, take: 10000 }));
    expect(invoiceFindMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { id: 'asc' }, take: 10000 }));
    expect(claimFindMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { id: 'asc' }, take: 10000 }));

    const excFindMany = vi.fn()
      .mockRejectedValueOnce(new Error('Unknown argument `path`'))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const excPrisma: any = {
      dr013ExceptionRequest: { findMany: excFindMany },
      userAccount: { findMany: vi.fn().mockResolvedValue([{ id: 'u-1' }]) },
    };
    const excSvc = createExceptionService({ prisma: excPrisma });
    const res = await excSvc.hasActiveException({ targetType: 'order', targetId: 'o1', action: 'ship', companyId: 'co-1' });
    expect(res.active).toBe(false);
    // Stage 1: active/pending 升序有界窗口 + fallback，Stage 2: terminal 降序有界窗口
    expect(excFindMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 501 }));
    expect(excFindMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 2001 }));
    expect(excFindMany).toHaveBeenNthCalledWith(3, expect.objectContaining({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200 }));
  });
});
