import { describe, expect, it } from 'vitest';
import { createMistState } from './mistWorkspace';
import { ACCOUNTS, monthlyVouchers, voucherRow } from './mistVoucherExport';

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

  it('does NOT switch account on free-text ref prefix ^冲回 (\\S+) when reversalOf is absent', () => {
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
      [ACCOUNTS.payable[0], null, 300],
    ]);
    expect(rev.some(l => l.account === ACCOUNTS.revenue[0] || l.account === ACCOUNTS.outputVat[0])).toBe(false);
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

describe('monthlyVouchers BigInt FX precision & O(1) invoice lookup (Wave 14 Track B)', () => {
  it('converts foreign pair() amounts with exact BigInt fxCnyMinor (5.10*7.15=36.47, 45*7.245=326.03) and keeps every voucher balanced', () => {
    const state = createMistState(ctx, 'empty');
    state.fxPeriodRates = [
      { id: 'fx-usd', code: 'FXM-2026-0001', month: '2026-10', currency: 'USD', rate: '7.15', source: '央行中间价', createdAt: ctx.now, actor: '林舒' },
      { id: 'fx-eur', code: 'FXM-2026-0002', month: '2026-10', currency: 'EUR', rate: '7.245', source: '央行中间价', createdAt: ctx.now, actor: '林舒' },
    ];
    state.invoices.push(
      {
        id: 'inv-usd', code: 'INV-USD-1', orderId: 'o-usd', order: 'SO-USD', customerId: 'c1', customer: '海外客户A',
        due: '2026-11-10', issuedAt: '2026-10-08', amount: 5.10, open: 0, currency: 'USD', financeStatus: 'confirmed',
      } as any,
      {
        id: 'inv-eur', code: 'INV-EUR-1', orderId: 'o-eur', order: 'SO-EUR', customerId: 'c2', customer: '海外客户B',
        due: '2026-11-10', issuedAt: '2026-10-09', amount: 45, open: 45, currency: 'EUR', financeStatus: 'confirmed',
      } as any,
      {
        id: 'inv-gbp', code: 'INV-GBP-1', orderId: 'o-gbp', order: 'SO-GBP', customerId: 'c3', customer: '无汇率客户',
        due: '2026-11-10', issuedAt: '2026-10-10', amount: 100, open: 100, currency: 'GBP', financeStatus: 'confirmed',
      } as any,
    );
    state.receipts.push(
      { id: 'rcpt-usd', code: 'RV-USD-1', date: '2026-10-11', payer: '海外客户A', amount: 5.10, currency: 'USD' } as any,
      { id: 'rcpt-eur', code: 'RV-EUR-1', date: '2026-10-12', payer: '海外客户B', amount: 45, currency: 'EUR' } as any,
    );
    state.allocations.push(
      { id: 'alloc-usd', receiptId: 'rcpt-usd', invoiceId: 'inv-usd', amount: 5.10, currency: 'USD', at: '2026-10-11T04:00:00Z' } as any,
    );
    state.financeReversals = [
      {
        id: 'rev-eur', kind: 'allocation', targetId: 'alloc-eur', at: '2026-10-13T04:00:00Z', actor: '林舒', reason: '核销冲回测试',
        allocation: { id: 'alloc-eur', receiptId: 'rcpt-eur', invoiceId: 'inv-eur', amount: 45, currency: 'EUR', at: '2026-10-12T04:00:00Z' },
      } as any,
    ];

    const rows = monthlyVouchers(state, '2026-10');

    // 每张凭证借贷严格平衡
    for (const no of new Set(rows.map(l => l.no))) {
      const voucher = rows.filter(l => l.no === no);
      const hasNull = voucher.some(l => l.debit === null && l.credit === null);
      if (hasNull) {
        expect(voucher.every(l => l.debit === null && l.credit === null)).toBe(true);
        continue;
      }
      const dr = voucher.reduce((n, l) => n + Math.round((l.debit || 0) * 100), 0);
      const cr = voucher.reduce((n, l) => n + Math.round((l.credit || 0) * 100), 0);
      expect(dr).toBe(cr);
    }

    // 1) 5.10 USD * 7.15 => 精确 36.47（非 IEEE-754 浮点 36.46）
    const usdInvoice = rows.filter(l => l.source === 'INV-USD-1');
    expect(usdInvoice.map(l => [l.account, l.rate, l.debit, l.credit])).toEqual([
      [ACCOUNTS.receivable[0], 7.15, 36.47, null],
      [ACCOUNTS.revenue[0], 7.15, null, 36.47],
    ]);

    // 2) 45 EUR * 7.245 => 精确 326.03（非 IEEE-754 浮点 326.02）
    const eurInvoice = rows.filter(l => l.source === 'INV-EUR-1');
    expect(eurInvoice.map(l => [l.account, l.rate, l.debit, l.credit])).toEqual([
      [ACCOUNTS.receivable[0], 7.245, 326.03, null],
      [ACCOUNTS.revenue[0], 7.245, null, 326.03],
    ]);

    // 3) 核销与冲回核销经 invoicesById O(1) 映射正常产出且折算精确一致
    const usdAlloc = rows.filter(l => l.source === 'RV-USD-1/INV-USD-1');
    expect(usdAlloc.map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.advance[0], 36.47, null],
      [ACCOUNTS.receivable[0], null, 36.47],
    ]);
    const eurAlloc = rows.filter(l => l.source === 'RV-EUR-1/INV-EUR-1');
    expect(eurAlloc.map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.advance[0], 326.03, null],
      [ACCOUNTS.receivable[0], null, 326.03],
    ]);
    const eurReversal = rows.filter(l => l.source === 'rev-eur');
    expect(eurReversal.map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.receivable[0], 326.03, null],
      [ACCOUNTS.advance[0], null, 326.03],
    ]);

    // 4) 无当月汇率时 rate/debit/credit 均保持 null，不产出单边或不精确折算
    const gbpInvoice = rows.filter(l => l.source === 'INV-GBP-1');
    expect(gbpInvoice.map(l => [l.account, l.rate, l.debit, l.credit])).toEqual([
      [ACCOUNTS.receivable[0], null, null, null],
      [ACCOUNTS.revenue[0], null, null, null],
    ]);
  });

  it('matches exchange() BigInt conversion identically without 1-cent rounding drift', () => {
    const state = createMistState(ctx, 'empty');
    state.fxPeriodRates = [
      { id: 'fx-usd', code: 'FXM-2026-0001', month: '2026-10', currency: 'USD', rate: '7.15', source: '央行中间价', createdAt: ctx.now, actor: '林舒' },
    ];
    state.invoices.push({
      id: 'inv-x', code: 'INV-X', orderId: 'o1', order: 'SO-1', customerId: 'c1', customer: '客户',
      due: '2026-11-10', issuedAt: '2026-10-08', amount: 5.10, open: 0, currency: 'USD', financeStatus: 'confirmed',
    } as any);
    state.receipts.push({
      id: 'rcpt-cny', code: 'RV-CNY', date: '2026-10-11', payer: '客户', amount: 36.47, currency: 'CNY',
    } as any);
    state.allocations.push({
      id: 'alloc-x', receiptId: 'rcpt-cny', invoiceId: 'inv-x',
      amount: 5.10, currency: 'USD', receiptAmount: 36.47, receiptCurrency: 'CNY', at: '2026-10-11T04:00:00Z',
    } as any);

    const rows = monthlyVouchers(state, '2026-10');
    // 应收确认 (pair) 与跨币种核销 (exchange) 贷方均为 36.47，汇兑损益为 0，1122 净额严格归零
    const allocRows = rows.filter(l => l.source === 'RV-CNY/INV-X');
    expect(allocRows.some(l => l.account === ACCOUNTS.fx[0])).toBe(false);
    const netReceivable = rows.filter(l => l.account === ACCOUNTS.receivable[0])
      .reduce((sum, l) => sum + Math.round((l.debit || 0) * 100) - Math.round((l.credit || 0) * 100), 0);
    expect(netReceivable).toBe(0);
  });
});

describe('暂挂供应商票据（billHeld）月度凭证归属三账合一', () => {
  it('未完成结算关联的暂挂票据跳过不虚列 2202 负债；次月完成关联后按关联完成日准确入账当月，且不影响正常票据', () => {
    const state = createMistState(ctx, 'empty');
    state.fulfillment.purchases.push({
      id: 'po-mat', code: 'PO-MAT-1', kind: 'material', supplierId: 'sup-1', supplier: '华盛面料',
      currency: 'CNY', quantity: 100, price: 113, state: 'approved',
    } as any);
    // 1) 11 月登记的暂挂票据（未关联结算）
    state.payables!.bills.push({
      id: 'bill-held', code: 'AP-HELD-1', supplierId: 'sup-1', supplier: '华盛面料', invoiceNo: 'VAT-H-1',
      invoiceType: 'vat-special', invoiceDate: '2026-11-12', currency: 'CNY', amount: 11300, taxAmount: 1300, taxRate: '13%',
      lines: [{ purchaseId: 'po-mat', purchaseCode: 'PO-MAT-1', kind: 'material', amount: 11300, awaitingSettlement: true }],
      terms: [], due: '2026-12-12', dueBasis: '月结', fileIds: [], note: '', state: 'open',
      registeredAt: '2026-11-12T04:00:00.000Z', registeredBy: '林舒',
    });
    // 2) 11 月登记的正常非暂挂票据
    state.payables!.bills.push({
      id: 'bill-normal', code: 'AP-NORM-1', supplierId: 'sup-1', supplier: '华盛面料', invoiceNo: 'VAT-N-1',
      invoiceType: 'vat-special', invoiceDate: '2026-11-15', currency: 'CNY', amount: 5650, taxAmount: 650, taxRate: '13%',
      lines: [{ purchaseId: 'po-mat', purchaseCode: 'PO-MAT-1', kind: 'material', amount: 5650 }],
      terms: [], due: '2026-12-15', dueBasis: '月结', fileIds: [], note: '', state: 'open',
      registeredAt: '2026-11-15T04:00:00.000Z', registeredBy: '林舒',
    });

    // 关联前：11 月仅计提正常票据，暂挂票据绝不虚列 2202
    const novBefore = monthlyVouchers(state, '2026-11');
    expect(novBefore.some(l => l.source === 'AP-HELD-1')).toBe(false);
    expect(novBefore.filter(l => l.source === 'AP-NORM-1').map(l => [l.date, l.account, l.debit, l.credit])).toEqual([
      ['2026-11-15', ACCOUNTS.rawMaterial[0], 5000, null],
      ['2026-11-15', ACCOUNTS.inputVat[0], 650, null],
      ['2026-11-15', ACCOUNTS.payable[0], null, 5650],
    ]);

    // 12 月 5 日完成结算关联
    const heldLine = state.payables!.bills[0].lines[0];
    heldLine.settlementId = 'st-12';
    heldLine.settlementCode = 'ST-2612-001';
    heldLine.linkedAt = '2026-12-05T03:00:00.000Z';
    heldLine.linkedBy = '林舒';

    // 关联后：11 月仍不含该票据，12 月按 2026-12-05 准确入账且借贷平衡
    expect(monthlyVouchers(state, '2026-11').some(l => l.source === 'AP-HELD-1')).toBe(false);
    const decRows = monthlyVouchers(state, '2026-12').filter(l => l.source === 'AP-HELD-1');
    expect(decRows.map(l => [l.date, l.account, l.debit, l.credit])).toEqual([
      ['2026-12-05', ACCOUNTS.rawMaterial[0], 10000, null],
      ['2026-12-05', ACCOUNTS.inputVat[0], 1300, null],
      ['2026-12-05', ACCOUNTS.payable[0], null, 11300],
    ]);
  });
});

