import { describe, expect, it, vi } from 'vitest';
import * as fxRates from './mistFxRates';
import { applyMistCommand, createMistState, mistCommandPermission, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { activeExpenses, applyOrderCostCommand, orderActualCost, orderRevenueSplit, shipmentOrderBases, splitMinor, type OrderCostCommand } from './mistOrderCost';
import { MistCommandError } from './mistWorkspacePure';
import { financialClaimCostBasis, orderClaimCostLines } from './mistClaimCost';
import {frozenCreditDocumentFixture,appendFrozenCreditDocumentV2,CREDIT_DOCUMENT_IDS} from '../mist/__tests__/creditDocumentsFixture';

function fixture() {
  let i = 0; const ctx = { id: () => `oc-${++i}`, now: '2026-10-18T02:00:00Z', actorName: '财务李', actorId: 'demo-reviewer' } as unknown as MistContext;
  let state = createMistState(ctx, 'demo') as MistState & Record<string, any>;
  const shipment = state.fulfillment.shipments[0];
  const o17 = state.orders.find(o => o.code === 'SO-G-2026-017')!, o18 = state.orders.find(o => o.code === 'SO-G-2026-018')!;
  // 拼一票：把 018 的一个条目也装进这票出运，并录装箱
  const l18 = state.orderLines.find(l => l.orderId === o18.id)!;
  shipment.lines.push({ lineId: l18.id, orderId: o18.id, quantity: 100, factoryConfirmedAt: '2026-10-10T00:00:00Z' });
  state.fulfillment.packing.push({ id: 'pk-x', shipmentId: shipment.id, lineId: l18.id, carton: '1-10', quantity: 100, netWeight: 90, grossWeight: 100, volume: 1, note: '' });
  state.fxPeriodRates = [{ id: 'fx1', currency: 'USD', month: '2026-10', rate: '7.100000' }];
  const run = (type: string, payload: Record<string, unknown>) => { const r = applyMistCommand(state, { type, payload } as unknown as MistCommand, ctx); state = r.state as typeof state; return r.result as { id: string }; };
  return { run, shipment, o17, o18, get state() { return state; } };
}

describe('订单实际成本与费用分摊', () => {
  it('deducts an executed customer credit once and includes only active cash recovery allocations without changing the invoice or ledger',()=>{
    const state=appendFrozenCreditDocumentV2(frozenCreditDocumentFixture({id:'proof',name:'approval.txt',mimeType:'text/plain',size:1} as any));
    const id=CREDIT_DOCUMENT_IDS.order;
    state.fxPeriodRates=[{id:'period',currency:'USD',month:'2026-10',rate:'1'}] as any;
    state.invoices[0].bankCharges=[{id:'fee',amount:2,currency:'USD'}] as any;
    state.fulfillment.purchases=[{id:'claim-po',code:'PO-CLAIM',orderId:id,lineId:'line-fixture',kind:'finished',state:'approved',quantity:1,price:30,currency:'CNY'} as any];state.payables!.bills=[];
    state.platform.claims[0].coordination={notices:[],verifications:[],recoveries:[{id:'recovery',currency:'CNY',state:'Settled',settled:8,settlements:[{id:'first',kind:'receipt',amount:4,currency:'CNY',receiptId:'bank'},{id:'old',kind:'receipt',amount:2,currency:'CNY',receiptId:'bank',reversed:{reason:'corrected'}},{id:'new',kind:'receipt',amount:2,currency:'CNY',receiptId:'bank'},{id:'noncash',kind:'noncash',amount:2,currency:'CNY'}]}]} as any;
    state.platform.creditApplications=[{id:'application-a',creditId:CREDIT_DOCUMENT_IDS.credit,amount:8},{id:'application-b',creditId:CREDIT_DOCUMENT_IDS.credit,amount:12}] as any;
    const before=structuredClone(state),result=orderActualCost(state,id,'actual','2026-10','2026-10-14');
    expect(result).toMatchObject({revenueCny:46,purchaseCny:30,expenseCny:2,marginEx:14});
    expect((result.includedCredits??[]).map(row=>row.amount)).toEqual([-20]);expect(state).toEqual(before);
    state.platform.claims[0].coordination!.recoveries[0].settlements![2].reversed={reason:'pending reallocation'} as any;
    expect(orderActualCost(state,id,'actual','2026-10','2026-10-14').revenueCny).toBe(44);
  });
  it('exposes the actual-basis fallback exchange source and marks the foreign expense estimate without changing money or state',()=>{
    const state=createMistState({id:()=>'',now:'2026-10-08T00:18:00Z',actorName:'财务'},'empty') as MistState & Record<string,any>;
    state.orders.push({id:'free',code:'SO-FREE',customer:'客户',currency:'USD',amount:0} as any);
    state.fxPeriodRates=[{id:'period',currency:'USD',month:'2026-09',rate:'7.1180'}];
    state.orderCosts={expenses:[{id:'freight',code:'FY-1',category:'freight',currency:'USD',amount:65,shares:[{orderId:'free',orderCode:'SO-FREE',basisValue:1,amount:65}],scope:'orders',basis:'equal',vendor:'物流'} as any]};
    const before=structuredClone(state),result=orderActualCost(state,'free','actual','2026-10','2026-10-08');
    expect(result).toMatchObject({revenueCny:0,expenseCny:462.67,marginEx:null,estimated:true,status:'nocost'});
    expect(result.expenses[0]).toMatchObject({amount:65,cny:462.67,estimated:true,fx:{rate:7.118,label:'2026-09 月末 7.1180（暂估）',estimated:true}});expect(state).toEqual(before);
  });
  it.each([false,true])('converts net sales after credits using only their actual/period FX coverage (missing period %s)',missingPeriod=>{
    const state=appendFrozenCreditDocumentV2(frozenCreditDocumentFixture({id:'proof',name:'approval.txt',mimeType:'text/plain',size:1} as any)),id=CREDIT_DOCUMENT_IDS.order;
    state.payables!.bills=[];state.fulfillment.purchases=[{id:'po',code:'PO',orderId:id,lineId:'line-fixture',kind:'finished',state:'approved',quantity:1,price:30,currency:'CNY'} as any];
    state.payables!.bills=[{id:'bill',code:'AP',state:'open',currency:'CNY',amount:30,lines:[{purchaseId:'po',amount:30}]} as any];
    const settled=missingPeriod?50:30;state.fxPeriodRates=missingPeriod?[]:[{id:'period',currency:'USD',month:'2026-10',rate:'7'}] as any;
    state.receipts=[{id:'received',date:'2026-10-13',currency:'USD',amount:settled,remaining:0} as any];state.allocations=[{id:'allocated',receiptId:'received',invoiceId:CREDIT_DOCUMENT_IDS.invoice,amount:settled,currency:'USD'} as any];
    state.fxRecords=[{id:'converted',kind:'settlement',date:'2026-10-13',currency:'USD',amount:settled,localCurrency:'CNY',localAmount:settled*6,receipts:[{receiptId:'received',amount:settled}]} as any];
    const result=orderActualCost(state,id,'actual','2026-10','2026-10-14');
    expect(result).toMatchObject({revenueCny:missingPeriod?240:250,marginEx:missingPeriod?210:220,status:'ok',estimated:!missingPeriod});
    expect(result.revenue.reduce((sum,row)=>sum+row.amount,0)).toBe(40);expect(result.includedCredits![0].amount).toBe(-20);
  });

  it('does not report a margin for an external order without an approved purchase (fin37)', () => {
    const f = fixture(), s = structuredClone(f.state) as MistState & Record<string, any>;
    const o = s.orders.find(x => x.code === 'SO-G-2026-015')!, mine = s.fulfillment.purchases.filter(p => p.orderId === o.id);
    expect(mine.map(p => p.state).sort()).toEqual(['approved', 'draft']);
    expect(orderActualCost(s, o.id, 'period', '2026-10', '2026-10-18')).toMatchObject({ status: 'ok', pendingPurchases: 1 });
    for (const p of mine) p.state = 'pending';
    const r = orderActualCost(s, o.id, 'period', '2026-10', '2026-10-18');
    expect(r).toMatchObject({ status: 'nocost', marginEx: null, marginIn: null, purchaseCny: 0, pendingPurchases: 2 });
    expect(r.revenueCny).toBeGreaterThan(0);
  });

  it('keeps an internal budget out of external revenue while retaining its costs',()=>{
    const ctx={id:()=>'',now:'2026-10-24T00:00:00Z',actorName:'Finance'},state=createMistState(ctx,'empty') as MistState & Record<string,any>;
    state.orders.push({id:'internal',code:'INT-1',customer:'Production team',currency:'CNY',amount:500,governance:{contract:{kind:'internal'}}} as any);
    state.orderCosts={expenses:[{id:'expense',code:'EXP-1',category:'trucking',currency:'CNY',amount:50,shares:[{orderId:'internal',orderCode:'INT-1',basisValue:1,amount:50}],scope:'orders',basis:'manual',vendor:'Carrier'} as any]};
    const result=orderActualCost(state,'internal','period','2026-10','2026-10-24');
    expect(result.revenue).toEqual([]);expect(result.revenueCny).toBe(0);expect(result.expenseCny).toBe(50);expect(result.rateIn).toBeNull();
    // An internal budget has no sale: no margin and no export rebate, only its actual cost.
    expect(result).toMatchObject({internal:true,costCny:50,marginEx:null,marginIn:null,rebate:{expected:0,approved:0,received:0,used:0}});
  });
  it('does not attribute an export rebate to an internal order even when its purchase bill is in a rebate claim',()=>{
    const ctx={id:()=>'',now:'2026-10-24T00:00:00Z',actorName:'Finance'},state=createMistState(ctx,'empty') as MistState & Record<string,any>;
    state.orders.push({id:'internal',code:'INT-1',customer:'Production team',currency:'CNY',amount:500,governance:{contract:{kind:'internal'}}} as any);
    state.fulfillment.purchases.push({id:'po',orderId:'internal',currency:'CNY',amount:100} as any);
    state.payables={...(state.payables||{}),bills:[{id:'bill',amount:100,currency:'CNY',lines:[{purchaseId:'po',amount:100}]}]} as any;
    state.exportRebate={claims:[{id:'claim',state:'filed',expected:13,lines:[{billId:'bill',rebate:13}]}]} as any;
    const result=orderActualCost(state,'internal','period','2026-10','2026-10-24');
    expect(result.rebate.used).toBe(0);expect(result.marginIn).toBeNull();
  });
  it('费用转应付票据：按票付款，不重复计成本；已转的费用须先作废票据', () => {
    const f = fixture();
    const supplier = f.state.market.suppliers[0];
    const { id } = f.run('cost.expense.register', { category: 'freight', vendor: '某货代', ref: 'FW-881', date: '2026-10-15', currency: 'USD', amount: 1000, scope: 'shipment', shipmentId: f.shipment.id, basis: 'volume' });
    const before = orderActualCost(f.state, f.o17.id, 'period', '2026-10', '2026-10-18').purchaseCny;
    expect(() => f.run('cost.expense.payable', { id, supplierId: 'nope', due: '2026-11-15' })).toThrow('已建档的供应商');
    expect(() => f.run('cost.expense.payable', { id, supplierId: supplier.id, due: '2026-10-01' })).toThrow('早于费用日期');
    expect(() => f.run('cost.expense.payable', { id, supplierId: supplier.id, due: '2026-11-15', taxAmount: '60' })).toThrow('仅人民币费用票据可登记中国增值税进项税额');
    const bill = f.run('cost.expense.payable', { id, supplierId: supplier.id, due: '2026-11-15' });
    const row = f.state.payables.bills.find((b: any) => b.id === bill.id);
    expect(row).toMatchObject({ supplierId: supplier.id, invoiceNo: 'FW-881', invoiceDate: '2026-10-15', currency: 'USD', amount: 1000, taxAmount: 0, invoiceType: 'other', lines: [], expenseId: id, state: 'open' });
    expect(orderActualCost(f.state, f.o17.id, 'period', '2026-10', '2026-10-18').purchaseCny).toBe(before);
    expect(() => f.run('cost.expense.payable', { id, supplierId: supplier.id, due: '2026-11-15' })).toThrow('已转应付票据');
    expect(() => f.run('cost.expense.void', { id, reason: '重开' })).toThrow('请先在应付待办作废');
    f.run('payable.bill.void', { id: bill.id, reason: '货代重开发票' });
    f.run('cost.expense.void', { id, reason: '货代重开发票' });
    expect(activeExpenses(f.state).some(x => x.id === id)).toBe(false);
  });
  it('费用已部分付款时须先冲回付款、撤回申请、作废票据，才可作废费用', () => {
    const f = fixture(), supplier = f.state.market.suppliers[0];
    const expense = f.run('cost.expense.register', { category: 'freight', vendor: '模拟货代', ref: 'EXP-PARTIAL', date: '2026-10-15', currency: 'CNY', amount: 1000.01, scope: 'orders', orderIds: [f.o17.id], basis: 'equal' });
    const bill = f.run('cost.expense.payable', { id: expense.id, supplierId: supplier.id, due: '2026-11-15' });
    let s: MistState = f.state, n = 0;
    const run = (type: string, payload: Record<string, unknown>, actor = 'finance') => {
      const r = applyMistCommand(s, { type, payload } as MistCommand, { id: () => `expense-payment-${++n}`, now: '2026-10-18T02:00:00Z', actorId: actor, actorName: actor, authority: { supplier: {}, paymentTierReviewerIds: { pay_lt5: ['manager'], pay_gt5: ['manager'], pay_new_supplier: ['director'] } } } as MistContext);
      s = r.state; return r.result;
    };
    const request = run('payable.request.submit', { purpose: 'bill', supplierId: supplier.id, currency: 'CNY', lines: [{ billId: bill.id, amount: 600.01 }], reason: '按票分期付款' }, 'buyer');
    run('payable.request.decide', { id: request.id, decision: 'approved', note: '核对一致' }, 'manager');
    if (s.payables!.requests!.find(r => r.id === request.id)!.state === 'pending') run('payable.request.decide', { id: request.id, decision: 'approved', note: '首笔加签' }, 'director');
    const paid = run('payable.payment.register', { requestId: request.id, date: '2026-10-18', amount: 600.01, reference: 'EXP-BANK', allocations: [{ billId: bill.id, amount: 600.01 }] });
    const before = structuredClone(s);
    expect(() => run('cost.expense.void', { id: expense.id, reason: '更正' })).toThrow('请先在应付待办作废');
    expect(() => run('payable.bill.void', { id: bill.id, reason: '更正' })).toThrow('先冲回');
    expect(s).toEqual(before);
    run('payable.payment.reverse', { supplierPaymentId: paid.id, reason: '银行退回' });
    expect(() => run('payable.bill.void', { id: bill.id, reason: '更正' })).toThrow('先撤回申请');
    run('payable.request.cancel', { id: request.id, reason: '重新登记费用' }, 'buyer');
    run('payable.bill.void', { id: bill.id, reason: '更正' });
    run('cost.expense.void', { id: expense.id, reason: '更正' });
    expect(activeExpenses(s).some(e => e.id === expense.id)).toBe(false);
    expect(() => run('cost.expense.payable', { id: expense.id, supplierId: supplier.id, due: '2026-11-15' })).toThrow('已作废');
  });

  it('最大余数法分摊到分，合计不差一分', () => {
    expect(splitMinor(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(splitMinor(1001, [2, 1]).reduce((a, b) => a + b, 0)).toBe(1001);
    expect(() => splitMinor(100, [0, 0])).toThrow('合计为 0');
  });
  it('按出运体积分摊海运费，并冻结每单金额；作废保留记录', () => {
    expect(mistCommandPermission({ type: 'cost.expense.register', payload: {} } as unknown as MistCommand)).toBe('invoices:write');
    const f = fixture();
    const bases = shipmentOrderBases(f.state, f.shipment.id).rows;
    const v17 = bases.find(b => b.orderId === f.o17.id)!.volume, v18 = bases.find(b => b.orderId === f.o18.id)!.volume;
    expect(v18).toBe(1); expect(v17).toBeGreaterThan(0);
    const { id } = f.run('cost.expense.register', { category: 'freight', vendor: '某货代', date: '2026-10-15', currency: 'USD', amount: 1000, scope: 'shipment', shipmentId: f.shipment.id, basis: 'volume' });
    const e = activeExpenses(f.state).find(x => x.id === id)!;
    expect(e.code).toBe('FY-2026-0001');
    expect(e.shares.reduce((n, s) => n + Math.round(s.amount * 100), 0)).toBe(100000);
    expect(e.shares.find(s => s.orderId === f.o18.id)!.amount).toBeCloseTo(1000 * v18 / (v17 + v18), 1);
    // 装箱变化不改历史
    f.state.fulfillment.packing.find(p => p.id === 'pk-x')!.volume = 50;
    expect(activeExpenses(f.state).find(x => x.id === id)!.shares).toEqual(e.shares);
    expect(() => f.run('cost.expense.void', { id, reason: '' })).toThrow('作废原因');
    f.run('cost.expense.void', { id, reason: '货代重开发票' });
    expect(activeExpenses(f.state)).toHaveLength(0);
    expect(() => f.run('cost.expense.void', { id, reason: '再次' })).toThrow('已作废');
  });
  it('校验：日期、金额、口径与币种；手工分摊须等于总额', () => {
    const f = fixture(), base = { category: 'commission', date: '2026-10-15', currency: 'USD', amount: 300, scope: 'orders', orderIds: [f.o17.id, f.o18.id] };
    expect(() => f.run('cost.expense.register', { ...base, basis: 'volume' })).toThrow('不能按体积');
    expect(() => f.run('cost.expense.register', { ...base, basis: 'value', date: '2026-10-19' })).toThrow('不能晚于今天');
    expect(() => f.run('cost.expense.register', { ...base, basis: 'value', amount: 0 })).toThrow('大于 0');
    expect(() => f.run('cost.expense.register', { ...base, basis: 'manual', manual: [{ orderId: f.o17.id, amount: 100 }] })).toThrow('不一致');
    const eur = f.state.orders.find(o => o.currency === 'EUR')!;
    expect(() => f.run('cost.expense.register', { ...base, orderIds: [f.o17.id, eur.id], basis: 'value' })).toThrow('币种不同');
    const { id } = f.run('cost.expense.register', { ...base, basis: 'manual', manual: [{ orderId: f.o17.id, amount: 100 }, { orderId: f.o18.id, amount: 200 }] });
    expect(activeExpenses(f.state).find(x => x.id === id)!.shares.map(s => s.amount)).toEqual([100, 200]);
  });
  it('短交结案后按已确认结算计采购成本，不再暂估未交部分；未最终结算的采购照旧暂估', () => {
    const build = (final: boolean) => {
      const state = createMistState({ id: () => '', now: '2026-10-24T00:00:00Z', actorName: '财务' }, 'empty') as MistState & Record<string, any>;
      state.orders.push({ id: 'o', code: 'SO-SHORT', customer: '客户', currency: 'CNY', amount: 2000 } as any);
      state.invoices.push({ id: 'i', code: 'CI-SHORT', orderId: 'o', order: 'SO-SHORT', customer: '客户', due: '2026-12-01', amount: 2000, open: 2000, currency: 'CNY', financeStatus: 'confirmed' } as any);
      // 合同 100 件 × 10 = 1000；实收 80 件已结算 800 并到票，供应商不再补交 20 件。
      state.fulfillment.purchases.push({ id: 'po', code: 'PO-SHORT', orderId: 'o', supplier: '面料厂', state: 'approved', quantity: 100, price: 10, currency: 'CNY', kind: 'material', domain: 'garment' } as any);
      state.payables = { ...(state.payables || {}), bills: [{ id: 'b', state: 'open', amount: 800, currency: 'CNY', lines: [{ purchaseId: 'po', amount: 800 }] }], deductions: [{ id: 'd', billId: 'b', amount: 50 }],
        settlements: [{ id: 's1', purchaseId: 'po', state: 'confirmed', amount: 800, final: false }, ...(final ? [{ id: 's2', purchaseId: 'po', state: 'confirmed', amount: 0, final: true }] : [])] } as any;
      return orderActualCost(state, 'o', 'period', '2026-10', '2026-10-24');
    };
    const closed = build(true);
    expect(closed.purchases.some(l => l.key === 'est:po')).toBe(false);
    expect(closed).toMatchObject({ status: 'ok', purchaseCny: 750, marginEx: 1250, estimated: false });
    const open = build(false);
    expect(open.purchases.find(l => l.key === 'est:po')).toMatchObject({ amount: 200, estimated: true });
    expect(open).toMatchObject({ purchaseCny: 950, marginEx: 1050, estimated: true });
  });

  it('订单实际核算：发票收入、已到票采购 + 暂估、分摊费用、退税；缺汇率不出结果', () => {
    const f = fixture();
    f.run('cost.expense.register', { category: 'freight', date: '2026-10-15', currency: 'USD', amount: 1000, scope: 'shipment', shipmentId: f.shipment.id, basis: 'volume' });
    f.run('cost.expense.register', { category: 'bank', date: '2026-10-15', currency: 'CNY', amount: 50, scope: 'orders', orderIds: [f.o17.id], basis: 'equal' });
    const r = orderActualCost(f.state, f.o17.id, 'period', '2026-10', '2026-10-18');
    expect(r.status).toBe('ok');
    expect(r.expenses).toHaveLength(2);
    expect(r.purchases.length).toBeGreaterThan(0);
    const sumCny = (rows: { cny: number | null }[]) => Math.round(rows.reduce((n, x) => n + x.cny! * 100, 0)) / 100;
    expect(r.revenueCny).toBeCloseTo(sumCny(r.revenue), 2);
    expect(r.marginEx).toBeCloseTo(r.revenueCny! - r.purchaseCny! - r.expenseCny!, 1);
    expect(r.marginIn).toBeCloseTo(r.marginEx! + r.rebate.used, 1);
    const bank = r.expenses.find(x => x.currency === 'CNY')!;
    expect(bank).toMatchObject({ amount: 50, cny: 50 });
    f.state.fxPeriodRates = [];
    const n = orderActualCost(f.state, f.o17.id, 'period', '2026-10', '2026-10-18');
    expect(n).toMatchObject({ status: 'norate', marginEx: null, missing: ['USD'] });
  });

  it('splits invoiced revenue from open order value on the same FX basis without changing orderActualCost', () => {
    const ctx = { id: () => '', now: '2026-10-24T00:00:00Z', actorName: '财务' } as unknown as MistContext;
    const state = createMistState(ctx, 'empty') as MistState & Record<string, any>;
    state.orders.push(
      { id: 'invoiced', code: 'SO-INV', customer: '客户', currency: 'USD', amount: 34000 } as any,
      { id: 'partial', code: 'SO-PART', customer: '客户', currency: 'USD', amount: 34000 } as any,
      { id: 'open', code: 'SO-OPEN', customer: '客户', currency: 'USD', amount: 34000 } as any,
      { id: 'internal', code: 'INT-1', customer: '生产', currency: 'CNY', amount: 500, governance: { contract: { kind: 'internal' } } } as any);
    state.fxPeriodRates = [{ id: 'fx', currency: 'USD', month: '2026-10', rate: '7.2' }];
    state.invoices.push(
      { id: 'ci-full', code: 'CI-FULL', orderId: 'invoiced', order: 'SO-INV', customer: '客户', due: '2026-12-01', amount: 34000, open: 0, currency: 'USD', financeStatus: 'confirmed' } as any,
      { id: 'ci-part', code: 'CI-PART', orderId: 'partial', order: 'SO-PART', customer: '客户', due: '2026-12-01', amount: 20000, open: 20000, currency: 'USD', financeStatus: 'confirmed' } as any,
      { id: 'ci-void', code: 'CI-VOID', orderId: 'open', order: 'SO-OPEN', customer: '客户', due: '2026-12-01', amount: 34000, open: 0, currency: 'USD', voidedAt: '2026-10-02' } as any,
      { id: 'ci-pending', code: 'CI-PENDING', orderId: 'open', order: 'SO-OPEN', customer: '客户', due: '2026-12-01', amount: 34000, open: 34000, currency: 'USD', financeStatus: 'pending' } as any,
      { id: 'ci-rejected', code: 'CI-REJECTED', orderId: 'open', order: 'SO-OPEN', customer: '客户', due: '2026-12-01', amount: 34000, open: 0, currency: 'USD', financeStatus: 'rejected' } as any);
    const before = structuredClone(state);
    // 全部已开票：在手订单金额为 0。
    expect(orderRevenueSplit(state, 'invoiced', 'period', '2026-10', '2026-10-24')).toMatchObject({ invoicedCny: 244800, uninvoicedCny: 0, missing: [] });
    // 部分开票：两项合计等于订单金额（同一汇率口径），可自证。
    const partial = orderRevenueSplit(state, 'partial', 'period', '2026-10', '2026-10-24');
    expect(partial).toMatchObject({ invoicedCny: 144000, uninvoicedCny: 100800, missing: [] });
    expect(partial.invoicedCny! + partial.uninvoicedCny!).toBe(244800);
    // 作废、待财务确认、已驳回的发票既不计入已开票，也不抬高在手订单金额。
    expect(orderRevenueSplit(state, 'open', 'period', '2026-10', '2026-10-24')).toMatchObject({ invoicedCny: 0, uninvoicedCny: 244800, missing: [] });
    // 内部订单金额是预算，不计对外收入，也不计在手订单金额。
    expect(orderRevenueSplit(state, 'internal', 'period', '2026-10', '2026-10-24')).toMatchObject({ invoicedCny: 0, uninvoicedCny: 0, missing: [] });
    // orderActualCost 的已有字段语义不变：未开票部分仍按合同暂估计入管理口径收入。
    expect(orderActualCost(state, 'open', 'period', '2026-10', '2026-10-24').revenueCny).toBe(244800);
    expect(state).toEqual(before);
    // 缺汇率不出数、不猜。
    state.fxPeriodRates = [];
    expect(orderRevenueSplit(state, 'invoiced', 'period', '2026-10', '2026-10-24')).toMatchObject({ invoicedCny: null, uninvoicedCny: 0, missing: ['USD'] });
    expect(orderRevenueSplit(state, 'open', 'period', '2026-10', '2026-10-24')).toMatchObject({ invoicedCny: 0, uninvoicedCny: null, missing: ['USD'] });
    expect(() => orderRevenueSplit(state, 'no-such-order', 'period', '2026-10', '2026-10-24')).toThrow('订单不存在或不可见');
  });

  it('核算口径纳入有效红冲减收入、尾差/坏账计费用，且已少收结清退税按实收计入含退税毛利', () => {
    const ctx = { id: () => '', now: '2026-10-24T00:00:00Z', actorName: '财务' } as unknown as MistContext;
    const state = createMistState(ctx, 'empty') as MistState & Record<string, any>;
    state.orders.push({ id: 'o-adj', code: 'SO-ADJ', customer: '客户', currency: 'CNY', amount: 10000 } as any);
    state.invoices.push({
      id: 'inv-adj', code: 'CI-ADJ', orderId: 'o-adj', order: 'SO-ADJ', customer: '客户',
      due: '2026-11-30', issuedAt: '2026-10-05', amount: 10000, open: 8500, currency: 'CNY', financeStatus: 'confirmed',
      writeoffs: [
        { id: 'w-corr', kind: 'correction', currency: 'CNY', amount: 1000, date: '2026-10-10', reason: '单价更正红冲', at: ctx.now, actor: '财务' },
        { id: 'w-diff', kind: 'difference', currency: 'CNY', amount: 200, date: '2026-10-11', reason: '汇损尾差', at: ctx.now, actor: '财务' },
        { id: 'w-bad', kind: 'badDebt', currency: 'CNY', amount: 300, date: '2026-10-12', reason: '确认坏账', at: ctx.now, actor: '财务' },
        { id: 'w-rev', kind: 'badDebt', currency: 'CNY', amount: 999, date: '2026-10-12', reason: '误记已冲回', at: ctx.now, actor: '财务', reversed: { at: ctx.now, actor: '财务', reason: '冲回' } },
      ],
    } as any);
    state.financeReversals = [{ id: 'rev-w', kind: 'writeoff', targetId: 'w-rev', at: ctx.now, actor: '财务', reason: '冲回' }];
    state.fulfillment.purchases.push({
      id: 'po-adj', code: 'PO-ADJ', orderId: 'o-adj', supplier: '工厂', state: 'approved',
      quantity: 100, price: 60, currency: 'CNY', kind: 'finished', domain: 'garment',
    } as any);
    state.payables = {
      ...(state.payables || {}),
      bills: [{
        id: 'bill-adj', code: 'AP-ADJ', state: 'open', amount: 6000, currency: 'CNY',
        lines: [{ purchaseId: 'po-adj', purchaseCode: 'PO-ADJ', kind: 'finished', amount: 6000 }],
      }],
    } as any;
    state.fulfillment.shipments.push({ id: 'sh-adj', code: 'SH-ADJ', state: 'departed', lines: [{ orderId: 'o-adj', qty: 100 }] } as any);
    state.fulfillment.customs.push({ id: 'cu-adj', code: 'CU-ADJ', shipmentId: 'sh-adj', orderId: 'o-adj', hsCode: '6203310000' } as any);
    state.exportRebate = {
      rates: [],
      claims: [{
        id: 'rc-adj', code: 'RC-ADJ', customsId: 'cu-adj', customsCode: 'CU-ADJ', declarationNo: 'D-ADJ',
        shipmentId: 'sh-adj', shipmentCode: 'SH-ADJ', orderIds: ['o-adj'], hsCode: '6203310000', exportDate: '2026-10-10',
        rateId: 'rt-1', rate: '13',
        lines: [{ billId: 'bill-adj', billCode: 'AP-ADJ', invoiceNo: 'INV-ADJ', supplier: '工厂', invoiceDate: '2026-10-08', taxable: 5000, rebate: 650 }],
        taxable: 5000, expected: 650,
        approved: { date: '2026-10-15', amount: 650, ref: '批复', reason: '', at: ctx.now, actor: '财务' },
        filedAt: '2026-10-12', batchRef: 'B1', fileIds: [], note: '', state: 'received',
        receipts: [{ id: 'rr-1', receiptId: 'r-1', receiptCode: 'BR-1', date: '2026-10-18', amount: 500, at: ctx.now, actor: '财务' }],
        settled: { date: '2026-10-20', reason: '少退 150 税务核定结清', at: ctx.now, actor: '财务' },
        createdAt: ctx.now, actor: '财务',
      }],
    };
    const r = orderActualCost(state, 'o-adj', 'period', '2026-10', '2026-10-24');
    // 收入 = 10000 - 1000 (红冲) = 9000; 采购暂估 = 6000; 费用 = 200 (尾差) + 300 (坏账) = 500
    // 不含退税毛利 = 9000 - 6000 - 500 = 2500; 已少收结清退税按实收 500 计入 -> 含退税毛利 = 3000
    expect(r).toMatchObject({ status: 'ok', revenueCny: 9000, purchaseCny: 6000, expenseCny: 500, marginEx: 2500, marginIn: 3000 });
    expect(r.rebate.used).toBe(500);
  });

  it('纯内销订单双边不含税核算：11,300 销项发票与 9,040 专票算出 2,000 毛利；普票与脱敏专票不抵扣，未到票标注含税暂估', () => {
    const ctx = { id: () => '', now: '2026-10-24T00:00:00Z', actorName: '财务' } as unknown as MistContext;
    const baseState = () => {
      const state = createMistState(ctx, 'empty') as MistState & Record<string, any>;
      state.orders.push({ id: 'dom-1', code: 'SO-DOM-1', customer: '国内客户', currency: 'CNY', amount: 11300, tradeScope: 'domestic' } as any);
      state.invoices.push({
        id: 'dvi-1', code: 'DVI-2026-001', orderId: 'dom-1', order: 'SO-DOM-1', customer: '国内客户',
        due: '2026-11-30', issuedAt: '2026-10-10', amount: 11300, open: 11300, currency: 'CNY',
        financeStatus: 'confirmed', invoiceKind: 'domestic_vat', vatRate: 13, taxAmount: 1300,
      } as any);
      state.fulfillment.purchases.push({
        id: 'po-dom', code: 'PO-DOM', orderId: 'dom-1', supplier: '国内工厂', state: 'approved',
        quantity: 100, price: 90.4, currency: 'CNY', kind: 'finished', domain: 'garment',
      } as any);
      return state;
    };

    // 1. 增值税专用发票（13%，9,040 含税，进项税 1,040）：双边去税 -> 收入 10,000，成本 8,000，毛利 2,000，毛利率 20%
    const specialState = baseState();
    specialState.payables = {
      ...(specialState.payables || {}),
      bills: [{
        id: 'bill-sp', code: 'AP-SP', state: 'open', invoiceType: 'vat-special',
        amount: 9040, taxAmount: 1040, taxRate: '13%', currency: 'CNY',
        lines: [{ purchaseId: 'po-dom', purchaseCode: 'PO-DOM', kind: 'finished', amount: 9040 }],
      }],
    } as any;
    const special = orderActualCost(specialState, 'dom-1', 'period', '2026-10', '2026-10-24');
    expect(special).toMatchObject({
      domestic: true,
      status: 'ok',
      revenueCny: 10000,
      purchaseCny: 8000,
      expenseCny: 0,
      marginEx: 2000,
      marginIn: 2000,
      estimated: false,
      rebate: { expected: 0, approved: 0, received: 0, used: 0 },
    });
    expect(special.rateIn).toBeCloseTo(0.2, 6);
    expect(orderRevenueSplit(specialState, 'dom-1', 'period', '2026-10', '2026-10-24')).toEqual({
      orderId: 'dom-1', code: 'SO-DOM-1', currency: 'CNY', invoicedCny: 10000, uninvoicedCny: 0, missing: [],
    });

    // 2. 增值税普通发票（不可抵扣）：维持全额含税 9,040 计入成本 -> 毛利 960
    const generalState = baseState();
    generalState.payables = {
      ...(generalState.payables || {}),
      bills: [{
        id: 'bill-gen', code: 'AP-GEN', state: 'open', invoiceType: 'vat-general',
        amount: 9040, taxAmount: 1040, taxRate: '13%', currency: 'CNY',
        lines: [{ purchaseId: 'po-dom', purchaseCode: 'PO-DOM', kind: 'finished', amount: 9040 }],
      }],
    } as any;
    const general = orderActualCost(generalState, 'dom-1', 'period', '2026-10', '2026-10-24');
    expect(general).toMatchObject({ domestic: true, revenueCny: 10000, purchaseCny: 9040, marginEx: 960, marginIn: 960 });

    // 3. 脱敏专票（taxMasked: true）：禁止扣税防推算
    const maskedState = baseState();
    maskedState.payables = {
      ...(maskedState.payables || {}),
      bills: [{
        id: 'bill-mask', code: 'AP-MASK', state: 'open', invoiceType: 'vat-special', taxMasked: true,
        amount: 9040, taxAmount: 1040, taxRate: '', currency: 'CNY',
        lines: [{ purchaseId: 'po-dom', purchaseCode: 'PO-DOM', kind: 'finished', amount: 9040 }],
      }],
    } as any;
    expect(orderActualCost(maskedState, 'dom-1', 'period', '2026-10', '2026-10-24')).toMatchObject({ purchaseCny: 9040, marginEx: 960 });

    // 4. 未到票采购合同：维持合同估算并备注标明含税暂估
    const unbilledState = baseState();
    unbilledState.payables = { ...(unbilledState.payables || {}), bills: [] } as any;
    const unbilled = orderActualCost(unbilledState, 'dom-1', 'period', '2026-10', '2026-10-24');
    expect(unbilled).toMatchObject({ domestic: true, revenueCny: 10000, purchaseCny: 9040, estimated: true });
    expect(unbilled.purchases[0]?.note).toContain('含税暂估');
  });

  it('uses BigInt lineAmountMinor in shipmentOrderBases and unbilled purchase cost estimates (1.005 × 1 / 1.005 × 7)', () => {
    const f = fixture();
    const o17 = f.o17;
    const l17 = f.state.orderLines.find((l: any) => l.orderId === o17.id)!;
    l17.price = 7;
    f.shipment.lines = [{ lineId: l17.id, orderId: o17.id, quantity: 1.005, factoryConfirmedAt: '2026-10-10T00:00:00Z' }];
    const bases = shipmentOrderBases(f.state, f.shipment.id);
    expect(bases.rows.find(r => r.orderId === o17.id)?.value).toBe(704);

    f.state.payables!.bills = [];
    f.state.fulfillment.purchases = [
      { id: 'po-p1', code: 'PO-P1', orderId: o17.id, lineId: l17.id, kind: 'material', state: 'approved', quantity: 1.005, price: 1, currency: 'CNY', supplier: '甲', supplierId: 's1' } as any,
      { id: 'po-p7', code: 'PO-P7', orderId: o17.id, lineId: l17.id, kind: 'material', state: 'approved', quantity: 1.005, price: 7, currency: 'CNY', supplier: '乙', supplierId: 's2' } as any,
    ];
    const cost = orderActualCost(f.state, o17.id, 'period', '2026-10', '2026-10-18');
    expect(cost.purchases.find(p => p.key === 'est:po-p1')?.amount).toBe(1.01);
    expect(cost.purchases.find(p => p.key === 'est:po-p7')?.amount).toBe(7.04);
    expect(cost.purchaseCny).toBe(8.05);
  });

  it('暂挂未入账专票（billHeld）不虚计 orderActualCost 已到票成本，关联结算入账后才转入已到票', () => {
    const ctx = { id: () => '', now: '2026-10-24T00:00:00Z', actorName: '财务' } as unknown as MistContext;
    const state = createMistState(ctx, 'empty') as MistState & Record<string, any>;
    state.orders.push({ id: 'dom-held', code: 'SO-DOM-HELD', customer: '国内客户', currency: 'CNY', amount: 11300, tradeScope: 'domestic' } as any);
    state.invoices.push({
      id: 'dvi-held', code: 'DVI-2026-099', orderId: 'dom-held', order: 'SO-DOM-HELD', customer: '国内客户',
      due: '2026-11-30', issuedAt: '2026-10-10', amount: 11300, open: 11300, currency: 'CNY',
      financeStatus: 'confirmed', invoiceKind: 'domestic_vat', vatRate: 13, taxAmount: 1300,
    } as any);
    state.fulfillment.purchases.push({
      id: 'po-held', code: 'PO-HELD', orderId: 'dom-held', supplier: '国内工厂', state: 'approved',
      quantity: 100, price: 90.4, currency: 'CNY', kind: 'finished', domain: 'garment',
    } as any);
    state.payables = {
      ...(state.payables || {}),
      bills: [{
        id: 'bill-held-sp', code: 'AP-HELD-SP', state: 'open', invoiceType: 'vat-special',
        amount: 9040, taxAmount: 1040, taxRate: '13%', currency: 'CNY',
        lines: [{ purchaseId: 'po-held', purchaseCode: 'PO-HELD', kind: 'finished', amount: 9040, awaitingSettlement: true }],
      }],
    } as any;

    // 1) 暂挂未入账：不计入已到票（不扣进项税、不生成 pur:po-held），仍按合同含税暂估 9,040
    const beforeLink = orderActualCost(state, 'dom-held', 'period', '2026-10', '2026-10-24');
    expect(beforeLink.purchases.some(p => p.key === 'pur:po-held')).toBe(false);
    expect(beforeLink.purchases.find(p => p.key === 'est:po-held')).toMatchObject({ amount: 9040, estimated: true });
    expect(beforeLink).toMatchObject({ revenueCny: 10000, purchaseCny: 9040, marginEx: 960, estimated: true });

    // 2) 关联已确认结算入账后：正式转入已到票，纯内销双边去税成本 8,000、毛利 2,000，不再暂估
    state.payables.bills[0].lines[0].settlementId = 'st-held-1';
    state.payables.bills[0].lines[0].linkedAt = '2026-10-20T02:00:00Z';
    const afterLink = orderActualCost(state, 'dom-held', 'period', '2026-10', '2026-10-24');
    expect(afterLink.purchases.some(p => p.key === 'est:po-held')).toBe(false);
    expect(afterLink.purchases.find(p => p.key === 'pur:po-held')).toMatchObject({ amount: 8000 });
    expect(afterLink).toMatchObject({ revenueCny: 10000, purchaseCny: 8000, marginEx: 2000, estimated: false });
  });

  it('Wave 28: cost.expense.* 强制真实日历日校验（杜绝非法日期与绕过月结锁），且 cost.expense.payable 拦截停用/暂停/冻结供应商', () => {
    const f = fixture();
    const base = { category: 'freight', vendor: '某货代', ref: 'FW-DATE', currency: 'USD', amount: 200, scope: 'orders', orderIds: [f.o17.id], basis: 'equal' };

    // 1) cost.expense.register 拒绝空日期及非真实日历日（含已结账场景下的 2025-99-99 绕过尝试）
    f.state.periodCloses = [{ month: '2025-12', closedAt: '2026-01-05T00:00:00Z', closedBy: '财务李', note: '年底结账' }];
    expect(() => f.run('cost.expense.register', { ...base, date: '' })).toThrow('请填写费用日期');
    for (const badDate of ['2026-99-99', '2026-02-31', '2026-02-29', '2025-99-99', '2026-00-10', '2026-04-31']) {
      expect(() => f.run('cost.expense.register', { ...base, date: badDate })).toThrow('费用日期格式无效');
    }
    expect(activeExpenses(f.state)).toHaveLength(0);

    // 合法日历日可正常登记
    const { id } = f.run('cost.expense.register', { ...base, date: '2026-10-15' });

    // 2) cost.expense.payable 拒绝空到期日及非真实日历日
    const supplier = f.state.market.suppliers[0];
    expect(() => f.run('cost.expense.payable', { id, supplierId: supplier.id, due: '' })).toThrow('请填写付款到期日');
    for (const badDue of ['2026-99-99', '2026-02-31', '2026-02-29', '2026-13-01']) {
      expect(() => f.run('cost.expense.payable', { id, supplierId: supplier.id, due: badDue })).toThrow('付款到期日格式无效');
    }

    // 3) 停用（blocked）或已生效暂停合作（paused）供应商拦截转应付
    f.run('market.supplier.status', { id: supplier.id, status: 'blocked', reason: '资质失效停用' });
    expect(() => f.run('cost.expense.payable', { id, supplierId: supplier.id, due: '2026-11-15' })).toThrow(/已停用.*资质失效停用/);

    f.run('market.supplier.status', { id: supplier.id, status: 'paused', reason: '对账异常暂停' });
    expect(() => f.run('cost.expense.payable', { id, supplierId: supplier.id, due: '2026-11-15' })).toThrow(/已暂停合作.*对账异常暂停/);

    f.run('market.supplier.status', { id: supplier.id, status: 'active', reason: '恢复合作' });

    // 4) 往来冻结（relationHoldReason）供应商拦截转应付，解冻后放行
    const rel = f.state.market.relations.find((r: any) => r.supplierId === supplier.id)!;
    expect(rel).toBeTruthy();
    f.run('market.relation.hold', { id: rel.id, frozen: true, reason: '存在未结争议' });
    expect(() => f.run('cost.expense.payable', { id, supplierId: supplier.id, due: '2026-11-15' })).toThrow(/往来已冻结.*存在未结争议/);

    f.run('market.relation.hold', { id: rel.id, frozen: false, reason: '争议已处理' });
    const bill = f.run('cost.expense.payable', { id, supplierId: supplier.id, due: '2028-02-29' });
    expect(f.state.payables.bills.find((b: any) => b.id === bill.id)).toMatchObject({ supplierId: supplier.id, due: '2028-02-29', expenseId: id });
  });

  it('Wave 30 P0-2: 国内含税增值税发票售后贷项自动剥离销项税，全额退货订单净收入严格归 0 而非 -13，且外贸/0% 税率不受影响', () => {
    const ctx = { id: () => 'w30-cost', now: '2026-10-24T00:00:00Z', actorName: '财务', actorId: 'fin' } as unknown as MistContext;
    const state = createMistState(ctx, 'empty') as MistState & Record<string, any>;
    state.orders.push(
      { id: 'dom-ret', code: 'SO-DOM-RET', customer: '华东品牌', currency: 'CNY', amount: 113, tradeScope: 'domestic' } as any,
      { id: 'dom-zero', code: 'SO-DOM-ZERO', customer: '华东品牌', currency: 'CNY', amount: 100, tradeScope: 'domestic' } as any,
      { id: 'exp-ret', code: 'SO-EXP-RET', customer: 'Nordic', currency: 'USD', amount: 100 } as any,
    );
    state.invoices.push(
      {
        id: 'dvi-ret', code: 'DVI-RET-1', orderId: 'dom-ret', order: 'SO-DOM-RET', customer: '华东品牌',
        due: '2026-11-30', issuedAt: '2026-10-10', amount: 113, open: 0, currency: 'CNY',
        financeStatus: 'confirmed', invoiceKind: 'domestic_vat', vatRate: 13, taxAmount: 13,
      } as any,
      {
        id: 'dvi-zero', code: 'DVI-ZERO-1', orderId: 'dom-zero', order: 'SO-DOM-ZERO', customer: '华东品牌',
        due: '2026-11-30', issuedAt: '2026-10-10', amount: 100, open: 0, currency: 'CNY',
        financeStatus: 'confirmed', invoiceKind: 'domestic_vat', vatRate: 0, taxAmount: 0,
      } as any,
      {
        id: 'ci-exp', code: 'CI-EXP-1', orderId: 'exp-ret', order: 'SO-EXP-RET', customer: 'Nordic',
        due: '2026-11-30', issuedAt: '2026-10-10', amount: 100, open: 0, currency: 'USD',
        financeStatus: 'confirmed',
      } as any,
    );
    state.fulfillment.purchases.push(
      { id: 'po-dom-ret', code: 'PO-DOM-RET', orderId: 'dom-ret', supplier: '工厂', state: 'approved', quantity: 1, price: 80, currency: 'CNY', kind: 'finished', domain: 'garment' } as any,
      { id: 'po-dom-zero', code: 'PO-DOM-ZERO', orderId: 'dom-zero', supplier: '工厂', state: 'approved', quantity: 1, price: 80, currency: 'CNY', kind: 'finished', domain: 'garment' } as any,
      { id: 'po-exp-ret', code: 'PO-EXP-RET', orderId: 'exp-ret', supplier: '工厂', state: 'approved', quantity: 1, price: 500, currency: 'CNY', kind: 'finished', domain: 'garment' } as any,
    );
    state.fxPeriodRates = [{ id: 'fx1', currency: 'USD', month: '2026-10', rate: '7.000000' }];
    state.platform.claims.push(
      { id: 'cl-dom-ret', code: 'CLM-DOM-1', orderId: 'dom-ret', invoiceId: 'dvi-ret', problem: '全额退货', state: 'Closed', fileIds: [], createdAt: ctx.now, dispositions: [] } as any,
      { id: 'cl-dom-zero', code: 'CLM-DOM-0', orderId: 'dom-zero', invoiceId: 'dvi-zero', problem: '零税退货', state: 'Closed', fileIds: [], createdAt: ctx.now, dispositions: [] } as any,
      { id: 'cl-exp-ret', code: 'CLM-EXP-1', orderId: 'exp-ret', invoiceId: 'ci-exp', problem: '出口折让', state: 'Closed', fileIds: [], createdAt: ctx.now, dispositions: [] } as any,
    );
    state.platform.credits.push(
      // 不设 sourceInvoiceId，验证通过 claim.invoiceId 溯源同样剥税：113 -> 100
      { id: 'cn-dom-ret', code: 'CN-DOM-1', claimId: 'cl-dom-ret', customerId: 'c-dom', currency: 'CNY', amount: 113, createdAt: ctx.now } as any,
      { id: 'cn-dom-zero', code: 'CN-DOM-0', claimId: 'cl-dom-zero', sourceInvoiceId: 'dvi-zero', customerId: 'c-dom', currency: 'CNY', amount: 100, createdAt: ctx.now } as any,
      { id: 'cn-exp-ret', code: 'CN-EXP-1', claimId: 'cl-exp-ret', sourceInvoiceId: 'ci-exp', customerId: 'c-exp', currency: 'USD', amount: 20, createdAt: ctx.now } as any,
    );

    // 1) orderClaimCostLines 与 financialClaimCostBasis 均按不含税 100.00 输出
    expect(orderClaimCostLines(state, 'dom-ret')).toEqual([
      { kind: 'credit', key: 'claim-credit:cn-dom-ret', label: 'CN-DOM-1 客户贷项', currency: 'CNY', amount: 100 },
    ]);
    const basis = financialClaimCostBasis(state, new Set(['dom-ret', 'dom-zero', 'exp-ret']));
    expect(basis.find(b => b.orderId === 'dom-ret')?.credits).toEqual([{ currency: 'CNY', amount: 100 }]);
    expect(basis.find(b => b.orderId === 'dom-zero')?.credits).toEqual([{ currency: 'CNY', amount: 100 }]);
    expect(basis.find(b => b.orderId === 'exp-ret')?.credits).toEqual([{ currency: 'USD', amount: 20 }]);

    // 2) 全额退货后，直算与基于 financialClaimCostBasis 两种路径订单净收入均严格归 0（不再出现 -13）
    const direct = orderActualCost(state, 'dom-ret', 'period', '2026-10', '2026-10-24');
    const viaBasis = orderActualCost(state, 'dom-ret', 'period', '2026-10', '2026-10-24', undefined, basis);
    expect(direct.revenueCny).toBe(0);
    expect(viaBasis.revenueCny).toBe(0);
    expect(direct.marginEx).toBe(-80);
    expect(viaBasis.marginEx).toBe(-80);

    // 3) 0% 税率内销与外贸出口订单贷项不受误伤
    expect(orderActualCost(state, 'dom-zero', 'period', '2026-10', '2026-10-24').revenueCny).toBe(0);
    expect(orderActualCost(state, 'exp-ret', 'period', '2026-10', '2026-10-24').revenueCny).toBe(560);
  });

  it('Wave 61-Fix-A: 未脱敏国内含税发票/专票缺少税率或税额时显式阻断抛 DATA_INVALID', () => {
    const { state } = fixture();
    const domInv = {
      id: 'inv-dom-missing', code: 'INV-DOM-M', orderId: 'dom-missing', customerId: 'c1', customer: '内销客',
      currency: 'CNY', amount: 113, open: 113, status: 'sent', due: '2026-11-01', issuedAt: '2026-10-10',
      invoiceKind: 'domestic_vat', vatRate: undefined, taxAmount: undefined,
    };
    state.orders.push({ id: 'dom-missing', code: 'SO-DM', type: 'fabric', tradeScope: 'domestic', customerId: 'c1', customer: '内销客', currency: 'CNY', amount: 113, due: '2026-12-01', governance: { contract: { kind: 'external' } } } as any);
    state.invoices.push(domInv as any);
    expect(() => orderActualCost(state, 'dom-missing', 'period', '2026-10', '2026-10-24')).toThrow('缺少有效税额');
    (domInv as any).taxAmount = 13;
    (domInv as any).writeoffs = [{ id: 'wo-m', kind: 'correction', amount: 113, currency: 'CNY', reason: '红冲', at: '2026-10-15T00:00:00Z' }];
    expect(() => orderActualCost(state, 'dom-missing', 'period', '2026-10', '2026-10-24')).toThrow('缺少有效税率');
    state.platform.claims.push({ id: 'cl-dm', code: 'CLM-DM', orderId: 'dom-missing', invoiceId: domInv.id, state: 'Open', dispositions: [], fileIds: [], createdAt: '2026-10-15T00:00:00Z' } as any);
    state.platform.credits.push({ id: 'cr-dm', code: 'CN-DM', claimId: 'cl-dm', orderId: 'dom-missing', sourceInvoiceId: domInv.id, currency: 'CNY', amount: 113, remaining: 113, issuedAt: '2026-10-15T00:00:00Z' } as any);
    expect(() => orderClaimCostLines(state, 'dom-missing')).toThrow('缺少有效税率');
    (domInv as any).vatRate = 13;
    (domInv as any).writeoffs = [];
    state.fulfillment.purchases.push({ id: 'po-dm', code: 'PC-DM', orderId: 'dom-missing', lineId: 'l-dm', kind: 'finished', state: 'approved', supplierId: 's1', supplier: '华泰厂', currency: 'CNY', quantity: 10, price: 10, description: '面料', due: '2026-11-01', terms: '' } as any);
    state.payables!.bills.push({ id: 'b-dm', code: 'AP-DM', supplierId: 's1', supplier: '华泰厂', invoiceNo: 'VS-DM', invoiceDate: '2026-10-10', currency: 'CNY', amount: 113, taxAmount: undefined as any, invoiceType: 'vat-special', lines: [{ purchaseId: 'po-dm', purchaseCode: 'PC-DM', kind: 'finished', amount: 113 }], terms: [], due: '2026-11-01', dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: '2026-10-10T00:00:00Z', registeredBy: '财务' } as any);
    expect(() => orderActualCost(state, 'dom-missing', 'period', '2026-10', '2026-10-24')).toThrow('缺少有效税额');
  });

  it('Wave 64-Fix-C: shipmentOrderBases 拒绝缺失订单条目或缺失/无效单价，允许显式 0 单价', () => {
    const f = fixture();
    const firstLine = f.shipment.lines[0];
    const orderLine = f.state.orderLines.find((l: any) => l.id === firstLine.lineId)!;

    // 显式 0 单价仍允许
    orderLine.price = 0;
    const zeroBases = shipmentOrderBases(f.state, f.shipment.id).rows;
    expect(zeroBases.some(b => b.orderId === firstLine.orderId)).toBe(true);

    // 缺失或无效单价抛 DATA_INVALID
    (orderLine as any).price = undefined;
    expect(() => shipmentOrderBases(f.state, f.shipment.id)).toThrow('缺少有效单价');
    (orderLine as any).price = -5;
    expect(() => shipmentOrderBases(f.state, f.shipment.id)).toThrow('缺少有效单价');

    // 缺失订单条目抛 DATA_INVALID
    f.state.orderLines = f.state.orderLines.filter((l: any) => l.id !== firstLine.lineId);
    expect(() => shipmentOrderBases(f.state, f.shipment.id)).toThrow(`订单条目 ${firstLine.lineId} 不存在`);
  });

  it('Wave 70-Fix-E: splitMinor BigInt 精度与参数校验', () => {
    expect(splitMinor(50_000_000, [200_000_000, 200_000_000, 100_000_000])).toEqual([20_000_000, 20_000_000, 10_000_000]);
    const bigTotal = 900_000_000_001;
    const bigParts = splitMinor(bigTotal, [200_000_000, 200_000_000, 200_000_000]);
    expect(bigParts.reduce((a, b) => a + b, 0)).toBe(bigTotal);
    expect(bigParts).toEqual([300_000_000_001, 300_000_000_000, 300_000_000_000]);
    expect(splitMinor(100, [0.1, 0.2, 0.3])).toEqual([17, 33, 50]);
    expect(splitMinor(0, [1, 2])).toEqual([0, 0]);
    expect(() => splitMinor(-1, [1, 1])).toThrow('非负安全整数');
    expect(() => splitMinor(10.5, [1, 1])).toThrow('非负安全整数');
    expect(() => splitMinor(Number.MAX_SAFE_INTEGER + 1, [1, 1])).toThrow('非负安全整数');
    expect(() => splitMinor(100, [1, -1])).toThrow('非负有限数值');
    expect(() => splitMinor(100, [1, Number.NaN])).toThrow('非负有限数值');
    expect(() => splitMinor(100, [1, Number.POSITIVE_INFINITY])).toThrow('非负有限数值');
  });

  it('Wave 70-Fix-E: 多 PO 专票税额与扣款按 BigInt 最大余数法分摊且无 ±1 分漂移', () => {
    const ctx = { id: () => '', now: '2026-10-24T00:00:00Z', actorName: '财务' } as unknown as MistContext;
    const state = createMistState(ctx, 'empty') as MistState & Record<string, any>;
    for (const n of [1, 2, 3]) {
      state.orders.push({ id: `o-${n}`, code: `SO-MP-${n}`, customer: '客户', currency: 'CNY', amount: 100, tradeScope: 'domestic' } as any);
      state.invoices.push({
        id: `i-${n}`, code: `DVI-${n}`, orderId: `o-${n}`, order: `SO-MP-${n}`, customer: '客户',
        due: '2026-11-30', issuedAt: '2026-10-10', amount: 100, open: 100, currency: 'CNY',
        financeStatus: 'confirmed', invoiceKind: 'domestic_vat', vatRate: 0, taxAmount: 0,
      } as any);
      state.fulfillment.purchases.push({
        id: `po-${n}`, code: `PO-MP-${n}`, orderId: `o-${n}`, supplier: '工厂', state: 'approved',
        quantity: 1, price: 100, currency: 'CNY', kind: 'finished', domain: 'garment',
      } as any);
    }
    state.payables = {
      bills: [{
        id: 'bill-mp', code: 'AP-MP', state: 'open', invoiceType: 'vat-special',
        amount: 300, taxAmount: 1, taxRate: '', currency: 'CNY',
        lines: [
          { purchaseId: 'po-1', purchaseCode: 'PO-MP-1', kind: 'finished', amount: 100 },
          { purchaseId: 'po-2', purchaseCode: 'PO-MP-2', kind: 'finished', amount: 100 },
          { purchaseId: 'po-3', purchaseCode: 'PO-MP-3', kind: 'finished', amount: 100 },
        ],
      }],
      deductions: [{ id: 'ded-mp', billId: 'bill-mp', amount: 1 }],
    } as any;
    const costs = [1, 2, 3].map(n => orderActualCost(state, `o-${n}`, 'period', '2026-10', '2026-10-24'));
    const totalPurchaseCents = costs.reduce((s, c) => s + Math.round(c.purchaseCny! * 100), 0);
    // 300.00 - 1.00 (进项税) - 1.00 (索赔扣款) = 298.00 = 29800 分，无 ±1 分漂移
    expect(totalPurchaseCents).toBe(29800);
    expect(costs.map(c => Math.round(c.purchases.find(p => p.key.startsWith('pur:'))!.amount * 100))).toEqual([9966, 9967, 9967]);
    expect(costs.map(c => Math.round(c.purchases.find(p => p.key.startsWith('ded:'))!.amount * 100))).toEqual([-34, -33, -33]);

    // 大额专票防 MAX_SAFE_INTEGER 溢出：2e8 元 * 2e7 税额（转为分后乘积 > MAX_SAFE_INTEGER）
    const bigState = createMistState(ctx, 'empty') as MistState & Record<string, any>;
    bigState.orders.push({ id: 'ob-1', code: 'SO-B1', customer: '客户', currency: 'CNY', amount: 200_000_000, tradeScope: 'domestic' } as any);
    bigState.orders.push({ id: 'ob-2', code: 'SO-B2', customer: '客户', currency: 'CNY', amount: 200_000_000, tradeScope: 'domestic' } as any);
    bigState.fulfillment.purchases.push(
      { id: 'pob-1', code: 'PO-B1', orderId: 'ob-1', supplier: '厂', state: 'approved', quantity: 1, price: 200_000_000, currency: 'CNY', kind: 'finished', domain: 'garment' } as any,
      { id: 'pob-2', code: 'PO-B2', orderId: 'ob-2', supplier: '厂', state: 'approved', quantity: 1, price: 200_000_000, currency: 'CNY', kind: 'finished', domain: 'garment' } as any,
    );
    bigState.payables = {
      bills: [{
        id: 'bill-big', code: 'AP-BIG', state: 'open', invoiceType: 'vat-special',
        amount: 400_000_000, taxAmount: 40_000_000, taxRate: '', currency: 'CNY',
        lines: [
          { purchaseId: 'pob-1', amount: 200_000_000 },
          { purchaseId: 'pob-2', amount: 200_000_000 },
        ],
      }],
      deductions: [{ id: 'ded-big', billId: 'bill-big', amount: 20_000_000 }],
    } as any;
    expect(orderActualCost(bigState, 'ob-1', 'period', '2026-10', '2026-10-24').purchaseCny).toBe(170_000_000);
    expect(orderActualCost(bigState, 'ob-2', 'period', '2026-10', '2026-10-24').purchaseCny).toBe(170_000_000);
  });

  it('Wave 70-Fix-E: rateIn 在净收入 <= 0 时返回 null，零额贷项不除零，orderRevenueSplit 校验国内税额', () => {
    const ctx = { id: () => '', now: '2026-10-24T00:00:00Z', actorName: '财务' } as unknown as MistContext;
    const state = createMistState(ctx, 'empty') as MistState & Record<string, any>;
    state.orders.push({ id: 'o-neg', code: 'SO-NEG', customer: '客户', currency: 'CNY', amount: 100 } as any);
    state.invoices.push({ id: 'i-neg', code: 'CI-NEG', orderId: 'o-neg', currency: 'CNY', amount: 100, open: 100, financeStatus: 'confirmed' } as any);
    state.fulfillment.purchases.push({ id: 'po-neg', code: 'PO-NEG', orderId: 'o-neg', supplier: '厂', state: 'approved', quantity: 1, price: 20, currency: 'CNY', kind: 'finished', domain: 'garment' } as any);
    state.platform.claims.push({ id: 'cl-neg', code: 'CLM-NEG', orderId: 'o-neg', invoiceId: 'i-neg', state: 'Closed', dispositions: [], fileIds: [], createdAt: ctx.now } as any);
    state.platform.credits.push({ id: 'cn-neg', code: 'CN-NEG', claimId: 'cl-neg', sourceInvoiceId: 'i-neg', currency: 'CNY', amount: 150, createdAt: ctx.now } as any);
    const negCost = orderActualCost(state, 'o-neg', 'period', '2026-10', '2026-10-24');
    expect(negCost.revenueCny).toBe(-50);
    expect(negCost.marginIn).toBe(-70);
    expect(negCost.rateIn).toBeNull();

    // 零额贷项 + actual 汇率口径下不除零、不出现 NaN / Infinity
    const zeroCreditState = createMistState(ctx, 'empty') as MistState & Record<string, any>;
    zeroCreditState.orders.push({ id: 'o-zc', code: 'SO-ZC', customer: '客户', currency: 'USD', amount: 100 } as any);
    zeroCreditState.invoices.push({ id: 'i-zc', code: 'CI-ZC', orderId: 'o-zc', currency: 'USD', amount: 100, open: 100, financeStatus: 'confirmed' } as any);
    zeroCreditState.fxPeriodRates = [{ id: 'fx', currency: 'USD', month: '2026-10', rate: '7.0' }];
    zeroCreditState.platform.claims.push({ id: 'cl-zc', code: 'CLM-ZC', orderId: 'o-zc', invoiceId: 'i-zc', state: 'Closed', dispositions: [], fileIds: [], createdAt: ctx.now } as any);
    zeroCreditState.platform.credits.push({ id: 'cn-zc', code: 'CN-ZC', claimId: 'cl-zc', sourceInvoiceId: 'i-zc', currency: 'USD', amount: 0, createdAt: ctx.now } as any);
    const zcCost = orderActualCost(zeroCreditState, 'o-zc', 'actual', '2026-10', '2026-10-24');
    expect(zcCost.revenueCny).toBe(700);
    expect(zcCost.includedCredits?.every(c => c.fx === undefined || Number.isFinite(c.fx.rate))).toBe(true);

    // orderRevenueSplit 拒绝无效/负数国内增值税税额
    const domState = createMistState(ctx, 'empty') as MistState & Record<string, any>;
    domState.orders.push({ id: 'o-dom-bad', code: 'SO-DOM-BAD', customer: '内销客', currency: 'CNY', amount: 113, tradeScope: 'domestic' } as any);
    domState.invoices.push({ id: 'i-dom-bad', code: 'DVI-BAD', orderId: 'o-dom-bad', currency: 'CNY', amount: 113, open: 113, financeStatus: 'confirmed', invoiceKind: 'domestic_vat', vatRate: 13, taxAmount: -1 } as any);
    expect(() => orderRevenueSplit(domState, 'o-dom-bad', 'period', '2026-10', '2026-10-24')).toThrow('缺少有效税额');
    domState.invoices[0].taxAmount = Number.NaN;
    expect(() => orderRevenueSplit(domState, 'o-dom-bad', 'period', '2026-10', '2026-10-24')).toThrow('缺少有效税额');
    domState.invoices[0].taxAmount = undefined;
    expect(() => orderRevenueSplit(domState, 'o-dom-bad', 'period', '2026-10', '2026-10-24')).toThrow('缺少有效税额');
  });

  it('Wave 70-Fix-E: shipmentOrderBases 校验体积/毛重有效性，手工分摊拒绝重复 orderId', () => {
    const f = fixture();
    const pk = f.state.fulfillment.packing.find((p: any) => p.id === 'pk-x')!;
    pk.volume = 0;
    pk.grossWeight = 0;
    expect(() => shipmentOrderBases(f.state, f.shipment.id)).not.toThrow();
    pk.volume = -1;
    expect(() => shipmentOrderBases(f.state, f.shipment.id)).toThrow('体积无效');
    pk.volume = Number.NaN;
    expect(() => shipmentOrderBases(f.state, f.shipment.id)).toThrow('体积无效');
    pk.volume = 1;
    pk.grossWeight = -0.5;
    expect(() => shipmentOrderBases(f.state, f.shipment.id)).toThrow('毛重无效');
    pk.grossWeight = Number.POSITIVE_INFINITY;
    expect(() => shipmentOrderBases(f.state, f.shipment.id)).toThrow('毛重无效');
    pk.grossWeight = 100;

    expect(() => f.run('cost.expense.register', {
      category: 'commission', date: '2026-10-15', currency: 'USD', amount: 300,
      scope: 'orders', orderIds: [f.o17.id, f.o18.id], basis: 'manual',
      manual: [{ orderId: f.o17.id, amount: 100 }, { orderId: f.o17.id, amount: 200 }, { orderId: f.o18.id, amount: 100 }],
    })).toThrow('重复订单');
  });

  it('rejects Object.prototype keys for expense category and allocation basis', () => {
    const f = fixture();
    for (const key of ['toString', 'valueOf', 'constructor']) {
      expect(() => f.run('cost.expense.register', {
        category: key, date: '2026-10-15', currency: 'USD', amount: 100,
        scope: 'orders', orderIds: [f.o17.id], basis: 'equal',
      })).toThrow('请选择费用类别');
      expect(() => f.run('cost.expense.register', {
        category: 'freight', date: '2026-10-15', currency: 'USD', amount: 100,
        scope: 'orders', orderIds: [f.o17.id], basis: key,
      })).toThrow('请选择分摊口径');
    }
  });

  it('W84-Fix-A: handles 12-digit FX order yielding 13-digit CNY across period/actual/quote/split without re-parsing mistMoneyMinor', () => {
    const ctx = { id: () => '', now: '2026-10-24T00:00:00Z', actorName: '财务' } as unknown as MistContext;
    const state = createMistState(ctx, 'empty') as MistState & Record<string, any>;
    state.orders.push({ id: 'o-bigfx', code: 'SO-BIGFX', customer: 'Synthetic Buyer', currency: 'USD', amount: 999999999999.99 } as any);
    state.fulfillment.purchases.push({
      id: 'po-bigfx', code: 'PO-BIGFX', orderId: 'o-bigfx', supplier: 'Synthetic Mill', state: 'approved',
      quantity: 1, price: 100, currency: 'CNY', kind: 'finished', domain: 'garment',
    } as any);
    state.fxPeriodRates = [{ id: 'p-usd', currency: 'USD', month: '2026-10', rate: '7.15', source: '月末测试' }];
    state.market.quotations = [{ id: 'q-bigfx', code: 'QT-BIGFX', currency: 'USD', fxRate: '7.15', convertedOrderId: 'o-bigfx' }];
    // 999,999,999,999.99 USD * 7.15 = 7,149,999,999,999.9285 -> 7,149,999,999,999.93 CNY (13 integer digits)
    for (const basis of ['period', 'actual', 'quote'] as const) {
      const cost = orderActualCost(state, 'o-bigfx', basis, '2026-10', '2026-10-24');
      expect(cost.status).toBe('ok');
      expect(cost.revenueCny).toBe(7149999999999.93);
      expect(cost.purchaseCny).toBe(100);
      expect(cost.marginEx).toBe(7149999999899.93);
    }
    const split = orderRevenueSplit(state, 'o-bigfx', 'period', '2026-10', '2026-10-24');
    expect(split.invoicedCny).toBe(0);
    expect(split.uninvoicedCny).toBe(7149999999999.93);
  });

  it('W84-Fix-A: uses exact BigInt half-up rounding for FX conversion and internal fabric markup', () => {
    const ctx = { id: () => '', now: '2026-10-24T00:00:00Z', actorName: '财务' } as unknown as MistContext;
    const state = createMistState(ctx, 'empty') as MistState & Record<string, any>;
    // 1) IEEE-754 FX trap: 100 cents * 7.105 = 710.4999999999999 -> Math.round gave 710; exact BigInt fxCnyMinor gives 711 (7.11)
    state.orders.push({ id: 'o-fxtrap', code: 'SO-FXTRAP', customer: 'Synthetic Buyer', currency: 'USD', amount: 1 } as any);
    state.fxPeriodRates = [{ id: 'p-trap', currency: 'USD', month: '2026-10', rate: '7.105', source: '测试汇率' }];
    state.fulfillment.purchases.push({
      id: 'po-fxtrap', code: 'PO-FXTRAP', orderId: 'o-fxtrap', supplier: 'Synthetic Mill', state: 'approved',
      quantity: 1, price: 1, currency: 'CNY', kind: 'finished', domain: 'garment',
    } as any);
    const fxCost = orderActualCost(state, 'o-fxtrap', 'period', '2026-10', '2026-10-24');
    expect(fxCost.revenueCny).toBe(7.11);
    expect(orderRevenueSplit(state, 'o-fxtrap', 'period', '2026-10', '2026-10-24').uninvoicedCny).toBe(7.11);

    // 2) IEEE-754 markup trap: 5000 cents (50.00) * 0.29 / 100 = 14.499999999999998 -> Math.round gave 14; exact BigInt gives 15 (0.15)
    state.orders.push(
      { id: 'o-fab-trap', code: 'INT-FAB-1', customer: '内部', currency: 'CNY', amount: 50, governance: { contract: { kind: 'internal', internalSupply: { group: 'garment', receiverId: 'u-1', markupPercent: 0.29 } } } } as any,
      { id: 'o-gar-trap', code: 'SO-GAR-1', customer: 'Synthetic Buyer', currency: 'CNY', amount: 100 } as any,
    );
    state.fulfillment.purchases.push({
      id: 'po-int-trap', code: 'PO-INT-1', orderId: 'o-fab-trap', supplier: 'Synthetic Mill', state: 'approved',
      quantity: 1, price: 50, currency: 'CNY', kind: 'fabric', domain: 'fabric',
    } as any);
    const basis = [{ purchaseId: 'po-int-trap', weights: [{ orderId: 'o-gar-trap', weight: '100' }] }] as any;
    const garCost = orderActualCost(state, 'o-gar-trap', 'period', '2026-10', '2026-10-24', basis);
    expect(garCost.purchases.find(p => p.key === 'mk:po-int-trap')?.amount).toBe(0.15);
    const fabCost = orderActualCost(state, 'o-fab-trap', 'period', '2026-10', '2026-10-24', basis);
    expect(fabCost.internalSale).toEqual({ revenueCny: 50.15, profitCny: 0.15, markupPercent: 0.29 });
  });

  it('W112: rejects invalid command, non-record payload, and malformed orderIds/manual without mutating state', () => {
    let i = 0;
    const ctx = { id: () => `oc-g-${++i}`, now: '2026-10-18T02:00:00Z', actorName: '财务李', actorId: 'demo-reviewer' } as unknown as MistContext;
    const state = createMistState(ctx, 'demo') as MistState & Record<string, any>;
    delete state.orderCosts;
    const o17 = state.orders.find(o => o.code === 'SO-G-2026-017')!;
    const before = structuredClone(state);
    const expectValidation = (cmd: unknown) => {
      try {
        applyOrderCostCommand(state, cmd as OrderCostCommand, ctx);
        throw new Error('expected VALIDATION error');
      } catch (err) {
        expect(err).toBeInstanceOf(MistCommandError);
        expect(err).not.toBeInstanceOf(TypeError);
        expect((err as MistCommandError).code).toBe('VALIDATION');
      }
      expect(state).toEqual(before);
    };

    for (const cmd of [undefined, null, {}, { type: 123, payload: {} }, { type: 'cost.expense.void', payload: undefined }, { type: 'cost.expense.void', payload: null }, { type: 'cost.expense.void', payload: [] }, { type: 'cost.expense.void', payload: 'bad' }]) {
      expectValidation(cmd);
    }

    const base = { category: 'freight', date: '2026-10-15', currency: 'CNY', amount: 100, scope: 'orders', basis: 'equal' };
    for (const orderIds of ['o1', null, 123, {}, [123], [null], ['  ']]) {
      expectValidation({ type: 'cost.expense.register', payload: { ...base, orderIds } });
    }
    for (const manual of ['bad', null, {}, [null], ['x'], [[]], [{ orderId: 123, amount: 100 }], [{ orderId: ' ', amount: 100 }]]) {
      expectValidation({ type: 'cost.expense.register', payload: { ...base, orderIds: [o17.id], basis: 'manual', manual } });
      expectValidation({ type: 'cost.expense.register', payload: { ...base, orderIds: [o17.id], basis: 'equal', manual } });
    }
  });

  it('W158 P1-5: rejects missing or whitespace actorId on applyOrderCostCommand', () => {
    const f = fixture();
    for (const actorId of [undefined, '', '   ']) {
      expect(() => applyOrderCostCommand(f.state, { type: 'cost.expense.void', payload: { id: 'missing', reason: 'x' } }, { id: () => 'x', now: '2026-10-18T02:00:00Z', actorName: '财务李', actorId })).toThrow(
        expect.objectContaining({ code: 'FORBIDDEN', message: '需要真实账号' }),
      );
    }
  });

  it('W167: checks cancelled shipment before allocate, uses BigInt manual sum, and keeps positive delta sign under extreme inverse FX', () => {
    // 1) Cancelled shipment without packing/lines returns cancelled error before allocate()
    const f = fixture();
    f.shipment.state = 'cancelled';
    f.shipment.lines = [];
    expect(() => f.run('cost.expense.register', {
      category: 'freight', date: '2026-10-15', currency: 'USD', amount: 100,
      scope: 'shipment', shipmentId: f.shipment.id, basis: 'volume',
    })).toThrow('已取消的出运不能登记费用');

    // 2) Manual split sum exceeding Number.MAX_SAFE_INTEGER uses BigInt without silent rounding
    const maxAllowed = 999_999_999_999; // 999,999,999,999.00
    const ctx = { id: () => 'w167-cost', now: '2026-10-18T02:00:00Z', actorName: '财务李', actorId: 'demo-reviewer' } as unknown as MistContext;
    const sMan = createMistState(ctx, 'empty') as MistState & Record<string, any>;
    const orderIds = Array.from({ length: 100 }, (_, i) => {
      const id = `o-m-${i}`;
      sMan.orders.push({ id, code: `SO-M-${i}`, customer: 'C', currency: 'CNY', amount: 10 } as any);
      return id;
    });
    const manual = [
      ...orderIds.slice(0, 99).map(orderId => ({ orderId, amount: maxAllowed })),
      { orderId: orderIds[99], amount: 1.01 },
    ];
    let manMsg = '';
    try {
      applyOrderCostCommand(sMan, {
        type: 'cost.expense.register',
        payload: { category: 'freight', date: '2026-10-15', currency: 'CNY', amount: 100, scope: 'orders', orderIds, basis: 'manual', manual },
      }, ctx);
    } catch (err: any) { manMsg = err.message; }
    expect(manMsg).toContain('98999999999902.01');

    // 3) Extreme inverse FX: when act.cnyMinor > gross.cnyMinor (delta > 0), includedCredits.cny stays positive (never forced negative)
    const sFx = appendFrozenCreditDocumentV2(frozenCreditDocumentFixture({ id: 'proof', name: 'approval.txt', mimeType: 'text/plain', size: 1 } as any));
    const oid = CREDIT_DOCUMENT_IDS.order;
    sFx.payables!.bills = [];
    sFx.fxPeriodRates = [{ id: 'fx-low', currency: 'USD', month: '2026-10', rate: '1' }] as any;
    sFx.receipts = [{ id: 'r-hi', date: '2026-10-13', currency: 'USD', amount: 40, remaining: 0 } as any];
    sFx.allocations = [{ id: 'al-hi', receiptId: 'r-hi', invoiceId: CREDIT_DOCUMENT_IDS.invoice, amount: 40, currency: 'USD' } as any];
    sFx.fxRecords = [{ id: 'fx-hi', kind: 'settlement', date: '2026-10-13', currency: 'USD', amount: 40, localCurrency: 'CNY', localAmount: 400, receipts: [{ receiptId: 'r-hi', amount: 40 }] } as any];
    const normalCost = orderActualCost(sFx, oid, 'actual', '2026-10', '2026-10-14');
    expect(normalCost.includedCredits).toHaveLength(1);
    expect(normalCost.includedCredits![0].cny).toBe(-20);

    const spy = vi.spyOn(fxRates, 'fxOrderActual').mockImplementation((_root, ord) => {
      const isGross = ord.amount === 60;
      return {
        cnyMinor: isGross ? 40000 : 40500,
        settledMinor: 4000,
        settledCnyMinor: isGross ? 40000 : 40500,
        settledRate: 10,
        estimatedMinor: 0,
        estimated: false,
        rate: 10,
      } as any;
    });
    try {
      const invCost = orderActualCost(sFx, oid, 'actual', '2026-10', '2026-10-14');
      expect(invCost.includedCredits).toHaveLength(1);
      expect(invCost.includedCredits![0].cny).toBe(5);
    } finally {
      spy.mockRestore();
    }

    // 4) BigInt accumulation in orderActualCost billedGross/billedCost/deducted/contract for purchases
    const sBigPo = createMistState(ctx, 'empty') as MistState & Record<string, any>;
    sBigPo.orders.push({ id: 'o-bp', code: 'SO-BP', customer: 'C', currency: 'CNY', amount: 100, tradeScope: 'domestic' } as any);
    sBigPo.fulfillment.purchases.push({ id: 'po-bp', code: 'PO-BP', orderId: 'o-bp', supplier: 'S', state: 'approved', quantity: 1, price: 10, currency: 'CNY', kind: 'finished', domain: 'garment' } as any);
    sBigPo.payables = {
      bills: [
        { id: 'b-bp', code: 'AP-BP', state: 'open', currency: 'CNY', amount: 10, lines: [
          ...Array.from({ length: 99 }, () => ({ purchaseId: 'po-bp', amount: maxAllowed })),
          { purchaseId: 'po-bp', amount: 1.01 },
        ] },
      ],
      deductions: [],
    } as any;
    expect(() => orderActualCost(sBigPo, 'o-bp', 'period', '2026-10', '2026-10-18')).toThrow('金额超出安全整数范围');
    // Unrelated order without internalSupply must NOT fail due to o-bp's huge billedGross
    sBigPo.orders.push({ id: 'o-ok', code: 'SO-OK', customer: 'C', currency: 'CNY', amount: 100, tradeScope: 'domestic' } as any);
    sBigPo.fulfillment.purchases.push({ id: 'po-ok', code: 'PO-OK', orderId: 'o-ok', supplier: 'S', state: 'approved', quantity: 1, price: 40, currency: 'CNY', kind: 'finished', domain: 'garment' } as any);
    expect(orderActualCost(sBigPo, 'o-ok', 'period', '2026-10', '2026-10-18')).toMatchObject({ status: 'ok', purchaseCny: 40, revenueCny: 100, marginEx: 60 });
  });
});
