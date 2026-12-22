import { describe, it, expect, vi } from 'vitest';
import { applyMistCommand, createMistState, lineAmount, lineAmountMinor, mistBankAccountBalances, mistCommandPermission, type MistContext, type MistState } from './mistWorkspace';
import { MistCommandError } from './mistWorkspacePure';
import { applyPayablesCommand, shortClosureBlocker, supplierSettlements, invoiceableSettlements, payablesCommandPermission, payableBills, payableSources, supplierPayableSummary, supplierPayments, purchasePayableReadback, prepaymentPlans, paymentRequests, purchasePrepaymentReadback, getPayableReviews, payablesCommandPermissions, supplierDeductions, deductibleRecoveries, prepaymentMoves, prepaymentTransferTargets, purchaseContractMinor, purchaseAcceptedMinor } from './mistPayables';
import { getMistReviewTasks } from './mistWorkspace';
import { payablesAging, paymentOutlook, supplierStatement } from './mistPayableViews';
import { settlementAdvanceCreditsMinor, settlementAdvanceRoomMinor, payablesFxPositions, billRecognizedDate, settlementSuggestedPrepaymentMinor, settlementCreditsMinor, roundHalfUpDivBig, settlementDeductionMinor, settlementNetMinor, purchaseInvoicedMinor, billPaidMinor, billDeductedMinor, billOpenMinor, settlementInvoicedMinor, planRequestedMinor, legacyPaymentPlanOptions, backfillBillOptions, paymentRequestRate } from './mistPayables';
import { orderActualCost } from './mistOrderCost';
import { assertClosedPeriodsUntouched } from './mistPeriodClose';
import { ACCOUNTS, monthlyVouchers } from './mistVoucherExport';

function ctx(actorName = '财务-林', now = '2026-10-14T02:00:00.000Z'): MistContext { let n = 0; return { id: () => `ap-${actorName}-${++n}`, now, actorName, actorId: actorName } as MistContext; }
const today = '2026-10-14';
function demo() {
  const c = ctx(), state = createMistState(c, 'demo');
  state.payables!.bills = []; // 演示数据自带一张出口退税用的成品专票；本组用例从没有票据开始编号与核对。
  const po1 = state.fulfillment.purchases[0]!; // 华盛毛纺 2400 米 × 46.5 = 111600 CNY
  const draft = state.fulfillment.purchases.find(p => p.state === 'draft' && p.supplierId === po1.supplierId)!;
  const po2 = state.fulfillment.purchases[1]!;
  return { c, state, po1, po2, draft };
}
let seq = 0;
const run = (s: MistState, command: any) => applyMistCommand(s, command, { ...ctx(), id: () => `ap-run-${++seq}` });
const bill = (supplierId: string, lines: Array<{ purchaseId: string; amount: number }>, extra: Record<string, unknown> = {}) => ({ type: 'payable.bill.register', payload: { supplierId, invoiceNo: 'VAT-001', invoiceDate: '2026-10-10', currency: 'CNY', amount: lines.reduce((n, l) => n + l.amount, 0), taxAmount: 0, taxRate: '13%', lines, due: '2026-11-09', dueBasis: '合同：到货验收后 30 天', ...extra } });

describe('供应商票据登记', () => {
  it('材料合同三单匹配：不关联结算的票额不超过已验收货值，超出须登记“待关联结算”且不能申请付款', () => {
    const { state, po1 } = demo(); // 到货 2400 米，色差退回 20 米，实收合格 2380 米
    expect(payableSources(state).find(r => r.purchase.id === po1.id)).toMatchObject({ uninvoiced: 111600, accepted: 110670, acceptedUninvoiced: 110670 });
    const err = (s: MistState, cmd: any) => { try { run(s, cmd); return ''; } catch (e: any) { return e.message as string; } };
    expect(err(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 111600 }]))).toContain('已验收货值 110,670.00 CNY');
    const { state: s1 } = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 110670 }]));
    expect(payableSources(s1).find(r => r.purchase.id === po1.id)).toMatchObject({ uninvoiced: 930, acceptedUninvoiced: 0 });
    expect(err(s1, { ...bill(po1.supplierId, [{ purchaseId: po1.id, amount: 930 }]), payload: { ...bill(po1.supplierId, [{ purchaseId: po1.id, amount: 930 }]).payload, invoiceNo: 'VAT-002' } })).toContain('待关联结算');
    const held = bill(po1.supplierId, [{ purchaseId: po1.id, amount: 930 }]); (held.payload.lines[0] as any).awaitingSettlement = true; held.payload.invoiceNo = 'VAT-002';
    const { state: s2, result } = run(s1, held);
    expect(payableBills(s2, today).find(x => x.id === result.id)).toMatchObject({ held: true });
  });
  it('财务权限；已批准合同才能登记，票据形成应付，合同剩余待登记同步减少', () => {
    const { state, po1 } = demo();
    expect(mistCommandPermission(bill(po1.supplierId, []) as any)).toBe('invoices:write');
    expect(payableSources(state).find(r => r.purchase.id === po1.id)!.uninvoiced).toBe(111600);
    const { state: s1, result } = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 33480 }], { taxAmount: 3851.68 }));
    const b = payableBills(s1, today).find(x => x.id === result.id)!;
    expect(b).toMatchObject({ code: 'AP-2610-001', supplier: '华盛毛纺', amount: 33480, paid: 0, open: 33480, status: 'unpaid', terms: [po1.terms] });
    expect(payableSources(s1).find(r => r.purchase.id === po1.id)).toMatchObject({ invoiced: 33480, uninvoiced: 78120 });
    expect(purchasePayableReadback(s1, po1.id, today)).toHaveLength(1);
    expect(s1.payments.length).toBe(state.payments.length);
  });
  it('拒绝：草稿合同、别家合同、币种不同、合计不等、超合同额、重复发票号、未来日期、税额大于合计', () => {
    const { state, po1, po2, draft } = demo();
    const err = (cmd: any) => { try { run(state, cmd); return ''; } catch (e: any) { return e.message as string; } };
    expect(err(bill(po1.supplierId, [{ purchaseId: draft.id, amount: 100 }]))).toContain('尚未批准');
    expect(err(bill(po1.supplierId, [{ purchaseId: po2.id, amount: 100 }]))).toContain('不是该供应商');
    expect(err(bill(po1.supplierId, [{ purchaseId: po1.id, amount: 100 }], { currency: 'USD' }))).toContain('币种');
    expect(err(bill(po1.supplierId, [{ purchaseId: po1.id, amount: 100 }], { amount: 120 }))).toContain('合计必须等于');
    expect(err(bill(po1.supplierId, [{ purchaseId: po1.id, amount: 111600.01 }]))).toContain('超过合同金额');
    expect(err(bill(po1.supplierId, [{ purchaseId: po1.id, amount: 100 }], { invoiceDate: '2026-10-15' }))).toContain('未来');
    expect(err(bill(po1.supplierId, [{ purchaseId: po1.id, amount: 100 }], { taxAmount: 101 }))).toContain('税额');
    const { state: s1 } = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 100 }]));
    expect(() => run(s1, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 100 }], { invoiceNo: ' vat-001 ' }))).toThrow('已登记过');
  });
});

// 角色：业务员申请、主管审批、财务付款；审批名单由服务端按申请人解析后放入上下文。
// 分档审批人由服务端按申请人与各档权限重建；本组用例由主管持有金额档，首笔付款加签由总经理另签（两级须不同的人）。
const REVIEWERS = { paymentTierReviewerIds: { pay_lt5: ['主管-周'], pay_gt5: ['主管-周'], pay_new_supplier: ['总经理-沈'] } };
const as = (actor: string, st: MistState, command: any, now = '2026-10-14T02:00:00.000Z') => applyMistCommand(st, command, { ...ctx(actor, now), id: () => `ap-${actor}-${++seq}`, authority: { supplier: {}, ...REVIEWERS } } as MistContext);
const err = (fn: () => unknown) => { try { fn(); return ''; } catch (e: any) { return e.message as string; } };
const billRequest = (supplierId: string, lines: Array<{ billId: string; amount: number }>, reason = '到期付款') => ({ type: 'payable.request.submit', payload: { purpose: 'bill', supplierId, currency: 'CNY', lines, reason } });
const decide = (id: string, decision: 'approved' | 'rejected' = 'approved', note = '核对合同与票据，同意') => ({ type: 'payable.request.decide', payload: { id, decision, note } });
/** 主管逐级签完所有档位（首笔付款为两级）。 */
const review = (st: MistState, id: string, decision: 'approved' | 'rejected' = 'approved', note?: string) => { let r = { state: st } as ReturnType<typeof as>; do { const who = getPayableReviews(r.state).find(t => t.entityId === id)!.reviewerIds[0]; r = as(who, r.state, decide(id, decision, note)); } while (r.state.payables!.requests!.find(x => x.id === id)!.state === 'pending'); return r; };
/** 申请 → 主管批准 → 财务按申请登记实付。 */
function approvedPay(st: MistState, supplierId: string, lines: Array<{ billId: string; amount: number }>, reference: string) {
  const req = as('业务-王', st, billRequest(supplierId, lines)); const ok = review(req.state, String(req.result.id));
  const amount = lines.reduce((n, l) => n + l.amount, 0);
  const paid = as('财务-林', ok.state, { type: 'payable.payment.register', payload: { requestId: req.result.id, date: '2026-10-14', amount, reference, allocations: lines } });
  return { state: paid.state, requestId: String(req.result.id), paymentId: String(paid.result.id), applied: paid.result.applied };
}

describe('付款申请与主管审批', () => {
  it('付款账户：选填；选了须同币种未销户，付款计入该公司账户余额，冲回也回到该账户', () => {
    const { state, po1 } = demo();
    let s = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 30000 }])).state;
    s = as('财务-林', s, { type: 'finance.account.save', payload: { name: '基本户', bankName: '测试银行', accountNo: 'BASIC-CNY-001', currency: 'CNY', openingDate: '2026-01-01', openingBalance: 100000 } }).state;
    s = as('财务-林', s, { type: 'finance.account.save', payload: { name: '美元户', bankName: '测试银行', accountNo: 'USD-001', currency: 'USD', openingDate: '2026-01-01', openingBalance: 0 } }).state;
    const cny = s.bankAccounts!.find(a => a.currency === 'CNY')!, usd = s.bankAccounts!.find(a => a.currency === 'USD')!;
    const a = payableBills(s, today)[0], req = as('业务-王', s, billRequest(po1.supplierId, [{ billId: a.id, amount: 30000 }])), id = String(req.result.id);
    s = review(req.state, id).state;
    const pay = (accountId?: string) => as('财务-林', s, { type: 'payable.payment.register', payload: { requestId: id, date: '2026-10-14', amount: 30000, reference: 'BANK-ACC', accountId, allocations: [{ billId: a.id, amount: 30000 }] } });
    expect(err(() => pay(usd.id))).toContain('币种');
    expect(err(() => pay('missing'))).toContain('付款账户不存在');
    const paid = pay(cny.id).state;
    expect(mistBankAccountBalances(paid).accounts.find(x => x.account.id === cny.id)!.balance).toBe(70000);
    expect(mistBankAccountBalances(paid).unassigned.payments).toBe(mistBankAccountBalances(s).unassigned.payments);
    const sp = paid.payables!.payments.at(-1)!;
    const reversed = as('财务-林', paid, { type: 'payable.payment.reverse', payload: { supplierPaymentId: sp.id, reason: '流水号录错，冲回重登' } }).state;
    expect(mistBankAccountBalances(reversed).accounts.find(x => x.account.id === cny.id)!.balance).toBe(100000);
    expect(pay().state.payments.at(-1)!.accountId).toBeUndefined();
  });
  it('收款账户：财务登记并核实；申请冻结账户并写入审批快照；批准后账户变更则不能按原申请付款', () => {
    const { state, po1 } = demo();
    expect(mistCommandPermission({ type: 'market.supplier.bank.save', payload: {} } as any)).toBe('invoices:write');
    const bank = (st: MistState, accountNo: string, verification = '致电供应商财务张敏（合同所列电话）确认') => as('财务-林', st, { type: 'market.supplier.bank.save', payload: { supplierId: po1.supplierId, currency: 'CNY', accountName: '华盛毛纺有限公司', bankName: '工商银行嘉兴分行', accountNo, verification } });
    expect(err(() => bank(state, '12'))).toContain('账号格式');
    expect(err(() => bank(state, '1204 0012 3456 7788', '已核'))).toContain('核实方式');
    state.market.suppliers.find(x => x.id === po1.supplierId)!.bankAccounts = [];
    let s = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 30000 }])).state;
    const a = payableBills(s, today)[0];
    // 没有已核实的收款账户不能申请：审批人须看到钱付到哪里。
    expect(err(() => as('业务-王', s, billRequest(po1.supplierId, [{ billId: a.id, amount: 100 }])))).toContain('未登记 CNY 收款账户');
    s = bank(s, '1204 0012 3456 7788', '致电供应商财务张敏（合同所列电话）确认').state;
    const req = as('业务-王', s, billRequest(po1.supplierId, [{ billId: a.id, amount: 30000 }]));
    s = req.state; const id = String(req.result.id);
    expect(getMistReviewTasks(s).find(t => t.id === 'payment:' + id)!.details.find(d => d.label === '收款账户')!.value).toMatch(/华盛毛纺有限公司 · 工商银行嘉兴分行 · 12040012345677 88|华盛毛纺有限公司 · 工商银行嘉兴分行 · 1204001234567788（30 天内新增或变更/);
    s = review(s, id).state;
    const changed = as('财务-林', s, { type: 'market.supplier.bank.save', payload: { supplierId: po1.supplierId, currency: 'CNY', accountName: '华盛毛纺有限公司', bankName: '农业银行嘉兴分行', accountNo: '1900011122233344', verification: '供应商盖章变更函 + 致电张敏核实' } }).state;
    expect(changed.market.suppliers.find(x => x.id === po1.supplierId)!.bankAccounts!.map(x => x.state)).toEqual(['replaced', 'active']);
    const pay = (st: MistState) => as('财务-林', st, { type: 'payable.payment.register', payload: { requestId: id, date: '2026-10-14', amount: 30000, reference: 'BANK-1', allocations: [{ billId: a.id, amount: 30000 }] } });
    expect(err(() => pay(changed))).toContain('收款账户在申请后已变更');
    expect(() => pay(s)).not.toThrow();
    // 规则生效前批准、未冻结账户的申请：不能付款，须撤回后按现有账户重新审批。
    const legacy = structuredClone(s); delete legacy.payables!.requests!.find(r => r.id === id)!.payee;
    expect(err(() => pay(legacy))).toContain('审批时未冻结收款账户');
    // 停用：只停在用账户，须写原因；停用后按原申请不能付款，同币种可再登记新账户。
    expect(mistCommandPermission({ type: 'market.supplier.bank.disable', payload: {} } as any)).toBe('invoices:write');
    const accounts = changed.market.suppliers.find(x => x.id === po1.supplierId)!.bankAccounts!;
    const disable = (st: MistState, accountId: string, reason = '供应商来函该账户已销户') => as('财务-林', st, { type: 'market.supplier.bank.disable', payload: { supplierId: po1.supplierId, accountId, reason } });
    expect(err(() => disable(changed, accounts[0].id))).toContain('已不在使用中');
    expect(err(() => disable(changed, accounts[1].id, '错'))).toContain('停用原因');
    const off = disable(s, s.market.suppliers.find(x => x.id === po1.supplierId)!.bankAccounts!.find(x => x.state === 'active')!.id).state;
    const row = off.market.suppliers.find(x => x.id === po1.supplierId)!;
    expect(row.bankAccounts!.map(x => x.state)).toEqual(['disabled']);
    expect(row.bankAccounts![0]).toMatchObject({ disabledBy: '财务-林', disableReason: '供应商来函该账户已销户' });
    expect(err(() => pay(off))).toContain('收款账户在申请后已变更');
    expect(bank(off, '1900011122233344').state.market.suppliers.find(x => x.id === po1.supplierId)!.bankAccounts!.map(x => x.state)).toEqual(['disabled', 'active']);
  });
  it('权限沿用矩阵：申请需付款申请创建权，审批需付款申请审批权；没有已批准申请不能登记任何付款', () => {
    expect(mistCommandPermission({ type: 'payable.request.submit', payload: {} } as any)).toBe('finance:payment_request:create');
    expect(mistCommandPermission({ type: 'payable.request.decide', payload: {} } as any)).toBe('finance:payment_request:approve');
    expect(mistCommandPermission({ type: 'payable.plan.register', payload: {} } as any)).toBe('invoices:write');
    expect(payablesCommandPermissions({ type: 'payable.payment.reverse', payload: {} } as any)).toEqual(['vouchers:write', 'invoices:reconcile']);
    const { state, po1 } = demo();
    expect(err(() => run(state, { type: 'payable.payment.register', payload: { supplierId: po1.supplierId, date: '2026-10-13', amount: 100, currency: 'CNY', reference: 'B-1' } }))).toContain('须先提交付款申请');
  });
  it('票据付款：申请冻结快照进入主管收件箱；未批准不能付；批准后按申请付款并分配，金额 / 分配不一致拒绝', () => {
    const { state, po1 } = demo();
    let s = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 30000 }])).state;
    s = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 20000 }], { invoiceNo: 'VAT-002' })).state;
    const [a, b] = payableBills(s, today);
    expect(err(() => applyMistCommand(s, billRequest(po1.supplierId, [{ billId: a.id, amount: 100 }]) as any, ctx('业务-王')))).toContain('没有可审批');
    const req = as('业务-王', s, billRequest(po1.supplierId, [{ billId: a.id, amount: 30000 }, { billId: b.id, amount: 10000 }]));
    s = req.state; const id = String(req.result.id);
    const task = getMistReviewTasks(s).find(t => t.id === 'payment:' + id)!;
    expect(task).toMatchObject({ kind: 'payment', status: 'pending', reviewerIds: ['主管-周', '总经理-沈'], requesterId: '业务-王', requiredPermission: 'finance:payment_request:approve' });
    expect(task.details.find(d => d.label === '本次申请金额')!.value).toBe('40,000.00 CNY');
    // 同一张票不能被第二份未付申请重复占用
    expect(err(() => as('业务-王', s, billRequest(po1.supplierId, [{ billId: a.id, amount: 1 }])))).toContain('可申请金额');
    const pay = (st: MistState, extra: Record<string, unknown> = {}) => as('财务-林', st, { type: 'payable.payment.register', payload: { requestId: id, date: '2026-10-14', amount: 40000, reference: 'BANK-778', allocations: [{ billId: a.id, amount: 30000 }, { billId: b.id, amount: 10000 }], ...extra } });
    expect(err(() => pay(s))).toContain('尚未经主管批准');
    expect(err(() => as('业务-王', s, decide(id)))).toContain('有效审批主管');
    expect(err(() => applyMistCommand(s, decide(id) as any, { ...ctx('主管-周'), authority: { supplier: {}, paymentTierReviewerIds: {} } } as MistContext))).toContain('有效审批主管');
    s = review(s, id).state;
    expect(getPayableReviews(s)[0].status).toBe('approved');
    expect(s.notifications.filter(n => n.target.id === id).map(n => n.target)).toContainEqual({ view: 'payment-vouchers', section: 'payables', id });
    expect(s.notifications.some(n => n.target.view === 'payables')).toBe(false);
    expect(err(() => pay(s, { amount: 39999 }))).toContain('须与已批准申请一致');
    expect(err(() => pay(s, { allocations: [{ billId: a.id, amount: 40000 }] }))).toContain('须与已批准申请');
    expect(err(() => pay(s, { date: '2026-10-13' }))).toContain('早于主管批准');
    const r = pay(s); s = r.state; expect(r.result.applied).toBe(2);
    expect(payableBills(s, today).find(x => x.id === a.id)!.status).toBe('paid');
    expect(payableBills(s, today).find(x => x.id === b.id)).toMatchObject({ status: 'partial', open: 10000 });
    expect(paymentRequests(s)[0]).toMatchObject({ state: 'paid', supplierPaymentId: r.result.id });
    expect(supplierPayments(s)[0]).toMatchObject({ allocated: 40000, unallocated: 0, requestCode: 'PR-2610-001' });
    expect(s.payments.at(-1)).toMatchObject({ payee: '华盛毛纺', amount: 40000, ref: 'BANK-778' });
    expect(err(() => pay(s))).toContain('已登记实付');
  });
  it('退回的申请不能付款；待审批 / 已批准未付可撤回，撤回后释放额度并从待审批中消失', () => {
    const { state, po1 } = demo();
    let s = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 1000 }])).state; const a = payableBills(s, today)[0];
    const r1 = as('业务-王', s, billRequest(po1.supplierId, [{ billId: a.id, amount: 1000 }])); s = review(r1.state, String(r1.result.id), 'rejected', '票据到期日核对不符').state;
    expect(paymentRequests(s)[0].state).toBe('rejected');
    expect(err(() => as('财务-林', s, { type: 'payable.payment.register', payload: { requestId: r1.result.id, date: '2026-10-14', amount: 1000, reference: 'X', allocations: [{ billId: a.id, amount: 1000 }] } }))).toContain('尚未经主管批准');
    const r2 = as('业务-王', s, billRequest(po1.supplierId, [{ billId: a.id, amount: 1000 }])); s = r2.state;
    expect(err(() => run(s, { type: 'payable.bill.void', payload: { id: a.id, reason: '开错' } }))).toContain('先撤回申请');
    s = as('业务-王', s, { type: 'payable.request.cancel', payload: { id: r2.result.id, reason: '供应商要求合并付款' } }).state;
    expect(getPayableReviews(s).some(t => t.entityId === r2.result.id)).toBe(false);
    expect(as('业务-王', s, billRequest(po1.supplierId, [{ billId: a.id, amount: 1000 }])).result.id).toBeTruthy();
  });
});

describe('应付冲正场景回归', () => {
  it('部分核销后仅冲回其中一笔，其他票据、资金与供应商对账余额不变', () => {
    const { state, po1 } = demo();
    let s = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 1000 }])).state;
    s = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 800 }], { invoiceNo: 'PART-2' })).state;
    const [a, b] = payableBills(s, today);
    const paid = approvedPay(s, po1.supplierId, [{ billId: a.id, amount: 600 }, { billId: b.id, amount: 500 }], 'PARTIAL'); s = paid.state;
    const snapshot = supplierStatement(s, po1.supplierId, '2026-10-01', today);
    const allocation = s.payables!.allocations.find(x => x.billId === a.id)!;
    s = run(s, { type: 'payable.allocation.reverse', payload: { allocationId: allocation.id, reason: '对应错误' } }).state;
    expect(payableBills(s, today).find(x => x.id === a.id)).toMatchObject({ paid: 0, open: 1000 });
    expect(payableBills(s, today).find(x => x.id === b.id)).toMatchObject({ paid: 500, open: 300 });
    expect(supplierPayments(s).find(x => x.id === paid.paymentId)).toMatchObject({ allocated: 500, unallocated: 600 });
    expect(supplierStatement(s, po1.supplierId, '2026-10-01', today)).toEqual(snapshot);
    s = run(s, { type: 'payable.payment.reverse', payload: { supplierPaymentId: paid.paymentId, reason: '银行退汇' } }).state;
    expect(s.payables!.reversals!.filter(x => x.targetId === allocation.id)).toHaveLength(1);
    expect(supplierStatement(s, po1.supplierId, '2026-10-01', today)[0].closing).toBe(1800);
    expect(payablesAging(s, today)[0].total).toBe(1800);
    expect(paymentOutlook(s, today).flatMap(w => w.items).filter(x => x.kind === 'bill').map(x => x.amount).sort((a,b) => a-b)).toEqual([800, 1000]);
  });

  it.each(['payable.payment.reverse', 'payable.allocation.reverse'] as const)('%s 不得跨月绕过原付款月份结账，反结账后才可办理', type => {
    const { state, po1 } = demo();
    let s = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 1000 }])).state;
    const paid = approvedPay(s, po1.supplierId, [{ billId: payableBills(s, today)[0].id, amount: 600 }], 'CLOSED'); s = paid.state;
    const now = '2026-11-05T02:00:00Z';
    s = as('财务-林', s, { type: 'finance.period.close', payload: { month: '2026-10', note: '往来核对一致' } }, now).state;
    const command = { type, payload: { supplierPaymentId: paid.paymentId, allocationId: s.payables!.allocations[0].id, reason: '对应错误' } };
    const before = structuredClone(s);
    expect(() => as('财务-林', s, command, now)).toThrow('2026-10 已结账');
    expect(s).toEqual(before);
    s = as('财务-林', s, { type: 'finance.period.reopen', payload: { month: '2026-10', reason: '更正往来' } }, now).state;
    expect(as('财务-林', s, command, now).result.id).toBeTruthy();
  });

  it('已结账十月的未分配供应商付款允许在十一月分配到新票据，十月旧分配冲回仍拦截', () => {
    const { state, po1 } = demo();
    let s = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 1000 }], { invoiceNo: 'OCT-A' })).state;
    const octBill = payableBills(s, today)[0];
    // 10 月付款 1000，其中 600 分配给 OCT-A，剩余 400 未分配（先部分冲回或直接登记 1000 并分 600）
    const paid = approvedPay(s, po1.supplierId, [{ billId: octBill.id, amount: 1000 }], 'OCT-UNALLOC'); s = paid.state;
    const origAlloc = s.payables!.allocations[0];
    s = run(s, { type: 'payable.allocation.reverse', payload: { allocationId: origAlloc.id, reason: '改部分分配' } }).state;
    s = run(s, { type: 'payable.payment.allocate', payload: { supplierPaymentId: paid.paymentId, allocations: [{ billId: octBill.id, amount: 600 }] } }).state;
    const octKeptAlloc = s.payables!.allocations.at(-1)!;
    expect(supplierPayments(s).find(x => x.id === paid.paymentId)).toMatchObject({ allocated: 600, unallocated: 400 });

    // 11 月初结账 2026-10
    const novNow = '2026-11-05T02:00:00Z';
    s = as('财务-林', s, { type: 'finance.period.close', payload: { month: '2026-10', note: '十月结账' } }, novNow).state;

    // 10 月旧分配仍不可冲回
    expect(() => as('财务-林', s, { type: 'payable.allocation.reverse', payload: { allocationId: octKeptAlloc.id, reason: '错分' } }, novNow)).toThrow('2026-10 已结账');

    // 11 月新票据登记并用 10 月未分配余款 400 分配：放行且结清
    s = as('财务-林', s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 400 }], { invoiceNo: 'NOV-B', invoiceDate: '2026-11-05', due: '2026-12-05' }), novNow).state;
    const novBill = payableBills(s, '2026-11-05').find(b => b.invoiceNo === 'NOV-B')!;
    s = as('财务-林', s, { type: 'payable.payment.allocate', payload: { supplierPaymentId: paid.paymentId, allocations: [{ billId: novBill.id, amount: 400 }] } }, novNow).state;
    expect(payableBills(s, '2026-11-05').find(b => b.id === novBill.id)).toMatchObject({ paid: 400, open: 0 });
    expect(supplierPayments(s).find(x => x.id === paid.paymentId)).toMatchObject({ allocated: 1000, unallocated: 0 });
  });
});

describe('合同预付款计划与预付', () => {
  it('财务按合同登记预付计划；申请经批准后实付，预付挂在合同上不分配到票据，也不减少票据应付', () => {
    const { state, po1, draft } = demo();
    const plan = (st: MistState, amount: number, purchaseId = po1.id) => run(st, { type: 'payable.plan.register', payload: { purchaseId, amount, trigger: '合同签订后 7 天内', basis: '合同第 5 条：30% 预付，余款按结算' } });
    expect(err(() => plan(state, 100, draft.id))).toContain('尚未批准');
    expect(err(() => plan(state, 111600.01))).toContain('超过合同金额');
    let s = plan(state, 33480).state; const pp = prepaymentPlans(s)[0];
    expect(pp).toMatchObject({ code: 'PPL-2610-001', amount: 33480, requested: 0, available: 33480 });
    const ask = (st: MistState, amount: number) => as('业务-王', st, { type: 'payable.request.submit', payload: { purpose: 'prepayment', planId: pp.id, amount, reason: '合同已回签，按条款申请预付' } });
    expect(err(() => ask(s, 33480.01))).toContain('剩余可申请');
    const req = ask(s, 33480); s = req.state; const id = String(req.result.id);
    expect(getPayableReviews(s)[0].details.find(d => d.label === '预付款计划')!.value).toContain('合同签订后 7 天内');
    expect(err(() => ask(s, 1))).toContain('剩余可申请');
    expect(err(() => run(s, { type: 'payable.plan.cancel', payload: { id: pp.id, reason: 'x' } }))).toContain('已有付款申请');
    s = review(s, id).state;
    expect(err(() => as('财务-林', s, { type: 'payable.payment.register', payload: { requestId: id, date: '2026-10-14', amount: 33480, reference: 'BANK-PP', allocations: [{ billId: 'x', amount: 1 }] } }))).toContain('不能分配到票据');
    const paid = as('财务-林', s, { type: 'payable.payment.register', payload: { requestId: id, date: '2026-10-14', amount: 33480, reference: 'BANK-PP' } }); s = paid.state;
    expect(supplierPayments(s)[0]).toMatchObject({ purpose: 'prepayment', prepaid: 33480, unallocated: 0, purchaseId: po1.id });
    expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ planned: 33480, paid: 33480 });
    expect(err(() => run(s, { type: 'payable.payment.allocate', payload: { supplierPaymentId: paid.result.id, allocations: [{ billId: 'x', amount: 1 }] } }))).toContain('结算确认后抵扣');
    expect(err(() => run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 61310 }], { invoiceNo: 'VAT-9' })))).toContain('须关联已确认结算');
    expect(supplierPayableSummary(s, today)).toMatchObject([{ supplierId: po1.supplierId, open: 0, prepaid: 33480, unallocated: 0 }]);
    expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ paid: 33480, applied: 0, available: 33480 });
  });
});

describe('财务冲回：保留原记录，另记反向记录', () => {
  it('冲回付款：连带冲回分配，票据恢复未付，收付款记录记负数，申请回到已批准待付，可按原申请重新登记', () => {
    const { state, po1 } = demo();
    let s = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 1000 }])).state; const a = payableBills(s, today)[0];
    const p = approvedPay(s, po1.supplierId, [{ billId: a.id, amount: 1000 }], 'BANK-1'); s = p.state;
    expect(err(() => run(s, { type: 'payable.bill.void', payload: { id: a.id, reason: '开错' } }))).toContain('先冲回');
    expect(err(() => as('财务-林', s, { type: 'payable.payment.reverse', payload: { supplierPaymentId: p.paymentId, reason: '' } }))).toContain('冲回原因');
    s = as('财务-林', s, { type: 'payable.payment.reverse', payload: { supplierPaymentId: p.paymentId, reason: '流水号录错，银行实际未付' } }).state;
    expect(s.payables!.payments).toHaveLength(1); expect(s.payables!.allocations).toHaveLength(1);
    expect(s.payables!.reversals!.map(r => r.kind).sort()).toEqual(['allocation', 'payment']);
    expect(payableBills(s, today)[0]).toMatchObject({ status: 'unpaid', open: 1000 });
    expect(supplierPayments(s)[0]).toMatchObject({ allocated: 0, unallocated: 0, reversed: { reason: '流水号录错，银行实际未付' } });
    expect(s.payments.at(-1)).toMatchObject({ amount: -1000, ref: expect.stringContaining('冲回') });
    expect(paymentRequests(s)[0]).toMatchObject({ state: 'approved', paymentHistory: [p.paymentId] });
    expect(err(() => as('财务-林', s, { type: 'payable.payment.reverse', payload: { supplierPaymentId: p.paymentId, reason: '再冲' } }))).toContain('已冲回');
    const again = as('财务-林', s, { type: 'payable.payment.register', payload: { requestId: p.requestId, date: '2026-10-14', amount: 1000, reference: 'BANK-1', allocations: [{ billId: a.id, amount: 1000 }] } });
    expect(payableBills(again.state, today)[0].status).toBe('paid');
  });
  it('冲回分配：金额回到这笔付款的未分配，可重新分配；作废前须冲回', () => {
    const { state, po1 } = demo();
    let s = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 1000 }])).state;
    s = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 800 }], { invoiceNo: 'VAT-002' })).state;
    const [a, b] = payableBills(s, today);
    const p = approvedPay(s, po1.supplierId, [{ billId: a.id, amount: 800 }], 'BANK-2'); s = p.state;
    const alloc = s.payables!.allocations[0].id;
    s = as('财务-林', s, { type: 'payable.allocation.reverse', payload: { allocationId: alloc, reason: '应分到 VAT-002' } }).state;
    expect(supplierPayments(s)[0]).toMatchObject({ allocated: 0, unallocated: 800 });
    expect(supplierPayableSummary(s, today).find(x => x.supplierId === po1.supplierId)).toMatchObject({ unallocated: 800 });
    expect(err(() => as('财务-林', s, { type: 'payable.allocation.reverse', payload: { allocationId: alloc, reason: 'x' } }))).toContain('已冲回');
    s = run(s, { type: 'payable.payment.allocate', payload: { supplierPaymentId: p.paymentId, allocations: [{ billId: b.id, amount: 800 }] } }).state;
    expect(payableBills(s, today).find(x => x.id === b.id)!.status).toBe('paid');
    const voided = run(s, { type: 'payable.bill.void', payload: { id: a.id, reason: '票面开错' } }).state;
    expect(payableBills(voided, today).find(x => x.id === a.id)!.status).toBe('void');
  });
  it('拒绝跨供应商、跨币种与超额申请', () => {
    const { state, po1, po2 } = demo();
    let s = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 1000 }])).state;
    s = run(s, bill(po2.supplierId, [{ purchaseId: po2.id, amount: 200 }], { invoiceNo: 'BT-1' })).state;
    const a = payableBills(s, today).find(x => x.supplierId === po1.supplierId)!, other = payableBills(s, today).find(x => x.supplierId === po2.supplierId)!;
    expect(err(() => as('业务-王', s, billRequest(po1.supplierId, [{ billId: other.id, amount: 100 }])))).toContain('供应商或币种');
    expect(err(() => as('业务-王', s, { ...billRequest(po1.supplierId, [{ billId: a.id, amount: 100 }]), payload: { ...billRequest(po1.supplierId, [{ billId: a.id, amount: 100 }]).payload, currency: 'USD' } }))).toContain('供应商或币种');
    expect(err(() => as('业务-王', s, billRequest(po1.supplierId, [{ billId: a.id, amount: 1000.5 }])))).toContain('可申请金额');
  });
});