describe('Wave 30 P0-2 & P1-1: domestic VAT credit refund tax split & cross-month charge/writeoff reversals', () => {
  const assertAllBalanced = (rows: ReturnType<typeof monthlyVouchers>) => {
    for (const no of new Set(rows.map(l => l.no))) {
      const voucher = rows.filter(l => l.no === no);
      if (voucher.some(l => l.debit === null && l.credit === null)) {
        expect(voucher.every(l => l.debit === null && l.credit === null)).toBe(true);
        continue;
      }
      const dr = voucher.reduce((n, l) => n + Math.round((l.debit || 0) * 100), 0);
      const cr = voucher.reduce((n, l) => n + Math.round((l.credit || 0) * 100), 0);
      expect(dr).toBe(cr);
    }
  };

  it('splits domestic_vat credit cash refund and reversal (via reversalOf and legacy ^冲回) across 6001 + 2221.01.02 / 1002 and zeros full-return ledger', () => {
    const state = createMistState(ctx, 'empty');
    state.invoices.push(
      {
        id: 'dvi-full', code: 'DVI-2026-100', orderId: 'o-dom', order: 'SO-DOM-100', customerId: 'c-dom', customer: '华东品牌',
        due: '2026-11-30', issuedAt: '2026-10-05', amount: 113, open: 0, currency: 'CNY',
        financeStatus: 'confirmed', invoiceKind: 'domestic_vat', vatRate: 13, taxAmount: 13, vatInvoiceNo: '26311001',
      } as any,
      {
        id: 'dvi-zero', code: 'DVI-2026-ZERO', orderId: 'o-zero', order: 'SO-DOM-ZERO', customerId: 'c-dom', customer: '华东品牌',
        due: '2026-11-30', issuedAt: '2026-10-05', amount: 100, open: 0, currency: 'CNY',
        financeStatus: 'confirmed', invoiceKind: 'domestic_vat', vatRate: 0, taxAmount: 0,
      } as any,
    );
    state.receipts.push(
      { id: 'rcpt-dom', code: 'BR-DOM-1', date: '2026-10-06', payer: '华东品牌', amount: 113, remaining: 0, currency: 'CNY', ref: 'DVI-100', state: 'matched' } as any,
      { id: 'rcpt-zero', code: 'BR-DOM-ZERO', date: '2026-10-06', payer: '华东品牌', amount: 100, remaining: 0, currency: 'CNY', ref: 'DVI-ZERO', state: 'matched' } as any,
    );
    state.allocations.push(
      { id: 'alloc-dom', receiptId: 'rcpt-dom', invoiceId: 'dvi-full', amount: 113, currency: 'CNY', createdAt: '2026-10-06T04:00:00Z', actor: '林舒' } as any,
      { id: 'alloc-zero', receiptId: 'rcpt-zero', invoiceId: 'dvi-zero', amount: 100, currency: 'CNY', createdAt: '2026-10-06T04:00:00Z', actor: '林舒' } as any,
    );
    state.platform.claims.push(
      { id: 'cl-fallback', code: 'CLM-FB', orderId: 'o-dom', invoiceId: 'dvi-full', problem: '退货', fileIds: [], state: 'Closed', createdAt: '2026-10-08T02:00:00Z', dispositions: [] } as any,
    );
    state.platform.credits.push(
      // 1) 通过 sourceInvoiceId 溯源（113.00 整额退货退款 + 冲回）
      { id: 'cn-full', code: 'CLM-2026-1001', claimId: 'cl-none', sourceInvoiceId: 'dvi-full', customerId: 'c-dom', currency: 'CNY', amount: 113, createdAt: '2026-10-08T02:00:00Z' } as any,
      // 2) 无 sourceInvoiceId，通过 claim.invoiceId 溯源（奇数分 100.01 退款 + 结构化 reversalOf 冲回）
      { id: 'cn-odd', code: 'CLM-2026-1002', claimId: 'cl-fallback', customerId: 'c-dom', currency: 'CNY', amount: 100.01, createdAt: '2026-10-09T02:00:00Z' } as any,
      // 3) 0% 税率国内发票贷项退款（维持不拆销项税）
      { id: 'cn-zero', code: 'CLM-2026-1003', claimId: 'cl-zero', sourceInvoiceId: 'dvi-zero', customerId: 'c-dom', currency: 'CNY', amount: 100, createdAt: '2026-10-09T02:00:00Z' } as any,
    );
    state.platform.creditApplications.push(
      { id: 'ca-full', creditId: 'cn-full', paymentId: 'pay-full', amount: 113, at: '2026-10-10T02:00:00Z', actor: '林舒' } as any,
      { id: 'ca-odd', creditId: 'cn-odd', paymentId: 'pay-odd', amount: 100.01, at: '2026-10-11T02:00:00Z', actor: '林舒' } as any,
      { id: 'ca-zero', creditId: 'cn-zero', paymentId: 'pay-zero', amount: 100, at: '2026-10-12T02:00:00Z', actor: '林舒' } as any,
    );
    state.payments.push(
      { id: 'pay-full', code: 'PV-2026-0101', date: '2026-10-10', payee: '华东品牌', amount: 113, currency: 'CNY', ref: 'CLM-2026-1001 · 退款水单' },
      { id: 'pay-odd', code: 'PV-2026-0102', date: '2026-10-11', payee: '华东品牌', amount: 100.01, currency: 'CNY', ref: 'CLM-2026-1002 · 折让退款' },
      { id: 'pay-odd-rev', code: 'PAY-261012-01', date: '2026-10-12', payee: '华东品牌', amount: -100.01, currency: 'CNY', ref: '冲回 PV-2026-0102 · 银行退票', reversalOf: 'pay-odd' },
      { id: 'pay-zero', code: 'PV-2026-0103', date: '2026-10-12', payee: '华东品牌', amount: 100, currency: 'CNY', ref: 'CLM-2026-1003 · 零税退款' },
    );

    const rows = monthlyVouchers(state, '2026-10');
    assertAllBalanced(rows);

    // 1) 正向 13% 含税现金退款 113：借 6001 100 + 借 2221.01.02 13 / 贷 1002 113
    expect(rows.filter(l => l.source === 'PV-2026-0101').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 100, null],
      [ACCOUNTS.outputVat[0], 13, null],
      [ACCOUNTS.bank[0], null, 113],
    ]);

    // 2) claim.invoiceId 兜底奇数分 100.01：借 6001 88.50 + 借 2221.01.02 11.51 / 贷 1002 100.01；reversalOf 严格对称反向
    expect(rows.filter(l => l.source === 'PV-2026-0102').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 88.5, null],
      [ACCOUNTS.outputVat[0], 11.51, null],
      [ACCOUNTS.bank[0], null, 100.01],
    ]);
    const oddRev = rows.filter(l => l.source === 'PAY-261012-01');
    expect(oddRev.map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.bank[0], 100.01, null],
      [ACCOUNTS.revenue[0], null, 88.5],
      [ACCOUNTS.outputVat[0], null, 11.51],
    ]);
    expect(oddRev.every(l => l.summary.startsWith('贷项退款 '))).toBe(true);

    // 3) 0% 税率国内发票贷项退款不拆税
    expect(rows.filter(l => l.source === 'PV-2026-0103').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 100, null],
      [ACCOUNTS.bank[0], null, 100],
    ]);

    // 4) 开票 113 + 到账核销 113 + 全额现金退款 113 + 奇数分退款及其冲回 + 零税开票 100 与零税退款 100：全部 5 个核心科目净发生额严格归零
    for (const acc of [ACCOUNTS.bank[0], ACCOUNTS.receivable[0], ACCOUNTS.advance[0], ACCOUNTS.revenue[0], ACCOUNTS.outputVat[0]]) {
      const netMinor = rows.filter(l => l.account === acc).reduce((sum, l) => sum + Math.round((l.debit || 0) * 100) - Math.round((l.credit || 0) * 100), 0);
      expect(netMinor).toBe(0);
    }

    // 5) 跨月通过 reversalOf 冲回 113 现金退款：11 月按对称反向恢复 6001 100 与 2221.01.02 13
    state.payments.push({
      id: 'pay-full-rev', code: 'PAY-261102-01', date: '2026-11-02', payee: '华东品牌', amount: -113, currency: 'CNY',
      ref: '银行退票重付', origin: 'finance', reversalOf: 'pay-full',
    });
    const novRows = monthlyVouchers(state, '2026-11');
    assertAllBalanced(novRows);
    expect(novRows.filter(l => l.source === 'PAY-261102-01').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.bank[0], 113, null],
      [ACCOUNTS.revenue[0], null, 100],
      [ACCOUNTS.outputVat[0], null, 13],
    ]);
  });

  it('keeps historical month entries and emits symmetric reversal entries in the reversal month for bank charges, writeoffs, and domestic VAT corrections', () => {
    const state = createMistState(ctx, 'empty');
    state.fxPeriodRates = [
      { id: 'fx-sep', code: 'FXM-SEP', month: '2026-09', currency: 'USD', rate: '7.10', source: '9月末', createdAt: ctx.now, actor: '林舒' },
      { id: 'fx-oct', code: 'FXM-OCT', month: '2026-10', currency: 'USD', rate: '7.20', source: '10月末', createdAt: ctx.now, actor: '林舒' },
    ];
    state.invoices.push(
      {
        id: 'inv-usd', code: 'CI-USD-9', orderId: 'o1', order: 'SO-1', customerId: 'c1', customer: 'Nordic',
        due: '2026-10-15', issuedAt: '2026-08-15', amount: 1000, open: 1000, currency: 'USD', financeStatus: 'confirmed',
        bankCharges: [
          {
            id: 'bc-1', receiptId: 'r1', amount: 30, currency: 'USD', reason: '中间行扣费',
            at: '2026-09-20T04:00:00Z', actor: '林舒',
            reversed: { at: '2026-10-08T04:00:00Z', actor: '林舒', reason: '银行退回扣费' },
          },
        ],
        writeoffs: [
          {
            id: 'wo-diff', kind: 'difference', amount: 10, currency: 'USD', reason: '尾差',
            at: '2026-09-21T04:00:00Z', actor: '林舒',
            reversed: { at: '2026-10-09T04:00:00Z', actor: '林舒', reason: '客户补汇尾差' },
          },
          {
            id: 'wo-bad', kind: 'badDebt', amount: 100, currency: 'USD', reason: '坏账',
            at: '2026-09-22T04:00:00Z', actor: '林舒',
            reversed: { at: '2026-10-10T04:00:00Z', actor: '林舒', reason: '追回坏账' },
          },
        ],
      } as any,
      {
        id: 'dvi-9', code: 'DVI-2026-0901', orderId: 'o-dom', order: 'SO-DOM', customerId: 'c-dom', customer: '华东品牌',
        due: '2026-10-30', issuedAt: '2026-08-20', amount: 11300, open: 11300, currency: 'CNY',
        financeStatus: 'confirmed', invoiceKind: 'domestic_vat', vatRate: 13, taxAmount: 1300,
        writeoffs: [
          {
            id: 'wo-dom-corr', kind: 'correction', amount: 2260, currency: 'CNY', reason: '红冲部分货款',
            at: '2026-09-25T04:00:00Z', actor: '林舒',
            reversed: { at: '2026-10-12T04:00:00Z', actor: '林舒', reason: '撤销红冲更正' },
          },
        ],
      } as any,
    );

    const sep = monthlyVouchers(state, '2026-09');
    const oct = monthlyVouchers(state, '2026-10');
    assertAllBalanced(sep);
    assertAllBalanced(oct);

    // 9 月原始正向分录全部完整保留（不被 10 月冲回静默抹除）
    expect(sep.filter(l => l.source === 'CI-USD-9').map(l => [l.date, l.summary, l.account, l.debit, l.credit])).toEqual([
      ['2026-09-20', '银行扣费 CI-USD-9', ACCOUNTS.fee[0], 213, null],
      ['2026-09-20', '银行扣费 CI-USD-9', ACCOUNTS.receivable[0], null, 213],
      ['2026-09-21', '尾差核销 CI-USD-9', ACCOUNTS.fee[0], 71, null],
      ['2026-09-21', '尾差核销 CI-USD-9', ACCOUNTS.receivable[0], null, 71],
      ['2026-09-22', '坏账核销 CI-USD-9', ACCOUNTS.badDebt[0], 710, null],
      ['2026-09-22', '坏账核销 CI-USD-9', ACCOUNTS.receivable[0], null, 710],
    ]);
    expect(sep.filter(l => l.source === 'DVI-2026-0901').map(l => [l.date, l.account, l.debit, l.credit])).toEqual([
      ['2026-09-25', ACCOUNTS.revenue[0], 2000, null],
      ['2026-09-25', ACCOUNTS.outputVat[0], 260, null],
      ['2026-09-25', ACCOUNTS.receivable[0], null, 2260],
    ]);

    // 10 月在各自冲回日生成严格对称的反向分录（国内含税红冲冲回同步恢复 2221.01.02 销项税）
    expect(oct.filter(l => l.source === 'CI-USD-9').map(l => [l.date, l.summary, l.account, l.debit, l.credit])).toEqual([
      ['2026-10-08', '冲回银行扣费 CI-USD-9', ACCOUNTS.receivable[0], 216, null],
      ['2026-10-08', '冲回银行扣费 CI-USD-9', ACCOUNTS.fee[0], null, 216],
      ['2026-10-09', '冲回尾差核销 CI-USD-9', ACCOUNTS.receivable[0], 72, null],
      ['2026-10-09', '冲回尾差核销 CI-USD-9', ACCOUNTS.fee[0], null, 72],
      ['2026-10-10', '冲回坏账核销 CI-USD-9', ACCOUNTS.receivable[0], 720, null],
      ['2026-10-10', '冲回坏账核销 CI-USD-9', ACCOUNTS.badDebt[0], null, 720],
    ]);
    expect(oct.filter(l => l.source === 'DVI-2026-0901').map(l => [l.date, l.account, l.debit, l.credit])).toEqual([
      ['2026-10-12', ACCOUNTS.receivable[0], 2260, null],
      ['2026-10-12', ACCOUNTS.revenue[0], null, 2000],
      ['2026-10-12', ACCOUNTS.outputVat[0], null, 260],
    ]);

    // 国内红冲与次月冲回合并净发生额在 1122 / 6001 / 2221.01.02 严格归零
    const bothDom = [...sep, ...oct].filter(l => l.source === 'DVI-2026-0901');
    for (const acc of [ACCOUNTS.receivable[0], ACCOUNTS.revenue[0], ACCOUNTS.outputVat[0]]) {
      const net = bothDom.filter(l => l.account === acc).reduce((s, l) => s + Math.round((l.debit || 0) * 100) - Math.round((l.credit || 0) * 100), 0);
      expect(net).toBe(0);
    }
  });
});

