import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistContext, type MistState } from './mistWorkspace';
import { payablesAging, paymentOutlook, supplierStatement } from './mistPayableViews';

let n = 0;
const ctx = (): MistContext => ({ id: () => `pv-${++n}`, now: '2026-10-14T02:00:00.000Z', actorName: '财务-林', actorId: '财务-林' }) as MistContext;
const bill = (supplierId: string, purchaseId: string, amount: number, invoiceNo: string, invoiceDate: string, due: string) => ({ type: 'payable.bill.register', payload: { supplierId, invoiceNo, invoiceDate, currency: 'CNY', amount, taxAmount: 0, taxRate: '13%', lines: [{ purchaseId, amount }], due, dueBasis: '合同' } });
function setup() {
  let state = createMistState(ctx(), 'demo'); state.payables!.bills = [];
  const po = state.fulfillment.purchases[0]!; // 华盛毛纺 2400 米 × 46.5 = 111600 CNY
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
    const po = state.fulfillment.purchases[0]!; // 华盛毛纺 2400 米 × 46.5 = 111600 CNY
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

  it('computes statement, aging, and outlook in integer minor units without 1-cent drift on 1.005, 35.855, and 0.1+0.2', () => {
    const state = {
      fulfillment: {
        purchases: [
          { id: 'po-1', code: 'PO-1', supplierId: 'sup-1', supplier: '测试织造厂', currency: 'USD', quantity: 100, price: 1 },
        ],
      },
      payables: {
        bills: [
          { id: 'b-open', code: 'AP-0', supplierId: 'sup-1', supplier: '测试织造厂', invoiceNo: 'INV-0', invoiceDate: '2026-09-15', due: '2026-09-20', currency: 'USD', amount: 1.005, state: 'open', lines: [{ purchaseId: 'po-1', amount: 1.005 }] },
          { id: 'b-1', code: 'AP-1', supplierId: 'sup-1', supplier: '测试织造厂', invoiceNo: 'INV-1', invoiceDate: '2026-10-02', due: '2026-10-20', currency: 'USD', amount: 35.855, state: 'open', lines: [{ purchaseId: 'po-1', amount: 35.855 }] },
          { id: 'b-2', code: 'AP-2', supplierId: 'sup-1', supplier: '测试织造厂', invoiceNo: 'INV-2', invoiceDate: '2026-10-03', due: '2026-10-20', currency: 'USD', amount: 0.1, state: 'open', lines: [{ purchaseId: 'po-1', amount: 0.1 }] },
          { id: 'b-3', code: 'AP-3', supplierId: 'sup-1', supplier: '测试织造厂', invoiceNo: 'INV-3', invoiceDate: '2026-10-04', due: '2026-10-20', currency: 'USD', amount: 0.2, state: 'open', lines: [{ purchaseId: 'po-1', amount: 0.2 }] },
        ],
        payments: [
          { id: 'p-1', code: 'PAY-1', supplierId: 'sup-1', supplier: '测试织造厂', currency: 'USD', amount: 0.1, date: '2026-10-05', reference: 'R1' },
          { id: 'p-2', code: 'PAY-2', supplierId: 'sup-1', supplier: '测试织造厂', currency: 'USD', amount: 0.2, date: '2026-10-06', reference: 'R2' },
        ],
        allocations: [],
        plans: [
          { id: 'pl-1', code: 'PL-1', purchaseId: 'po-1', purchaseCode: 'PO-1', supplierId: 'sup-1', supplier: '测试织造厂', currency: 'USD', amount: 35.855, due: '2026-10-18', state: 'active', stage: 'prepayment' },
        ],
        requests: [],
        reversals: [],
        settlements: [],
        deductions: [
          { id: 'd-1', code: 'DED-1', supplierId: 'sup-1', currency: 'USD', amount: 1.005, at: '2026-10-07T00:00:00Z', reference: 'D1' },
        ],
      },
    } as unknown as MistState;

    const [usd] = supplierStatement(state, 'sup-1', '2026-10-01', '2026-10-31');
    expect(usd.opening).toBe(1.01);
    expect(usd.closing).toBe(35.86);
    expect(usd.lines.map(l => l.balance)).toEqual([36.87, 36.97, 37.17, 37.07, 36.87, 35.86]);

    // Aging with 2-decimal open bills (0.1 + 0.2 + 0.1 + 0.2 = 0.6 exact)
    const agingState = {
      payables: {
        bills: [
          { id: 'a-1', code: 'A1', supplierId: 'sup-1', supplier: '测试织造厂', invoiceNo: 'I1', invoiceDate: '2026-10-01', due: '2026-10-20', currency: 'USD', amount: 0.1, state: 'open', lines: [] },
          { id: 'a-2', code: 'A2', supplierId: 'sup-1', supplier: '测试织造厂', invoiceNo: 'I2', invoiceDate: '2026-10-02', due: '2026-10-20', currency: 'USD', amount: 0.2, state: 'open', lines: [] },
          { id: 'a-3', code: 'A3', supplierId: 'sup-1', supplier: '测试织造厂', invoiceNo: 'I3', invoiceDate: '2026-09-01', due: '2026-09-20', currency: 'USD', amount: 0.1, state: 'open', lines: [] },
          { id: 'a-4', code: 'A4', supplierId: 'sup-1', supplier: '测试织造厂', invoiceNo: 'I4', invoiceDate: '2026-09-02', due: '2026-09-20', currency: 'USD', amount: 0.2, state: 'open', lines: [] },
        ],
        payments: [], allocations: [], plans: [], requests: [], reversals: [], settlements: [], deductions: [],
      },
    } as unknown as MistState;
    const [aging] = payablesAging(agingState, '2026-10-14');
    expect(aging.buckets.current).toBe(0.3);
    expect(aging.buckets['1-30']).toBe(0.3);
    expect(aging.total).toBe(0.6);

    // Outlook plan remaining with 35.855 (no 1-cent drop) and prebuilt purchaseFullyPaid cache across multiple plans
    const outlookItems = paymentOutlook(
      {
        fulfillment: {
          purchases: [
            { id: 'po-open', code: 'PO-O', supplierId: 'sup-1', supplier: '测试织造厂', currency: 'USD', quantity: 100, price: 1 },
            { id: 'po-closed', code: 'PO-C', supplierId: 'sup-1', supplier: '测试织造厂', currency: 'USD', quantity: 100, price: 1 },
          ],
        },
        payables: {
          bills: [
            { id: 'b-closed', code: 'BC-1', supplierId: 'sup-1', supplier: '测试织造厂', invoiceNo: 'IC-1', invoiceDate: '2026-10-01', due: '2026-10-10', currency: 'USD', amount: 80, state: 'open', lines: [{ purchaseId: 'po-closed', amount: 80 }] },
          ],
          payments: [
            { id: 'p-closed', code: 'PC-1', supplierId: 'sup-1', supplier: '测试织造厂', currency: 'USD', amount: 80, date: '2026-10-11' },
            { id: 'p-plan', code: 'PP-1', supplierId: 'sup-1', supplier: '测试织造厂', currency: 'USD', amount: 0.2, date: '2026-10-11', planId: 'pl-open-1' },
          ],
          allocations: [
            { id: 'al-closed', supplierPaymentId: 'p-closed', billId: 'b-closed', amount: 80, currency: 'USD', at: '2026-10-11T00:00:00Z' },
          ],
          plans: [
            { id: 'pl-open-1', code: 'PL-O1', purchaseId: 'po-open', purchaseCode: 'PO-O', supplierId: 'sup-1', supplier: '测试织造厂', currency: 'USD', amount: 0.3, due: '2026-10-18', state: 'active', stage: 'prepayment' },
            { id: 'pl-closed-1', code: 'PL-C1', purchaseId: 'po-closed', purchaseCode: 'PO-C', supplierId: 'sup-1', supplier: '测试织造厂', currency: 'USD', amount: 20, due: '2026-10-18', state: 'active', stage: 'final' },
            { id: 'pl-closed-2', code: 'PL-C2', purchaseId: 'po-closed', purchaseCode: 'PO-C', supplierId: 'sup-1', supplier: '测试织造厂', currency: 'USD', amount: 10, due: '2026-10-25', state: 'active', stage: 'final' },
          ],
          requests: [],
          reversals: [],
          settlements: [
            { id: 'st-1', purchaseId: 'po-closed', state: 'confirmed', final: true, amount: 90, confirmation: { deductionAmount: 5, prepaymentApplied: 5 } },
          ],
          deductions: [],
        },
      } as unknown as MistState,
      '2026-10-14',
      4,
    ).flatMap(w => w.items);
    expect(outlookItems).toEqual([
      expect.objectContaining({ kind: 'plan', ref: 'PL-O1 · PO-O', amount: 0.1 }),
    ]);
  });
});