describe('结算确认、预付抵扣与票据关联', () => {
  let rc = 0;
  const receive = (st: MistState, purchaseId: string, quantity: number, rejected = 0) => { const id = 'rcpt-' + (++rc); st.fulfillment.receipts.push({ id, purchaseId, quantity, rejected, destination: 'warehouse', location: '嘉兴仓', date: '2026-10-13', evidence: '收货单', fileIds: [], actor: '仓库', createdAt: '2026-10-13T02:00:00.000Z' } as any); return id; };
  function prepaid() {
    const { state, po1, po2 } = demo();
    let s = run(state, { type: 'payable.plan.register', payload: { purchaseId: po1.id, amount: 33480, trigger: '合同签订后 7 天内', basis: '合同第 5 条' } }).state;
    const planId = prepaymentPlans(s)[0].id;
    const req = as('业务-王', s, { type: 'payable.request.submit', payload: { purpose: 'prepayment', planId, amount: 33480, reason: '按合同申请预付' } }); s = req.state;
    s = review(s, String(req.result.id)).state;
    const paid = as('财务-林', s, { type: 'payable.payment.register', payload: { requestId: req.result.id, date: '2026-10-14', amount: 33480, reference: 'BANK-PP' } }); s = paid.state;
    return { s, po1, po2, prepaymentId: String(paid.result.id) };
  }
  const submit = (st: MistState, purchaseId: string, receiptIds: string[], extra: Record<string, unknown> = {}, actor = '业务-王') => as(actor, st, { type: 'payable.settlement.submit', payload: { purchaseId, receiptIds, ...extra } });
  const confirm = (st: MistState, id: string, prepaymentApplied: number, extra: Record<string, unknown> = {}, actor = '财务-林') => as(actor, st, { type: 'payable.settlement.confirm', payload: { id, prepaymentApplied, ...extra } });
  /** B5：复核须对每一笔已登记争议逐笔决策；不采纳必须写理由。 */
  const decide = (st: MistState, id: string, decision: 'adopted' | 'declined' = 'adopted', reason = '供方书面同意折让') => (st.payables!.settlements!.find(x => x.id === id)!.disputes).map(d => ({ disputeId: d.id, decision, reason }));

  const allowanceEvidence = (s: MistState) => { s.files.push({ id: 'allowance-agreement', name: 'factory-allowance.txt', mimeType: 'text/plain', size: 4, storageKey: 'unit/allowance', createdAt: '2026-10-14T02:00:00.000Z' } as any); };
  it('财务确认扣款后按净额开票、完整抵预付及付款，不把已扣部分继续暂估为成本', () => {
    let { s, po1 } = prepaid(); allowanceEvidence(s);
    const submitted = submit(s, po1.id, [receive(s, po1.id, 2400)], { disputes: [{ description: '供方书面质量折让', amount: 500 }] }); s = submitted.state;
    s = confirm(s, submitted.result.id, 33480, { deductionAmount: 500, deductionFileIds: ['allowance-agreement'], note: '按供方协议确认折让500元，余款按净额办理', disputeDecisions: decide(s, submitted.result.id) }).state;
    const st = supplierSettlements(s).find(x => x.id === submitted.result.id)!;
    expect(st).toMatchObject({ amount: 111600, uninvoiced: 111100, net: 77620, confirmation: { deductionAmount: 500, deductionFileIds: ['allowance-agreement'], prepaymentApplied: 33480 } });
    expect(invoiceableSettlements(s, po1.id)[0].left).toBe(111100); expect(settlementAdvanceRoomMinor(s, st.id)).toBe(7762000);
    expect(payableSources(s).find(x => x.purchase.id === po1.id)).toMatchObject({ contract: 111600, uninvoiced: 111100 });
    expect(orderActualCost(s, po1.orderId, 'period', '2026-10', today).purchases.find(x => x.key === 'est:' + po1.id)?.amount).toBe(111100);
    expect(err(() => run(s, { type: 'payable.plan.register', payload: { purchaseId: po1.id, stage: 'final', amount: 77620.01, trigger: '最终验收后', basis: '已确认净额' } }))).toMatch(/净额/);
    expect(err(() => run(s, bill(po1.supplierId, [{ purchaseId: po1.id, settlementId: st.id, amount: 111100.01 } as any])))).toMatch(/净额|未开票/);
    s = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, settlementId: st.id, amount: 60000 } as any], { invoiceNo: 'NET-A' })).state;
    s = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, settlementId: st.id, amount: 51100 } as any], { invoiceNo: 'NET-B' })).state;
    const bills = payableBills(s, today); expect(bills.reduce((n, x) => n + x.prepaymentCredit, 0)).toBe(33480); expect(bills.reduce((n, x) => n + x.open, 0)).toBe(77620);
    expect(invoiceableSettlements(s, po1.id)).toEqual([]); expect(settlementAdvanceRoomMinor(s, st.id)).toBe(0); expect(payableSources(s).find(x => x.purchase.id === po1.id)!.uninvoiced).toBe(0);
    const cost = orderActualCost(s, po1.orderId, 'period', '2026-10', today); expect(cost.purchases.find(x => x.key === 'pur:' + po1.id)?.amount).toBe(111100); expect(cost.purchases.some(x => x.key === 'est:' + po1.id)).toBe(false);
  });
  it.each([-1, 1.001, 500.01, NaN, Infinity])('拒绝超争议、负数或无效扣款 %s，原待审结算不变', deductionAmount => {
    let { s, po1 } = prepaid(); allowanceEvidence(s); const submitted = submit(s, po1.id, [receive(s, po1.id, 2400)], { disputes: [{ description: '书面折让', amount: 500 }] }); s = submitted.state;
    const before = structuredClone(s.payables!.settlements);
    expect(err(() => confirm(s, submitted.result.id, 33480, { deductionAmount, deductionFileIds: ['allowance-agreement'], note: '核对' }))).toMatch(/扣款/); expect(s.payables!.settlements).toEqual(before);
  });
  it('确认扣款须有复核意见和有效原件，不能把争议登记直接当作已扣款；争议必须逐笔决策', () => {
    let { s, po1 } = prepaid(); allowanceEvidence(s); const submitted = submit(s, po1.id, [receive(s, po1.id, 2400)], { disputes: [{ description: '书面折让', amount: 500 }] }); s = submitted.state;
    const adopt = decide(s, submitted.result.id), decline = decide(s, submitted.result.id, 'declined', '供方未书面同意，本次不扣');
    // B5：什么都没说就全额确认不再允许；不采纳也必须写理由。
    expect(err(() => confirm(s, submitted.result.id, 33480, { note: '按原额确认' }))).toMatch(/未作决定/);
    expect(err(() => confirm(s, submitted.result.id, 33480, { note: '按原额确认', disputeDecisions: [{ disputeId: adopt[0].disputeId, decision: 'declined' }] }))).toMatch(/不采纳理由/);
    expect(err(() => confirm(s, submitted.result.id, 33480, { note: '按原额确认', disputeDecisions: [{ disputeId: adopt[0].disputeId, decision: 'declined', reason: 'x' }, { disputeId: adopt[0].disputeId, decision: 'adopted', reason: '' }] }))).toMatch(/重复决策/);
    expect(err(() => confirm(s, submitted.result.id, 33480, { note: '按原额确认', disputeDecisions: [{ disputeId: 'nope', decision: 'declined', reason: 'x' }] }))).toMatch(/不存在/);
    expect(err(() => confirm(s, submitted.result.id, 33480, { deductionAmount: 500, disputeDecisions: decline }))).toMatch(/没有采纳任何争议/);
    expect(err(() => confirm(s, submitted.result.id, 33480, { note: '采纳但未扣款', disputeDecisions: adopt }))).toMatch(/须确认对应扣款金额/);
    expect(err(() => confirm(s, submitted.result.id, 33480, { deductionAmount: 500, disputeDecisions: adopt }))).toMatch(/复核意见|依据/);
    expect(err(() => confirm(s, submitted.result.id, 33480, { deductionAmount: 500, note: '协议已核', disputeDecisions: adopt }))).toMatch(/原件|文件|依据/);
    expect(err(() => confirm(s, submitted.result.id, 33480, { deductionAmount: 500, deductionFileIds: ['missing'], note: '协议已核', disputeDecisions: adopt }))).toMatch(/附件|文件/);
    const unchanged = confirm(s, submitted.result.id, 33480, { note: '尚未接受争议，按原额确认', disputeDecisions: decline }).state;
    expect(invoiceableSettlements(unchanged, po1.id)[0].left).toBe(111600);
    expect(supplierSettlements(unchanged).find(x => x.id === submitted.result.id)!.confirmation!.disputeDecisions).toEqual([{ disputeId: adopt[0].disputeId, decision: 'declined', reason: '供方未书面同意，本次不扣' }]);
  });
  it('扣后净额小于已付预款时，抵扣上限随之降低，剩余预款保留可退', () => {
    let { s, po1 } = prepaid(); allowanceEvidence(s); const submitted = submit(s, po1.id, [receive(s, po1.id, 2400)], { disputes: [{ description: '供方接受大额质量折让', amount: 80000 }] }); s = submitted.state;
    expect(err(() => confirm(s, submitted.result.id, 33480, { deductionAmount: 80000, deductionFileIds: ['allowance-agreement'], note: '按实际协议', disputeDecisions: decide(s, submitted.result.id) }))).toMatch(/扣后|结算净额/);
    s = confirm(s, submitted.result.id, 31600, { deductionAmount: 80000, deductionFileIds: ['allowance-agreement'], note: '按实际协议', disputeDecisions: decide(s, submitted.result.id) }).state;
    expect(supplierSettlements(s)[0].confirmation).toMatchObject({ suggestedPrepayment: 31600, prepaymentApplied: 31600 }); expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ applied: 31600, available: 1880, residualAfterFinal: 1880 });
  });
  it('扣款确认冲回后恢复开票口径与预付，但保留原签认金额和原件历史', () => {
    let { s, po1 } = prepaid(); allowanceEvidence(s); const submitted = submit(s, po1.id, [receive(s, po1.id, 2400)], { disputes: [{ description: '折让待核', amount: 500 }] }); s = submitted.state;
    s = confirm(s, submitted.result.id, 33480, { deductionAmount: 500, deductionFileIds: ['allowance-agreement'], note: '原核对依据', disputeDecisions: decide(s, submitted.result.id) }).state;
    const id = submitted.result.id, original = structuredClone(s.payables!.settlements.find(x => x.id === id)!.confirmation);
    expect(original).toMatchObject({ deductionAmount: 500, deductionFileIds: ['allowance-agreement'] });
    s = as('财务-林', s, { type: 'payable.settlement.reverse', payload: { id, reason: '协议金额需重新核对' } }).state;
    expect(s.payables!.settlements.find(x => x.id === id)).toMatchObject({ state: 'reversed', confirmation: original }); expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ applied: 0, available: 33480 });
    expect(payableSources(s).find(x => x.purchase.id === po1.id)!.uninvoiced).toBe(111600);
  });
  it('已到票金额高于折让后额度时先核对更正票据，不静默改写原票', () => {
    let { s, po1 } = prepaid(); allowanceEvidence(s); const submitted = submit(s, po1.id, [receive(s, po1.id, 2400)], { disputes: [{ description: '价款折让', amount: 500 }] }); s = submitted.state;
    const registered = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 111600, awaitingSettlement: true } as any])); s = registered.state;
    expect(err(() => confirm(s, submitted.result.id, 33480, { deductionAmount: 500, deductionFileIds: ['allowance-agreement'], note: '待核对折让票额', disputeDecisions: decide(s, submitted.result.id) }))).toMatch(/票据金额.*超过/);
    expect(s.payables!.bills.find(x => x.id === registered.result.id)?.amount).toBe(111600);
    s = run(s, { type: 'payable.bill.void', payload: { id: registered.result.id, reason: '供方更正为折让后票额，原票保留' } }).state;
    s = confirm(s, submitted.result.id, 33480, { deductionAmount: 500, deductionFileIds: ['allowance-agreement'], note: '旧票已按实际更正，净额确认', disputeDecisions: decide(s, submitted.result.id) }).state;
    expect(invoiceableSettlements(s, po1.id)[0].left).toBe(111100); expect(s.payables!.bills.find(x => x.id === registered.result.id)?.state).toBe('void');
  });

  it('权限：业务员按合同经办权限提交，财务按核销权限复核、退回、冲回', () => {
    expect(payablesCommandPermission({ type: 'payable.settlement.submit', payload: {} } as any)).toBe('procurement:write');
    expect(payablesCommandPermission({ type: 'payable.settlement.cancel', payload: {} } as any)).toBe('procurement:write');
    for (const type of ['payable.settlement.confirm', 'payable.settlement.return', 'payable.settlement.reverse']) expect(payablesCommandPermission({ type, payload: {} } as any)).toBe('invoices:reconcile');
  });

  it('样例 PO-2026-00001：1000 / 1400 米两批按比例抵扣 13,950 / 19,530，票据关联结算后应付扣除预付，不重复形成应付', () => {
    let { s, po1, prepaymentId } = prepaid();
    const r1 = receive(s, po1.id, 1000, 50), r2 = receive(s, po1.id, 1400);
    const st1 = submit(s, po1.id, [r1], { disputes: [{ description: '色差待确认扣款', amount: 500 }] }); s = st1.state;
    let v = supplierSettlements(s)[0];
    expect(v).toMatchObject({ code: 'ST-2610-001', quantity: 1000, rejected: 50, amount: 46500, final: false, state: 'pending', suggested: 13950, available: 33480 });
    expect(err(() => submit(s, po1.id, [r2]))).toContain('待财务复核');
    expect(err(() => confirm(s, v.id, 13950, {}, '业务-王'))).toContain('本人提交');
    expect(err(() => confirm(s, v.id, 14000, { disputeDecisions: decide(s, v.id, 'declined', '色差在容差内，本次不扣') }))).toContain('调整原因');
    expect(err(() => confirm(s, v.id, 33480.01, { adjustReason: 'x', disputeDecisions: decide(s, v.id, 'declined', '色差在容差内，本次不扣') }))).toContain('剩余可抵扣');
    s = confirm(s, v.id, 13950, { note: '核对收货单', disputeDecisions: decide(s, v.id, 'declined', '色差在容差内，本次不扣') }).state;
    v = supplierSettlements(s)[0];
    expect(v).toMatchObject({ state: 'confirmed', net: 32550, uninvoiced: 46500, disputes: [{ description: '色差待确认扣款', amount: 500 }] });
    expect(v.confirmation).toMatchObject({ suggestedPrepayment: 13950, prepaymentApplied: 13950, adjustReason: '' });
    expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ paid: 33480, applied: 13950, available: 19530 });
    expect(err(() => run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 46500 }])))).toContain('须关联已确认结算');
    expect(err(() => run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 46500.01, settlementId: v.id } as any])))).toContain('不能重复开票');
    s = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 30000, settlementId: v.id } as any], { invoiceNo: 'VAT-A' })).state;
    s = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 16500, settlementId: v.id } as any], { invoiceNo: 'VAT-B' })).state;
    const bills = payableBills(s, today);
    expect(bills.map(b => [b.invoiceNo, b.prepaymentCredit, b.open])).toEqual([['VAT-A', 9000, 21000], ['VAT-B', 4950, 11550]]);
    expect(bills[0].status).toBe('partial');
    expect(invoiceableSettlements(s, po1.id)).toEqual([]);
    expect(err(() => run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 1, settlementId: v.id } as any], { invoiceNo: 'VAT-C' })))).toContain('不能重复开票');
    expect(supplierPayableSummary(s, today)[0]).toMatchObject({ billed: 46500, open: 32550, prepaid: 19530, paid: 0 });
    expect(err(() => as('财务-林', s, { type: 'payable.settlement.reverse', payload: { id: v.id, reason: '数量录错' } }))).toContain('先作废关联票据');
    expect(err(() => submit(s, po1.id, [r1]))).toContain('已在其他结算');
    // 第二批达到合同数量，自动视为最终结算，抵扣剩余全部预付。
    const st2 = submit(s, po1.id, [r2]); s = st2.state;
    const v2 = supplierSettlements(s).find(x => x.id === st2.result.id)!;
    expect(v2).toMatchObject({ quantity: 1400, amount: 65100, final: true, suggested: 19530 });
    s = confirm(s, v2.id, 19530).state;
    expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ applied: 33480, available: 0, residualAfterFinal: 0 });
    expect(err(() => submit(s, po1.id, [receive(s, po1.id, 1)]))).toContain('已完成最终结算');
    expect(err(() => as('财务-林', s, { type: 'payable.payment.reverse', payload: { supplierPaymentId: prepaymentId, reason: '误付' } }))).toContain('先冲回相关记录');
    expect(supplierPayableSummary(s, today)[0].prepaid).toBe(0);
  });

  it('退回、撤回、冲回会释放收货记录；拒收不计结算；短交最终结算后剩余预付单列待处理', () => {
    let { s, po1 } = prepaid();
    const rej = receive(s, po1.id, 0, 30), r1 = receive(s, po1.id, 500);
    expect(err(() => submit(s, po1.id, [rej]))).toContain('拒收数量不计入结算');
    let id = String(submit(s, po1.id, [r1]).result.id); s = submit(s, po1.id, [r1]).state;
    id = supplierSettlements(s)[0].id;
    expect(err(() => as('财务-林', s, { type: 'payable.settlement.cancel', payload: { id, reason: 'x' } }))).toContain('只有提交人');
    s = as('财务-林', s, { type: 'payable.settlement.return', payload: { id, reason: '收货单数量与仓库不符' } }).state;
    expect(supplierSettlements(s).find(x => x.id === id)).toMatchObject({ state: 'returned', returned: { reason: '收货单数量与仓库不符' } });
    const again = submit(s, po1.id, [r1]); s = again.state; id = String(again.result.id);
    s = as('业务-王', s, { type: 'payable.settlement.cancel', payload: { id, reason: '先补质检结论' } }).state;
    // 短交：业务员勾选最终结算，抵扣剩余预付但不超过结算金额，余额单列。
    const fin = submit(s, po1.id, [r1], { final: true }); s = fin.state; id = String(fin.result.id);
    expect(supplierSettlements(s).find(x => x.id === id)).toMatchObject({ final: true, amount: 23250, suggested: 23250 });
    s = confirm(s, id, 23250).state;
    expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ applied: 23250, available: 10230, residualAfterFinal: 10230 });
    s = as('财务-林', s, { type: 'payable.settlement.reverse', payload: { id, reason: '最终结算数量录错' } }).state;
    expect(supplierSettlements(s).find(x => x.id === id)).toMatchObject({ state: 'reversed', reversed: { reason: '最终结算数量录错' } });
    expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ applied: 0, available: 33480, residualAfterFinal: 0 });
    expect(submit(s, po1.id, [r1]).result.id).toBeTruthy();
  });

  it('退回后按更正收货重提，重新计算金额、争议和预付；旧退回记录不可复核', () => {
    let { s, po1 } = prepaid();
    const receiptId = receive(s, po1.id, 500);
    const first = submit(s, po1.id, [receiptId], { disputes: [{ description: '质量待定', amount: 200 }] }); s = first.state;
    s = as('财务-林', s, { type: 'payable.settlement.return', payload: { id: first.result.id, reason: '更正收货数量' } }).state;
    s.fulfillment.receipts.find(r => r.id === receiptId)!.quantity = 400;
    const next = submit(s, po1.id, [receiptId]); s = next.state;
    expect(next.result.id).not.toBe(first.result.id);
    expect(supplierSettlements(s).find(x => x.id === next.result.id)).toMatchObject({ amount: 18600, quantity: 400, disputes: [], suggested: 5580, state: 'pending' });
    expect(s.payables!.settlements!.find(x => x.id === next.result.id)!.confirmation).toBeUndefined();
    expect(() => confirm(s, String(first.result.id), 0)).toThrow('已处理');
    s = confirm(s, String(next.result.id), 5580).state;
    expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ applied: 5580, available: 27900 });
    expect(supplierSettlements(s).find(x => x.id === first.result.id)).toMatchObject({ state: 'returned', amount: 23250, disputes: [{ amount: 200 }], returned: { reason: '更正收货数量' } });
  });

  it('已抵扣预付先冲回结算再冲回付款，付款计划恢复未付额度', () => {
    let { s, po1, prepaymentId } = prepaid();
    s.payables!.plans![0].due = '2026-10-20';
    const submitted = submit(s, po1.id, [receive(s, po1.id, 500)]); s = confirm(submitted.state, String(submitted.result.id), 6975).state;
    expect(() => run(s, { type: 'payable.settlement.cancel', payload: { id: submitted.result.id, reason: '更正' } })).toThrow('只有待复核');
    expect(() => run(s, { type: 'payable.payment.reverse', payload: { supplierPaymentId: prepaymentId, reason: '更正' } })).toThrow('先冲回相关记录');
    s = run(s, { type: 'payable.settlement.reverse', payload: { id: submitted.result.id, reason: '更正' } }).state;
    s = run(s, { type: 'payable.payment.reverse', payload: { supplierPaymentId: prepaymentId, reason: '更正' } }).state;
    expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ paid: 0, applied: 0, available: 0 });
    expect(prepaymentPlans(s)[0]).toMatchObject({ paid: 0 });
    expect(paymentOutlook(s, today).flatMap(w => w.items).filter(x => x.kind === 'plan')).toEqual([expect.objectContaining({ amount: 33480 })]);
  });

  it('已确认结算倒签/已结账月内冲回严格拦截，开放次月冲回合法放行且双月凭证对称、原月记录仍严锁', () => {
    let { s, po1 } = prepaid();
    const submitted = submit(s, po1.id, [receive(s, po1.id, 500)]); s = confirm(submitted.state, String(submitted.result.id), 6975).state;
    const now = '2026-11-05T02:00:00Z';
    s = as('财务-林', s, { type: 'finance.period.close', payload: { month: '2026-10', note: '核对一致' } }, now).state;
    const command = { type: 'payable.settlement.reverse', payload: { id: submitted.result.id, reason: '更正结算' } };
    const before = structuredClone(s);
    // 已结账月内倒签冲回严格拦截，状态不变
    expect(() => as('财务-林', s, command, '2026-10-28T02:00:00Z')).toThrow('2026-10 已结账');
    expect(s).toEqual(before);
    // 开放次月冲回合法放行：释放预付抵扣，10 月保留正向分录、11 月产出对称反向分录
    s = as('财务-林', s, command, now).state;
    expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ applied: 0, available: 33480 });
    const stCode = s.payables!.settlements!.find(x => x.id === submitted.result.id)!.code;
    expect(monthlyVouchers(s, '2026-10').filter(l => l.source === stCode).map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.payable[0], 6975, null],
      [ACCOUNTS.prepayment[0], null, 6975],
    ]);
    expect(monthlyVouchers(s, '2026-11').filter(l => l.source === stCode).map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.prepayment[0], 6975, null],
      [ACCOUNTS.payable[0], null, 6975],
    ]);
    // 10 月原确认记录仍受结账锁保护，11 月结账后 11 月冲回同样锁定
    const tampered = structuredClone(s);
    tampered.payables!.settlements!.find(x => x.id === submitted.result.id)!.confirmation!.prepaymentApplied = 6000;
    expect(() => assertClosedPeriodsUntouched(s, tampered)).toThrow('2026-10 已结账');
    s = as('财务-林', s, { type: 'finance.period.close', payload: { month: '2026-11', note: '十一月结账' } }, '2026-12-05T02:00:00Z').state;
    const tamperedRev = structuredClone(s);
    tamperedRev.payables!.settlements!.find(x => x.id === submitted.result.id)!.reversed!.reason = '改冲回原因';
    expect(() => assertClosedPeriodsUntouched(s, tamperedRev)).toThrow('2026-11 已结账');
  });

  it('发票先于结算到达：先登记为待关联结算并暂挂，不计逾期、不能申请付款；结算确认后关联即可申请', () => {
    let { s, po1 } = prepaid();
    expect(err(() => run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 23250 }])))).toContain('待关联结算');
    const held = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 23250, awaitingSettlement: true } as any], { invoiceNo: 'VAT-H', due: '2026-10-12' })); s = held.state;
    const billId = String(held.result.id);
    let b = payableBills(s, today).find(x => x.id === billId)!;
    expect(b).toMatchObject({ status: 'held', held: true, overdue: false });
    expect(supplierPayableSummary(s, today)[0]).toMatchObject({ billed: 0, open: 0, held: 23250, heldBills: 1 });
    expect(err(() => as('业务-王', s, { type: 'payable.request.submit', payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'CNY', lines: [{ billId, amount: 100 }], reason: '先付' } }))).toContain('等待关联已确认结算');
    const r1 = receive(s, po1.id, 500);
    const st = submit(s, po1.id, [r1]); s = st.state;
    expect(err(() => as('财务-林', s, { type: 'payable.bill.link', payload: { id: billId, links: [{ purchaseId: po1.id, settlementId: st.result.id }] } }))).toContain('尚未经财务确认');
    s = confirm(s, String(st.result.id), 6975).state;
    expect(mistCommandPermission({ type: 'payable.bill.link', payload: {} } as any)).toBe('invoices:write');
    s = as('财务-林', s, { type: 'payable.bill.link', payload: { id: billId, links: [{ purchaseId: po1.id, settlementId: st.result.id }] } }).state;
    b = payableBills(s, today).find(x => x.id === billId)!;
    expect(b).toMatchObject({ held: false, status: 'partial', prepaymentCredit: 6975, open: 16275 });
    expect(b.lines[0]).toMatchObject({ settlementCode: 'ST-2610-001', linkedBy: '财务-林' });
    expect(err(() => as('财务-林', s, { type: 'payable.bill.link', payload: { id: billId, links: [{ purchaseId: po1.id, settlementId: st.result.id }] } }))).toContain('没有待关联');
    expect(as('业务-王', s, { type: 'payable.request.submit', payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'CNY', lines: [{ billId, amount: 16275 }], reason: '结算已确认' } }).result.id).toBeTruthy();
  });

  it('关联结算金额不足时拒绝并提示按结算分行重登；最终结算后不能再登记暂挂票据', () => {
    let { s, po1 } = prepaid();
    s = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 30000, awaitingSettlement: true } as any], { invoiceNo: 'VAT-H2' })).state;
    const billId = payableBills(s, today)[0].id;
    const partial = submit(s, po1.id, [receive(s, po1.id, 500)], { final: false });
    const partialState = confirm(partial.state, String(partial.result.id), 23250, { adjustReason: '按合同预付先行全额抵扣' }).state;
    expect(err(() => as('财务-林', partialState, { type: 'payable.bill.link', payload: { id: billId, links: [{ purchaseId: po1.id, settlementId: partial.result.id }] } }))).toContain('分行重新登记');
    // P1-2: 存在高于拟确认最终结算净额的已登记票据时，禁止确认短交最终结算
    const fin = submit(s, po1.id, [receive(s, po1.id, 500)], { final: true });
    expect(err(() => confirm(fin.state, String(fin.result.id), 23250))).toContain('超过最终结算净额');
    // 作废超额暂挂票据后，最终结算可正常确认，此后不能再登记暂挂票据
    const voidedState = as('财务-林', fin.state, { type: 'payable.bill.void', payload: { id: billId, reason: '票面超出最终实收结算，退回重开' } }).state;
    s = confirm(voidedState, String(fin.result.id), 23250).state;
    expect(err(() => run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 100, awaitingSettlement: true } as any], { invoiceNo: 'VAT-H3' })))).toContain('已完成最终结算');
  });

  it('短交最终结算后剩余预付：退款记负数收付款、转抵到同供应商其他合同；冲回顺序受保护', () => {
    let { s, po1, prepaymentId } = prepaid();
    const target = s.fulfillment.purchases.find(p => p.state === 'draft' && p.supplierId === po1.supplierId)!; target.state = 'approved';
    const fin = submit(s, po1.id, [receive(s, po1.id, 500)], { final: true }); s = fin.state;
    expect(err(() => as('财务-林', s, { type: 'payable.prepayment.refund', payload: { purchaseId: po1.id, amount: 100, date: today, reference: 'TT-R', reason: '退款' } }))).toContain('最终结算');
    s = confirm(s, String(fin.result.id), 23250).state;
    expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ available: 10230, residualAfterFinal: 10230 });
    for (const type of ['payable.prepayment.refund', 'payable.prepayment.transfer', 'payable.prepayment.reverse']) expect(payablesCommandPermission({ type, payload: {} } as any)).toBe(type === 'payable.prepayment.refund' ? 'vouchers:write' : 'invoices:reconcile');
    expect(err(() => as('财务-林', s, { type: 'payable.prepayment.refund', payload: { purchaseId: po1.id, amount: 10230.01, date: today, reference: 'TT-R', reason: '退款' } }))).toContain('本次超出');
    const before = s.payments.length;
    const ref = as('财务-林', s, { type: 'payable.prepayment.refund', payload: { purchaseId: po1.id, amount: 4230, date: today, reference: 'TT-R', reason: '供应商退回短交部分预付' } }); s = ref.state;
    expect(s.payments.length).toBe(before + 1);
    expect(s.payments.at(-1)).toMatchObject({ amount: -4230, payee: '华盛毛纺' });
    expect(err(() => as('财务-林', s, { type: 'payable.prepayment.refund', payload: { purchaseId: po1.id, amount: 1, date: today, reference: 'tt-r', reason: '重复' } }))).toContain('已登记过');
    expect(prepaymentTransferTargets(s, po1.id).map(p => p.id)).toEqual([target.id]);
    expect(err(() => as('财务-林', s, { type: 'payable.prepayment.transfer', payload: { purchaseId: po1.id, targetPurchaseId: po1.id, amount: 1, reason: 'x' } }))).toContain('同一供应商');
    const tr = as('财务-林', s, { type: 'payable.prepayment.transfer', payload: { purchaseId: po1.id, targetPurchaseId: target.id, amount: 6000, reason: '双方邮件确认转抵下一单' } }); s = tr.state;
    expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ refunded: 4230, transferredOut: 6000, available: 0 });
    expect(purchasePrepaymentReadback(s, target.id)).toMatchObject({ transferredIn: 6000, available: 6000 });
    expect(prepaymentMoves(s).map(m => m.kind)).toEqual(['transfer', 'refund']);
    expect(err(() => as('财务-林', s, { type: 'payable.payment.reverse', payload: { supplierPaymentId: prepaymentId, reason: '误付' } }))).toContain('先冲回相关记录');
    expect(err(() => as('财务-林', s, { type: 'payable.settlement.reverse', payload: { id: fin.result.id, reason: 'x' } }))).toContain('退款或转抵');
    // 目标合同已用掉转入预付时，不能冲回转抵。
    const t1 = submit(s, target.id, [receive(s, target.id, 10)]); s = t1.state;
    const tv = supplierSettlements(s).find(x => x.id === t1.result.id)!;
    s = confirm(s, tv.id, tv.suggested, tv.suggested ? {} : {}).state;
    if (tv.suggested > 0) expect(err(() => as('财务-林', s, { type: 'payable.prepayment.reverse', payload: { id: tr.result.id, reason: '转错' } }))).toContain('已使用转入的预付');
    s = as('财务-林', s, { type: 'payable.settlement.reverse', payload: { id: tv.id, reason: '撤销' } }).state;
    s = as('财务-林', s, { type: 'payable.prepayment.reverse', payload: { id: tr.result.id, reason: '转错合同' } }).state;
    s = as('财务-林', s, { type: 'payable.prepayment.reverse', payload: { id: ref.result.id, reason: '流水录错' } }).state;
    expect(s.payments.at(-1)).toMatchObject({ amount: 4230 });
    expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ refunded: 0, transferredOut: 0, available: 10230 });
    expect(err(() => as('财务-林', s, { type: 'payable.prepayment.reverse', payload: { id: ref.result.id, reason: '再冲' } }))).toContain('已冲回');
  });
  it('Wave 150 BE Pack B: enforces bill due >= invoiceDate and prepayment refund date lower bound (same day allowed)', () => {
    const { state, po1 } = demo();
    expect(err(() => run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 100 }], { invoiceNo: 'VAT-EARLY-DUE', invoiceDate: '2026-10-10', due: '2026-10-09' })))).toContain('到期日不能早于发票日期');
    const sameDayBill = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 100 }], { invoiceNo: 'VAT-SAME-DAY', invoiceDate: '2026-10-10', due: '2026-10-10' })).state;
    expect(sameDayBill.payables!.bills.some(b => b.invoiceNo === 'VAT-SAME-DAY')).toBe(true);

    let { s, po1: ppo } = prepaid();
    const prepayDate = s.payables!.payments.find(p => p.purpose === 'prepayment' && p.purchaseId === ppo.id)!.date;
    const fin = submit(s, ppo.id, [receive(s, ppo.id, 500)], { final: true }); s = fin.state;
    s = confirm(s, String(fin.result.id), 23250).state;
    const dayBefore = new Date(Date.parse(prepayDate + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
    expect(err(() => as('财务-林', s, { type: 'payable.prepayment.refund', payload: { purchaseId: ppo.id, amount: 100, date: dayBefore, reference: 'TT-EARLY', reason: '早于预付' } }))).toContain('不能早于预付或合同批准日期');
    const refunded = as('财务-林', s, { type: 'payable.prepayment.refund', payload: { purchaseId: ppo.id, amount: 100, date: prepayDate, reference: 'TT-SAME', reason: '同日退回' } });
    expect(refunded.state.payables!.prepaymentMoves.some(m => m.reference === 'TT-SAME')).toBe(true);
  });
  it('短交结案：实收已全部结算、供应商不再补发时，以零数量最终结算关闭合同并释放剩余预付', () => {
    let { s, po1 } = prepaid();
    const seeded = s.fulfillment.receipts.find(r => r.purchaseId === po1.id && r.quantity > 0)!; // 实收 2380、拒收 20
    const closeOut = (st: MistState, note = '供应商书面确认 20 米不再补发，按实收结案') => submit(st, po1.id, [], { final: true, note });
    expect(err(() => closeOut(s))).toContain('还没有已确认的结算');
    const first = submit(s, po1.id, [seeded.id]); s = first.state; s = confirm(s, String(first.result.id), 33201).state;
    expect(err(() => closeOut(s))).toContain('拒收未登记退换');
    expect(err(() => submit(s, po1.id, [], { note: 'x' }))).toContain('请选择本次结算对应的实际收货记录');
    const receipt = s.fulfillment.receipts.find(r => r.id === seeded.id)!;
    receipt.returns = [{ id: 'ret-1', quantity: 20, disposition: 'replace', date: '2026-10-13', evidence: '退货单', actor: '业务-王', at: '2026-10-13T02:00:00.000Z' }];
    expect(err(() => closeOut(s))).toContain('供应商补发');
    receipt.returns = [{ id: 'ret-1', quantity: 20, disposition: 'noReplace', date: '2026-10-13', evidence: '供应商邮件', actor: '业务-王', at: '2026-10-13T02:00:00.000Z' }];
    expect(shortClosureBlocker(s, po1.id)).toBe('');
    expect(err(() => closeOut(s, ''))).toContain('结案说明');
    const late = receive(s, po1.id, 5);
    expect(err(() => closeOut(s))).toContain('未结算的实收');
    s.fulfillment.receipts = s.fulfillment.receipts.filter(r => r.id !== late);
    const fin = closeOut(s); s = fin.state;
    const view = supplierSettlements(s).find(x => x.id === fin.result.id)!;
    expect(view).toMatchObject({ final: true, quantity: 0, amount: 0, suggested: 0 });
    expect(err(() => as('财务-林', s, { type: 'payable.prepayment.refund', payload: { purchaseId: po1.id, amount: 279, date: today, reference: 'TT-279', reason: '退回' } }))).toContain('最终结算');
    s = confirm(s, view.id, 0).state;
    expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ applied: 33201, available: 279, residualAfterFinal: 279 });
    expect(err(() => closeOut(s))).toContain('已完成最终结算');
    s = as('财务-林', s, { type: 'payable.prepayment.refund', payload: { purchaseId: po1.id, amount: 279, date: today, reference: 'TT-279', reason: '供应商退回短交 20 米对应预付' } }).state;
    expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ refunded: 279, available: 0, residualAfterFinal: 0 });
  });

  it('进度款 / 尾款计划只记录安排：不能按计划直接申请，须随票据申请并占用计划额度', () => {
    const { state, po1 } = demo();
    let s = run(state, { type: 'payable.plan.register', payload: { purchaseId: po1.id, stage: 'final', amount: 11160, trigger: '验收合格后 30 天', basis: '合同第 5 条：尾款 10%' } }).state;
    const plan = prepaymentPlans(s)[0];
    expect(plan).toMatchObject({ stage: 'final', available: 11160 });
    expect(err(() => run(s, { type: 'payable.plan.register', payload: { purchaseId: po1.id, stage: 'progress', amount: 100440.01, trigger: 'x', basis: 'y' } }))).toContain('超过合同金额');
    expect(err(() => run(s, { type: 'payable.plan.register', payload: { purchaseId: po1.id, stage: 'deposit', amount: 1, trigger: 'x', basis: 'y' } }))).toContain('类型无效');
    expect(err(() => as('业务-王', s, { type: 'payable.request.submit', payload: { purpose: 'prepayment', planId: plan.id, amount: 100, reason: 'x' } }))).toContain('按票据申请付款');
    s = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 20000 }], { invoiceNo: 'VAT-F' })).state;
    const b = payableBills(s, today)[0];
    expect(err(() => as('业务-王', s, { type: 'payable.request.submit', payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'CNY', lines: [{ billId: b.id, amount: 11160.01 }], planId: plan.id, reason: '尾款' } }))).toContain('剩余可申请');
    const req = as('业务-王', s, { type: 'payable.request.submit', payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'CNY', lines: [{ billId: b.id, amount: 11160 }], planId: plan.id, reason: '验收合格，申请尾款' } }); s = req.state;
    expect(prepaymentPlans(s)[0]).toMatchObject({ requested: 11160, available: 0 });
    expect(getPayableReviews(s)[0].details.find(d => d.label === '付款计划')!.value).toContain('验收合格后 30 天');
    s = review(s, String(req.result.id)).state;
    s = as('财务-林', s, { type: 'payable.payment.register', payload: { requestId: req.result.id, date: '2026-10-14', amount: 11160, reference: 'BANK-F', allocations: [{ billId: b.id, amount: 11160 }] } }).state;
    expect(prepaymentPlans(s)[0].paid).toBe(11160);
    expect(supplierPayableSummary(s, today)[0]).toMatchObject({ prepaid: 0, open: 8840 });
  });
});

