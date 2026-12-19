import { describe, expect, it } from 'vitest';
import { agingBucket, buildCustomerSales, buildOrderMargin, buildOrderMarginCny, buildOrderProgress, buildReceivableAging } from './PlatformReports';
import { applyMistCommand, createMistState, type MistCommand, type MistContext } from '../../../../../server/src/shared/mistWorkspace';
import { rebateCandidateBills } from '../../../../../server/src/shared/mistExportRebate';

const order = (id: string, o: Record<string, unknown> = {}) => ({ id, code: 'SO-' + id, customerId: 'c-' + (o.customer ?? 'A'), customer: 'A', currency: 'USD', amount: 100, due: '2026-10-20', progress: 50, state: '生产中', tone: 'neutral', createdAt: '2026-10-01T02:00:00Z', governance: { status: 'approved' }, ...o });
const invoice = (id: string, orderId: string, o: Record<string, unknown> = {}) => ({ id, code: 'INV-' + id, orderId, order: '', customer: 'A', currency: 'USD', amount: 100, open: 100, due: '2026-10-01', ...o });
const state = (orders: any[], invoices: any[] = []) => ({ orders, invoices } as any);

describe('报表中心', () => {
  it('counts only effective external contracts in customer sales, keeping the approved version during a change', () => {
    const statuses = ['draft', 'pending', 'rejected', 'cancelled', 'void', 'approved'];
    const s = state(statuses.map(status => order(status, {governance:{status, changeDraft:{status:'pending'}}})));
    expect(buildCustomerSales(s).map(r => [r.orders, r.amount])).toEqual([[1,100]]);
  });
  it('excludes internal budgets from customer sales and sales-order margins',()=>{
    const s={...state([order('external'),order('internal',{amount:500,governance:{status:'approved',contract:{kind:'internal'}}})]),fulfillment:{purchases:[]},payables:{bills:[]}};
    expect(buildCustomerSales(s).map(row=>[row.orders,row.amount])).toEqual([[1,100]]);
    expect(buildOrderMargin(s).map(row=>row.id)).toEqual(['external']);
  });
  it('sums customer sales per currency, excludes void invoices and separates real cash receipts from non-cash adjustments', () => {
    const s = {
      ...state(
        [order('1'), order('2', { currency: 'CNY', amount: 50 }), order('3', { createdAt: '2026-09-30T17:00:00Z' }), order('4', { customer: 'B', customerId: 'c-B', amount: 300 })],
        [invoice('i1', '1', { open: 25 }), invoice('i2', '1', { voidedAt: '2026-10-02T00:00:00Z', open: 100 }), invoice('i3', '2', { currency: 'CNY', amount: 50, open: 50 })],
      ),
      allocations: [{ id: 'a1', receiptId: 'r1', invoiceId: 'i1', amount: 60, currency: 'USD' }],
    };
    const rows = buildCustomerSales(s, '2026-10-01');
    expect(rows.map(r => [r.customer, r.currency, r.orders, r.amount, r.invoiced, r.received, r.adjusted, r.open])).toEqual([
      ['A', 'CNY', 1, 50, 50, 0, 0, 50],
      ['B', 'USD', 1, 300, 0, 0, 0, 0],
      ['A', 'USD', 2, 200, 100, 60, 15, 25],
    ]);
    expect(buildCustomerSales(s, '2026-10-02')).toEqual([]);
  });
  it('counts sales by shipment departure or invoice date when asked, skipping orders without that date', () => {
    const s = { ...state([order('1'), order('2')], [invoice('i1', '1', { issuedAt: '2026-10-15T02:00:00Z' })]), fulfillment: { shipments: [{ id: 's1', state: 'departed', departedAt: '2026-10-20T02:00:00Z', lines: [{ orderId: '2' }] }] } };
    expect(buildCustomerSales(s, '2026-10-10', '', '', 'invoice').map(r => r.orders)).toEqual([1]);
    expect(buildCustomerSales(s, '2026-10-16', '', '', 'invoice')).toEqual([]);
    expect(buildCustomerSales(s, '2026-10-16', '', '', 'shipment').map(r => [r.orders, r.amount])).toEqual([[1, 100]]);
  });
  it('buckets open receivables by days past due and skips settled or void invoices', () => {
    expect(['2026-10-15', '2026-10-14', '2026-09-15', '2026-08-16', '2026-07-17', '2026-07-16'].map(d => agingBucket(d, '2026-10-15'))).toEqual(['current', 'd30', 'd30', 'd60', 'd90', 'over']);
    const rows = buildReceivableAging(state([], [invoice('a', 'x', { due: '2026-10-20' }), invoice('b', 'x', { due: '2026-06-01', open: 25.5 }), invoice('c', 'x', { open: 0 }), invoice('d', 'x', { voidedAt: '2026-10-01T00:00:00Z' }), invoice('e', 'x', { currency: 'EUR', open: 7 })]), '2026-10-15');
    expect(rows).toEqual([
      { id: 'A|EUR', customerId: '', customer: 'A', currency: 'EUR', invoices: 1, total: 7, current: 0, d30: 7, d60: 0, d90: 0, over: 0, unknown:0 },
      { id: 'A|USD', customerId: '', customer: 'A', currency: 'USD', invoices: 2, total: 125.5, current: 100, d30: 0, d60: 0, d90: 0, over: 25.5, unknown:0 },
    ]);
  });
  it('lists unfinished orders with overdue first, then due within seven days', () => {
    const rows = buildOrderProgress(state([order('done', { state: '履约完成', due: '2026-01-01' }), order('draft', { governance: { status: 'draft' }, due: '2026-01-01' }), order('made', { progress: 100, state: '出运准备中', due: '2026-10-05' }), order('ok', { due: '2026-11-30' }), order('soon', { due: '2026-10-22' }), order('late', { due: '2026-10-10' }), order('none', { due: '' }), order('badcal', { due: '2026-02-30' }), order('badfmt', { due: 'not-a-date' })]), '2026-10-15');
    expect(rows.map(r => [r.id, r.status, r.lateDays])).toEqual([['made', 'overdue', 10], ['late', 'overdue', 5], ['soon', 'soon', 0], ['ok', 'ontrack', 0], ['none', 'nodue', 0], ['badcal', 'nodue', 0], ['badfmt', 'nodue', 0]]);
    for (const r of rows) expect(Number.isNaN(r.lateDays)).toBe(false);
  });
  it('computes contract-basis gross margin per order in the order currency without FX conversion', () => {
    const purchase = (id: string, orderId: string, o: Record<string, unknown> = {}) => ({ id, code: 'PO-' + id, orderId, state: 'approved', quantity: 10, price: 3.33, currency: 'USD', ...o });
    const s = { orders: [order('1', { amount: 100 }), order('2', { amount: 80 }), order('3', { amount: 50 }), order('4', { governance: { status: 'pending' } }), order('5', { amount: 40 })],
      invoices: [],
      fulfillment: { purchases: [purchase('a', '1'), purchase('b', '1', { quantity: 2, price: 10 }), purchase('c', '1', { state: 'pending' }), purchase('d', '1', { cancellation: { at: 'x' } }), purchase('e', '2', { currency: 'CNY', price: 50 }), purchase('f', '2', { price: 1 }), purchase('g', '4'), purchase('h', '5', { quantity: 1, price: 55 })] },
      payables: { bills: [{ state: 'open', currency: 'USD', lines: [{ purchaseId: 'a', amount: 20 }] }, { state: 'void', currency: 'USD', lines: [{ purchaseId: 'b', amount: 20 }] }] } } as any;
    const rows = buildOrderMargin(s);
    expect(rows.map(r => [r.id, r.status, r.revenue, r.cost, r.margin, r.rate === null ? null : Math.round(r.rate * 1000) / 1000, r.billed, r.pending, r.foreign])).toEqual([
      ['5', 'ok', 40, 55, -15, -0.375, 0, 0, ''],
      ['1', 'ok', 100, 53.3, 46.7, 0.467, 20, 1, ''],
      ['2', 'foreign', 80, 10, null, null, 0, 0, 'CNY 500.00'],
      ['3', 'nocost', 50, 0, null, null, 0, 0, ''],
    ]);
  });

  it('折算人民币毛利：按口径取汇率并标暂估，含退税毛利 = 不含退税毛利 + 本单核准退税；缺汇率不出毛利', () => {
    let n = 0; const ctx: MistContext = { id: () => `rp-${++n}`, now: '2026-10-17T04:00:00Z', actorName: '林舒', actorId: 'demo-finance' };
    let s = createMistState(ctx, 'demo');
    const run = (command: MistCommand) => { s = applyMistCommand(s, command, ctx).state; };
    const customs = s.fulfillment.customs.find(c => s.fulfillment.shipments.find(x => x.id === c.shipmentId)?.state === 'departed')!;
    run({ type: 'rebate.claim.file', payload: { customsId: customs.id, billIds: rebateCandidateBills(s, customs).map(b => b.id), filedAt: '2026-10-16', batchRef: '202610-01' } });
    s = applyMistCommand(s, { type: 'rebate.claim.approve', payload: { id: s.exportRebate!.claims[0].id, date: '2026-10-17', amount: 25000, ref: '审核通知', reason: '部分计税金额调减' } }, { ...ctx, actorId: 'demo-director', actorName: '周敏' }).state;
    const pick = (basis: 'actual' | 'period' | 'quote') => buildOrderMarginCny(s, basis, '2026-10', '2026-10-17').find(r => r.code === 'SO-G-2026-017')!;
    const period = pick('period');
    expect(period).toMatchObject({ status: 'ok', estimated: true, revenue: 41850, revenueCny: 297888.3, rebate: { expected: 26000, approved: 25000, received: 0 } });
    expect(period.fx?.label).toContain('2026-09 月末 7.1180');
    expect(Math.round((period.marginIn! - period.marginEx!) * 100) / 100).toBe(25000);
    expect(period.marginEx).toBe(Math.round((297888.3 - period.costCny!) * 100) / 100);
    // 报价预计：订单未关联填了报价汇率的报价 → 缺汇率；关联后取报价版本上的汇率
    expect(pick('quote')).toMatchObject({ status: 'norate', missing: ['USD'] });
    const order = s.orders.find(o => o.code === 'SO-G-2026-017')!;
    s.market.quotations.push({ id: 'q-fx', code: 'QT-FX-1', currency: 'USD', fxRate: '7.20' } as any);
    s.orderLines.filter(l => l.orderId === order.id).forEach(l => Object.assign(l, { sourceQuotationId: 'q-fx' }));
    expect(pick('quote')).toMatchObject({ status: 'ok', estimated: true, revenueCny: 301320 });
    // 尚无结汇对应到账：实际口径整单按月末汇率暂估
    expect(pick('actual')).toMatchObject({ status: 'ok', estimated: true, revenueCny: 297888.3 });
    expect(pick('actual').fx?.label).toContain('暂估 41850.00 @7.1180');
    expect(buildOrderMarginCny(s, 'actual', '2026-07', '2026-10-17').find(r => r.code === 'SO-G-2026-017')).toMatchObject({ status: 'norate', marginEx: null, missing: ['USD'] });
    const eur = buildOrderMarginCny(s, 'quote', '2026-10', '2026-10-17').find(r => r.currency === 'EUR')!;
    expect(eur.status).toBe('norate');
    // 少收结清后按实收退税额计入含退税毛利（不虚增未到账部分）
    s.receipts.push({ id: 'r-tax-short', code: 'BR-TX', date: '2026-10-17', payer: '国家金库', amount: 20000, remaining: 20000, currency: 'CNY', ref: '退税', state: 'unmatched' });
    run({ type: 'rebate.claim.receive', payload: { id: s.exportRebate!.claims[0].id, receiptId: 'r-tax-short', amount: 20000, settle: true, reason: '少退 5000 结清' } });
    const settledPeriod = pick('period');
    expect(Math.round((settledPeriod.marginIn! - settledPeriod.marginEx!) * 100) / 100).toBe(20000);
  });
});

