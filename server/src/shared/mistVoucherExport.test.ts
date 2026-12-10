import { describe, expect, it } from 'vitest';
import { createMistState } from './mistWorkspace';
import { ACCOUNTS, monthlyVouchers } from './mistVoucherExport';

const ctx = { id: () => 'v-test', now: '2026-10-15T04:00:00Z', actorId: 'fin', actorName: '林舒' };

describe('monthlyVouchers credit refund reversal accounting (P1-4)', () => {
  it('posts credit refund reversal via reversalOf as Dr 1002 / Cr 6001 instead of 2202应付账款', () => {
    const state = createMistState(ctx, 'empty');
    state.platform.credits.push({
      id: 'cn-1',
      code: 'CLM-2026-0001',
      claimId: 'cl-1',
      orderId: 'o1',
      customerId: 'c1',
      currency: 'CNY',
      amount: 500,
      createdAt: '2026-10-10T02:00:00Z',
    } as any);
    state.platform.creditApplications.push({
      id: 'ca-refund',
      creditId: 'cn-1',
      paymentId: 'pay-cn-1',
      amount: 500,
      at: '2026-10-12T02:00:00Z',
      actor: '林舒',
    } as any);
    state.payments.push(
      { id: 'pay-cn-1', code: 'PV-2026-0001', date: '2026-10-12', payee: '客户甲', amount: 500, currency: 'CNY', ref: 'CLM-2026-0001 · 退款水单' },
      { id: 'pay-cn-rev', code: 'PAY-261013-01', date: '2026-10-13', payee: '客户甲', amount: -500, currency: 'CNY', ref: '冲回 PV-2026-0001 · 银行退票', origin: 'finance', reversalOf: 'pay-cn-1' },
    );

    const rows = monthlyVouchers(state, '2026-10');
    const orig = rows.filter(l => l.source === 'PV-2026-0001');
    const rev = rows.filter(l => l.source === 'PAY-261013-01');

    expect(orig.map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 500, null],
      [ACCOUNTS.bank[0], null, 500],
    ]);
    expect(rev.map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.bank[0], 500, null],
      [ACCOUNTS.revenue[0], null, 500],
    ]);
    expect(rev.every(l => l.summary.startsWith('贷项退款 '))).toBe(true);
    expect(rows.some(l => l.account === ACCOUNTS.payable[0])).toBe(false);
    // 原退款与冲回在 1002 与 6001 上完全对冲归零
    const net = (account: string) => rows.filter(l => l.account === account).reduce((sum, l) => sum + (l.debit || 0) - (l.credit || 0), 0);
    expect(net(ACCOUNTS.bank[0])).toBe(0);
    expect(net(ACCOUNTS.revenue[0])).toBe(0);
  });

  it('also recognizes legacy credit refund reversals without reversalOf via ref prefix ^冲回 (\\S+)', () => {
    const state = createMistState(ctx, 'empty');
    state.platform.creditApplications.push({
      id: 'ca-legacy',
      creditId: 'cn-legacy',
      paymentId: 'pay-legacy-1',
      amount: 300,
      at: '2026-10-10T02:00:00Z',
      actor: '林舒',
    } as any);
    state.payments.push(
      { id: 'pay-legacy-1', code: 'PV-2026-0009', date: '2026-10-10', payee: '客户乙', amount: 300, currency: 'CNY', ref: '旧贷项退款' },
      { id: 'pay-legacy-rev', code: 'PAY-261011-01', date: '2026-10-11', payee: '客户乙', amount: -300, currency: 'CNY', ref: '冲回 PV-2026-0009 · 退票重付' },
    );

    const rows = monthlyVouchers(state, '2026-10');
    const rev = rows.filter(l => l.source === 'PAY-261011-01');
    expect(rev.map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.bank[0], 300, null],
      [ACCOUNTS.revenue[0], null, 300],
    ]);
    expect(rows.some(l => l.account === ACCOUNTS.payable[0])).toBe(false);
  });
});