describe('索赔工厂扣款抵应付', () => {
  function withClaim(method: 'deduction' | 'mixed' | 'payment' = 'deduction', agreed = 3000) {
    const { state, po1 } = demo();
    let s = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 20000 }], { invoiceNo: 'VAT-D' })).state;
    const recovery = { id: 'rec-1', supplierId: po1.supplierId, supplierName: po1.supplier, currency: 'CNY', state: 'Agreed', agreed, method, events: [] as any[] };
    (s as any).platform = { ...(s as any).platform, claims: [...(((s as any).platform?.claims) || []), { id: 'claim-1', code: 'CL-2026-0009', state: 'Open', coordination: { recoveries: [recovery] } }] };
    s.tasks.push({ id: 'task-rec', kind: 'claim-recovery:rec-1', target: { view: 'claims', id: 'claim-1' }, done: false } as any);
    return { s, po1, billId: payableBills(s, today)[0].id, rec: () => ((s as any).platform.claims.find((c: any) => c.id === 'claim-1').coordination.recoveries[0]) };
  }
  const deduct = (s: MistState, billId: string, amount: number, reference = 'DN-001') => as('财务-林', s, { type: 'payable.deduction.register', payload: { recoveryId: 'rec-1', billId, amount, reference } });
  const recOf = (s: MistState) => (s as any).platform.claims.find((c: any) => c.id === 'claim-1').coordination.recoveries[0];

  it('从货款中扣：分次扣款减少票据未付，扣满自动落实追偿并完成任务；冲回后回到待落实', () => {
    let { s, billId } = withClaim();
    expect(payablesCommandPermission({ type: 'payable.deduction.register', payload: {} } as any)).toBe('invoices:reconcile');
    expect(deductibleRecoveries(s).map(x => [x.recovery.id, x.left])).toEqual([['rec-1', 3000]]);
    expect(err(() => deduct(s, billId, 3000.01))).toContain('还可扣');
    const d1 = deduct(s, billId, 1000); s = d1.state;
    expect(payableBills(s, today)[0]).toMatchObject({ deducted: 1000, open: 19000 });
    expect(recOf(s).state).toBe('Agreed');
    s = deduct(s, billId, 2000, 'DN-002').state;
    expect(recOf(s)).toMatchObject({ state: 'Settled', settled: 3000 });
    expect(recOf(s).settledRef).toContain('应付扣款');
    expect(s.tasks.find(t => t.id === 'task-rec')!.done).toBe(true);
    expect(deductibleRecoveries(s)).toEqual([]);
    expect(supplierDeductions(s, billId)).toHaveLength(2);
    expect(err(() => as('财务-林', s, { type: 'payable.bill.void', payload: { id: billId, reason: '开错' } }))).toContain('扣款');
    s = as('财务-林', s, { type: 'payable.deduction.reverse', payload: { id: d1.result.id, reason: '扣款通知金额有误' } }).state;
    expect(recOf(s)).toMatchObject({ state: 'Agreed' });
    expect(recOf(s).settled).toBe(2000);
    expect(payableBills(s, today)[0]).toMatchObject({ deducted: 2000, open: 18000 });
    expect(err(() => as('财务-林', s, { type: 'payable.deduction.reverse', payload: { id: d1.result.id, reason: '再冲' } }))).toContain('已冲回');
    // 协调人不能手工登记“从货款中扣”的落实
    expect(err(() => as('财务-林', s, { type: 'platform.claim.recovery.settle', payload: { id: 'rec-1', amount: 1000, reference: 'x', date: today } }))).toContain('应付票据');
  });

  it('已结账月份的扣款倒签冲回严格拦截，开放次月冲回合法放行并恢复应付与账龄、产出双月对称凭证且原月记录仍严锁', () => {
    let { s, billId } = withClaim();
    const deducted = deduct(s, billId, 1000); s = deducted.state;
    const now = '2026-11-05T02:00:00Z';
    s = as('财务-林', s, { type: 'finance.period.close', payload: { month: '2026-10', note: '核对一致' } }, now).state;
    const command = { type: 'payable.deduction.reverse', payload: { id: deducted.result.id, reason: '扣款通知更正' } };
    const before = structuredClone(s);
    // 已结账月内倒签冲回严格拦截，状态不变
    expect(() => as('财务-林', s, command, '2026-10-28T02:00:00Z')).toThrow('2026-10 已结账');
    expect(s).toEqual(before);
    // 开放次月冲回合法放行：恢复应付与账龄，10 月保留正向分录、11 月产出对称反向分录
    s = as('财务-林', s, command, now).state;
    expect(payableBills(s, today).find(x => x.id === billId)).toMatchObject({ deducted: 0, open: 20000 });
    expect(recOf(s)).toMatchObject({ state: 'Agreed' });
    expect(payablesAging(s, today)[0].total).toBe(20000);
    const ddCode = s.payables!.deductions!.find(x => x.id === deducted.result.id)!.code;
    expect(monthlyVouchers(s, '2026-10').filter(l => l.source === ddCode).map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.payable[0], 1000, null],
      [ACCOUNTS.cogs[0], null, 1000],
    ]);
    expect(monthlyVouchers(s, '2026-11').filter(l => l.source === ddCode).map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.cogs[0], 1000, null],
      [ACCOUNTS.payable[0], null, 1000],
    ]);
    // 10 月原扣款记录仍受结账锁保护，11 月结账后 11 月冲回同样锁定
    const tampered = structuredClone(s);
    tampered.payables!.deductions!.find(x => x.id === deducted.result.id)!.amount = 900;
    expect(() => assertClosedPeriodsUntouched(s, tampered)).toThrow('2026-10 已结账');
    s = as('财务-林', s, { type: 'finance.period.close', payload: { month: '2026-11', note: '十一月结账' } }, '2026-12-05T02:00:00Z').state;
    const tamperedRev = structuredClone(s);
    tamperedRev.payables!.deductions!.find(x => x.id === deducted.result.id)!.reversed!.reason = '改冲回原因';
    expect(() => assertClosedPeriodsUntouched(s, tamperedRev)).toThrow('2026-11 已结账');
  });

  it('拒绝：非货款扣方式、超过票据可扣、别家票据、案件已结束不能冲回', () => {
    let { s, billId } = withClaim('payment');
    expect(err(() => deduct(s, billId, 100))).toContain('不是从货款中扣');
    ({ s, billId } = withClaim('deduction', 30000));
    expect(err(() => deduct(s, billId, 20000.01))).toContain('可扣金额');
    const d = deduct(s, billId, 500); s = d.state;
    recOf(s).supplierId = 'other';
    expect(err(() => deduct(s, billId, 1))).toContain('不是追偿工厂');
    (s as any).platform.claims[(s as any).platform.claims.length - 1].state = 'Closed';
    expect(err(() => as('财务-林', s, { type: 'payable.deduction.reverse', payload: { id: d.result.id, reason: 'x' } }))).toContain('已结束');
  });

  function factoryBankReceipt(s:MistState,amount:number,ref:string){
    const currency=recOf(s).currency;let account=s.bankAccounts?.find(a=>a.currency===currency);
    if(!account){s=as('财务-林',s,{type:'finance.account.save',payload:{name:'补偿收款户',bankName:'测试银行',accountNo:'TEST-'+currency,currency,openingDate:'2026-01-01',openingBalance:0}}).state;account=s.bankAccounts!.at(-1)!;}
    s=as('财务-林',s,{type:'finance.importReceipts',payload:{accountId:account.id,receipts:[{date:today,payer:recOf(s).supplierName,amount,currency,ref}]}}).state;return {s,receiptId:s.receipts.at(-1)!.id};
  }
  it('组合方式：扣款与对应到账合计不超约定，冲回扣款保留银行到账', () => {
    let { s, billId } = withClaim('mixed', 3000);
    const d = deduct(s, billId, 1000); s = d.state;
    expect(recOf(s).state).toBe('Agreed');
    expect(err(() => as('财务-林', s, { type: 'platform.claim.recovery.settle', payload: { id: 'rec-1', amount: 2000.01, reference: '工厂电汇', date: today } }))).toContain('超过工厂补偿未落实余额');
    const bank=factoryBankReceipt(s,2000,'TT-9');s=bank.s;s = as('财务-林', s, { type: 'platform.claim.recovery.receipt.allocate', payload: { id: 'rec-1', receiptId:bank.receiptId, amount: 2000 } }).state;
    expect(recOf(s)).toMatchObject({ state: 'Settled', settled: 3000 });
    const open=payableBills(s,today).find(b=>b.id===billId)!.open;s=as('财务-林',s,{type:'payable.deduction.reverse',payload:{id:d.result.id,reason:'扣款对应有误'}}).state;expect(recOf(s)).toMatchObject({state:'Agreed',settled:2000});expect(payableBills(s,today).find(b=>b.id===billId)!.open).toBe(open+1000);expect(s.receipts.find(r=>r.id===bank.receiptId)?.remaining).toBe(0);
  });

  it('组合方式守卫：手工自定义 settledRef 且存在其他落实金额时，单独冲回扣款严格拦截且不覆写状态', () => {
    let { s, billId } = withClaim('mixed', 3000);
    const d = deduct(s, billId, 1000); s = d.state;
    const bank = factoryBankReceipt(s, 2000, 'TT-MANUAL'); s = bank.s;
    s = as('财务-林', s, { type: 'platform.claim.recovery.receipt.allocate', payload: { id: 'rec-1', receiptId: bank.receiptId, amount: 2000 } }).state;
    expect(recOf(s).state).toBe('Settled');
    // 模拟协调人手工结清覆写了自定义 settledRef（含带空格伪造前缀、无空格伪造前缀、空串）
    for (const customRef of ['协调人手工核定结清-2026-10', '应付扣款手工核定', '应付扣款 手工核定', '应付扣款 折让协议-2026', '']) {
      const tampered = structuredClone(s);
      recOf(tampered).settledRef = customRef;
      const before = structuredClone(tampered);
      expect(err(() => as('财务-林', tampered, { type: 'payable.deduction.reverse', payload: { id: d.result.id, reason: '尝试绕过' } }))).toContain('不能单独冲回扣款');
      expect(tampered).toEqual(before);
    }
    // 直调 applyPayablesCommand 失败不变性断言
    {
      const tampered = structuredClone(s);
      recOf(tampered).settledRef = '应付扣款 手工核定';
      const before = structuredClone(tampered);
      expect(() => applyPayablesCommand(tampered, { type: 'payable.deduction.reverse', payload: { id: d.result.id, reason: '直调拦截' } }, ctx())).toThrow('不能单独冲回扣款');
      expect(tampered).toEqual(before);
    }
    // 仅 noncash 落实拦截
    const noncash = structuredClone(s);
    recOf(noncash).settlements = [{ id: 'nc-1', kind: 'noncash', amount: 2000, currency: 'CNY', date: today, reference: '抵货折让单-1', at: today + 'T00:00:00Z', by: '协调人', byId: 'coord' }];
    recOf(noncash).settledRef = '抵货折让单-1';
    const beforeNoncash = structuredClone(noncash);
    expect(err(() => as('财务-林', noncash, { type: 'payable.deduction.reverse', payload: { id: d.result.id, reason: '尝试冲回' } }))).toContain('不能单独冲回扣款');
    expect(noncash).toEqual(beforeNoncash);

    // 混合未冲回 noncash + receipt（即使 settledRef 匹配 receipt ref）同样严格拦截
    const mixedNcReceipt = structuredClone(s);
    recOf(mixedNcReceipt).settlements = [
      { id: 'rc-1', kind: 'receipt', receiptId: bank.receiptId, receiptCode: 'R-TT', amount: 1500, currency: 'CNY', date: today, reference: 'TT-MANUAL', at: today + 'T00:00:00Z', by: '财务', byId: 'fin' },
      { id: 'nc-2', kind: 'noncash', amount: 500, currency: 'CNY', date: today, reference: '折让单-2', at: today + 'T00:00:00Z', by: '协调人', byId: 'coord' },
    ];
    recOf(mixedNcReceipt).settledRef = 'TT-MANUAL';
    const beforeMixedNcReceipt = structuredClone(mixedNcReceipt);
    expect(err(() => as('财务-林', mixedNcReceipt, { type: 'payable.deduction.reverse', payload: { id: d.result.id, reason: '尝试绕过' } }))).toContain('不能单独冲回扣款');
    expect(mixedNcReceipt).toEqual(beforeMixedNcReceipt);

    // 混合未冲回 noncash + 扣款满额（即使 settledRef 精确等于 '应付扣款 DD-...'）同样严格拦截
    const dedCode = s.payables!.deductions!.find(x => x.id === d.result.id)!.code;
    const mixedNcDed = structuredClone(s);
    recOf(mixedNcDed).settlements = [{ id: 'nc-3', kind: 'noncash', amount: 2000, currency: 'CNY', date: today, reference: '折让单-3', at: today + 'T00:00:00Z', by: '协调人', byId: 'coord' }];
    recOf(mixedNcDed).settledRef = '应付扣款 ' + dedCode;
    const beforeMixedNcDed = structuredClone(mixedNcDed);
    expect(err(() => as('财务-林', mixedNcDed, { type: 'payable.deduction.reverse', payload: { id: d.result.id, reason: '尝试绕过' } }))).toContain('不能单独冲回扣款');
    expect(mixedNcDed).toEqual(beforeMixedNcDed);

    // 正向：多笔 receipt（TT-1、TT-2）后单独冲回扣款放行（settledRef 为单笔 TT-2 或汇总 TT-1、TT-2）
    {
      let m = withClaim('mixed', 3000);
      const md = deduct(m.s, m.billId, 1000); m.s = md.state;
      const b1 = factoryBankReceipt(m.s, 800, 'TT-1'); m.s = b1.s;
      m.s = as('财务-林', m.s, { type: 'platform.claim.recovery.receipt.allocate', payload: { id: 'rec-1', receiptId: b1.receiptId, amount: 800 } }).state;
      const b2 = factoryBankReceipt(m.s, 1200, 'TT-2'); m.s = b2.s;
      m.s = as('财务-林', m.s, { type: 'platform.claim.recovery.receipt.allocate', payload: { id: 'rec-1', receiptId: b2.receiptId, amount: 1200 } }).state;
      expect(recOf(m.s)).toMatchObject({ state: 'Settled', settledRef: 'TT-2' });
      const revLast = as('财务-林', m.s, { type: 'payable.deduction.reverse', payload: { id: md.result.id, reason: '核对冲回' } }).state;
      expect(recOf(revLast)).toMatchObject({ state: 'Agreed', settled: 2000, settledRef: 'TT-1、TT-2' });
      const joined = structuredClone(m.s);
      recOf(joined).settledRef = 'TT-1、TT-2';
      const revJoined = as('财务-林', joined, { type: 'payable.deduction.reverse', payload: { id: md.result.id, reason: '核对冲回' } }).state;
      expect(recOf(revJoined)).toMatchObject({ state: 'Agreed', settled: 2000, settledRef: 'TT-1、TT-2' });
    }

    // 正向：先 receipt.allocate 后 deduction.register 扣满，再单独冲回扣款保留到账
    {
      let m = withClaim('mixed', 3000);
      const b = factoryBankReceipt(m.s, 1200, 'TT-FIRST'); m.s = b.s;
      m.s = as('财务-林', m.s, { type: 'platform.claim.recovery.receipt.allocate', payload: { id: 'rec-1', receiptId: b.receiptId, amount: 1200 } }).state;
      const md = deduct(m.s, m.billId, 1800, 'DN-FILL'); m.s = md.state;
      expect(recOf(m.s).state).toBe('Settled');
      expect(recOf(m.s).settledRef).toBe('应付扣款 ' + m.s.payables!.deductions!.find(x => x.id === md.result.id)!.code + '；TT-FIRST');
      const after = as('财务-林', m.s, { type: 'payable.deduction.reverse', payload: { id: md.result.id, reason: '改按电汇' } }).state;
      expect(recOf(after)).toMatchObject({ state: 'Agreed', settled: 1200, settledRef: 'TT-FIRST' });
      expect(after.receipts.find(r => r.id === b.receiptId)?.remaining).toBe(0);
    }
  });

  it('货款已付清没地方扣：经工厂确认改为工厂付款，已扣部分保留，落实时合计不超过同意金额', () => {
    let { s, billId } = withClaim('deduction', 3000);
    expect(mistCommandPermission({ type: 'platform.claim.recovery.method', payload: {} } as any)).toBe('aftersales:write');
    s = deduct(s, billId, 1000).state;
    expect(err(() => as('业务-王', s, { type: 'platform.claim.recovery.method', payload: { id: 'rec-1', method: 'payment', reason: '' } }))).toContain('未填写');
    s = as('业务-王', s, { type: 'platform.claim.recovery.method', payload: { id: 'rec-1', method: 'payment', reason: '货款已付清，工厂邮件同意电汇余款' } }).state;
    expect(recOf(s)).toMatchObject({ state: 'Agreed', method: 'payment' });
    expect(recOf(s).events.at(-1).note).toContain('已从货款扣 CNY 1,000.00 保留');
    expect(err(() => deduct(s, billId, 100, 'DN-9'))).toContain('不是从货款中扣');
    expect(err(() => as('业务-王', s, { type: 'platform.claim.recovery.method', payload: { id: 'rec-1', method: 'payment', reason: '再改' } }))).toContain('只有“从货款中扣”');
    expect(err(() => as('财务-林', s, { type: 'platform.claim.recovery.settle', payload: { id: 'rec-1', amount: 2000.01, reference: '工厂电汇', date: today } }))).toContain('超过工厂补偿未落实余额');
    const bank=factoryBankReceipt(s,2000,'TT-10');s=bank.s;s = as('财务-林', s, { type: 'platform.claim.recovery.receipt.allocate', payload: { id: 'rec-1', receiptId:bank.receiptId, amount: 2000 } }).state;
    expect(recOf(s)).toMatchObject({ state: 'Settled', settled: 3000 });
  });
  it('已全部扣完时无需改方式', () => {
    let { s, billId } = withClaim('mixed', 1000);
    s = deduct(s, billId, 1000).state;
    expect(err(() => as('业务-王', s, { type: 'platform.claim.recovery.method', payload: { id: 'rec-1', method: 'payment', reason: '改' } }))).toContain('尚未落实');
  });
});

