import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistContext } from '../shared/mistWorkspace';
import { customerStatementContent } from '../shared/mistCustomerStatement';
import { billAdvanceCreditMinor, settlementAdvanceCreditsMinor } from '../shared/mistPayables';
import { fxPrevMonth, fxRevaluationPreview } from '../shared/mistFxRates';

function ctxOf(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 1;
  return {
    actorId: 'u-fin',
    actorName: '财务',
    now: '2026-10-15T08:00:00Z',
    id: () => `wq2-${seq++}`,
    members: [
      { id: 'u-fin', name: '财务', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-sales', name: '业务', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-mgr', name: '主管', active: true, groups: ['fabric', 'garment'] },
    ],
    authority: {
      claimReviewerId: 'u-mgr',
      orderReviewerIds: { fabric: ['u-mgr'], garment: ['u-mgr'] },
    },
    ...overrides,
  };
}

describe('Wave Q2 深度 ERP/财务会计不变量、跨票先付防护与锁内上限守卫', () => {
  it('Q2 P1-1: 同笔发票的红冲更正与售后贷项联合封顶，杜绝超额冲减收入', () => {
    const state = createMistState(ctxOf(), 'demo');
    const order = state.orders[0];
    const inv = state.invoices.find(i => i.orderId === order.id && !i.voidedAt) || state.invoices[0];
    inv.orderId = order.id;
    inv.customerId = order.customerId;
    inv.currency = 'USD';
    inv.amount = 1000;
    inv.open = 800;
    inv.financeStatus = 'confirmed';
    inv.issuedAt = '2026-09-01';
    state.allocations.push({
      id: 'alloc-q2-1',
      receiptId: state.receipts[0]?.id || 'r-1',
      invoiceId: inv.id,
      amount: 200,
      currency: 'USD',
      createdAt: '2026-09-10T08:00:00Z',
      actor: '财务',
    } as any);
    // 已有 600 USD 售后贷项（即便退款或抵他票不影响本票 open）
    state.platform.claims.push({
      id: 'cl-q2-1',
      code: 'CLM-Q2-1',
      orderId: order.id,
      invoiceId: inv.id,
      problem: '色差折让',
      state: 'Processing',
      fileIds: [],
      dispositions: [],
    } as any);
    state.platform.credits.push({
      id: 'cn-q2-1',
      code: 'CN-Q2-1',
      claimId: 'cl-q2-1',
      sourceInvoiceId: inv.id,
      dispositionId: 'disp-1',
      customerId: order.customerId,
      currency: 'USD',
      amount: 600,
      createdAt: '2026-09-15T08:00:00Z',
    } as any);

    // 路径 A：再对本票红冲更正 600 USD（600 贷项 + 600 红冲 > 1000 票面），必须拦截
    expect(() => applyMistCommand(state, {
      type: 'finance.receivable.writeoff',
      payload: { invoiceId: inv.id, kind: 'correction', amount: 600, reason: '重复冲减测试' },
    }, ctxOf())).toThrow(/红冲更正与来源发票累计售后贷项合计超出发票金额/);

    // 在剩余 400 额度内允许红冲 300 USD
    const afterWo = applyMistCommand(state, {
      type: 'finance.receivable.writeoff',
      payload: { invoiceId: inv.id, kind: 'correction', amount: 300, reason: '合法部分更正' },
    }, ctxOf()).state;
    expect((afterWo.invoices.find(x => x.id === inv.id)?.writeoffs || []).some(w => w.kind === 'correction' && w.amount === 300)).toBe(true);

    // 路径 B：反向测试——已有 300 红冲 + 600 贷项，再执行 200 贷项处置必须被拦截（300 + 600 + 200 > 1000）
    const claim = afterWo.platform.claims.find(c => c.id === 'cl-q2-1')!;
    const disp = {
      id: 'disp-q2-2',
      kind: 'Allowance',
      amount: 200,
      quantity: 0,
      unit: '件',
      basis: '二次折让',
      state: 'approved',
      reviewDecision: 'approved',
      decisionNote: '审批通过',
      requesterId: 'u-sales',
      reviewerId: 'u-mgr',
      submittedAt: '2026-10-14T08:00:00Z',
      decidedById: 'u-mgr',
      decidedBy: '主管',
      decidedAt: '2026-10-14T09:00:00Z',
      fileIds: [],
      reviewFileIds: [],
      snapshot: JSON.stringify({
        case: claim.code,
        claimId: claim.id,
        order: order.code,
        orderId: order.id,
        customerId: order.customerId,
        customerName: order.customer,
        orderApprovedVersion: order.governance?.effectiveVersion ?? 0,
        invoice: inv.code,
        invoiceId: inv.id,
        problem: claim.problem,
        kind: 'Allowance',
        amount: 200,
        currency: 'USD',
        quantity: 0,
        unit: '件',
        basis: '二次折让',
        attachments: [],
      }),
    };
    claim.dispositions.push(disp as any);
    expect(() => applyMistCommand(afterWo, {
      type: 'platform.claim.execute',
      payload: { id: disp.id },
    }, ctxOf())).toThrow(/案件累计贷项与红冲更正合计超出来源发票金额/);
  });

  it('Q2 P1-2: 应付付款/分配/扣款冲回不得将同结算按结算先付款从兄弟票据劫持走（含已结账月保护）', () => {
    const state = createMistState(ctxOf(), 'empty');
    const supId = 'sup-1';
    state.payables.settlements.push({
      id: 'st-1', code: 'ST-1', purchaseId: 'po-1', supplierId: supId, supplier: '甲厂',
      currency: 'CNY', amount: 1000, adjustment: 0, netAmount: 1000, state: 'confirmed',
      submittedAt: '2026-09-01T08:00:00Z', confirmation: { at: '2026-09-02T08:00:00Z', actor: '财务', actorId: 'u-fin', prepaymentApplied: 0 },
    } as any);
    state.payables.bills.push(
      { id: 'ap-1', code: 'AP-1', supplierId: supId, supplier: '甲厂', invoiceNo: 'INV-1', invoiceType: 'vat-special', invoiceDate: '2026-09-05', registeredAt: '2026-09-05T08:00:00Z', currency: 'CNY', amount: 500, state: 'open', lines: [{ purchaseId: 'po-1', settlementId: 'st-1', amount: 500 }] } as any,
      { id: 'ap-2', code: 'AP-2', supplierId: supId, supplier: '甲厂', invoiceNo: 'INV-2', invoiceType: 'vat-special', invoiceDate: '2026-09-15', registeredAt: '2026-09-15T08:00:00Z', currency: 'CNY', amount: 500, state: 'open', lines: [{ purchaseId: 'po-1', settlementId: 'st-1', amount: 500 }] } as any,
    );
    // AP-1 由票据付款 PAY-1 (500) 结清，PAY-ADV (500) 自动抵给 AP-2
    state.payables.payments.push(
      { id: 'sp-1', code: 'SP-1', supplierId: supId, supplier: '甲厂', currency: 'CNY', amount: 500, date: '2026-09-06', purpose: 'bill' } as any,
      { id: 'sp-adv', code: 'SP-ADV', supplierId: supId, supplier: '甲厂', currency: 'CNY', amount: 500, date: '2026-09-10', purpose: 'settlement', settlementId: 'st-1' } as any,
    );
    state.payables.allocations.push({ id: 'spa-1', supplierPaymentId: 'sp-1', billId: 'ap-1', amount: 500, currency: 'CNY', at: '2026-09-06T08:00:00Z' } as any);
    expect(billAdvanceCreditMinor(state, state.payables.bills[1])).toBe(50000);

    // 开放月冲回 SP-1 或 SPA-1 会导致 AP-2 的 500 先付被劫持到 AP-1，必须拦截
    expect(() => applyMistCommand(state, {
      type: 'payable.allocation.reverse',
      payload: { allocationId: 'spa-1', reason: '误分配测试' },
    }, ctxOf())).toThrow(/按结算先付款从票据 AP-2 改抵到本票/);

    expect(() => applyMistCommand(state, {
      type: 'payable.payment.reverse',
      payload: { supplierPaymentId: 'sp-1', reason: '误付款测试' },
    }, ctxOf())).toThrow(/按结算先付款从票据 AP-2 改抵到本票/);

    // 若 2026-09 已结账，命中已结账兄弟票据守卫
    (state.periodCloses ||= []).push({ month: '2026-09', closedAt: '2026-10-01T00:00:00Z', closedBy: '财务', note: '月结' });
    expect(() => applyMistCommand(state, {
      type: 'payable.payment.reverse',
      payload: { supplierPaymentId: 'sp-1', reason: '跨月冲回测试' },
    }, ctxOf())).toThrow(/已结账月份 2026-09 票据 AP-2/);

    // 扣款冲回同样受兄弟票据先付劫持守卫保护
    const dedState = createMistState(ctxOf(), 'empty');
    dedState.payables.settlements.push({
      id: 'st-d1', code: 'ST-D1', purchaseId: 'po-1', supplierId: supId, supplier: '甲厂',
      currency: 'CNY', amount: 1000, adjustment: 0, netAmount: 1000, state: 'confirmed',
      submittedAt: '2026-09-01T08:00:00Z', confirmation: { at: '2026-09-02T08:00:00Z', actor: '财务', actorId: 'u-fin', prepaymentApplied: 0 },
    } as any);
    dedState.payables.bills.push(
      { id: 'ap-d1', code: 'AP-D1', supplierId: supId, supplier: '甲厂', invoiceNo: 'INV-D1', invoiceType: 'vat-special', invoiceDate: '2026-09-05', registeredAt: '2026-09-05T08:00:00Z', currency: 'CNY', amount: 500, state: 'open', lines: [{ purchaseId: 'po-1', settlementId: 'st-d1', amount: 500 }] } as any,
      { id: 'ap-d2', code: 'AP-D2', supplierId: supId, supplier: '甲厂', invoiceNo: 'INV-D2', invoiceType: 'vat-special', invoiceDate: '2026-09-15', registeredAt: '2026-09-15T08:00:00Z', currency: 'CNY', amount: 500, state: 'open', lines: [{ purchaseId: 'po-1', settlementId: 'st-d1', amount: 500 }] } as any,
    );
    dedState.payables.deductions.push({ id: 'dd-1', code: 'DD-1', billId: 'ap-d1', claimId: 'cl-x', recoveryId: 'rec-x', amount: 500, currency: 'CNY', at: '2026-09-06T08:00:00Z', actor: '财务' } as any);
    dedState.payables.payments.push({ id: 'sp-adv-d', code: 'SP-AD', supplierId: supId, supplier: '甲厂', currency: 'CNY', amount: 500, date: '2026-09-10', purpose: 'settlement', settlementId: 'st-d1' } as any);
    expect(() => applyMistCommand(dedState, {
      type: 'payable.deduction.reverse',
      payload: { id: 'dd-1', reason: '误扣测试' },
    }, ctxOf())).toThrow(/按结算先付款从票据 AP-D2 改抵到本票/);
  });

  it('Q2 P1-3: 多结算合并票据在 settlementAdvanceCreditsMinor 共享单票剩余额度，杜绝重复抵扣', () => {
    const state = createMistState(ctxOf(), 'empty');
    const supId = 'sup-1';
    state.payables.settlements.push(
      { id: 'st-1', code: 'ST-1', purchaseId: 'po-1', supplierId: supId, supplier: '甲厂', currency: 'CNY', amount: 1000, adjustment: 0, netAmount: 1000, state: 'confirmed', submittedAt: '2026-09-01T08:00:00Z', confirmation: { at: '2026-09-02T08:00:00Z', actor: '财务', actorId: 'u-fin', prepaymentApplied: 0 } } as any,
      { id: 'st-2', code: 'ST-2', purchaseId: 'po-2', supplierId: supId, supplier: '甲厂', currency: 'CNY', amount: 1000, adjustment: 0, netAmount: 1000, state: 'confirmed', submittedAt: '2026-09-03T08:00:00Z', confirmation: { at: '2026-09-04T08:00:00Z', actor: '财务', actorId: 'u-fin', prepaymentApplied: 0 } } as any,
    );
    // 单张合并票据 AP-M (1000: ST-1 500 + ST-2 500)，已付 400 -> 剩余 600
    const mergedBill = {
      id: 'ap-m', code: 'AP-M', supplierId: supId, supplier: '甲厂', invoiceNo: 'INV-M', invoiceType: 'vat-special',
      invoiceDate: '2026-09-05', registeredAt: '2026-09-05T08:00:00Z', currency: 'CNY', amount: 1000, state: 'open',
      lines: [
        { purchaseId: 'po-1', settlementId: 'st-1', amount: 500 },
        { purchaseId: 'po-2', settlementId: 'st-2', amount: 500 },
      ],
    } as any;
    state.payables.bills.push(mergedBill);
    state.payables.payments.push(
      { id: 'sp-bill', code: 'SP-B', supplierId: supId, supplier: '甲厂', currency: 'CNY', amount: 400, date: '2026-09-06', purpose: 'bill' } as any,
      { id: 'sp-adv-1', code: 'SP-A1', supplierId: supId, supplier: '甲厂', currency: 'CNY', amount: 500, date: '2026-09-07', purpose: 'settlement', settlementId: 'st-1' } as any,
      { id: 'sp-adv-2', code: 'SP-A2', supplierId: supId, supplier: '甲厂', currency: 'CNY', amount: 500, date: '2026-09-08', purpose: 'settlement', settlementId: 'st-2' } as any,
    );
    state.payables.allocations.push({ id: 'spa-b', supplierPaymentId: 'sp-bill', billId: 'ap-m', amount: 400, currency: 'CNY', at: '2026-09-06T08:00:00Z' } as any);

    // ST-1 占 500，ST-2 最多再占 100（合计 600 <= 剩余 600，绝不超抵至 1000）
    expect(settlementAdvanceCreditsMinor(state, 'st-1').get('ap-m')).toBe(50000);
    expect(settlementAdvanceCreditsMinor(state, 'st-2').get('ap-m')).toBe(10000);
    expect(billAdvanceCreditMinor(state, mergedBill)).toBe(60000);
  });

  it('Q2 P1-4: 拒绝 1970 年前非法财务月份并消除跨多年空月调汇线性全表扫描', () => {
    const state = createMistState(ctxOf(), 'empty');
    expect(() => fxPrevMonth('0001-01')).toThrow(/1970/);
    expect(() => applyMistCommand(state, {
      type: 'finance.period.close',
      payload: { month: '0001-01', note: '极端历史月份' },
    }, ctxOf())).toThrow(/1970/);

    // 1970-02 有一笔过账调汇后清零，一直空到 2026-09（跨 56 年 678 个空月），预览必须瞬时完成
    state.fxRevaluations = [{ id: 'fxr-old', code: 'FXR-1970-0001', month: '1970-02', monthEnd: '1970-02-28', lines: [], currencies: [], unrealized: 0, realized: 0, total: 0, note: '', createdAt: '1970-02-28T00:00:00Z', actor: '财务' }];
    (state.bankAccounts ||= []).push({ id: 'ba-usd', code: 'BA-1', name: 'USD', currency: 'USD', openingBalance: 100, openingDate: '2026-09-01' } as any);
    const t0 = performance.now();
    const preview = fxRevaluationPreview(state, '2026-09', '2026-10-01');
    expect(performance.now() - t0).toBeLessThan(200);
    expect(preview.blockers.some(b => b.includes('须按月连续登记'))).toBe(false);
  });

  it('Q2 P2-1: 历史 asOf 客户对账单按截止日回放 orderFunding 归属，防止冲回后重归属引发跨客户串账或 PRECONDITION 崩溃', () => {
    const state = createMistState(ctxOf(), 'demo');
    const custA = state.customers[0];
    const custB = state.customers[1] || { ...custA, id: 'cust-b', name: '客户B', code: 'CB' };
    if (!state.customers.some(c => c.id === custB.id)) state.customers.push(custB);
    const invA = state.invoices[0];
    invA.customerId = custA.id;
    invA.currency = 'USD';
    invA.amount = 1000;
    invA.open = 1000;
    invA.issuedAt = '2026-09-01';
    state.invoices = [invA];
    state.receipts = [{ id: 'rcpt-hist', code: 'BR-H1', date: '2026-09-10', payer: custA.name, customerId: custA.id, amount: 1000, remaining: 1000, currency: 'USD', ref: 'WIRE' } as any];
    // 9/15 核销给 A，10/05 冲回该核销并归属给 B
    state.allocations = [];
    state.financeReversals = [{
      id: 'rev-h1', kind: 'allocation', targetId: 'alloc-h1', at: '2026-10-05T08:00:00Z', actor: '财务', reason: '冲回',
      allocation: { id: 'alloc-h1', receiptId: 'rcpt-hist', invoiceId: invA.id, amount: 1000, currency: 'USD', createdAt: '2026-09-15T08:00:00Z', actor: '财务' },
    } as any];
    state.orderFunding = {
      assignments: [{
        id: 'asg-h1', receiptId: 'rcpt-hist', customerId: custB.id, orderId: null, amount: 1000, currency: 'USD',
        note: '10月改归属客户B', state: 'active', createdAt: '2026-10-05T09:00:00Z', updatedAt: '2026-10-05T09:00:00Z', actor: '财务',
        history: [{ at: '2026-10-05T09:00:00Z', actor: '财务', orderId: null, amount: 1000, note: '10月改归属客户B', state: 'active' }],
      }],
    };

    // 截至 2026-09-30 不崩溃，且客户 B 在 9 月末看不到 10 月才建立的归属
    const stB = customerStatementContent(state, custB.id, '2026-09-30');
    expect(stB.sections.find(s => s.currency === 'USD')?.unapplied ?? []).toEqual([]);
  });

  it('Q2 P2-3: 高频 ERP 写命令在锁内遍历前校验数组长度上限', () => {
    const state = createMistState(ctxOf(), 'demo');
    const many = Array.from({ length: 205 }, (_, i) => `id-${i}`);
    expect(() => applyMistCommand(state, {
      type: 'lc.save',
      payload: { input: { lcNo: 'LC999', issuingBank: 'Bank', currency: 'USD', orderIds: many, availableBy: 'sight', amount: 100, issueDate: '2026-10-01', latestShipmentDate: '2026-10-20', expiryDate: '2026-10-30' } },
    }, ctxOf())).toThrow(/最多关联 100 张订单/);

    expect(() => applyMistCommand(state, {
      type: 'cost.expense.register',
      payload: { scope: 'orders', orderIds: many, category: 'freight', amount: 100, currency: 'USD', date: '2026-10-10', basis: 'equal', vendor: '货代', ref: 'F1' },
    }, ctxOf())).toThrow(/最多分摊至 100 张订单/);

    expect(() => applyMistCommand(state, {
      type: 'fulfillment.procurement.saveBatch',
      payload: { kind: 'finished', supplierId: state.market.suppliers[0].id, currency: 'CNY', due: '2026-10-30', terms: 'T/T', destination: '仓库', items: many.map(id => ({ orderId: 'o', lineId: id })) },
    }, ctxOf())).toThrow(/最多选择 100 个订单条目/);

    const draftOrder = state.orders.find(o => o.governance?.contract?.kind !== 'internal') || state.orders[0];
    draftOrder.governance = { ...(draftOrder.governance as any), status: 'draft', contract: { ...((draftOrder.governance as any)?.contract || {}), kind: 'external' } };
    state.fulfillment.purchases = [];
    state.productions = [];
    state.fulfillment.shipments = [];
    state.fulfillment.shippingPlans = [];
    state.invoices = [];
    state.orderFunding = { assignments: [] };
    state.letterOfCredits = [];
    expect(() => applyMistCommand(state, {
      type: 'order.split',
      payload: { orderId: draftOrder.id, reason: '拆单测试', lines: many.map(lineId => ({ lineId, qty: 1 })) },
    }, ctxOf())).toThrow(/最多移出 200 个订单条目/);
  });
});
