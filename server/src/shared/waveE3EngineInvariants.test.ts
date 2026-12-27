import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistContext, type MistState } from './mistWorkspace';
import { orderInvoiceCapProblem } from './mistOrderClosure';

function makeCtx(now = '2026-10-20T04:00:00.000Z', over: Partial<MistContext> = {}): MistContext {
  let seq = 0;
  let numSeq = 0;
  return {
    id: () => `we3_${++seq}`,
    now,
    actorId: 'u_tester',
    actorName: '测试经办',
    consumeBusinessNumber: (prefix: string) => `${prefix}-${now.slice(0, 4)}-${String(++numSeq).padStart(4, '0')}`,
    ...over,
  } as MistContext;
}

function seedOrder(
  state: MistState,
  opts: {
    id?: string;
    code?: string;
    customerId?: string;
    currency?: string;
    tradeScope?: 'export' | 'domestic';
    paymentMethod?: 'TT' | 'LC';
    status?: 'draft' | 'approved' | 'void' | 'cancelled';
    cancellationPending?: boolean;
    qty?: number;
    price?: number;
  } = {},
) {
  const customerId = opts.customerId ?? 'cust_e3';
  if (!state.customers.some(c => c.id === customerId)) {
    state.customers.push({ id: customerId, name: '测试客户甲', country: 'US', city: 'LA', currency: opts.currency ?? 'USD' } as any);
  }
  const id = opts.id ?? 'ord_e3_1';
  const code = opts.code ?? 'SO-G-26-101';
  const qty = opts.qty ?? 100;
  const price = opts.price ?? 100;
  const amount = qty * price;
  const currency = opts.currency ?? 'USD';
  const paymentMethod = opts.paymentMethod ?? 'TT';
  const status = opts.status ?? 'approved';
  const lineId = `${id}_line_1`;
  const contract: any = {
    kind: 'external',
    paymentMethod,
    paymentNote: paymentMethod === 'LC' ? '即期信用证' : '电汇',
    depositPercent: 0,
    preShipmentPercent: 0,
    incoterm: opts.tradeScope === 'domestic' ? 'EXW' : 'FOB',
    deliveryPlace: '上海',
    poNumber: 'PO-E3-01',
    tolerance: { agreed: true, shortPercent: 0, overPercent: 10 },
    quantityBasis: 'total',
    quantityBasisNote: '按总量',
    confirmationFileIds: [],
  };
  state.orders.push({
    id,
    code,
    type: 'garment',
    tradeScope: opts.tradeScope ?? 'export',
    customerId,
    customer: '测试客户甲',
    season: 'SS26',
    currency,
    amount,
    qty,
    due: '2026-12-30',
    progress: 0,
    state: status === 'approved' ? '已批准待履约' : status === 'void' ? '已作废' : status === 'cancelled' ? '已取消' : '订单草稿',
    tone: 'ok',
    ownerId: 'u_tester',
    owner: '测试经办',
    governance: {
      status,
      effectiveVersion: status === 'approved' ? 1 : 0,
      contract,
      rounds: [],
      ...(opts.cancellationPending
        ? { cancellation: { id: 'can_1', status: 'pending', reason: '取消中', requesterId: 'u_other', requesterName: '他人', requestedAt: '2026-10-18T02:00:00Z', reviewerIds: ['u_mgr'] } }
        : {}),
    },
  } as any);
  state.orderLines.push({
    id: lineId,
    orderId: id,
    name: '针织卫衣',
    style: 'ST-E3',
    img: '',
    qty,
    unit: '件',
    price,
    made: 0,
    qc: 0,
  } as any);
  return { orderId: id, lineId };
}