describe('付款收尾：不等票付款、合同取消预付、历史补登', () => {
  let rc = 0;
  const receive = (st: MistState, purchaseId: string, quantity: number) => { const id = 'pay-rcpt-' + (++rc); st.fulfillment.receipts.push({ id, purchaseId, quantity, rejected: 0, destination: 'warehouse', location: '嘉兴仓', date: '2026-10-13', evidence: '收货单', fileIds: [], actor: '仓库', createdAt: '2026-10-13T02:00:00.000Z' } as any); return id; };
  function prepaid() {
    const { state, po1, po2 } = demo();
    let s = run(state, { type: 'payable.plan.register', payload: { purchaseId: po1.id, amount: 33480, trigger: '合同签订后 7 天内', basis: '合同第 5 条' } }).state;
    const planId = prepaymentPlans(s)[0].id;
    const req = as('业务-王', s, { type: 'payable.request.submit', payload: { purpose: 'prepayment', planId, amount: 33480, reason: '按合同申请预付' } }); s = req.state;
    s = review(s, String(req.result.id)).state;
    s = as('财务-林', s, { type: 'payable.payment.register', payload: { requestId: req.result.id, date: '2026-10-14', amount: 33480, reference: 'BANK-PP' } }).state;
    return { s, po1, po2, planId };
  }
  const settled = () => {
    let { s, po1 } = prepaid();
    const st = as('业务-王', s, { type: 'payable.settlement.submit', payload: { purchaseId: po1.id, receiptIds: [receive(s, po1.id, 1000)] } }); s = st.state;
    s = as('财务-林', s, { type: 'payable.settlement.confirm', payload: { id: st.result.id, prepaymentApplied: 13950 } }).state;
    return { s, po1, stId: String(st.result.id) };
  };
  /** PO-2026-00004：与 PO-00001 同一工厂、未收货；批准后预付 5,000。 */
  function prepaidFresh() {
    const { state, po1 } = demo();
    const po4 = state.fulfillment.purchases[3]!; po4.state = 'approved';
    let s = run(state, { type: 'payable.plan.register', payload: { purchaseId: po4.id, amount: 5000, trigger: '签约后', basis: '合同第 3 条' } }).state;
    const planId = prepaymentPlans(s, po4.id)[0].id;
    const req = as('业务-王', s, { type: 'payable.request.submit', payload: { purpose: 'prepayment', planId, amount: 5000, reason: '按合同申请预付' } }); s = req.state;
    s = review(s, String(req.result.id)).state;
    s = as('财务-林', s, { type: 'payable.payment.register', payload: { requestId: req.result.id, date: '2026-10-14', amount: 5000, reference: 'BANK-P4' } }).state;
    return { s, po1, po4, planId };
  }
  const advance = (s: MistState, settlementId: string, amount: number, reason = '工厂开票慢，货已到，按结算先付') => as('业务-王', s, { type: 'payable.request.submit', payload: { purpose: 'settlement', settlementId, amount, reason } });

  it('不等票按结算付款：限结算净额未收票部分，记为已付未收票，票到关联后自动抵扣；超 30 天提醒', () => {
    let { s, po1, stId } = settled();
    expect(payablesCommandPermission({ type: 'payable.request.submit', payload: { purpose: 'settlement' } } as any)).toBe('finance:payment_request:create');
    expect(err(() => advance(s, stId, 32550.01))).toContain('不等票可申请 32,550.00');
    expect(err(() => advance(s, stId, 100, ''))).toContain('未填写');
    const req = advance(s, stId, 30000); s = req.state;
    expect(paymentRequests(s)[0].snapshot.find(x => x.label === '未收票原因')!.value).toContain('开票慢');
    expect(err(() => advance(s, stId, 2550.01))).toContain('不等票可申请 2,550.00');
    s = review(s, String(req.result.id)).state;
    expect(err(() => as('财务-林', s, { type: 'payable.payment.register', payload: { requestId: req.result.id, date: today, amount: 30000, reference: 'BANK-ST', allocations: [{ billId: 'x', amount: 1 }] } }))).toContain('不能直接分配');
    const pay = as('财务-林', s, { type: 'payable.payment.register', payload: { requestId: req.result.id, date: today, amount: 30000, reference: 'BANK-ST' } }); s = pay.state;
    const pid = String(pay.result.id);
    expect(supplierPayments(s, today).find(p => p.id === pid)).toMatchObject({ purpose: 'settlement', aheadOpen: 30000, aheadOverdue: false, unallocated: 0 });
    expect(supplierPayableSummary(s, today)[0]).toMatchObject({ ahead: 30000, aheadOverdue: 0, unallocated: 0 });
    expect(supplierPayableSummary(s, '2026-11-14')[0]).toMatchObject({ aheadOverdue: 1 });
    expect(err(() => as('财务-林', s, { type: 'payable.payment.allocate', payload: { supplierPaymentId: pid, allocations: [{ billId: 'x', amount: 1 }] } }))).toContain('自动抵扣');
    expect(err(() => as('财务-林', s, { type: 'payable.settlement.reverse', payload: { id: stId, reason: 'x' } }))).toContain('按结算的付款');
    // 票到：关联结算后先付款抵到票据，未付 = 46,500 − 13,950 − 30,000
    const b = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 46500 }], { invoiceNo: 'VAT-ST', lines: [{ purchaseId: po1.id, amount: 46500, settlementId: stId }] })); s = b.state;
    expect(payableBills(s, today).find(x => x.id === b.result.id)).toMatchObject({ prepaymentCredit: 13950, advanceCredit: 30000, open: 2550, status: 'partial' });
    expect(supplierPayments(s, today).find(p => p.id === pid)!.aheadOpen).toBe(0);
    expect(supplierPayableSummary(s, '2026-11-14')[0]).toMatchObject({ ahead: 0, aheadOverdue: 0, open: 2550 });
    expect(err(() => advance(s, stId, 1))).toContain('不等票可申请 0.00');
    expect(err(() => as('财务-林', s, { type: 'payable.payment.reverse', payload: { supplierPaymentId: pid, reason: '误付' } }))).toContain('已抵到供应商票据');
    s = as('财务-林', s, { type: 'payable.bill.void', payload: { id: b.result.id, reason: '票开错' } }).state;
    expect(supplierPayments(s, today).find(p => p.id === pid)!.aheadOpen).toBe(30000);
    s = as('财务-林', s, { type: 'payable.payment.reverse', payload: { supplierPaymentId: pid, reason: '流水录错' } }).state;
    expect(paymentRequests(s).find(r => r.id === req.result.id)!.state).toBe('approved');
  });

  it('未生效的草稿或被退回采购单可直接作废留痕；待审批的须先退回', () => {
    const { s, po4 } = prepaidFresh();
    const at = (state: 'draft' | 'rejected' | 'pending') => { const st = structuredClone(s); st.fulfillment.purchases.find(p => p.id === po4.id)!.state = state; return st; };
    const cancel = (st: MistState) => as('业务-王', st, { type: 'payable.purchase.cancel', payload: { purchaseId: po4.id, reason: '与另一张草稿重复' } });
    for (const state of ['draft', 'rejected'] as const) {
      const done = cancel(at(state)).state, po = done.fulfillment.purchases.find(p => p.id === po4.id)!;
      expect(po).toMatchObject({ state: 'cancelled', cancellation: { reason: '与另一张草稿重复', prepaid: 0, actor: '业务-王' } });
      expect(done.events[0].text).toContain('作废未生效采购单');
    }
    expect(err(() => cancel(at('pending')))).toContain('待审批，请审批人先退回');
    expect(err(() => as('业务-王', at('draft'), { type: 'payable.purchase.cancel', payload: { purchaseId: po4.id, reason: '' } }))).toContain('作废原因');
  });

  it('合同未执行取消：须无收货 / 结算 / 票据 / 在途申请；已付预付选退款则待退回，到账登记后清零', () => {
    let { s, po4: po1, planId } = prepaidFresh();
    const cancel = (st: MistState, payload: Record<string, unknown>) => as('业务-王', st, { type: 'payable.purchase.cancel', payload: { purchaseId: po1.id, reason: '客户取消订单，工厂未开工', ...payload } });
    expect(payablesCommandPermission({ type: 'payable.purchase.cancel', payload: {} } as any)).toBe('procurement:write');
    expect(err(() => cancel(s, {}))).toContain('请选择让工厂退款');
    const withReceipt = structuredClone(s); receive(withReceipt, po1.id, 10);
    expect(err(() => cancel(withReceipt, { prepayment: 'refund' }))).toContain('已有收货记录');
    const req = as('业务-王', s, { type: 'payable.plan.register', payload: { purchaseId: po1.id, stage: 'final', amount: 1000, trigger: '尾款', basis: '合同' } });
    const pending = run(req.state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 100 }], { invoiceNo: 'VAT-C', lines: [{ purchaseId: po1.id, amount: 100, awaitingSettlement: true }] })).state;
    expect(err(() => cancel(pending, { prepayment: 'refund' }))).toContain('作废票据');
    const c1 = cancel(s, { prepayment: 'refund' }); s = c1.state;
    const po = s.fulfillment.purchases.find(p => p.id === po1.id)!;
    expect(po).toMatchObject({ state: 'cancelled', cancellation: { prepaid: 5000, prepayment: 'refund', actor: '业务-王' } });
    expect(prepaymentPlans(s).find(p => p.id === planId)).toMatchObject({ state: 'cancelled', paid: 5000 });
    expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ available: 5000, residualAfterFinal: 5000, refundDue: 5000 });
    expect(supplierPayableSummary(s, today).find(r => r.supplierId === po1.supplierId)).toMatchObject({ refundDue: 5000, prepaid: 0 });
    expect(s.events[0]).toMatchObject({ entityType: 'procurement', entityId: po1.id });
    expect(getMistReviewTasks(s).find(t => t.entityId === po1.id)?.status).not.toBe('rejected');
    expect(err(() => cancel(s, { prepayment: 'refund' }))).toContain('已取消');
    expect(err(() => as('业务-王', s, { type: 'payable.request.submit', payload: { purpose: 'prepayment', planId, amount: 1, reason: 'x' } }))).toContain('已取消');
    s = as('财务-林', s, { type: 'payable.prepayment.refund', payload: { purchaseId: po1.id, amount: 5000, date: today, reference: 'TT-BACK', reason: '合同取消，工厂退回预付' } }).state;
    expect(purchasePrepaymentReadback(s, po1.id)).toMatchObject({ available: 0, refundDue: 0, refunded: 5000 });
    expect(supplierPayableSummary(s, today).find(r => r.supplierId === po1.supplierId)?.refundDue ?? 0).toBe(0);
  });

  it('合同取消转抵：选同一工厂其他合同，财务办理转抵；在途付款申请须先撤回', () => {
    let { s, po4: po1, po1: target } = prepaidFresh();
    const planId = run(s, { type: 'payable.plan.register', payload: { purchaseId: po1.id, amount: 1000, trigger: '二期', basis: '合同' } });
    const live = as('业务-王', planId.state, { type: 'payable.request.submit', payload: { purpose: 'prepayment', planId: prepaymentPlans(planId.state).find(p => p.amount === 1000)!.id, amount: 1000, reason: '二期预付' } }).state;
    expect(err(() => as('业务-王', live, { type: 'payable.purchase.cancel', payload: { purchaseId: po1.id, reason: '取消', prepayment: 'refund' } }))).toContain('先撤回');
    expect(err(() => as('业务-王', s, { type: 'payable.purchase.cancel', payload: { purchaseId: po1.id, reason: '取消', prepayment: 'transfer', targetPurchaseId: po1.id } }))).toContain('同一供应商');
    s = as('业务-王', s, { type: 'payable.purchase.cancel', payload: { purchaseId: po1.id, reason: '改由下一单生产', prepayment: 'transfer', targetPurchaseId: target.id } }).state;
    expect(s.fulfillment.purchases.find(p => p.id === po1.id)!.cancellation).toMatchObject({ prepayment: 'transfer', targetPurchaseCode: target.code });
    expect(supplierPayableSummary(s, today).find(r => r.supplierId === po1.supplierId)).toMatchObject({ prepaid: 5000, refundDue: 0 });
    s = as('财务-林', s, { type: 'payable.prepayment.transfer', payload: { purchaseId: po1.id, targetPurchaseId: target.id, amount: 5000, reason: '按取消约定转抵' } }).state;
    expect(purchasePrepaymentReadback(s, target.id)).toMatchObject({ transferredIn: 5000, available: 5000 });
  });

  it('历史补登：按凭证补到计划对应一期，不走审批、留操作人，占用计划额度，可冲回', () => {
    const { state, po1 } = demo();
    const po2 = state.fulfillment.purchases[2]!; po2.state = 'approved';
    let s = run(state, { type: 'payable.plan.register', payload: { purchaseId: po1.id, amount: 33480, trigger: '签约后', basis: '合同第 5 条' } }).state;
    const planId = prepaymentPlans(s)[0].id;
    const backfill = (st: MistState, payload: Record<string, unknown>) => as('财务-林', st, { type: 'payable.payment.backfill', payload: { planId, date: '2026-09-01', amount: 10000, reference: 'V-2026-089', note: '上线前已付', ...payload } });
    expect(payablesCommandPermissions({ type: 'payable.payment.backfill', payload: {} } as any)).toEqual(['vouchers:write']);
    expect(payablesCommandPermissions({ type: 'payable.payment.backfill', payload: { billId: 'b' } } as any)).toEqual(['vouchers:write', 'invoices:reconcile']);
    expect(err(() => backfill(s, { amount: 33480.01 }))).toContain('本次补登超出');
    expect(err(() => backfill(s, { date: '2026-10-15' }))).toContain('未来');
    expect(err(() => backfill(s, { billId: 'x' }))).toContain('不分配到票据');
    const r = backfill(s, {}); s = r.state;
    expect(supplierPayments(s).find(p => p.id === r.result.id)).toMatchObject({ backfill: true, purpose: 'prepayment', planId, actor: '财务-林' });
    expect(prepaymentPlans(s).find(p => p.id === planId)).toMatchObject({ paid: 10000, requested: 10000, available: 23480 });
    expect(purchasePrepaymentReadback(s, po1.id).paid).toBe(10000);
    expect(paymentRequests(s)).toHaveLength(0);
    expect(err(() => backfill(s, { reference: 'v-2026-089', amount: 1 }))).toContain('已登记过');
    expect(err(() => as('业务-王', s, { type: 'payable.request.submit', payload: { purpose: 'prepayment', planId, amount: 23480.01, reason: 'x' } }))).toContain('剩余可申请 23,480.00');
    s = as('财务-林', s, { type: 'payable.payment.reverse', payload: { supplierPaymentId: r.result.id, reason: '凭证号录错' } }).state;
    expect(prepaymentPlans(s).find(p => p.id === planId)).toMatchObject({ paid: 0, available: 33480 });
    // 进度款 / 尾款补登须对应已登记票据，并分配到票据。
    s = run(s, { type: 'payable.plan.register', payload: { purchaseId: po2.id, stage: 'progress', amount: 5000, trigger: '中期', basis: '合同' } }).state;
    const progress = prepaymentPlans(s).find(p => p.purchaseId === po2.id)!;
    const b = run(s, bill(po2.supplierId, [{ purchaseId: po2.id, amount: 8000 }], { invoiceNo: 'VAT-P2', currency: po2.currency })); s = b.state;
    expect(err(() => as('财务-林', s, { type: 'payable.payment.backfill', payload: { planId: progress.id, date: '2026-09-02', amount: 5000, reference: 'V-090' } }))).toContain('对应票据');
    const pb = as('财务-林', s, { type: 'payable.payment.backfill', payload: { planId: progress.id, billId: b.result.id, date: '2026-09-02', amount: 5000, reference: 'V-090' } }); s = pb.state;
    expect(payableBills(s, today).find(x => x.id === b.result.id)).toMatchObject({ paid: 5000, open: 3000 });
    expect(prepaymentPlans(s).find(p => p.id === progress.id)).toMatchObject({ paid: 5000, available: 0 });
  });

  it('审批规则前的旧付款：可事后对应到计划（须已分配到该合同票据），可取消对应', () => {
    const { state } = demo();
    const po2 = state.fulfillment.purchases[2]!; po2.state = 'approved';
    let s = run(state, { type: 'payable.plan.register', payload: { purchaseId: po2.id, stage: 'final', amount: 6000, trigger: '尾款', basis: '合同' } }).state;
    const plan = prepaymentPlans(s)[0];
    const b = run(s, bill(po2.supplierId, [{ purchaseId: po2.id, amount: 8000 }], { invoiceNo: 'VAT-L', currency: po2.currency })); s = b.state;
    s.payables!.payments.push({ id: 'legacy-1', paymentId: 'lp-1', code: 'PAY-2026-0900', supplierId: po2.supplierId, supplier: po2.supplier, date: '2026-08-01', amount: 6000, currency: po2.currency, reference: 'OLD-1', fileIds: [], note: '', createdAt: '2026-08-01T00:00:00.000Z', actor: '旧系统' });
    const link = (st: MistState, planId: string | null) => as('财务-林', st, { type: 'payable.payment.plan', payload: { supplierPaymentId: 'legacy-1', planId, note: '对应尾款' } });
    expect(payablesCommandPermission({ type: 'payable.payment.plan', payload: {} } as any)).toBe('invoices:write');
    expect(err(() => link(s, plan.id))).toContain('没有分配到合同');
    s.payables!.allocations.push({ id: 'la-1', supplierPaymentId: 'legacy-1', billId: String(b.result.id), amount: 6000, currency: po2.currency, at: '2026-08-01T00:00:00.000Z', actor: '旧系统' });
    s = link(s, plan.id).state;
    expect(supplierPayments(s).find(p => p.id === 'legacy-1')).toMatchObject({ planId: plan.id, planCode: plan.code, planLinked: { actor: '财务-林' } });
    expect(prepaymentPlans(s)[0]).toMatchObject({ paid: 6000, available: 0 });
    expect(err(() => link(s, plan.id))).toContain('已对应计划');
    s = link(s, null).state;
    expect(prepaymentPlans(s)[0]).toMatchObject({ paid: 0, available: 6000 });
  });
});

describe('supplier invoice category evidence',()=>{
 it('records an ordinary taxed invoice without making it a VAT special invoice',()=>{
  const f=demo();const result=run(f.state,bill(f.po1.supplierId,[{purchaseId:f.po1.id,amount:1130}],{invoiceType:'vat-general',taxAmount:130}));
  expect(result.state.payables!.bills[0]).toMatchObject({invoiceType:'vat-general',amount:1130,taxAmount:130});
  expect(mistCommandPermission({type:'payable.bill.classify',payload:{id:'b',invoiceType:'vat-special',fileIds:[],reason:'核对原件'}})).toBe('invoices:write');
 });
 it('requires a workspace original for special invoice registration and later classification',()=>{
  const f=demo();expect(()=>run(f.state,bill(f.po1.supplierId,[{purchaseId:f.po1.id,amount:1130}],{invoiceType:'vat-special',taxAmount:130}))).toThrow('专票原件');
  const result=run(f.state,bill(f.po1.supplierId,[{purchaseId:f.po1.id,amount:1130}],{taxAmount:130}));const id=result.result.id!;
  expect(()=>run(result.state,{type:'payable.bill.classify',payload:{id,invoiceType:'vat-special',reason:'原件核对',fileIds:['foreign-file']}})).toThrow('附件');
  expect(()=>run(result.state,{type:'payable.bill.classify',payload:{id,invoiceType:'vat-special',reason:'原件核对',fileIds:[]}})).toThrow('专票原件');
 });
 it('preserves a paid bill and its allocation while appending invoice category evidence',()=>{
  const f=demo(),first=run(f.state,bill(f.po1.supplierId,[{purchaseId:f.po1.id,amount:1130}],{taxAmount:130})),id=first.result.id!;
  const original=structuredClone(first.state.payables!.bills[0]);first.state.files.push({id:'vat-proof',name:'invoice.pdf',mimeType:'application/pdf',size:10,storageKey:'test/vat-proof',createdAt:f.c.now});
  first.state.payables!.allocations.push({id:'allocated',billId:id,supplierPaymentId:'historical',amount:1130,at:f.c.now,actor:'财务'} as any);
  const allocations=structuredClone(first.state.payables!.allocations);
  const after=run(first.state,{type:'payable.bill.classify',payload:{id,invoiceType:'vat-special',reason:'核对票号、日期及税额',fileIds:['vat-proof']}}).state;
  expect(after.payables!.allocations).toEqual(allocations);expect(after.payables!.bills[0]).toMatchObject({...original,invoiceType:'vat-special',fileIds:['vat-proof']});expect(after.payables!.bills[0].invoiceTypeHistory).toEqual([expect.objectContaining({invoiceType:'vat-special',reason:'核对票号、日期及税额',fileIds:['vat-proof'],actor:'财务-林'})]);
 });

});

describe('付款审批分档：金额档、首笔付款加签、外币折算', () => {
  const tiers = (lt5: string[], gt5: string[], first: string[]) => ({ paymentTierReviewerIds: { pay_lt5: lt5, pay_gt5: gt5, pay_new_supplier: first } });
  const asWith = (actor: string, authority: object, st: MistState, command: any) => applyMistCommand(st, command, { ...ctx(actor), id: () => `tier-${actor}-${++seq}`, authority: { supplier: {}, ...authority } } as MistContext);
  const AUTH = tiers(['财务主管'], ['总监'], ['总经理']);
  /** po1 的供应商已有一笔有效付款（非首笔）；可选改成外币合同。 */
  function setup(opts: { paid?: boolean; currency?: string; amount?: number } = {}) {
    const { state, po1 } = demo();
    if (opts.currency) { po1.currency = opts.currency; const sup = state.market.suppliers.find(x => x.id === po1.supplierId)!; sup.bankAccounts = [...(sup.bankAccounts || []), { id: 'bank-' + opts.currency, currency: opts.currency, accountName: sup.name, bankName: '中国银行张家港支行', accountNo: 'FX' + opts.currency + '00012345', swift: 'BKCHCNBJ', verification: '致电供应商财务（合同所列电话）核实', addedAt: '2026-08-01T00:00:00Z', addedBy: '财务-林', state: 'active' }]; }
    if (opts.paid !== false) state.payables!.payments.push({ id: 'old-pay', paymentId: 'old-v', code: 'SP-OLD', supplierId: po1.supplierId, supplier: po1.supplier, date: '2026-09-01', amount: 1, currency: po1.currency, reference: 'OLD', fileIds: [], note: '', createdAt: '2026-09-01T00:00:00Z', actor: '财务', backfill: true });
    const s = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: opts.amount ?? 60000 }], { currency: po1.currency })).state;
    return { s, po1, billId: payableBills(s, today)[0].id };
  }
  const submit = (f: ReturnType<typeof setup>, amount: number, authority: object = AUTH) => asWith('业务-王', authority, f.s, { ...billRequest(f.po1.supplierId, [{ billId: f.billId, amount }]), payload: { ...billRequest(f.po1.supplierId, [{ billId: f.billId, amount }]).payload, currency: f.po1.currency } });
  const levels = (st: MistState, id: string) => st.payables!.requests!.find(r => r.id === id)!.tier!.levels.map(l => l.level);

  it('≤5 万元人民币：只需 pay_lt5 档，由该档审批人一次批准', () => {
    const f = setup(), r = submit(f, 50000), id = String(r.result.id);
    expect(levels(r.state, id)).toEqual(['pay_lt5']);
    const task = getMistReviewTasks(r.state).find(t => t.id === 'payment:' + id)!;
    expect(task.reviewerIds).toEqual(['财务主管']);
    expect(task.details.find(d => d.label === '审批档位')!.value).toContain('5 万元及以下档');
    expect(err(() => asWith('总监', AUTH, r.state, decide(id)))).toContain('有效审批主管');
    const ok = asWith('财务主管', AUTH, r.state, decide(id));
    expect(ok.state.payables!.requests!.find(x => x.id === id)!.state).toBe('approved');
  });
  it('>5 万元人民币：需要 pay_gt5 档，pay_lt5 档审批人不能批', () => {
    const f = setup(), r = submit(f, 50000.01), id = String(r.result.id);
    expect(levels(r.state, id)).toEqual(['pay_gt5']);
    expect(getMistReviewTasks(r.state).find(t => t.id === 'payment:' + id)!.reviewerIds).toEqual(['总监']);
    expect(err(() => asWith('财务主管', AUTH, r.state, decide(id)))).toContain('还差：5 万元以上档');
    expect(asWith('总监', AUTH, r.state, decide(id)).state.payables!.requests!.find(x => x.id === id)!.state).toBe('approved');
  });
  it('首笔付款：金额档 + 总经理级加签，两级都批准才放行；审批页显示还差哪一级', () => {
    const f = setup({ paid: false }), r = submit(f, 1000), id = String(r.result.id);
    expect(levels(r.state, id)).toEqual(['pay_lt5', 'pay_new_supplier']);
    let s = asWith('财务主管', AUTH, r.state, decide(id)).state;
    expect(s.payables!.requests!.find(x => x.id === id)!.state).toBe('pending');
    const task = getMistReviewTasks(s).find(t => t.id === 'payment:' + id)!;
    expect(task.reviewerIds).toEqual(['总经理']);
    expect(task.details.find(d => d.label === '审批进度')!.value).toBe('已批：5 万元及以下档（财务-林）；还差：首笔付款加签（总经理级）'.replace('财务-林', '财务主管'));
    // 同一人不能再签另一级（H1）：提示已签过，而不是泛泛的“不是有效审批主管”。
    expect(err(() => asWith('财务主管', AUTH, s, decide(id)))).toContain('你已签过本次付款申请的一级审批');
    expect(err(() => as('财务-林', s, { type: 'payable.payment.register', payload: { requestId: id, date: today, amount: 1000, reference: 'B-1', allocations: [{ billId: f.billId, amount: 1000 }] } }))).toContain('尚未经主管批准');
    s = asWith('总经理', AUTH, s, decide(id)).state;
    expect(s.payables!.requests!.find(x => x.id === id)).toMatchObject({ state: 'approved', approvals: [{ level: 'pay_lt5', actor: '财务主管' }, { level: 'pay_new_supplier', actor: '总经理' }] });
  });
  it('首笔付款任一级退回即结束，不再等待另一级', () => {
    const f = setup({ paid: false }), r = submit(f, 1000), id = String(r.result.id);
    const s = asWith('总经理', AUTH, r.state, decide(id, 'rejected', '新供应商资质未核实')).state;
    expect(s.payables!.requests!.find(x => x.id === id)!.state).toBe('rejected');
  });
  it('外币按申请日记账汇率（上月末汇率）折算后定档', () => {
    // 申请日 2026-10-14 → 取 2026-09 USD 月末汇率 7.1180
    const f = setup({ currency: 'USD', amount: 20000 });
    const small = submit(f, 7024), big = submit({ ...f, s: f.s }, 7024.59);
    expect(levels(small.state, String(small.result.id))).toEqual(['pay_lt5']);
    expect(levels(big.state, String(big.result.id))).toEqual(['pay_gt5']);
    const tier = big.state.payables!.requests!.find(x => x.id === big.result.id)!.tier!;
    expect(tier).toMatchObject({ cnyAmount: 50001.03, rate: '7.1180', rateSource: '2026-09 月末汇率' });
    expect(getMistReviewTasks(big.state).find(t => t.id === 'payment:' + big.result.id)!.details.find(d => d.label === '审批档位')!.value).toContain('7,024.59 USD × 7.1180');
  });
  it('缺少申请日记账汇率时拒绝提交，并说明原因', () => {
    const f = setup({ currency: 'USD', amount: 1000 });
    f.s.fxPeriodRates = f.s.fxPeriodRates!.filter(r => !(r.currency === 'USD' && r.month === '2026-09'));
    expect(err(() => submit(f, 100))).toContain('缺少 2026-09 的 USD 月末汇率');
  });
  it('两级须由不同的人签：同一人签过一级后不能再签另一级', () => {
    const auth = tiers(['主管'], ['总经理'], ['总经理', '副总']);
    const f = setup({ paid: false }), r = submit(f, 60000, auth), id = String(r.result.id);
    expect(levels(r.state, id)).toEqual(['pay_gt5', 'pay_new_supplier']);
    let s = asWith('总经理', auth, r.state, decide(id)).state;
    // 总经理签了只有他能签的金额档，首笔付款加签留给副总。
    expect(s.payables!.requests!.find(x => x.id === id)!.approvals!.map(a => a.level)).toEqual(['pay_gt5']);
    expect(getMistReviewTasks(s).find(t => t.id === 'payment:' + id)!.reviewerIds).toEqual(['副总']);
    expect(err(() => asWith('总经理', auth, s, decide(id, 'approved', '再签')))).toContain('已签过');
    expect(s.payables!.requests!.find(x => x.id === id)!.state).toBe('pending');
    s = asWith('副总', auth, s, decide(id)).state;
    expect(s.payables!.requests!.find(x => x.id === id)!.state).toBe('approved');
  });
  it('两级只有同一位可审批人时拒绝提交，提示配置第二位审批人', () => {
    const f = setup({ paid: false });
    expect(err(() => submit(f, 60000, tiers(['主管'], ['总经理'], ['总经理'])))).toContain('第二位审批人');
    // 申请人本人不算审批人：去掉申请人后只剩一人，同样拒绝。
    expect(err(() => submit(f, 1000, tiers(['业务-王', '主管'], [], ['主管'])))).toContain('第二位审批人');
  });
  it('两级按原路由落到同一人时，并入其他合格审批人；无冲突时不改原路由', () => {
    const conflict = { ...tiers(['主管'], ['总经理'], ['总经理']), paymentTierAlternateIds: { pay_lt5: [], pay_gt5: ['副总'], pay_new_supplier: ['副总'] } };
    const f = setup({ paid: false }), r = submit(f, 60000, conflict), id = String(r.result.id);
    expect(r.state.payables!.requests!.find(x => x.id === id)!.tier!.levels).toEqual([{ level: 'pay_gt5', reviewerIds: ['总经理', '副总'] }, { level: 'pay_new_supplier', reviewerIds: ['总经理', '副总'] }]);
    let s = asWith('副总', conflict, r.state, decide(id)).state;
    expect(err(() => asWith('副总', conflict, s, decide(id, 'approved', '再签')))).toContain('已签过');
    expect(s.payables!.requests!.find(x => x.id === id)!.state).toBe('pending');
    s = asWith('总经理', conflict, s, decide(id)).state;
    expect(s.payables!.requests!.find(x => x.id === id)!.approvals!.map(a => a.actorId).sort()).toEqual(['总经理', '副总'].sort());
    expect(s.payables!.requests!.find(x => x.id === id)!.state).toBe('approved');
    // 无冲突：原路由主管 + 总经理，不并入副总。
    const plain = { ...tiers(['主管'], ['总经理'], ['总经理']), paymentTierAlternateIds: { pay_lt5: ['副总'], pay_gt5: ['副总'], pay_new_supplier: ['副总'] } };
    const small = submit(f, 1000, plain);
    expect(small.state.payables!.requests!.find(x => x.id === small.result.id)!.tier!.levels).toEqual([{ level: 'pay_lt5', reviewerIds: ['主管'] }, { level: 'pay_new_supplier', reviewerIds: ['总经理'] }]);
  });
  it('仍只有同一人能签全部级别时拒绝提交，写明缺哪一级', () => {
    const f = setup({ paid: false });
    const msg = err(() => submit(f, 60000, { ...tiers(['主管'], ['总经理'], ['总经理']), paymentTierAlternateIds: { pay_lt5: ['副总'], pay_gt5: [], pay_new_supplier: [] } }));
    expect(msg).toContain('缺少第二位审批人');
    expect(msg).toContain('请联系管理员为另一位领导授予「5 万元以上档」或「首笔付款加签（总经理级）」审批权限');
    // 上下文没带成员目录时也用名册里的姓名，不把账号编号露给用户。
    f.s.members = [{ userId: '总经理', name: '周总', addedBy: 'company', addedByName: '公司成员', addedAt: '' }] as any;
    expect(err(() => submit(f, 60000, { ...tiers(['主管'], ['总经理'], ['总经理']), paymentTierAlternateIds: { pay_lt5: ['副总'], pay_gt5: [], pay_new_supplier: [] } }))).toContain('当前只有 周总 能审批');
  });
  it('分档规则前批准、没有冻结档位的申请不能登记付款；申请人撤回后重新提交得到正确档位', () => {
    const f = setup({ paid: false }), r = submit(f, 60000, tiers(['主管'], ['总监'], ['总经理'])), id = String(r.result.id);
    const s0 = structuredClone(r.state), old = s0.payables!.requests!.find(x => x.id === id)!;
    delete old.tier; delete old.approvals; old.state = 'approved'; old.decision = { actorId: '主管', actor: '主管', at: '2026-10-13T02:00:00.000Z', decision: 'approved', note: '旧规则批准' };
    const pay = { type: 'payable.payment.register', payload: { requestId: id, date: today, amount: 60000, reference: 'B-OLD', allocations: [{ billId: f.billId, amount: 60000 }] } };
    expect(err(() => as('财务-林', s0, pay))).toContain('在付款审批分档规则生效前批准，须由申请人撤回后重新提交审批');
    expect(s0.payables!.requests!.find(x => x.id === id)!.state).toBe('approved');
    const s1 = as('业务-王', s0, { type: 'payable.request.cancel', payload: { id, reason: '按分档规则重新审批' } }).state;
    const again = submit({ ...f, s: s1 }, 60000, tiers(['主管'], ['总监'], ['总经理']));
    expect(levels(again.state, String(again.result.id))).toEqual(['pay_gt5', 'pay_new_supplier']);
  });
  describe('拆单防范：同一供应商近 30 天累计定档', () => {
    const twoBills = (opts: { currency?: string } = {}) => { const f = setup({ amount: 60000, ...opts }); const s = run(f.s, { ...bill(f.po1.supplierId, [{ purchaseId: f.po1.id, amount: 40000 }], { currency: f.po1.currency }), payload: { ...bill(f.po1.supplierId, [{ purchaseId: f.po1.id, amount: 40000 }], { currency: f.po1.currency }).payload, invoiceNo: 'VAT-002' } }).state; const ids = payableBills(s, today).map(b => b.id); return { ...f, s, ids }; };
    const req = (f: ReturnType<typeof twoBills>, s: MistState, billId: string, amount: number, now = '2026-10-14T02:00:00.000Z') => applyMistCommand(s, { ...billRequest(f.po1.supplierId, [{ billId, amount }]), payload: { ...billRequest(f.po1.supplierId, [{ billId, amount }]).payload, currency: f.po1.currency } } as any, { ...ctx('业务-王', now), id: () => `split-${++seq}`, authority: { supplier: {}, ...AUTH } } as MistContext);
    const lv = (r: ReturnType<typeof req>) => levels(r.state, String(r.result.id));
    it('两笔各 3 万元同供应商 30 天内：第二笔需 5 万元以上档，审批详情写明累计', () => {
      const f = twoBills(), a = req(f, f.s, f.ids[0], 30000, '2026-09-20T02:00:00.000Z'), b = req(f, a.state, f.ids[1], 30000);
      expect(levels(a.state, String(a.result.id))).toEqual(['pay_lt5']);
      expect(levels(b.state, String(b.result.id))).toEqual(['pay_gt5']);
      expect(b.state.payables!.requests!.find(x => x.id === b.result.id)!.tier).toMatchObject({ cnyAmount: 30000, cumulativeCnyAmount: 60000 });
      expect(getMistReviewTasks(b.state).find(t => t.id === 'payment:' + b.result.id)!.details.find(d => d.label === '审批档位')!.value).toContain('近 30 天同一供应商累计 60,000.00 CNY（含本次）');
      // 已批准未付、已付同样计入。
      const paid = structuredClone(a.state); paid.payables!.requests!.find(x => x.id === a.result.id)!.state = 'paid';
      expect(lv(req(f, paid, f.ids[1], 30000))).toEqual(['pay_gt5']);
    });
    it('超过 30 天或前一笔已撤回、退回：不累计', () => {
      const f = twoBills(), a = req(f, f.s, f.ids[0], 30000, '2026-09-14T02:00:00.000Z');
      expect(lv(req(f, a.state, f.ids[1], 30000))).toEqual(['pay_lt5']);
      const inside = req(f, f.s, f.ids[0], 30000, '2026-09-15T02:00:00.000Z');
      expect(lv(req(f, inside.state, f.ids[1], 30000))).toEqual(['pay_gt5']);
      const cancelled = applyMistCommand(inside.state, { type: 'payable.request.cancel', payload: { id: inside.result.id, reason: '重报' } } as any, ctx('业务-王')).state;
      expect(lv(req(f, cancelled, f.ids[1], 30000))).toEqual(['pay_lt5']);
      const rejected = structuredClone(inside.state); rejected.payables!.requests!.find(x => x.id === inside.result.id)!.state = 'rejected';
      expect(lv(req(f, rejected, f.ids[1], 30000))).toEqual(['pay_lt5']);
    });
    it('外币：已冻结的用冻结折算额，没有冻结的按提交日记账汇率折算；缺汇率明确拒绝', () => {
      const f = twoBills({ currency: 'USD' }), a = req(f, f.s, f.ids[0], 4000);
      const b = req(f, a.state, f.ids[1], 4000); // 2 × 4000 × 7.1180 = 56,944
      expect(b.state.payables!.requests!.find(x => x.id === b.result.id)!.tier).toMatchObject({ cnyAmount: 28472, cumulativeCnyAmount: 56944 });
      expect(levels(b.state, String(b.result.id))).toEqual(['pay_gt5']);
      // 前一笔没有冻结档位且提交日缺汇率：不静默少算，拒绝提交。
      const legacy = structuredClone(a.state); delete legacy.payables!.requests!.find(x => x.id === a.result.id)!.tier;
      expect(lv(req(f, legacy, f.ids[1], 4000))).toEqual(['pay_gt5']);
      legacy.fxPeriodRates = legacy.fxPeriodRates!.filter(r => !(r.currency === 'USD' && r.month === '2026-08'));
      legacy.payables!.requests!.find(x => x.id === a.result.id)!.submittedAt = '2026-09-20T02:00:00.000Z';
      expect(err(() => req(f, legacy, f.ids[1], 4000))).toContain('缺少 2026-08 的 USD 月末汇率');
    });
  });
  it('权限不足：没有对应档位的审批人时拒绝提交；审批人当前已失去该档时拒绝决定', () => {
    const f = setup();
    expect(err(() => submit(f, 60000, tiers(['财务主管'], [], ['总经理'])))).toContain('没有可审批「5 万元以上档」');
    const r = submit(f, 60000), id = String(r.result.id);
    expect(err(() => asWith('总监', tiers(['财务主管'], [], ['总经理']), r.state, decide(id)))).toContain('有效审批主管');
    expect(r.state.payables!.requests!.find(x => x.id === id)!.state).toBe('pending');
  });
});

