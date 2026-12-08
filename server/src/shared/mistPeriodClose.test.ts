import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, mistCommandPermission, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { monthLocked } from './mistPeriodClose';
import type { SupplierBill } from './mistPayables';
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
    let n = 0; const c: MistContext = { id: () => `rv-${++n}`, now: '2026-10-20T02:00:00Z', actorId: 'fin', actorName: '林舒' };
    let state = createMistState(c, 'demo');
    state.exportRebate = { rates: [], claims: [] }; state.payables!.bills = [];
    const order = state.orders.find(o => o.code === 'SO-G-2026-017')!, line = state.orderLines.find(l => l.orderId === order.id)!;
    const customs = state.fulfillment.customs.find(x => state.fulfillment.shipments.find(s => s.id === x.shipmentId)?.state === 'departed')!;
    const po = { ...state.fulfillment.purchases[0], id: 'po-017', code: 'PC-017', orderId: order.id, lineId: line.id, kind: 'finished' as const, state: 'approved' as const };
    state.fulfillment.purchases.push(po);
    state.files.push({ id: 'vat-original', name: 'supplier-invoice.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'test/vat-original', createdAt: c.now });
    const bill: SupplierBill = { invoiceType: 'vat-special', id: 'b1', code: 'AP-b1', supplierId: po.supplierId, supplier: po.supplier, invoiceNo: '0451001', invoiceDate: '2026-10-10', currency: 'CNY',
      amount: 113000, taxAmount: 13000, taxRate: '13%', lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: 'finished', amount: 113000 }], terms: [], due: '2026-11-10', dueBasis: '月结',
      fileIds: ['vat-original'], note: '', state: 'open', registeredAt: c.now, registeredBy: '林舒' };
    state.payables!.bills.push(bill);
    state.invoices.push({ id: 'inv-cny', code: 'INV-CNY', orderId: '', order: '', customer: 'Cedar', customerId: 'customer', due: '2026-11-30', issuedAt: '2026-10-01',
      amount: 13000, open: 13000, currency: 'CNY', opening: { originalAmount: 13000, note: '期初应收', registeredAt: c.now, registeredBy: c.actorName } });
    const run = (command: MistCommand) => { const out = applyMistCommand(state, command, c); state = out.state; return out.result as { id: string }; };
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
});
