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