describe('往来冻结下的供应商付款', () => {
  const holdReason = '结算争议待核实';
  function fixture(purpose: 'bill' | 'prepayment' | 'settlement', shared = false, fresh = false) {
    const { state, po1: original } = demo();
    const po1 = fresh ? state.fulfillment.purchases[3]! : original;
    if (fresh) po1.state = 'approved';
    let s = state;
    let relation = s.market.relations.find(r => r.supplierId === po1.supplierId);
    if (!relation) {
      const r = run(s, { type: 'market.relation.save', payload: { input: { category: 'Supplier', supplierId: po1.supplierId, customerId: '', name: po1.supplier, country: '', address: '', aliases: [], fileIds: [], note: '' } } });
      s = r.state; relation = s.market.relations.find(x => x.id === r.result.id)!;
    }
    // 同一往来同时具有客户和供应商身份：显示组织名，不以客户名误判供应商身份。
    if (shared) { relation.customerId = s.customers[0].id; relation.category = 'Customer'; relation.name = s.customers[0].name; relation.aliases = [po1.supplier, '模拟工厂财务']; }
    const relationId = relation.id, message = `${relation.name} 往来已冻结：${holdReason}`;
    let command: { type: string; payload: Record<string, unknown> };
    let allocations: Array<{ billId: string; amount: number }> = [];
    if (purpose === 'bill') {
      const b = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 1000 }])); s = b.state;
      allocations = [{ billId: String(b.result.id), amount: 1000 }];
      command = billRequest(po1.supplierId, allocations);
    } else if (purpose === 'prepayment') {
      const plan = run(s, { type: 'payable.plan.register', payload: { purchaseId: po1.id, amount: 1000, trigger: '签约', basis: '合同付款条款' } }); s = plan.state;
      command = { type: 'payable.request.submit', payload: { purpose, planId: plan.result.id, amount: 1000, reason: '按合同申请' } };
    } else {
      const st = as('业务-王', s, { type: 'payable.settlement.submit', payload: { purchaseId: po1.id, receiptIds: s.fulfillment.receipts.filter(r => r.purchaseId === po1.id).map(r => r.id) } }); s = st.state;
      s = as('财务-林', s, { type: 'payable.settlement.confirm', payload: { id: st.result.id, prepaymentApplied: 0 } }).state;
      command = { type: 'payable.request.submit', payload: { purpose, settlementId: st.result.id, amount: 1000, reason: '票未到，按结算先付' } };
    }
    const freeze = (st: MistState, frozen = true) => run(st, { type: 'market.relation.hold', payload: { id: relationId, frozen, reason: frozen ? holdReason : '争议已解决' } }).state;
    return { s, po1, command, allocations, freeze, message, relationId };
  }

  for (const shared of [false, true]) for (const purpose of ['bill', 'prepayment', 'settlement'] as const) {
    it(`${shared ? '双身份组织' : '供应商组织'} / ${purpose}：冻结拒绝提交与逐级批准且不改状态，解冻恢复`, () => {
      const f = fixture(purpose, shared);
      let s = f.freeze(f.s); const before = structuredClone(s);
      expect(() => as('业务-王', s, f.command)).toThrow(f.message); expect(s).toEqual(before);
      s = f.freeze(s, false);
      const req = as('业务-王', s, f.command), id = String(req.result.id); s = f.freeze(req.state);
      const pending = structuredClone(s);
      expect(() => as('主管-周', s, decide(id))).toThrow(f.message); expect(s).toEqual(pending);
      // 退回不受冻结影响；仍可查看审批待办。
      expect(getMistReviewTasks(s).some(t => t.id === 'payment:' + id)).toBe(true);
      expect(as('主管-周', s, decide(id, 'rejected')).state.payables!.requests!.find(r => r.id === id)!.state).toBe('rejected');
      s = as('主管-周', f.freeze(s, false), decide(id)).state;
      expect(s.payables!.requests!.find(r => r.id === id)!.state).toBe('pending');
      s = f.freeze(s); const partial = structuredClone(s);
      expect(() => as('总经理-沈', s, decide(id))).toThrow(f.message); expect(s).toEqual(partial);
      s = review(f.freeze(s, false), id).state;
      expect(s.payables!.requests!.find(r => r.id === id)!.state).toBe('approved');
    });
  }

  it.each(['bill', 'prepayment', 'settlement'] as const)('%s：已批实付不拦截，事件保留登记时冻结事实；冲回不受影响', purpose => {
    const f = fixture(purpose), req = as('业务-王', f.s, f.command), id = String(req.result.id);
    let s = f.freeze(review(req.state, id).state);
    const paid = as('财务-林', s, { type: 'payable.payment.register', payload: { requestId: id, date: today, amount: 1000, reference: 'HOLD-PAID', allocations: f.allocations } }); s = paid.state;
    expect(s.payables!.requests!.find(r => r.id === id)!.state).toBe('paid');
    const audit = s.events.find(e => e.entityId === paid.result.id && e.text.includes('登记'))!;
    expect(audit.text).toContain('登记时：' + f.message);
    expect(f.freeze(s, false).events.find(e => e.id === audit.id)!.text).toBe(audit.text);
    s = as('财务-林', s, { type: 'payable.payment.reverse', payload: { supplierPaymentId: paid.result.id, reason: '登记凭证更正' } }).state;
    expect(supplierPayments(s).find(p => p.id === paid.result.id)!.reversed).toBeTruthy();
  });

  it('历史补登不拦且留痕，退款、对账和查看不受影响', () => {
    const f = fixture('prepayment', false, true); let s = f.freeze(f.s);
    const paid = as('财务-林', s, { type: 'payable.payment.backfill', payload: { planId: f.command.payload.planId, date: '2026-09-01', amount: 1000, reference: 'HOLD-BACKFILL' } }); s = paid.state;
    expect(s.events.find(e => e.entityId === paid.result.id)!.text).toContain('登记时：' + f.message);
    expect(paymentRequests(s)).toHaveLength(0);
    expect(() => supplierStatement(s, f.po1.supplierId, '2026-09-01', today)).not.toThrow();
    expect(supplierPayments(s).find(p => p.id === paid.result.id)!.backfill).toBe(true);
    s = as('业务-王', s, { type: 'payable.purchase.cancel', payload: { purchaseId: f.po1.id, reason: '采购取消，工厂退回预付', prepayment: 'refund' } }).state;
    const refund = as('财务-林', s, { type: 'payable.prepayment.refund', payload: { purchaseId: f.po1.id, amount: 1000, date: today, reference: 'HOLD-REFUND', reason: '供应商退回预付' } });
    expect(purchasePrepaymentReadback(refund.state, f.po1.id).refunded).toBe(1000);
  });

  it.each(['supplier', 'relation', 'alias', 'unrelated'] as const)('财务直接实付 / %s：按收款方匹配冻结，只留痕不拦截，解冻后不再标记', name => {
    const f = fixture('bill', true);
    const payee = name === 'supplier' ? f.po1.supplier : name === 'relation' ? f.s.market.relations.find(r => r.id === f.relationId)!.name : name === 'alias' ? '模拟工厂财务' : '模拟无关收款方';
    const command = { type: 'finance.payment.save', payload: { date: today, payee, amount: 100, currency: 'CNY', ref: '银行已付' } };
    const paid = run(f.freeze(f.s), command);
    const audit = paid.state.events.find(e => e.entityId === paid.result.id)!;
    expect(audit.text.includes('登记时：' + f.message)).toBe(name !== 'unrelated');
    const thawed = run(f.freeze(paid.state, false), command);
    expect(thawed.state.events.find(e => e.entityId === thawed.result.id)!.text).not.toContain('冻结');
    expect(thawed.state.events.find(e => e.id === audit.id)!.text).toBe(audit.text);
    expect(() => run(paid.state, { type: 'finance.payment.reverse', payload: { paymentId: paid.result.id, reason: '流水重复登记' } })).not.toThrow();
  });
});

describe('payablesFxPositions 历史月末快照口径', () => {
  it('按 asOf 准确计算跨月供应商未分配付款与跨月冲回，不被后续月份动作倒灌', () => {
    const c = ctx('财务-林', '2026-10-15T02:00:00.000Z');
    const s = createMistState(c, 'empty');
    s.payables = {
      bills: [
        { id: 'b-sep', code: 'AP-SEP', supplierId: 'sup-u', supplier: 'Overseas Mill', invoiceNo: 'INV-SEP', invoiceDate: '2026-09-10', currency: 'USD', amount: 1000, taxAmount: 0, taxRate: '0%', lines: [], terms: [], due: '2026-10-10', dueBasis: '', fileIds: [], note: '', state: 'open', registeredAt: '2026-09-10T02:00:00Z', registeredBy: '林' },
        { id: 'b-oct', code: 'AP-OCT', supplierId: 'sup-u', supplier: 'Overseas Mill', invoiceNo: 'INV-OCT', invoiceDate: '2026-10-05', currency: 'USD', amount: 500, taxAmount: 0, taxRate: '0%', lines: [], terms: [], due: '2026-11-05', dueBasis: '', fileIds: [], note: '', state: 'open', registeredAt: '2026-10-05T02:00:00Z', registeredBy: '林' },
      ],
      payments: [
        // p1: 9月付款 700，9月分配 300 给 b-sep，10月才分配剩余 400 给 b-oct -> 9月末未分配应为 400
        { id: 'sp-1', paymentId: 'v1', code: 'PAY-1', supplierId: 'sup-u', supplier: 'Overseas Mill', date: '2026-09-15', amount: 700, currency: 'USD', reference: 'P1', fileIds: [], note: '', createdAt: '2026-09-15T02:00:00Z', actor: '林' },
        // p2: 9月付款 200 未分配，10月才被冲回 -> 9月末未分配仍应含 200
        { id: 'sp-2', paymentId: 'v2', code: 'PAY-2', supplierId: 'sup-u', supplier: 'Overseas Mill', date: '2026-09-20', amount: 200, currency: 'USD', reference: 'P2', fileIds: [], note: '', createdAt: '2026-09-20T02:00:00Z', actor: '林' },
      ],
      allocations: [
        { id: 'pa-1', billId: 'b-sep', supplierPaymentId: 'sp-1', amount: 300, at: '2026-09-15T02:00:00Z', actor: '林' },
        { id: 'pa-2', billId: 'b-oct', supplierPaymentId: 'sp-1', amount: 400, at: '2026-10-06T02:00:00Z', actor: '林' },
      ],
      reversals: [
        { id: 'rev-p2', kind: 'payment', targetId: 'sp-2', at: '2026-10-08T02:00:00Z', actor: '林', reason: '10月冲回9月付款' },
      ],
      plans: [], requests: [], settlements: [], deductions: [], prepaymentMoves: [],
    };
    const sep = payablesFxPositions(s, '2026-09-30');
    expect(sep.find(x => x.kind === 'payable' && x.refId === 'b-sep')?.amount).toBe(-700);
    expect(sep.some(x => x.refId === 'b-oct')).toBe(false);
    expect(sep.find(x => x.kind === 'supplierUnapplied' && x.refId === 'sp-1')?.amount).toBe(400);
    expect(sep.find(x => x.kind === 'supplierUnapplied' && x.refId === 'sp-2')?.amount).toBe(200);

    const oct = payablesFxPositions(s, '2026-10-31');
    expect(oct.find(x => x.kind === 'payable' && x.refId === 'b-oct')?.amount).toBe(-100);
    expect(oct.some(x => x.kind === 'supplierUnapplied')).toBe(false);
  });

  it('billRecognizedDate 真源与 payablesFxPositions 暂挂票据/扣款时点化：暂挂不计入、次月关联不倒灌、次月冲回扣款不篡改上月调汇', () => {
    const c = ctx('财务-林', '2026-12-10T02:00:00.000Z');
    const s = createMistState(c, 'empty');
    const baseBill = {
      supplierId: 'sup-u', supplier: 'Overseas Mill', currency: 'USD', taxAmount: 0, taxRate: '0%',
      terms: [], due: '2026-12-30', dueBasis: '', fileIds: [], note: '', state: 'open' as const,
      registeredBy: '林',
    };
    const billHeldStill = {
      ...baseBill, id: 'b-held', code: 'AP-HELD', invoiceNo: 'INV-H', invoiceDate: '2026-11-10', amount: 1000,
      registeredAt: '2026-11-10T02:00:00Z',
      lines: [
        { purchaseId: 'po-1', purchaseCode: 'PO-1', kind: 'material' as const, amount: 600, awaitingSettlement: true, settlementId: 'st-1', settlementCode: 'ST-1', linkedAt: '2026-11-20T02:00:00Z', linkedBy: '林' },
        { purchaseId: 'po-2', purchaseCode: 'PO-2', kind: 'material' as const, amount: 400, awaitingSettlement: true },
      ],
    };
    const billLinkedNextMonth = {
      ...baseBill, id: 'b-linked-dec', code: 'AP-DEC-LINK', invoiceNo: 'INV-DL', invoiceDate: '2026-11-12', amount: 800,
      registeredAt: '2026-11-12T02:00:00Z',
      lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-1', kind: 'material' as const, amount: 800, awaitingSettlement: true, settlementId: 'st-1', settlementCode: 'ST-1', linkedAt: '2026-12-05T02:00:00Z', linkedBy: '林' }],
    };
    const billNormalWithDed = {
      ...baseBill, id: 'b-ded', code: 'AP-DED', invoiceNo: 'INV-DED', invoiceDate: '2026-11-05', amount: 1000,
      registeredAt: '2026-11-05T02:00:00Z',
      lines: [{ purchaseId: 'po-3', purchaseCode: 'PO-3', kind: 'material' as const, amount: 1000 }],
    };
    const billNoInvDate = {
      ...baseBill, id: 'b-nodate', code: 'AP-ND', invoiceNo: 'INV-ND', invoiceDate: '', amount: 200,
      registeredAt: '2026-11-18T02:00:00Z', lines: [],
    };
    const billVoidHeld = { ...billHeldStill, id: 'b-void-held', state: 'void' as const };

    // 1) billRecognizedDate 精确语义
    expect(billRecognizedDate(billHeldStill)).toBe('');
    expect(billRecognizedDate(billVoidHeld)).toBe('');
    expect(billRecognizedDate(billLinkedNextMonth)).toBe('2026-12-05');
    expect(billRecognizedDate(billNormalWithDed)).toBe('2026-11-05');
    expect(billRecognizedDate(billNoInvDate)).toBe('2026-11-18');

    // 2) payablesFxPositions 跨月暂挂与扣款时点化
    s.payables = {
      bills: [billHeldStill, billLinkedNextMonth, billNormalWithDed],
      payments: [],
      allocations: [],
      plans: [],
      requests: [],
      reversals: [],
      settlements: [],
      prepaymentMoves: [],
      deductions: [
        // d1: 11月登记 200，12月冲回 -> 11月末仍应生效（扣减 200），12月末失效（恢复）
        {
          id: 'dd-1', code: 'DD-1', supplierId: 'sup-u', supplier: 'Overseas Mill', currency: 'USD', amount: 200,
          claimId: 'cl-1', claimCode: 'CLM-1', recoveryId: 'rec-1', billId: 'b-ded', billCode: 'AP-DED',
          reference: 'DN-1', note: '', at: '2026-11-15T02:00:00Z', actor: '林',
          reversed: { at: '2026-12-05T02:00:00Z', actor: '林', reason: '次月冲回扣款' },
        },
        // d2: 11月登记 150，11月当月冲回 -> 11月末不扣减
        {
          id: 'dd-2', code: 'DD-2', supplierId: 'sup-u', supplier: 'Overseas Mill', currency: 'USD', amount: 150,
          claimId: 'cl-1', claimCode: 'CLM-1', recoveryId: 'rec-1', billId: 'b-ded', billCode: 'AP-DED',
          reference: 'DN-2', note: '', at: '2026-11-16T02:00:00Z', actor: '林',
          reversed: { at: '2026-11-25T02:00:00Z', actor: '林', reason: '当月冲回扣款' },
        },
      ],
    };

    const nov = payablesFxPositions(s, '2026-11-30');
    expect(nov.some(x => x.refId === 'b-held')).toBe(false);
    expect(nov.some(x => x.refId === 'b-linked-dec')).toBe(false);
    // 11 月末 b-ded = -(1000 - 200) = -800（dd-1 未冲回有效，dd-2 当月已冲回不扣）
    expect(nov.find(x => x.refId === 'b-ded')?.amount).toBe(-800);

    const dec = payablesFxPositions(s, '2026-12-31');
    expect(dec.some(x => x.refId === 'b-held')).toBe(false);
    expect(dec.find(x => x.refId === 'b-linked-dec')?.amount).toBe(-800);
    // 12 月末 dd-1 已冲回，b-ded 恢复 -1000
    expect(dec.find(x => x.refId === 'b-ded')?.amount).toBe(-1000);
  });
});

describe('lineAmountMinor BigInt 真源统一（采购/验收/结算零 1 分漂移）', () => {
  it('1.005 × 1 与 1.005 × 7 在 lineAmountMinor / 合同 / 验收 / 结算中严格一致，分次收货 0.1+0.2 无浮点漂移', () => {
    expect(lineAmountMinor(1.005, 1)).toBe(101);
    expect(lineAmount(1.005, 1)).toBe(1.01);
    expect(lineAmountMinor(1.005, 7)).toBe(704);
    expect(lineAmount(1.005, 7)).toBe(7.04);
    expect(purchaseContractMinor({ quantity: 1.005, price: 1 })).toBe(101);
    expect(purchaseContractMinor({ quantity: 1.005, price: 7 })).toBe(704);

    const { state, po1 } = demo();
    po1.quantity = 1.005;
    po1.price = 7;
    po1.received = 1.005;
    state.fulfillment.receipts = state.fulfillment.receipts.filter(r => r.purchaseId !== po1.id);
    state.fulfillment.receipts.push(
      { id: 'rc-frac-1', purchaseId: po1.id, date: '2026-10-10', quantity: 0.1, rejected: 0, destination: 'warehouse', location: '上海仓', evidence: '第1批', fileIds: [], at: '2026-10-10T02:00:00Z', actor: '仓管' },
      { id: 'rc-frac-2', purchaseId: po1.id, date: '2026-10-11', quantity: 0.2, rejected: 0, destination: 'warehouse', location: '上海仓', evidence: '第2批', fileIds: [], at: '2026-10-11T02:00:00Z', actor: '仓管' },
      { id: 'rc-frac-3', purchaseId: po1.id, date: '2026-10-12', quantity: 0.705, rejected: 0, destination: 'warehouse', location: '上海仓', evidence: '第3批', fileIds: [], at: '2026-10-12T02:00:00Z', actor: '仓管' },
    );
    expect(purchaseAcceptedMinor(state, po1)).toBe(704);
    const submitted = run(state, {
      type: 'payable.settlement.submit',
      payload: { purchaseId: po1.id, receiptIds: ['rc-frac-1', 'rc-frac-2', 'rc-frac-3'], final: true },
    });
    const st = submitted.state.payables!.settlements!.find(x => x.id === submitted.result.id)!;
    expect(st.quantity).toBe(1.005);
    expect(st.amount).toBe(7.04);
  });
});

describe('Wave 29 Track 2 (P1-2): 应付模块公历日期严格校验', () => {
  it('拒绝 2026-02-31 / 2026-09-31 / 2026-99-99 / 2026-10-00，放行闰日 2024-02-29', () => {
    const { state, po1 } = demo();
    const invalidDays = ['2026-02-31', '2026-09-31', '2026-99-99', '2026-10-00'];
    for (const bad of invalidDays) {
      expect(err(() => run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 100 }], { invoiceNo: `BAD-I-${bad}`, invoiceDate: bad })))).toContain('格式无效');
      expect(err(() => run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 100 }], { invoiceNo: `BAD-D-${bad}`, due: bad })))).toContain('格式无效');
      expect(err(() => run(state, { type: 'payable.plan.register', payload: { purchaseId: po1.id, amount: 100, trigger: '节点', basis: '合同', due: bad } }))).toContain('格式无效');
    }
    // 闰日 2024-02-29 合法放行
    const ok = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 100 }], { invoiceNo: 'LEAP-OK', invoiceDate: '2024-02-29', due: '2024-03-31' }));
    expect(ok.state.payables!.bills.find(b => b.id === ok.result.id)?.invoiceDate).toBe('2024-02-29');
  });
});

describe('Wave 61-Fix-A: 应付防静默超付、专票税额、短交上限、退款账户与冲回一致性', () => {
  const mkHelpers = () => {
    let rc = 0;
    const receive = (st: MistState, purchaseId: string, quantity: number, rejected = 0) => { const id = 'w61-rcpt-' + (++rc); st.fulfillment.receipts.push({ id, purchaseId, quantity, rejected, destination: 'warehouse', location: '嘉兴仓', date: '2026-10-13', evidence: '收货单', fileIds: [], actor: '仓库', createdAt: '2026-10-13T02:00:00.000Z' } as any); return id; };
    const prepaid = () => {
      const { state, po1, po2 } = demo();
      let s = run(state, { type: 'payable.plan.register', payload: { purchaseId: po1.id, amount: 33480, trigger: '合同签订后 7 天内', basis: '合同第 5 条' } }).state;
      const planId = prepaymentPlans(s)[0].id;
      const req = as('业务-王', s, { type: 'payable.request.submit', payload: { purpose: 'prepayment', planId, amount: 33480, reason: '按合同申请预付' } }); s = req.state;
      s = review(s, String(req.result.id)).state;
      const paid = as('财务-林', s, { type: 'payable.payment.register', payload: { requestId: req.result.id, date: '2026-10-14', amount: 33480, reference: 'BANK-PP' } }); s = paid.state;
      return { s, po1, po2, prepaymentId: String(paid.result.id) };
    };
    const submit = (st: MistState, purchaseId: string, receiptIds: string[], extra: Record<string, unknown> = {}, actor = '业务-王') => as(actor, st, { type: 'payable.settlement.submit', payload: { purchaseId, receiptIds, ...extra } });
    const confirm = (st: MistState, id: string, prepaymentApplied: number, extra: Record<string, unknown> = {}, actor = '财务-林') => as(actor, st, { type: 'payable.settlement.confirm', payload: { id, prepaymentApplied, ...extra } });
    return { receive, prepaid, submit, confirm };
  };
  it('P0-1: 作废票据若会导致同结算其他票据抵扣溢出超付则拦截，并在读模型暴露 overpaidMinor/overpaid', () => {
    const { receive, prepaid, submit, confirm } = mkHelpers();
    let { s, po1 } = prepaid();
    const r1 = receive(s, po1.id, 1000);
    const st = submit(s, po1.id, [r1], { final: true }); s = st.state;
    const settlementId = String(st.result.id);
    // 确认结算净额 46500，预付抵扣 13950（写明调整原因）
    s = confirm(s, settlementId, 13950, { adjustReason: '分期抵扣验证' }).state;
    // 开两张票覆盖该结算：B1=20000，B2=26500
    const b1Res = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 20000, settlementId } as any], { invoiceNo: 'VOID-B1' })); s = b1Res.state;
    const b2Res = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 26500, settlementId } as any], { invoiceNo: 'VOID-B2' })); s = b2Res.state;
    const b1Id = String(b1Res.result.id), b2Id = String(b2Res.result.id);
    // 注入一笔已付按结算先付款（advance=14000）：目前全部抵在登记较早的 B1 上；B2 申请付清剩余未付
    s.payables!.payments.push({ id: 'adv-1', paymentId: 'p-adv-1', code: 'SP-ADV-1', supplierId: po1.supplierId, supplier: po1.supplier, date: today, amount: 14000, currency: 'CNY', reference: 'ADV-REF', fileIds: [], note: '', createdAt: today + 'T00:00:00Z', actor: '财务-林', purpose: 'settlement', purchaseId: po1.id, settlementId });
    const b2View = payableBills(s, today).find(x => x.id === b2Id)!;
    expect(b2View).toMatchObject({ overpaidMinor: 0, overpaid: false, advanceCredit: 0 });
    s = as('业务-王', s, { type: 'payable.request.submit', payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'CNY', lines: [{ billId: b2Id, amount: b2View.open }], reason: '付 B2' } }).state;
    // 作废 B1 会把 14000 先付款抵扣转至 B2，导致 B2 承诺总额 > 26500，必须阻断
    expect(err(() => as('财务-林', s, { type: 'payable.bill.void', payload: { id: b1Id, reason: '试图作废' } }))).toContain('超付');
    // 若直接构造超付脏状态，payableBills 读模型必须暴露 overpaidMinor 与 overpaid
    s.payables!.allocations.push({ id: 'alloc-over', supplierPaymentId: 'pay-over', billId: b2Id, amount: 30000, currency: 'CNY', at: s.payables!.bills[0].registeredAt, actor: '测试' });
    const b2Corrupt = payableBills(s, today).find(x => x.id === b2Id)!;
    expect(b2Corrupt.overpaid).toBe(true);
    expect(b2Corrupt.overpaidMinor).toBeGreaterThan(0);
  });

  it('P0/P1-3/P2: 专票强制显式税额、退款绑定可选银行账户、付款冲回带 reversalOf、追偿缺 agreed 抛 DATA_INVALID、混合追偿冲回刷新引用日期、确认结算拒吞损坏 prepaymentApplied', () => {
    const { receive, prepaid, submit, confirm } = mkHelpers();
    let { s, po1 } = prepaid();
    s.files.push({ id: 'vat-pdf', name: 'vat.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'k/vat', createdAt: today + 'T00:00:00Z' });
    // 专票缺 taxAmount / null / NaN 拒绝；显式 0 放行
    for (const badTax of [undefined, null, Number.NaN]) {
      expect(err(() => run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 100 }], { invoiceType: 'vat-special', invoiceNo: `VAT-BAD-${String(badTax)}`, taxAmount: badTax, fileIds: ['vat-pdf'] })))).toContain('明确填写税额');
    }
    expect(run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 100, awaitingSettlement: true } as any], { invoiceType: 'vat-special', invoiceNo: 'VAT-ZERO-EXPLICIT', taxAmount: 0, fileIds: ['vat-pdf'] })).result.id).toBeTruthy();

    // P1-3: 预付退款传入 accountId 写入付款凭证并计入银行账户余额
    s = as('财务-林', s, { type: 'finance.account.save', payload: { name: '退款账户', bankName: '测试行', accountNo: 'ACC-REFUND', currency: 'CNY', openingDate: '2026-01-01', openingBalance: 1000 } } as any).state;
    const accId = s.bankAccounts!.at(-1)!.id;
    const fin = submit(s, po1.id, [receive(s, po1.id, 500)], { final: true });
    s = confirm(fin.state, String(fin.result.id), 23250).state;
    s = as('财务-林', s, { type: 'payable.prepayment.refund', payload: { purchaseId: po1.id, amount: 1000, date: today, reference: 'TT-ACC-1', reason: '退款', accountId: accId } }).state;
    expect(s.payments.at(-1)).toMatchObject({ accountId: accId, amount: -1000 });

    // P2: 付款冲回补 reversalOf
    const pp = prepaid().s;
    const origPay = pp.payables!.payments[0];
    const payRevState = as('财务-林', pp, { type: 'payable.payment.reverse', payload: { supplierPaymentId: origPay.id, reason: '冲回原付款' } }).state;
    expect(payRevState.payments.at(-1)?.reversalOf).toBe(origPay.paymentId);

    // P0: 扣款登记缺 agreed 抛 DATA_INVALID
    const ds = s;
    ds.payables!.bills.push({ id: 'b-ded', code: 'AP-DED', supplierId: po1.supplierId, supplier: po1.supplier, invoiceNo: 'DED-1', invoiceDate: today, currency: 'CNY', amount: 500, taxAmount: 0, taxRate: '0%', lines: [{ purchaseId: po1.id, purchaseCode: po1.code, kind: 'material', amount: 500 }], terms: [], due: today, dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: today + 'T00:00:00Z', registeredBy: '财务-林' });
    (ds as any).platform = { claims: [{ id: 'cl-bad', code: 'CLM-BAD', state: 'Open', coordination: { recoveries: [{ id: 'rec-bad', supplierId: po1.supplierId, supplierName: po1.supplier, currency: 'CNY', state: 'Agreed', method: 'deduction', events: [] }, { id: 'rec-mix', supplierId: po1.supplierId, supplierName: po1.supplier, currency: 'CNY', state: 'Agreed', method: 'mixed', agreed: 100, settlements: [{ id: 'st-r1', kind: 'receipt', amount: 40, currency: 'CNY', date: '2026-10-08', reference: 'REC-REF-40', at: '2026-10-08T00:00:00Z', by: '财务', byId: 'fin' }], events: [] }] } }] };
    expect(err(() => as('财务-林', ds, { type: 'payable.deduction.register', payload: { recoveryId: 'rec-bad', billId: 'b-ded', amount: 10, reference: 'DD-BAD' } }))).toContain('缺失或无效');

    // P2: mixed 追偿扣款冲回后刷新 settledRef/settledDate，不残留失效扣款编号
    const mixDed = as('财务-林', ds, { type: 'payable.deduction.register', payload: { recoveryId: 'rec-mix', billId: 'b-ded', amount: 60, reference: 'DD-MIX-60' } });
    const afterRev = as('财务-林', mixDed.state, { type: 'payable.deduction.reverse', payload: { id: String(mixDed.result.id), reason: '改按收款' } }).state;
    const mixRec = (afterRev as any).platform.claims[0].coordination.recoveries.find((r: any) => r.id === 'rec-mix');
    expect(mixRec).toMatchObject({ state: 'Agreed', settled: 40, settledRef: 'REC-REF-40', settledDate: '2026-10-08' });

    // P2: 已确认结算损坏 prepaymentApplied —— W88 受控降级：payableBills 单条隔离标记 dataError 且 open=0/held=true，核心计算与期末调汇仍抛 DATA_INVALID
    const corrupt = structuredClone(s);
    const cst = corrupt.payables!.settlements.find(x => x.state === 'confirmed')!;
    (cst.confirmation as any).prepaymentApplied = Number.NaN;
    corrupt.payables!.bills.push({ id: 'b-corrupt-st', code: 'AP-CS', supplierId: po1.supplierId, supplier: po1.supplier, invoiceNo: 'CS-1', invoiceDate: today, currency: 'CNY', amount: 100, taxAmount: 0, taxRate: '0%', lines: [{ purchaseId: po1.id, purchaseCode: po1.code, kind: 'material', amount: 100, settlementId: cst.id }], terms: [], due: today, dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: today + 'T00:00:00Z', registeredBy: '财务-林' });
    const corruptBillView = payableBills(corrupt, today).find(b => b.id === 'b-corrupt-st')!;
    expect(corruptBillView.dataError).toContain('预付抵扣');
    expect(corruptBillView).toMatchObject({ open: 0, held: true });
    expect(err(() => billOpenMinor(corrupt, corrupt.payables!.bills.find(b => b.id === 'b-corrupt-st')!))).toContain('预付抵扣');
    expect(err(() => payablesFxPositions(corrupt, '2026-10-31'))).toContain('预付抵扣');
  });

  it('W73-Fix-D: 按数量比例预付抵扣采用 BigInt 半入取整，且退回结算要求明确 actorId', () => {
    const { receive, prepaid, submit } = mkHelpers();
    let { s, po1 } = prepaid();
    const r1 = receive(s, po1.id, 500);
    const sub = submit(s, po1.id, [r1]);
    s = sub.state;
    const stId = String(sub.result.id);

    // 1) payable.settlement.return 缺少 actorId 时拒绝（FORBIDDEN），与 confirm 一致
    expect(() => applyMistCommand(s, { type: 'payable.settlement.return', payload: { id: stId, reason: '缺复核主体' } }, { id: () => 'no-actor', now: today + 'T04:00:00Z', actorName: '匿名' })).toThrow('不能复核本人提交的结算');

    // 2) BigInt half-up 比例预付：预付 1.01 元（101 分），合同数量 2，本次结算数量 1 → 101 * 1 / 2 = 50.5 → 51 分
    const propState = structuredClone(s);
    const poProp = propState.fulfillment.purchases.find(p => p.id === po1.id)!;
    poProp.quantity = 2;
    poProp.price = 100;
    propState.payables!.payments = [{
      ...propState.payables!.payments[0],
      amount: 1.01,
    }];
    expect(settlementSuggestedPrepaymentMinor(propState, { id: 'st-prop', purchaseId: po1.id, quantity: 1, amount: 100, final: false })).toBe(51);

    // 大额不失真：预付 999999999.99 元（99999999999 分），合同数量 10000，本次结算 3333 → half-up = 33329999999.6667 → 33330000000 分
    poProp.quantity = 10000;
    poProp.price = 200000;
    propState.payables!.payments[0].amount = 999999999.99;
    expect(settlementSuggestedPrepaymentMinor(propState, { id: 'st-big', purchaseId: po1.id, quantity: 3333, amount: 666600000, final: false })).toBe(33330000000);
  });

  it('W81-Fix-B: payable.settlement.submit notifies deduplicated finance reconcile reviewers and excludes submitter', () => {
    const { receive, prepaid } = mkHelpers();
    const { s, po1 } = prepaid();
    const r1 = receive(s, po1.id, 300);
    const submitCtx = {
      ...ctx('采购-陈'),
      authority: { supplier: {}, settlementReviewerIds: ['财务-林', '财务-林', '采购-陈', '财务-周'] },
    } as MistContext;
    const submitted = applyMistCommand(s, {
      type: 'payable.settlement.submit',
      payload: { purchaseId: po1.id, receiptIds: [r1], note: '首批核对' },
    } as any, submitCtx);
    const stId = String(submitted.result.id);
    const notices = submitted.state.notifications.filter(n => n.target.id === stId);
    expect(notices).toHaveLength(1);
    expect(notices[0].recipientIds).toEqual(['财务-林', '财务-周']);
    expect(notices[0].title).toContain('待财务复核');
    expect(notices[0].target).toEqual({ view: 'payment-vouchers', section: 'payables', id: stId });

    // Without authorized reviewers, no empty notification is emitted
    const r2 = receive(s, po1.id, 200);
    const submittedNoRev = applyMistCommand(s, {
      type: 'payable.settlement.submit',
      payload: { purchaseId: po1.id, receiptIds: [r2] },
    } as any, ctx('采购-陈'));
    expect(submittedNoRev.state.notifications.filter(n => n.target.id === String(submittedNoRev.result.id))).toHaveLength(0);
  });

  it('W83-Fix-A P1#2: reversing prepayment on cancelled contract cancels the request and blocks re-registration', () => {
    const { state, po1 } = demo();
    let s = run(state, { type: 'payable.plan.register', payload: { purchaseId: po1.id, amount: 33480, trigger: '合同签订后 7 天内', basis: '合同第 5 条' } }).state;
    const planId = prepaymentPlans(s)[0].id;
    const req = as('业务-王', s, { type: 'payable.request.submit', payload: { purpose: 'prepayment', planId, amount: 33480, reason: '预付申请' } });
    s = req.state;
    const reqId = String(req.result.id);
    s = review(s, reqId).state;
    const paid = as('财务-林', s, { type: 'payable.payment.register', payload: { requestId: reqId, date: today, amount: 33480, reference: 'BANK-PP-CANCEL' } });
    s = paid.state;
    const paymentId = String(paid.result.id);
    // 先把演示合同已有收货移除以模拟“未执行即取消”
    s.fulfillment.receipts = s.fulfillment.receipts.filter(r => r.purchaseId !== po1.id);
    s = as('业务-王', s, { type: 'payable.purchase.cancel', payload: { purchaseId: po1.id, reason: '客户取消订单', prepayment: 'refund' } }).state;
    expect(s.fulfillment.purchases.find(x => x.id === po1.id)!.state).toBe('cancelled');
    // 冲回预付款：申请不得回到 approved，应转为 cancelled 并留原因
    s = as('财务-林', s, { type: 'payable.payment.reverse', payload: { supplierPaymentId: paymentId, reason: '银行退票' } }).state;
    const afterReq = s.payables!.requests!.find(r => r.id === reqId)!;
    expect(afterReq.state).toBe('cancelled');
    expect(afterReq.supplierPaymentId).toBeUndefined();
    expect(afterReq.cancelled?.reason).toContain('已取消');
    // 即使强行将历史状态改回 approved，register 也必须校验合同与计划状态并拒绝
    const forced = structuredClone(s);
    forced.payables!.requests!.find(r => r.id === reqId)!.state = 'approved';
    expect(err(() => as('财务-林', forced, { type: 'payable.payment.register', payload: { requestId: reqId, date: today, amount: 33480, reference: 'BANK-PP-RETRY' } }))).toContain('已批准状态');
  });

  it('W83-Fix-A P2#8/P2#9/P3: settlement.cancel checks actorId, payment.register validates allocations via minor(), bill.link and backfill validate before write', () => {
    const { receive, prepaid, submit } = mkHelpers();
    let { s, po1 } = prepaid();
    const r1 = receive(s, po1.id, 300);
    const stRes = submit(s, po1.id, [r1]);
    s = stRes.state;
    const stId = String(stRes.result.id);
    // P2#8: missing actorId must be rejected even if submitterId were somehow empty
    const noActorState = structuredClone(s);
    noActorState.payables!.settlements!.find(x => x.id === stId)!.submitterId = '';
    expect(err(() => applyMistCommand(noActorState, { type: 'payable.settlement.cancel', payload: { id: stId, reason: '无操作人' } } as any, { id: 'no-actor', now: today + 'T03:00:00Z', actorName: 'anon' } as MistContext))).toContain('只有提交人可以撤回结算');

    // P2#9: payable.payment.register validates allocation amounts via minor()
    const billRes = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 1000, awaitingSettlement: true } as any], { invoiceNo: 'VAT-MINOR' }));
    const billId = String(billRes.result.id);
    const confirmed = as('财务-林', billRes.state, { type: 'payable.settlement.confirm', payload: { id: stId, prepaymentApplied: 0, adjustReason: '测试验证' } }).state;
    // P3: bill.link with second invalid link must NOT partially mutate the first line
    const twoLineBill = run(confirmed, bill(po1.supplierId, [
      { purchaseId: po1.id, amount: 100, awaitingSettlement: true } as any,
    ], { invoiceNo: 'VAT-LINK-ATOMIC' }));
    const atomicId = String(twoLineBill.result.id);
    const beforeLink = structuredClone(twoLineBill.state.payables!.bills.find(b => b.id === atomicId)!);
    expect(() => as('财务-林', twoLineBill.state, {
      type: 'payable.bill.link',
      payload: { id: atomicId, links: [{ purchaseId: po1.id, settlementId: stId }, { purchaseId: po1.id, settlementId: 'missing' }] },
    })).toThrow('重复出现');
    expect(twoLineBill.state.payables!.bills.find(b => b.id === atomicId)!).toEqual(beforeLink);

    // Link validly, submit/approve bill payment request, then test invalid allocation amount precision
    const linked = as('财务-林', twoLineBill.state, {
      type: 'payable.bill.link',
      payload: { id: billId, links: [{ purchaseId: po1.id, settlementId: stId }] },
    }).state;
    const breq = as('业务-王', linked, { type: 'payable.request.submit', payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'CNY', lines: [{ billId, amount: 1000 }], reason: '票据付款' } });
    const approved = review(breq.state, String(breq.result.id)).state;
    expect(err(() => as('财务-林', approved, {
      type: 'payable.payment.register',
      payload: { requestId: breq.result.id, date: today, amount: 1000, reference: 'BANK-BAD-ALLOC', allocations: [{ billId, amount: 1000.123 }] },
    }))).toContain('最多两位小数');
    expect(err(() => as('财务-林', approved, {
      type: 'payable.payment.register',
      payload: { requestId: breq.result.id, date: today, amount: 1000, reference: 'BANK-BAD-ALLOC-2', allocations: [{ billId, amount: 'bad' }] },
    }))).toContain('必须是数字');

    // P3: payment.backfill must not push to root.payments when note/file validation fails
    const bfPlan = run(confirmed, { type: 'payable.plan.register', payload: { purchaseId: po1.id, amount: 500, trigger: '补登测试', basis: '合同补充' } });
    const bfPlanId = prepaymentPlans(bfPlan.state).find(p => p.trigger === '补登测试')!.id;
    const paymentCountBefore = bfPlan.state.payments.length;
    expect(err(() => as('财务-林', bfPlan.state, {
      type: 'payable.payment.backfill',
      payload: { planId: bfPlanId, date: today, amount: 500, reference: 'BF-FAIL', fileIds: ['non-existent-file'] },
    }))).toContain('附件');
    expect(bfPlan.state.payments.length).toBe(paymentCountBefore);

    // P2#9: settlementCreditsMinor uses BigInt half-up rounding without float drift
    const creditState = structuredClone(confirmed);
    creditState.payables!.settlements!.find(x => x.id === stId)!.amount = 2;
    creditState.payables!.settlements!.find(x => x.id === stId)!.confirmation!.prepaymentApplied = 1.01;
    creditState.payables!.bills = [{
      id: 'b-cred-1',
      code: 'AP-C1',
      supplierId: po1.supplierId,
      supplier: po1.supplier,
      invoiceNo: 'INV-C1',
      invoiceDate: today,
      currency: 'CNY',
      amount: 1,
      taxAmount: 0,
      lines: [{ purchaseId: po1.id, purchaseCode: po1.code, amount: 1, settlementId: stId }],
      due: today,
      dueBasis: 'test',
      fileIds: [],
      note: '',
      state: 'open',
      registeredAt: today + 'T00:00:00Z',
      registeredBy: '财务-林',
    } as any];
    // 101 * 100 / 200 = 50.5 -> 51 (half-up)
    expect(settlementCreditsMinor(creditState, stId).get('b-cred-1')).toBe(51);

    // SHOULD_FIX #5: symmetric half-up rounding for negative numerators
    expect(roundHalfUpDivBig(BigInt(-16), BigInt(10))).toBe(BigInt(-2));
    expect(roundHalfUpDivBig(BigInt(-15), BigInt(10))).toBe(BigInt(-2));
    expect(roundHalfUpDivBig(BigInt(-14), BigInt(10))).toBe(BigInt(-1));
    expect(roundHalfUpDivBig(BigInt(15), BigInt(10))).toBe(BigInt(2));
    // Negative prepaymentApplied rejected cleanly
    const negCreditState = structuredClone(creditState);
    negCreditState.payables!.settlements!.find(x => x.id === stId)!.confirmation!.prepaymentApplied = -1;
    expect(() => settlementCreditsMinor(negCreditState, stId)).toThrow(/无效|负数/);

    // NOTE #7: payable.payment.register validates files/note before pushing to root.payments
    const regBefore = approved.payments.length;
    expect(err(() => as('财务-林', approved, {
      type: 'payable.payment.register',
      payload: { requestId: breq.result.id, date: today, amount: 1000, reference: 'BANK-BAD-FILE', fileIds: ['no-such-file'], allocations: [{ billId, amount: 1000 }] },
    }))).toContain('附件');
    expect(approved.payments.length).toBe(regBefore);
  });

  it('W84-Fix-A: purchasePayableReadback sums bill line amounts in integer cents without 0.1+0.2 float drift', () => {
    const { state: s, po1 } = demo();
    s.payables!.bills.push({
      id: 'b-float', code: 'AP-FLOAT', supplierId: po1.supplierId, supplier: po1.supplier, currency: po1.currency,
      invoiceNo: 'INV-FLOAT', invoiceType: 'vat-general', amount: 0.3, taxAmount: 0,
      lines: [
        { purchaseId: po1.id, purchaseCode: po1.code, amount: 0.1 },
        { purchaseId: po1.id, purchaseCode: po1.code, amount: 0.2 },
      ],
      due: today, dueBasis: 'test', fileIds: [], note: '', state: 'open',
      registeredAt: today + 'T00:00:00Z', registeredBy: '财务-林',
    } as any);
    const rows = purchasePayableReadback(s, po1.id, today);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.lineAmount).toBe(0.3);
  });
});

