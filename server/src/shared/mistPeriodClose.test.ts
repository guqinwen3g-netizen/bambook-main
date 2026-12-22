import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, mistCommandPermission, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { assertClosedPeriodsUntouched, monthLocked } from './mistPeriodClose';
import { billRecognizedDate, payablesFxPositions, type SupplierBill } from './mistPayables';
import type { VoucherLine } from './mistVoucherExport';

const ctx = { id: (() => { let n = 0; return () => `pc-${++n}`; })(), now: '2026-11-05T02:00:00Z', actorId: 'fin', actorName: '林舒' } as MistContext;
function setup() {
  let state = createMistState(ctx, 'empty');
  const run = (command: MistCommand) => { const r = applyMistCommand(state, command, ctx); state = r.state; return r.result; };
  run({ type: 'finance.importReceipts', payload: { receipts: [{ date: '2026-09-28', payer: 'Cedar', amount: 100, currency: 'USD', ref: 'SEP' }, { date: '2026-10-28', payer: 'Cedar', amount: 200, currency: 'USD', ref: 'OCT' }] } });
  return { run, get state(): MistState { return state; } };
}
describe('month-end close', () => {
  it('closes months in order and locks every finance fact dated in or before them', () => {
    const f = setup();
    expect(() => f.run({ type: 'finance.period.close', payload: { month: '2026-11', note: '月中' } })).toThrow('已过去');
    f.run({ type: 'finance.period.close', payload: { month: '2026-09', note: '银行余额与流水核对一致' } });
    expect(() => f.run({ type: 'finance.period.close', payload: { month: '2026-11', note: 'x' } })).toThrow('已过去');
    expect(monthLocked(f.state, '2026-08')).toBe(true);
    expect(() => f.run({ type: 'finance.importReceipts', payload: { receipts: [{ date: '2026-09-30', payer: 'X', amount: 1, currency: 'USD', ref: 'LATE' }] } })).toThrow('2026-09 已结账');
    f.run({ type: 'finance.importReceipts', payload: { receipts: [{ date: '2026-10-30', payer: 'X', amount: 1, currency: 'USD', ref: 'OK' }] } });
    f.run({ type: 'finance.period.close', payload: { month: '2026-10', note: '十月核对' } });
    expect(() => f.run({ type: 'finance.payment.save', payload: { date: '2026-10-15', payee: 'Mill', amount: 5, currency: 'USD', ref: '' } })).toThrow('已结账');
    f.run({ type: 'finance.payment.save', payload: { date: '2026-11-03', payee: 'Mill', amount: 5, currency: 'USD', ref: '' } });
  });
  it('reopens only the latest closed month, with the approval permission and a reason', () => {
    const f = setup();
    f.run({ type: 'finance.period.close', payload: { month: '2026-09', note: 'ok' } });
    f.run({ type: 'finance.period.close', payload: { month: '2026-10', note: 'ok' } });
    expect(mistCommandPermission({ type: 'finance.period.reopen', payload: { month: '2026-10', reason: 'x' } })).toBe('invoices:approve:writeoff');
    expect(() => f.run({ type: 'finance.period.reopen', payload: { month: '2026-09', reason: '补登' } })).toThrow('2026-10');
    f.run({ type: 'finance.period.reopen', payload: { month: '2026-10', reason: '漏登一笔到账' } });
    f.run({ type: 'finance.importReceipts', payload: { receipts: [{ date: '2026-10-29', payer: 'X', amount: 3, currency: 'USD', ref: 'FIX' }] } });
    expect(f.state.periodCloses!.map(c => [c.month, !!c.reopened])).toEqual([['2026-09', false], ['2026-10', true]]);
  });
});
describe('closed month locks CI receivable confirmation, rejection and void (by issuedAt month, as vouchers)', () => {
  function withCi(issuedAt: string) {
    const f = setup(), s = f.state as MistState;
    s.fulfillment.shipments.push({ id: 'sh', code: 'SH', customerId: 'c', customer: 'Cedar', domain: 'garment', consignee: 'Cedar', mode: 'sea', portOfLoading: '上海', portOfDischarge: '汉堡', incoterm: 'FOB', plannedDate: '2026-11-25', booking: '', lines: [], note: '', fileIds: [], state: 'ready', requestedBy: '单证', requesterId: 'docs', createdAt: ctx.now } as never);
    s.fulfillment.documents.push({ id: 'ci', shipmentId: 'sh', orderId: 'o', type: 'CI', number: 'CI-OCT', version: 1, title: 'CI', dueDate: '2026-12-01', content: '已核对', fileIds: ['f'], status: 'issued', createdAt: ctx.now, issuedAt: issuedAt + 'T02:00:00Z', actor: '单证', invoiceId: 'inv' });
    s.invoices.push({ id: 'inv', code: 'CI-OCT', orderId: 'o', order: 'SO', customer: 'Cedar', due: '2026-12-01', amount: 100, open: 0, currency: 'USD', financeStatus: 'pending', sourceDocumentId: 'ci', issuedAt });
    return f;
  }
  const confirm = { type: 'finance.receivable.confirm', payload: { invoiceId: 'inv' } } as MistCommand;
  const reject = { type: 'finance.receivable.reject', payload: { invoiceId: 'inv', reason: '金额有误' } } as MistCommand;
  const voidCi = { type: 'fulfillment.documents.void', payload: { id: 'ci', reason: '客户改单' } } as MistCommand;
  it('refuses confirm, reject and void of an October CI once October is closed', () => {
    const f = withCi('2026-10-20');
    f.run({ type: 'finance.period.close', payload: { month: '2026-10', note: '十月核对' } });
    for (const command of [confirm, reject, voidCi]) expect(() => f.run(command)).toThrow(/2026-10 已结账.*请先反结账/);
    expect(f.state.invoices[0]).toMatchObject({ financeStatus: 'pending' });expect(f.state.invoices[0].voidedAt).toBeUndefined();
  });
  it('allows them again after reopening the month', () => {
    const f = withCi('2026-10-20');
    f.run({ type: 'finance.period.close', payload: { month: '2026-10', note: '十月核对' } });
    f.run({ type: 'finance.period.reopen', payload: { month: '2026-10', reason: '十月 CI 待确认' } });
    f.run(confirm);expect(f.state.invoices[0].financeStatus).toBe('confirmed');
    f.run({ type: 'finance.period.close', payload: { month: '2026-10', note: '复结' } });
    expect(() => f.run(voidCi)).toThrow('2026-10 已结账');
    f.run({ type: 'finance.period.reopen', payload: { month: '2026-10', reason: '作废 CI' } });
    f.run(voidCi);expect(f.state.invoices[0].voidedAt).toBeTruthy();
  });
  it('does not lock a CI issued in an open month', () => {
    const f = withCi('2026-11-02');
    f.run({ type: 'finance.period.close', payload: { month: '2026-10', note: '十月核对' } });
    f.run(confirm);expect(f.state.invoices[0].financeStatus).toBe('confirmed');
    f.run(voidCi);expect(f.state.invoices[0].voidedAt).toBeTruthy();
    const g = withCi('2026-11-02');g.run({ type: 'finance.period.close', payload: { month: '2026-10', note: '十月核对' } });
    g.run(reject);expect(g.state.invoices[0].financeStatus).toBe('rejected');
  });
});
describe('monthly voucher export', () => {
  /** 出口退税：演示报关单 + 一张 13% 专票（应退 13,000 CNY），退税流水按真实命令勾稽。 */
  function rebateSetup() {
    let n = 0; const c: MistContext = { id: () => `rv-${++n}`, now: '2026-10-20T02:00:00Z', actorId: 'fin', actorName: '林舒', can: scope => scope === 'sensitive:tax_base' };
    let state = createMistState(c, 'demo');
    state.exportRebate = { rates: [], claims: [] }; state.payables!.bills = [];
    const order = state.orders.find(o => o.code === 'SO-G-2026-017')!, line = state.orderLines.find(l => l.orderId === order.id)!;
    const customs = state.fulfillment.customs.find(x => state.fulfillment.shipments.find(s => s.id === x.shipmentId)?.state === 'departed')!;
    const po = { ...state.fulfillment.purchases[0], id: 'po-017', code: 'PC-017', orderId: order.id, lineId: line.id, kind: 'finished' as const, state: 'approved' as const, quantity: 500 };
    state.fulfillment.purchases = state.fulfillment.purchases.filter(p => p.lineId !== line.id);
    state.fulfillment.purchases.push(po);
    state.files.push({ id: 'vat-original', name: 'supplier-invoice.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'test/vat-original', createdAt: c.now });
    const bill: SupplierBill = { invoiceType: 'vat-special', id: 'b1', code: 'AP-b1', supplierId: po.supplierId, supplier: po.supplier, invoiceNo: '0451001', invoiceDate: '2026-10-10', currency: 'CNY',
      amount: 113000, taxAmount: 13000, taxRate: '13%', lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: 'finished', amount: 113000 }], terms: [], due: '2026-11-10', dueBasis: '月结',
      fileIds: ['vat-original'], note: '', state: 'open', registeredAt: c.now, registeredBy: '林舒' };
    state.payables!.bills.push(bill);
    state.invoices.push({ id: 'inv-cny', code: 'INV-CNY', orderId: '', order: '', customer: 'Cedar', customerId: 'customer', due: '2026-11-30', issuedAt: '2026-10-01',
      amount: 13000, open: 13000, currency: 'CNY', opening: { originalAmount: 13000, note: '期初应收', registeredAt: c.now, registeredBy: c.actorName } });
    const run = (command: MistCommand, override?: Partial<MistContext>) => { const out = applyMistCommand(state, command, override ? { ...c, ...override } : c); state = out.state; return out.result as { id: string }; };
    run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-03-20', basis: '财政部 税务总局公告 2020 年第 15 号' } });
    const claimId = run({ type: 'rebate.claim.file', payload: { customsId: customs.id, billIds: ['b1'], filedAt: '2026-10-16', batchRef: 'SB-01', fileIds: ['vat-original'] } }).id;
    const receipt = (date: string, payer: string, amount: number, ref: string) => {
      run({ type: 'finance.importReceipts', payload: { receipts: [{ date, payer, amount, currency: 'CNY', ref }] } });
      return state.receipts.find(r => r.ref === ref)!;
    };
    return { get state() { return state; }, run, claimId, receipt };
  }
  const receiptLines = (rows: VoucherLine[], code: string) => rows.filter(l => l.source === code);
  const balancedByVoucher = (rows: VoucherLine[]) => {
    for (const no of new Set(rows.map(l => l.no))) {
      const voucher = rows.filter(l => l.no === no), sum = (side: 'debit' | 'credit') => voucher.reduce((n, l) => n + Math.round((l[side] || 0) * 100), 0);
      expect(sum('debit')).toBe(sum('credit'));
    }
  };

  it('退税到账贷记应收出口退税，不再做成客户预收；普通客户到账仍是预收账款', async () => {
    const { monthlyVouchers } = await import('./mistVoucherExport');
    const f = rebateSetup();
    const tax = f.receipt('2026-10-16', '国家税务总局上海市税务局', 13000, 'TAX-REF');
    f.run({ type: 'rebate.claim.receive', payload: { id: f.claimId, receiptId: tax.id, amount: 13000 } });
    const customer = f.receipt('2026-10-18', 'Cedar', 7000, 'CUSTOMER');
    const rows = monthlyVouchers(f.state, '2026-10');
    expect(receiptLines(rows, tax.code).map(l => [l.account, l.accountName, l.debit, l.credit])).toEqual([
      ['1002', '银行存款', 13000, null], ['1221.01', '其他应收款-应收出口退税', null, 13000],
    ]);
    expect(receiptLines(rows, customer.code).map(l => [l.account, l.accountName, l.debit, l.credit])).toEqual([
      ['1002', '银行存款', 7000, null], ['2203', '预收账款', null, 7000],
    ]);
    // 退税流水不产生核销、冲回或任何客户侧分录。
    expect(rows.some(l => l.source.startsWith(tax.code) && l.source !== tax.code)).toBe(false);
    expect(rows.filter(l => l.source === tax.code && l.account === '2203')).toEqual([]);
    balancedByVoucher(rows);
  });

  it('部分勾稽的退税流水按金额拆分，剩余部分照常核销且不重复记账', async () => {
    const { monthlyVouchers } = await import('./mistVoucherExport');
    const f = rebateSetup();
    const tax = f.receipt('2026-10-16', '国家税务总局上海市税务局', 20000, 'TAX-REF-PART');
    f.run({ type: 'rebate.claim.receive', payload: { id: f.claimId, receiptId: tax.id, amount: 13000 } });
    // 已勾稽的退税款不能再核销到客户应收。
    expect(() => f.run({ type: 'finance.reconcile', payload: { receiptId: tax.id, invoiceId: 'inv-cny', amount: 13000, payerBasis: '测试代付' } })).toThrow('超出可分配余额');
    f.run({ type: 'finance.reconcile', payload: { receiptId: tax.id, invoiceId: 'inv-cny', amount: 7000, payerBasis: '测试代付' } });
    const rows = monthlyVouchers(f.state, '2026-10'), own = receiptLines(rows, tax.code);
    expect(own.map(l => [l.account, l.debit, l.credit])).toEqual([
      ['1002', 13000, null], ['1221.01', null, 13000], ['1002', 7000, null], ['2203', null, 7000],
    ]);
    expect(rows.filter(l => l.source === `${tax.code}/INV-CNY`).map(l => [l.account, l.debit, l.credit])).toEqual([
      ['2203', 7000, null], ['1122', null, 7000],
    ]);
    expect(rows.filter(l => l.account === '1002').reduce((n, l) => n + Math.round((l.debit || 0) * 100), 0)).toBe(2000000);
    balancedByVoucher(rows);
  });

  it('冲回退税到账勾稽后，该笔流水回到客户预收口径', async () => {
    const { monthlyVouchers } = await import('./mistVoucherExport');
    const f = rebateSetup();
    const tax = f.receipt('2026-10-16', '国家税务总局上海市税务局', 13000, 'TAX-REF-REV');
    const entry = f.run({ type: 'rebate.claim.receive', payload: { id: f.claimId, receiptId: tax.id, amount: 13000 } }).id;
    f.run({ type: 'rebate.claim.reverseReceipt', payload: { id: f.claimId, entryId: entry, reason: '勾错流水' } });
    expect(receiptLines(monthlyVouchers(f.state, '2026-10'), tax.code).map(l => [l.account, l.credit])).toEqual([['1002', null], ['2203', 13000]]);
  });

  it('keeps original amounts when the voucher month has no active rate', async () => {
    const { monthlyVouchers } = await import('./mistVoucherExport');
    const f = setup();
    f.run({ type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'USD', rate: '7.20', source: '九月月末汇率' } });
    const october = () => monthlyVouchers(f.state, '2026-10');
    const unpriced = () => expect(october().map(l => [l.currency, l.amount, l.rate, l.debit, l.credit])).toEqual([
      ['USD', 200, null, null, null], ['USD', 200, null, null, null],
    ]);
    unpriced();
    const current = f.run({ type: 'fxrate.period.save', payload: { month: '2026-10', currency: 'USD', rate: '7.10', source: '十月月末汇率' } });
    expect(october()[0]).toMatchObject({ rate: 7.1, debit: 1420 });
    f.run({ type: 'fxrate.period.void', payload: { id: String(current.id), reason: '当月来源有误' } });
    unpriced();
  });

  it('produces balanced suggested entries with account codes and period-rate CNY', async () => {
    const { monthlyVouchers } = await import('./mistVoucherExport');
    const f = setup();
    (f.state as any).fxPeriodRates = [{ id: 'r', code: 'R', month: '2026-10', currency: 'USD', rate: '7.10', source: '中行', createdAt: '', actor: '' }];
    const lines = monthlyVouchers(f.state, '2026-10');
    expect(lines.map(l => l.account)).toEqual(['1002', '2203']);
    expect(lines[0]).toMatchObject({ currency: 'USD', amount: 200, rate: 7.1, debit: 1420 });
    const sum = (k: 'debit' | 'credit') => lines.reduce((n, l) => n + (l[k] || 0), 0);
    expect(sum('debit')).toBe(sum('credit'));
  });

  it('期末调汇按已登记记录出汇兑损益分录；结汇已实现部分不重复，作废记录不出数', async () => {
    const { monthlyVouchers } = await import('./mistVoucherExport');
    const f = setup();
    const line = (kind: string, ref: string, amount: number, diff: number) => ({ kind, refId: ref, ref, currency: 'USD', amount, bookRate: '7.100000', closingRate: '7.150000', bookCny: 0, closingCny: 0, diff });
    const record = { id: 'rv', code: 'FXR-2026-0001', month: '2026-09', monthEnd: '2026-09-30', note: '', createdAt: '', actor: '林舒',
      lines: [line('bank', 'BA-001 · 美元收款户', 3800, 190), line('receivable', 'CI-1 · Nordic', 6000, 300), line('unapplied', 'R-1 · Nordic', -1000, -50), line('settlement', 'FX-1 · 2026-09-20', 2000, 200)],
      currencies: [], unrealized: 440, realized: 200, total: 640 };
    (f.state as any).fxRevaluations = [record];
    const rows = monthlyVouchers(f.state, '2026-09').filter(l => l.source === 'FXR-2026-0001');
    // 外币银行存款 / 应收按月末汇率调增，待核销到账（负债）调减，差额净额记财务费用-汇兑损益；结汇 200 不重复。
    expect(rows.map(l => [l.date, l.account, l.accountName, l.currency, l.rate, l.debit, l.credit])).toEqual([
      ['2026-09-30', '1002', '银行存款', 'CNY', 1, 190, null],
      ['2026-09-30', '1122', '应收账款', 'CNY', 1, 300, null],
      ['2026-09-30', '2203', '预收账款', 'CNY', 1, null, 50],
      ['2026-09-30', '6603.02', '财务费用-汇兑损益', 'CNY', 1, null, 440],
    ]);
    expect(rows[0].summary).toContain('BA-001 · 美元收款户');
    expect(rows[0].summary).toContain('记账 7.100000 → 月末 7.150000');
    balancedByVoucher(rows);
    // 登记月份之外的调汇记录不出数；作废后不出数。
    expect(monthlyVouchers(f.state, '2026-10').filter(l => l.source === 'FXR-2026-0001')).toEqual([]);
    (f.state as any).fxRevaluations = [{ ...record, voided: { at: '2026-10-01T02:00:00Z', actor: '林舒', reason: '漏登流水' } }];
    expect(monthlyVouchers(f.state, '2026-09').filter(l => l.source === 'FXR-2026-0001')).toEqual([]);
  });

  it('合同预付款记预付账款而不是应付账款；结算确认时预付抵扣转为应付', async () => {
    const { monthlyVouchers } = await import('./mistVoucherExport');
    const f = setup();
    (f.state as any).payables = { bills: [], allocations: [], reversals: [], plans: [], requests: [], deductions: [], prepaymentMoves: [],
      payments: [{ id: 'sp1', paymentId: 'v1', code: 'PAY-1', supplierId: 'sup', supplier: '江阴盛泰', date: '2026-10-05', amount: 5000, currency: 'CNY', reference: '', fileIds: [], note: '', createdAt: '', actor: '', purpose: 'prepayment', purchaseId: 'po1' }],
      settlements: [{ id: 'st1', code: 'ST-1', purchaseId: 'po1', purchaseCode: 'PO-1', supplierId: 'sup', supplier: '江阴盛泰', currency: 'CNY', unit: '米', price: 10, receiptIds: [], quantity: 1000, rejected: 0, amount: 10000, final: true, disputes: [], note: '', fileIds: [], state: 'confirmed', submitterId: '', submittedBy: '', submittedAt: '',
        confirmation: { actorId: 'fin', actor: '林舒', at: '2026-10-20T02:00:00Z', suggestedPrepayment: 5000, prepaymentApplied: 5000, adjustReason: '', note: '' } }] };
    f.state.payments = [{ id: 'v1', code: 'PAY-1', date: '2026-10-05', payee: '江阴盛泰', amount: 5000, currency: 'CNY', ref: '合同预付' }];
    const rows = monthlyVouchers(f.state, '2026-10');
    expect(rows.filter(l => l.source === 'PAY-1').map(l => [l.account, l.debit, l.credit])).toEqual([['1123', 5000, null], ['1002', null, 5000]]);
    expect(rows.filter(l => l.source === 'ST-1').map(l => [l.account, l.debit, l.credit])).toEqual([['2202', 5000, null], ['1123', null, 5000]]);
    // 预付抵扣后 1123 归零；非预付的付款仍是应付账款。
    expect(rows.filter(l => l.account === '1123').reduce((n, l) => n + Math.round((l.debit || 0) * 100) - Math.round((l.credit || 0) * 100), 0)).toBe(0);
    f.state.payments.push({ id: 'v2', code: 'PAY-2', date: '2026-10-06', payee: '物流商', amount: 800, currency: 'CNY', ref: '' });
    expect(monthlyVouchers(f.state, '2026-10').filter(l => l.source === 'PAY-2').map(l => l.account)).toEqual(['2202', '1002']);
    balancedByVoucher(rows);
  });

  it('退税申报确认应收出口退税并贷记应交税费；到账只冲应收出口退税，不重复记账', async () => {
    const { monthlyVouchers } = await import('./mistVoucherExport');
    const f = rebateSetup();
    const code = f.state.exportRebate!.claims[0].code;
    const tax = f.receipt('2026-10-16', '国家税务总局上海市税务局', 13000, 'TAX-REF');
    f.run({ type: 'rebate.claim.receive', payload: { id: f.claimId, receiptId: tax.id, amount: 13000 } });
    const rows = monthlyVouchers(f.state, '2026-10');
    expect(rows.filter(l => l.source === code).map(l => [l.date, l.account, l.accountName, l.debit, l.credit])).toEqual([
      ['2026-10-16', '1221.01', '其他应收款-应收出口退税', 13000, null],
      ['2026-10-16', '2221.01.06', '应交税费-应交增值税(出口退税)', null, 13000],
    ]);
    // 申报借记与到账贷记相抵，1221.01 不留余额。
    expect(rows.filter(l => l.account === '1221.01').reduce((n, l) => n + Math.round((l.debit || 0) * 100) - Math.round((l.credit || 0) * 100), 0)).toBe(0);
    balancedByVoucher(rows);
  });

  it('核准调减与撤回按各自日期冲回应收出口退税；计税金额已脱敏的申报不出数', async () => {
    const { monthlyVouchers } = await import('./mistVoucherExport');
    const f = rebateSetup();
    const code = f.state.exportRebate!.claims[0].code;
    f.run({ type: 'rebate.claim.approve', payload: { id: f.claimId, date: '2026-10-19', amount: 12000, ref: '沪税批 01', reason: '审核调减' } }, { actorId: 'fin-approver', actorName: '周敏' });
    expect(monthlyVouchers(f.state, '2026-10').filter(l => l.source === code).map(l => [l.date, l.account, l.debit, l.credit])).toEqual([
      ['2026-10-16', '1221.01', 13000, null], ['2026-10-16', '2221.01.06', null, 13000],
      ['2026-10-19', '2221.01.06', 1000, null], ['2026-10-19', '1221.01', null, 1000],
    ]);
    const g = rebateSetup();
    g.run({ type: 'rebate.claim.withdraw', payload: { id: g.claimId, reason: '报关单有误' } });
    const withdrawn = monthlyVouchers(g.state, '2026-10').filter(l => l.source === g.state.exportRebate!.claims[0].code);
    expect(withdrawn.map(l => [l.date, l.account, l.debit, l.credit])).toEqual([
      ['2026-10-16', '1221.01', 13000, null], ['2026-10-16', '2221.01.06', null, 13000],
      ['2026-10-20', '2221.01.06', 13000, null], ['2026-10-20', '1221.01', null, 13000],
    ]);
    balancedByVoucher(withdrawn);
    // 无 sensitive:tax_base 的账号拿到的是脱敏投影（金额置 0），不出数、不猜。
    const h = rebateSetup();
    h.state.exportRebate!.claims[0].taxMasked = true;
    expect(monthlyVouchers(h.state, '2026-10').filter(l => l.source === code)).toEqual([]);
  });

  it('结账锁同时拦截已结账月的退税勾稽、期末调汇与订单费用；缺汇率跨币种结汇不出单边不平分录，且结汇按上月末记账汇率转出', async () => {
    const { monthlyVouchers } = await import('./mistVoucherExport');
    const f = setup();
    // 1) 结汇缺汇率时借贷 CNY 均留空（绝不出单边 7120 / null 不平衡凭证）
    f.state.bankAccounts = [
      { id: 'ba-usd', code: 'BA-1', name: 'USD', bankName: '中行', accountNo: '1', currency: 'USD', openingBalance: 1000, openingDate: '2026-09-01' },
      { id: 'ba-cny', code: 'BA-2', name: 'CNY', bankName: '招行', accountNo: '2', currency: 'CNY', openingBalance: 0, openingDate: '2026-09-01' },
    ];
    f.run({ type: 'finance.fx.settle', payload: { date: '2026-10-15', fromAccountId: 'ba-usd', toAccountId: 'ba-cny', amount: 1000, localAmount: 7120, ref: 'FX-BAL' } });
    const unpricedRows = monthlyVouchers(f.state, '2026-10').filter(l => l.summary.startsWith('结汇 '));
    expect(unpricedRows).toHaveLength(2);
    expect(unpricedRows[0].debit).toBeNull();
    expect(unpricedRows[1].credit).toBeNull();
    balancedByVoucher(unpricedRows);

    // 2) 登记 2026-09（记账汇率 7.10）与 2026-10（月末汇率 7.20）：结汇贷出 1000 USD 应按上月末 7.10 折 7100，确认汇兑收益 +20（而非按 7.20 误记损失 80）
    f.run({ type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'USD', rate: '7.10', source: '九月末' } });
    f.run({ type: 'fxrate.period.save', payload: { month: '2026-10', currency: 'USD', rate: '7.20', source: '十月末' } });
    const settledRows = monthlyVouchers(f.state, '2026-10').filter(l => l.summary.startsWith('结汇 '));
    expect(settledRows.map(l => [l.account, l.currency, l.rate, l.debit, l.credit])).toEqual([
      ['1002', 'CNY', 1, 7120, null],
      ['1002', 'USD', 7.1, null, 7100],
      ['6603.02', 'CNY', 1, null, 20],
    ]);
    balancedByVoucher(settledRows);

    // 3) 期末结账后锁定已结账月的期末调汇作废与订单费用补录
    f.run({ type: 'fxrate.reval.post', payload: { month: '2026-10', note: '十月调汇' } });
    const revalId = (f.state as any).fxRevaluations[0].id;
    f.run({ type: 'finance.period.close', payload: { month: '2026-10', note: '十月结账' } });
    expect(() => f.run({ type: 'fxrate.reval.void', payload: { id: revalId, reason: '尝试改已结账月' } })).toThrow('2026-10 已结账');

    // 4) 结账后锁定已结账月银行流水的退税勾稽（避免事后改写 1221.01 / 2203 凭证分类）
    const r = rebateSetup();
    const octReceipt = r.receipt('2026-10-16', '国税局', 13000, 'TAX-LOCK');
    applyMistCommand(r.state, { type: 'finance.period.close', payload: { month: '2026-10', note: '十月结账' } }, { ...ctx, now: '2026-11-05T02:00:00Z' });
    const closed = applyMistCommand(r.state, { type: 'finance.period.close', payload: { month: '2026-10', note: '十月结账' } }, { ...ctx, now: '2026-11-05T02:00:00Z' }).state;
    expect(() => applyMistCommand(closed, { type: 'rebate.claim.receive', payload: { id: r.claimId, receiptId: octReceipt.id, amount: 13000 } }, { ...ctx, now: '2026-11-05T02:00:00Z' })).toThrow('2026-10 已结账');
  });

  it('退税核准调减后撤回仅冲回剩余应收退税额；无 sensitive:tax_base 不能借核销探测退税水单', async () => {
    const { monthlyVouchers } = await import('./mistVoucherExport');
    const f = rebateSetup();
    const code = f.state.exportRebate!.claims[0].code;
    f.run({ type: 'rebate.claim.approve', payload: { id: f.claimId, date: '2026-10-19', amount: 12000, ref: '沪税批 02', reason: '审核调减 1000' } }, { actorId: 'fin-approver', actorName: '周敏' });
    f.run({ type: 'rebate.claim.withdraw', payload: { id: f.claimId, reason: '核准后发现单证需重报' } }, { can: scope => scope === 'tax:approve' || scope === 'sensitive:tax_base' });
    const rows = monthlyVouchers(f.state, '2026-10').filter(l => l.source === code);
    expect(rows.map(l => [l.date, l.account, l.debit, l.credit])).toEqual([
      ['2026-10-16', '1221.01', 13000, null], ['2026-10-16', '2221.01.06', null, 13000],
      ['2026-10-19', '2221.01.06', 1000, null], ['2026-10-19', '1221.01', null, 1000],
      ['2026-10-20', '2221.01.06', 12000, null], ['2026-10-20', '1221.01', null, 12000],
    ]);
    expect(rows.filter(l => l.account === '1221.01').reduce((n, l) => n + Math.round((l.debit || 0) * 100) - Math.round((l.credit || 0) * 100), 0)).toBe(0);
    expect(rows.filter(l => l.account === '2221.01.06').reduce((n, l) => n + Math.round((l.debit || 0) * 100) - Math.round((l.credit || 0) * 100), 0)).toBe(0);
    balancedByVoucher(rows);

    const g = rebateSetup();
    const tax = g.receipt('2026-10-16', '国税局', 20000, 'TAX-PROBE');
    g.run({ type: 'rebate.claim.receive', payload: { id: g.claimId, receiptId: tax.id, amount: 13000 } });
    const noTaxCtx: MistContext = { id: () => 'probe-1', now: '2026-10-20T02:00:00Z', actorId: 'fin-no-tax', actorName: '普通财务', can: () => false };
    expect(() => applyMistCommand(g.state, { type: 'finance.reconcile', payload: { receiptId: tax.id, invoiceId: 'inv-cny', amount: 100, payerBasis: '探测' } }, noTaxCtx)).toThrow('该到账不能用于应收核销');
  });

  it('贷项抵扣应收与现金退款分录准确；期初应收/应付不重复确认收入与进货；工厂赔偿分流至 1221 且受月结锁与无票日回退保护', async () => {
    const { monthlyVouchers } = await import('./mistVoucherExport');
    const f = setup();
    // 1) 期初应收/应付：不生成 1122/6001 或 1405/2202 确认分录，但保留核销与付款分录
    f.state.invoices.push(
      { id: 'inv-open', code: 'OPEN-AR-1', orderId: '', order: '', customer: 'A', currency: 'CNY', issuedAt: '2026-10-02', due: '2026-10-20', amount: 5000, open: 5000, financeStatus: 'confirmed', opening: { originalAmount: 5000, note: '期初', registeredAt: ctx.now, registeredBy: '林舒' } },
      { id: 'inv-cur', code: 'CI-CUR-1', orderId: 'o1', order: 'SO-1', customer: 'A', currency: 'CNY', issuedAt: '2026-10-05', due: '2026-10-25', amount: 3000, open: 2000, financeStatus: 'confirmed' },
    );
    f.state.payables!.bills.push({
      id: 'bill-open', code: 'OPEN-AP-1', supplierId: 'sup-1', supplier: '华盛', invoiceNo: 'OP-1', invoiceDate: '2026-10-03',
      currency: 'CNY', amount: 4000, taxAmount: 0, taxRate: '0%', lines: [], terms: [], due: '2026-10-30', dueBasis: '期初',
      fileIds: [], note: '', state: 'open', registeredAt: ctx.now, registeredBy: '林舒',
      opening: { originalAmount: 4000, note: '期初应付', registeredAt: ctx.now, registeredBy: '林舒' },
    } as any);
    // 2) 贷项抵扣应收 + 贷项现金退款
    f.state.platform.credits.push({ id: 'cn-1', code: 'CN-2026-0001', claimId: 'cl-1', orderId: 'o1', currency: 'CNY', amount: 1500, createdAt: '2026-10-10T02:00:00Z' } as any);
    f.state.platform.creditApplications.push(
      { id: 'ca-inv', creditId: 'cn-1', invoiceId: 'inv-cur', amount: 1000, at: '2026-10-11T02:00:00Z', actor: '林舒' } as any,
      { id: 'ca-pay', creditId: 'cn-1', paymentId: 'pay-cn', amount: 500, at: '2026-10-12T02:00:00Z', actor: '林舒' } as any,
    );
    f.state.payments.push({ id: 'pay-cn', code: 'PV-CN-1', date: '2026-10-12', payee: 'A', amount: 500, currency: 'CNY', ref: 'CN退款' });
    // 3) 工厂赔偿到账分流至 1221（非 2203）
    f.state.receipts.push({ id: 'r-fac', code: 'BR-FAC-1', date: '2026-10-15', payer: '工厂甲', amount: 2500, remaining: 500, currency: 'CNY', ref: '质量赔款', state: 'partial' });
    f.state.platform.claims.push({
      id: 'cl-fac', code: 'CL-1', orderId: 'o1', customerId: 'c1', problem: '质量', state: 'Open', fileIds: [], createdAt: ctx.now,
      coordination: {
        recoveries: [{
          id: 'rec-fac', supplierId: 'sup-1', supplier: '工厂甲', currency: 'CNY', requested: 2000, agreed: 2000, method: 'payment', state: 'Settled', events: [], createdById: 'fin',
          settlements: [{ id: 's-fac', kind: 'receipt', receiptId: 'r-fac', amount: 2000, date: '2026-10-15', at: '2026-10-15T02:00:00Z', actor: '林舒', reference: 'BR-FAC-1' }],
        }],
      },
    } as any);

    const rows = monthlyVouchers(f.state, '2026-10');
    expect(rows.some(l => l.source === 'OPEN-AR-1' && l.account === '6001')).toBe(false);
    expect(rows.some(l => l.source === 'OPEN-AP-1' && l.account === '1405')).toBe(false);
    expect(rows.filter(l => l.source === 'CI-CUR-1').map(l => [l.account, l.debit, l.credit])).toEqual([['1122', 3000, null], ['6001', null, 3000]]);
    expect(rows.filter(l => l.source === 'CN-2026-0001').map(l => [l.account, l.debit, l.credit])).toEqual([['6001', 1000, null], ['1122', null, 1000]]);
    expect(rows.filter(l => l.source === 'PV-CN-1').map(l => [l.account, l.debit, l.credit])).toEqual([['6001', 500, null], ['1002', null, 500]]);
    expect(rows.filter(l => l.source === 'BR-FAC-1').map(l => [l.account, l.debit, l.credit])).toEqual([
      ['1002', 2000, null], ['1221', null, 2000],
      ['1002', 500, null], ['2203', null, 500],
    ]);
    balancedByVoucher(rows);

    // 4) 月结锁：工厂补偿水单挂钩 + 缺 invoiceDate 票据按 registeredAt 月份锁
    f.state.payables!.bills.push({
      id: 'bill-nodate', code: 'AP-ND', supplierId: 'sup-1', supplier: '华盛', invoiceNo: 'ND-1', invoiceDate: '',
      currency: 'CNY', amount: 800, taxAmount: 0, taxRate: '0%', lines: [], terms: [], due: '2026-11-10', dueBasis: '',
      fileIds: [], note: '', state: 'open', registeredAt: '2026-10-18T02:00:00Z', registeredBy: '林舒',
    } as any);
    f.run({ type: 'finance.period.close', payload: { month: '2026-10', note: '十月结账' } });
    expect(() => f.run({ type: 'platform.claim.recovery.settlement.reverse', payload: { id: 'rec-fac', settlementId: 's-fac', reason: '改已结账月工厂赔款' } })).toThrow('2026-10 已结账');
    expect(() => f.run({ type: 'payable.bill.void', payload: { id: 'bill-nodate', reason: '尝试作废缺票日已结账月票据' } })).toThrow('2026-10 已结账');
  });

  it('暂挂供应商票据跨月结账三账合一：11月登记暂挂→11月结账→12月关联入账12月不死锁，落入已结月仍严格拦截', async () => {
    const { monthlyVouchers } = await import('./mistVoucherExport');
    let seq = 0;
    const at = (now: string, actorId = 'fin', actorName = '林舒'): MistContext => ({
      id: () => `hb-${++seq}`, now, actorId, actorName,
    });
    let state = createMistState(at('2026-11-10T02:00:00Z'), 'demo');
    state.payables!.bills = [];
    const po = state.fulfillment.purchases[0]!;
    po.currency = 'USD';
    po.price = 10;
    po.quantity = 100;
    state.fulfillment.receipts = state.fulfillment.receipts.filter(r => r.purchaseId !== po.id);
    state.fulfillment.receipts.push({
      id: 'rc-hb-1', purchaseId: po.id, date: '2026-11-28', quantity: 100, rejected: 0,
      destination: 'warehouse', location: '上海仓', evidence: '到货签收', fileIds: [], at: '2026-11-28T02:00:00Z', actor: '仓管',
    });

    const exec = (cmd: MistCommand, now: string, actorId = 'fin', actorName = '林舒') => {
      const out = applyMistCommand(state, cmd, at(now, actorId, actorName));
      state = out.state;
      return out.result as { id: string };
    };

    // 1) 11 月登记两张暂挂票据（一张后续 12 月关联，一张 12 月作废）与一张普通已入账票据
    const heldId = exec({
      type: 'payable.bill.register',
      payload: {
        supplierId: po.supplierId, invoiceNo: 'USD-HELD-11', invoiceDate: '2026-11-10', currency: 'USD',
        amount: 600, taxAmount: 0, lines: [{ purchaseId: po.id, amount: 600, awaitingSettlement: true }],
        due: '2026-12-10', dueBasis: '月结',
      },
    }, '2026-11-10T02:00:00Z').id;
    const voidableHeldId = exec({
      type: 'payable.bill.register',
      payload: {
        supplierId: po.supplierId, invoiceNo: 'USD-HELD-VOID', invoiceDate: '2026-11-11', currency: 'USD',
        amount: 100, taxAmount: 0, lines: [{ purchaseId: po.id, amount: 100, awaitingSettlement: true }],
        due: '2026-12-11', dueBasis: '月结',
      },
    }, '2026-11-11T02:00:00Z').id;
    const normalId = exec({
      type: 'payable.bill.register',
      payload: {
        supplierId: po.supplierId, invoiceNo: 'USD-NORM-11', invoiceDate: '2026-11-15', currency: 'USD',
        amount: 300, taxAmount: 0, lines: [{ purchaseId: po.id, amount: 300 }],
        due: '2026-12-15', dueBasis: '月结',
      },
    }, '2026-11-15T02:00:00Z').id;

    // 11 月未关联前：暂挂票在凭证与调汇中均为 0，仅普通票入 11 月账
    const heldBillBefore = state.payables!.bills.find(b => b.id === heldId)!;
    const normalBill = state.payables!.bills.find(b => b.id === normalId)!;
    expect(billRecognizedDate(heldBillBefore)).toBe('');
    expect(monthlyVouchers(state, '2026-11').some(l => l.source === heldBillBefore.code)).toBe(false);
    expect(monthlyVouchers(state, '2026-11').some(l => l.source === normalBill.code)).toBe(true);
    expect(payablesFxPositions(state, '2026-11-30').some(p => p.refId === heldId)).toBe(false);
    expect(payablesFxPositions(state, '2026-11-30').find(p => p.refId === normalId)?.amount).toBe(-300);

    // 2) 12 月初结账 2026-11
    exec({ type: 'finance.period.close', payload: { month: '2026-11', note: '十一月结账' } }, '2026-12-01T02:00:00Z');
    // 11 月已入账普通票据作废仍被严格拦截
    expect(() => exec({ type: 'payable.bill.void', payload: { id: normalId, reason: '尝试改已结月普通票' } }, '2026-12-02T02:00:00Z')).toThrow('2026-11 已结账');
    // 11 月从未关联入账的暂挂票据作废不死锁
    exec({ type: 'payable.bill.void', payload: { id: voidableHeldId, reason: '发票开错作废未入账暂挂票' } }, '2026-12-02T02:00:00Z');
    expect(state.payables!.bills.find(b => b.id === voidableHeldId)!.state).toBe('void');

    // 3) 12 月 5 日提交并确认结算
    const stId = exec({
      type: 'payable.settlement.submit',
      payload: { purchaseId: po.id, receiptIds: ['rc-hb-1'], final: false },
    }, '2026-12-05T01:00:00Z', 'sales', '顾言').id;
    exec({
      type: 'payable.settlement.confirm',
      payload: { id: stId, prepaymentApplied: 0, note: '核对无误' },
    }, '2026-12-05T02:00:00Z', 'fin', '林舒');

    // 若关联完成日期落入已结月 2026-11，仍严格拦截
    expect(() => exec({
      type: 'payable.bill.link',
      payload: { id: heldId, links: [{ purchaseId: po.id, settlementId: stId }] },
    }, '2026-11-28T02:00:00Z')).toThrow('2026-11 已结账');

    // 4) 12 月 5 日执行 payable.bill.link 顺利成功并落入 12 月入账
    exec({
      type: 'payable.bill.link',
      payload: { id: heldId, links: [{ purchaseId: po.id, settlementId: stId }] },
    }, '2026-12-05T03:00:00Z');
    const heldBillAfter = state.payables!.bills.find(b => b.id === heldId)!;
    expect(billRecognizedDate(heldBillAfter)).toBe('2026-12-05');

    // 5) 三账一致性核对：11 月历史凭证/调汇仍不受污染，12 月凭证与调汇准确入账
    expect(monthlyVouchers(state, '2026-11').some(l => l.source === heldBillAfter.code)).toBe(false);
    const decBillRows = monthlyVouchers(state, '2026-12').filter(l => l.source === heldBillAfter.code);
    expect(decBillRows.map(l => [l.date, l.account, l.currency, l.amount])).toEqual([
      ['2026-12-05', '1403', 'USD', 600],
      ['2026-12-05', '2202', 'USD', 600],
    ]);
    expect(payablesFxPositions(state, '2026-11-30').some(p => p.refId === heldId)).toBe(false);
    expect(payablesFxPositions(state, '2026-12-31').find(p => p.refId === heldId)?.amount).toBe(-600);

    // 6) 结账 2026-12 后，该票据被 12 月结账锁严格锁定不可作废
    exec({ type: 'finance.period.close', payload: { month: '2026-12', note: '十二月结账' } }, '2027-01-02T02:00:00Z');
    expect(() => exec({ type: 'payable.bill.void', payload: { id: heldId, reason: '尝试作废已结 12 月票据' } }, '2027-01-03T02:00:00Z')).toThrow('2026-12 已结账');
  });

  it('已结账月份的未分配供应商付款允许在后续开放月分配到新票据，且冲回旧月分配仍被严格拦截', () => {
    let seq = 0;
    const at = (now: string, actorId = 'fin', actorName = '林舒'): MistContext => ({
      id: () => `sp-${++seq}`, now, actorId, actorName,
    });
    let state = createMistState(at('2026-10-14T02:00:00Z'), 'demo');
    state.payables!.bills = [];
    state.payables!.payments = [];
    state.payables!.allocations = [];
    state.payables!.reversals = [];
    const po = state.fulfillment.purchases[0]!;
    po.currency = 'USD';
    po.price = 10;
    po.quantity = 200;
    state.fulfillment.receipts = state.fulfillment.receipts.filter(r => r.purchaseId !== po.id);
    state.fulfillment.receipts.push({
      id: 'rc-sp-1', purchaseId: po.id, date: '2026-10-10', quantity: 200, rejected: 0,
      destination: 'warehouse', location: '上海仓', evidence: '到货签收', fileIds: [], at: '2026-10-10T02:00:00Z', actor: '仓管',
    });

    const exec = (cmd: MistCommand, now: string, actorId = 'fin', actorName = '林舒') => {
      const out = applyMistCommand(state, cmd, at(now, actorId, actorName));
      state = out.state;
      return out.result as { id: string };
    };

    // 1) 10 月登记票据 bill-oct (600 USD)，并登记一笔 1000 USD 供应商付款（其中 600 分配给 bill-oct，400 留未分配）
    const billOctId = exec({
      type: 'payable.bill.register',
      payload: {
        supplierId: po.supplierId, invoiceNo: 'OCT-BILL-1', invoiceDate: '2026-10-10', currency: 'USD',
        amount: 600, taxAmount: 0, lines: [{ purchaseId: po.id, amount: 600 }], due: '2026-11-10', dueBasis: '月结',
      },
    }, '2026-10-10T02:00:00Z').id;

    state.payables!.payments.push({
      id: 'spay-oct-1', code: 'SPY-2610-001', supplierId: po.supplierId, supplier: po.supplier,
      currency: 'USD', amount: 1000, date: '2026-10-14', reference: 'BANK-OCT-1',
      note: '', fileIds: [], actor: '林舒', createdAt: '2026-10-14T02:00:00Z', paymentId: 'pv-oct-1',
    } as any);
    exec({
      type: 'payable.payment.allocate',
      payload: { supplierPaymentId: 'spay-oct-1', allocations: [{ billId: billOctId, amount: 600 }] },
    }, '2026-10-14T03:00:00Z');
    const octAllocId = state.payables!.allocations[0]!.id;
    expect(payablesFxPositions(state, '2026-10-31').find(x => x.refId === 'spay-oct-1')?.amount).toBe(400);

    // 2) 11 月初结账 2026-10
    exec({ type: 'finance.period.close', payload: { month: '2026-10', note: '十月结账' } }, '2026-11-05T02:00:00Z');

    // 3) 11 月冲回 10 月旧分配与 10 月旧付款均须按原月严格拦截
    const snapClosed = structuredClone(state);
    expect(() => exec({
      type: 'payable.allocation.reverse',
      payload: { allocationId: octAllocId, reason: '尝试冲回十月分配' },
    }, '2026-11-06T02:00:00Z')).toThrow('2026-10 已结账');
    expect(() => exec({
      type: 'payable.payment.reverse',
      payload: { supplierPaymentId: 'spay-oct-1', reason: '尝试冲回十月付款' },
    }, '2026-11-06T02:00:00Z')).toThrow('2026-10 已结账');
    expect(state).toEqual(snapClosed);

    // 4) 11 月登记新票据 bill-nov (400 USD)，将 10 月未分配余款 400 分配到 bill-nov，顺利放行！
    const billNovId = exec({
      type: 'payable.bill.register',
      payload: {
        supplierId: po.supplierId, invoiceNo: 'NOV-BILL-1', invoiceDate: '2026-11-08', currency: 'USD',
        amount: 400, taxAmount: 0, lines: [{ purchaseId: po.id, amount: 400 }], due: '2026-12-08', dueBasis: '月结',
      },
    }, '2026-11-08T02:00:00Z').id;

    exec({
      type: 'payable.payment.allocate',
      payload: { supplierPaymentId: 'spay-oct-1', allocations: [{ billId: billNovId, amount: 400 }] },
    }, '2026-11-10T02:00:00Z');
    const novAlloc = state.payables!.allocations.find(a => a.billId === billNovId)!;
    expect(novAlloc).toMatchObject({ supplierPaymentId: 'spay-oct-1', billId: billNovId, amount: 400 });

    // 历史 10 月末外币重估头寸保持 400 不被 11 月分配污染；11 月末已抵清为 0
    expect(payablesFxPositions(state, '2026-10-31').find(x => x.refId === 'spay-oct-1')?.amount).toBe(400);
    expect(payablesFxPositions(state, '2026-11-30').some(x => x.refId === 'spay-oct-1' || x.refId === billNovId)).toBe(false);

    // 5) 11 月开放期间，可正常冲回 11 月刚做的分配并重新分配；结账 2026-11 后再冲回则被拦截
    exec({ type: 'payable.allocation.reverse', payload: { allocationId: novAlloc.id, reason: '核销调整' } }, '2026-11-11T02:00:00Z');
    exec({
      type: 'payable.payment.allocate',
      payload: { supplierPaymentId: 'spay-oct-1', allocations: [{ billId: billNovId, amount: 400 }] },
    }, '2026-11-12T02:00:00Z');
    const novAlloc2Id = state.payables!.allocations.at(-1)!.id;
    exec({ type: 'finance.period.close', payload: { month: '2026-11', note: '十一月结账' } }, '2026-12-02T02:00:00Z');
    expect(() => exec({
      type: 'payable.allocation.reverse',
      payload: { allocationId: novAlloc2Id, reason: '尝试冲回已结十一月分配' },
    }, '2026-12-03T02:00:00Z')).toThrow('2026-11 已结账');
  });

  it('已结账月禁止新建或篡改银行账户期初，但允许开放月改名与销户/恢复', () => {
    const f = setup();
    const sepId = String(f.run({
      type: 'finance.account.save',
      payload: { name: '美元老户', bankName: '中行', accountNo: '88001', currency: 'USD', openingDate: '2026-09-01', openingBalance: 0 },
    }).id);
    const octId = String(f.run({
      type: 'finance.account.save',
      payload: { name: '欧元新户', bankName: '工行', accountNo: '88002', currency: 'EUR', openingDate: '2026-10-05', openingBalance: 500 },
    }).id);

    f.run({ type: 'finance.period.close', payload: { month: '2026-09', note: '九月结账' } });

    // 1) 禁止在已结账月（或更早月份）新建银行账户
    expect(() => f.run({
      type: 'finance.account.save',
      payload: { name: '倒签户', bankName: '招行', accountNo: '88003', currency: 'USD', openingDate: '2026-09-15', openingBalance: 100 },
    })).toThrow('2026-09 已结账');
    expect(() => f.run({
      type: 'finance.account.save',
      payload: { name: '更早倒签户', bankName: '招行', accountNo: '88004', currency: 'USD', openingDate: '2026-08-10', openingBalance: 50 },
    })).toThrow('2026-08 已结账');

    // 2) 禁止篡改已结账月银行账户的期初余额、币种或期初日期；亦禁止把开放月账户期初日期倒改回已结账月
    expect(() => f.run({
      type: 'finance.account.save',
      payload: { id: sepId, name: '美元老户', bankName: '中行', accountNo: '88001', currency: 'USD', openingDate: '2026-09-01', openingBalance: 999 },
    })).toThrow('2026-09 已结账');
    expect(() => f.run({
      type: 'finance.account.save',
      payload: { id: sepId, name: '美元老户', bankName: '中行', accountNo: '88001', currency: 'EUR', openingDate: '2026-09-01', openingBalance: 0 },
    })).toThrow('2026-09 已结账');
    expect(() => f.run({
      type: 'finance.account.save',
      payload: { id: sepId, name: '美元老户', bankName: '中行', accountNo: '88001', currency: 'USD', openingDate: '2026-10-01', openingBalance: 0 },
    })).toThrow('2026-09 已结账');
    expect(() => f.run({
      type: 'finance.account.save',
      payload: { id: octId, name: '欧元新户', bankName: '工行', accountNo: '88002', currency: 'EUR', openingDate: '2026-09-20', openingBalance: 500 },
    })).toThrow('2026-09 已结账');

    // 3) 允许开放月新建账户、对历史账户改名/改开户行/改账号、以及在开放月销户与恢复
    f.run({
      type: 'finance.account.save',
      payload: { name: '十月新户', bankName: '建行', accountNo: '88005', currency: 'CNY', openingDate: '2026-10-12', openingBalance: 2000 },
    });
    f.run({
      type: 'finance.account.save',
      payload: { id: sepId, name: '美元收款主户（改名）', bankName: '中国银行上海分行', accountNo: '88001-NEW', currency: 'USD', openingDate: '2026-09-01', openingBalance: 0 },
    });
    expect(f.state.bankAccounts!.find(a => a.id === sepId)?.name).toBe('美元收款主户（改名）');
    f.run({ type: 'finance.account.close', payload: { id: sepId, date: '2026-10-20', reason: '账户合并销户' } });
    expect(f.state.bankAccounts!.find(a => a.id === sepId)?.closed?.date).toBe('2026-10-20');
    f.run({ type: 'finance.account.reopen', payload: { id: sepId, reason: '银行撤销销户' } });
    expect(f.state.bankAccounts!.find(a => a.id === sepId)?.closed).toBeUndefined();

    // 4) 反结账 2026-09 后恢复允许修正该月期初
    f.run({ type: 'finance.period.reopen', payload: { month: '2026-09', reason: '核对期初余额更正' } });
    f.run({
      type: 'finance.account.save',
      payload: { id: sepId, name: '美元收款主户（改名）', bankName: '中国银行上海分行', accountNo: '88001-NEW', currency: 'USD', openingDate: '2026-09-01', openingBalance: 123.45 },
    });
    expect(f.state.bankAccounts!.find(a => a.id === sepId)?.openingBalance).toBe(123.45);
  });

  it('Wave 30 P1-1: 银行扣费与核销原记录锁在原月、冲回锁在冲回月；允许已结 9 月在开放 10 月冲回，且不让原记录脱离 9 月月结锁，并锁定发票税率/税额', async () => {
    const { monthlyVouchers } = await import('./mistVoucherExport');
    let seq = 0;
    const at = (now: string): MistContext => ({ id: () => `p11-${++seq}`, now, actorId: 'fin', actorName: '林舒' });
    let state = createMistState(at('2026-09-20T04:00:00Z'), 'empty');
    state.customers.push({ id: 'c1', name: '华东品牌', code: 'C1' } as any);
    state.orders.push({ id: 'o1', code: 'SO-DOM-1', customerId: 'c1', customer: '华东品牌', currency: 'CNY', amount: 11300, tradeScope: 'domestic' } as any);
    state.invoices.push({
      id: 'dvi-sep', code: 'DVI-SEP-1', orderId: 'o1', order: 'SO-DOM-1', customerId: 'c1', customer: '华东品牌',
      due: '2026-10-30', issuedAt: '2026-09-10', amount: 11300, open: 11300, currency: 'CNY',
      financeStatus: 'confirmed', invoiceKind: 'domestic_vat', vatRate: 13, taxAmount: 1300,
    } as any);
    const exec = (cmd: MistCommand, now: string) => {
      const out = applyMistCommand(state, cmd, at(now));
      state = out.state;
      return out.result as { id: string };
    };
    exec({ type: 'finance.importReceipts', payload: { receipts: [{ date: '2026-09-15', payer: '华东品牌', amount: 8000, currency: 'CNY', ref: 'SEP-PAY' }] } }, '2026-09-15T04:00:00Z');
    const receiptId = state.receipts[0]!.id;
    exec({ type: 'finance.reconcile', payload: { receiptId, invoiceId: 'dvi-sep', amount: 8000 } }, '2026-09-15T04:00:00Z');
    const chargeId = exec({ type: 'finance.receivable.bankCharge', payload: { invoiceId: 'dvi-sep', receiptId, amount: 40, reason: '转账手续费' } }, '2026-09-20T04:00:00Z').id;
    const writeoffId = exec({ type: 'finance.receivable.writeoff', payload: { invoiceId: 'dvi-sep', kind: 'correction', amount: 2260, reason: '部分红冲' } }, '2026-09-22T04:00:00Z').id;

    // 1) 结账 2026-09
    exec({ type: 'finance.period.close', payload: { month: '2026-09', note: '九月结账' } }, '2026-10-05T04:00:00Z');

    // 2) 禁止以 9 月日期在已结账期内冲回
    expect(() => exec({ type: 'finance.receivable.bankCharge.reverse', payload: { invoiceId: 'dvi-sep', chargeId, reason: '倒签冲回' } }, '2026-09-28T04:00:00Z')).toThrow('2026-09 已结账');
    expect(() => exec({ type: 'finance.receivable.writeoff.reverse', payload: { invoiceId: 'dvi-sep', writeoffId, reason: '倒签冲回' } }, '2026-09-28T04:00:00Z')).toThrow('2026-09 已结账');

    // 3) 开放 10 月合法冲回 9 月银行扣费与红冲更正：放行且不抹除 9 月凭证，10 月产出对称反向分录
    exec({ type: 'finance.receivable.bankCharge.reverse', payload: { invoiceId: 'dvi-sep', chargeId, reason: '十月退回手续费' } }, '2026-10-08T04:00:00Z');
    exec({ type: 'finance.receivable.writeoff.reverse', payload: { invoiceId: 'dvi-sep', writeoffId, reason: '十月撤销红冲' } }, '2026-10-09T04:00:00Z');

    const sepRows = monthlyVouchers(state, '2026-09');
    const octRows = monthlyVouchers(state, '2026-10');
    expect(sepRows.some(l => l.summary === '银行扣费 DVI-SEP-1' && l.debit === 40)).toBe(true);
    expect(sepRows.some(l => l.summary === '红冲更正 DVI-SEP-1' && l.account === '6001' && l.debit === 2000)).toBe(true);
    expect(sepRows.some(l => l.summary === '红冲更正 DVI-SEP-1 销项税冲减' && l.account === '2221.01.02' && l.debit === 260)).toBe(true);
    expect(octRows.some(l => l.summary === '冲回银行扣费 DVI-SEP-1' && l.account === '1122' && l.debit === 40)).toBe(true);
    expect(octRows.some(l => l.summary === '冲回红冲更正 DVI-SEP-1' && l.account === '6001' && l.credit === 2000)).toBe(true);
    expect(octRows.some(l => l.summary === '冲回红冲更正 DVI-SEP-1 销项税恢复' && l.account === '2221.01.02' && l.credit === 260)).toBe(true);

    // 4) 即使已在 10 月冲回，9 月原始扣费与核销事实依然被 9 月月结锁严密锁定，篡改原始金额/日期即拦截
    const tamperedCharge = structuredClone(state);
    tamperedCharge.invoices[0]!.bankCharges![0]!.amount = 99;
    expect(() => assertClosedPeriodsUntouched(state, tamperedCharge)).toThrow('2026-09 已结账');
    const tamperedWriteoff = structuredClone(state);
    tamperedWriteoff.invoices[0]!.writeoffs![0]!.amount = 1130;
    expect(() => assertClosedPeriodsUntouched(state, tamperedWriteoff)).toThrow('2026-09 已结账');

    // 5) 已结账月发票的 invoiceKind / vatRate / taxAmount 同样受 L56 指纹锁定保护
    for (const mutate of [
      (s: MistState) => { (s.invoices[0] as any).invoiceKind = 'export_ci'; },
      (s: MistState) => { (s.invoices[0] as any).vatRate = 9; },
      (s: MistState) => { (s.invoices[0] as any).taxAmount = 900; },
    ]) {
      const next = structuredClone(state);
      mutate(next);
      expect(() => assertClosedPeriodsUntouched(state, next)).toThrow('2026-09 已结账');
    }
  });

  it('Wave 36 Track 3: 9 月结账后允许在开放 10 月合法冲回索赔扣款与预付抵扣结算，并产出双月对称凭证；10 月结账后锁冲回且 9 月原记录始终不可篡改', async () => {
    const { ACCOUNTS, monthlyVouchers } = await import('./mistVoucherExport');
    let seq = 0;
    const at = (now: string, actorId = 'fin', actorName = '林舒'): MistContext => ({
      id: () => `w36-pc-${++seq}`, now, actorId, actorName,
    });
    let state = createMistState(at('2026-09-10T04:00:00Z'), 'demo');
    state.payables!.bills = [];
    state.payables!.payments = [];
    state.payables!.allocations = [];
    state.payables!.reversals = [];
    state.payables!.settlements = [];
    state.payables!.deductions = [];
    state.payables!.prepaymentMoves = [];
    state.payments = [];

    const po = state.fulfillment.purchases[0]!;
    po.currency = 'CNY';
    po.price = 100;
    po.quantity = 200;
    po.state = 'approved';
    state.fulfillment.receipts = state.fulfillment.receipts.filter(r => r.purchaseId !== po.id);
    state.fulfillment.receipts.push(
      { id: 'rc-w36-1', purchaseId: po.id, date: '2026-09-12', quantity: 100, rejected: 0, destination: 'warehouse', location: '上海仓', evidence: '到货1', fileIds: [], at: '2026-09-12T02:00:00Z', actor: '仓管' },
      { id: 'rc-w36-2', purchaseId: po.id, date: '2026-09-14', quantity: 50, rejected: 0, destination: 'warehouse', location: '上海仓', evidence: '到货2', fileIds: [], at: '2026-09-14T02:00:00Z', actor: '仓管' },
    );
    // 预付 6000 CNY 挂在合同 po 上，供结算确认时预付抵扣
    state.payables!.payments.push({
      id: 'sp-pre-w36', paymentId: 'pv-pre-w36', code: 'PAY-PRE-W36', supplierId: po.supplierId, supplier: po.supplier,
      date: '2026-09-08', amount: 6000, currency: 'CNY', reference: '合同预付', fileIds: [], note: '',
      createdAt: '2026-09-08T02:00:00Z', actor: '林舒', purpose: 'prepayment', purchaseId: po.id,
    });
    state.payments.push({ id: 'pv-pre-w36', code: 'PAY-PRE-W36', date: '2026-09-08', payee: po.supplier, amount: 6000, currency: 'CNY', ref: '合同预付' });

    // 另一张已确认入账的 9 月票据 + 已同意货款扣款的追偿，用于登记 2 笔 9 月索赔扣款
    const po2 = state.fulfillment.purchases.find(p => p.id !== po.id && p.supplierId === po.supplierId) || { ...po, id: 'po-w36-2', code: 'PO-W36-2' };
    if (!state.fulfillment.purchases.some(p => p.id === po2.id)) state.fulfillment.purchases.push(po2);
    po2.currency = 'CNY'; po2.state = 'approved';
    state.payables!.bills.push({
      id: 'bill-w36-sep', code: 'AP-W36-SEP', supplierId: po.supplierId, supplier: po.supplier, invoiceNo: 'VAT-W36-1',
      invoiceDate: '2026-09-10', currency: 'CNY', amount: 10000, taxAmount: 0, taxRate: '0%',
      lines: [{ purchaseId: po2.id, purchaseCode: po2.code, kind: 'finished', amount: 10000 }],
      terms: [], due: '2026-10-10', dueBasis: '月结', fileIds: [], note: '', state: 'open',
      registeredAt: '2026-09-10T02:00:00Z', registeredBy: '林舒',
    });
    state.platform.claims.push({
      id: 'cl-w36', code: 'CLM-W36-001', orderId: state.orders[0]!.id, customerId: state.orders[0]!.customerId,
      problem: '色差索赔', state: 'Open', fileIds: [], createdAt: '2026-09-15T02:00:00Z',
      coordination: {
        recoveries: [{
          id: 'rec-w36', supplierId: po.supplierId, supplierName: po.supplier, currency: 'CNY',
          requested: 3000, agreed: 3000, method: 'deduction', state: 'Agreed', events: [], settlements: [], createdById: 'fin',
        }],
      },
    } as any);

    const exec = (cmd: MistCommand, now: string, actorId = 'fin', actorName = '林舒') => {
      const out = applyMistCommand(state, cmd, at(now, actorId, actorName));
      state = out.state;
      return out.result as { id: string };
    };

    // 1) 9 月确认两笔含预付抵扣的结算，并登记两笔索赔扣款
    const st1Id = exec({ type: 'payable.settlement.submit', payload: { purchaseId: po.id, receiptIds: ['rc-w36-1'], final: false } }, '2026-09-18T02:00:00Z', 'sales', '顾言').id;
    exec({ type: 'payable.settlement.confirm', payload: { id: st1Id, prepaymentApplied: 3000, note: '九月结算1' } }, '2026-09-20T04:00:00Z');
    const st2Id = exec({ type: 'payable.settlement.submit', payload: { purchaseId: po.id, receiptIds: ['rc-w36-2'], final: false } }, '2026-09-19T02:00:00Z', 'sales', '顾言').id;
    exec({ type: 'payable.settlement.confirm', payload: { id: st2Id, prepaymentApplied: 1500, note: '九月结算2' } }, '2026-09-21T04:00:00Z');

    const dd1Id = exec({ type: 'payable.deduction.register', payload: { recoveryId: 'rec-w36', billId: 'bill-w36-sep', amount: 1200, reference: '扣款单A' } }, '2026-09-22T04:00:00Z').id;
    const dd2Id = exec({ type: 'payable.deduction.register', payload: { recoveryId: 'rec-w36', billId: 'bill-w36-sep', amount: 800, reference: '扣款单B' } }, '2026-09-23T04:00:00Z').id;

    // 2) 10 月初结账 2026-09
    exec({ type: 'finance.period.close', payload: { month: '2026-09', note: '九月结账' } }, '2026-10-05T04:00:00Z');

    // 3) 禁止在已结账的 2026-09 内倒签冲回
    expect(() => exec({ type: 'payable.settlement.reverse', payload: { id: st1Id, reason: '倒签冲回结算' } }, '2026-09-28T04:00:00Z')).toThrow('2026-09 已结账');
    expect(() => exec({ type: 'payable.deduction.reverse', payload: { id: dd1Id, reason: '倒签冲回扣款' } }, '2026-09-28T04:00:00Z')).toThrow('2026-09 已结账');

    // 4) 开放 10 月合法冲回 st1 与 dd1：放行，且 9 月正向凭证原封不动、10 月产出严格对称反向凭证
    exec({ type: 'payable.settlement.reverse', payload: { id: st1Id, reason: '十月重新结算' } }, '2026-10-08T04:00:00Z');
    exec({ type: 'payable.deduction.reverse', payload: { id: dd1Id, reason: '十月改现金赔付' } }, '2026-10-09T04:00:00Z');

    const st1Code = state.payables!.settlements!.find(x => x.id === st1Id)!.code;
    const dd1Code = state.payables!.deductions!.find(x => x.id === dd1Id)!.code;
    const sepRows = monthlyVouchers(state, '2026-09');
    const octRows = monthlyVouchers(state, '2026-10');
    balancedByVoucher(sepRows);
    balancedByVoucher(octRows);

    expect(sepRows.filter(l => l.source === st1Code).map(l => [l.date, l.account, l.debit, l.credit])).toEqual([
      ['2026-09-20', ACCOUNTS.payable[0], 3000, null],
      ['2026-09-20', ACCOUNTS.prepayment[0], null, 3000],
    ]);
    expect(octRows.filter(l => l.source === st1Code).map(l => [l.date, l.account, l.debit, l.credit])).toEqual([
      ['2026-10-08', ACCOUNTS.prepayment[0], 3000, null],
      ['2026-10-08', ACCOUNTS.payable[0], null, 3000],
    ]);
    expect(sepRows.filter(l => l.source === dd1Code).map(l => [l.date, l.account, l.debit, l.credit])).toEqual([
      ['2026-09-22', ACCOUNTS.payable[0], 1200, null],
      ['2026-09-22', ACCOUNTS.cogs[0], null, 1200],
    ]);
    expect(octRows.filter(l => l.source === dd1Code).map(l => [l.date, l.account, l.debit, l.credit])).toEqual([
      ['2026-10-09', ACCOUNTS.cogs[0], 1200, null],
      ['2026-10-09', ACCOUNTS.payable[0], null, 1200],
    ]);

    // 5) 即使已在 10 月冲回，9 月原记录核心字段仍受 9 月结账锁严密保护，任何篡改立即拦截
    for (const mutate of [
      (s: MistState) => { s.payables!.settlements!.find(x => x.id === st1Id)!.confirmation!.prepaymentApplied = 2999; },
      (s: MistState) => { s.payables!.settlements!.find(x => x.id === st1Id)!.amount = 9999; },
      (s: MistState) => { s.payables!.settlements!.find(x => x.id === st1Id)!.state = 'cancelled'; },
      (s: MistState) => { delete s.payables!.settlements!.find(x => x.id === st1Id)!.reversed; },
      (s: MistState) => { s.payables!.deductions!.find(x => x.id === dd1Id)!.amount = 1199; },
      (s: MistState) => { s.payables!.deductions!.find(x => x.id === dd1Id)!.at = '2026-10-01T04:00:00Z'; },
    ]) {
      const next = structuredClone(state);
      mutate(next);
      expect(() => assertClosedPeriodsUntouched(state, next)).toThrow('2026-09 已结账');
    }

    // 6) 11 月初结账 2026-10 后：10 月内的冲回操作与既有 10 月冲回记录均被 2026-10 结账锁拦截
    exec({ type: 'finance.period.close', payload: { month: '2026-10', note: '十月结账' } }, '2026-11-05T04:00:00Z');
    expect(() => exec({ type: 'payable.settlement.reverse', payload: { id: st2Id, reason: '尝试在已结十月冲回' } }, '2026-10-25T04:00:00Z')).toThrow('2026-10 已结账');
    expect(() => exec({ type: 'payable.deduction.reverse', payload: { id: dd2Id, reason: '尝试在已结十月冲回' } }, '2026-10-25T04:00:00Z')).toThrow('2026-10 已结账');

    for (const mutate of [
      (s: MistState) => { s.payables!.settlements!.find(x => x.id === st1Id)!.reversed!.reason = '篡改十月冲回原因'; },
      (s: MistState) => { delete s.payables!.deductions!.find(x => x.id === dd1Id)!.reversed; },
    ]) {
      const next = structuredClone(state);
      mutate(next);
      expect(() => assertClosedPeriodsUntouched(state, next)).toThrow('2026-10 已结账');
    }
  });
});

