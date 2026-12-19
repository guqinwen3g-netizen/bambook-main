import { describe, expect, it } from 'vitest';
import { openReturnCharges } from './mistReturnCharges';
import type { MistState } from './mistWorkspace';

const stateWithReturns = (returns: any[]): MistState => ({
  payables: { settlements: [] },
  fulfillment: {
    receipts: [{ id: 'rc-1', purchaseId: 'po-1', reversed: false, returns }],
  },
} as unknown as MistState);

describe('mistReturnCharges W73-Fix-E hardening', () => {
  it('computes deduction + supplier-borne freight with BigInt minor units without float drift', () => {
    const charges = openReturnCharges(stateWithReturns([
      { id: 'ret-1', returnNo: 'RT-1', quantity: 2, deduction: 0.2, freight: 0.1, freightBy: 'supplier' },
      { id: 'ret-2', returnNo: 'RT-2', quantity: 1, deduction: 0, freight: 99, freightBy: 'us' },
      { id: 'ret-3', returnNo: 'RT-3', quantity: 1, deduction: 19.99, freight: 0.01, freightBy: 'supplier' },
    ]), 'po-1');
    expect(charges).toEqual([
      { id: 'ret-1', receiptId: 'rc-1', amount: 0.3, description: '退货 RT-1 2：扣款 0.2 + 运费 0.1' },
      { id: 'ret-3', receiptId: 'rc-1', amount: 20, description: '退货 RT-3 1：扣款 19.99 + 运费 0.01' },
    ]);
  });

  it('rejects negative, non-finite, or >2-decimal deduction and supplier freight', () => {
    expect(() => openReturnCharges(stateWithReturns([
      { id: 'ret-neg-ded', quantity: 1, deduction: -10, freight: 50, freightBy: 'supplier' },
    ]), 'po-1')).toThrow(/退货扣款/);
    expect(() => openReturnCharges(stateWithReturns([
      { id: 'ret-neg-fr', quantity: 1, deduction: 50, freight: -10, freightBy: 'supplier' },
    ]), 'po-1')).toThrow(/供应商承担退货运费/);
    expect(() => openReturnCharges(stateWithReturns([
      { id: 'ret-nan', quantity: 1, deduction: Number.NaN },
    ]), 'po-1')).toThrow(/退货扣款/);
    expect(() => openReturnCharges(stateWithReturns([
      { id: 'ret-inf', quantity: 1, freight: Number.POSITIVE_INFINITY, freightBy: 'supplier' },
    ]), 'po-1')).toThrow(/供应商承担退货运费/);
    expect(() => openReturnCharges(stateWithReturns([
      { id: 'ret-3dec', quantity: 1, deduction: 1.234 },
    ]), 'po-1')).toThrow(/两位小数/);
  });

  it('ignores freight when freightBy is not supplier', () => {
    const charges = openReturnCharges(stateWithReturns([
      { id: 'ret-us', quantity: 1, deduction: 5, freight: -1, freightBy: 'us' },
    ]), 'po-1');
    expect(charges.map(c => c.amount)).toEqual([5]);
  });
});