describe('Wave 36 Track 3: 费用转应付科目归位、跨月索赔扣款与预付抵扣冲回对称分录', () => {
  const assertAllBalanced = (rows: ReturnType<typeof monthlyVouchers>) => {
    for (const no of new Set(rows.map(l => l.no))) {
      const voucher = rows.filter(l => l.no === no);
      if (voucher.some(l => l.debit === null && l.credit === null)) {
        expect(voucher.every(l => l.debit === null && l.credit === null)).toBe(true);
        continue;
      }
      const dr = voucher.reduce((n, l) => n + Math.round((l.debit || 0) * 100), 0);
      const cr = voucher.reduce((n, l) => n + Math.round((l.credit || 0) * 100), 0);
      expect(dr).toBe(cr);
    }
  };

  it('费用转应付（cost.expense.payable）按 bank->6603 财务费用、其余订单费用及缺失兜底->6601 销售费用入账，含专票进项税拆分守恒、作废归零且不影响采购票据', async () => {
    const { applyMistCommand } = await import('./mistWorkspace');
    let seq = 0;
    const runCtx = { id: () => `w36-exp-${++seq}`, now: '2026-10-18T04:00:00Z', actorId: 'fin', actorName: '林舒' };
    let state = createMistState(runCtx, 'demo');
    state.payables!.bills = [];
    state.orderCosts = { expenses: [] };
    state.fxPeriodRates = [
      { id: 'fx-oct-usd', code: 'FXM-OCT', month: '2026-10', currency: 'USD', rate: '7.15', source: '央行中间价', createdAt: runCtx.now, actor: '林舒' },
    ];
    const order = state.orders[0]!;
    const supplier = state.market.suppliers[0]!;
    const exec = (type: string, payload: Record<string, unknown>) => {
      const out = applyMistCommand(state, { type, payload } as any, runCtx);
      state = out.state;
      return out.result as { id: string };
    };

    // 1) 银行手续费（bank）转应付：应借 6603 财务费用 / 贷 2202 应付账款
    const bankExpId = exec('cost.expense.register', {
      category: 'bank', vendor: '中行手续费', ref: 'BANK-FEE-01', date: '2026-10-10', currency: 'CNY', amount: 350,
      scope: 'orders', orderIds: [order.id], basis: 'equal',
    }).id;
    const bankBillId = exec('cost.expense.payable', { id: bankExpId, supplierId: supplier.id, due: '2026-11-10' }).id;

    // 2) 海运费（freight）含增值税专票进项税（1060 含 60 进项税）：借 6601 销售费用 1000 + 借 2221.01.01 进项税 60 / 贷 2202 应付账款 1060
    const freightExpId = exec('cost.expense.register', {
      category: 'freight', vendor: '马士基货代', ref: 'FRT-VAT-01', date: '2026-10-11', currency: 'CNY', amount: 1060,
      scope: 'orders', orderIds: [order.id], basis: 'equal',
    }).id;
    const freightBillId = exec('cost.expense.payable', { id: freightExpId, supplierId: supplier.id, due: '2026-11-11', taxAmount: 60 }).id;

    // 3) 报关港杂（customs）与佣金（commission，外币含税奇数分校验 BigInt 折算平衡）
    const customsExpId = exec('cost.expense.register', {
      category: 'customs', vendor: '报关行', ref: 'CUS-01', date: '2026-10-12', currency: 'CNY', amount: 800,
      scope: 'orders', orderIds: [order.id], basis: 'equal',
    }).id;
    const customsBillId = exec('cost.expense.payable', { id: customsExpId, supplierId: supplier.id, due: '2026-11-12' }).id;

    const commExpId = exec('cost.expense.register', {
      category: 'commission', vendor: '海外代理', ref: 'COM-USD-01', date: '2026-10-13', currency: 'USD', amount: 1000.01,
      scope: 'orders', orderIds: [order.id], basis: 'equal',
    }).id;
    // 外币费用禁止登记中国增值税进项税额（taxAmount > 0 必拒）
    expect(() => exec('cost.expense.payable', { id: commExpId, supplierId: supplier.id, due: '2026-11-13', taxAmount: 60.01 })).toThrow('仅人民币费用票据可登记中国增值税进项税额');
    const commBillId = exec('cost.expense.payable', { id: commExpId, supplierId: supplier.id, due: '2026-11-13' }).id;

    // 4) 历史费用记录缺失但确有 expenseId 的兜底票据：借 6601 销售费用，绝不落入 1405
    state.payables!.bills.push({
      id: 'bill-exp-orphan', code: 'AP-EXP-ORPHAN', supplierId: supplier.id, supplier: supplier.name,
      invoiceNo: 'ORPHAN-1', invoiceDate: '2026-10-14', currency: 'CNY', amount: 500, taxAmount: 0, taxRate: '',
      lines: [], terms: [], due: '2026-11-14', dueBasis: '历史费用兜底', fileIds: [], note: '', state: 'open',
      registeredAt: runCtx.now, registeredBy: '林舒', expenseId: 'exp-missing-legacy',
    });

    // 5) 正常成品采购票据仍走 1405 库存商品
    const po = state.fulfillment.purchases.find(p => p.kind === 'finished') || state.fulfillment.purchases[0]!;
    po.kind = 'finished';
    state.payables!.bills.push({
      id: 'bill-po-normal', code: 'AP-PO-NORMAL', supplierId: po.supplierId, supplier: po.supplier,
      invoiceType: 'vat-special', invoiceNo: 'PO-INV-1', invoiceDate: '2026-10-15', currency: 'CNY', amount: 2260, taxAmount: 260, taxRate: '13%',
      lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: 'finished', amount: 2260 }],
      terms: [], due: '2026-11-15', dueBasis: '月结', fileIds: [], note: '', state: 'open',
      registeredAt: runCtx.now, registeredBy: '林舒',
    });

    const billCode = (id: string) => state.payables!.bills.find(b => b.id === id)!.code;
    const rows = monthlyVouchers(state, '2026-10');
    assertAllBalanced(rows);

    // bank -> 6603 财务费用
    expect(rows.filter(l => l.source === billCode(bankBillId)).map(l => [l.account, l.accountName, l.debit, l.credit])).toEqual([
      [ACCOUNTS.fee[0], ACCOUNTS.fee[1], 350, null],
      [ACCOUNTS.payable[0], ACCOUNTS.payable[1], null, 350],
    ]);

    // freight + 专票进项税 -> 6601 销售费用 + 2221.01.01 进项税 / 2202 应付账款
    expect(rows.filter(l => l.source === billCode(freightBillId)).map(l => [l.account, l.accountName, l.amount, l.debit, l.credit])).toEqual([
      [ACCOUNTS.sellingExpense[0], ACCOUNTS.sellingExpense[1], 1000, 1000, null],
      [ACCOUNTS.inputVat[0], ACCOUNTS.inputVat[1], 60, 60, null],
      [ACCOUNTS.payable[0], ACCOUNTS.payable[1], 1060, null, 1060],
    ]);

    // customs -> 6601 销售费用
    expect(rows.filter(l => l.source === billCode(customsBillId)).map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.sellingExpense[0], 800, null],
      [ACCOUNTS.payable[0], null, 800],
    ]);

    // commission USD 奇数分：1000.01*7.15=7150.07，不计入中国增值税进项税，全额借 6601 / 贷 2202 严格守恒
    expect(rows.filter(l => l.source === billCode(commBillId)).map(l => [l.account, l.currency, l.amount, l.debit, l.credit])).toEqual([
      [ACCOUNTS.sellingExpense[0], 'USD', 1000.01, 7150.07, null],
      [ACCOUNTS.payable[0], 'USD', 1000.01, null, 7150.07],
    ]);

    // 历史缺失 expenseId 兜底 -> 6601 销售费用
    expect(rows.filter(l => l.source === 'AP-EXP-ORPHAN').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.sellingExpense[0], 500, null],
      [ACCOUNTS.payable[0], null, 500],
    ]);

    // 任何费用转应付票据绝不落入 1405 库存商品
    const expenseSources = new Set([billCode(bankBillId), billCode(freightBillId), billCode(customsBillId), billCode(commBillId), 'AP-EXP-ORPHAN']);
    expect(rows.some(l => expenseSources.has(l.source) && l.account === ACCOUNTS.inventoryGoods[0])).toBe(false);

    // 正常采购票据仍走 1405 库存商品
    expect(rows.filter(l => l.source === 'AP-PO-NORMAL').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.inventoryGoods[0], 2000, null],
      [ACCOUNTS.inputVat[0], 260, null],
      [ACCOUNTS.payable[0], null, 2260],
    ]);

    // 作废费用应付票据后，该票据凭证彻底清零不残余 6601/6603/2221.01.01/2202/1405；重转后仍沿用精确科目且平衡
    exec('payable.bill.void', { id: freightBillId, reason: '货代重开发票' });
    const afterVoid = monthlyVouchers(state, '2026-10');
    assertAllBalanced(afterVoid);
    expect(afterVoid.filter(l => l.source === billCode(freightBillId))).toEqual([]);

    const reissuedId = exec('cost.expense.payable', { id: freightExpId, supplierId: supplier.id, invoiceNo: 'FRT-VAT-02', due: '2026-11-11', taxAmount: 60 }).id;
    const afterReissue = monthlyVouchers(state, '2026-10');
    assertAllBalanced(afterReissue);
    expect(afterReissue.filter(l => l.source === billCode(reissuedId)).map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.sellingExpense[0], 1000, null],
      [ACCOUNTS.inputVat[0], 60, null],
      [ACCOUNTS.payable[0], null, 1060],
    ]);
  });

  it('供应商索赔扣款与预付抵扣结算跨月冲回在原月保留正向、冲回月产出对称反向；同月冲回净额归零且全凭证 BigInt 借贷平衡', () => {
    const state = createMistState(ctx, 'empty');
    state.fxPeriodRates = [
      { id: 'fx-sep-usd', code: 'FXM-SEP', month: '2026-09', currency: 'USD', rate: '7.15', source: '9月末', createdAt: ctx.now, actor: '林舒' },
      { id: 'fx-oct-usd', code: 'FXM-OCT', month: '2026-10', currency: 'USD', rate: '7.245', source: '10月末', createdAt: ctx.now, actor: '林舒' },
    ];
    state.payables!.bills.push(
      {
        id: 'b-sep-cny', code: 'AP-SEP-1', supplierId: 'sup-1', supplier: '华盛工厂', invoiceNo: 'INV-S1', invoiceDate: '2026-08-15',
        currency: 'CNY', amount: 10000, taxAmount: 0, taxRate: '0%', lines: [], terms: [], due: '2026-10-15', dueBasis: '月结',
        fileIds: [], note: '', state: 'open', registeredAt: '2026-08-15T02:00:00Z', registeredBy: '林舒',
      },
      {
        id: 'b-sep-usd', code: 'AP-SEP-USD', supplierId: 'sup-2', supplier: '海外面料商', invoiceNo: 'INV-U1', invoiceDate: '2026-08-15',
        currency: 'USD', amount: 500, taxAmount: 0, taxRate: '0%', lines: [], terms: [], due: '2026-10-15', dueBasis: '月结',
        fileIds: [], note: '', state: 'open', registeredAt: '2026-08-15T02:00:00Z', registeredBy: '林舒',
      },
    );
    state.payables!.deductions = [
      // 1) CNY 跨月扣款冲回：9 月扣款 1200，10 月冲回
      {
        id: 'dd-cross-cny', code: 'DD-2609-001', supplierId: 'sup-1', supplier: '华盛工厂', currency: 'CNY', amount: 1200,
        claimId: 'cl-1', claimCode: 'CLM-001', recoveryId: 'rec-1', billId: 'b-sep-cny', billCode: 'AP-SEP-1',
        reference: '扣款单1', note: '', at: '2026-09-20T04:00:00Z', actor: '林舒',
        reversed: { at: '2026-10-08T04:00:00Z', actor: '林舒', reason: '工厂改现金赔付' },
      },
      // 2) USD 跨月扣款冲回（奇数分 45 USD，验证 BigInt 折算：9 月 45*7.15=321.75，10 月 45*7.245=326.03）
      {
        id: 'dd-cross-usd', code: 'DD-2609-002', supplierId: 'sup-2', supplier: '海外面料商', currency: 'USD', amount: 45,
        claimId: 'cl-2', claimCode: 'CLM-002', recoveryId: 'rec-2', billId: 'b-sep-usd', billCode: 'AP-SEP-USD',
        reference: '扣款单2', note: '', at: '2026-09-21T04:00:00Z', actor: '林舒',
        reversed: { at: '2026-10-09T04:00:00Z', actor: '林舒', reason: '取消扣款' },
      },
      // 3) 同月扣款同月冲回（均在 10 月）：同月产出正反两笔，净额归零
      {
        id: 'dd-same-oct', code: 'DD-2610-001', supplierId: 'sup-1', supplier: '华盛工厂', currency: 'CNY', amount: 888.88,
        claimId: 'cl-3', claimCode: 'CLM-003', recoveryId: 'rec-3', billId: 'b-sep-cny', billCode: 'AP-SEP-1',
        reference: '扣款单3', note: '', at: '2026-10-12T04:00:00Z', actor: '林舒',
        reversed: { at: '2026-10-15T04:00:00Z', actor: '林舒', reason: '同月更正' },
      },
    ];
    state.payables!.settlements = [
      // 4) CNY 跨月预付抵扣冲回：9 月确认抵扣 5000，10 月冲回
      {
        id: 'st-cross-cny', code: 'ST-2609-001', purchaseId: 'po-1', purchaseCode: 'PO-1', supplierId: 'sup-1', supplier: '华盛工厂',
        currency: 'CNY', unit: '件', price: 100, receiptIds: [], quantity: 100, rejected: 0, amount: 10000, final: false,
        disputes: [], note: '', fileIds: [], state: 'reversed', submitterId: 'sales', submittedBy: '顾言', submittedAt: '2026-09-18T02:00:00Z',
        confirmation: { actorId: 'fin', actor: '林舒', at: '2026-09-22T04:00:00Z', suggestedPrepayment: 5000, prepaymentApplied: 5000, adjustReason: '', note: '' },
        reversed: { at: '2026-10-10T04:00:00Z', actor: '林舒', reason: '重新结算' },
      },
      // 5) USD 跨月预付抵扣冲回（5.10 USD，验证 BigInt：9 月 5.10*7.15=36.47，10 月 5.10*7.245=36.95）
      {
        id: 'st-cross-usd', code: 'ST-2609-002', purchaseId: 'po-2', purchaseCode: 'PO-2', supplierId: 'sup-2', supplier: '海外面料商',
        currency: 'USD', unit: '米', price: 10, receiptIds: [], quantity: 10, rejected: 0, amount: 100, final: false,
        disputes: [], note: '', fileIds: [], state: 'reversed', submitterId: 'sales', submittedBy: '顾言', submittedAt: '2026-09-18T02:00:00Z',
        confirmation: { actorId: 'fin', actor: '林舒', at: '2026-09-23T04:00:00Z', suggestedPrepayment: 5.1, prepaymentApplied: 5.1, adjustReason: '', note: '' },
        reversed: { at: '2026-10-11T04:00:00Z', actor: '林舒', reason: '外币重算' },
      },
      // 6) 同月确认同月冲回（均在 10 月）：同月产出正反两笔，净额归零
      {
        id: 'st-same-oct', code: 'ST-2610-001', purchaseId: 'po-3', purchaseCode: 'PO-3', supplierId: 'sup-1', supplier: '华盛工厂',
        currency: 'CNY', unit: '件', price: 50, receiptIds: [], quantity: 40, rejected: 0, amount: 2000, final: false,
        disputes: [], note: '', fileIds: [], state: 'reversed', submitterId: 'sales', submittedBy: '顾言', submittedAt: '2026-10-12T02:00:00Z',
        confirmation: { actorId: 'fin', actor: '林舒', at: '2026-10-13T04:00:00Z', suggestedPrepayment: 600, prepaymentApplied: 600, adjustReason: '', note: '' },
        reversed: { at: '2026-10-16T04:00:00Z', actor: '林舒', reason: '同月重算' },
      },
      // 7) 0 预付抵扣或未确认态不出分录
      {
        id: 'st-zero', code: 'ST-2610-ZERO', purchaseId: 'po-4', purchaseCode: 'PO-4', supplierId: 'sup-1', supplier: '华盛工厂',
        currency: 'CNY', unit: '件', price: 50, receiptIds: [], quantity: 10, rejected: 0, amount: 500, final: false,
        disputes: [], note: '', fileIds: [], state: 'reversed', submitterId: 'sales', submittedBy: '顾言', submittedAt: '2026-10-12T02:00:00Z',
        confirmation: { actorId: 'fin', actor: '林舒', at: '2026-10-13T04:00:00Z', suggestedPrepayment: 0, prepaymentApplied: 0, adjustReason: '', note: '' },
        reversed: { at: '2026-10-16T04:00:00Z', actor: '林舒', reason: '零抵扣' },
      },
    ];

    const sep = monthlyVouchers(state, '2026-09');
    const oct = monthlyVouchers(state, '2026-10');
    assertAllBalanced(sep);
    assertAllBalanced(oct);

    // 9 月完整保留所有正向分录，绝不被 10 月冲回抹除
    expect(sep.filter(l => l.source === 'DD-2609-001').map(l => [l.date, l.summary, l.account, l.debit, l.credit])).toEqual([
      ['2026-09-20', '索赔扣款抵应付 DD-2609-001 华盛工厂（CLM-001）', ACCOUNTS.payable[0], 1200, null],
      ['2026-09-20', '索赔扣款抵应付 DD-2609-001 华盛工厂（CLM-001）', ACCOUNTS.cogs[0], null, 1200],
    ]);
    expect(sep.filter(l => l.source === 'DD-2609-002').map(l => [l.date, l.account, l.rate, l.debit, l.credit])).toEqual([
      ['2026-09-21', ACCOUNTS.payable[0], 7.15, 321.75, null],
      ['2026-09-21', ACCOUNTS.cogs[0], 7.15, null, 321.75],
    ]);
    expect(sep.filter(l => l.source === 'ST-2609-001').map(l => [l.date, l.summary, l.account, l.debit, l.credit])).toEqual([
      ['2026-09-22', '预付抵扣 ST-2609-001 华盛工厂', ACCOUNTS.payable[0], 5000, null],
      ['2026-09-22', '预付抵扣 ST-2609-001 华盛工厂', ACCOUNTS.prepayment[0], null, 5000],
    ]);
    expect(sep.filter(l => l.source === 'ST-2609-002').map(l => [l.date, l.account, l.rate, l.debit, l.credit])).toEqual([
      ['2026-09-23', ACCOUNTS.payable[0], 7.15, 36.47, null],
      ['2026-09-23', ACCOUNTS.prepayment[0], 7.15, null, 36.47],
    ]);

    // 10 月产出跨月对称反向分录 + 同月正反两笔分录
    expect(oct.filter(l => l.source === 'DD-2609-001').map(l => [l.date, l.summary, l.account, l.debit, l.credit])).toEqual([
      ['2026-10-08', '冲回索赔扣款 DD-2609-001 华盛工厂（CLM-001）', ACCOUNTS.cogs[0], 1200, null],
      ['2026-10-08', '冲回索赔扣款 DD-2609-001 华盛工厂（CLM-001）', ACCOUNTS.payable[0], null, 1200],
    ]);
    expect(oct.filter(l => l.source === 'DD-2609-002').map(l => [l.date, l.account, l.rate, l.debit, l.credit])).toEqual([
      ['2026-10-09', ACCOUNTS.cogs[0], 7.245, 326.03, null],
      ['2026-10-09', ACCOUNTS.payable[0], 7.245, null, 326.03],
    ]);
    expect(oct.filter(l => l.source === 'ST-2609-001').map(l => [l.date, l.summary, l.account, l.debit, l.credit])).toEqual([
      ['2026-10-10', '冲回预付抵扣 ST-2609-001 华盛工厂', ACCOUNTS.prepayment[0], 5000, null],
      ['2026-10-10', '冲回预付抵扣 ST-2609-001 华盛工厂', ACCOUNTS.payable[0], null, 5000],
    ]);
    expect(oct.filter(l => l.source === 'ST-2609-002').map(l => [l.date, l.account, l.rate, l.debit, l.credit])).toEqual([
      ['2026-10-11', ACCOUNTS.prepayment[0], 7.245, 36.95, null],
      ['2026-10-11', ACCOUNTS.payable[0], 7.245, null, 36.95],
    ]);

    // 同月正反两笔同时存在，净额严格归零
    const sameDeduct = oct.filter(l => l.source === 'DD-2610-001');
    expect(sameDeduct.map(l => [l.date, l.account, l.debit, l.credit])).toEqual([
      ['2026-10-12', ACCOUNTS.payable[0], 888.88, null],
      ['2026-10-12', ACCOUNTS.cogs[0], null, 888.88],
      ['2026-10-15', ACCOUNTS.cogs[0], 888.88, null],
      ['2026-10-15', ACCOUNTS.payable[0], null, 888.88],
    ]);
    const sameSettle = oct.filter(l => l.source === 'ST-2610-001');
    expect(sameSettle.map(l => [l.date, l.account, l.debit, l.credit])).toEqual([
      ['2026-10-13', ACCOUNTS.payable[0], 600, null],
      ['2026-10-13', ACCOUNTS.prepayment[0], null, 600],
      ['2026-10-16', ACCOUNTS.prepayment[0], 600, null],
      ['2026-10-16', ACCOUNTS.payable[0], null, 600],
    ]);
    expect(oct.filter(l => l.source === 'ST-2610-ZERO')).toEqual([]);

    // 校验同月冲回与 CNY 跨月冲回在各科目净发生额严格归零
    const netMinor = (rows: typeof oct, acc: string) =>
      rows.filter(l => l.account === acc).reduce((s, l) => s + Math.round((l.debit || 0) * 100) - Math.round((l.credit || 0) * 100), 0);
    expect(netMinor(sameDeduct, ACCOUNTS.payable[0])).toBe(0);
    expect(netMinor(sameDeduct, ACCOUNTS.cogs[0])).toBe(0);
    expect(netMinor(sameSettle, ACCOUNTS.payable[0])).toBe(0);
    expect(netMinor(sameSettle, ACCOUNTS.prepayment[0])).toBe(0);
    expect(netMinor([...sep, ...oct].filter(l => l.source === 'DD-2609-001'), ACCOUNTS.payable[0])).toBe(0);
    expect(netMinor([...sep, ...oct].filter(l => l.source === 'DD-2609-001'), ACCOUNTS.cogs[0])).toBe(0);
    expect(netMinor([...sep, ...oct].filter(l => l.source === 'ST-2609-001'), ACCOUNTS.payable[0])).toBe(0);
    expect(netMinor([...sep, ...oct].filter(l => l.source === 'ST-2609-001'), ACCOUNTS.prepayment[0])).toBe(0);
  });
});