describe('W88-Fix-B: 应付安全与计算修复', () => {
  const errOf = (fn: () => unknown) => { try { fn(); return ''; } catch (e: any) { return `${e.code || ''}:${e.message || ''}`; } };
  const asUser = (name: string, s: MistState, cmd: any, extra: Partial<MistContext> = {}) =>
    applyMistCommand(s, cmd, { ...ctx(name), id: () => `w88-${++seq}`, ...extra });
  const addPayee = (s: MistState, supplierId: string, currency = 'CNY') => {
    const sup = s.market.suppliers.find(x => x.id === supplierId)!;
    sup.bankAccounts ||= [];
    if (!sup.bankAccounts.some(a => a.state === 'active' && a.currency === currency)) {
      sup.bankAccounts.push({ id: `bank-${supplierId}-${currency}`, state: 'active', currency, accountName: sup.name, bankName: '测试银行', accountNo: '622200010002', addedAt: '2026-09-01T00:00:00.000Z' } as any);
    }
  };
  const makePurchase = (s: MistState, base: any, id: string, code: string, qty = 100, price = 100) => {
    const po = { ...structuredClone(base), id, code, quantity: qty, price, received: qty, state: 'approved', terms: '月结 30 天' };
    s.fulfillment.purchases.push(po);
    return po;
  };
  const makeReceipt = (s: MistState, purchaseId: string, id: string, quantity: number) => {
    s.fulfillment.receipts.push({ id, purchaseId, quantity, rejected: 0, destination: 'warehouse', location: '主仓', date: '2026-10-13', evidence: '收货单', fileIds: [], actor: '仓库', createdAt: '2026-10-13T02:00:00.000Z' } as any);
    return id;
  };

  it('P1#1: settlementDeductionMinor/NetMinor 区分 undefined 与损坏值，读投影受控降级且 fxPositions 严格报错', () => {
    expect(settlementDeductionMinor({ amount: 100, confirmation: undefined })).toBe(0);
    expect(settlementDeductionMinor({ amount: 100, confirmation: { actorId: 'a', actor: 'a', at: today, suggestedPrepayment: 0, prepaymentApplied: 0, adjustReason: '', note: '' } })).toBe(0);
    expect(settlementNetMinor({ amount: 100, confirmation: undefined })).toBe(10000);
    for (const bad of [null, '', Number.NaN, Number.POSITIVE_INFINITY, -1, 1.234, '10', 1e15] as any[]) {
      expect(() => settlementDeductionMinor({ amount: 100, confirmation: { deductionAmount: bad } as any })).toThrow(/无效/);
      expect(() => settlementNetMinor({ amount: 100, confirmation: { deductionAmount: bad } as any })).toThrow(/无效/);
    }
    expect(() => settlementNetMinor({ amount: Number.NaN })).toThrow(/无效/);

    const { state, po1 } = demo();
    const rcpt1 = makeReceipt(state, po1.id, 'w88-rcpt-1', 100);
    const sub1 = asUser('业务-王', state, { type: 'payable.settlement.submit', payload: { purchaseId: po1.id, receiptIds: [rcpt1] } });
    let s = asUser('财务-林', sub1.state, { type: 'payable.settlement.confirm', payload: { id: sub1.result.id, prepaymentApplied: 0 } }).state;
    const stId = String(sub1.result.id);
    // 登记一张关联该结算的票据，再登记一张同供应商无异常票据
    s = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 1000, settlementId: stId } as any], { invoiceNo: 'VAT-BAD-ST' })).state;
    const poOther = makePurchase(s, po1, 'po-w88-ok', 'PO-W88-OK', 10, 100);
    makeReceipt(s, poOther.id, 'w88-rcpt-ok', 10);
    s = run(s, bill(po1.supplierId, [{ purchaseId: poOther.id, amount: 500 }], { invoiceNo: 'VAT-GOOD-ST' })).state;
    // 注入一条按结算先付记录
    s.payables!.payments.push({
      id: 'w88-adv-pay', paymentId: 'w88-vp', code: 'PAY-ADV', supplierId: po1.supplierId, supplier: po1.supplier,
      date: today, amount: 200, currency: 'CNY', reference: 'ADV-1', fileIds: [], note: '', createdAt: today + 'T01:00:00.000Z',
      actor: '财务-林', purpose: 'settlement', purchaseId: po1.id, settlementId: stId,
    });
    // 破坏已确认结算的 deductionAmount
    s.payables!.settlements!.find(x => x.id === stId)!.confirmation!.deductionAmount = Number.NaN as any;

    const stViews = supplierSettlements(s);
    const badSt = stViews.find(x => x.id === stId)!;
    expect(badSt.dataError).toContain('结算确认扣款金额无效');
    expect(badSt.uninvoiced).toBe(0);

    const bills = payableBills(s, today);
    const badBill = bills.find(b => b.invoiceNo === 'VAT-BAD-ST')!;
    const goodBill = bills.find(b => b.invoiceNo === 'VAT-GOOD-ST')!;
    expect(badBill.dataError).toContain('结算确认扣款金额无效');
    expect(badBill.open).toBe(0);
    expect(badBill.held).toBe(true);
    expect(goodBill.dataError).toBeUndefined();
    expect(goodBill.open).toBe(500);

    const pays = supplierPayments(s, today);
    expect(pays.find(p => p.id === 'w88-adv-pay')!.dataError).toContain('结算确认扣款金额无效');

    const summary = supplierPayableSummary(s, today).find(x => x.supplierId === po1.supplierId)!;
    expect(summary.open).toBe(500);
    expect(summary.dataErrorCount).toBeGreaterThanOrEqual(2);

    // 期末调汇头寸不吞错
    expect(() => payablesFxPositions(s, '2026-10-31')).toThrow(/结算确认扣款金额无效/);
  });

  it('P1#2: 绑定付款计划的票据付款申请拒绝跨合同合并票据与混杂合同票据', () => {
    const { state, po1 } = demo();
    addPayee(state, po1.supplierId, 'CNY');
    const poB = makePurchase(state, po1, 'po-w88-b', 'PO-W88-B', 100, 100);
    makeReceipt(state, poB.id, 'w88-rcpt-b', 100);
    let s = run(state, { type: 'payable.plan.register', payload: { purchaseId: po1.id, stage: 'progress', amount: 5000, trigger: '验收', basis: '合同进度款' } }).state;
    const planId = prepaymentPlans(s, po1.id)[0].id;
    // 合并票据：同时包含 po1 与 poB
    s = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 1000 }, { purchaseId: poB.id, amount: 1000 }], { invoiceNo: 'VAT-MERGE' })).state;
    s = run(s, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 2000 }], { invoiceNo: 'VAT-ONLY-1' })).state;
    s = run(s, bill(po1.supplierId, [{ purchaseId: poB.id, amount: 1000 }], { invoiceNo: 'VAT-ONLY-B' })).state;
    const bills = payableBills(s, today);
    const mergeId = bills.find(b => b.invoiceNo === 'VAT-MERGE')!.id;
    const only1Id = bills.find(b => b.invoiceNo === 'VAT-ONLY-1')!.id;
    const onlyBId = bills.find(b => b.invoiceNo === 'VAT-ONLY-B')!.id;

    expect(errOf(() => asUser('业务-王', s, {
      type: 'payable.request.submit',
      payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'CNY', lines: [{ billId: mergeId, amount: 2000 }], planId, reason: '合并票据绑定计划' },
    }))).toContain('绑定付款计划时，申请票据须全部属于该采购合同');

    expect(errOf(() => asUser('业务-王', s, {
      type: 'payable.request.submit',
      payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'CNY', lines: [{ billId: only1Id, amount: 1000 }, { billId: onlyBId, amount: 1000 }], planId, reason: '混杂多票绑定计划' },
    }))).toContain('绑定付款计划时，申请票据须全部属于该采购合同');

    const ok = asUser('业务-王', s, {
      type: 'payable.request.submit',
      payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'CNY', lines: [{ billId: only1Id, amount: 2000 }], planId, reason: '单合同票据绑定计划' },
    }, { authority: { supplier: {}, paymentTierReviewerIds: { pay_lt5: ['主管'], pay_gt5: ['总监'], pay_new_supplier: ['总经理'] } } });
    expect(ok.result.id).toBeTruthy();
  });

  it('P1#3: 旧申请无 tier 补算时校验审批人独立性，防止单人死锁', () => {
    const { state, po1 } = demo();
    addPayee(state, po1.supplierId, 'CNY');
    let s = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 5000 }], { invoiceNo: 'VAT-LEGACY' })).state;
    const billId = payableBills(s, today)[0].id;
    const dualAuth = { supplier: {}, paymentTierReviewerIds: { pay_lt5: ['主管'], pay_gt5: ['总监'], pay_new_supplier: ['总经理'] } };
    const req = asUser('业务-王', s, {
      type: 'payable.request.submit',
      payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'CNY', lines: [{ billId, amount: 5000 }], reason: '旧申请' },
    }, { authority: dualAuth });
    s = req.state;
    const reqRow = s.payables!.requests!.find(x => x.id === req.result.id)!;
    delete reqRow.tier;
    delete reqRow.approvals;
    const singleAuth = { supplier: {}, paymentTierReviewerIds: { pay_lt5: ['同一人'], pay_gt5: ['同一人'], pay_new_supplier: ['同一人'] } };
    expect(errOf(() => asUser('同一人', s, {
      type: 'payable.request.decide',
      payload: { id: reqRow.id, decision: 'approved', note: '批准' },
    }, { authority: singleAuth }))).toContain('缺少第二位审批人');
    expect(s.payables!.requests!.find(x => x.id === reqRow.id)!.tier).toBeUndefined();
  });

  it('P1#7: 结算提交时立即校验自动带出的扣款/追偿金额并指出单据编号', () => {
    const { state, po1 } = demo();
    const rcpt = makeReceipt(state, po1.id, 'w88-rcpt-cb', 100);
    // 1) QC 扣款金额无效
    const sQc = structuredClone(state);
    sQc.fulfillment.qcTasks = [{ id: 'qc-t1', dispositions: [{ id: 'QCD-99', kind: 'chargeback', purchaseId: po1.id, note: '污渍', amount: 0 }] }] as any;
    expect(errOf(() => asUser('业务-王', sQc, { type: 'payable.settlement.submit', payload: { purchaseId: po1.id, receiptIds: [rcpt] } }))).toContain('QCD-99');

    // 2) 隔离料追偿金额无效
    const sQuar = structuredClone(state);
    sQuar.fulfillment.stock = [{ id: 'stk-q1', purchaseId: po1.id, unit: '米' }] as any;
    sQuar.fulfillment.stockMovements = [{ id: 'mv-q1', stockId: 'stk-q1', quarantinedQuantity: 5, quarantineDisposition: { decision: 'scrap', reportId: 'r', taskId: 't', movementId: 'mv-q1', evidence: 'e', actor: 'a', at: today, recoveryDecision: { id: 'QR-88', actorId: 'a', actor: 'a', at: today, amount: 12.345, currency: po1.currency, reason: '破损' } } }] as any;
    expect(errOf(() => asUser('业务-王', sQuar, { type: 'payable.settlement.submit', payload: { purchaseId: po1.id, receiptIds: [rcpt] } }))).toContain('QR-88');

    // 3) 退货扣款金额无效（在 openReturnCharges 校验阶段即抛错）
    const sRet = structuredClone(state);
    sRet.fulfillment.receipts.find(r => r.id === rcpt)!.returns = [{ id: 'RET-77', quantity: 2, deduction: 5.555 }] as any;
    expect(errOf(() => asUser('业务-王', sRet, { type: 'payable.settlement.submit', payload: { purchaseId: po1.id, receiptIds: [rcpt] } }))).toContain('最多两位小数');
  });

  it('P2#7: 大额累加使用 BigInt 检测安全整数溢出，cnyMinorAt 校验 MAX_MONEY_MINOR_BIG 上限', () => {
    const { state, po1 } = demo();
    const bigAmt = 9e11; // 9e13 分，101 笔合计 9.09e15 > MAX_SAFE_INTEGER
    const hugeState = structuredClone(state);
    hugeState.payables!.bills = Array.from({ length: 101 }, (_, i) => ({
      id: `hb-${i}`, code: `AP-H${i}`, supplierId: po1.supplierId, supplier: po1.supplier, currency: 'CNY',
      invoiceNo: `INV-H${i}`, invoiceDate: today, amount: bigAmt, taxAmount: 0, taxRate: '0%',
      lines: [{ purchaseId: po1.id, purchaseCode: po1.code, kind: 'material', amount: bigAmt, settlementId: 'hs-1' }],
      terms: [], due: today, dueBasis: 'test', fileIds: [], note: '', state: 'open', registeredAt: today + 'T00:00:00Z', registeredBy: '财务-林',
    })) as any;
    hugeState.payables!.allocations = Array.from({ length: 101 }, (_, i) => ({
      id: `ha-${i}`, supplierPaymentId: 'hp-1', billId: 'hb-0', amount: bigAmt, currency: 'CNY', at: today, actor: '财务-林',
    }));
    hugeState.payables!.deductions = Array.from({ length: 101 }, (_, i) => ({
      id: `hd-${i}`, code: `DD-H${i}`, supplierId: po1.supplierId, supplier: po1.supplier, currency: 'CNY', amount: bigAmt,
      claimId: 'c', claimCode: 'c', recoveryId: 'r', billId: 'hb-0', billCode: 'AP-H0', reference: 'ref', note: '', at: today, actor: '财务-林',
    }));
    hugeState.payables!.requests = Array.from({ length: 101 }, (_, i) => ({
      id: `hr-${i}`, code: `PR-H${i}`, purpose: 'prepayment', planId: 'hplan-1', supplierId: po1.supplierId, supplier: po1.supplier,
      currency: 'CNY', amount: bigAmt, lines: [], reason: '', fileIds: [], requesterId: 'u', requester: 'u',
      submittedAt: today + 'T00:00:00Z', reviewerIds: [], snapshot: [], state: 'pending', paymentHistory: [],
    })) as any;

    expect(() => purchaseInvoicedMinor(hugeState, po1.id)).toThrow(/超出安全整数范围/);
    expect(() => settlementInvoicedMinor(hugeState, 'hs-1')).toThrow(/超出安全整数范围/);
    expect(() => billPaidMinor(hugeState, 'hb-0')).toThrow(/超出安全整数范围/);
    expect(() => billDeductedMinor(hugeState, 'hb-0')).toThrow(/超出安全整数范围/);
    expect(() => billOpenMinor(hugeState, hugeState.payables!.bills[0])).toThrow(/超出安全整数范围/);
    expect(() => planRequestedMinor(hugeState, 'hplan-1')).toThrow(/超出安全整数范围/);

    // cnyMinorAt 上限：2000 亿 USD × 7.2 > MAX_MONEY_MINOR_BIG（9999.9999999999 亿）
    const fxState = structuredClone(state);
    fxState.fxPeriodRates = [{ currency: 'USD', month: '2026-09', rate: '7.2000' }] as any;
    const poUsd = makePurchase(fxState, po1, 'po-w88-usd', 'PO-W88-USD', 1, 2e11);
    poUsd.currency = 'USD';
    addPayee(fxState, po1.supplierId, 'USD');
    fxState.payables!.bills = [{
      id: 'b-usd-huge', code: 'AP-USD-H', supplierId: po1.supplierId, supplier: po1.supplier, currency: 'USD',
      invoiceNo: 'INV-USD-H', invoiceDate: today, amount: 2e11, taxAmount: 0, taxRate: '0%',
      lines: [{ purchaseId: poUsd.id, purchaseCode: poUsd.code, kind: 'material', amount: 2e11 }],
      terms: [], due: today, dueBasis: 'test', fileIds: [], note: '', state: 'open', registeredAt: today + 'T00:00:00Z', registeredBy: '财务-林',
    }] as any;
    expect(errOf(() => asUser('业务-王', fxState, {
      type: 'payable.request.submit',
      payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'USD', lines: [{ billId: 'b-usd-huge', amount: 2e11 }], reason: '超限测试' },
    }, { authority: { supplier: {}, paymentTierReviewerIds: { pay_lt5: ['主管'], pay_gt5: ['总监'], pay_new_supplier: ['总经理'] } } }))).toContain('折合人民币金额超出支持范围');
  });

  it('P2#8: 缺 registeredAt/code 安全排序、无 po/pay 转入预付不漏计、历史补登先校验票据作废/暂挂', () => {
    const { state, po1 } = demo();
    // 1) settlementCreditsMinor 缺 registeredAt / code 不崩溃
    const rcpt = makeReceipt(state, po1.id, 'w88-rcpt-sort', 100);
    const sub = asUser('业务-王', state, { type: 'payable.settlement.submit', payload: { purchaseId: po1.id, receiptIds: [rcpt] } });
    const conf = asUser('财务-林', sub.state, { type: 'payable.settlement.confirm', payload: { id: sub.result.id, prepaymentApplied: 0 } }).state;
    const stId = String(sub.result.id);
    const sSort = structuredClone(conf);
    const st = sSort.payables!.settlements!.find(x => x.id === stId)!;
    st.amount = 100;
    st.confirmation!.prepaymentApplied = 10;
    sSort.payables!.bills = [
      { id: 'b-s1', code: undefined, supplierId: po1.supplierId, supplier: po1.supplier, invoiceNo: 'I1', invoiceDate: today, currency: 'CNY', amount: 50, taxAmount: 0, lines: [{ purchaseId: po1.id, purchaseCode: po1.code, kind: 'material', amount: 50, settlementId: stId }], due: today, dueBasis: 't', fileIds: [], note: '', state: 'open', registeredAt: undefined, registeredBy: 'a' },
      { id: 'b-s2', code: 'AP-2', supplierId: po1.supplierId, supplier: po1.supplier, invoiceNo: 'I2', invoiceDate: today, currency: 'CNY', amount: 50, taxAmount: 0, lines: [{ purchaseId: po1.id, purchaseCode: po1.code, kind: 'material', amount: 50, settlementId: stId }], due: today, dueBasis: 't', fileIds: [], note: '', state: 'open', registeredAt: '2026-10-14T00:00:00Z', registeredBy: 'a' },
    ] as any;
    const credits = settlementCreditsMinor(sSort, stId);
    expect(credits.get('b-s1')).toBe(500);
    expect(credits.get('b-s2')).toBe(500);

    // 2) supplierPayableSummary 对无 po 且无 pay 的转入预付通过 move 归入供应商，不静默漏计
    const sOrphan = structuredClone(state);
    sOrphan.payables!.prepaymentMoves = [{
      id: 'pm-orphan', code: 'PM-1', kind: 'transfer', purchaseId: 'po-src-gone', purchaseCode: 'PO-SRC',
      targetPurchaseId: 'po-dst-gone', targetPurchaseCode: 'PO-DST', supplierId: 'sup-orphan', supplier: '测试孤立供应商',
      currency: 'CNY', amount: 888, date: today, reference: '', reason: '转抵测试', at: today + 'T00:00:00Z', actor: '财务-林',
    }];
    expect(supplierPayableSummary(sOrphan, today).find(x => x.supplierId === 'sup-orphan')).toMatchObject({ prepaid: 888, currency: 'CNY' });

    // 3) payable.payment.backfill 先校验票据作废/暂挂/供应商/币种
    let sBf = run(state, { type: 'payable.plan.register', payload: { purchaseId: po1.id, stage: 'progress', amount: 1000, trigger: '进度', basis: '合同' } }).state;
    const bfPlanId = prepaymentPlans(sBf, po1.id)[0].id;
    sBf = run(sBf, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 1000 }], { invoiceNo: 'VAT-VOID-BF' })).state;
    const voidBillId = payableBills(sBf, today)[0].id;
    sBf = run(sBf, { type: 'payable.bill.void', payload: { id: voidBillId, reason: '作废测试' } }).state;
    expect(errOf(() => asUser('财务-林', sBf, {
      type: 'payable.payment.backfill',
      payload: { planId: bfPlanId, date: today, amount: 1000, reference: 'BF-VOID', billId: voidBillId },
    }))).toContain('已作废，不能分配付款');

    sBf = run(sBf, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 1000, awaitingSettlement: true } as any], { invoiceNo: 'VAT-HELD-BF' })).state;
    const heldBillId = payableBills(sBf, today).find(b => b.invoiceNo === 'VAT-HELD-BF')!.id;
    expect(errOf(() => asUser('财务-林', sBf, {
      type: 'payable.payment.backfill',
      payload: { planId: bfPlanId, date: today, amount: 1000, reference: 'BF-HELD', billId: heldBillId },
    }))).toContain('等待关联已确认结算');
  });

  it('Neon 审查补齐：旧申请双审闭环与退回、超耗扣款校验、unreconciled 保留已知字段、跨供应商/币种与计划 every 口径', async () => {
    const { state, po1 } = demo();
    addPayee(state, po1.supplierId, 'CNY');
    const poB = makePurchase(state, po1, 'po-w88-n-b', 'PO-W88-N-B', 100, 100);
    makeReceipt(state, poB.id, 'w88-n-rcpt-b', 100);
    const poOtherSup = { ...structuredClone(po1), id: 'po-w88-other-sup', code: 'PO-OTHER-SUP', supplierId: 'sup-other-w88', supplier: '其他供应商', currency: 'USD', state: 'approved', quantity: 50, price: 10, received: 50 };
    state.fulfillment.purchases.push(poOtherSup);

    // 1) 旧申请无 tier：单人配置批准被拒且 reviewerIds/tier 均未改动；单人可合法退回；双人配置可一级签核（同人复签被拒）→ 二级签核闭环 approved 且 reviewerIds 同步
    let s = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 5000 }], { invoiceNo: 'VAT-N-LEG' })).state;
    const legBillId = payableBills(s, today)[0].id;
    const dualAuth = { supplier: {}, paymentTierReviewerIds: { pay_lt5: ['主管'], pay_gt5: ['总监'], pay_new_supplier: ['总经理'] } };
    const legReq = asUser('业务-王', s, {
      type: 'payable.request.submit',
      payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'CNY', lines: [{ billId: legBillId, amount: 5000 }], reason: '旧申请闭环' },
    }, { authority: dualAuth });
    const legId = String(legReq.result.id);
    const makeLegacy = (base: MistState) => {
      const cloned = structuredClone(base);
      const row = cloned.payables!.requests!.find(r => r.id === legId)!;
      delete row.tier; delete row.approvals; row.reviewerIds = ['旧主管'];
      return cloned;
    };
    const singleAuth = { supplier: {}, paymentTierReviewerIds: { pay_lt5: ['同一人'], pay_gt5: ['同一人'], pay_new_supplier: ['同一人'] } };
    // 单人退回不受双人独立签核阻塞，且落盘新 reviewerIds
    const sRej = asUser('同一人', makeLegacy(legReq.state), {
      type: 'payable.request.decide',
      payload: { id: legId, decision: 'rejected', note: '单据有误退回' },
    }, { authority: singleAuth }).state;
    expect(sRej.payables!.requests!.find(r => r.id === legId)).toMatchObject({ state: 'rejected', reviewerIds: ['同一人'] });

    // 空意见校验失败不得半写入 legacyTier
    const sBadNote = makeLegacy(legReq.state);
    expect(errOf(() => asUser('主管', sBadNote, {
      type: 'payable.request.decide',
      payload: { id: legId, decision: 'approved', note: '   ' },
    }, { authority: dualAuth }))).toContain('审批意见');
    expect(sBadNote.payables!.requests!.find(r => r.id === legId)!.tier).toBeUndefined();
    expect(sBadNote.payables!.requests!.find(r => r.id === legId)!.reviewerIds).toEqual(['旧主管']);

    // 双人闭环：一级批准 -> 同人复签被拒 -> 二级批准 -> approved
    const s1 = asUser('主管', makeLegacy(legReq.state), {
      type: 'payable.request.decide',
      payload: { id: legId, decision: 'approved', note: '一级通过' },
    }, { authority: dualAuth }).state;
    expect(s1.payables!.requests!.find(r => r.id === legId)!.state).toBe('pending');
    expect(s1.payables!.requests!.find(r => r.id === legId)!.reviewerIds.sort()).toEqual(['主管', '总经理'].sort());
    expect(errOf(() => asUser('主管', s1, {
      type: 'payable.request.decide',
      payload: { id: legId, decision: 'approved', note: '重复签' },
    }, { authority: dualAuth }))).toContain('已签过');
    const s2 = asUser('总经理', s1, {
      type: 'payable.request.decide',
      payload: { id: legId, decision: 'approved', note: '二级通过' },
    }, { authority: dualAuth }).state;
    expect(s2.payables!.requests!.find(r => r.id === legId)!.state).toBe('approved');

    // 2) fabricStageBalance 超耗扣款金额非法时在提交阶段立即拦截并指出合同编号
    const fabricMod = await import('./mistFabricStage');
    const spy = vi.spyOn(fabricMod, 'fabricStageBalance').mockReturnValue({
      unit: '米', lossPercent: 12, agreedLossPercent: 5,
      lossCost: { currency: po1.currency, amount: 500, overAmount: 12.345, overQuantity: 10 },
    } as any);
    try {
      const rcptOver = makeReceipt(state, po1.id, 'w88-n-rcpt-over', 100);
      expect(errOf(() => asUser('业务-王', state, {
        type: 'payable.settlement.submit',
        payload: { purchaseId: po1.id, receiptIds: [rcptOver] },
      }))).toContain(`超耗扣款（${po1.code}）金额`);
    } finally {
      spy.mockRestore();
    }

    // 3) unreconciled 保留已知 supplierId / supplier，缺 currency 才填 UNKNOWN 并计入 dataErrorCount
    const sUnrec = structuredClone(state);
    sUnrec.payables!.prepaymentMoves = [{
      id: 'pm-partial', code: 'PM-P', kind: 'transfer', purchaseId: 'po-src', purchaseCode: 'PO-SRC',
      targetPurchaseId: 'po-dst-partial', targetPurchaseCode: 'PO-DST', supplierId: 'sup-partial', supplier: '缺币种供应商',
      currency: '' as any, amount: 123, date: today, reference: '', reason: '缺币种', at: today + 'T00:00:00Z', actor: '财务-林',
    }];
    expect(supplierPayableSummary(sUnrec, today).find(x => x.supplierId === 'sup-partial')).toMatchObject({
      supplierId: 'sup-partial', supplier: '缺币种供应商', currency: 'UNKNOWN', prepaid: 123, dataErrorCount: 1,
    });

    // 4) plan.supplierId / plan.currency 不匹配与无合同行票据绑定计划被拒
    let sPlan = run(state, { type: 'payable.plan.register', payload: { purchaseId: po1.id, stage: 'progress', amount: 5000, trigger: '进度', basis: '合同' } }).state;
    const planId = prepaymentPlans(sPlan, po1.id)[0].id;
    sPlan.payables!.bills.push({
      id: 'b-opening-empty', code: 'AP-OPEN-EMPTY', supplierId: po1.supplierId, supplier: po1.supplier, invoiceNo: 'OPEN-1',
      invoiceDate: today, currency: 'CNY', amount: 1000, taxAmount: 0, taxRate: '0%', lines: [], terms: [], due: today, dueBasis: '期初',
      fileIds: [], note: '', state: 'open', registeredAt: today + 'T00:00:00Z', registeredBy: '财务-林', opening: { originalAmount: 1000 },
    });
    expect(errOf(() => asUser('业务-王', sPlan, {
      type: 'payable.request.submit',
      payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'CNY', lines: [{ billId: 'b-opening-empty', amount: 1000 }], planId, reason: '空合同行绑计划' },
    }))).toContain('绑定付款计划时，申请票据须全部属于该采购合同');
    sPlan.payables!.bills.push({
      id: 'b-other-sup', code: 'AP-OTHER-SUP', supplierId: 'sup-other-w88', supplier: '其他供应商', invoiceNo: 'OS-1',
      invoiceDate: today, currency: 'USD', amount: 200, taxAmount: 0, taxRate: '0%', lines: [{ purchaseId: poOtherSup.id, purchaseCode: poOtherSup.code, kind: 'material', amount: 200 }], terms: [], due: today, dueBasis: '月结',
      fileIds: [], note: '', state: 'open', registeredAt: today + 'T00:00:00Z', registeredBy: '财务-林',
    });
    expect(errOf(() => asUser('业务-王', sPlan, {
      type: 'payable.request.submit',
      payload: { purpose: 'bill', supplierId: 'sup-other-w88', currency: 'USD', lines: [{ billId: 'b-other-sup', amount: 200 }], planId, reason: '跨供应商币种绑计划' },
    }))).toContain('与本次申请的供应商或币种不同');

    // 5) backfill 跨供应商 / 跨币种 / 跨合同合并票据被拒；legacyPaymentPlanOptions 与 payable.payment.plan 收紧至 every
    sPlan = run(sPlan, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 500 }, { purchaseId: poB.id, amount: 500 }], { invoiceNo: 'VAT-MERGE-BF' })).state;
    const mergeBfId = payableBills(sPlan, today).find(b => b.invoiceNo === 'VAT-MERGE-BF')!.id;
    expect(backfillBillOptions(sPlan, planId).some(o => o.bill.id === mergeBfId)).toBe(false);
    expect(errOf(() => asUser('财务-林', sPlan, {
      type: 'payable.payment.backfill',
      payload: { planId, date: today, amount: 500, reference: 'BF-OTHER-SUP', billId: 'b-other-sup' },
    }))).toContain('不是该供应商的票据');
    sPlan.payables!.bills.push({
      id: 'b-same-sup-usd', code: 'AP-SAME-USD', supplierId: po1.supplierId, supplier: po1.supplier, invoiceNo: 'SU-1',
      invoiceDate: today, currency: 'USD', amount: 200, taxAmount: 0, taxRate: '0%', lines: [{ purchaseId: po1.id, purchaseCode: po1.code, kind: 'material', amount: 200 }], terms: [], due: today, dueBasis: '月结',
      fileIds: [], note: '', state: 'open', registeredAt: today + 'T00:00:00Z', registeredBy: '财务-林',
    });
    expect(errOf(() => asUser('财务-林', sPlan, {
      type: 'payable.payment.backfill',
      payload: { planId, date: today, amount: 200, reference: 'BF-OTHER-CUR', billId: 'b-same-sup-usd' },
    }))).toContain('币种为 USD');
    expect(errOf(() => asUser('财务-林', sPlan, {
      type: 'payable.payment.backfill',
      payload: { planId, date: today, amount: 500, reference: 'BF-MERGE', billId: mergeBfId },
    }))).toContain(`须全部属于合同 ${po1.code}`);

    const legacyPay = { id: 'leg-merge-pay', paymentId: 'lp-m', code: 'PAY-LEG-M', supplierId: po1.supplierId, supplier: po1.supplier, date: '2026-09-01', amount: 500, currency: 'CNY', reference: 'LM-1', fileIds: [], note: '', createdAt: '2026-09-01T00:00:00Z', actor: '旧系统' };
    sPlan.payables!.payments.push(legacyPay);
    sPlan.payables!.allocations.push({ id: 'la-m', supplierPaymentId: 'leg-merge-pay', billId: mergeBfId, amount: 500, currency: 'CNY', at: '2026-09-01T00:00:00Z', actor: '旧系统' });
    expect(legacyPaymentPlanOptions(sPlan, legacyPay)).toEqual([]);
    expect(errOf(() => asUser('财务-林', sPlan, {
      type: 'payable.payment.plan',
      payload: { supplierPaymentId: 'leg-merge-pay', planId, note: '合并票据旧付款' },
    }))).toContain(`须全部属于合同 ${po1.code}`);
  });
});