import { rebateAccess } from './RebatePanel';
describe('退税金额可读程度', () => {
  it('无 tax:read 为无权查看；被 sensitive:tax_base 掩码为已隐藏；否则完整', () => {
    const s = createMistState({ id: () => 'x', now: '2026-10-17T04:00:00Z', actorName: 't' }, 'empty');
    expect(rebateAccess(s)).toBe('full');
    expect(rebateAccess(s, [{ key: 'exportRebate' }])).toBe('denied');
    s.exportRebate = { rates: [], claims: [{ taxMasked: true } as any] };
    expect(rebateAccess(s)).toBe('masked');
  });
});

it('keeps unresolved due dates in a separate aging amount without calling them overdue or dropping receivables',()=>{
 const s={...state([order('u')],[invoice('unknown','u',{due:'',open:100}),invoice('late','u',{due:'2026-10-01',open:25}),invoice('pending','u',{due:'',open:50,financeStatus:'pending'})]),customers:[]};
 const rows=buildReceivableAging(s,'2026-10-20');expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({customerId:'c-A',total:125,unknown:100,d30:25,current:0,over:0,invoices:2});expect(rows[0].total).toBe(rows[0].unknown+rows[0].current+rows[0].d30+rows[0].d60+rows[0].d90+rows[0].over);expect(agingBucket('','2026-10-20')).toBe('unknown');expect(agingBucket('2026-02-30','2026-10-20')).toBe('unknown');
});

