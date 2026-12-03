import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistContext, type MistState } from './mistWorkspace';
import { payablesAging, paymentOutlook, supplierStatement } from './mistPayableViews';

let n = 0;
const ctx = (): MistContext => ({ id: () => `pv-${++n}`, now: '2026-10-14T02:00:00.000Z', actorName: '财务-林', actorId: '财务-林' }) as MistContext;
const bill = (supplierId: string, purchaseId: string, amount: number, invoiceNo: string, invoiceDate: string, due: string) => ({ type: 'payable.bill.register', payload: { supplierId, invoiceNo, invoiceDate, currency: 'CNY', amount, taxAmount: 0, taxRate: '13%', lines: [{ purchaseId, amount }], due, dueBasis: '合同' } });
function setup() {
  let state = createMistState(ctx(), 'demo'); state.payables!.bills = [];
  const po = state.fulfillment.purchases.find(p => p.code === 'PO-2026-00001')!;
  state = applyMistCommand(state, bill(po.supplierId, po.id, 30000, 'V-1', '2026-07-01', '2026-08-01') as never, ctx()).state;
  state = applyMistCommand(state, bill(po.supplierId, po.id, 20000, 'V-2', '2026-10-10', '2026-10-20') as never, ctx()).state;
  return { state: state as MistState, po };
}

describe('payables views', () => {
  it('supplier statement carries an opening balance and a running balance per currency', () => {
    const { state, po } = setup();
    const [cny] = supplierStatement(state, po.supplierId, '2026-10-01', '2026-10-14');
    expect(cny).toMatchObject({ currency: 'CNY', opening: 30000, closing: 50000 });
    expect(cny.lines).toEqual([expect.objectContaining({ kind: 'bill', credit: 20000, balance: 50000 })]);
  });
  it('payment outlook puts overdue bills in the first week and upcoming ones in their week', () => {
    const { state } = setup();
    const weeks = paymentOutlook(state, '2026-10-14', 4);
    expect(weeks[0].start).toBe('2026-10-12');
    expect(weeks[0].items).toEqual([expect.objectContaining({ amount: 30000, overdue: true })]);
    expect(weeks[1].items).toEqual([expect.objectContaining({ amount: 20000, overdue: false })]);
  });
  it('payables aging buckets open balances by days past due', () => {
    const { state } = setup();
    const [row] = payablesAging(state, '2026-10-14');
    expect(row.buckets).toMatchObject({ current: 20000, '61-90': 30000 });
    expect(row.total).toBe(50000);
    const later = payablesAging(state, '2026-10-25')[0];
    expect(later.buckets['1-30']).toBe(20000);
  });
  it('excludes unlinked payment plans from payment outlook once the contract is fully invoiced and paid', () => {
    let state = createMistState(ctx(), 'demo'); state.payables!.bills = []; state.payables!.plans = [];
    const po = state.fulfillment.purchases.find(p => p.code === 'PO-2026-00001')!;
    const rcpt = state.fulfillment.receipts.find(r => r.purchaseId === po.id);
    if (rcpt) rcpt.quantity = po.quantity;
    const fullAmount = Math.round(po.quantity * po.price * 100) / 100;
    state = applyMistCommand(state, { type: 'payable.plan.register', payload: { purchaseId: po.id, stage: 'final', amount: 10000, trigger: '发货后', basis: '合同', due: '2026-10-01' } } as never, ctx()).state;
    expect(paymentOutlook(state as MistState, '2026-10-14', 4)[0].items.some(i => i.kind === 'plan')).toBe(true);
    state = applyMistCommand(state, bill(po.supplierId, po.id, fullAmount, 'V-FULL', '2026-10-01', '2026-10-10') as never, ctx()).state;
    const regBill = state.payables!.bills[0];
    state.payables!.payments.push({ id: 'pay-full', code: 'PAY-FULL', supplierId: po.supplierId, supplier: po.supplier, currency: po.currency, amount: fullAmount, date: '2026-10-12', reference: 'REF-1', actor: '财务-林', createdAt: '2026-10-12T00:00:00Z', fileIds: [] } as never);
    state.payables!.allocations.push({ id: 'alloc-full', supplierPaymentId: 'pay-full', billId: regBill.id, amount: fullAmount, currency: po.currency, at: '2026-10-12T00:00:00Z', actor: '财务-林' } as never);
    expect(paymentOutlook(state as MistState, '2026-10-14', 4).flatMap(w => w.items)).toEqual([]);
  });
});