describe('payables command payload guards (W111)', () => {
  it('fails closed on invalid payloads for payablesCommandPermissions', () => {
    const badPayloads: unknown[] = [undefined, null, [], 'bad'];
    for (const type of ['payable.payment.register', 'payable.payment.backfill'] as const) {
      for (const payload of badPayloads) {
        try {
          payablesCommandPermissions({ type, payload } as any);
          throw new Error('expected VALIDATION error');
        } catch (err) {
          expect(err).toBeInstanceOf(MistCommandError);
          expect(err).not.toBeInstanceOf(TypeError);
          expect((err as MistCommandError).code).toBe('VALIDATION');
        }
      }
    }
    expect(payablesCommandPermissions({ type: 'payable.payment.register', payload: { allocations: [{}] } } as any)).toEqual(['vouchers:write', 'invoices:reconcile']);
    expect(payablesCommandPermissions({ type: 'payable.payment.register', payload: {} } as any)).toEqual(['vouchers:write']);
  });
});

describe('applyPayablesCommand 直接入口守卫', () => {
  it('非对象、数组、null、undefined 或非法 type/payload 均抛 VALIDATION 且零状态变更', () => {
    const c = ctx();
    const state = createMistState(c, 'empty');
    delete (state as any).payables;
    const before = structuredClone(state);
    const badInputs: unknown[] = [
      undefined,
      null,
      [],
      'bad',
      { type: 123, payload: {} },
      { type: 'payable.bill.register', payload: undefined },
      { type: 'payable.bill.register', payload: null },
      { type: 'payable.bill.register', payload: [] },
      { type: 'payable.bill.register', payload: 'bad' },
    ];
    for (const input of badInputs) {
      let caught: unknown;
      try {
        applyPayablesCommand(state, input as any, c);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(MistCommandError);
      expect(caught).not.toBeInstanceOf(TypeError);
      expect((caught as MistCommandError).code).toBe('VALIDATION');
      expect((caught as MistCommandError).message).toBe('操作格式无效');
      expect(state).toEqual(before);
      expect('payables' in state).toBe(false);
    }
  });
});

describe('W123-Fix-FinanceCore: 预付抵扣守恒、actorId 留痕与 BigInt 数量精度', () => {
  it('SHOULD_FIX #4: 同一张票据多行指向同一结算时，settlementAdvanceCreditsMinor 仅扣减一次票据预付', () => {
    const { state, po1 } = demo();
    state.payables!.settlements = [{
      id: 'st-multi', code: 'ST-MULTI', purchaseId: po1.id, purchaseCode: po1.code,
      supplierId: po1.supplierId, supplier: po1.supplier, currency: 'CNY', unit: '米', price: 1,
      receiptIds: [], quantity: 120, rejected: 0, amount: 120, final: false, disputes: [], note: '', fileIds: [],
      state: 'confirmed', submitterId: 'sales', submittedBy: '业务员', submittedAt: '2026-10-10T00:00:00.000Z',
      confirmation: { actorId: 'fin', actor: '财务-林', at: '2026-10-11T00:00:00.000Z', suggestedPrepayment: 40, prepaymentApplied: 40, adjustReason: '', note: '' },
    }];
    state.payables!.payments = [{
      id: 'pay-adv', paymentId: 'v-adv', code: 'PAY-ADV', supplierId: po1.supplierId, supplier: po1.supplier,
      date: '2026-10-12', amount: 80, currency: 'CNY', reference: 'ADV-1', fileIds: [], note: '',
      createdAt: '2026-10-12T00:00:00.000Z', actor: '财务-林', purpose: 'settlement', settlementId: 'st-multi',
    }];
    state.payables!.bills = [{
      id: 'bill-multi', code: 'AP-MULTI', supplierId: po1.supplierId, supplier: po1.supplier,
      invoiceNo: 'INV-MULTI', invoiceDate: '2026-10-13', currency: 'CNY', amount: 120, taxAmount: 0, taxRate: '13%',
      lines: [
        { purchaseId: po1.id, purchaseCode: po1.code, kind: 'material', amount: 60, settlementId: 'st-multi', settlementCode: 'ST-MULTI' },
        { purchaseId: po1.id, purchaseCode: po1.code, kind: 'material', amount: 60, settlementId: 'st-multi', settlementCode: 'ST-MULTI' },
      ],
      terms: [], due: '2026-11-12', dueBasis: '月结', fileIds: [], note: '', state: 'open',
      registeredAt: '2026-10-13T00:00:00.000Z', registeredBy: '财务-林',
    }];
    // 预付抵扣 40 元，两行合计 120 元，可由先付款抵扣上限为 120 - 40 = 80 元（8000 分），不应被双扣预付变成 4000 分
    expect(settlementCreditsMinor(state, 'st-multi').get('bill-multi')).toBe(4000);
    expect(settlementAdvanceCreditsMinor(state, 'st-multi').get('bill-multi')).toBe(8000);
  });

  it('SHOULD_FIX #5: 9 类应付关键操作缺 actorId 时一律以 FORBIDDEN 拒回，有 actorId 时写入 actorId', () => {
    const { state, po1, draft } = demo();
    const noActor: MistContext = { ...ctx('匿名'), actorId: '' };
    const expectForbidden = (cmd: any) => {
      let caught: unknown;
      try { applyPayablesCommand(structuredClone(state), cmd, noActor); } catch (e) { caught = e; }
      expect(caught).toBeInstanceOf(MistCommandError);
      expect((caught as MistCommandError).code).toBe('FORBIDDEN');
      expect((caught as MistCommandError).message).toBe('需要真实账号');
    };
    expectForbidden({ type: 'payable.settlement.reverse', payload: { id: 'x', reason: 'r' } });
    expectForbidden({ type: 'payable.deduction.register', payload: { recoveryId: 'x', billId: 'b', amount: 1, reference: 'r' } });
    expectForbidden({ type: 'payable.deduction.reverse', payload: { id: 'x', reason: 'r' } });
    expectForbidden({ type: 'payable.prepayment.refund', payload: { purchaseId: po1.id, amount: 1, date: today, reference: 'r', reason: 'r' } });
    expectForbidden({ type: 'payable.prepayment.transfer', payload: { purchaseId: po1.id, targetPurchaseId: po1.id, amount: 1, reason: 'r' } });
    expectForbidden({ type: 'payable.prepayment.reverse', payload: { id: 'x', reason: 'r' } });
    expectForbidden({ type: 'payable.payment.backfill', payload: { planId: 'x', date: today, amount: 1, reference: 'r' } });
    expectForbidden({ type: 'payable.payment.plan', payload: { supplierPaymentId: 'x', planId: null } });
    expectForbidden({ type: 'payable.purchase.cancel', payload: { purchaseId: draft.id, reason: '作废' } });

    const cancelCtx = ctx('经办人-王');
    applyPayablesCommand(state, { type: 'payable.purchase.cancel', payload: { purchaseId: draft.id, reason: '重复建单' } }, cancelCtx);
    expect(state.fulfillment.purchases.find(p => p.id === draft.id)!.cancellation?.actorId).toBe('经办人-王');

    // 正向落库覆盖其余 8 类操作：backfill / plan / settlement.reverse / deduction.register / deduction.reverse / prepayment.refund / prepayment.transfer / prepayment.reverse
    const planId = applyPayablesCommand(state, { type: 'payable.plan.register', payload: { purchaseId: po1.id, stage: 'prepayment', amount: 1000, trigger: '签订后', basis: '合同条款' } }, ctx('财务-plan-1')).id;
    const backfillId = applyPayablesCommand(state, { type: 'payable.payment.backfill', payload: { planId, date: today, amount: 1000, reference: 'BF-W123' } }, ctx('财务-backfill')).id;
    expect(state.payables!.payments.find(p => p.id === backfillId)!.actorId).toBe('财务-backfill');

    const legacyPlanId = applyPayablesCommand(state, { type: 'payable.plan.register', payload: { purchaseId: po1.id, stage: 'prepayment', amount: 500, trigger: '签订后', basis: '合同条款' } }, ctx('财务-plan-2')).id;
    state.payables!.payments.push({ id: 'pay-legacy-w123', paymentId: 'v-leg-w123', code: 'PAY-LEG-W123', supplierId: po1.supplierId, supplier: po1.supplier, date: today, amount: 500, currency: po1.currency, reference: 'LEG-W123', fileIds: [], note: '', createdAt: today + 'T00:00:00Z', actor: '旧财务', purpose: 'prepayment', purchaseId: po1.id });
    applyPayablesCommand(state, { type: 'payable.payment.plan', payload: { supplierPaymentId: 'pay-legacy-w123', planId: legacyPlanId, note: '补绑计划' } }, ctx('财务-link'));
    expect(state.payables!.payments.find(p => p.id === 'pay-legacy-w123')!.planLinked?.actorId).toBe('财务-link');

    state.payables!.settlements!.push({
      id: 'st-rev-w123', code: 'ST-REV-W123', purchaseId: po1.id, purchaseCode: po1.code,
      supplierId: po1.supplierId, supplier: po1.supplier, currency: po1.currency, unit: po1.unit, price: po1.price,
      receiptIds: [], quantity: 10, rejected: 0, amount: 465, final: false, disputes: [], note: '', fileIds: [],
      state: 'confirmed', submitterId: 'sales', submittedBy: '业务', submittedAt: today + 'T00:00:00Z',
      confirmation: { actorId: 'fin-c', actor: '财务确认', at: today + 'T00:00:00Z', suggestedPrepayment: 0, prepaymentApplied: 0, adjustReason: '', note: '' },
    });
    applyPayablesCommand(state, { type: 'payable.settlement.reverse', payload: { id: 'st-rev-w123', reason: '重算' } }, ctx('财务-st-rev'));
    expect(state.payables!.settlements!.find(x => x.id === 'st-rev-w123')!.reversed?.actorId).toBe('财务-st-rev');

    state.payables!.bills.push({
      id: 'bill-dd-w123', code: 'AP-DD-W123', supplierId: po1.supplierId, supplier: po1.supplier,
      invoiceNo: 'DD-INV', invoiceDate: today, currency: po1.currency, amount: 1000, taxAmount: 0, taxRate: '13%',
      lines: [{ purchaseId: po1.id, purchaseCode: po1.code, kind: 'material', amount: 1000 }], terms: [], due: today, dueBasis: '月结',
      fileIds: [], note: '', state: 'open', registeredAt: today + 'T00:00:00Z', registeredBy: '财务',
    });
    state.platform.claims = [{
      id: 'clm-dd-w123', code: 'CLM-DD-W123', state: 'Open',
      coordination: { recoveries: [{ id: 'rec-dd-w123', supplierId: po1.supplierId, supplierName: po1.supplier, currency: po1.currency, state: 'Agreed', method: 'deduction', agreed: 300, events: [] }] },
    }] as any;
    const ddId = applyPayablesCommand(state, { type: 'payable.deduction.register', payload: { recoveryId: 'rec-dd-w123', billId: 'bill-dd-w123', amount: 100, reference: 'DN-W123' } }, ctx('财务-dd-reg')).id;
    expect(state.payables!.deductions!.find(d => d.id === ddId)!.actorId).toBe('财务-dd-reg');
    applyPayablesCommand(state, { type: 'payable.deduction.reverse', payload: { id: ddId, reason: '扣款录错' } }, ctx('财务-dd-rev'));
    expect(state.payables!.deductions!.find(d => d.id === ddId)!.reversed?.actorId).toBe('财务-dd-rev');

    // 预付退款 / 转抵 / 冲回：先造一个最终结算以释放剩余预付（po1 已有 1500 预付）
    state.payables!.settlements!.push({
      id: 'st-fin-w123', code: 'ST-FIN-W123', purchaseId: po1.id, purchaseCode: po1.code,
      supplierId: po1.supplierId, supplier: po1.supplier, currency: po1.currency, unit: po1.unit, price: po1.price,
      receiptIds: [], quantity: 0, rejected: 0, amount: 0, final: true, disputes: [], note: '', fileIds: [],
      state: 'confirmed', submitterId: 'sales', submittedBy: '业务', submittedAt: today + 'T00:00:00Z',
      confirmation: { actorId: 'fin-c', actor: '财务确认', at: today + 'T00:00:00Z', suggestedPrepayment: 0, prepaymentApplied: 0, adjustReason: '', note: '' },
    });
    const targetPo = { ...po1, id: 'po-target-w123', code: 'PO-TGT-W123', state: 'approved' as const };
    state.fulfillment.purchases.push(targetPo);
    const refundId = applyPayablesCommand(state, { type: 'payable.prepayment.refund', payload: { purchaseId: po1.id, amount: 200, date: today, reference: 'REF-W123', reason: '退款' } }, ctx('财务-pm-ref')).id;
    expect(state.payables!.prepaymentMoves!.find(m => m.id === refundId)!.actorId).toBe('财务-pm-ref');
    const transferId = applyPayablesCommand(state, { type: 'payable.prepayment.transfer', payload: { purchaseId: po1.id, targetPurchaseId: targetPo.id, amount: 300, reason: '转抵' } }, ctx('财务-pm-tr')).id;
    expect(state.payables!.prepaymentMoves!.find(m => m.id === transferId)!.actorId).toBe('财务-pm-tr');
    applyPayablesCommand(state, { type: 'payable.prepayment.reverse', payload: { id: refundId, reason: '冲回退款' } }, ctx('财务-pm-rev'));
    expect(state.payables!.prepaymentMoves!.find(m => m.id === refundId)!.reversed?.actorId).toBe('财务-pm-rev');
  });

  it('SHOULD_FIX #6: purchaseAcceptedMinor 与 settledQuantityUnits 按 BigInt qtyUnits 精确汇总与比较', () => {
    const { state, po1 } = demo();
    po1.kind = 'material';
    po1.quantity = 0.3;
    po1.price = 100;
    state.fulfillment.receipts = [
      { id: 'r-q1', purchaseId: po1.id, date: today, location: 'A', quantity: 0.1, rejected: 0.0001, evidence: '', fileIds: [], actor: '仓', at: today + 'T00:00:00Z' },
      { id: 'r-q2', purchaseId: po1.id, date: today, location: 'A', quantity: 0.2, rejected: 0.0002, evidence: '', fileIds: [], actor: '仓', at: today + 'T00:00:00Z' },
    ] as any;
    expect(purchaseAcceptedMinor(state, po1)).toBe(3000);
    const submitCtx = ctx('业务-张');
    const { id } = applyPayablesCommand(state, { type: 'payable.settlement.submit', payload: { purchaseId: po1.id, receiptIds: ['r-q1', 'r-q2'] } }, submitCtx);
    const st = state.payables!.settlements!.find(x => x.id === id)!;
    expect(st.quantity).toBe(0.3);
    expect(st.rejected).toBe(0.0003);
    expect(st.final).toBe(true);
    // 超过 4 位小数的脏数量被 qtyUnits 严格拒绝
    state.fulfillment.receipts = [{ id: 'r-bad', purchaseId: po1.id, date: today, location: 'A', quantity: 0.12345, rejected: 0, evidence: '', fileIds: [], actor: '仓', at: today + 'T00:00:00Z' }] as any;
    expect(() => purchaseAcceptedMinor(state, po1)).toThrow('最多四位小数');
    // 多笔合法大额数量累加超过 MAX_QTY_UNITS (999999999.9999) 时抛出 DATA_INVALID
    state.fulfillment.receipts = [
      { id: 'r-big-1', purchaseId: po1.id, date: today, location: 'A', quantity: 600000000, rejected: 0, evidence: '', fileIds: [], actor: '仓', at: today + 'T00:00:00Z' },
      { id: 'r-big-2', purchaseId: po1.id, date: today, location: 'A', quantity: 600000000, rejected: 0, evidence: '', fileIds: [], actor: '仓', at: today + 'T00:00:00Z' },
    ] as any;
    let overflowErr: unknown;
    try { purchaseAcceptedMinor(state, po1); } catch (e) { overflowErr = e; }
    expect(overflowErr).toBeInstanceOf(MistCommandError);
    expect((overflowErr as MistCommandError).code).toBe('DATA_INVALID');
    expect((overflowErr as MistCommandError).message).toBe('数量汇总超出支持范围');
  });
});

describe('Wave 154 BE Pack A: 应付资金守恒、跨月关联保护与状态机收口', () => {
  it('[P0-1] settlementCreditsMinor 余量封顶避免多重半入负尾差：total=600分、applied=3分、[100,100,100,100,200]', () => {
    const { state, po1 } = demo();
    state.payables!.settlements = [{
      id: 'st-cap', code: 'ST-CAP', purchaseId: po1.id, purchaseCode: po1.code,
      supplierId: po1.supplierId, supplier: po1.supplier, currency: 'CNY', unit: '米', price: 1,
      receiptIds: [], quantity: 6, rejected: 0, amount: 6, final: true, disputes: [], note: '', fileIds: [],
      state: 'confirmed', submitterId: 'sales', submittedBy: '业务员', submittedAt: '2026-10-10T00:00:00.000Z',
      confirmation: { actorId: 'fin', actor: '财务-林', at: '2026-10-11T00:00:00.000Z', suggestedPrepayment: 0.03, prepaymentApplied: 0.03, adjustReason: '', note: '' },
    }];
    const amounts = [1, 1, 1, 1, 2];
    state.payables!.bills = amounts.map((amount, idx) => ({
      id: `b-cap-${idx + 1}`, code: `AP-CAP-${idx + 1}`, supplierId: po1.supplierId, supplier: po1.supplier,
      invoiceNo: `CAP-${idx + 1}`, invoiceDate: today, currency: 'CNY', amount, taxAmount: 0, taxRate: '0%',
      lines: [{ purchaseId: po1.id, purchaseCode: po1.code, kind: 'material', amount, settlementId: 'st-cap', settlementCode: 'ST-CAP' }],
      terms: [], due: today, dueBasis: '月结', fileIds: [], note: '', state: 'open',
      registeredAt: `2026-10-14T0${idx}:00:00.000Z`, registeredBy: '财务-林',
    }));
    const credits = settlementCreditsMinor(state, 'st-cap');
    const values = amounts.map((_, idx) => credits.get(`b-cap-${idx + 1}`) ?? 0);
    expect(values.every(v => v >= 0)).toBe(true);
    expect(values.reduce((a, b) => a + b, 0)).toBe(3);

    // 累积比例分摊消除末行正向尾差：total=600分、applied=596分、6×100分，末票 bill.link 不误拒且每张 ≤ 100 分
    const sTail = structuredClone(state);
    sTail.payables!.settlements = [{
      id: 'st-tail', code: 'ST-TAIL', purchaseId: po1.id, purchaseCode: po1.code,
      supplierId: po1.supplierId, supplier: po1.supplier, currency: 'CNY', unit: '米', price: 1,
      receiptIds: [], quantity: 6, rejected: 0, amount: 6, final: true, disputes: [], note: '', fileIds: [],
      state: 'confirmed', submitterId: 'sales', submittedBy: '业务员', submittedAt: '2026-10-10T00:00:00.000Z',
      confirmation: { actorId: 'fin', actor: '财务-林', at: '2026-10-11T00:00:00.000Z', suggestedPrepayment: 5.96, prepaymentApplied: 5.96, adjustReason: '', note: '' },
    }];
    sTail.payables!.bills = Array.from({ length: 6 }, (_, idx) => ({
      id: `b-tail-${idx + 1}`, code: `AP-TAIL-${idx + 1}`, supplierId: po1.supplierId, supplier: po1.supplier,
      invoiceNo: `TAIL-${idx + 1}`, invoiceDate: today, currency: 'CNY', amount: 1, taxAmount: 0, taxRate: '0%',
      lines: [idx < 5
        ? { purchaseId: po1.id, purchaseCode: po1.code, kind: 'material' as const, amount: 1, settlementId: 'st-tail', settlementCode: 'ST-TAIL' }
        : { purchaseId: po1.id, purchaseCode: po1.code, kind: 'material' as const, amount: 1, awaitingSettlement: true }],
      terms: [], due: today, dueBasis: '月结', fileIds: [], note: '', state: 'open' as const,
      registeredAt: `2026-10-14T0${idx}:00:00.000Z`, registeredBy: '财务-林',
    }));
    const linkedTail = applyMistCommand(sTail, { type: 'payable.bill.link', payload: { id: 'b-tail-6', links: [{ purchaseId: po1.id, settlementId: 'st-tail' }] } }, ctx('财务-林', '2026-10-14T09:00:00.000Z')).state;
    const tailCredits = settlementCreditsMinor(linkedTail, 'st-tail');
    const tailVals = Array.from({ length: 6 }, (_, idx) => tailCredits.get(`b-tail-${idx + 1}`) ?? 0);
    expect(tailVals.every(v => v >= 0 && v <= 100)).toBe(true);
    expect(tailVals.reduce((a, b) => a + b, 0)).toBe(596);
  });

  it('[P0-2/P0-3] 暂挂票按 linkedAt 排序不抢历史已结账月票据抵扣；bill.void/bill.link 保护已结账历史票据与跨票超付回滚', () => {
    const { state, po1 } = demo();
    state.payables!.settlements = [{
      id: 'st-ord', code: 'ST-ORD', purchaseId: po1.id, purchaseCode: po1.code,
      supplierId: po1.supplierId, supplier: po1.supplier, currency: 'CNY', unit: '米', price: 1,
      receiptIds: [], quantity: 1000, rejected: 0, amount: 1000, final: false, disputes: [], note: '', fileIds: [],
      state: 'confirmed', submitterId: 'sales', submittedBy: '业务员', submittedAt: '2026-09-10T00:00:00.000Z',
      confirmation: { actorId: 'fin', actor: '财务-林', at: '2026-09-11T00:00:00.000Z', suggestedPrepayment: 200, prepaymentApplied: 200, adjustReason: '', note: '' },
    }];
    state.payables!.payments = [{
      id: 'pay-adv-ord', paymentId: 'v-adv-ord', code: 'PAY-ADV-ORD', supplierId: po1.supplierId, supplier: po1.supplier,
      date: '2026-09-12', amount: 300, currency: 'CNY', reference: 'ADV-ORD', fileIds: [], note: '',
      createdAt: '2026-09-12T00:00:00.000Z', actor: '财务-林', purpose: 'settlement', settlementId: 'st-ord',
    }];
    state.payables!.bills = [
      // C: 9 月登记并直接关联，已结账
      { id: 'b-closed-c', code: 'AP-C', supplierId: po1.supplierId, supplier: po1.supplier, invoiceNo: 'C-1', invoiceDate: '2026-09-20', currency: 'CNY', amount: 400, taxAmount: 0, taxRate: '0%', lines: [{ purchaseId: po1.id, purchaseCode: po1.code, kind: 'material', amount: 400, settlementId: 'st-ord', settlementCode: 'ST-ORD' }], terms: [], due: '2026-10-20', dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: '2026-09-20T00:00:00.000Z', registeredBy: '财务-林' },
      // B: 9 月先登记为暂挂，10 月再关联（registeredAt 早于 C，linkedAt 晚于 C）
      { id: 'b-held-b', code: 'AP-B', supplierId: po1.supplierId, supplier: po1.supplier, invoiceNo: 'B-1', invoiceDate: '2026-09-15', currency: 'CNY', amount: 400, taxAmount: 0, taxRate: '0%', lines: [{ purchaseId: po1.id, purchaseCode: po1.code, kind: 'material', amount: 400, awaitingSettlement: true }], terms: [], due: '2026-10-15', dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: '2026-09-15T00:00:00.000Z', registeredBy: '财务-林' },
      // A: 10 月开放月票据
      { id: 'b-open-a', code: 'AP-A', supplierId: po1.supplierId, supplier: po1.supplier, invoiceNo: 'A-1', invoiceDate: '2026-10-05', currency: 'CNY', amount: 200, taxAmount: 0, taxRate: '0%', lines: [{ purchaseId: po1.id, purchaseCode: po1.code, kind: 'material', amount: 200, settlementId: 'st-ord', settlementCode: 'ST-ORD' }], terms: [], due: '2026-11-05', dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: '2026-10-05T00:00:00.000Z', registeredBy: '财务-林' },
    ];
    state.periodCloses = [{ month: '2026-09', closedAt: '2026-10-01T00:00:00.000Z', closedBy: '财务-林', note: '九月结账' }];

    // C 历史抵扣：prepay = 200 * 400 / 1000 = 80 (8000分)，advance = 300 (30000分)
    const cBefore = state.payables!.bills.find(b => b.id === 'b-closed-c')!;
    expect(settlementCreditsMinor(state, 'st-ord').get('b-closed-c')).toBe(8000);
    expect(settlementAdvanceCreditsMinor(state, 'st-ord').get('b-closed-c')).toBe(30000);
    const openBefore = billOpenMinor(state, cBefore);

    // 10 月关联 B：按 linkedAt 排序在 C 之后，不抢占 C 抵扣，合法放行
    const linked = applyMistCommand(state, { type: 'payable.bill.link', payload: { id: 'b-held-b', links: [{ purchaseId: po1.id, settlementId: 'st-ord' }] } }, ctx('财务-林', '2026-10-14T02:00:00.000Z')).state;
    expect(settlementCreditsMinor(linked, 'st-ord').get('b-closed-c')).toBe(8000);
    expect(settlementAdvanceCreditsMinor(linked, 'st-ord').get('b-closed-c')).toBe(30000);
    expect(billOpenMinor(linked, linked.payables!.bills.find(b => b.id === 'b-closed-c')!)).toBe(openBefore);

    // bill.link 若导致已结账历史票据 C 抵扣变动（例如强构造 C.registeredAt 晚于 B.linkedAt）：必须拦截且回滚
    const linkClosedGuard = structuredClone(state);
    linkClosedGuard.payables!.bills.find(b => b.id === 'b-closed-c')!.registeredAt = '2026-09-29T00:00:00.000Z';
    const bBeforeClosedGuard = structuredClone(linkClosedGuard.payables!.bills.find(b => b.id === 'b-held-b')!);
    let caughtLinkClosed: unknown;
    try {
      applyPayablesCommand(linkClosedGuard, { type: 'payable.bill.link', payload: { id: 'b-held-b', links: [{ purchaseId: po1.id, settlementId: 'st-ord' }] } }, ctx('财务-林', '2026-09-20T02:00:00.000Z'));
    } catch (e) { caughtLinkClosed = e; }
    expect(caughtLinkClosed).toBeInstanceOf(MistCommandError);
    expect((caughtLinkClosed as MistCommandError).code).toBe('PRECONDITION');
    expect((caughtLinkClosed as MistCommandError).message).toContain('2026-09');
    expect(linkClosedGuard.payables!.bills.find(b => b.id === 'b-held-b')!).toEqual(bBeforeClosedGuard);

    // 构造关联后导致跨票超付（反结账场景，给 B 注入已扣款导致关联后 B 超付），校验预检与回滚
    const overpayState = structuredClone(state);
    overpayState.periodCloses = [];
    overpayState.payables!.deductions = [{ id: 'dd-b', code: 'DD-B', supplierId: po1.supplierId, supplier: po1.supplier, currency: 'CNY', amount: 350, claimId: 'cl', claimCode: 'CL', recoveryId: 'rc', billId: 'b-held-b', billCode: 'AP-B', reference: 'DN', note: '', at: '2026-10-01T00:00:00.000Z', actor: '财务-林' }];
    const beforeOverpayLink = structuredClone(overpayState.payables!.bills.find(b => b.id === 'b-held-b')!);
    expect(() => applyPayablesCommand(overpayState, { type: 'payable.bill.link', payload: { id: 'b-held-b', links: [{ purchaseId: po1.id, settlementId: 'st-ord' }] } }, ctx('财务-林', '2026-10-14T02:00:00.000Z'))).toThrow('超付');
    expect(overpayState.payables!.bills.find(b => b.id === 'b-held-b')!).toEqual(beforeOverpayLink);

    // bill.void 保护已结账历史票据 C：先付抵扣原本被 A 吸收，作废 A 后先付抵扣转至已结账月 C，必须拦截且保持 A 为 open！
    const voidGuard = structuredClone(state);
    const stVoid = voidGuard.payables!.settlements![0];
    stVoid.amount = 600;
    stVoid.confirmation!.prepaymentApplied = 0;
    voidGuard.payables!.payments = [{
      id: 'pay-adv-vg', paymentId: 'v-adv-vg', code: 'PAY-ADV-VG', supplierId: po1.supplierId, supplier: po1.supplier,
      date: '2026-09-12', amount: 250, currency: 'CNY', reference: 'ADV-VG', fileIds: [], note: '',
      createdAt: '2026-09-12T00:00:00.000Z', actor: '财务-林', purpose: 'settlement', settlementId: 'st-ord',
    }];
    voidGuard.payables!.bills = [
      { id: 'b-closed-c', code: 'AP-C', supplierId: po1.supplierId, supplier: po1.supplier, invoiceNo: 'C-1', invoiceDate: '2026-09-20', currency: 'CNY', amount: 400, taxAmount: 0, taxRate: '0%', lines: [{ purchaseId: po1.id, purchaseCode: po1.code, kind: 'material', amount: 400, settlementId: 'st-ord', settlementCode: 'ST-ORD' }], terms: [], due: '2026-10-20', dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: '2026-09-20T00:00:00.000Z', registeredBy: '财务-林' },
      { id: 'b-open-a', code: 'AP-A', supplierId: po1.supplierId, supplier: po1.supplier, invoiceNo: 'A-1', invoiceDate: '2026-10-05', currency: 'CNY', amount: 200, taxAmount: 0, taxRate: '0%', lines: [{ purchaseId: po1.id, purchaseCode: po1.code, kind: 'material', amount: 200, settlementId: 'st-ord', settlementCode: 'ST-ORD' }], terms: [], due: '2026-11-05', dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: '2026-09-10T00:00:00.000Z', registeredBy: '财务-林' },
    ];
    let caughtVoid: unknown;
    try {
      applyPayablesCommand(voidGuard, { type: 'payable.bill.void', payload: { id: 'b-open-a', reason: '作废开放月票据' } }, ctx('财务-林', '2026-10-14T02:00:00.000Z'));
    } catch (e) { caughtVoid = e; }
    expect(caughtVoid).toBeInstanceOf(MistCommandError);
    expect((caughtVoid as MistCommandError).code).toBe('PRECONDITION');
    expect((caughtVoid as MistCommandError).message).toContain('2026-09');
    expect(voidGuard.payables!.bills[1].state).toBe('open');
  });

  it('[P1-6/P1-7/P1-8/P1-13/P2-15] 冲回/分配缺 actorId 拦截、bill 付款冲回核验票据余额、手工分配预扣待付申请、追偿提示脱敏与汇率日期校验', () => {
    const { state, po1 } = demo();
    const noActor: MistContext = { ...ctx('匿名'), actorId: '' };
    const expectForbidden = (cmd: any) => {
      let caught: unknown;
      try { applyPayablesCommand(structuredClone(state), cmd, noActor); } catch (e) { caught = e; }
      expect(caught).toBeInstanceOf(MistCommandError);
      expect((caught as MistCommandError).code).toBe('FORBIDDEN');
    };
    expectForbidden({ type: 'payable.payment.reverse', payload: { supplierPaymentId: 'x', reason: 'r' } });
    expectForbidden({ type: 'payable.allocation.reverse', payload: { allocationId: 'x', reason: 'r' } });
    const blankActor: MistContext = { ...ctx('匿名'), actorId: '   ' };
    for (const cmd of [
      { type: 'payable.payment.reverse', payload: { supplierPaymentId: 'x', reason: 'r' } },
      { type: 'payable.allocation.reverse', payload: { allocationId: 'x', reason: 'r' } },
    ]) {
      let caught: unknown;
      try { applyPayablesCommand(structuredClone(state), cmd as any, blankActor); } catch (e) { caught = e; }
      expect(caught).toBeInstanceOf(MistCommandError);
      expect((caught as MistCommandError).code).toBe('FORBIDDEN');
    }

    // [P1-6] bill 付款冲回：票据被索赔扣款占用导致可申请额度不足时，原申请转为 cancelled 而非悬空 approved
    let s = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 1000 }], { invoiceNo: 'REV-BILL-1' })).state;
    const b1 = payableBills(s, today)[0];
    const req = as('业务-王', s, { type: 'payable.request.submit', payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'CNY', lines: [{ billId: b1.id, amount: 600 }], reason: '付 600' } });
    s = req.state;
    const reqId = String(req.result.id);
    s = review(s, reqId).state;
    const paid = as('财务-林', s, { type: 'payable.payment.register', payload: { requestId: reqId, date: today, amount: 600, reference: 'PAY-REV-600', allocations: [{ billId: b1.id, amount: 600 }] } });
    s = paid.state;
    const spId = String(paid.result.id);
    // 注入索赔扣款 500 -> 冲回后票据未付 1000 - 500 = 500 < 原申请 600
    s.payables!.deductions!.push({ id: 'dd-cap', code: 'DD-CAP', supplierId: po1.supplierId, supplier: po1.supplier, currency: 'CNY', amount: 500, claimId: 'cl', claimCode: 'CL', recoveryId: 'rc', billId: b1.id, billCode: b1.code, reference: 'DN', note: '', at: today + 'T00:00:00.000Z', actor: '财务-林' });
    s = as('财务-林', s, { type: 'payable.payment.reverse', payload: { supplierPaymentId: spId, reason: '退票' } }).state;
    const afterReq = s.payables!.requests!.find(r => r.id === reqId)!;
    expect(afterReq.state).toBe('cancelled');
    expect(afterReq.cancelled?.reason).toContain('剩余可申请余额不足');

    // [P1-6] bill 付款冲回：若票据已作废（模拟脏状态），原申请转为 cancelled
    const sVoidReq = structuredClone(paid.state);
    sVoidReq.payables!.bills.find(b => b.id === b1.id)!.state = 'void';
    const afterVoidRev = as('财务-林', sVoidReq, { type: 'payable.payment.reverse', payload: { supplierPaymentId: spId, reason: '退票' } }).state;
    const voidedReq = afterVoidRev.payables!.requests!.find(r => r.id === reqId)!;
    expect(voidedReq.state).toBe('cancelled');
    expect(voidedReq.cancelled?.reason).toContain('已作废');

    // [P1-8] 所属付款已冲回时单独冲回其分配被拦截
    const allocId = s.payables!.allocations[0].id;
    expect(() => applyPayablesCommand(s, { type: 'payable.allocation.reverse', payload: { allocationId: allocId, reason: '再次冲回分配' } }, ctx('财务-林'))).toThrow('所属付款已冲回');

    // [P1-7] 手工 payable.payment.allocate 扣减待付申请额度
    let sAlloc = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 1000 }], { invoiceNo: 'ALLOC-LOCK-1' })).state;
    const ba = payableBills(sAlloc, today)[0];
    sAlloc = as('业务-王', sAlloc, { type: 'payable.request.submit', payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'CNY', lines: [{ billId: ba.id, amount: 700 }], reason: '待付 700' } }).state;
    sAlloc.payables!.payments.push({ id: 'sp-unalloc', paymentId: 'v-unalloc', code: 'PAY-UNALLOC', supplierId: po1.supplierId, supplier: po1.supplier, date: today, amount: 500, currency: 'CNY', reference: 'REF-U', fileIds: [], note: '', createdAt: today + 'T00:00:00.000Z', actor: '财务-林' });
    expect(() => applyPayablesCommand(sAlloc, { type: 'payable.payment.allocate', payload: { supplierPaymentId: 'sp-unalloc', allocations: [{ billId: ba.id, amount: 400 }] } }, ctx('财务-林'))).toThrow('扣除待付申请');
    expect(applyPayablesCommand(sAlloc, { type: 'payable.payment.allocate', payload: { supplierPaymentId: 'sp-unalloc', allocations: [{ billId: ba.id, amount: 300 }] } }, ctx('财务-林')).applied).toBe(1);

    // [P1-7] payable.payment.register 亦须扣除同票其他在途申请锁定额度
    let sReg = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 600 }], { invoiceNo: 'REG-LOCK-1' })).state;
    const br = payableBills(sReg, today)[0];
    const r1 = as('业务-王', sReg, { type: 'payable.request.submit', payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'CNY', lines: [{ billId: br.id, amount: 400 }], reason: 'R1' } });
    sReg = review(r1.state, String(r1.result.id)).state;
    const r2 = as('业务-王', sReg, { type: 'payable.request.submit', payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'CNY', lines: [{ billId: br.id, amount: 200 }], reason: 'R2' } });
    sReg = review(r2.state, String(r2.result.id)).state;
    // 注入索赔扣款 100 -> open = 500，付 R1(400) 扣除 R2(200) 后仅剩 300，必须拦截
    sReg.payables!.deductions!.push({ id: 'dd-reg-lock', code: 'DD-RL', supplierId: po1.supplierId, supplier: po1.supplier, currency: 'CNY', amount: 100, claimId: 'cl', claimCode: 'CL', recoveryId: 'rc', billId: br.id, billCode: br.code, reference: 'DN', note: '', at: today + 'T00:00:00.000Z', actor: '财务-林' });
    expect(() => as('财务-林', sReg, { type: 'payable.payment.register', payload: { requestId: r1.result.id, date: today, amount: 400, reference: 'PAY-RL-400', allocations: [{ billId: br.id, amount: 400 }] } })).toThrow('扣除待付申请');

    // [P1-13] 追偿扣款跨供应商不回显他供应商名
    (sAlloc as any).platform = { claims: [{ id: 'cl-sec', code: 'CLM-SEC', state: 'Open', coordination: { recoveries: [{ id: 'rec-sec', supplierId: 'other-sup', supplierName: '敏感他厂名', currency: 'CNY', state: 'Agreed', method: 'deduction', agreed: 100, events: [] }] } }] };
    let secMsg = '';
    try { applyPayablesCommand(sAlloc, { type: 'payable.deduction.register', payload: { recoveryId: 'rec-sec', billId: ba.id, amount: 10, reference: 'DN' } }, ctx('财务-林')); } catch (e: any) { secMsg = e.message; }
    expect(secMsg).toContain('不是追偿工厂');
    expect(secMsg).not.toContain('敏感他厂名');

    // [P2-15] paymentRequestRate 校验 isCalendarDay（含 CNY 非空日期）
    expect(() => paymentRequestRate(state, 'USD', '2026-02-30')).toThrow('申请日期格式无效');
    expect(() => paymentRequestRate(state, 'USD', 'not-a-date')).toThrow('申请日期格式无效');
    expect(() => paymentRequestRate(state, 'CNY', '2026-02-30')).toThrow('申请日期格式无效');
    expect(paymentRequestRate(state, 'CNY', '').rate).toBe('1');

    // [P1-10] classify 拒绝缺失/非有限/负数/超精度/超票额税额票据转为 vat-special（显式 0 仍受现有测试契约保护）
    const sTax = structuredClone(sAlloc);
    sTax.files.push({ id: 'vat-cls', name: 'vat.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'k/vat-cls', createdAt: today + 'T00:00:00Z' });
    for (const [badTax, msg] of [
      [undefined, '明确填写税额'],
      [-1, '最多两位小数'],
      [1.234, '最多两位小数'],
      [1000.01, '不能大于价税合计'],
    ] as const) {
      const sBad = structuredClone(sTax);
      (sBad.payables!.bills[0] as any).taxAmount = badTax;
      expect(() => applyPayablesCommand(sBad, { type: 'payable.bill.classify', payload: { id: ba.id, invoiceType: 'vat-special', fileIds: ['vat-cls'], reason: '补录专票' } }, ctx('财务-林'))).toThrow(msg);
    }
  });

  it('[P1-9] 预付退款日期下界按来源 FIFO 校验（不误拦早先直付，禁止倒签转入资金）与 purchase.cancel 拦截待转抵目标引用', () => {
    const { state, po1, draft } = demo();
    draft.state = 'approved';
    draft.supplierId = po1.supplierId;
    draft.currency = po1.currency;
    state.payables!.payments.push({ id: 'pp-early', paymentId: 'v-pp-e', code: 'PAY-PP-E', supplierId: po1.supplierId, supplier: po1.supplier, date: '2026-09-10', amount: 1000, currency: po1.currency, reference: 'PP-E', fileIds: [], note: '', createdAt: '2026-09-10T00:00:00.000Z', actor: '财务-林', purpose: 'prepayment', purchaseId: po1.id });
    state.payables!.prepaymentMoves!.push({ id: 'pm-in', code: 'PM-IN', kind: 'transfer', purchaseId: 'po-src', purchaseCode: 'PO-SRC', targetPurchaseId: po1.id, targetPurchaseCode: po1.code, supplierId: po1.supplierId, supplier: po1.supplier, currency: po1.currency, amount: 500, date: '2026-10-10', reference: '', reason: '十月转入', at: '2026-10-10T00:00:00.000Z', actor: '财务-林' });
    state.payables!.settlements!.push({ id: 'st-fin-fifo', code: 'ST-FIFO', purchaseId: po1.id, purchaseCode: po1.code, supplierId: po1.supplierId, supplier: po1.supplier, currency: po1.currency, unit: po1.unit, price: po1.price, receiptIds: [], quantity: 0, rejected: 0, amount: 0, final: true, disputes: [], note: '', fileIds: [], state: 'confirmed', submitterId: 's', submittedBy: 's', submittedAt: '2026-10-11T00:00:00.000Z', confirmation: { actorId: 'fin', actor: '财务-林', at: '2026-10-11T00:00:00.000Z', suggestedPrepayment: 0, prepaymentApplied: 0, adjustReason: '', note: '' } });

    // 退款 1200（必然包含 10-10 转入部分）：不得倒签至 09-20
    expect(() => applyPayablesCommand(state, { type: 'payable.prepayment.refund', payload: { purchaseId: po1.id, amount: 1200, date: '2026-09-20', reference: 'REF-BACK', reason: '倒签退款' } }, ctx('财务-林'))).toThrow('2026-10-10');
    // 退款 800（完全落入 09-10 早先直付 1000 内）：允许落在 09-20
    expect(applyPayablesCommand(structuredClone(state), { type: 'payable.prepayment.refund', payload: { purchaseId: po1.id, amount: 800, date: '2026-09-20', reference: 'REF-EARLY-OK', reason: '退早先直付' } }, ctx('财务-林')).id).toBeTruthy();

    // purchase.cancel 拦截仍被已取消合同作为待执行 targetPurchaseId 引用的目标合同
    const cancelTargetState = structuredClone(state);
    cancelTargetState.fulfillment.receipts = [];
    const srcPo = { ...po1, id: 'po-src-wait', code: 'PO-SRC-WAIT', state: 'cancelled' as const, cancellation: { at: today + 'T00:00:00.000Z', actor: '业务', actorId: 'sales', reason: '取消', prepaid: 500, prepayment: 'transfer' as const, targetPurchaseId: draft.id, targetPurchaseCode: draft.code } };
    cancelTargetState.fulfillment.purchases.push(srcPo);
    cancelTargetState.payables!.payments.push({ id: 'pp-src', paymentId: 'v-src', code: 'PAY-SRC', supplierId: po1.supplierId, supplier: po1.supplier, date: today, amount: 500, currency: po1.currency, reference: 'PP-SRC', fileIds: [], note: '', createdAt: today + 'T00:00:00.000Z', actor: '财务-林', purpose: 'prepayment', purchaseId: srcPo.id });
    expect(() => applyPayablesCommand(cancelTargetState, { type: 'payable.purchase.cancel', payload: { purchaseId: draft.id, reason: '尝试取消待转抵目标' } }, ctx('业务-王'))).toThrow('待转抵目标');
  });

  it('W169: preserves mixed receipt refs on deduction settle, avoids ghost payments on failed register allocation, clarifies zero-gross dispute error, and tolerates malformed alloc.at in FxPositions', () => {
    const { state, po1 } = demo();
    // 1) mixed recovery: deduction finishes recovery -> settledRef keeps active receipt reference and deduction.reverse recognizes mixedAutoRef
    let sMix = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 1000 }], { invoiceNo: 'MIX-DD-1' })).state;
    const bMix = payableBills(sMix, today)[0];
    (sMix as any).platform = {
      claims: [{
        id: 'cl-mix', code: 'CLM-MIX', state: 'Processing',
        coordination: {
          recoveries: [{
            id: 'rec-mix', supplierId: po1.supplierId, supplierName: po1.supplier, currency: 'CNY',
            state: 'Agreed', method: 'mixed', agreed: 100, settled: 60, settledRef: 'BANK-REF-1', settledDate: today,
            settlements: [{ id: 'rs-1', kind: 'receipt', receiptId: 'r-1', receiptCode: 'BR-1', amount: 60, currency: 'CNY', date: today, reference: 'BANK-REF-1', at: today + 'T00:00:00.000Z', by: '财务-林', byId: 'fin' }],
            events: [],
          }],
        },
      }],
    };
    const ddRes = as('财务-林', sMix, { type: 'payable.deduction.register', payload: { recoveryId: 'rec-mix', billId: bMix.id, amount: 40, reference: 'DN-MIX' } });
    sMix = ddRes.state;
    const rec = (sMix as any).platform.claims[0].coordination.recoveries[0];
    const ddCode = sMix.payables!.deductions!.find(d => d.id === ddRes.result.id)!.code;
    expect(rec.state).toBe('Settled');
    expect(rec.settledRef).toBe(`应付扣款 ${ddCode}；BANK-REF-1`);
    // Subsequent reversal must succeed because mixedAutoRef matches
    const revRes = as('财务-林', sMix, { type: 'payable.deduction.reverse', payload: { id: ddRes.result.id, reason: '核对冲回' } });
    expect((revRes.state as any).platform.claims[0].coordination.recoveries[0].settledRef).toBe('BANK-REF-1');

    // 2) payable.payment.register direct in-memory call: failing allocation must NOT push ghost payment into root.payments / s.payments
    let sGhost = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 600 }], { invoiceNo: 'GHOST-1' })).state;
    const bGhost = payableBills(sGhost, today)[0];
    const rq = as('业务-王', sGhost, { type: 'payable.request.submit', payload: { purpose: 'bill', supplierId: po1.supplierId, currency: 'CNY', lines: [{ billId: bGhost.id, amount: 500 }], reason: '付500' } });
    sGhost = review(rq.state, String(rq.result.id)).state;
    sGhost.payables!.deductions!.push({ id: 'dd-g', code: 'DD-G', supplierId: po1.supplierId, supplier: po1.supplier, currency: 'CNY', amount: 200, claimId: 'cl', claimCode: 'CL', recoveryId: 'rc', billId: bGhost.id, billCode: bGhost.code, reference: 'DN', note: '', at: today + 'T00:00:00.000Z', actor: '财务-林' });
    const rootPayBefore = sGhost.payments.length;
    const spPayBefore = sGhost.payables!.payments.length;
    expect(() => applyPayablesCommand(sGhost, { type: 'payable.payment.register', payload: { requestId: rq.result.id, date: today, amount: 500, reference: 'PAY-GHOST', allocations: [{ billId: bGhost.id, amount: 500 }] } }, ctx('财务-林'))).toThrow('超过未付余额');
    expect(sGhost.payments.length).toBe(rootPayBefore);
    expect(sGhost.payables!.payments.length).toBe(spPayBefore);

    // 3) zero-gross settlement with adopted dispute gives actionable decline-and-recover error message
    const sZero = structuredClone(state);
    sZero.payables!.settlements!.push({
      id: 'st-zero', code: 'ST-ZERO', purchaseId: po1.id, purchaseCode: po1.code, supplierId: po1.supplierId, supplier: po1.supplier,
      currency: po1.currency, unit: po1.unit, price: po1.price, receiptIds: [], quantity: 0, rejected: 1, amount: 0, final: false,
      disputes: [{ id: 'dsp-1', kind: 'shortage', amount: 50, reason: '短装索赔', evidence: '验货单' }],
      note: '', fileIds: [], state: 'pending', submitterId: 's', submittedBy: 's', submittedAt: today + 'T00:00:00.000Z',
    } as any);
    expect(() => applyPayablesCommand(sZero, {
      type: 'payable.settlement.confirm',
      payload: { id: 'st-zero', prepaymentApplied: 0, deductionAmount: 0, disputeDecisions: [{ disputeId: 'dsp-1', decision: 'adopted', reason: '' }], note: '尝试采纳' },
    }, ctx('财务-林'))).toThrow('原结算金额为 0');

    // 4) payablesFxPositions tolerates malformed allocation.at without throwing
    const sFx = run(state, bill(po1.supplierId, [{ purchaseId: po1.id, amount: 300 }], { invoiceNo: 'FX-AT-1' })).state;
    const bFx = payableBills(sFx, today)[0];
    sFx.payables!.payments.push({ id: 'sp-fx', paymentId: 'p-fx', code: 'PAY-FX', supplierId: po1.supplierId, supplier: po1.supplier, date: today, amount: 100, currency: 'CNY', reference: 'REF-FX', fileIds: [], note: '', createdAt: today + 'T00:00:00.000Z', actor: '财务-林' });
    sFx.payables!.allocations.push({ id: 'al-bad-at', supplierPaymentId: 'sp-fx', billId: bFx.id, amount: 100, currency: 'CNY', at: 'invalid-date', actor: '财务-林' });
    expect(() => payablesFxPositions(sFx, today)).not.toThrow();
    expect(payablesFxPositions(sFx, today).find(p => p.refId === bFx.id)?.amount).toBe(-200);
  });
});