describe('Wave 97 Track D: orderFunding 按创建核心与历史操作月锁定 & rebateClaim 跨月核准/到账/撤回不误拦', () => {
  it('已结账 9 月到账支持 10 月跨月归属新单/改登/释放，同时锁定已结账月核心、history 条目与无 history 旧记录', () => {
    let n = 0;
    const exec = (state: MistState, command: MistCommand, now: string) => {
      const c: MistContext = { id: () => `ofpc-${++n}`, now, actorId: 'fin', actorName: '林舒' };
      const out = applyMistCommand(state, command, c);
      return { state: out.state, result: out.result as { id?: string } };
    };
    let state = createMistState({ id: () => 'init', now: '2026-09-20T02:00:00Z', actorId: 'fin', actorName: '林舒' }, 'empty');
    state.customers.push(
      { id: 'c-pc', name: 'Cedar', code: 'C-PC', country: 'US', city: '', industry: '', owner: '', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '2026-01-01' },
      { id: 'c-pc-2', name: 'Pine', code: 'C-PC-2', country: 'US', city: '', industry: '', owner: '', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '2026-01-01' },
    );
    state.orders.push({ id: 'o-oct', code: 'SO-OCT', customerId: 'c-pc', currency: 'USD', amount: 100, governance: { status: 'approved', contract: { paymentMethod: 'TT', depositPercent: 30 } } } as any);
    state.orderLines.push({ id: 'ol-oct', orderId: 'o-oct', name: 'Coat', style: 'CT-1', img: 'coat', qty: 1, unit: '件', price: 100, made: 0, qc: 0 });
    state = exec(state, { type: 'finance.importReceipts', payload: { receipts: [{ date: '2026-09-28', payer: 'Cedar', amount: 100, currency: 'USD', ref: 'SEP' }] } }, '2026-09-28T02:00:00Z').state;
    const sepReceipt = state.receipts[0];
    // 结账前 9 月建立一笔客户余额归属 + 一笔无 history 的历史旧归属
    const sepAssignRes = exec(state, { type: 'funding.assign', payload: { receiptId: sepReceipt.id, customerId: 'c-pc', orderId: null, amount: 40, note: '九月预收' } }, '2026-09-29T02:00:00Z');
    state = sepAssignRes.state;
    const sepAssignId = sepAssignRes.result.id!;
    state.orderFunding!.assignments.push({
      id: 'legacy-sep', receiptId: sepReceipt.id, customerId: 'c-pc', orderId: null, amount: 10, currency: 'USD',
      note: '旧数据', state: 'active', createdAt: '2026-09-28T02:00:00Z', updatedAt: '2026-09-28T02:00:00Z', actor: '林舒', history: [],
    });
    state = exec(state, { type: 'finance.period.close', payload: { month: '2026-09', note: '九月结账' } }, '2026-10-05T02:00:00Z').state;

    // ① 正向放行：10 月对已结账 9 月到账新增归属、改登到 10 月订单、释放均成功
    const octAssignRes = exec(state, { type: 'funding.assign', payload: { receiptId: sepReceipt.id, customerId: 'c-pc-2', orderId: null, amount: 20, note: '十月归属九月余款' } }, '2026-10-10T02:00:00Z');
    state = octAssignRes.state;
    state = exec(state, { type: 'funding.assign', payload: { id: sepAssignId, receiptId: sepReceipt.id, customerId: 'c-pc', orderId: 'o-oct', amount: 40, note: '十月改登至新订单' } }, '2026-10-12T02:00:00Z').state;
    state = exec(state, { type: 'funding.release', payload: { id: sepAssignId, note: '十月释放套牢预收' } }, '2026-10-15T02:00:00Z').state;
    expect(state.orderFunding!.assignments.find(a => a.id === sepAssignId)!.state).toBe('released');
    expect(state.orderFunding!.assignments.find(a => a.id === sepAssignId)!.history).toHaveLength(3);

    // ② 反向拦截：篡改/删除 9 月 history 条目、伪造核心/操作日落入 9 月、修改无 history 旧记录均必须拦截
    for (const mutate of [
      (s: MistState) => { s.orderFunding!.assignments.find(a => a.id === sepAssignId)!.history[0].amount = 35; },
      (s: MistState) => { s.orderFunding!.assignments.find(a => a.id === sepAssignId)!.history.shift(); },
      (s: MistState) => { s.orderFunding!.assignments.find(a => a.id === sepAssignId)!.createdAt = '2026-09-01T00:00:00Z'; },
      (s: MistState) => { s.orderFunding!.assignments.find(a => a.id === sepAssignId)!.history[1].at = '2026-09-30T02:00:00Z'; },
      (s: MistState) => { s.orderFunding!.assignments.find(a => a.id === 'legacy-sep')!.amount = 5; },
    ]) {
      const next = structuredClone(state);
      mutate(next);
      expect(() => assertClosedPeriodsUntouched(state, next)).toThrow('2026-09 已结账');
    }
    // ③ 禁止在 10 月直接向已结账 9 月倒填新归属（createdAt/h.at 落在 2026-09）
    expect(() => exec(state, { type: 'funding.assign', payload: { receiptId: sepReceipt.id, customerId: 'c-pc', orderId: 'o-oct', amount: 15, note: '倒填九月' } }, '2026-09-30T02:00:00Z')).toThrow('2026-09 已结账');
  });

  it('2026-09 申报的退税单在 2026-09 结账后，仍可在 2026-10 正常核准、到账、冲回与撤回', () => {
    let n = 0;
    const c: MistContext = { id: () => `rcm-${++n}`, now: '2026-10-20T02:00:00Z', actorId: 'fin', actorName: '林舒', can: scope => scope === 'sensitive:tax_base' };
    let state = createMistState(c, 'demo');
    state.exportRebate = { rates: [], claims: [] };
    state.payables!.bills = [];
    const order = state.orders.find(o => o.code === 'SO-G-2026-017')!;
    const line = state.orderLines.find(l => l.orderId === order.id)!;
    const customs = state.fulfillment.customs.find(x => state.fulfillment.shipments.find(s => s.id === x.shipmentId)?.state === 'departed')!;
    const shipment = state.fulfillment.shipments.find(s => s.id === customs.shipmentId)!;
    shipment.departedAt = '2026-09-10T02:00:00Z';
    const po = { ...state.fulfillment.purchases[0], id: 'po-sep', code: 'PC-SEP', orderId: order.id, lineId: line.id, kind: 'finished' as const, state: 'approved' as const, quantity: 500 };
    state.fulfillment.purchases = state.fulfillment.purchases.filter(p => p.lineId !== line.id);
    state.fulfillment.purchases.push(po);
    state.files.push({ id: 'vat-sep', name: 'vat-sep.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'test/vat-sep', createdAt: c.now });
    state.payables!.bills.push({
      invoiceType: 'vat-special', id: 'b-sep', code: 'AP-b-sep', supplierId: po.supplierId, supplier: po.supplier,
      invoiceNo: '0951001', invoiceDate: '2026-09-05', currency: 'CNY', amount: 113000, taxAmount: 13000, taxRate: '13%',
      lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: 'finished', amount: 113000 }], terms: [], due: '2026-10-05', dueBasis: '月结',
      fileIds: ['vat-sep'], note: '', state: 'open', registeredAt: '2026-09-10T02:00:00Z', registeredBy: '林舒',
    });
    const run = (command: MistCommand, override?: Partial<MistContext>) => {
      const out = applyMistCommand(state, command, override ? { ...c, ...override } : c);
      state = out.state;
      return out.result as { id: string };
    };
    run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-03-20', basis: '公告' } });
    const claimId = run({ type: 'rebate.claim.file', payload: { customsId: customs.id, billIds: ['b-sep'], filedAt: '2026-09-15', batchRef: 'SB-SEP', fileIds: ['vat-sep'] } }).id;
    run({ type: 'finance.period.close', payload: { month: '2026-09', note: '九月结账' } });

    // 10 月核准、10 月流水到账、冲回、撤回均不得被 rebateClaim:${claimId} 误拦
    run({ type: 'rebate.claim.approve', payload: { id: claimId, date: '2026-10-12', amount: 13000, ref: 'OCT-APP' } }, { actorId: 'fin-approver', actorName: '周敏' });
    expect(state.exportRebate!.claims[0].state).toBe('approved');
    run({ type: 'finance.importReceipts', payload: { receipts: [{ date: '2026-10-15', payer: '国税局', amount: 13000, currency: 'CNY', ref: 'OCT-TAX' }] } });
    const octTax = state.receipts.find(r => r.ref === 'OCT-TAX')!;
    const entryId = run({ type: 'rebate.claim.receive', payload: { id: claimId, receiptId: octTax.id, amount: 13000 } }).id;
    expect(state.exportRebate!.claims[0].state).toBe('received');
    run({ type: 'rebate.claim.reverseReceipt', payload: { id: claimId, entryId, reason: '勾错重勾' } });
    expect(state.exportRebate!.claims[0].state).toBe('approved');
    run({ type: 'rebate.claim.withdraw', payload: { id: claimId, reason: '十月撤回重报' } }, { can: scope => scope === 'tax:approve' || scope === 'sensitive:tax_base' });
    expect(state.exportRebate!.claims[0].state).toBe('withdrawn');
  });

  it('W123 SHOULD_FIX #9: 锁定已结账月的付款冲回记录与非 receipt 追偿结算核心（允许开放月冲回非 receipt 追偿）', () => {
    const c: MistContext = { id: (() => { let n = 0; return () => `w123-pc-${++n}`; })(), now: '2026-10-20T02:00:00Z', actorId: 'fin', actorName: '林舒' };
    const state = createMistState(c, 'empty');
    state.periodCloses = [{ month: '2026-09', closedAt: '2026-10-05T02:00:00Z', closedBy: '林舒', note: '九月结账' }];
    state.financeReversals = [{ id: 'frev-pay-sep', kind: 'payment', targetId: 'pay-sep', amount: 100, currency: 'USD', reason: '冲回', at: '2026-09-25T02:00:00Z', actor: '林舒', voucherId: 'v-rev' }];
    const tamperedPayRev = structuredClone(state);
    tamperedPayRev.financeReversals![0].reason = '被篡改';
    expect(() => assertClosedPeriodsUntouched(state, tamperedPayRev)).toThrow('2026-09 已结账');
    const deletedPayRev = structuredClone(state);
    deletedPayRev.financeReversals = [];
    expect(() => assertClosedPeriodsUntouched(state, deletedPayRev)).toThrow('2026-09 已结账');

    state.platform.claims = [{
      id: 'clm-nc', code: 'CLM-NC', state: 'Open',
      coordination: {
        recoveries: [{
          id: 'rec-nc', supplierId: 'sup-1', supplierName: '甲', currency: 'CNY', state: 'Settled', method: 'noncash', agreed: 500, events: [],
          settlements: [{ id: 'st-nc-sep', kind: 'noncash', amount: 500, currency: 'CNY', date: '2026-09-18', reference: 'NC-SEP', at: '2026-09-18T02:00:00Z', by: '协调', byId: 'coord' }],
        }],
      },
    }] as any;
    const tamperedNc = structuredClone(state);
    tamperedNc.platform.claims[0].coordination!.recoveries[0].settlements![0].amount = 1;
    expect(() => assertClosedPeriodsUntouched(state, tamperedNc)).toThrow('2026-09 已结账');
    const backdatedNcRev = structuredClone(state);
    backdatedNcRev.platform.claims[0].coordination!.recoveries[0].settlements![0].reversed = { at: '2026-09-29T02:00:00Z', by: '协调', byId: 'coord', reason: '倒签冲回' };
    expect(() => assertClosedPeriodsUntouched(state, backdatedNcRev)).toThrow('2026-09 已结账');
    const openMonthNcRev = structuredClone(state);
    openMonthNcRev.platform.claims[0].coordination!.recoveries[0].settlements![0].reversed = { at: '2026-10-12T02:00:00Z', by: '协调', byId: 'coord', reason: '十月冲回' };
    expect(() => assertClosedPeriodsUntouched(state, openMonthNcRev)).not.toThrow();
    const tamperedOpenNcRev = structuredClone(openMonthNcRev);
    tamperedOpenNcRev.periodCloses!.push({ month: '2026-10', closedAt: '2026-11-05T02:00:00Z', closedBy: '林舒', note: '十月结账' });
    const afterTamperOpen = structuredClone(tamperedOpenNcRev);
    afterTamperOpen.platform.claims[0].coordination!.recoveries[0].settlements![0].reversed!.reason = '改写';
    expect(() => assertClosedPeriodsUntouched(tamperedOpenNcRev, afterTamperOpen)).toThrow('2026-10 已结账');
  });

  it('Wave 150 BE Pack B: legacy orderFunding with empty history allows open-month first write while locking silent mutation/deletion, and invoice snapshot locks orderId/customerId/devId without locking due', () => {
    let n = 0;
    const exec = (state: MistState, command: MistCommand, now: string) => {
      const c: MistContext = { id: () => `w150-pc-${++n}`, now, actorId: 'fin', actorName: '林舒' };
      const out = applyMistCommand(state, command, c);
      return { state: out.state, result: out.result as { id?: string } };
    };
    let state = createMistState({ id: () => 'init', now: '2026-09-20T02:00:00Z', actorId: 'fin', actorName: '林舒' }, 'empty');
    state.customers.push({ id: 'c-1', name: 'Cedar', code: 'C-1', country: 'US', city: '', industry: '', owner: '', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '2026-01-01' });
    state.orders.push({ id: 'o-1', code: 'SO-1', customerId: 'c-1', currency: 'USD', amount: 100, governance: { status: 'approved', contract: { paymentMethod: 'TT', depositPercent: 30 } } } as any);
    state.orderLines.push({ id: 'ol-1', orderId: 'o-1', name: 'Coat', style: 'CT-1', img: 'coat', qty: 1, unit: '件', price: 100, made: 0, qc: 0 });
    state = exec(state, { type: 'finance.importReceipts', payload: { receipts: [{ date: '2026-09-28', payer: 'Cedar', amount: 50, currency: 'USD', ref: 'SEP-LEG' }] } }, '2026-09-28T02:00:00Z').state;
    const r = state.receipts[0];
    state.orderFunding!.assignments.push({
      id: 'legacy-first-hist', receiptId: r.id, customerId: 'c-1', orderId: null, amount: 20, currency: 'USD',
      note: '旧数据无history', state: 'active', createdAt: '2026-09-28T02:00:00Z', updatedAt: '2026-09-28T02:00:00Z', actor: '林舒', history: [],
    });
    state.invoices.push({
      id: 'inv-sep', code: 'CI-SEP', orderId: 'o-1', order: 'SO-1', customer: 'Cedar', customerId: 'c-1', devId: 'dev-1',
      due: '2026-10-30', issuedAt: '2026-09-20', amount: 100, open: 100, currency: 'USD', financeStatus: 'confirmed',
    });
    state = exec(state, { type: 'finance.period.close', payload: { month: '2026-09', note: '九月结账' } }, '2026-10-05T02:00:00Z').state;

    // 1) In open month (2026-10), appending the first history entry on legacy record must NOT trip a false closed-period error,
    //    while deleting or forging mismatched/empty-timestamp/customerId-mutating history must still be blocked.
    const deletedLegacy = structuredClone(state);
    deletedLegacy.orderFunding!.assignments = [];
    expect(() => assertClosedPeriodsUntouched(state, deletedLegacy)).toThrow('2026-09 已结账');

    for (const forge of [
      (s: MistState) => {
        const leg = s.orderFunding!.assignments[0];
        leg.amount = 1;
        leg.updatedAt = '2026-10-12T02:00:00Z';
        leg.history = [{ at: '2026-10-12T02:00:00Z', actor: '林舒', orderId: null, amount: 20, note: '伪造开放月history', state: 'active' }];
      },
      (s: MistState) => {
        const leg = s.orderFunding!.assignments[0];
        leg.orderId = 'o-1';
        leg.updatedAt = '2026-10-12T02:00:00Z';
        leg.history = [{ at: '2026-10-12T02:00:00Z', actor: '林舒', orderId: null, amount: 20, note: '伪造orderId', state: 'active' }];
      },
      (s: MistState) => {
        const leg = s.orderFunding!.assignments[0];
        leg.amount = 1;
        leg.updatedAt = '2026-10-12T02:00:00Z';
        leg.history = [{ at: '', actor: '林舒', orderId: null, amount: 1, note: '空时间戳', state: 'active' }];
      },
      (s: MistState) => {
        const leg = s.orderFunding!.assignments[0];
        leg.customerId = 'c-forged';
        leg.updatedAt = '2026-10-12T02:00:00Z';
        leg.history = [{ at: '2026-10-12T02:00:00Z', actor: '林舒', orderId: null, amount: 20, note: '伪造customerId', state: 'active' }];
      },
    ]) {
      const tampered = structuredClone(state);
      forge(tampered);
      expect(() => assertClosedPeriodsUntouched(state, tampered)).toThrow('2026-09 已结账');
    }

    const reassigned = exec(state, {
      type: 'funding.assign',
      payload: { id: 'legacy-first-hist', receiptId: r.id, customerId: 'c-1', orderId: 'o-1', amount: 20, note: '十月首次补充归属' },
    }, '2026-10-12T02:00:00Z').state;
    expect(reassigned.orderFunding!.assignments[0].history).toHaveLength(1);

    // 2) Invoice immutable attribution fields are locked in closed month; due remains unlocked for open-month finance.receivable.due.
    for (const mutate of [
      (s: MistState) => { s.invoices[0].orderId = 'o-other'; },
      (s: MistState) => { s.invoices[0].customerId = 'c-other'; },
      (s: MistState) => { s.invoices[0].devId = 'dev-other'; },
    ]) {
      const tampered = structuredClone(reassigned);
      mutate(tampered);
      expect(() => assertClosedPeriodsUntouched(reassigned, tampered)).toThrow('2026-09 已结账');
    }
    const dueUpdated = structuredClone(reassigned);
    dueUpdated.invoices[0].due = '2026-11-15';
    expect(() => assertClosedPeriodsUntouched(reassigned, dueUpdated)).not.toThrow();
  });

  it('W158 P1-4/P1-5: locks invoice without issuedAt via CI date, locks platform.credits core while allowing open-month appends, locks orderFunding customerId with history, and rejects blank actorId', () => {
    const f = setup();
    // 1) Invoice without issuedAt falls back to source CI issuedAt month
    f.state.fulfillment.shipments.push({ id: 'sh-fb', code: 'SH-FB', customerId: 'c1', customer: 'Cedar', domain: 'garment', consignee: 'Cedar', mode: 'sea', portOfLoading: '上海', portOfDischarge: '汉堡', incoterm: 'FOB', plannedDate: '2026-09-25', booking: '', lines: [], note: '', fileIds: [], state: 'ready', requestedBy: '单证', requesterId: 'docs', createdAt: '2026-09-20T02:00:00Z' } as never);
    f.state.fulfillment.documents.push({ id: 'ci-fb', shipmentId: 'sh-fb', orderId: 'o1', type: 'CI', number: 'CI-FB', version: 1, title: 'CI', dueDate: '2026-10-30', content: 'ok', fileIds: [], status: 'issued', createdAt: '2026-09-20T02:00:00Z', issuedAt: '2026-09-22T02:00:00Z', actor: '单证', invoiceId: 'inv-fb' });
    f.state.invoices.push({ id: 'inv-fb', code: 'CI-FB', orderId: 'o1', order: 'SO', customer: 'Cedar', due: '2026-10-30', amount: 100, open: 0, currency: 'USD', financeStatus: 'pending', sourceDocumentId: 'ci-fb' });

    // 2) platform.credits core locked in 2026-09, open-month sourceVersion & printVersion appends allowed
    f.state.platform.credits.push({
      id: 'cr-sep', code: 'CLM-SEP-1', claimId: 'cl-sep', dispositionId: 'd-sep-1', customerId: 'c1', currency: 'USD',
      amount: 50, originalAmount: 50, currentAmount: 50, currentVersionId: 'cv-1', sourceInvoiceId: 'inv-fb', schemaVersion: 1,
      createdAt: '2026-09-18T02:00:00Z',
      sourceVersions: [{ id: 'cv-1', version: 1, amount: 50, currency: 'USD', claimId: 'cl-sep', claimCode: 'CL-1', invoiceId: 'inv-fb', invoiceCode: 'CI-FB', orderId: 'o1', orderCode: 'SO', customerId: 'c1', customerName: 'Cedar', orderApprovedVersion: 1, lines: [], createdAt: '2026-09-18T02:00:00Z', createdById: 'fin', createdBy: '林舒', reason: 'init' }],
      printVersions: [],
    });

    // 3) orderFunding with non-empty history still locks immutable customerId
    f.state.orderFunding = {
      assignments: [{
        id: 'of-hist', receiptId: f.state.receipts[0].id, customerId: 'c1', orderId: null, amount: 20, currency: 'USD',
        note: 'init', state: 'active', createdAt: '2026-09-20T02:00:00Z', updatedAt: '2026-09-20T02:00:00Z', actor: '林舒',
        history: [{ at: '2026-09-20T02:00:00Z', actor: '林舒', orderId: null, amount: 20, note: 'init', state: 'active' }],
      }],
    };

    f.run({ type: 'finance.period.close', payload: { month: '2026-09', note: '九月结账' } });

    expect(() => f.run({ type: 'finance.receivable.confirm', payload: { invoiceId: 'inv-fb' } })).toThrow(/2026-09 已结账.*请先反结账/);

    // Mutating closed-month credit core or closed-month sourceVersion must throw
    const badCreditCore = structuredClone(f.state);
    badCreditCore.platform.credits[0].amount = 40;
    expect(() => assertClosedPeriodsUntouched(f.state, badCreditCore)).toThrow('2026-09 已结账');

    const badCreditVersion = structuredClone(f.state);
    badCreditVersion.platform.credits[0].sourceVersions![0].amount = 40;
    expect(() => assertClosedPeriodsUntouched(f.state, badCreditVersion)).toThrow('2026-09 已结账');

    // Appending open-month sourceVersion & printVersion must succeed
    const openAppend = structuredClone(f.state);
    openAppend.platform.credits[0].currentAmount = 80;
    openAppend.platform.credits[0].currentVersionId = 'cv-2';
    openAppend.platform.credits[0].sourceVersions!.push({
      id: 'cv-2', version: 2, previousVersionId: 'cv-1', amount: 80, currency: 'USD', claimId: 'cl-sep', claimCode: 'CL-1',
      invoiceId: 'inv-fb', invoiceCode: 'CI-FB', orderId: 'o1', orderCode: 'SO', customerId: 'c1', customerName: 'Cedar',
      orderApprovedVersion: 1, lines: [], createdAt: '2026-10-12T02:00:00Z', createdById: 'fin', createdBy: '林舒', reason: 'add',
    });
    openAppend.platform.credits[0].printVersions!.push({
      id: 'pv-1', version: 1, sourceVersionId: 'cv-2', sourceFingerprint: 'fp', templateId: 'mist.credit-note', templateVersion: 2,
      snapshot: {} as any, snapshotFingerprint: 'sfp', issuedAt: '2026-10-12T03:00:00Z', issuedById: 'fin', issuedBy: '林舒',
      fileId: 'f1', fileName: 'cn.pdf', sha256: 'abc', bytes: 100,
    });
    expect(() => assertClosedPeriodsUntouched(f.state, openAppend)).not.toThrow();

    // Mutating customerId on orderFunding with non-empty history must throw
    const badFundingCustomer = structuredClone(f.state);
    badFundingCustomer.orderFunding!.assignments[0].customerId = 'c-other';
    expect(() => assertClosedPeriodsUntouched(f.state, badFundingCustomer)).toThrow('2026-09 已结账');

    // P1-5: whitespace actorId rejected
    expect(() => applyMistCommand(f.state, { type: 'finance.period.reopen', payload: { month: '2026-09', reason: 'x' } }, { ...ctx, actorId: '   ' })).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN', message: '需要真实账号' }),
    );
  });
});