describe('Wave 61-Fix-A: 预付退款冲回科目与严格金额/税率校验', () => {
  it('P1-4: 供应商预付退款冲回仅凭结构化 reversalOf 归入 1123 预付账款，自由文本 ref 不得切换科目', () => {
    const state = createMistState(ctx, 'empty');
    state.payables = {
      bills: [],
      payments: [{ id: 'sp-pre-1', paymentId: 'pay-pre-1', code: 'SP-2610-01', supplierId: 's1', supplier: '华泰厂', date: '2026-10-09', amount: 800, currency: 'CNY', reference: 'PRE-1', fileIds: [], note: '', createdAt: '2026-10-09T02:00:00Z', actor: '财务', purpose: 'prepayment', purchaseId: 'po-1' }],
      allocations: [], plans: [], requests: [], reversals: [], settlements: [], deductions: [],
      prepaymentMoves: [{ id: 'pm-1', code: 'PM-2610-01', kind: 'refund', purchaseId: 'po-1', purchaseCode: 'PO-1', supplierId: 's1', supplier: '华泰厂', currency: 'CNY', amount: 500, reason: '退回预付', date: '2026-10-10', reference: 'RF-1', paymentId: 'pay-ref-1', at: '2026-10-10T02:00:00Z', actor: '财务' }],
    };
    state.platform.credits.push({ id: 'cn-txt', code: 'CLM-TXT', claimId: 'cl-txt', sourceInvoiceId: 'inv-txt', customerId: 'c1', currency: 'CNY', amount: 100, createdAt: '2026-10-08T02:00:00Z' } as any);
    state.platform.creditApplications.push({ id: 'ca-txt', creditId: 'cn-txt', paymentId: 'pay-cr-1', amount: 100, at: '2026-10-10T02:00:00Z', actor: '财务' } as any);
    state.invoices.push({ id: 'inv-txt', code: 'DVI-TXT', orderId: 'o1', order: 'SO-1', customer: '测试客户', currency: 'CNY', amount: 113, open: 113, due: '2026-11-10', issuedAt: '2026-10-01', financeStatus: 'confirmed', invoiceKind: 'domestic_vat', vatRate: 13, taxAmount: 13 } as any);
    state.payments = [
      { id: 'pay-pre-1', code: 'PAY-PRE-1', date: '2026-10-09', payee: '华泰厂', amount: 800, currency: 'CNY', ref: '合同预付 PO-1' },
      { id: 'pay-ref-1', code: 'PAY-2610-01', date: '2026-10-10', payee: '华泰厂', amount: -500, currency: 'CNY', ref: '供应商退回预付 PO-1 · RF-1' },
      { id: 'pay-rev-1', code: 'PAY-2610-02', date: '2026-10-11', payee: '华泰厂', amount: 500, currency: 'CNY', ref: '冲回错误登记', reversalOf: 'pay-ref-1' },
      { id: 'pay-rev-2', code: 'PAY-2610-03', date: '2026-10-12', payee: '华泰厂', amount: 500, currency: 'CNY', ref: '冲回退款登记 PM-2610-01 · 重复', reversalOf: 'pay-ref-1' },
      { id: 'pay-spoof-pre', code: 'PAY-2610-04', date: '2026-10-13', payee: '普通供应商', amount: -300, currency: 'CNY', ref: '冲回 SP-2610-01 · 伪造前缀' },
      { id: 'pay-spoof-ref', code: 'PAY-2610-05', date: '2026-10-14', payee: '普通供应商', amount: 300, currency: 'CNY', ref: '冲回退款登记 PM-2610-01 · 伪造前缀' },
      { id: 'pay-cr-1', code: 'PV-CR-1', date: '2026-10-10', payee: '测试客户', amount: 100, currency: 'CNY', ref: '贷项退款' },
      { id: 'pay-spoof-cr', code: 'PAY-2610-06', date: '2026-10-15', payee: '普通供应商', amount: -100, currency: 'CNY', ref: '冲回 PV-CR-1 · 伪造前缀' },
    ];
    const lines = monthlyVouchers(state, '2026-10');
    for (const src of ['PAY-2610-02', 'PAY-2610-03']) {
      const pair = lines.filter(l => l.source === src);
      expect(pair.find(l => l.debit === 500)?.account).toBe(ACCOUNTS.prepayment[0]);
      expect(pair.find(l => l.credit === 500)?.account).toBe(ACCOUNTS.bank[0]);
    }
    for (const src of ['PAY-2610-04', 'PAY-2610-05', 'PAY-2610-06']) {
      const pair = lines.filter(l => l.source === src);
      expect(pair.some(l => l.account === ACCOUNTS.payable[0])).toBe(true);
      expect(pair.some(l => l.account === ACCOUNTS.prepayment[0] || l.account === ACCOUNTS.revenue[0] || l.account === ACCOUNTS.outputVat[0])).toBe(false);
    }
  });

  it('P0 Fail-Open: 退税/调汇非有限金额及国内增值税发票/专票缺税额或税率显式抛 DATA_INVALID', () => {
    const base = createMistState(ctx, 'empty');
    base.exportRebate = { rates: [], claims: [{ id: 'rb-bad', code: 'RB-BAD', customsId: 'c1', customsCode: 'C1', declarationNo: 'D1', shipmentId: 's1', shipmentCode: 'S1', orderIds: [], hsCode: '6203', exportDate: '2026-10-01', rateId: 'r1', rate: '13', lines: [], taxable: 100, expected: Number.NaN, filedAt: '2026-10-10', batchRef: 'B1', fileIds: [], note: '', state: 'filed', receipts: [], createdAt: '2026-10-10T00:00:00Z', actor: '财务' }] };
    expect(() => monthlyVouchers(base, '2026-10')).toThrow('应退税额');

    const reval = createMistState(ctx, 'empty');
    reval.fxRevaluations = [{ id: 'rv-1', code: 'RV-1', month: '2026-10', monthEnd: '2026-10-31', lines: [{ kind: 'bank', ref: 'ACC-1', currency: 'USD', amount: 100, bookRate: '7', closingRate: '7.1', diff: Number.NaN }], totalDiff: 0, createdAt: '2026-10-31T00:00:00Z', actor: '财务' }] as any;
    expect(() => monthlyVouchers(reval, '2026-10')).toThrow('汇兑差');

    const invBad = createMistState(ctx, 'empty');
    invBad.invoices = [{ id: 'i-1', code: 'INV-1', customer: '客户', currency: 'CNY', amount: 113, open: 113, status: 'sent', due: '2026-10-30', issuedAt: '2026-10-10', invoiceKind: 'domestic_vat' } as any];
    expect(() => monthlyVouchers(invBad, '2026-10')).toThrow('缺少有效税额');

    const billBad = createMistState(ctx, 'empty');
    billBad.payables = { bills: [{ id: 'b-1', code: 'AP-1', supplierId: 's1', supplier: '供应商', invoiceNo: 'V1', invoiceDate: '2026-10-10', currency: 'CNY', amount: 113, taxAmount: undefined as any, invoiceType: 'vat-special', lines: [], terms: [], due: '2026-10-30', dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: '2026-10-10T00:00:00Z', registeredBy: '财务' }], payments: [], allocations: [], plans: [], requests: [], reversals: [], settlements: [], deductions: [], prepaymentMoves: [] };
    expect(() => monthlyVouchers(billBad, '2026-10')).toThrow('缺少有效税额');
  });

  it('P2-8: voucherRow 防公式注入并保留数值/合法负数；拦阻非有限调汇原币金额、非 CNY 国内增值税发票及核准超应退退税', () => {
    // 1) voucherRow 公式注入转义 + 保留数值与合法负数
    const row = voucherRow({
      date: '2026-10-15',
      no: '记-0001',
      summary: '  =HYPERLINK("http://example.invalid","x")',
      account: '+1002',
      accountName: '-1+1',
      currency: '@USD',
      amount: -123.45,
      rate: 7.15,
      debit: null,
      credit: 882.67,
      source: '\t=CMD|\'calc\'',
    });
    expect(row[2]).toBe('\'  =HYPERLINK("http://example.invalid","x")');
    expect(row[3]).toBe('\'+1002');
    expect(row[4]).toBe('\'-1+1');
    expect(row[5]).toBe('\'@USD');
    expect(row[6]).toBe(-123.45);
    expect(row[7]).toBe(7.15);
    expect(row[8]).toBe('');
    expect(row[9]).toBe(882.67);
    expect(row[10]).toBe('\'\t=CMD|\'calc\'');

    // 字符串形式合法负数保持不转义，CR 前缀需转义
    const row2 = voucherRow({
      date: '2026-10-15', no: '记-0002', summary: '-123.45', account: '1002',
      accountName: '\r=1+1', currency: 'CNY', amount: 100, rate: 1, debit: 100, credit: null, source: 'SRC-1',
    });
    expect(row2[2]).toBe('-123.45');
    expect(row2[4]).toBe('\'\r=1+1');

    // 2) 期末调汇 l.amount 非有限值显式抛 DATA_INVALID
    const badRevalAmount = createMistState(ctx, 'empty');
    badRevalAmount.fxRevaluations = [{
      id: 'rv-amt', code: 'RV-AMT', month: '2026-10', monthEnd: '2026-10-31',
      lines: [{ kind: 'bank', ref: 'ACC-1', currency: 'USD', amount: Number.NaN, bookRate: '7', closingRate: '7.1', diff: 10 }],
      currencies: [], unrealized: 10, realized: 0, total: 10, note: '', createdAt: '2026-10-31T00:00:00Z', actor: '财务',
    }] as any;
    expect(() => monthlyVouchers(badRevalAmount, '2026-10')).toThrow('原币金额缺失或无效');

    // 3) domestic_vat 发票币种非 CNY 显式抛 DATA_INVALID
    const badDomCurrency = createMistState(ctx, 'empty');
    badDomCurrency.invoices = [{
      id: 'dvi-usd', code: 'DVI-USD', orderId: 'o1', order: 'SO-1', customer: '测试客户',
      currency: 'USD', amount: 113, open: 113, due: '2026-11-30', issuedAt: '2026-10-10',
      financeStatus: 'confirmed', invoiceKind: 'domestic_vat', vatRate: 13, taxAmount: 13,
    } as any];
    expect(() => monthlyVouchers(badDomCurrency, '2026-10')).toThrow('币种必须为 CNY');

    // 4) domestic_vat 贷项抵扣币种非 CNY 同样拦阻
    const badDomCredit = createMistState(ctx, 'empty');
    badDomCredit.invoices = [{
      id: 'dvi-usd-2', code: 'DVI-USD-2', orderId: 'o1', order: 'SO-1', customer: '测试客户',
      currency: 'USD', amount: 113, open: 113, due: '2026-11-30', issuedAt: '2026-09-10',
      financeStatus: 'confirmed', invoiceKind: 'domestic_vat', vatRate: 13, taxAmount: 13,
    } as any];
    badDomCredit.platform.creditApplications.push({
      id: 'ca-bad', creditId: 'cn-bad', invoiceId: 'dvi-usd-2', amount: 10, at: '2026-10-12T02:00:00Z', actor: '财务',
    } as any);
    expect(() => monthlyVouchers(badDomCredit, '2026-10')).toThrow('币种必须为 CNY');

    // 5) 出口退税核准金额超过应退税额时显式抛 DATA_INVALID
    const badRebate = createMistState(ctx, 'empty');
    badRebate.exportRebate = {
      rates: [],
      claims: [{
        id: 'rb-over', code: 'RB-OVER', customsId: 'c1', customsCode: 'C1', declarationNo: 'D1',
        shipmentId: 's1', shipmentCode: 'S1', orderIds: [], hsCode: '6203', exportDate: '2026-10-01',
        rateId: 'r1', rate: '13', lines: [], taxable: 1000, expected: 130, filedAt: '2026-10-05',
        approved: { date: '2026-10-12', amount: 150, ref: 'APPR-OVER', reason: '超额异常', at: '2026-10-12T02:00:00Z', actor: '财务' },
        batchRef: 'B1', fileIds: [], note: '', state: 'approved', receipts: [], createdAt: '2026-10-05T00:00:00Z', actor: '财务',
      }],
    };
    expect(() => monthlyVouchers(badRebate, '2026-10')).toThrow('核准金额超过应退税额');
  });
});

