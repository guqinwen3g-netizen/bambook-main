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
      invoiceDate: '2026-11-12', currency: 'CNY', amount: 11300, taxAmount: 1300, taxRate: '13%',
      lines: [{ purchaseId: 'po-mat', purchaseCode: 'PO-MAT-1', kind: 'material', amount: 11300, awaitingSettlement: true }],
      terms: [], due: '2026-12-12', dueBasis: '月结', fileIds: [], note: '', state: 'open',
      registeredAt: '2026-11-12T04:00:00.000Z', registeredBy: '林舒',
    });
    // 2) 11 月登记的正常非暂挂票据
    state.payables!.bills.push({
      id: 'bill-normal', code: 'AP-NORM-1', supplierId: 'sup-1', supplier: '华盛面料', invoiceNo: 'VAT-N-1',
      invoiceDate: '2026-11-15', currency: 'CNY', amount: 5650, taxAmount: 650, taxRate: '13%',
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
      // 2) 无 sourceInvoiceId，通过 claim.invoiceId 溯源（奇数分 100.01 退款 + 旧格式 ^冲回 冲回）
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
      { id: 'pay-odd-rev', code: 'PAY-261012-01', date: '2026-10-12', payee: '华东品牌', amount: -100.01, currency: 'CNY', ref: '冲回 PV-2026-0102 · 银行退票' },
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

    // 2) claim.invoiceId 兜底奇数分 100.01：借 6001 88.50 + 借 2221.01.02 11.51 / 贷 1002 100.01；旧版 ^冲回 严格对称反向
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
