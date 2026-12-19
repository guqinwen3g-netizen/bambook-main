import { describe, expect, it } from 'vitest';
import { monthlyFinanceSummary } from './mistFinanceReports';

describe('monthly finance summary', () => {
  it('nets receipts and payments per month and currency, with rebate, FX and expenses beside them', () => {
    const s = {
      receipts: [{ date: '2026-10-03', currency: 'USD', amount: 1000 }, { date: '2026-11-02', currency: 'USD', amount: 50 }, { date: '2026-10-08', currency: 'CNY', amount: 26000 }],
      payments: [{ date: '2026-10-05', currency: 'USD', amount: 300 }, { date: '2026-10-06', currency: 'USD', amount: -100 }],
      exportRebate: { rates: [], claims: [{ receipts: [{ date: '2026-10-08', amount: 26000 }, { date: '2026-10-09', amount: 1, reversed: {} }] }] },
      fxRevaluations: [{ monthEnd: '2026-10-31', total: -120.5 }, { monthEnd: '2026-10-31', total: 999, voided: {} }],
      orderCosts: { expenses: [{ date: '2026-10-10', currency: 'CNY', amount: 800 }, { date: '2026-10-11', currency: 'CNY', amount: 5, voided: {} }] },
    } as never;
    expect(monthlyFinanceSummary(s, '2026-10-01', '2026-10-31')).toEqual([
      { month: '2026-10', currency: 'CNY', cashIn: 26000, cashOut: 0, net: 26000, rebate: 26000, fx: -120.5, expense: 800 },
      { month: '2026-10', currency: 'USD', cashIn: 1000, cashOut: 200, net: 800, rebate: 0, fx: 0, expense: 0 },
    ]);
  });

  it('reports active FX settlement transfers separately without changing cashIn/cashOut/net', () => {
    const s = {
      receipts: [{ date: '2026-10-03', currency: 'USD', amount: 10000 }],
      payments: [],
      fxRecords: [
        { kind: 'settlement', date: '2026-10-12', currency: 'USD', amount: 4000, localCurrency: 'CNY', localAmount: 28400 },
        { kind: 'settlement', date: '2026-10-15', currency: 'USD', amount: 1000, localCurrency: 'CNY', localAmount: 7100, reversed: { at: '2026-10-16', actor: '林舒', reason: '错录' } },
        { kind: 'lock', date: '2026-10-10', currency: 'USD', amount: 5000, localCurrency: 'CNY', localAmount: 35500 },
      ],
    } as never;
    expect(monthlyFinanceSummary(s, '2026-10-01', '2026-10-31')).toEqual([
      { month: '2026-10', currency: 'CNY', cashIn: 0, cashOut: 0, net: 0, fxTransferIn: 28400, rebate: 0, fx: 0, expense: 0 },
      { month: '2026-10', currency: 'USD', cashIn: 10000, cashOut: 0, net: 10000, fxTransferOut: 4000, rebate: 0, fx: 0, expense: 0 },
    ]);
  });

  it('accumulates in integer minor units without 1-cent drift on 1.005, 35.855, and 0.1+0.2', () => {
    const s = {
      receipts: [
        { date: '2026-10-01', currency: 'USD', amount: 1.005 },
        { date: '2026-10-02', currency: 'USD', amount: 35.855 },
        { date: '2026-10-03', currency: 'USD', amount: 0.1 },
        { date: '2026-10-04', currency: 'USD', amount: 0.2 },
      ],
      payments: [
        { date: '2026-10-05', currency: 'USD', amount: 1.005 },
        { date: '2026-10-06', currency: 'USD', amount: -1.005 },
        { date: '2026-10-07', currency: 'USD', amount: 0.1 },
        { date: '2026-10-08', currency: 'USD', amount: 0.2 },
      ],
      exportRebate: {
        rates: [],
        claims: [{
          receipts: [
            { date: '2026-10-08', amount: 1.005 },
            { date: '2026-10-09', amount: 35.855 },
          ],
        }],
      },
      fxRevaluations: [
        { monthEnd: '2026-10-31', total: -35.855 },
        { monthEnd: '2026-10-31', total: 35.855 },
      ],
      orderCosts: {
        expenses: [
          { date: '2026-10-10', currency: 'USD', amount: 0.1 },
          { date: '2026-10-11', currency: 'USD', amount: 0.2 },
          { date: '2026-10-12', currency: 'USD', amount: 1.005 },
        ],
      },
    } as never;
    const rows = monthlyFinanceSummary(s, '2026-10-01', '2026-10-31');
    expect(rows).toEqual([
      { month: '2026-10', currency: 'CNY', cashIn: 0, cashOut: 0, net: 0, rebate: 36.87, fx: 0, expense: 0 },
      { month: '2026-10', currency: 'USD', cashIn: 37.17, cashOut: 0.3, net: 36.87, rebate: 0, fx: 0, expense: 1.31 },
    ]);
  });

  it('W73-Fix-D: throws DATA_INVALID when toMinor or monthly sums exceed Number.MAX_SAFE_INTEGER cents', () => {
    const hugeSingle = {
      receipts: [{ date: '2026-10-01', currency: 'USD', amount: 1e20 }],
      payments: [],
    } as never;
    expect(() => monthlyFinanceSummary(hugeSingle, '2026-10-01', '2026-10-31')).toThrow('超出安全整数范围');

    const hugeSum = {
      receipts: [
        { date: '2026-10-01', currency: 'USD', amount: 90_000_000_000_000 },
        { date: '2026-10-02', currency: 'USD', amount: 10_000_000_000_000 },
      ],
      payments: [],
    } as never;
    expect(() => monthlyFinanceSummary(hugeSum, '2026-10-01', '2026-10-31')).toThrow('超出安全整数范围');
  });

  it('W92-S10: throws DATA_INVALID on NaN/Infinity amounts while skipping null/undefined/0', () => {
    const empty = {
      receipts: [
        { date: '2026-10-01', currency: 'USD', amount: 0 },
        { date: '2026-10-02', currency: 'USD', amount: undefined },
        { date: '2026-10-03', currency: 'USD', amount: null },
      ],
      payments: [],
    } as never;
    expect(monthlyFinanceSummary(empty, '2026-10-01', '2026-10-31')).toEqual([]);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const s = { receipts: [{ date: '2026-10-01', currency: 'USD', amount: bad }], payments: [] } as never;
      expect(() => monthlyFinanceSummary(s, '2026-10-01', '2026-10-31')).toThrow('财务报表金额无效');
    }
  });
});
