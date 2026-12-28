import { describe, expect, it, vi } from 'vitest';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyDataScope } from '../shared/mistDataScopeCore';
import { projectState } from './access';
import { customerStatementContent } from '../shared/mistCustomerStatement';
import { fabricStageBalance } from '../shared/mistFabricStage';
import { rebatePlan } from '../shared/mistExportRebate';
import { loadOrderQueryReadAccess } from '../orders/orderQueryReadAccess';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { createExceptionService, EXCEPTION_ERRORS, EXCEPTION_STATUS } from '../exceptions/exceptionService';
import { createSequenceService } from '../sequence/sequenceService';

function ctxOf(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 1;
  return {
    actorId: 'u-admin',
    actorName: '管理员',
    now: '2026-10-08T08:18:00Z',
    id: () => `wp-${seq++}`,
    members: [
      { id: 'u-admin', name: '管理员', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-sales-a', name: '业务甲', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-sales-b', name: '业务乙', active: true, groups: ['fabric', 'garment'] },
    ],
    ...overrides,
  };
}

describe('Wave P2 后端交接隐私、跨币种历史对账单、退税分支、汇票联锁与底层隔离防护', () => {
  it('P2 #1: handover.customer 与 handover.account 均不改派 personal 私人待办与 supervision 主管督办待办', () => {
    const state = createMistState(ctxOf(), 'demo');
    const cust = state.customers[0];
    cust.ownerId = 'u-sales-a';
    cust.owner = '业务甲';
    const order = state.orders.find(o => o.customerId === cust.id)!;
    order.ownerId = 'u-sales-a';
    order.owner = '业务甲';
    order.state = '生产中';

    state.tasks.push(
      { id: 't-pers', title: '私人备忘', due: '2026-10-12', done: false, kind: 'personal', target: { view: 'orders/detail', id: order.id }, assigneeIds: ['u-sales-a'] },
      { id: 't-sup', title: '主管督办', due: '2026-10-12', done: false, kind: 'supervision', target: { view: 'orders/detail', id: order.id }, assigneeIds: ['u-sales-a'], nudge: { by: '主管', byId: 'u-admin', at: '2026-10-08T08:00:00Z', note: '私密督办评语' } } as any,
      { id: 't-biz', title: '正常业务待办', due: '2026-10-12', done: false, kind: 'crm-follow-up', target: { view: 'orders/detail', id: order.id }, assigneeIds: ['u-sales-a'] },
    );

    const afterCust = applyMistCommand(state, {
      type: 'handover.customer',
      payload: { customerId: cust.id, toUserId: 'u-sales-b', orderIds: [order.id], reason: '客户交接' },
    }, ctxOf()).state;
    expect(afterCust.tasks.find(t => t.id === 't-pers')?.assigneeIds).toEqual(['u-sales-a']);
    expect(afterCust.tasks.find(t => t.id === 't-sup')?.assigneeIds).toEqual(['u-sales-a']);
    expect(afterCust.tasks.find(t => t.id === 't-biz')?.assigneeIds).toEqual(['u-sales-b']);

    // 整包交接同样禁止移交 supervision 督办待办
    const state2 = createMistState(ctxOf(), 'demo');
    state2.tasks.push(
      { id: 't-sup-2', title: '主管督办2', due: '2026-10-12', done: false, kind: 'supervision', target: { view: 'orders/detail', id: state2.orders[0].id }, assigneeIds: ['u-sales-a'] } as any,
      { id: 't-biz-2', title: '业务待办2', due: '2026-10-12', done: false, kind: 'crm-follow-up', assigneeIds: ['u-sales-a'] },
    );
    const afterAcc = applyMistCommand(state2, {
      type: 'handover.account',
      payload: { fromUserId: 'u-sales-a', toUserId: 'u-sales-b', reason: '离职交接' },
    }, ctxOf()).state;
    expect(afterAcc.tasks.find(t => t.id === 't-sup-2')?.assigneeIds).toEqual(['u-sales-a']);
    expect(afterAcc.tasks.find(t => t.id === 't-biz-2')?.assigneeIds).toEqual(['u-sales-b']);
  });

  it('P2 #2: customer.handovers 在行级作用域与非 relations:admin 投影中严格裁剪原因、他方订单号与商机标题', () => {
    const state = createMistState(ctxOf(), 'demo');
    const c0 = state.customers[0];
    c0.ownerId = 'u-sales-a';
    (c0 as any).handovers = [{
      id: 'ho-1', at: '2026-10-07T08:00:00Z', actor: '管理员',
      fromId: 'u-sales-a', from: '业务甲', toId: 'u-sales-b', to: '业务乙',
      reason: '敏感人事调岗与客诉原因', orders: ['SO-SECRET-999'], opportunities: ['大客户绝密商机'], tasks: 3,
    }];

    // 非范围行级作用域：直接清空 handovers
    const scoped = applyDataScope(state, { userId: 'u-outsider', userIds: ['u-outsider'], kind: 'self' } as any);
    expect((scoped.customers.find(c => c.id === c0.id) as any)?.handovers).toEqual([]);

    // 无 orders:read / crm:read 且非 relations:admin / 非参与方：剔除 reason/orders/opportunities/tasks
    const projected = projectState(state, {
      userId: 'u-viewer',
      role: 'qc' as any,
      roles: ['qc'],
      permissions: ['relations:read'],
      authorizationLoaded: true,
    }, () => createMistState(ctxOf(), 'empty'), 'u-owner-other').state;
    const rec = ((projected.customers.find(c => c.id === c0.id) as any)?.handovers || [])[0];
    expect(rec.reason).toBe('');
    expect(rec.orders).toEqual([]);
    expect(rec.opportunities).toEqual([]);
    expect(rec.tasks).toBe(0);
  });

  it('P2 #3: market.product.source.save / remove 要求同时具备 suppliers:read 与成本/采购/定价写读权限', () => {
    const state = createMistState(ctxOf(), 'demo');
    const product = state.market.products[0];
    const supplier = state.market.suppliers[0];

    // 仅有 products:write（无 suppliers:read 与成本权限）必须 403
    expect(() => applyMistCommand(state, {
      type: 'market.product.source.save',
      payload: { productId: product.id, supplierId: supplier.id, price: '12.50', currency: 'USD' },
    }, ctxOf({ can: s => s === 'products:write' }))).toThrow(/没有产品供应报价维护权限/);

    // 具备 suppliers:read + procurement:write 放行保存，再验证无权用户不可 remove
    const saved = applyMistCommand(state, {
      type: 'market.product.source.save',
      payload: { productId: product.id, supplierId: supplier.id, price: '12.50', currency: 'USD' },
    }, ctxOf({ can: s => s === 'products:write' || s === 'suppliers:read' || s === 'procurement:write' })).state;

    expect(() => applyMistCommand(saved, {
      type: 'market.product.source.remove',
      payload: { productId: product.id, supplierId: supplier.id, reason: '越权删除' },
    }, ctxOf({ can: s => s === 'products:write' || s === 'suppliers:read' }))).toThrow(/没有产品供应报价维护权限/);
  });

  it('P2 #4: 历史对账单回算跨币种收款未核销余额使用收款侧实扣 receiptAmount（而非发票币种 amount）', () => {
    const state = createMistState(ctxOf(), 'demo');
    const cust = state.customers[0];
    const inv = state.invoices.find(i => i.customerId === cust.id) || state.invoices[0];
    inv.customerId = cust.id;
    inv.currency = 'USD';
    inv.amount = 1000;
    inv.open = 0;
    inv.issuedAt = '2026-09-01T08:00:00Z';
    state.invoices = [inv];
    state.receipts = [{
      id: 'rcpt-fx-1',
      code: 'RC-FX-001',
      date: '2026-09-10',
      payer: cust.name,
      customerId: cust.id,
      amount: 7200,
      remaining: 0,
      currency: 'CNY',
      ref: 'FX-WIRE',
    } as any];
    // 2026-10-05（晚于对账日 2026-09-30）用 CNY 7200 跨币种核销 USD 1000 发票
    state.allocations = [{
      id: 'alloc-fx-1',
      receiptId: 'rcpt-fx-1',
      invoiceId: inv.id,
      amount: 1000,
      currency: 'USD',
      receiptAmount: 7200,
      fxRate: '7.2000',
      createdAt: '2026-10-05T10:00:00Z',
    } as any];
    state.financeReversals = [];

    const asOfSept = customerStatementContent(state, cust.id, '2026-09-30');
    const cnySection = asOfSept.sections.find(s => s.currency === 'CNY');
    expect(cnySection).toBeTruthy();
    expect(cnySection!.totalUnapplied).toBe('7200.00');
  });

  it('P1 #4 & P2 #5: fabricStageBalance 透出 4 位未二次舍入 overQuantity；rebatePlan 借 linkedBranchIds 精确区分同条目多分支', () => {
    const state = createMistState(ctxOf(), 'demo');
    const greige = {
      id: 'po-greige-1', code: 'PO-G-1', domain: 'fabric', kind: 'material', materialKind: 'greige',
      orderId: state.orders[0].id, lineId: state.orderLines[0].id, supplierId: state.market.suppliers[0].id,
      supplier: '坯布厂', description: '坯布', quantity: 10000, received: 10000, unit: '米', price: 10, currency: 'USD',
      state: 'approved', stageTerms: { deliverToSupplierId: state.market.suppliers[0].id },
    } as any;
    const proc = {
      id: 'po-proc-1', code: 'PO-P-1', domain: 'fabric', kind: 'processing',
      orderId: state.orders[0].id, lineId: state.orderLines[0].id, supplierId: state.market.suppliers[0].id,
      supplier: '染厂', description: '染整', quantity: 9500, received: 9499.6, unit: '米', price: 3, currency: 'CNY',
      state: 'approved', stageTerms: { lossPercent: 5 },
    } as any;
    state.fulfillment.purchases.push(greige, proc);
    state.fulfillment.receipts.push({
      id: 'rcpt-md-1', purchaseId: greige.id, quantity: 10000, rejected: 0,
      date: '2026-10-01', location: '染厂', evidence: '送染厂确认',
      materialDelivery: {
        contractId: proc.id,
        orderId: state.orders[0].id,
        lineId: state.orderLines[0].id,
        supplierId: state.market.suppliers[0].id,
        supplier: '坯布厂',
        receiverId: 'u-admin',
        receiver: '管理员',
        confirmation: { at: '2026-10-01T08:00:00Z', actorId: 'u-admin', actor: '管理员', evidence: '到厂清点' },
      },
    } as any);
    const bal = fabricStageBalance(state, proc.id);
    expect(bal?.overAllowance).toBe(true);
    expect(bal?.lossPercent).toBe(5);
    expect(bal?.overQuantity).toBe(0.4);
    expect(bal?.lossCost).toBeNull(); // 跨币种 USD/CNY 时 lossCost 为 null，但 overQuantity 仍精确为 0.4

    // P2 #5: 同一订单行两个生产分支分别进入不同报关商品项（另一项与其他行混并），验证按 linkedBranchIds 精准匹配不误触发跨行混并拦截
    const order = state.orders[0];
    const line1 = state.orderLines.find(l => l.orderId === order.id)!;
    const line2Id = 'ol-other-99';
    state.productions.push(
      { id: 'pr-b1', code: 'PR-B1', orderId: order.id, lineId: line1.id, sourcePurchaseId: 'po-b1', factory: '甲厂', qty: 100, col: 4 } as any,
      { id: 'pr-b2', code: 'PR-B2', orderId: order.id, lineId: line1.id, sourcePurchaseId: 'po-b2', factory: '乙厂', qty: 100, col: 4 } as any,
    );
    state.fulfillment.purchases.push(
      { id: 'po-b1', code: 'PO-B1', domain: 'garment', kind: 'finished', orderId: order.id, lineId: line1.id, supplierId: state.market.suppliers[0].id, supplier: '甲厂', description: '甲货', quantity: 100, received: 100, unit: '件', price: 113, currency: 'CNY', state: 'approved' } as any,
      { id: 'po-b2', code: 'PO-B2', domain: 'garment', kind: 'finished', orderId: order.id, lineId: line1.id, supplierId: state.market.suppliers[0].id, supplier: '乙厂', description: '乙货', quantity: 100, received: 100, unit: '件', price: 113, currency: 'CNY', state: 'approved' } as any,
    );
    const ship = {
      id: 'shp-reb-1', code: 'SHP-REB-1', domain: 'garment', customerId: order.customerId, customer: order.customer,
      state: 'departed', departedAt: '2026-10-05T00:00:00Z',
      lines: [
        { orderId: order.id, lineId: line1.id, productionId: 'pr-b1', quantity: 100 },
        { orderId: order.id, lineId: line1.id, productionId: 'pr-b2', quantity: 100 },
      ],
    } as any;
    const customs = {
      id: 'cd-reb-1', code: 'CD-REB-1', shipmentId: ship.id, declarationNo: 'DEC-001',
      status: 'cleared', exportDate: '2026-10-05', hsCode: '62041100',
      items: [
        { no: 1, hsCode: '62041100', amount: '1000.00', lineKeys: [`${line1.id}:pr-b1`] },
        { no: 2, hsCode: '62041200', amount: '2000.00', lineKeys: [`${line1.id}:pr-b2`, `${line2Id}:pr-other`] },
      ],
    } as any;
    const bill = {
      id: 'bill-b1', code: 'AP-B1', supplierId: state.market.suppliers[0].id, supplier: '甲厂',
      invoiceNo: 'VAT-B1', invoiceType: 'vat-special', taxRate: 13, currency: 'CNY',
      amount: 11300, taxAmount: 1300, state: 'open', open: 11300, paid: 0,
      lines: [{ purchaseId: 'po-b1', purchaseCode: 'PO-B1', amount: 11300 }],
    } as any;
    state.fulfillment.shipments.push(ship);
    state.fulfillment.customs.push(customs);
    state.payables.bills.push(bill);
    (state as any).exportRebate ||= { rates: [], claims: [] };
    (state as any).exportRebate.rates.push({ id: 'rt-1', code: 'TXR-1', hsCode: '62041100', rate: '13', effectiveFrom: '2026-01-01', basis: '税则', actor: '财务', createdAt: '2026-01-01T00:00:00Z' });

    const plan = rebatePlan(state, customs, '2026-10-05', [bill]);
    expect(plan.blockers).toEqual([]);
    expect(plan.bills[0].parts).toHaveLength(1);
    expect(plan.bills[0].parts[0].itemNo).toBe(1);
  });

  it('P2 #6: finance.receivable.reject 在同出运同订单存在已签发 DFT 汇票时阻断驳回 CI', () => {
    const state = createMistState(ctxOf(), 'demo');
    const order = state.orders[0];
    const ship = { id: 'shp-dft-1', code: 'SHP-DFT-1', domain: 'garment', customerId: order.customerId, customer: order.customer, state: 'ready', lines: [] } as any;
    const inv = { id: 'inv-dft-1', code: 'INV-DFT-1', orderId: order.id, customerId: order.customerId, customer: order.customer, amount: 1000, open: 1000, currency: 'USD', financeStatus: 'pending', issuedAt: '2026-10-08T00:00:00Z' } as any;
    state.fulfillment.shipments.push(ship);
    state.invoices.push(inv);
    state.fulfillment.documents.push(
      { id: 'doc-ci-1', type: 'CI', shipmentId: ship.id, orderId: order.id, invoiceId: inv.id, status: 'issued', number: 'CI-1' } as any,
      { id: 'doc-dft-1', type: 'DFT', shipmentId: ship.id, orderId: order.id, status: 'issued', number: 'DFT-1' } as any,
    );

    expect(() => applyMistCommand(state, {
      type: 'finance.receivable.reject',
      payload: { invoiceId: inv.id, reason: '金额有误' },
    }, ctxOf())).toThrow(/已签发汇票/);
  });

  it('P2 #7: loadOrderQueryReadAccess 透传 companyId 并拦截跨公司上下文冲突', async () => {
    const prisma: any = {
      userAccount: {
        findFirst: vi.fn(async () => ({
          id: 'u-1', status: 'active', deletedAt: null, primaryDeptId: null, roles: [],
        })),
      },
    };
    await expect(runWithCompanyContext('co-A', () => loadOrderQueryReadAccess(prisma, {
      actor: { userId: 'u-1', companyId: 'co-B', role: 'sales' as any, roles: ['sales'], permissions: ['orders:read'] },
    }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('P2 #8: exceptionService.withdrawException 不信任伪造 actorRoles，强制查库核验同公司领导身份', async () => {
    const prisma: any = {
      dr013ExceptionRequest: {
        findUnique: vi.fn(async () => ({ id: 'exc-1', exceptionNumber: 'EXC-1', status: EXCEPTION_STATUS.PENDING, requesterId: 'u-req', approvalRequestId: null, deletedAt: null })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      userAccount: { findUnique: vi.fn(async () => ({ id: 'u-attacker', status: 'active', deletedAt: null })) },
      companyMember: { findFirst: vi.fn(async () => ({ id: 'cm-1' })) },
      userRole: { findMany: vi.fn(async () => [{ roleId: 'r-sales', role: { code: 'SALES', companyId: 'co-1', isSystem: true } }]) },
      auditLog: { create: vi.fn(async () => ({})) },
      $transaction: async (fn: any) => fn(prisma),
    };
    const svc = createExceptionService({ prisma, approvalCreateService: {} as any });
    // 即使调用方伪造 actorRoles: ['owner']，库内角色仅为 SALES 必须 403 拦截
    const denied = await svc.withdrawException({
      exceptionId: 'exc-1',
      actorId: 'u-attacker',
      actorRoles: ['owner'],
      companyId: 'co-1',
    });
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.code).toBe(EXCEPTION_ERRORS.WITHDRAW_NOT_BY_REQUESTER);
  });

  it('P2 #9: email.account.remove 使用命令上下文时间 context.now 判定未决发件超时', () => {
    const state = createMistState(ctxOf(), 'demo');
    state.email.accounts.push({
      id: 'acc-stale-1', kind: 'personal', address: 'a@example.invalid', displayName: 'A',
      ownerId: 'u-admin', ownerName: '管理员', credentialSet: false, connection: 'not_connected',
    } as any);
    // 2026-10-08T08:17:00Z 发起的 sending 发件，在 context.now = 2026-10-08T08:18:00Z 时仍在 1 分钟内（处于 sending 态），必须阻止移除
    state.email.sends.push({
      id: 'snd-1', accountId: 'acc-stale-1', status: 'sending',
      createdAt: '2026-10-08T08:17:00Z', updatedAt: '2026-10-08T08:17:00Z',
    } as any);
    expect(() => applyMistCommand(state, {
      type: 'email.account.remove',
      payload: { id: 'acc-stale-1', reason: '不再使用' },
    }, ctxOf({ now: '2026-10-08T08:18:00Z' }))).toThrow(/还有结果待核对或部分未送达的发送/);
  });

  it('P2 #10: sequenceService.listVoided 使用 count 替代全表 findMany 并将 limit 钳制至 500 上限', async () => {
    const count = vi.fn(async () => 42);
    const findMany = vi.fn(async () => []);
    const db: any = { voidedNumber: { count, findMany } };
    const svc = createSequenceService();
    const res = await svc.listVoided(db, { limit: 999999, offset: -5 });
    expect(res.total).toBe(42);
    expect(count).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 500, skip: 0 }));
  });
});