describe('Wave E3 Core Engine Invariants (3 P0 + 6 P1 + 4 P2)', () => {
  it('P0-1: blocks creating/submitting/executing claims on unrecognized pending invoices and blocks finance.receivable.reject when claim/credit exists', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    const { orderId } = seedOrder(state);
    state.files.push({ id: 'f_claim', name: 'evidence.pdf', size: 128, mime: 'application/pdf', at: ctx.now } as any);
    state.invoices.push({
      id: 'inv_pending',
      code: 'INV-P-001',
      orderId,
      order: 'SO-G-26-101',
      customerId: 'cust_e3',
      customer: '测试客户甲',
      amount: 1000,
      open: 1000,
      currency: 'USD',
      issuedAt: '2026-10-15',
      due: '2026-11-15',
      financeStatus: 'pending',
    } as any);

    // 1. Unrecognized pending invoice CANNOT create a claim
    expect(() =>
      applyMistCommand(state, {
        type: 'platform.claim.create',
        payload: { orderId, invoiceId: 'inv_pending', problem: '质量折让', fileIds: ['f_claim'] },
      } as any, ctx),
    ).toThrow(/应收待财务确认/);

    // 2. If a historical claim already points to a pending invoice, finance.receivable.reject MUST block rejecting it
    state.platform.claims.push({
      id: 'clm_legacy',
      code: 'CLM-2026-0001',
      orderId,
      invoiceId: 'inv_pending',
      problem: '遗留客诉',
      fileIds: ['f_claim'],
      state: 'Registered',
      createdAt: ctx.now,
      dispositions: [],
    } as any);
    expect(() =>
      applyMistCommand(state, {
        type: 'finance.receivable.reject',
        payload: { invoiceId: 'inv_pending', reason: '单价有误' },
      } as any, ctx),
    ).toThrow(/客诉|贷项/);
  });

  it('P0-2: settlementAdvanceCreditsMinor deducts already-paid partial bills so settlement advance payment for remaining unbilled amount succeeds without deadlock', () => {
    const authority = { paymentTierReviewerIds: { pay_lt5: ['u_approver'], pay_gt5: ['u_approver'], pay_new_supplier: ['u_approver'] } } as any;
    const ctx = makeCtx('2026-10-20T04:00:00.000Z', { authority });
    const state = createMistState(ctx, 'empty');
    const { orderId, lineId } = seedOrder(state, { currency: 'CNY' });
    state.market.suppliers.push({
      id: 'sup_1', name: '甲工厂', code: 'SUP-01', active: true,
      bankAccounts: [{ id: 'sba_1', state: 'active', currency: 'CNY', accountName: '甲工厂', bankName: '银行甲', accountNo: '62229999', addedAt: '2026-01-01T00:00:00Z' }],
    } as any);
    state.bankAccounts = [{
      id: 'ba_cny', code: 'BA-001', name: '人民币户', bankName: '银行甲', accountNo: '62220001',
      currency: 'CNY', openingDate: '2026-01-01', openingBalance: 100000, createdAt: ctx.now, actor: '财务',
    } as any];
    state.fulfillment.purchases.push({
      id: 'po_1', code: 'PO-26-001', orderId, lineId, supplierId: 'sup_1', supplier: '甲工厂',
      item: '针织卫衣', quantity: 100, unit: '件', price: 10, amount: 1000, currency: 'CNY',
      due: '2026-11-30', state: 'confirmed', received: 100, approval: { status: 'approved' },
    } as any);
    state.payables.settlements.push({
      id: 'st_1', code: 'ST-26-001', purchaseId: 'po_1', purchaseCode: 'PO-26-001', supplierId: 'sup_1', supplier: '甲工厂',
      currency: 'CNY', unit: '件', price: 10, quantity: 100, rejected: 0, amount: 1000, final: false, disputes: [], note: '', fileIds: [],
      state: 'confirmed', receiptIds: [], submitterId: 'u_tester', submittedBy: '跟单', submittedAt: ctx.now,
      confirmation: { actorId: 'u_fin', actor: '财务', at: ctx.now, suggestedPrepayment: 0, prepaymentApplied: 0, adjustReason: '', note: '' },
    } as any);
    // Partial bill B1 = 400 CNY, already fully paid via bill payment
    state.payables.bills.push({
      id: 'bill_1', code: 'AP-26-001', supplierId: 'sup_1', supplier: '甲工厂',
      invoiceNo: 'FP-001', invoiceDate: '2026-10-15', due: '2026-11-15', currency: 'CNY',
      amount: 400, state: 'open', registeredAt: ctx.now, actor: '财务',
      lines: [{ purchaseId: 'po_1', settlementId: 'st_1', amount: 400, linkedAt: ctx.now }],
    } as any);
    state.payables.payments.push({
      id: 'sp_b1', paymentId: 'pay_b1', code: 'PAY-26-001', supplierId: 'sup_1', supplier: '甲工厂',
      date: '2026-10-16', amount: 400, currency: 'CNY', reference: 'REF-B1', fileIds: [],
      createdAt: ctx.now, actor: '出纳', purpose: 'bill',
    } as any);
    state.payables.allocations.push({
      id: 'alloc_b1', supplierPaymentId: 'sp_b1', billId: 'bill_1', amount: 400, currency: 'CNY', at: ctx.now, actor: '出纳',
    } as any);

    // Submit + approve + register settlement advance payment for remaining unbilled 600 CNY -> must NOT deadlock!
    const sub = applyMistCommand(state, {
      type: 'payable.request.submit',
      payload: { purpose: 'settlement', settlementId: 'st_1', amount: 600, reason: '剩余未开票先付', fileIds: [] },
    } as any, ctx);
    const reqId = (sub.result as any).id;
    const dec = applyMistCommand(sub.state, {
      type: 'payable.request.decide',
      payload: { id: reqId, decision: 'approved', note: '同意' },
    } as any, makeCtx('2026-10-20T05:00:00.000Z', { actorId: 'u_approver', actorName: '财务主管', authority }));
    const reg = applyMistCommand(dec.state, {
      type: 'payable.payment.register',
      payload: { requestId: reqId, date: '2026-10-20', amount: 600, reference: 'REF-ST-600', accountId: 'ba_cny', fileIds: [] },
    } as any, ctx);
    expect((reg.result as any).id).toBeTruthy();
  });

  it('P0-3: lc.receipt.link blocks partial-reconcile over-linking beyond honouredAmount AND avoids split-link deadlock when pure LC remainder arrives', () => {
    const ctx = makeCtx('2026-10-20T04:00:00.000Z');
    const state = createMistState(ctx, 'empty');
    const { orderId } = seedOrder(state, { id: 'ord_lc', code: 'SO-LC-1', paymentMethod: 'LC', qty: 100, price: 100 });
    seedOrder(state, { id: 'ord_tt', code: 'SO-TT-2', paymentMethod: 'TT', qty: 100, price: 100 });
    state.invoices.push({
      id: 'inv_lc', code: 'CI-LC-1', orderId, order: 'SO-LC-1', customerId: 'cust_e3', customer: '测试客户甲',
      amount: 10000, open: 9900, currency: 'USD', issuedAt: '2026-10-15', due: '2026-11-15', financeStatus: 'confirmed',
    } as any);
    state.letterOfCredits = [{
      id: 'lc_1', code: 'LC-2026-0001', lcNo: 'LC-E3-001', customerId: 'cust_e3', customer: '测试客户甲',
      orderIds: [orderId], issuingBank: 'Bank A', advisingBank: '', confirmed: false,
      availableBy: 'sight', usanceDays: 0, currency: 'USD', amount: 10000, tolerancePct: 0,
      issueDate: '2026-10-10', latestShipmentDate: '2026-11-10', expiryDate: '2026-12-10', expiryPlace: 'Shanghai',
      presentationDays: 21, partialShipment: true, transhipment: true, documentsRequired: '', note: '', fileIds: [],
      amendments: [],
      presentations: [{
        id: 'pres_1', no: 1, shipmentId: 'shp_1', shipmentCode: 'SHP-1', shipmentDate: '2026-10-15',
        presentedAt: '2026-10-16', deadline: '2026-11-05', amount: 10000, honouredAmount: 10000,
        documents: 'CI/PL/BL', autoDiscrepancies: [], discrepancies: '', result: 'honoured', resultAt: '2026-10-18',
        history: [], createdAt: ctx.now, actor: '单证',
      }],
      createdAt: ctx.now, actor: '单证',
    } as any];

    // Repro A: R1 ($10,000, only $100 reconciled to LC order) + R2 ($9,900) MUST NOT over-link!
    const stateA = structuredClone(state);
    stateA.receipts.push(
      { id: 'r1', code: 'BR-1', date: '2026-10-19', payer: '测试客户甲', amount: 10000, remaining: 9900, currency: 'USD', ref: 'R1', state: 'partial' } as any,
      { id: 'r2', code: 'BR-2', date: '2026-10-19', payer: '测试客户甲', amount: 9900, remaining: 9900, currency: 'USD', ref: 'R2', state: 'unmatched' } as any,
    );
    stateA.allocations.push({ id: 'al_1', receiptId: 'r1', invoiceId: 'inv_lc', amount: 100, currency: 'USD', createdAt: ctx.now, actor: '财务' } as any);
    const linked1 = applyMistCommand(stateA, { type: 'lc.receipt.link', payload: { id: 'lc_1', presentationId: 'pres_1', receiptId: 'r1' } } as any, ctx);
    expect(() =>
      applyMistCommand(linked1.state, { type: 'lc.receipt.link', payload: { id: 'lc_1', presentationId: 'pres_1', receiptId: 'r2' } } as any, ctx),
    ).toThrow(/超过承付金额/);

    // Repro B: mixed R1 ($6,000: $0.01 LC + $5,999.99 non-LC) followed by pure LC R2 ($4,000) MUST NOT deadlock
    const stateB = structuredClone(state);
    stateB.receipts.push(
      { id: 'r_mix', code: 'BR-M1', date: '2026-10-19', payer: '测试客户甲', amount: 6000, remaining: 6000, currency: 'USD', ref: 'M1', state: 'unmatched' } as any,
      { id: 'r_pure', code: 'BR-P2', date: '2026-10-19', payer: '测试客户甲', amount: 4000, remaining: 4000, currency: 'USD', ref: 'P2', state: 'unmatched' } as any,
    );
    stateB.orderFunding.assignments.push(
      { id: 'asg_lc', receiptId: 'r_mix', customerId: 'cust_e3', orderId, amount: 0.01, currency: 'USD', note: 'lc', state: 'active', createdAt: ctx.now, updatedAt: ctx.now, actor: '财务', history: [] } as any,
      { id: 'asg_tt', receiptId: 'r_mix', customerId: 'cust_e3', orderId: 'ord_tt', amount: 5999.99, currency: 'USD', note: 'tt', state: 'active', createdAt: ctx.now, updatedAt: ctx.now, actor: '财务', history: [] } as any,
    );
    const b1 = applyMistCommand(stateB, { type: 'lc.receipt.link', payload: { id: 'lc_1', presentationId: 'pres_1', receiptId: 'r_mix' } } as any, ctx);
    const b2 = applyMistCommand(b1.state, { type: 'lc.receipt.link', payload: { id: 'lc_1', presentationId: 'pres_1', receiptId: 'r_pure' } } as any, ctx);
    expect(b2.state.letterOfCredits![0].presentations[0].receiptIds).toEqual(['r_mix', 'r_pure']);
  });

  it('P1-1, P1-2 & P2-3: locks closed bank accounts, blocks tearing reversal pairs or draining FX sell accounts, guards live fxRevaluations, and rejects zero-CNY fx.lock', () => {
    const ctx = makeCtx('2026-10-20T04:00:00.000Z');
    const state = createMistState(ctx, 'empty');
    state.bankAccounts = [
      { id: 'ba_closed', code: 'BA-001', name: '已销户', bankName: 'B1', accountNo: 'ACC1', currency: 'USD', openingDate: '2026-01-01', openingBalance: 0, closed: { date: '2026-01-10', at: ctx.now, actor: '财务', reason: '销户' }, createdAt: ctx.now, actor: '财务' } as any,
      { id: 'ba_usd', code: 'BA-002', name: '美元户', bankName: 'B1', accountNo: 'ACC2', currency: 'USD', openingDate: '2026-01-01', openingBalance: 0, createdAt: ctx.now, actor: '财务' } as any,
      { id: 'ba_cny', code: 'BA-003', name: '人民币户', bankName: 'B1', accountNo: 'ACC3', currency: 'CNY', openingDate: '2026-01-01', openingBalance: 0, createdAt: ctx.now, actor: '财务' } as any,
    ];

    // P1-1: closed bank account cannot be edited
    expect(() =>
      applyMistCommand(state, {
        type: 'finance.account.save',
        payload: { id: 'ba_closed', name: '已销户', bankName: 'B1', accountNo: 'ACC1', currency: 'EUR', openingDate: '2026-01-20', openingBalance: 50000 },
      } as any, ctx),
    ).toThrow(/已销户/);

    // P2-3: zero localAmount fx.lock rejected
    expect(() =>
      applyMistCommand(state, {
        type: 'finance.fx.lock',
        payload: { date: '2026-10-20', bankName: 'B1', currency: 'USD', amount: 0.01, rate: '0.000001', localCurrency: 'CNY', settleBy: '2026-10-25', ref: 'L-ZERO' },
      } as any, ctx),
    ).toThrow(/锁定本币金额须大于零/);

    // P1-2 Repro A: payment reversal pair cannot be torn apart via finance.account.assign
    const p1 = applyMistCommand(state, {
      type: 'finance.payment.save',
      payload: { date: '2026-10-15', payee: '供应商甲', amount: 500, currency: 'USD', ref: 'P1', accountId: 'ba_usd' },
    } as any, ctx);
    const p1Id = (p1.result as any).id;
    const rev = applyMistCommand(p1.state, {
      type: 'finance.payment.reverse',
      payload: { paymentId: p1Id, reason: '登错' },
    } as any, ctx);
    expect(() =>
      applyMistCommand(rev.state, {
        type: 'finance.account.assign',
        payload: { kind: 'payment', id: p1Id, accountId: null, reason: '撕裂' },
      } as any, ctx),
    ).toThrow(/已冲回付款或反向冲回凭证/);

    // P1-2 Repro B: receipt backing unallocated FX settlement cannot be unbound into negative balance
    const imp = applyMistCommand(state, {
      type: 'finance.importReceipts',
      payload: { accountId: 'ba_usd', receipts: [{ date: '2026-10-15', payer: '测试客户甲', amount: 1000, currency: 'USD', ref: 'R-FX' }] },
    } as any, ctx);
    const recId = imp.state.receipts[0].id;
    const fx = applyMistCommand(imp.state, {
      type: 'finance.fx.settle',
      payload: { date: '2026-10-16', fromAccountId: 'ba_usd', toAccountId: 'ba_cny', amount: 1000, localAmount: 7200, ref: 'FX-1' },
    } as any, ctx);
    expect(() =>
      applyMistCommand(fx.state, {
        type: 'finance.account.assign',
        payload: { kind: 'receipt', id: recId, accountId: null, reason: '解绑' },
      } as any, ctx),
    ).toThrow(/已有结汇卖出/);

    // P1-2 Repro C: live fxRevaluation blocks tampering foreign-currency receipts in that month
    const revalState = structuredClone(imp.state);
    revalState.fxRevaluations = [{ id: 'fxr_1', code: 'FXR-2026-0001', month: '2026-10', date: '2026-10-31', lines: [], currencies: [], unrealized: 0, realized: 0, total: 0, createdAt: ctx.now, actor: '财务' } as any];
    expect(() =>
      applyMistCommand(revalState, {
        type: 'finance.importReceipts',
        payload: { accountId: 'ba_usd', receipts: [{ date: '2026-10-18', payer: '测试客户甲', amount: 200, currency: 'USD', ref: 'R-LATE' }] },
      } as any, ctx),
    ).toThrow(/未作废期末调汇/);
  });

  it('P1-3, P1-4, P1-5, P2-1, P2-2 & P2-4: funding/order/LC/merge/domestic-cap/warehouse/date invariants', () => {
    const ctx = makeCtx('2026-10-20T04:00:00.000Z');
    const state = createMistState(ctx, 'empty');
    seedOrder(state, { id: 'ord_void', code: 'SO-V', status: 'void' });
    seedOrder(state, { id: 'ord_draft', code: 'SO-D', status: 'draft' });
    seedOrder(state, { id: 'ord_lc_pend', code: 'SO-LCP', paymentMethod: 'LC', status: 'approved', cancellationPending: true });
    seedOrder(state, { id: 'ord_exp_cny', code: 'SO-EXP', currency: 'CNY', tradeScope: 'export', status: 'draft' });
    seedOrder(state, { id: 'ord_dom_cny', code: 'SO-DOM', currency: 'CNY', tradeScope: 'domestic', status: 'draft' });
    state.customers.push({ id: 'cust_e3_2', name: '测试客户乙', country: 'US', city: 'NY', currency: 'USD' } as any);
    state.receipts.push({ id: 'r_f', code: 'BR-F1', date: '2026-10-15', payer: '测试客户甲', amount: 5000, remaining: 5000, currency: 'USD', ref: 'F1', state: 'unmatched' } as any);

    // P1-3: funding.assign rejects void order
    expect(() =>
      applyMistCommand(state, {
        type: 'funding.assign',
        payload: { receiptId: 'r_f', customerId: 'cust_e3', orderId: 'ord_void', amount: 1000, note: '定金' },
      } as any, ctx),
    ).toThrow(/已作废或已取消订单不能归属资金/);

    // P1-3 + P2-4: assign to draft -> voidOrder blocked, AND changing customerId in-place blocked
    const asg = applyMistCommand(state, {
      type: 'funding.assign',
      payload: { receiptId: 'r_f', customerId: 'cust_e3', orderId: 'ord_draft', amount: 1000, note: '预收' },
    } as any, ctx);
    const asgId = (asg.result as any).id;
    expect(() =>
      applyMistCommand(asg.state, {
        type: 'order.governance.void',
        payload: { orderId: 'ord_draft', reason: '作废草稿' },
      } as any, ctx),
    ).toThrow(/未释放的客户预收归属/);
    expect(() =>
      applyMistCommand(asg.state, {
        type: 'funding.assign',
        payload: { id: asgId, receiptId: 'r_f', customerId: 'cust_e3_2', orderId: null, amount: 1000, note: '改客户' },
      } as any, ctx),
    ).toThrow(/不能直接更换原归属客户/);

    // P1-4: lc.save rejects order with pending cancellation
    expect(() =>
      applyMistCommand(state, {
        type: 'lc.save',
        payload: {
          input: {
            lcNo: 'LC-PEND-1', issuingBank: 'Bank A', currency: 'USD', amount: 5000,
            orderIds: ['ord_lc_pend'], availableBy: 'sight', issueDate: '2026-10-15',
            latestShipmentDate: '2026-11-15', expiryDate: '2026-12-15',
          },
        },
      } as any, ctx),
    ).toThrow(/正在取消审批中/);

    // P1-5: order.merge rejects merging export + domestic orders
    expect(() =>
      applyMistCommand(state, {
        type: 'order.merge',
        payload: { orderId: 'ord_dom_cny', sourceOrderId: 'ord_exp_cny', reason: '错并' },
      } as any, ctx),
    ).toThrow(/出口订单与纯内销订单不能合并/);

    // P2-1: domestic invoice cap ignores unshipped preparing draft shipment
    const domOrder = state.orders.find(o => o.id === 'ord_dom_cny')!;
    const domLine = state.orderLines.find(l => l.orderId === 'ord_dom_cny')!;
    state.fulfillment.shipments.push({
      id: 'shp_prep', code: 'SHP-P1', state: 'preparing', lines: [{ orderId: domOrder.id, lineId: domLine.id, quantity: 110 }],
    } as any);
    // Contract amount is 100 * 100 = 10,000; 11,000 exceeds cap because preparing shipment has NOT departed
    expect(orderInvoiceCapProblem(state, domOrder, { amount: 11000, allowShippedOverTolerance: true })).toBe('total');

    // P1-6: platform.credit.refund rejects refund date earlier than credit creation date
    const creditState = createMistState(ctx, 'empty');
    seedOrder(creditState, { id: 'ord_cr', code: 'SO-CR-1' });
    creditState.invoices.push({ id: 'inv_cr', code: 'INV-CR', orderId: 'ord_cr', order: 'SO-CR-1', customerId: 'cust_e3', customer: '测试客户甲', amount: 500, open: 500, currency: 'USD', issuedAt: '2026-10-15', due: '2026-11-15', financeStatus: 'confirmed' } as any);
    creditState.platform.credits.push({
      id: 'cn_1', code: 'CN-2026-0001', claimId: 'clm_x', sourceInvoiceId: 'inv_cr', customerId: 'cust_e3',
      currency: 'USD', amount: 100, createdAt: '2026-10-18T04:00:00.000Z',
    } as any);
    expect(() =>
      applyMistCommand(creditState, {
        type: 'platform.credit.refund',
        payload: { creditId: 'cn_1', amount: 50, date: '2026-10-10', reference: 'REF-EARLY' },
      } as any, ctx),
    ).toThrow(/实际退款日期不能早于/);

    // P2-2: lc.cancel rejects date earlier than issueDate
    const lcState = createMistState(ctx, 'empty');
    seedOrder(lcState, { id: 'ord_lc_dt', code: 'SO-LCDT', paymentMethod: 'LC' });
    lcState.letterOfCredits = [{
      id: 'lc_dt', code: 'LC-2026-0009', lcNo: 'LC-DT-1', customerId: 'cust_e3', customer: '测试客户甲',
      orderIds: ['ord_lc_dt'], issuingBank: 'Bank A', advisingBank: '', confirmed: false,
      availableBy: 'sight', usanceDays: 0, currency: 'USD', amount: 5000, tolerancePct: 0,
      issueDate: '2026-10-15', latestShipmentDate: '2026-11-15', expiryDate: '2026-12-15', expiryPlace: 'Shanghai',
      presentationDays: 21, partialShipment: true, transhipment: true, documentsRequired: '', note: '', fileIds: [],
      amendments: [], presentations: [], createdAt: ctx.now, actor: '单证',
    } as any];
    expect(() =>
      applyMistCommand(lcState, {
        type: 'lc.cancel',
        payload: { id: 'lc_dt', date: '2026-10-01', reason: '早于开证日' },
      } as any, ctx),
    ).toThrow(/注销日不能早于 2026-10-15/);

    // P2-4: warehouse with open unreceived returnReceipt cannot be deactivated
    const whState = createMistState(ctx, 'empty');
    whState.fulfillment.warehouses.push({ id: 'wh_ret', code: 'WH-01', name: '退货仓', address: '上海', active: true, custodian: 'company', createdAt: ctx.now, updatedAt: ctx.now } as any);
    whState.platform.claimGoods.push({ id: 'cg_1', claimId: 'clm_1', dispositionId: 'disp_1', orderId: 'ord_1', quantity: 10, receivedQuantity: 0, unit: '件', destination: 'Restock', state: 'AwaitingReturn', events: [] } as any);
    (whState.fulfillment as any).returnReceipts = [{ id: 'rr_1', code: 'RT-2026-0001', claimId: 'clm_1', warehouseId: 'wh_ret', goodsIds: ['cg_1'], createdAt: ctx.now, actorId: 'u_tester', actor: '测试经办' }];
    expect(() =>
      applyMistCommand(whState, {
        type: 'fulfillment.claimInventory.warehouse.save',
        payload: { id: 'wh_ret', code: 'WH-01', name: '退货仓', address: '上海', active: false },
      } as any, ctx),
    ).toThrow(/尚未收齐的退货单/);
  });
});