it('flags domestic orders on buildOrderMargin and buildOrderMarginCny for N/A rebate & tax-incl basis',()=>{
 const dom=order('dom',{currency:'CNY',amount:1000,tradeScope:'domestic'});
 const s={...state([dom]),fulfillment:{purchases:[{id:'p1',code:'PO-1',orderId:'dom',state:'approved',quantity:10,price:60,currency:'CNY'}]},payables:{bills:[]}} as any;
 expect(buildOrderMargin(s)[0].domestic).toBe(true);
 expect(buildOrderMarginCny(s,'period','2026-10','2026-10-20')[0].domestic).toBe(true);
});

it('W25: uses exact minor-unit lineAmountMinor for 4-decimal quantities like 33.335 * 3 in buildOrderMargin and buildOrderMarginCny', () => {
  // IEEE 754 float: Math.round(33.335 * 3 * 100) === 10000 (loses 1 cent); exact BigInt lineAmountMinor(33.335, 3) === 10001.
  const s = {
    orders: [
      order('cny-exact', { currency: 'CNY', amount: 200 }),
      order('usd-exact', { currency: 'USD', amount: 200 }),
    ],
    invoices: [],
    fulfillment: {
      purchases: [
        { id: 'p-cny', code: 'PO-CNY', orderId: 'cny-exact', state: 'approved', quantity: 33.335, price: 3, currency: 'CNY' },
        { id: 'p-usd', code: 'PO-USD', orderId: 'usd-exact', state: 'approved', quantity: 33.335, price: 3, currency: 'USD' },
      ],
    },
    payables: {
      bills: [
        { state: 'open', currency: 'CNY', lines: [{ purchaseId: 'p-cny', amount: 50.01 }, { purchaseId: 'p-cny', amount: 50 }] },
        { state: 'void', currency: 'CNY', lines: [{ purchaseId: 'p-cny', amount: 999 }] },
        { state: 'open', currency: 'EUR', lines: [{ purchaseId: 'p-cny', amount: 888 }] },
      ],
    },
    fxPeriodRates: [{ id: 'fx-usd', currency: 'USD', month: '2026-10', rate: '7.00' }],
  } as any;

  const origRows = buildOrderMargin(s);
  const cnyOrig = origRows.find(r => r.id === 'cny-exact')!;
  const usdOrig = origRows.find(r => r.id === 'usd-exact')!;
  expect(cnyOrig.cost).toBe(100.01);
  expect(cnyOrig.margin).toBe(99.99);
  expect(cnyOrig.billed).toBe(100.01);
  expect(usdOrig.cost).toBe(100.01);
  expect(usdOrig.margin).toBe(99.99);

  const cnyRows = buildOrderMarginCny(s, 'period', '2026-10', '2026-10-20');
  const cnyManaged = cnyRows.find(r => r.id === 'cny-exact')!;
  const usdManaged = cnyRows.find(r => r.id === 'usd-exact')!;
  expect(cnyManaged.costCny).toBe(100.01);
  expect(cnyManaged.marginEx).toBe(99.99);
  // 10001 minor * 7.00 = 70007 minor = 700.07 CNY (float Math.round(33.335 * 3 * 100) * 7 would give 700.00!)
  expect(usdManaged.costCny).toBe(700.07);
  expect(usdManaged.marginEx).toBe(699.93);
});