describe('Wave 6 P0-2: 按结算先付 (purpose=settlement) 防 200% 超付、封闭月保护与冲回校验', () => {
  function setupConfirmedSettlement() {
    const { state, po1 } = demo();
    // 给供应商添加银行账户以便提交付款申请
    const sup = state.market.suppliers.find(x => x.id === po1.supplierId)!;
    sup.bankAccounts = [{
      id: 'ba-w6-cny',
      currency: 'CNY',
      accountName: '虚构供应商A',
      bankName: '虚构银行',
      accountNo: '6222000011112222',
      verification: '已回签函核实',
      addedAt: '2026-01-01T00:00:00.000Z',
      addedBy: '财务-林',
      state: 'active',
    }];
    // 找一条该采购合同的未结算实收记录提交结算并跨人确认
    const rec = state.fulfillment.receipts.find(r => r.purchaseId === po1.id && !r.reversed && r.quantity > 0)!;
    const sub = as('采购-陈', state, {
      type: 'payable.settlement.submit',
      payload: { purchaseId: po1.id, receiptIds: [rec.id], final: false, note: '首批验收结算' },
    });
    const stId = String(sub.result.id);
    const conf = as('财务-林', sub.state, {
      type: 'payable.settlement.confirm',
      payload: { id: stId, prepaymentApplied: 0, deductionAmount: 0, note: '核对数量无误' },
    });
    const st = conf.state.payables!.settlements.find(x => x.id === stId)!;
    return { state: conf.state, po1, st };
  }

  it('先批按结算先付后期间开具关联票据吃光额度：register 被 settlementAdvanceRoomMinor 拦截防 200% 超付', () => {
    const { state, po1, st } = setupConfirmedSettlement();
    const half = Math.round(st.amount * 50) / 100;
    const req = as('业务-王', state, {
      type: 'payable.request.submit',
      payload: { purpose: 'settlement', settlementId: st.id, supplierId: po1.supplierId, currency: 'CNY', amount: half, reason: '先付半款不等票' },
    });
    const reqId = String(req.result.id);
    const approved = review(req.state, reqId).state;

    // 期间全额供应商票据到达并挂钩该结算 -> settlementAdvanceRoomMinor 降为 0
    const billed = as('财务-林', approved, {
      type: 'payable.bill.register',
      payload: {
        supplierId: po1.supplierId, invoiceNo: 'VAT-W6-FULL', invoiceDate: '2026-10-12', currency: 'CNY',
        amount: st.amount, taxAmount: 0, taxRate: '13%',
        lines: [{ purchaseId: po1.id, settlementId: st.id, amount: st.amount }],
        due: '2026-11-12', dueBasis: '票到 30 天',
      },
    }).state;
    expect(settlementAdvanceRoomMinor(billed, st.id, reqId)).toBe(0);

    const snapPaymentsLen = billed.payables!.payments.length;
    const snapRootPaymentsLen = billed.payments.length;
    expect(() => as('财务-林', billed, {
      type: 'payable.payment.register',
      payload: { requestId: reqId, date: '2026-10-14', amount: half, reference: 'PAY-W6-OVER-1', allocations: [] },
    })).toThrow(/剩余可按结算先付余额不足/);
    expect(billed.payables!.payments).toHaveLength(snapPaymentsLen);
    expect(billed.payments).toHaveLength(snapRootPaymentsLen);
  });

  it('按结算先付会改变已关账月兄弟票据或导致关联票据已承诺超额时拦截并干净回滚', () => {
    const { state, po1, st } = setupConfirmedSettlement();
    const half = Math.round(st.amount * 50) / 100;
    const otherHalf = Math.round((st.amount - half) * 100) / 100;

    // 1) 登记半额票据（2026-09 识别），并先批一个对剩余半额的按结算先付申请
    let s = as('财务-林', state, {
      type: 'payable.bill.register',
      payload: {
        supplierId: po1.supplierId, invoiceNo: 'VAT-W6-HALF', invoiceDate: '2026-09-20', currency: 'CNY',
        amount: half, taxAmount: 0, taxRate: '13%',
        lines: [{ purchaseId: po1.id, settlementId: st.id, amount: half }],
        due: '2026-10-20', dueBasis: '票到 30 天',
      },
    }, '2026-09-20T02:00:00.000Z').state;
    const halfBill = s.payables!.bills[0];
    const req = as('业务-王', s, {
      type: 'payable.request.submit',
      payload: { purpose: 'settlement', settlementId: st.id, supplierId: po1.supplierId, currency: 'CNY', amount: otherHalf, reason: '剩余未开票部分先付' },
    });
    const reqId = String(req.result.id);
    s = review(req.state, reqId).state;

    // 2a) 若半额票据所在 2026-09 已关账：登记按结算先付会导致该票据先付抵扣变化，必须阻断且不留脏付款记录
    const closedState = structuredClone(s);
    (closedState as any).periodCloses = [{ month: '2026-09', closedAt: '2026-10-01T00:00:00.000Z', actor: '财务-林' }];
    const paymentsBeforeClose = closedState.payables!.payments.length;
    const rootBeforeClose = closedState.payments.length;
    expect(() => as('财务-林', closedState, {
      type: 'payable.payment.register',
      payload: { requestId: reqId, date: '2026-10-14', amount: otherHalf, reference: 'PAY-W6-CLOSED', allocations: [] },
    })).toThrow(/已结账|结账/);
    expect(closedState.payables!.payments).toHaveLength(paymentsBeforeClose);
    expect(closedState.payments).toHaveLength(rootBeforeClose);

    // 2b) 若半额票据未关账但已有全额待付票据申请：登记按结算先付会自动抵扣该票据造成 committed > bill.amount，必须阻断并回滚
    const withBillReq = as('业务-王', s, billRequest(po1.supplierId, [{ billId: halfBill.id, amount: half }])).state;
    const paymentsBeforeOver = withBillReq.payables!.payments.length;
    const rootBeforeOver = withBillReq.payments.length;
    expect(() => as('财务-林', withBillReq, {
      type: 'payable.payment.register',
      payload: { requestId: reqId, date: '2026-10-14', amount: otherHalf, reference: 'PAY-W6-BILLOVER', allocations: [] },
    })).toThrow(/超过票面金额/);
    expect(withBillReq.payables!.payments).toHaveLength(paymentsBeforeOver);
    expect(withBillReq.payments).toHaveLength(rootBeforeOver);
  });

  it('payable.payment.reverse 冲回按结算先付：结算有效且余量足回 approved，否则自动 cancelled', () => {
    const { state, po1, st } = setupConfirmedSettlement();
    const amount = 10000;
    const req = as('业务-王', state, {
      type: 'payable.request.submit',
      payload: { purpose: 'settlement', settlementId: st.id, supplierId: po1.supplierId, currency: 'CNY', amount, reason: '先付部分' },
    });
    const reqId = String(req.result.id);
    const approved = review(req.state, reqId).state;
    const paid = as('财务-林', approved, {
      type: 'payable.payment.register',
      payload: { requestId: reqId, date: '2026-10-14', amount, reference: 'PAY-W6-REV-1', allocations: [] },
    });
    const payId = String(paid.result.id);

    // 场景 A：结算仍 confirmed 且额度足够 -> 冲回后申请回到 approved
    const revOk = as('财务-林', paid.state, {
      type: 'payable.payment.reverse',
      payload: { supplierPaymentId: payId, reason: '银行退票' },
    }).state;
    expect(revOk.payables!.requests.find(r => r.id === reqId)?.state).toBe('approved');

    // 场景 B：重新模拟结算已非 confirmed（例如数据已冲回/失效）-> 冲回后申请自动 cancelled
    const sBroken = structuredClone(paid.state);
    sBroken.payables!.settlements.find(x => x.id === st.id)!.state = 'reversed';
    const revCancelled = as('财务-林', sBroken, {
      type: 'payable.payment.reverse',
      payload: { supplierPaymentId: payId, reason: '结算冲回联动终止' },
    }).state;
    const reqAfter = revCancelled.payables!.requests.find(r => r.id === reqId)!;
    expect(reqAfter.state).toBe('cancelled');
    expect(reqAfter.cancelled?.reason).toContain('不在已确认状态');
  });
});