describe('Wave 142 Pack D: 国内增值税部分退税/冲减累计拆分与尾笔轧差', () => {
  const toMinor = (v: number | null) => Math.round((v || 0) * 100);
  const assertAllBalancedAndNonNegative = (rows: ReturnType<typeof monthlyVouchers>) => {
    for (const row of rows) {
      expect(row.amount).toBeGreaterThanOrEqual(0);
      if (row.debit !== null) expect(row.debit).toBeGreaterThanOrEqual(0);
      if (row.credit !== null) expect(row.credit).toBeGreaterThanOrEqual(0);
    }
    for (const no of new Set(rows.map(l => l.no))) {
      const voucher = rows.filter(l => l.no === no);
      const dr = voucher.reduce((s, l) => s + toMinor(l.debit), 0);
      const cr = voucher.reduce((s, l) => s + toMinor(l.credit), 0);
      expect(dr).toBe(cr);
    }
  };
  const netDebitMinor = (rows: ReturnType<typeof monthlyVouchers>, acc: string) =>
    rows.filter(l => l.account === acc).reduce((s, l) => s + toMinor(l.debit) - toMinor(l.credit), 0);
  const makeDomesticInvoice = (overrides: Record<string, unknown> = {}) => ({
    id: 'dvi-10',
    code: 'DVI-10',
    orderId: 'o-dom',
    order: 'SO-DOM-10',
    customerId: 'c-dom',
    customer: '华东客户',
    due: '2026-11-30',
    issuedAt: '2026-10-01',
    amount: 10,
    open: 10,
    currency: 'CNY',
    financeStatus: 'confirmed',
    invoiceKind: 'domestic_vat',
    vatRate: 13,
    taxAmount: 1.15,
    vatInvoiceNo: '26310010',
    ...overrides,
  });

  it('10.00 CNY / 13% 分两次各退 5.00（同月与跨月）累计 net=8.85、tax=1.15 精确归零', () => {
    // 1) 同月两次各退 5.00（贷项退款 + 贷项抵扣）
    const sameMonth = createMistState(ctx, 'empty');
    sameMonth.invoices.push(makeDomesticInvoice() as any);
    sameMonth.platform.credits.push(
      { id: 'cn-1', code: 'CN-1', claimId: 'cl-1', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 5, createdAt: '2026-10-05T02:00:00Z' } as any,
      { id: 'cn-2', code: 'CN-2', claimId: 'cl-2', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 5, createdAt: '2026-10-06T02:00:00Z' } as any,
    );
    sameMonth.platform.creditApplications.push(
      { id: 'ca-1', creditId: 'cn-1', invoiceId: 'dvi-10', amount: 5, at: '2026-10-05T04:00:00Z', actor: '林舒' } as any,
      { id: 'ca-2', creditId: 'cn-2', invoiceId: 'dvi-10', amount: 5, at: '2026-10-12T04:00:00Z', actor: '林舒' } as any,
    );

    const oct = monthlyVouchers(sameMonth, '2026-10');
    assertAllBalancedAndNonNegative(oct);
    expect(oct.filter(l => l.source === 'CN-1').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 4.42, null],
      [ACCOUNTS.outputVat[0], 0.58, null],
      [ACCOUNTS.receivable[0], null, 5],
    ]);
    expect(oct.filter(l => l.source === 'CN-2').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 4.43, null],
      [ACCOUNTS.outputVat[0], 0.57, null],
      [ACCOUNTS.receivable[0], null, 5],
    ]);
    expect(netDebitMinor(oct, ACCOUNTS.revenue[0])).toBe(0);
    expect(netDebitMinor(oct, ACCOUNTS.outputVat[0])).toBe(0);
    expect(netDebitMinor(oct, ACCOUNTS.receivable[0])).toBe(0);

    // 2) 跨月两次各退 5.00（2026-10 退 5.00，2026-11 退 5.00）
    const crossMonth = createMistState(ctx, 'empty');
    crossMonth.invoices.push(makeDomesticInvoice() as any);
    crossMonth.platform.credits.push(
      { id: 'cn-x1', code: 'CN-X1', claimId: 'cl-1', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 5, createdAt: '2026-10-05T02:00:00Z' } as any,
      { id: 'cn-x2', code: 'CN-X2', claimId: 'cl-2', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 5, createdAt: '2026-11-05T02:00:00Z' } as any,
    );
    crossMonth.platform.creditApplications.push(
      { id: 'ca-x1', creditId: 'cn-x1', paymentId: 'pay-x1', amount: 5, at: '2026-10-10T02:00:00Z', actor: '林舒' } as any,
      { id: 'ca-x2', creditId: 'cn-x2', paymentId: 'pay-x2', amount: 5, at: '2026-11-10T02:00:00Z', actor: '林舒' } as any,
    );
    crossMonth.payments.push(
      { id: 'pay-x1', code: 'PV-X1', date: '2026-10-10', payee: '华东客户', amount: 5, currency: 'CNY', ref: '退款1' },
      { id: 'pay-x2', code: 'PV-X2', date: '2026-11-10', payee: '华东客户', amount: 5, currency: 'CNY', ref: '退款2' },
    );
    const octX = monthlyVouchers(crossMonth, '2026-10');
    const novX = monthlyVouchers(crossMonth, '2026-11');
    assertAllBalancedAndNonNegative(octX);
    assertAllBalancedAndNonNegative(novX);
    expect(octX.filter(l => l.source === 'PV-X1').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 4.42, null],
      [ACCOUNTS.outputVat[0], 0.58, null],
      [ACCOUNTS.bank[0], null, 5],
    ]);
    expect(novX.filter(l => l.source === 'PV-X2').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 4.43, null],
      [ACCOUNTS.outputVat[0], 0.57, null],
      [ACCOUNTS.bank[0], null, 5],
    ]);
    const combinedX = [...octX, ...novX];
    expect(netDebitMinor(combinedX, ACCOUNTS.revenue[0])).toBe(0);
    expect(netDebitMinor(combinedX, ACCOUNTS.outputVat[0])).toBe(0);
  });

  it('分 3 次不均等冲减（3.33 + 3.33 + 3.34）与红冲更正/退货退款/贷项抵扣混合顺序均精确归零且与输入顺序无关', () => {
    const buildMixed = (reverseOrder: boolean) => {
      const state = createMistState(ctx, 'empty');
      state.invoices.push(makeDomesticInvoice({
        writeoffs: [
          { id: 'wo-2', kind: 'correction', currency: 'CNY', amount: 3.33, reason: '红冲更正', at: '2026-10-12T04:00:00Z', actor: '林舒' },
        ],
      }) as any);
      const credits = [
        { id: 'cn-1', code: 'CN-M1', claimId: 'cl-1', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 3.33, createdAt: '2026-10-08T02:00:00Z' },
        { id: 'cn-3', code: 'CN-M3', claimId: 'cl-3', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 3.34, createdAt: '2026-10-15T02:00:00Z' },
      ];
      const apps = [
        { id: 'ca-1', creditId: 'cn-1', invoiceId: 'dvi-10', amount: 3.33, at: '2026-10-08T04:00:00Z', actor: '林舒' },
        { id: 'ca-3', creditId: 'cn-3', paymentId: 'pay-3', amount: 3.34, at: '2026-10-15T04:00:00Z', actor: '林舒' },
      ];
      const payments = [
        { id: 'pay-3', code: 'PV-M3', date: '2026-10-15', payee: '华东客户', amount: 3.34, currency: 'CNY', ref: '尾笔退货退款' },
      ];
      state.platform.credits.push(...(reverseOrder ? [...credits].reverse() : credits) as any);
      state.platform.creditApplications.push(...(reverseOrder ? [...apps].reverse() : apps) as any);
      state.payments.push(...(reverseOrder ? [...payments].reverse() : payments));
      return state;
    };

    const forward = monthlyVouchers(buildMixed(false), '2026-10');
    const reversed = monthlyVouchers(buildMixed(true), '2026-10');
    assertAllBalancedAndNonNegative(forward);
    assertAllBalancedAndNonNegative(reversed);

    // 乱序输入产出完全一致的拆分金额与科目
    expect(reversed.map(l => [l.date, l.source, l.account, l.debit, l.credit]))
      .toEqual(forward.map(l => [l.date, l.source, l.account, l.debit, l.credit]));

    // 逐笔断言：3.33 -> (2.95, 0.38), 3.33 -> (2.94, 0.39), 3.34 -> 尾笔轧差 (2.96, 0.38)
    expect(forward.filter(l => l.source === 'CN-M1').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 2.95, null],
      [ACCOUNTS.outputVat[0], 0.38, null],
      [ACCOUNTS.receivable[0], null, 3.33],
    ]);
    const corrNo = forward.find(l => l.summary.startsWith('红冲更正'))!.no;
    expect(forward.filter(l => l.no === corrNo).map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 2.94, null],
      [ACCOUNTS.outputVat[0], 0.39, null],
      [ACCOUNTS.receivable[0], null, 3.33],
    ]);
    expect(forward.filter(l => l.source === 'PV-M3').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 2.96, null],
      [ACCOUNTS.outputVat[0], 0.38, null],
      [ACCOUNTS.bank[0], null, 3.34],
    ]);
    expect(netDebitMinor(forward, ACCOUNTS.revenue[0])).toBe(0);
    expect(netDebitMinor(forward, ACCOUNTS.outputVat[0])).toBe(0);
  });

  it('乱序输入（多笔红冲与贷项抵扣打乱排列）保持确定性且全额单笔退/0% 税率表现正确', () => {
    // 1) 多笔同/跨日乱序 writeoffs 与 creditApplications
    const makeShuffled = (woOrder: number[], caOrder: number[]) => {
      const state = createMistState(ctx, 'empty');
      const allWriteoffs = [
        { id: 'wo-a', kind: 'correction', currency: 'CNY', amount: 2.01, reason: 'A', at: '2026-10-05T02:00:00Z', actor: '林舒' },
        { id: 'wo-b', kind: 'correction', currency: 'CNY', amount: 2.99, reason: 'B', at: '2026-10-09T02:00:00Z', actor: '林舒' },
      ];
      const allCredits = [
        { id: 'cn-a', code: 'CN-SA', claimId: 'cl-a', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 1.50, createdAt: '2026-10-04T02:00:00Z' },
        { id: 'cn-b', code: 'CN-SB', claimId: 'cl-b', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 3.50, createdAt: '2026-10-12T02:00:00Z' },
      ];
      const allApps = [
        { id: 'ca-a', creditId: 'cn-a', invoiceId: 'dvi-10', amount: 1.50, at: '2026-10-04T02:00:00Z', actor: '林舒' },
        { id: 'ca-b', creditId: 'cn-b', invoiceId: 'dvi-10', amount: 3.50, at: '2026-10-12T02:00:00Z', actor: '林舒' },
      ];
      state.invoices.push(makeDomesticInvoice({ writeoffs: woOrder.map(i => allWriteoffs[i]) }) as any);
      state.platform.credits.push(...(caOrder.map(i => allCredits[i]) as any));
      state.platform.creditApplications.push(...(caOrder.map(i => allApps[i]) as any));
      return monthlyVouchers(state, '2026-10');
    };
    const r1 = makeShuffled([0, 1], [0, 1]);
    const r2 = makeShuffled([1, 0], [1, 0]);
    assertAllBalancedAndNonNegative(r1);
    assertAllBalancedAndNonNegative(r2);
    expect(r2.map(l => [l.date, l.summary, l.account, l.debit, l.credit]))
      .toEqual(r1.map(l => [l.date, l.summary, l.account, l.debit, l.credit]));
    expect(netDebitMinor(r1, ACCOUNTS.revenue[0])).toBe(0);
    expect(netDebitMinor(r1, ACCOUNTS.outputVat[0])).toBe(0);

    // 2) 单笔全额退 + 0% 税率
    const single = createMistState(ctx, 'empty');
    single.invoices.push(
      makeDomesticInvoice({ id: 'dvi-s1', code: 'DVI-S1', amount: 10, vatRate: 13, taxAmount: 1.15 }) as any,
      makeDomesticInvoice({ id: 'dvi-s0', code: 'DVI-S0', amount: 10, vatRate: 0, taxAmount: 0 }) as any,
    );
    single.platform.credits.push(
      { id: 'cn-s1', code: 'CN-S1', claimId: 'cl-s1', sourceInvoiceId: 'dvi-s1', customerId: 'c-dom', currency: 'CNY', amount: 10, createdAt: '2026-10-08T02:00:00Z' } as any,
      { id: 'cn-s0', code: 'CN-S0', claimId: 'cl-s0', sourceInvoiceId: 'dvi-s0', customerId: 'c-dom', currency: 'CNY', amount: 10, createdAt: '2026-10-08T02:00:00Z' } as any,
    );
    single.platform.creditApplications.push(
      { id: 'ca-s1', creditId: 'cn-s1', invoiceId: 'dvi-s1', amount: 10, at: '2026-10-08T04:00:00Z', actor: '林舒' } as any,
      { id: 'ca-s0', creditId: 'cn-s0', invoiceId: 'dvi-s0', amount: 10, at: '2026-10-08T04:00:00Z', actor: '林舒' } as any,
    );
    const singleRows = monthlyVouchers(single, '2026-10');
    assertAllBalancedAndNonNegative(singleRows);
    expect(singleRows.filter(l => l.source === 'CN-S1').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 8.85, null],
      [ACCOUNTS.outputVat[0], 1.15, null],
      [ACCOUNTS.receivable[0], null, 10],
    ]);
    expect(singleRows.filter(l => l.source === 'CN-S0').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 10, null],
      [ACCOUNTS.receivable[0], null, 10],
    ]);
    expect(netDebitMinor(singleRows, ACCOUNTS.revenue[0])).toBe(0);
    expect(netDebitMinor(singleRows, ACCOUNTS.outputVat[0])).toBe(0);
  });

  it('落库 taxAmount 与公式值存在 1 分差异（1.16 / 1.14）或极端 0 税额时尾笔轧差精确归零且无负税额', () => {
    for (const [taxAmount, firstNet, firstTax, secondNet, secondTax] of [
      [1.16, 4.42, 0.58, 4.42, 0.58], // 比公式 1.15 高 1 分：8.84 + 1.16
      [1.14, 4.42, 0.58, 4.44, 0.56], // 比公式 1.15 低 1 分：8.86 + 1.14
      [0.01, 4.99, 0.01, 5.00, 0.00], // 极端低税额钳制，绝不产生负税额
      [0.00, 5.00, 0.00, 5.00, 0.00], // vatRate=13 但落库 taxAmount=0，绝不虚构销项税
    ] as const) {
      const state = createMistState(ctx, 'empty');
      state.invoices.push(makeDomesticInvoice({ taxAmount }) as any);
      state.platform.credits.push(
        { id: 'cn-1', code: 'CN-D1', claimId: 'cl-1', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 5, createdAt: '2026-10-05T02:00:00Z' } as any,
        { id: 'cn-2', code: 'CN-D2', claimId: 'cl-2', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 5, createdAt: '2026-10-12T02:00:00Z' } as any,
      );
      state.platform.creditApplications.push(
        { id: 'ca-1', creditId: 'cn-1', invoiceId: 'dvi-10', amount: 5, at: '2026-10-05T04:00:00Z', actor: '林舒' } as any,
        { id: 'ca-2', creditId: 'cn-2', invoiceId: 'dvi-10', amount: 5, at: '2026-10-12T04:00:00Z', actor: '林舒' } as any,
      );
      const rows = monthlyVouchers(state, '2026-10');
      assertAllBalancedAndNonNegative(rows);
      const c1 = rows.filter(l => l.source === 'CN-D1');
      const c2 = rows.filter(l => l.source === 'CN-D2');
      expect(toMinor(c1.find(l => l.account === ACCOUNTS.revenue[0])?.debit ?? 0)).toBe(Math.round(firstNet * 100));
      expect(toMinor(c1.find(l => l.account === ACCOUNTS.outputVat[0])?.debit ?? 0)).toBe(Math.round(firstTax * 100));
      expect(toMinor(c2.find(l => l.account === ACCOUNTS.revenue[0])?.debit ?? 0)).toBe(Math.round(secondNet * 100));
      expect(toMinor(c2.find(l => l.account === ACCOUNTS.outputVat[0])?.debit ?? 0)).toBe(Math.round(secondTax * 100));
      expect(netDebitMinor(rows, ACCOUNTS.revenue[0])).toBe(0);
      expect(netDebitMinor(rows, ACCOUNTS.outputVat[0])).toBe(0);
      expect(netDebitMinor(rows, ACCOUNTS.receivable[0])).toBe(0);
    }
  });

  it('超额冲减、部分冲减后冲回再补退及 0.01 分级边界均借贷平衡且无负税额', () => {
    // 1) 超额冲减（6.00 + 6.00 > 10.00）：发票内 4.00 轧差清零，超额 2.00 独立拆分
    const over = createMistState(ctx, 'empty');
    over.invoices.push(makeDomesticInvoice() as any);
    over.platform.credits.push(
      { id: 'cn-o1', code: 'CN-O1', claimId: 'cl-1', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 6, createdAt: '2026-10-05T02:00:00Z' } as any,
      { id: 'cn-o2', code: 'CN-O2', claimId: 'cl-2', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 6, createdAt: '2026-10-12T02:00:00Z' } as any,
    );
    over.platform.creditApplications.push(
      { id: 'ca-o1', creditId: 'cn-o1', invoiceId: 'dvi-10', amount: 6, at: '2026-10-05T04:00:00Z', actor: '林舒' } as any,
      { id: 'ca-o2', creditId: 'cn-o2', invoiceId: 'dvi-10', amount: 6, at: '2026-10-12T04:00:00Z', actor: '林舒' } as any,
    );
    const overRows = monthlyVouchers(over, '2026-10');
    assertAllBalancedAndNonNegative(overRows);
    // 第一笔 6.00 -> (5.31, 0.69)；第二笔内含 4.00 轧差 (3.54, 0.46) + 超额 2.00 拆分 (1.77, 0.23) = (5.31, 0.69)
    expect(overRows.filter(l => l.source === 'CN-O1').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 5.31, null],
      [ACCOUNTS.outputVat[0], 0.69, null],
      [ACCOUNTS.receivable[0], null, 6],
    ]);
    expect(overRows.filter(l => l.source === 'CN-O2').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 5.31, null],
      [ACCOUNTS.outputVat[0], 0.69, null],
      [ACCOUNTS.receivable[0], null, 6],
    ]);

    // 2) 部分冲减后冲回再补退：10.00 -> 红冲 5.00 (4.42/0.58) -> 红冲 5.00 (4.43/0.57) -> 冲回第一笔 (4.42/0.58) -> 再退 5.00 (4.42/0.58)
    const cycle = createMistState(ctx, 'empty');
    cycle.invoices.push(makeDomesticInvoice({
      writeoffs: [
        {
          id: 'wo-c1', kind: 'correction', currency: 'CNY', amount: 5, reason: '第一次红冲',
          at: '2026-10-05T02:00:00Z', actor: '林舒',
          reversed: { at: '2026-10-12T02:00:00Z', actor: '林舒', reason: '撤销第一次红冲' },
        },
        {
          id: 'wo-c2', kind: 'correction', currency: 'CNY', amount: 5, reason: '第二次红冲',
          at: '2026-10-08T02:00:00Z', actor: '林舒',
        },
      ],
    }) as any);
    cycle.platform.credits.push(
      { id: 'cn-c3', code: 'CN-C3', claimId: 'cl-3', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 5, createdAt: '2026-10-15T02:00:00Z' } as any,
    );
    cycle.platform.creditApplications.push(
      { id: 'ca-c3', creditId: 'cn-c3', invoiceId: 'dvi-10', amount: 5, at: '2026-10-15T04:00:00Z', actor: '林舒' } as any,
    );
    const cycleRows = monthlyVouchers(cycle, '2026-10');
    assertAllBalancedAndNonNegative(cycleRows);
    const wo1Lines = cycleRows.filter(l => l.date === '2026-10-05' && l.source === 'DVI-10');
    const wo1RevLines = cycleRows.filter(l => l.date === '2026-10-12' && l.source === 'DVI-10');
    expect(wo1Lines.map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 4.42, null],
      [ACCOUNTS.outputVat[0], 0.58, null],
      [ACCOUNTS.receivable[0], null, 5],
    ]);
    // 冲回凭证与原凭证精确镜像对称
    expect(wo1RevLines.map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.receivable[0], 5, null],
      [ACCOUNTS.revenue[0], null, 4.42],
      [ACCOUNTS.outputVat[0], null, 0.58],
    ]);
    // 再补退 5.00 后整张发票 6001 / 2221.01.02 / 1122 严格归零
    expect(cycleRows.filter(l => l.source === 'CN-C3').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 4.42, null],
      [ACCOUNTS.outputVat[0], 0.58, null],
      [ACCOUNTS.receivable[0], null, 5],
    ]);
    expect(netDebitMinor(cycleRows, ACCOUNTS.revenue[0])).toBe(0);
    expect(netDebitMinor(cycleRows, ACCOUNTS.outputVat[0])).toBe(0);
    expect(netDebitMinor(cycleRows, ACCOUNTS.receivable[0])).toBe(0);

    // 3) 0.01 分级边界（0.01 + 0.04 + 9.95 = 10.00）无零额行、借贷平且累计归零
    const tiny = createMistState(ctx, 'empty');
    tiny.invoices.push(makeDomesticInvoice() as any);
    tiny.platform.credits.push(
      { id: 'cn-t1', code: 'CN-T1', claimId: 'cl-1', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 0.01, createdAt: '2026-10-02T02:00:00Z' } as any,
      { id: 'cn-t2', code: 'CN-T2', claimId: 'cl-2', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 0.04, createdAt: '2026-10-03T02:00:00Z' } as any,
      { id: 'cn-t3', code: 'CN-T3', claimId: 'cl-3', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 9.95, createdAt: '2026-10-04T02:00:00Z' } as any,
    );
    tiny.platform.creditApplications.push(
      { id: 'ca-t1', creditId: 'cn-t1', invoiceId: 'dvi-10', amount: 0.01, at: '2026-10-02T04:00:00Z', actor: '林舒' } as any,
      { id: 'ca-t2', creditId: 'cn-t2', invoiceId: 'dvi-10', amount: 0.04, at: '2026-10-03T04:00:00Z', actor: '林舒' } as any,
      { id: 'ca-t3', creditId: 'cn-t3', invoiceId: 'dvi-10', amount: 9.95, at: '2026-10-04T04:00:00Z', actor: '林舒' } as any,
    );
    const tinyRows = monthlyVouchers(tiny, '2026-10');
    assertAllBalancedAndNonNegative(tinyRows);
    expect(tinyRows.every(l => l.amount > 0)).toBe(true);
    expect(netDebitMinor(tinyRows, ACCOUNTS.revenue[0])).toBe(0);
    expect(netDebitMinor(tinyRows, ACCOUNTS.outputVat[0])).toBe(0);
    expect(netDebitMinor(tinyRows, ACCOUNTS.receivable[0])).toBe(0);
  });

  it('NIT-2: 无关历史月份与出口 export_ci 异常 writeoff 不误伤当月；当月 domestic_vat 非法税额/税率/冲减金额统一抛 DATA_INVALID', () => {
    // 1) 无关历史月份（2026-09）的 domestic_vat 坏数据 + 出口 export_ci 发票异常 writeoff（负数 / NaN）均不误伤 2026-10 正常导出
    const isolated = createMistState(ctx, 'empty');
    isolated.invoices.push(
      makeDomesticInvoice({
        id: 'dvi-hist-bad', code: 'DVI-HIST-BAD', issuedAt: '2026-08-01',
        writeoffs: [
          { id: 'wo-hist-nan', kind: 'correction', currency: 'CNY', amount: Number.NaN, reason: '历史脏数据', at: '2026-09-10T02:00:00Z', actor: '林舒' },
          { id: 'wo-hist-neg', kind: 'correction', currency: 'CNY', amount: -5, reason: '历史负额', at: '2026-09-11T02:00:00Z', actor: '林舒' },
        ],
      }) as any,
      {
        id: 'ci-exp-bad', code: 'CI-EXP-BAD', orderId: 'o-exp', order: 'SO-EXP', customerId: 'c-exp', customer: '海外客户',
        due: '2026-11-30', issuedAt: '2026-08-01', amount: 100, open: 100, currency: 'USD', financeStatus: 'confirmed',
        writeoffs: [
          { id: 'wo-exp-nan', kind: 'correction', currency: 'USD', amount: Number.NaN, reason: '出口历史脏数据', at: '2026-09-12T02:00:00Z', actor: '林舒' },
          { id: 'wo-exp-neg', kind: 'correction', currency: 'USD', amount: -10, reason: '出口负额', at: '2026-09-13T02:00:00Z', actor: '林舒' },
        ],
      } as any,
      makeDomesticInvoice({ id: 'dvi-ok', code: 'DVI-OK', issuedAt: '2026-10-05' }) as any,
    );
    const okRows = monthlyVouchers(isolated, '2026-10');
    assertAllBalancedAndNonNegative(okRows);
    expect(okRows.filter(l => l.source === 'DVI-OK').length).toBe(3);

    // 2) 当月 domestic_vat 异常统一抛 DATA_INVALID（而非 VALIDATION）
    const expectDataInvalid = (state: ReturnType<typeof createMistState>, pattern: RegExp) => {
      try {
        monthlyVouchers(state, '2026-10');
        throw new Error('Expected DATA_INVALID');
      } catch (err: any) {
        expect(err?.code).toBe('DATA_INVALID');
        expect(String(err?.message)).toMatch(pattern);
      }
    };

    const withOctWriteoff = (invOverrides: Record<string, unknown>, woOverrides: Record<string, unknown> = {}) => {
      const s = createMistState(ctx, 'empty');
      s.invoices.push(makeDomesticInvoice({
        issuedAt: '2026-09-01',
        ...invOverrides,
        writeoffs: [{ id: 'wo-bad', kind: 'correction', currency: 'CNY', amount: 5, reason: '测试', at: '2026-10-10T02:00:00Z', actor: '林舒', ...woOverrides }],
      }) as any);
      return s;
    };

    expectDataInvalid(withOctWriteoff({ taxAmount: undefined }), /缺少有效税额/);
    expectDataInvalid(withOctWriteoff({ taxAmount: -0.01 }), /缺少有效税额/);
    expectDataInvalid(withOctWriteoff({ vatRate: 101 }), /缺少有效税率/);
    expectDataInvalid(withOctWriteoff({ vatRate: 13.123 }), /缺少有效税率/);
    expectDataInvalid(withOctWriteoff({ vatRate: 0, taxAmount: 1 }), /税率为 0% 但落库税额大于 0/);
    expectDataInvalid(withOctWriteoff({}, { amount: -5 }), /冲减金额无效/);
    expectDataInvalid(withOctWriteoff({}, { amount: Number.NaN }), /冲减金额无效/);
    // 同一当月 domestic_vat 发票另含坏日期冲减时，vatAdjSplits 明确抛 DATA_INVALID（而非 RangeError）
    const mixedBadDate = createMistState(ctx, 'empty');
    mixedBadDate.invoices.push(makeDomesticInvoice({
      issuedAt: '2026-09-01',
      writeoffs: [
        { id: 'wo-ok', kind: 'correction', currency: 'CNY', amount: 5, reason: '当月正常', at: '2026-10-10T02:00:00Z', actor: '林舒' },
        { id: 'wo-bad-date', kind: 'correction', currency: 'CNY', amount: 1, reason: '坏日期', at: 'not-a-date', actor: '林舒' },
      ],
    }) as any);
    expectDataInvalid(mixedBadDate, /调整日期缺失或无效/);
  });

  it('NIT-2: 跨月 payment.reversalOf 配对冲回后再补退精确归零', () => {
    const state = createMistState(ctx, 'empty');
    state.invoices.push(makeDomesticInvoice({ issuedAt: '2026-10-01' }) as any);
    state.platform.credits.push(
      { id: 'cn-r1', code: 'CN-R1', claimId: 'cl-1', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 5, createdAt: '2026-10-05T02:00:00Z' } as any,
      { id: 'cn-r2', code: 'CN-R2', claimId: 'cl-2', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 5, createdAt: '2026-10-08T02:00:00Z' } as any,
      { id: 'cn-r3', code: 'CN-R3', claimId: 'cl-3', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 5, createdAt: '2026-12-05T02:00:00Z' } as any,
    );
    state.platform.creditApplications.push(
      { id: 'ca-r1', creditId: 'cn-r1', paymentId: 'pay-r1', amount: 5, at: '2026-10-05T04:00:00Z', actor: '林舒' } as any,
      { id: 'ca-r2', creditId: 'cn-r2', paymentId: 'pay-r2', amount: 5, at: '2026-10-08T04:00:00Z', actor: '林舒' } as any,
      { id: 'ca-r3', creditId: 'cn-r3', paymentId: 'pay-r3', amount: 5, at: '2026-12-05T04:00:00Z', actor: '林舒' } as any,
    );
    state.payments.push(
      { id: 'pay-r1', code: 'PV-R1', date: '2026-10-05', payee: '华东客户', amount: 5, currency: 'CNY', ref: '退款1' },
      { id: 'pay-r2', code: 'PV-R2', date: '2026-10-08', payee: '华东客户', amount: 5, currency: 'CNY', ref: '退款2' },
      { id: 'pay-r1-rev', code: 'PV-R1-REV', date: '2026-11-02', payee: '华东客户', amount: -5, currency: 'CNY', ref: '退票冲回', reversalOf: 'pay-r1' },
      { id: 'pay-r3', code: 'PV-R3', date: '2026-12-05', payee: '华东客户', amount: 5, currency: 'CNY', ref: '重付补退' },
    );

    const oct = monthlyVouchers(state, '2026-10');
    const nov = monthlyVouchers(state, '2026-11');
    const dec = monthlyVouchers(state, '2026-12');
    assertAllBalancedAndNonNegative(oct);
    assertAllBalancedAndNonNegative(nov);
    assertAllBalancedAndNonNegative(dec);

    // 10 月：PV-R1 (4.42/0.58) + PV-R2 (4.43/0.57)
    expect(oct.filter(l => l.source === 'PV-R1').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 4.42, null],
      [ACCOUNTS.outputVat[0], 0.58, null],
      [ACCOUNTS.bank[0], null, 5],
    ]);
    expect(oct.filter(l => l.source === 'PV-R2').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 4.43, null],
      [ACCOUNTS.outputVat[0], 0.57, null],
      [ACCOUNTS.bank[0], null, 5],
    ]);
    // 11 月：PV-R1-REV 精确镜像恢复 PV-R1 (4.42/0.58)
    expect(nov.filter(l => l.source === 'PV-R1-REV').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.bank[0], 5, null],
      [ACCOUNTS.revenue[0], null, 4.42],
      [ACCOUNTS.outputVat[0], null, 0.58],
    ]);
    // 12 月：补退 PV-R3 末笔轧差 (4.42/0.58)
    expect(dec.filter(l => l.source === 'PV-R3').map(l => [l.account, l.debit, l.credit])).toEqual([
      [ACCOUNTS.revenue[0], 4.42, null],
      [ACCOUNTS.outputVat[0], 0.58, null],
      [ACCOUNTS.bank[0], null, 5],
    ]);
    const all = [...oct, ...nov, ...dec];
    expect(netDebitMinor(all, ACCOUNTS.revenue[0])).toBe(0);
    expect(netDebitMinor(all, ACCOUNTS.outputVat[0])).toBe(0);
    expect(netDebitMinor(all, ACCOUNTS.receivable[0])).toBe(1000);
    expect(netDebitMinor(all, ACCOUNTS.bank[0])).toBe(-1000);
  });

  it('NIT-2: payment.reversalOf 与 writeoff.reversed.at 早于原单日期显式抛 DATA_INVALID', () => {
    const badPay = createMistState(ctx, 'empty');
    badPay.invoices.push(makeDomesticInvoice({ issuedAt: '2026-09-01' }) as any);
    badPay.platform.credits.push(
      { id: 'cn-bp', code: 'CN-BP', claimId: 'cl-bp', sourceInvoiceId: 'dvi-10', customerId: 'c-dom', currency: 'CNY', amount: 5, createdAt: '2026-10-10T02:00:00Z' } as any,
    );
    badPay.platform.creditApplications.push(
      { id: 'ca-bp', creditId: 'cn-bp', paymentId: 'pay-bp', amount: 5, at: '2026-10-10T02:00:00Z', actor: '林舒' } as any,
    );
    badPay.payments.push(
      { id: 'pay-bp', code: 'PV-BP', date: '2026-10-15', payee: '华东客户', amount: 5, currency: 'CNY', ref: '原付款' },
      { id: 'pay-bp-rev', code: 'PV-BP-REV', date: '2026-10-12', payee: '华东客户', amount: -5, currency: 'CNY', ref: '早于原单冲回', reversalOf: 'pay-bp' },
    );
    try {
      monthlyVouchers(badPay, '2026-10');
      throw new Error('Expected DATA_INVALID');
    } catch (err: any) {
      expect(err?.code).toBe('DATA_INVALID');
      expect(String(err?.message)).toMatch(/冲回日期早于原单日期/);
    }

    const badWo = createMistState(ctx, 'empty');
    badWo.invoices.push(makeDomesticInvoice({
      issuedAt: '2026-09-01',
      writeoffs: [
        {
          id: 'wo-early', kind: 'correction', currency: 'CNY', amount: 5, reason: '时序倒挂',
          at: '2026-10-15T02:00:00Z', actor: '林舒',
          reversed: { at: '2026-10-12T02:00:00Z', actor: '林舒', reason: '早于原单冲回' },
        },
      ],
    }) as any);
    try {
      monthlyVouchers(badWo, '2026-10');
      throw new Error('Expected DATA_INVALID');
    } catch (err: any) {
      expect(err?.code).toBe('DATA_INVALID');
      expect(String(err?.message)).toMatch(/冲回日期早于原单日期/);
    }
  });

  it('W158 P1-2/P2-7: leaves settlement CNY columns null when prevPeriodRates is missing (aligned with fxRevaluationPreview) and rejects invalid months', () => {
    const state = createMistState(ctx, 'empty');
    state.bankAccounts = [
      { id: 'ba-usd', code: 'BA-1', name: 'USD', bankName: '中行', accountNo: '1', currency: 'USD', openingBalance: 1000, openingDate: '2026-09-01' },
      { id: 'ba-cny', code: 'BA-2', name: 'CNY', bankName: '招行', accountNo: '2', currency: 'CNY', openingBalance: 0, openingDate: '2026-09-01' },
    ];
    state.fxRecords = [
      { id: 'fx-s1', code: 'FX-S1', kind: 'settlement', date: '2026-10-15', bankName: '中行', currency: 'USD', amount: 1000, localCurrency: 'CNY', localAmount: 7120, rate: '7.120000', ref: 'FX-FIRST', note: '', fromAccountId: 'ba-usd', toAccountId: 'ba-cny' },
    ];
    // 仅有当月汇率、缺上月末记账汇率时，结汇不得静默回退至当月末汇率
    state.fxPeriodRates = [
      { id: 'r-oct', code: 'FXM-OCT', month: '2026-10', currency: 'USD', rate: '7.20', source: '十月末', createdAt: ctx.now, actor: '林舒' },
    ];
    const settled = monthlyVouchers(state, '2026-10').filter(l => l.summary.startsWith('结汇 '));
    expect(settled).toHaveLength(2);
    expect(settled.map(l => [l.account, l.currency, l.rate, l.debit, l.credit])).toEqual([
      ['1002', 'CNY', 1, null, null],
      ['1002', 'USD', null, null, null],
    ]);
    for (const badMonth of ['2026-13', '2026-00', 'bad', '']) {
      expect(() => monthlyVouchers(state, badMonth)).toThrow(
        expect.objectContaining({ code: 'VALIDATION', message: '月份格式无效，应为 YYYY-MM' }),
      );
    }
  });
});
