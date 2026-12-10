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

  it('splits domestic VAT invoice credit application and correction writeoff into Dr 6001 + Dr 2221.01.02 / Cr 1122 symmetrically and balanced', () => {
    const state = createMistState(ctx, 'empty');
    state.invoices.push({
      id: 'dvi-1',
      code: 'DVI-2026-001',
      orderId: 'o-dom',
      order: 'SO-DOM-1',
      customerId: 'c-dom',
      customer: '华东品牌商',
      due: '2026-11-15',
      issuedAt: '2026-10-05',
      amount: 11300,
      open: 11300,
      currency: 'CNY',
      financeStatus: 'confirmed',
      invoiceKind: 'domestic_vat',
      vatRate: 13,
      taxAmount: 1300,
      vatInvoiceNo: '26310001',
      writeoffs: [
        { id: 'wo-corr-1', kind: 'correction', currency: 'CNY', amount: 2260, reason: '部分红冲退货', at: '2026-10-12T04:00:00Z', actor: '林舒' },
      ],
    } as any);
    state.platform.credits.push({
      id: 'cn-dom',
      code: 'CLM-2026-0099',
      claimId: 'cl-dom',
      orderId: 'o-dom',
      customerId: 'c-dom',
      currency: 'CNY',
      amount: 1130,
      createdAt: '2026-10-10T02:00:00Z',
    } as any);
    state.platform.creditApplications.push({
      id: 'ca-dom',
      creditId: 'cn-dom',
      invoiceId: 'dvi-1',
      amount: 1130,
      at: '2026-10-14T02:00:00Z',
      actor: '林舒',
    } as any);

    const rows = monthlyVouchers(state, '2026-10');
    // 每张凭证借贷严格平衡
    for (const no of new Set(rows.map(l => l.no))) {
      const voucher = rows.filter(l => l.no === no);
      const dr = voucher.reduce((n, l) => n + Math.round((l.debit || 0) * 100), 0);
      const cr = voucher.reduce((n, l) => n + Math.round((l.credit || 0) * 100), 0);
      expect(dr).toBe(cr);
    }

    // 1. 红冲更正 2,260（13%）：借 6001 2,000 + 借 2221.01.02 260 / 贷 1122 2,260
    const corrNo = rows.find(l => l.summary.includes('红冲') || l.summary.includes('开票更正'))!.no;
    const corrLines = rows.filter(l => l.no === corrNo);
    expect(corrLines.map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 2000, null],
      [ACCOUNTS.outputVat[0], 260, null],
      [ACCOUNTS.receivable[0], null, 2260],
    ]);

    // 2. 贷项抵扣 1,130（13%）：借 6001 1,000 + 借 2221.01.02 130 / 贷 1122 1,130
    const creditLines = rows.filter(l => l.source === 'CLM-2026-0099');
    expect(creditLines.map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 1000, null],
      [ACCOUNTS.outputVat[0], 130, null],
      [ACCOUNTS.receivable[0], null, 1130],
    ]);

    // 3. 净发生额与原开票对称：收入净贷方 10000 - 2000 - 1000 = 7000；销项税净贷方 1300 - 260 - 130 = 910；应收净借方 7910
    const netCredit = (account: string) => rows.filter(l => l.account === account).reduce((n, l) => n + (l.credit || 0) - (l.debit || 0), 0);
    expect(netCredit(ACCOUNTS.revenue[0])).toBe(7000);
    expect(netCredit(ACCOUNTS.outputVat[0])).toBe(910);
    expect(netCredit(ACCOUNTS.receivable[0])).toBe(-7910);
  });
});
