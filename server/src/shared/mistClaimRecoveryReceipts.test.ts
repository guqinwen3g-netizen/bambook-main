import { describe, expect, it } from 'vitest';
import { claimRecoveryReceiptUsedMinor, recoveryOtherFulfilledMinor, type ClaimRecoverySettlement } from './mistClaimRecoveryReceipts';
import { MistCommandError, rebateReceiptUsedMinor as pureRebateReceiptUsedMinor, safeSumMinor } from './mistWorkspacePure';

const mkSettlement = (id: string, amount: number, overrides: Partial<ClaimRecoverySettlement> = {}): ClaimRecoverySettlement => ({
  id,
  kind: 'receipt',
  amount,
  currency: 'CNY',
  date: '2026-10-15',
  reference: `REF-${id}`,
  receiptId: 'r-1',
  receiptCode: 'R-1',
  at: '2026-10-15T00:00:00.000Z',
  by: '财务',
  byId: 'u-fin',
  ...overrides,
});

describe('safeSumMinor and BigInt recovery/rebate receipt accumulators', () => {
  it('sums valid minor integers accurately and rejects invalid or overflowing totals with DATA_INVALID', () => {
    expect(safeSumMinor([])).toBe(0);
    expect(safeSumMinor([100, 250, 50])).toBe(400);
    expect(safeSumMinor([Number.MAX_SAFE_INTEGER])).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => safeSumMinor([Number.MAX_SAFE_INTEGER, 1])).toThrow(MistCommandError);
    expect(() => safeSumMinor([Number.MAX_SAFE_INTEGER, 1])).toThrow(/超出安全整数范围/);
    expect(() => safeSumMinor([-1])).toThrow(/无效/);
    expect(() => safeSumMinor([1.5])).toThrow(/无效/);
    expect(() => safeSumMinor([Number.NaN])).toThrow(/无效/);
  });

  it('computes recoveryOtherFulfilledMinor accurately and fails closed above MAX_SAFE_INTEGER', () => {
    expect(recoveryOtherFulfilledMinor({ id: 'rec-1' })).toBe(0);
    expect(recoveryOtherFulfilledMinor({
      id: 'rec-1',
      settlements: [
        mkSettlement('s1', 120.34),
        mkSettlement('s2', 79.66, { kind: 'noncash' }),
        mkSettlement('s3', 999, { reversed: { at: '2026-10-16T00:00:00.000Z', by: '财务', byId: 'u-fin', reason: '冲回' } }),
      ],
    })).toBe(20000);

    const hugeRows = Array.from({ length: 91 }, (_, i) => mkSettlement(`ov-${i}`, 999999999999));
    expect(() => recoveryOtherFulfilledMinor({ id: 'rec-ov', settlements: hugeRows })).toThrow(MistCommandError);
    try {
      recoveryOtherFulfilledMinor({ id: 'rec-ov', settlements: hugeRows });
    } catch (err) {
      expect((err as MistCommandError).code).toBe('DATA_INVALID');
    }
  });

  it('computes claimRecoveryReceiptUsedMinor accurately and fails closed above MAX_SAFE_INTEGER', () => {
    const root = (settlements: ClaimRecoverySettlement[]) => ({
      platform: {
        claims: [{ id: 'c1', coordination: { recoveries: [{ id: 'rec-1', settlements }] } }],
      },
    }) as any;

    expect(claimRecoveryReceiptUsedMinor(root([
      mkSettlement('s1', 300.25, { receiptId: 'r-target' }),
      mkSettlement('s2', 199.75, { receiptId: 'r-target' }),
      mkSettlement('s3', 500, { receiptId: 'r-other' }),
      mkSettlement('s4', 500, { receiptId: 'r-target', kind: 'noncash' }),
      mkSettlement('s5', 500, { receiptId: 'r-target', reversed: { at: '2026-10-16T00:00:00.000Z', by: '财务', byId: 'u-fin', reason: '冲回' } }),
    ]), 'r-target')).toBe(50000);

    const hugeRows = Array.from({ length: 91 }, (_, i) => mkSettlement(`ov-${i}`, 999999999999, { receiptId: 'r-target' }));
    expect(() => claimRecoveryReceiptUsedMinor(root(hugeRows), 'r-target')).toThrow(MistCommandError);
    try {
      claimRecoveryReceiptUsedMinor(root(hugeRows), 'r-target');
    } catch (err) {
      expect((err as MistCommandError).code).toBe('DATA_INVALID');
    }
  });

  it('guards mistWorkspacePure.rebateReceiptUsedMinor against safe-integer overflow', () => {
    const mkRoot = (amounts: number[]) => ({
      exportRebate: {
        claims: [{
          receipts: amounts.map((amount, i) => ({ id: `e-${i}`, receiptId: 'r-tax', amount })),
        }],
      },
    }) as any;

    expect(pureRebateReceiptUsedMinor(mkRoot([100.1, 200.2]), 'r-tax')).toBe(30030);
    expect(() => pureRebateReceiptUsedMinor(mkRoot(Array.from({ length: 91 }, () => 999999999999)), 'r-tax')).toThrow(MistCommandError);
  });
});