it('W32 (P0-1): computes buildOrderMargin and buildOrderMarginCny for 3-4 decimal purchase unit prices without throwing', () => {
  const s = {
    orders: [
      order('cny-trim', { currency: 'CNY', amount: 2000 }),
      order('usd-fab', { currency: 'USD', amount: 5000 }),
    ],
    invoices: [],
    fulfillment: {
      purchases: [
        { id: 'p-trim', code: 'PO-T', orderId: 'cny-trim', state: 'approved', quantity: 10000, price: 0.085, currency: 'CNY' },
        { id: 'p-fab', code: 'PO-F', orderId: 'usd-fab', state: 'approved', quantity: 1000, price: 3.455, currency: 'USD' },
      ],
    },
    payables: { bills: [] },
    fxPeriodRates: [{ id: 'fx-usd', currency: 'USD', month: '2026-10', rate: '7.00' }],
  } as any;

  const origRows = buildOrderMargin(s);
  expect(origRows.find(r => r.id === 'cny-trim')!.cost).toBe(850);
  expect(origRows.find(r => r.id === 'usd-fab')!.cost).toBe(3455);

  const cnyRows = buildOrderMarginCny(s, 'period', '2026-10', '2026-10-20');
  expect(cnyRows.find(r => r.id === 'cny-trim')!.costCny).toBe(850);
  expect(cnyRows.find(r => r.id === 'usd-fab')!.costCny).toBe(24185);
});
