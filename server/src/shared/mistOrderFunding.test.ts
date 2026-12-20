import {assertOrderShipmentPaymentCovered,orderShipmentPaymentCoverage} from './mistOrderFunding';
import {describe,it,expect} from 'vitest';
import {MistCommandError} from './mistWorkspacePure';
import {createMistState,applyMistCommand,type MistContext} from './mistWorkspace';
import {advanceBalances,applyOrderFundingCommand,assertOrderDepositCovered,assertOrderFundingIntegrity,createOrderFundingIndex,customerReceiptUnappliedMinor,lcReceiptReconciliationProblem,orderFundingNonCustomerReceiptLimit,orderDepositCoverage,orderFundingCoveredAmount,orderFundingCommandPermission,orderFundingReconciliationLimit,orderNetCollectibleMinor} from './mistOrderFunding';
function setup(){let n=0;const context:MistContext={id:()=>`fund-${++n}`,now:'2026-10-13T00:00:00Z',actorName:'财务',actorId:'finance'};const state=createMistState(context,'empty');state.customers=[{id:'c',name:'客户',code:'C',country:'',city:'',industry:'',owner:'',grade:'',currency:'USD',terms:'',incoterm:'',categories:'',creditLimit:0,since:''}];state.orders=[{id:'o',code:'O',customerId:'c',currency:'USD',amount:100,governance:{contract:{paymentMethod:'TT',depositPercent:30}}},{id:'other',code:'OTHER',customerId:'c',currency:'USD',amount:100,governance:{contract:{paymentMethod:'TT',depositPercent:30}}}] as any;state.receipts=[{id:'r',code:'R',payer:'客户',currency:'USD',amount:50,remaining:50,state:'unmatched',date:'2026-10-13',ref:'r'},{id:'r2',code:'R2',payer:'客户',currency:'USD',amount:20,remaining:20,state:'unmatched',date:'2026-10-13',ref:'r2'}];const assign=(amount:number,receiptId='r',orderId:string|null='o')=>applyOrderFundingCommand(state,{type:'funding.assign',payload:{receiptId,customerId:'c',orderId,amount,note:'实际到账归属依据'}},context);return{state,context,assign};}
describe('order deposit funding',()=>{
 it('accepts multiple advance receipts without any CI and does not reconcile or consume either balance',()=>{const f=setup();f.assign(20);f.assign(10,'r2');expect(assertOrderDepositCovered(f.state,'o')).toMatchObject({required:30,received:30,status:'covered'});expect(f.state.receipts.map(r=>r.remaining)).toEqual([50,20]);expect(f.state.invoices).toEqual([]);expect(f.state.allocations).toEqual([]);});
 it('keeps customer balance separate until explicitly attributed to an order',()=>{const f=setup();const id=f.assign(30,'r',null).id!;expect(orderFundingCoveredAmount(f.state,'o')).toBe(0);expect(()=>assertOrderDepositCovered(f.state,'o')).toThrow('尚不足');applyOrderFundingCommand(f.state,{type:'funding.assign',payload:{id,receiptId:'r',customerId:'c',orderId:'o',amount:30,note:'确认客户定金用于本订单'}},f.context);expect(orderFundingCoveredAmount(f.state,'o')).toBe(30);expect(f.state.orderFunding!.assignments).toHaveLength(1);expect(f.state.orderFunding!.assignments[0].history).toHaveLength(2);});
 it('rejects duplicate allocation of a receipt atomically and validates source currency and customer',()=>{const f=setup();f.assign(30);const before=JSON.stringify(f.state.orderFunding);expect(()=>f.assign(21,'r','other')).toThrow('重复');expect(JSON.stringify(f.state.orderFunding)).toBe(before);(f.state.orders[1] as any).currency='CNY';expect(()=>f.assign(1,'r','other')).toThrow('同客户同币种');expect(()=>applyOrderFundingCommand(f.state,{type:'funding.assign',payload:{receiptId:'r',customerId:'missing',amount:1,note:'依据'}},f.context)).toThrow('客户不存在');});
 it('rejects another active assignment for the same receipt and target and caps attribution at the order contract',()=>{const f=setup();f.assign(20);expect(()=>f.assign(20)).toThrow('相同归属');expect(f.state.orderFunding!.assignments).toHaveLength(1);f.state.receipts[1].amount=100;expect(()=>f.assign(90,'r2')).toThrow('合同金额');expect(f.state.orderFunding!.assignments).toHaveLength(1);});
 it('counts a deposit and its eventual invoice allocation once and blocks spending it on another order',()=>{const f=setup();f.assign(30);f.state.invoices=[{id:'invoice',code:'I',orderId:'o',order:'O',customer:'客户',due:'2026-12-01',amount:100,open:70,currency:'USD'}];f.state.allocations=[{id:'a',receiptId:'r',invoiceId:'invoice',amount:30,currency:'USD',createdAt:'',actor:'财务'}];expect(orderFundingCoveredAmount(f.state,'o')).toBe(30);expect(()=>assertOrderFundingIntegrity(f.state)).not.toThrow();f.state.invoices[0].orderId='other';expect(()=>assertOrderFundingIntegrity(f.state)).toThrow('重复');});
 it('lets a customer balance cover that same customer invoice without double reservation',()=>{const f=setup();f.assign(50,'r',null);f.state.invoices=[{id:'invoice',code:'I',orderId:'o',order:'O',customer:'客户',due:'',amount:100,open:50,currency:'USD'}];f.state.allocations=[{id:'a',receiptId:'r',invoiceId:'invoice',amount:50,currency:'USD',createdAt:'',actor:'财务'}];expect(()=>assertOrderFundingIntegrity(f.state)).not.toThrow();expect(orderFundingCoveredAmount(f.state,'o')).toBe(50);});
 it('does not declare an unspecified T/T percentage covered and supports precise percentage cents',()=>{const f=setup();(f.state.orders[0] as any).governance.contract.depositPercent=null;expect(orderDepositCoverage(f.state,'o').status).toBe('unconfigured');expect(()=>assertOrderDepositCovered(f.state,'o')).toThrow('明确');(f.state.orders[0] as any).governance.contract.depositPercent=30.01;expect(orderDepositCoverage(f.state,'o').required).toBe(30.01);f.assign(30.01);expect(assertOrderDepositCovered(f.state,'o').status).toBe('covered');});
 it('retains the released assignment history and requires a real actor and finance permission',()=>{const f=setup(),id=f.assign(30).id!;applyOrderFundingCommand(f.state,{type:'funding.release',payload:{id,note:'按客户确认重新归属'}},f.context);expect(f.state.orderFunding!.assignments[0]).toMatchObject({state:'released',amount:30});expect(orderFundingCoveredAmount(f.state,'o')).toBe(0);expect(orderFundingCommandPermission({type:'funding.release',payload:{id,note:'依据'}})).toBe('invoices:reconcile');expect(()=>applyOrderFundingCommand(f.state,{type:'funding.assign',payload:{receiptId:'r',customerId:'c',orderId:'o',amount:1,note:'依据'}},{...f.context,actorId:undefined})).toThrow('真实操作账号');});
 it('names the receipt amount and resulting total when a single attribution exceeds the receipt',()=>{const f=setup();expect(()=>f.assign(60)).toThrow('此到账金额 50.00 USD，归属与核销合计将达 60.00 USD');expect(f.state.orderFunding!.assignments).toHaveLength(0);});
});

describe('approved pre-shipment cumulative receipts',()=>{
 it.each(['LC','OA','OTHER'] as const)('does not impose the T/T cash percentage on an approved %s contract',paymentMethod=>{
  const f=setup(),contract=f.state.orders[0].governance!.contract;
  contract.paymentMethod=paymentMethod;delete contract.preShipmentPercent;
  expect(assertOrderShipmentPaymentCovered(f.state,'o')).toMatchObject({status:'not_required',required:0,received:0,percent:null,shortage:0});
  contract.preShipmentPercent=100;
  expect(assertOrderShipmentPaymentCovered(f.state,'o').status).toBe('not_required');
  contract.paymentMethod='TT';
  expect(()=>assertOrderShipmentPaymentCovered(f.state,'o')).toThrow('出运前收款不足');
 });
 it('blocks an unpaid balance and one-cent shortage, then counts assigned and reconciled cash once',()=>{
  const f=setup();(f.state.orders[0] as any).governance.contract.preShipmentPercent=100;
  expect(()=>assertOrderShipmentPaymentCovered(f.state,'o')).toThrow('出运前收款不足');
  f.state.receipts[0].amount=100;f.state.receipts[0].remaining=100;f.assign(99.99);
  expect(orderShipmentPaymentCoverage(f.state,'o')).toMatchObject({required:100,received:99.99,shortage:0.01,status:'insufficient'});
  expect(()=>assertOrderShipmentPaymentCovered(f.state,'o')).toThrow('0.01 USD');
  f.state.orderFunding.assignments[0].amount=100;
  f.state.invoices=[{id:'i',orderId:'o',currency:'USD'}] as any;f.state.allocations=[{id:'a',receiptId:'r',invoiceId:'i',amount:100,currency:'USD'}] as any;
  expect(assertOrderShipmentPaymentCovered(f.state,'o')).toMatchObject({received:100,status:'covered'});
 });
 it('does not infer an unknown collection gate from payment text or unassigned money',()=>{
  const f=setup();(f.state.orders[0] as any).governance.contract.paymentNote='100% before shipment';
  expect(orderShipmentPaymentCoverage(f.state,'o').status).toBe('unconfigured');
  expect(()=>assertOrderShipmentPaymentCovered(f.state,'o')).toThrow('出运前累计收款比例');
  (f.state.orders[0] as any).governance.contract.preShipmentPercent=50;
  expect(orderShipmentPaymentCoverage(f.state,'o').received).toBe(0);
 });
 it('supports an explicit credit shipment condition without inventing payment',()=>{
  const f=setup();Object.assign((f.state.orders[0] as any).governance.contract,{paymentMethod:'OA',depositPercent:null,preShipmentPercent:0});
  expect(assertOrderShipmentPaymentCovered(f.state,'o')).toMatchObject({required:0,received:0,status:'not_required'});
 });
 it('rounds the approved percentage in minor units and rejects malformed values',()=>{
  const f=setup();Object.assign(f.state.orders[0],{amount:123.45});(f.state.orders[0] as any).governance.contract.preShipmentPercent=30.01;
  expect(orderShipmentPaymentCoverage(f.state,'o').required).toBe(37.05);
  (f.state.orders[0] as any).governance.contract.preShipmentPercent=101;
  expect(orderShipmentPaymentCoverage(f.state,'o').status).toBe('unconfigured');
 });
});

describe('reconciliation headroom matches the authoritative funding guard',()=>{
 it.each([
  {name:'unreserved cash',target:0,balance:0,other:0,used:0,orderPaidElsewhere:0,want:[50,50,50]},
  {name:'full order earmark',target:50,balance:0,other:0,used:0,orderPaidElsewhere:0,want:[50,0,0]},
  {name:'partial order earmark',target:30,balance:0,other:0,used:0,orderPaidElsewhere:0,want:[50,20,20]},
  {name:'customer balance',target:0,balance:50,other:0,used:0,orderPaidElsewhere:0,want:[50,50,0]},
  {name:'customer balance and exact order',target:20,balance:30,other:0,used:0,orderPaidElsewhere:0,want:[50,30,0]},
  {name:'different order and customer pool',target:0,balance:20,other:30,used:0,orderPaidElsewhere:0,want:[20,50,0]},
  {name:'partial allocation overlaps its earmark',target:50,balance:0,other:0,used:10,orderPaidElsewhere:0,want:[40,0,0]},
  {name:'allocation beyond earmark',target:20,balance:10,other:0,used:25,orderPaidElsewhere:0,want:[25,25,20]},
  {name:'contract already partly covered elsewhere',target:0,balance:0,other:0,used:0,orderPaidElsewhere:80,want:[20,50,50]},
 ])('$name',scenario=>{
  const f=setup();f.state.orderLines=f.state.orders.map(o=>({id:'line-'+o.id,orderId:o.id,name:'商品',style:'A',img:'clay',qty:1,unit:'件',price:100,made:0,qc:0}));f.state.receipts[1].amount=100;f.state.receipts[1].remaining=100;
  if(scenario.target)f.assign(scenario.target);
  if(scenario.balance)f.assign(scenario.balance,'r',null);
  if(scenario.other)f.assign(scenario.other,'r','other');
  if(scenario.orderPaidElsewhere)f.assign(scenario.orderPaidElsewhere,'r2','o');
  f.state.invoices=['o','other'].map((orderId,n)=>({id:'i'+n,code:'I'+n,orderId,order:orderId,customer:'客户',due:'2026-10-13',currency:'USD',amount:100,open:100}));
  f.state.invoices.push({id:'dev',code:'DEV',orderId:'',order:'',customer:'客户',due:'2026-10-13',currency:'USD',amount:100,open:100,devId:'development'} as any);
  if(scenario.used){f.state.allocations.push({id:'used',receiptId:'r',invoiceId:'i0',currency:'USD',amount:scenario.used,createdAt:f.context.now,actor:'财务'});f.state.receipts[0].remaining-=scenario.used;f.state.invoices[0].open-=scenario.used;}
  const original=JSON.stringify(f.state);
  for(const [n,invoiceId] of ['i0','i1','dev'].entries()){
   const limit=orderFundingReconciliationLimit(f.state,'r',invoiceId);expect(limit).toBe(scenario.want[n]);
   if(limit>0)expect(()=>applyMistCommand(f.state,{type:'finance.reconcile',payload:{receiptId:'r',invoiceId,amount:limit,payerBasis:'核对原始付款依据'}},f.context)).not.toThrow();
   expect(()=>applyMistCommand(f.state,{type:'finance.reconcile',payload:{receiptId:'r',invoiceId,amount:limit+.01,payerBasis:'核对原始付款依据'}},f.context)).toThrow();
  }
  expect(JSON.stringify(f.state)).toBe(original);
 });
 it('returns zero for a different currency or missing source',()=>{const f=setup();f.state.invoices=[{id:'eur',currency:'EUR',open:50} as any];expect(orderFundingReconciliationLimit(f.state,'r','eur')).toBe(0);expect(orderFundingReconciliationLimit(f.state,'missing','eur')).toBe(0);expect(orderFundingReconciliationLimit(f.state,'r','missing')).toBe(0);});
});

it('keeps customer-only balances out of another customer and invoices with no established customer',()=>{
 const f=setup();f.assign(50,'r',null);f.state.orders[1].customerId='other-customer';f.state.invoices=[{id:'foreign',orderId:'other',currency:'USD',amount:100,open:100} as any,{id:'opening',currency:'USD',amount:100,open:100,opening:{}} as any];
 expect(orderFundingReconciliationLimit(f.state,'r','foreign')).toBe(0);expect(orderFundingReconciliationLimit(f.state,'r','opening')).toBe(0);
 f.state.orderFunding!.assignments[0].state='released';expect(orderFundingReconciliationLimit(f.state,'r','foreign')).toBe(50);expect(orderFundingReconciliationLimit(f.state,'r','opening')).toBe(50);
});

describe('customer balances applied to invoices without sales orders',()=>{
 it.each(['development','sample','opening','crossCurrency'] as const)('overlaps only the same customer generic balance for %s and restores it on reversal',kind=>{
  const f=setup();f.assign(50,'r',null);f.state.receipts[0].payer='委托代付人';
  f.state.invoices=[{id:'service',code:'SERVICE',orderId:'',customerId:'c',customer:'客户',currency:kind==='crossCurrency'?'EUR':'USD',amount:100,open:100,due:'2026-10-20',...(kind==='development'?{devId:'d'}:kind==='sample'?{sampleRequestId:'sample'}:kind==='opening'?{opening:{}}:{devId:'d'})}] as any;
  if(kind!=='crossCurrency')expect(orderFundingReconciliationLimit(f.state,'r','service')).toBe(50);
  const applied=applyMistCommand(f.state,{type:'finance.reconcile',payload:{receiptId:'r',invoiceId:'service',amount:kind==='crossCurrency'?25:20,payerBasis:'客户书面委托代付',...(kind==='crossCurrency'?{rate:'1.25',rateBasis:'客户书面确认汇率'}:{})}},f.context);
  expect(applied.state.receipts[0].remaining).toBe(30);expect(customerReceiptUnappliedMinor(applied.state,'r','c')).toBe(3000);expect(orderFundingNonCustomerReceiptLimit(applied.state,'r')).toBe(0);expect(orderFundingCoveredAmount(applied.state,'o')).toBe(0);
  expect(()=>assertOrderFundingIntegrity(applied.state)).not.toThrow();
  const allocationId=applied.state.allocations[0].id;
  const reversed=applyMistCommand(applied.state,{type:'finance.allocation.reverse',payload:{allocationId,reason:'退回原客户余额'}},f.context).state;
  expect(reversed.receipts[0].remaining).toBe(50);expect(customerReceiptUnappliedMinor(reversed,'r','c')).toBe(5000);
 });
 it('preserves a specified order deposit and another customer balance when a service invoice consumes generic funds',()=>{
  const f=setup();f.state.receipts[0].amount=100;f.state.receipts[0].remaining=100;f.assign(30);f.assign(20,'r',null);
  f.state.orderLines=f.state.orders.map(o=>({id:'line-'+o.id,orderId:o.id,name:'商品',style:'A',img:'clay',qty:1,unit:'件',price:100,made:0,qc:0}));
  f.state.customers.push({...f.state.customers[0],id:'foreign',name:'其他客户'});
  applyOrderFundingCommand(f.state,{type:'funding.assign',payload:{receiptId:'r',customerId:'foreign',amount:40,note:'另一客户明确归属'}},f.context);
  f.state.invoices=[{id:'service',code:'SERVICE',orderId:'',devId:'d',customerId:'c',customer:'客户',currency:'USD',amount:100,open:100,due:'2026-10-20'}] as any;
  expect(orderFundingReconciliationLimit(f.state,'r','service')).toBe(30);
  expect(()=>applyMistCommand(f.state,{type:'finance.reconcile',payload:{receiptId:'r',invoiceId:'service',amount:30.01}},f.context)).toThrow('不能重复计入');
  const after=applyMistCommand(f.state,{type:'finance.reconcile',payload:{receiptId:'r',invoiceId:'service',amount:30}},f.context).state;
  expect(customerReceiptUnappliedMinor(after,'r','c')).toBe(3000);expect(customerReceiptUnappliedMinor(after,'r','foreign')).toBe(4000);expect(orderFundingCoveredAmount(after,'o')).toBe(30);expect(orderFundingReconciliationLimit(after,'r','service')).toBe(0);
 });
});

it('reserves tax-refund receipt usage instead of allowing the same money to become a customer deposit',()=>{
 const f=setup();f.state.receipts[0].currency='CNY';f.state.orders.forEach(o=>o.currency='CNY');f.state.exportRebate!.claims.push({receipts:[{receiptId:'r',amount:20}]} as any);
 // 退税到账流水的归属只对持有计税依据的财务开放（2026-11 M1）；这里核对占用额本身，按持码人办理。
 f.context.can=(scope:string)=>scope==='sensitive:tax_base';
 expect(()=>f.assign(31,'r',null)).toThrow('超出到账金额');
});

describe('退税到账流水与计税依据',()=>{
 const withRebate=()=>{const f=setup();f.state.receipts[0].currency='CNY';(f.state.orders[0] as any).currency='CNY';(f.state as any).exportRebate={rates:[],claims:[{id:'rc',code:'RC',state:'approved',expected:40,approved:{amount:40},receipts:[{id:'e',receiptId:'r',receiptCode:'R',amount:40,date:'2026-10-13',at:'',actor:''}],lines:[]}]};return f;};
 it('refuses to attribute a treasury refund receipt without sensitive:tax_base and names no amount',()=>{
  const f=withRebate();let message='';
  try{applyOrderFundingCommand(f.state,{type:'funding.assign',payload:{receiptId:'r',customerId:'c',orderId:'o',amount:30,note:'归属'}},{...f.context,can:()=>false});}catch(e:any){message=e.message;}
  expect(message).toBe('该到账不能用于客户资金归属');expect(f.state.orderFunding!.assignments).toHaveLength(0);
 });
 it('keeps the original over-receipt check for tax base holders',()=>{
  const f=withRebate();
  expect(()=>applyOrderFundingCommand(f.state,{type:'funding.assign',payload:{receiptId:'r',customerId:'c',orderId:'o',amount:30,note:'归属'}},{...f.context,can:(s:string)=>s==='sensitive:tax_base'})).toThrow('此到账金额 50.00 CNY');
 });
});

describe('W24: linear orderFunding indexing equivalence and performance',()=>{
 it('matches naive O(R*A*I) semantics byte-for-byte across partialReceipts, non-order invoices, rebates, recoveries and released rows',()=>{
  const f=setup();
  const s=f.state;
  s.customers.push({...s.customers[0],id:'c2',name:'客户2',code:'C2'});
  s.orders.push({id:'o3',code:'O3',customerId:'c2',currency:'USD',amount:200,governance:{contract:{paymentMethod:'TT',depositPercent:25}}} as any);
  s.devs=[{id:'dev-1',customerId:'c'} as any];
  s.receipts.push({id:'r3',code:'R3',payer:'客户2',currency:'USD',amount:120,remaining:90,state:'unmatched',date:'2026-10-13',ref:'r3'});
  s.partialReceipts=[
   {id:'r',code:'R',date:'2026-10-13',payer:'客户',currency:'USD',visibleAllocatedAmount:10,hiddenCount:1},
   {id:'rp-only',code:'RP',date:'2026-10-13',payer:'客户',currency:'USD',visibleAllocatedAmount:15,hiddenCount:1},
  ];
  s.invoices=[
   {id:'i-o1',code:'I-O1',orderId:'o',order:'O',customer:'客户',due:'2026-12-01',amount:100,open:70,currency:'USD'},
   {id:'i-o2',code:'I-O2',orderId:'other',order:'OTHER',customer:'客户',due:'2026-12-01',amount:120,open:120,currency:'USD'},
   {id:'i-o2-void',code:'I-O2V',orderId:'other',order:'OTHER',customer:'客户',due:'2026-12-01',amount:500,open:0,currency:'USD',voidedAt:'2026-10-14T00:00:00Z'},
   {id:'i-o3',code:'I-O3',orderId:'o3',order:'O3',customer:'客户2',due:'2026-12-01',amount:200,open:170,currency:'USD'},
   {id:'i-dev',code:'I-DEV',orderId:'',order:'',devId:'dev-1',customer:'客户',due:'2026-12-01',amount:40,open:35,currency:'USD'} as any,
  ];
  s.orderFunding={assignments:[
   {id:'a1',receiptId:'r',customerId:'c',orderId:'o',amount:20,currency:'USD',note:'n',state:'active',createdAt:'',updatedAt:'',actor:'财务',history:[]},
   {id:'a2',receiptId:'r',customerId:'c',orderId:null,amount:15,currency:'USD',note:'n',state:'active',createdAt:'',updatedAt:'',actor:'财务',history:[]},
   {id:'a3',receiptId:'r',customerId:'c',orderId:'other',amount:10,currency:'USD',note:'n',state:'released',createdAt:'',updatedAt:'',actor:'财务',history:[]},
   {id:'a4',receiptId:'rp-only',customerId:'c',orderId:'o',amount:12,currency:'USD',note:'n',state:'active',createdAt:'',updatedAt:'',actor:'财务',history:[]},
   {id:'a5',receiptId:'r-orphan',customerId:'c',orderId:'o',amount:99,currency:'USD',note:'n',state:'active',createdAt:'',updatedAt:'',actor:'财务',history:[]},
   {id:'a6',receiptId:'r3',customerId:'c2',orderId:'o3',amount:40,currency:'USD',note:'n',state:'active',createdAt:'',updatedAt:'',actor:'财务',history:[]},
  ]};
  s.allocations=[
   {id:'al1',receiptId:'r',invoiceId:'i-o1',amount:10,currency:'USD',createdAt:'',actor:'财务'},
   {id:'al2',receiptId:'r',invoiceId:'i-dev',amount:5,currency:'USD',createdAt:'',actor:'财务'},
   {id:'al3',receiptId:'rp-only',invoiceId:'i-o1',amount:15,currency:'USD',createdAt:'',actor:'财务'},
   {id:'al4',receiptId:'r-orphan',invoiceId:'i-o1',amount:50,currency:'USD',createdAt:'',actor:'财务'},
   {id:'al5',receiptId:'r3',invoiceId:'i-o3',amount:30,currency:'USD',createdAt:'',actor:'财务'},
  ];
  s.receipts[0].remaining=35;
  s.exportRebate={rates:[],claims:[{id:'rc1',receipts:[{id:'rr1',receiptId:'r2',amount:4},{id:'rr2',receiptId:'r2',amount:9,reversed:true}]}] as any};
  s.platform={...s.platform,claims:[{id:'cl1',coordination:{recoveries:[{id:'rec1',settlements:[{id:'st1',kind:'receipt',receiptId:'r2',amount:3},{id:'st2',kind:'receipt',receiptId:'r2',amount:8,reversed:{at:'',by:'',byId:'',reason:'r'}}]}]}}]} as any;

  const naiveCovered=(orderId:string)=>{
   let covered=0;
   const receipts=[...s.receipts,...(s.partialReceipts??[]).filter(p=>!s.receipts.some(r=>r.id===p.id))];
   for(const receipt of receipts){
    const assigned=(s.orderFunding?.assignments||[]).filter(row=>row.state==='active'&&row.receiptId===receipt.id&&row.orderId===orderId).reduce((n,row)=>n+Math.round(row.amount*100),0);
    const allocated=s.allocations.filter(a=>a.receiptId===receipt.id&&s.invoices.some(i=>i.id===a.invoiceId&&i.orderId===orderId)).reduce((n,a)=>n+Math.round(a.amount*100),0);
    covered+=Math.max(assigned,allocated);
   }
   return covered/100;
  };

  const index=createOrderFundingIndex(s);
  for(const order of s.orders){
   const expected=naiveCovered(order.id);
   expect(orderFundingCoveredAmount(s,order.id)).toBe(expected);
   expect(orderFundingCoveredAmount(s,order.id,index)).toBe(expected);
   expect(orderDepositCoverage(s,order.id,index)).toEqual(orderDepositCoverage(s,order.id));
  }
  // r covers max(20, 10) = 20 on o, rp-only covers max(12, 15) = 15 on o, r-orphan ignored => 35
  expect(orderFundingCoveredAmount(s,'o')).toBe(35);
  for(const receipt of s.receipts){
   expect(orderFundingNonCustomerReceiptLimit(s,receipt.id,index)).toBe(orderFundingNonCustomerReceiptLimit(s,receipt.id));
   for(const customer of s.customers){
    expect(customerReceiptUnappliedMinor(s,receipt.id,customer.id,false,index)).toBe(customerReceiptUnappliedMinor(s,receipt.id,customer.id,false));
    expect(customerReceiptUnappliedMinor(s,receipt.id,customer.id,true,index)).toBe(customerReceiptUnappliedMinor(s,receipt.id,customer.id,true));
   }
   for(const invoice of s.invoices){
    expect(orderFundingReconciliationLimit(s,receipt.id,invoice.id,index)).toBe(orderFundingReconciliationLimit(s,receipt.id,invoice.id));
   }
  }
  expect(advanceBalances(s)).toEqual([
   {assignmentId:'a1',receiptId:'r',receiptCode:'R',customerId:'c',orderId:'o',currency:'USD',earmarked:20,applied:10,remaining:10},
   {assignmentId:'a2',receiptId:'r',receiptCode:'R',customerId:'c',orderId:null,currency:'USD',earmarked:15,applied:0,remaining:15},
   {assignmentId:'a5',receiptId:'r-orphan',receiptCode:'',customerId:'c',orderId:'o',currency:'USD',earmarked:99,applied:50,remaining:49},
   {assignmentId:'a6',receiptId:'r3',receiptCode:'R3',customerId:'c2',orderId:'o3',currency:'USD',earmarked:40,applied:30,remaining:10},
  ]);
 });

 it('completes 500 invoices x 500 receipts funding coverage, integrity & reconciliation headroom well under 50ms',()=>{
  const N=500;
  const f=setup();
  const s=f.state;
  s.customers=Array.from({length:25},(_,i)=>({id:`c-${i}`,name:`Customer ${i}`,code:`C${i}`,country:'',city:'',industry:'',owner:'',grade:'',currency:'USD',terms:'',incoterm:'',categories:'',creditLimit:0,since:''}));
  s.orders=Array.from({length:N},(_,i)=>({id:`o-${i}`,code:`SO-${i}`,customerId:`c-${i%25}`,currency:'USD',amount:1000,governance:{contract:{paymentMethod:'TT',depositPercent:30}}} as any));
  s.invoices=Array.from({length:N},(_,i)=>({id:`inv-${i}`,code:`INV-${i}`,orderId:`o-${i}`,order:`SO-${i}`,customer:`Customer ${i%25}`,due:'2026-12-01',amount:1000,open:700,currency:'USD'}));
  s.receipts=Array.from({length:N},(_,i)=>({id:`r-${i}`,code:`R-${i}`,payer:`Customer ${i%25}`,currency:'USD',amount:500,remaining:200,state:'suggested' as const,suggest:`inv-${i}`,confidence:95,date:'2026-10-13',ref:`ref-${i}`}));
  s.orderFunding={assignments:Array.from({length:N},(_,i)=>({id:`asg-${i}`,receiptId:`r-${i}`,customerId:`c-${i%25}`,orderId:`o-${i}`,amount:250,currency:'USD',note:'deposit',state:'active' as const,createdAt:'',updatedAt:'',actor:'财务',history:[]}))};
  s.allocations=Array.from({length:N},(_,i)=>({id:`alloc-${i}`,receiptId:`r-${i}`,invoiceId:`inv-${i}`,amount:300,currency:'USD',createdAt:'',actor:'财务'}));

  const t0=performance.now();
  const index=createOrderFundingIndex(s);
  let coveredSum=0;
  for(let i=0;i<N;i++)coveredSum+=orderFundingCoveredAmount(s,`o-${i}`,index);
  // Single receipt candidate sweep across all 500 invoices + all 500 receipt suggestions + standalone covered + full integrity + advanceBalances
  let candidateOk=0;
  for(let i=0;i<N;i++)if(orderFundingReconciliationLimit(s,'r-0',`inv-${i}`,index)>0)candidateOk++;
  let suggestOk=0;
  for(let i=0;i<N;i++)if(orderFundingReconciliationLimit(s,`r-${i}`,`inv-${i}`,index)>=200)suggestOk++;
  const standaloneCovered=orderFundingCoveredAmount(s,'o-250');
  assertOrderFundingIntegrity(s);
  const advances=advanceBalances(s);
  const elapsedMs=performance.now()-t0;

  expect(coveredSum).toBe(N*300);
  expect(standaloneCovered).toBe(300);
  expect(candidateOk).toBe(N);
  expect(suggestOk).toBe(N);
  expect(advances).toEqual([]);
  expect(elapsedMs).toBeLessThan(50);
 });
});

describe('Wave 30 P1-2: L/C 信用证承付专款与资金归属双向互锁',()=>{
 it('blocks cross-customer assignment and non-LC order diversion encroaching on honoured L/C amount while allowing own-LC order & surplus headroom',()=>{
  const f=setup();
  const s=f.state;
  s.customers.push({...s.customers[0],id:'c2',name:'其他客户',code:'C2'});
  s.orders.push({id:'o-c2',code:'O-C2',customerId:'c2',currency:'USD',amount:100,governance:{contract:{paymentMethod:'TT',depositPercent:30}}} as any);
  s.orders[0].governance!.contract.paymentMethod='LC';
  s.receipts=[
   {id:'r-lc-exact',code:'R-LC-1',payer:'Nordea Bank',currency:'USD',amount:30,remaining:30,state:'unmatched',date:'2026-10-13',ref:'LC-EXACT'},
   {id:'r-lc-surplus',code:'R-LC-2',payer:'客户',currency:'USD',amount:50,remaining:50,state:'unmatched',date:'2026-10-13',ref:'LC-SURPLUS'},
  ];
  s.invoices=[
   {id:'inv-lc',code:'INV-LC',orderId:'o',order:'O',customer:'客户',due:'2026-12-01',amount:100,open:100,currency:'USD'},
   {id:'inv-other',code:'INV-OTHER',orderId:'other',order:'OTHER',customer:'客户',due:'2026-12-01',amount:100,open:100,currency:'USD'},
   {id:'inv-c2',code:'INV-C2',orderId:'o-c2',order:'O-C2',customer:'其他客户',due:'2026-12-01',amount:100,open:100,currency:'USD'},
  ];
  s.letterOfCredits=[
   {
    id:'lc-1',code:'LC-2026-0001',lcNo:'LC-LOCK-1',customerId:'c',customer:'客户',orderIds:['o'],
    issuingBank:'Nordea Bank',advisingBank:'',confirmed:false,availableBy:'sight',usanceDays:0,
    currency:'USD',amount:100,tolerancePct:0,issueDate:'2026-09-20',latestShipmentDate:'2026-10-25',expiryDate:'2026-11-15',
    expiryPlace:'中国',presentationDays:21,partialShipment:true,transhipment:false,documentsRequired:'',note:'',fileIds:[],
    amendments:[],createdAt:'2026-09-20T00:00:00Z',actor:'单证',
    presentations:[
     {id:'p-1',no:1,shipmentId:'s1',shipmentCode:'S1',shipmentDate:'2026-10-10',presentedAt:'2026-10-11',deadline:'2026-11-01',amount:30,documents:'CI',autoDiscrepancies:[],discrepancies:'',result:'honoured',honouredAmount:30,receiptIds:['r-lc-exact'],history:[],createdAt:'2026-10-11T00:00:00Z',actor:'单证'},
     {id:'p-2',no:2,shipmentId:'s2',shipmentCode:'S2',shipmentDate:'2026-10-10',presentedAt:'2026-10-11',deadline:'2026-11-01',amount:30,documents:'CI',autoDiscrepancies:[],discrepancies:'',result:'honoured',honouredAmount:30,receiptIds:['r-lc-surplus'],history:[],createdAt:'2026-10-11T00:00:00Z',actor:'单证'},
    ],
   } as any,
  ];

  // 1) 满额绑定收汇 r-lc-exact (30/30)：拒绝跨客户归属（含客户余额与具体订单）与同客户非本证 T/T 订单归属
  expect(()=>applyOrderFundingCommand(s,{type:'funding.assign',payload:{receiptId:'r-lc-exact',customerId:'c2',orderId:null,amount:10,note:'跨客'}},f.context)).toThrow('不能归属给其他客户');
  expect(()=>applyOrderFundingCommand(s,{type:'funding.assign',payload:{receiptId:'r-lc-exact',customerId:'c2',orderId:'o-c2',amount:10,note:'跨客订单'}},f.context)).toThrow('不能归属给其他客户');
  expect(()=>applyOrderFundingCommand(s,{type:'funding.assign',payload:{receiptId:'r-lc-exact',customerId:'c',orderId:'other',amount:0.01,note:'挪用至TT单'}},f.context)).toThrow('不得侵占信用证承付额度');
  expect(orderDepositCoverage(s,'other').status).toBe('insufficient');

  // 允许归属至本信用证订单 o
  applyOrderFundingCommand(s,{type:'funding.assign',payload:{receiptId:'r-lc-exact',customerId:'c',orderId:'o',amount:30,note:'本证收汇归属'}},f.context);
  expect(orderFundingCoveredAmount(s,'o')).toBe(30);

  // 2) 含 20 USD 盈余的 r-lc-surplus (50 到账 / 30 承付)：仅允许在 20 盈余内归属非本证订单，超 1 分即拒绝
  expect(()=>applyOrderFundingCommand(s,{type:'funding.assign',payload:{receiptId:'r-lc-surplus',customerId:'c',orderId:'other',amount:20.01,note:'超盈余归属'}},f.context)).toThrow('不得侵占信用证承付额度');
  applyOrderFundingCommand(s,{type:'funding.assign',payload:{receiptId:'r-lc-surplus',customerId:'c',orderId:'other',amount:20,note:'盈余归属TT单'}},f.context);
  expect(orderFundingCoveredAmount(s,'other')).toBe(20);

  // 3) orderFundingReconciliationLimit 与 createOrderFundingIndex 严格一致并遵守 L/C 互锁
  const idx=createOrderFundingIndex(s);
  expect(orderFundingReconciliationLimit(s,'r-lc-exact','inv-lc')).toBe(30);
  expect(orderFundingReconciliationLimit(s,'r-lc-exact','inv-other')).toBe(0);
  expect(orderFundingReconciliationLimit(s,'r-lc-exact','inv-c2')).toBe(0);
  expect(orderFundingReconciliationLimit(s,'r-lc-surplus','inv-lc')).toBe(30);
  expect(orderFundingReconciliationLimit(s,'r-lc-surplus','inv-other')).toBe(20);
  expect(orderFundingReconciliationLimit(s,'r-lc-surplus','inv-c2')).toBe(0);
  for(const rid of ['r-lc-exact','r-lc-surplus']){
   expect(customerReceiptUnappliedMinor(s,rid,'c2',true)).toBe(0);
   expect(customerReceiptUnappliedMinor(s,rid,'c2',true,idx)).toBe(0);
   for(const iid of ['inv-lc','inv-other','inv-c2']){
    expect(orderFundingReconciliationLimit(s,rid,iid,idx)).toBe(orderFundingReconciliationLimit(s,rid,iid));
   }
  }
 });
});

describe('Wave 70-Fix-E: defensive currency match and integer minor guards',()=>{
 it('skips mismatched-currency invoices, allocations and assignments in order coverage and advance balances',()=>{
  const f=setup(),s=f.state;
  s.receipts.push({id:'r-eur',code:'R-EUR',payer:'客户',currency:'EUR',amount:40,remaining:40,state:'unmatched',date:'2026-10-13',ref:'eur'});
  s.invoices=[
   {id:'inv-usd',code:'I-USD',orderId:'o',order:'O',customer:'客户',due:'2026-12-01',amount:100,open:80,currency:'USD'},
   {id:'inv-eur',code:'I-EUR',orderId:'o',order:'O',customer:'客户',due:'2026-12-01',amount:40,open:20,currency:'EUR'},
  ] as any;
  s.orderFunding={assignments:[
   {id:'a-usd',receiptId:'r',customerId:'c',orderId:'o',amount:30,currency:'USD',note:'usd',state:'active',createdAt:'',updatedAt:'',actor:'财务',history:[]},
   {id:'a-eur',receiptId:'r-eur',customerId:'c',orderId:'o',amount:40,currency:'EUR',note:'bad',state:'active',createdAt:'',updatedAt:'',actor:'财务',history:[]},
  ]};
  s.allocations=[
   {id:'al-usd',receiptId:'r',invoiceId:'inv-usd',amount:20,currency:'USD',createdAt:'',actor:'财务'},
   {id:'al-eur',receiptId:'r-eur',invoiceId:'inv-eur',amount:20,currency:'EUR',createdAt:'',actor:'财务'},
  ];
  const idx=createOrderFundingIndex(s);
  expect(orderFundingCoveredAmount(s,'o')).toBe(30);
  expect(orderFundingCoveredAmount(s,'o',idx)).toBe(30);
  const adv=advanceBalances(s).find(row=>row.assignmentId==='a-usd')!;
  expect(adv).toMatchObject({earmarked:30,applied:20,remaining:10});
  expect(adv.orderNetRemaining).toBeUndefined();
 });

 it('fails closed when a corrupted L/C presentation links a mismatched-currency receipt',()=>{
  const f=setup(),s=f.state;
  s.orders[0].governance!.contract.paymentMethod='LC';
  s.receipts=[
   {id:'r-cny',code:'R-CNY',payer:'客户',currency:'CNY',amount:500,remaining:500,state:'unmatched',date:'2026-10-13',ref:'bad-cur'},
   {id:'r-usd',code:'R-USD',payer:'客户',currency:'USD',amount:40,remaining:40,state:'unmatched',date:'2026-10-13',ref:'ok-cur'},
  ];
  s.invoices=[{id:'inv-other',code:'INV-OTHER',orderId:'other',order:'OTHER',customer:'客户',due:'2026-12-01',amount:100,open:100,currency:'USD'}];
  s.letterOfCredits=[{
   id:'lc-cur',code:'LC-CUR',lcNo:'LC-CUR-1',customerId:'c',customer:'客户',orderIds:['o'],
   issuingBank:'Bank',advisingBank:'',confirmed:false,availableBy:'sight',usanceDays:0,
   currency:'USD',amount:100,tolerancePct:0,issueDate:'2026-09-20',latestShipmentDate:'2026-10-25',expiryDate:'2026-11-15',
   expiryPlace:'中国',presentationDays:21,partialShipment:true,transhipment:false,documentsRequired:'',note:'',fileIds:[],
   amendments:[],createdAt:'2026-09-20T00:00:00Z',actor:'单证',
   presentations:[{id:'p-cur',no:1,shipmentId:'s1',shipmentCode:'S1',shipmentDate:'2026-10-10',presentedAt:'2026-10-11',deadline:'2026-11-01',amount:30,documents:'CI',autoDiscrepancies:[],discrepancies:'',result:'honoured',honouredAmount:30,receiptIds:['r-cny','r-usd'],history:[],createdAt:'2026-10-11T00:00:00Z',actor:'单证'}],
  } as any];
  // 忽略错币种 r-cny，仅计 r-usd(40) - 承付(30) = 10 盈余
  expect(orderFundingReconciliationLimit(s,'r-usd','inv-other')).toBe(10);
  expect(()=>applyOrderFundingCommand(s,{type:'funding.assign',payload:{receiptId:'r-usd',customerId:'c',orderId:'other',amount:10.01,note:'超盈余'}},f.context)).toThrow('不得侵占信用证承付额度');
 });

 it('compares deposit and pre-shipment coverage in integer minor units without float drift',()=>{
  const f=setup(),s=f.state;
  Object.assign(s.orders[0],{amount:1000});
  Object.assign(s.orders[0].governance!.contract,{paymentMethod:'TT',depositPercent:19.99,preShipmentPercent:19.99});
  s.receipts[0].amount=199.9;s.receipts[0].remaining=199.9;
  f.assign(199.89);
  expect(orderDepositCoverage(s,'o')).toMatchObject({required:199.9,received:199.89,status:'insufficient'});
  expect(orderShipmentPaymentCoverage(s,'o')).toMatchObject({required:199.9,received:199.89,shortage:0.01,status:'insufficient'});
  applyOrderFundingCommand(s,{type:'funding.assign',payload:{id:s.orderFunding!.assignments[0].id,receiptId:'r',customerId:'c',orderId:'o',amount:199.9,note:'补足1分'}},f.context);
  expect(orderDepositCoverage(s,'o')).toMatchObject({required:199.9,received:199.9,status:'covered'});
  expect(orderShipmentPaymentCoverage(s,'o')).toMatchObject({required:199.9,received:199.9,shortage:0,status:'covered'});
 });

 it('Wave 97 Track D: guards grossCap/netCap/covered against exceeding MAX_SAFE_INTEGER and accumulates covered with BigInt',()=>{
  const f=setup(),s=f.state;
  const maxAllowed=999_999_999_999; // 12-digit max accepted by mistMoneyMinor (~1e14 minor each)
  s.orders[0].amount=maxAllowed;
  // 100 张合法已确认发票合计 ~1e16 分 > Number.MAX_SAFE_INTEGER 分，必须抛 VALIDATION 而不是静默丢精度
  s.invoices=Array.from({length:100},(_,idx)=>({
   id:`inv-big-${idx}`,code:`IB${idx}`,orderId:'o',order:'O',customer:'客户',due:'2026-12-01',
   amount:maxAllowed,open:maxAllowed,currency:'USD',financeStatus:'confirmed' as const,
  }));
  expect(()=>orderNetCollectibleMinor(s,'o')).toThrow(/超出支持范围/);
  expect(()=>orderNetCollectibleMinor(s,'o',createOrderFundingIndex(s))).toThrow(/超出支持范围/);

  // 100 笔合法大额归属合计 ~1e16 分 > Number.MAX_SAFE_INTEGER 分，indexed 与 non-indexed 路径均必须抛 VALIDATION
  s.receipts=Array.from({length:100},(_,idx)=>({
   id:`r-big-${idx}`,code:`RB${idx}`,payer:'客户',currency:'USD',amount:maxAllowed,remaining:maxAllowed,
   state:'unmatched' as const,date:'2026-10-13',ref:`rb${idx}`,
  }));
  s.orderFunding={
   assignments:s.receipts.map((r,idx)=>({
    id:`ab-${idx}`,receiptId:r.id,customerId:'c',orderId:'o',amount:maxAllowed,currency:'USD',
    note:'n',state:'active' as const,createdAt:'',updatedAt:'',actor:'财务',history:[],
   })),
  };
  expect(()=>orderFundingCoveredAmount(s,'o')).toThrow(/超出支持范围/);
  expect(()=>orderFundingCoveredAmount(s,'o',createOrderFundingIndex(s))).toThrow(/超出支持范围/);
 });

 it('Wave 99 Track B: accumulates receiptFundingUse with BigInt beyond Number.MAX_SAFE_INTEGER without losing 1-cent tail',()=>{
  const f=setup(),s=f.state;
  const maxAllowed=999_999_999_999; // 999,999,999,999.00 (99999999999900 minor)
  // 99 * 999,999,999,999.00 + 1.01 = 98,999,999,999,902.01 (9,899,999,999,990,201 minor > Number.MAX_SAFE_INTEGER 9,007,199,254,740,991)
  // 用 IEEE 754 number 累加在此量级会丢失最低位 1 分精度！
  const customers=Array.from({length:100},(_,i)=>({
   id:`c-big-${i}`,name:`大客户${i}`,code:`CB${i}`,country:'',city:'',industry:'',owner:'',grade:'',
   currency:'USD',terms:'',incoterm:'',categories:'',creditLimit:0,since:'',
  }));
  const orders=customers.slice(0,99).map((c,i)=>({
   id:`o-big-${i}`,code:`OB-${i}`,customerId:c.id,currency:'USD',amount:maxAllowed,
   governance:{contract:{paymentMethod:'TT',depositPercent:0}},
  })) as any[];
  const extraOrder={
   id:'o-tail',code:'OB-TAIL',customerId:'c-big-99',currency:'USD',amount:100,
   governance:{contract:{paymentMethod:'TT',depositPercent:0}},
  } as any;
  const receipt={id:'r-huge',code:'R-HUGE',payer:'总客户',currency:'USD',amount:maxAllowed,remaining:maxAllowed,state:'unmatched' as const,date:'2026-10-13',ref:'huge'};
  s.customers=customers;
  s.orders=[...orders,extraOrder];
  s.receipts=[receipt];
  s.invoices=[{id:'inv-tail',code:'ITAIL',orderId:'o-tail',order:'OB-TAIL',customer:'大客户99',due:'2026-12-01',amount:100,open:100,currency:'USD'}];
  s.orderFunding={
   assignments:[
    ...customers.slice(0,99).map((c,i)=>({
     id:`a-big-${i}`,receiptId:'r-huge',customerId:c.id,orderId:null,amount:maxAllowed,currency:'USD',
     note:'n',state:'active' as const,createdAt:'',updatedAt:'',actor:'财务',history:[],
    })),
    {
     id:'a-tail',receiptId:'r-huge',customerId:'c-big-99',orderId:null,amount:1.01,currency:'USD',
     note:'tail',state:'active' as const,createdAt:'',updatedAt:'',actor:'财务',history:[],
    },
   ],
  };
  // 校验合计尾数严格为 .01（精确 BigInt），并验证 indexed 与 non-indexed 路径一致
  let intMsg1='';
  try{assertOrderFundingIntegrity(s);}catch(err:any){intMsg1=err.message;}
  expect(intMsg1).toBe('存在到账的归属与核销合计超出到账金额，不能重复计入，请核对资金归属记录');
  expect(intMsg1).not.toContain('98,999');
  const idx=createOrderFundingIndex(s);
  expect(()=>customerReceiptUnappliedMinor(s,'r-huge','c-big-99',false,idx)).toThrow('不一致');
  expect(orderFundingNonCustomerReceiptLimit(s,'r-huge')).toBe(0);
  expect(orderFundingNonCustomerReceiptLimit(s,'r-huge',idx)).toBe(0);
  expect(orderFundingReconciliationLimit(s,'r-huge','inv-tail')).toBe(0);
  expect(orderFundingReconciliationLimit(s,'r-huge','inv-tail',idx)).toBe(0);

  // applyOrderFundingCommand 写入跨客户超额归属须脱敏（不泄露其他客户占用总额）
  s.orderFunding.assignments.push({
   id:'a-tail-2',receiptId:'r-huge',customerId:'c-big-99',orderId:'o-tail',amount:0.01,currency:'USD',
   note:'tail2',state:'active' as const,createdAt:'',updatedAt:'',actor:'财务',history:[],
  });
  let crossMsg='';
  try{applyOrderFundingCommand(s,{type:'funding.assign',payload:{id:'a-tail-2',receiptId:'r-huge',customerId:'c-big-99',orderId:'o-tail',amount:0.02,note:'tail2'}},f.context);}catch(err:any){crossMsg=err.message;}
  expect(crossMsg).toBe('此到账可用金额不足，归属与核销合计超出到账金额，请核对资金归属记录');
  expect(crossMsg).not.toContain('98,999');
  expect(crossMsg).not.toContain('902.03');

  // 单客户同方归属超额保留精确 BigInt .03 尾数提示（1.01 + 0.02 = 1.03）
  const singleState=structuredClone(s);
  singleState.orders.forEach((o:any)=>{o.customerId='c-big-99';});
  singleState.orderFunding!.assignments.forEach(a=>{a.customerId='c-big-99';});
  expect(()=>applyOrderFundingCommand(singleState,{type:'funding.assign',payload:{id:'a-tail-2',receiptId:'r-huge',customerId:'c-big-99',orderId:'o-tail',amount:0.02,note:'tail2'}},f.context)).toThrow('归属与核销合计将达 98,999,999,999,902.03 USD');
 });

 it('Wave 99 Track B (R2): preserves 1-cent odd tail beyond MAX_SAFE_INTEGER independently for rebate and claim recovery in both non-indexed and indexed paths',()=>{
  const f=setup(),s=f.state;
  const maxAllowed=999_999_999_999; // 999,999,999,999.00
  const rebateReceipt={id:'r-rb',code:'R-RB',payer:'国库',currency:'USD',amount:maxAllowed,remaining:maxAllowed,state:'unmatched' as const,date:'2026-10-13',ref:'rb'};
  const recoveryReceipt={id:'r-cr',code:'R-CR',payer:'工厂',currency:'USD',amount:maxAllowed,remaining:maxAllowed,state:'unmatched' as const,date:'2026-10-13',ref:'cr'};
  s.orderFunding={assignments:[]};

  // 1. 退税独立超安全整数且为奇数分：99 * 999,999,999,999.00 + 1.01 = 98,999,999,999,902.01（9,899,999,999,990,201 分，ULP=2 下 number 必丢 1 分）
  s.receipts=[rebateReceipt];
  s.exportRebate={
   claims:[{
    id:'rc-1',
    receipts:[
     ...Array.from({length:99},()=>({receiptId:'r-rb',amount:maxAllowed})),
     {receiptId:'r-rb',amount:1.01},
     {receiptId:'r-rb',amount:9.99,reversed:true},
    ],
   }],
  } as any;
  s.platform.claims=[];
  let intMsgRb='';
  try{assertOrderFundingIntegrity(s);}catch(err:any){intMsgRb=err.message;}
  expect(intMsgRb).toBe('存在到账的归属与核销合计超出到账金额，不能重复计入，请核对资金归属记录');
  expect(intMsgRb).not.toContain('98,999');
  const taxCtx:MistContext={...f.context,can:scope=>scope==='sensitive:tax_base'};
  expect(()=>applyOrderFundingCommand(s,{type:'funding.assign',payload:{receiptId:'r-rb',customerId:'c',orderId:null,amount:0.02,note:'核验退税非索引BigInt累加'}},taxCtx)).toThrow('归属与核销合计将达 98,999,999,999,902.03 USD');
  const rbIdx=createOrderFundingIndex(s);
  expect(orderFundingNonCustomerReceiptLimit(s,'r-rb')).toBe(0);
  expect(orderFundingNonCustomerReceiptLimit(s,'r-rb',rbIdx)).toBe(0);
  expect(()=>customerReceiptUnappliedMinor(s,'r-rb','c',false)).toThrow('不一致');
  expect(()=>customerReceiptUnappliedMinor(s,'r-rb','c',false,rbIdx)).toThrow('不一致');

  // 2. 追偿独立超安全整数且为奇数分：99 * 999,999,999,999.00 + 1.01 = 98,999,999,999,902.01（忽略 reversed 与 noncash 干扰项）
  s.receipts=[recoveryReceipt];
  s.exportRebate=undefined;
  s.platform.claims=[{
   id:'cl-1',
   coordination:{
    recoveries:[{
     id:'rec-1',
     settlements:[
      ...Array.from({length:99},(_,i)=>({id:`s-big-${i}`,kind:'receipt',receiptId:'r-cr',amount:maxAllowed,currency:'USD',date:'2026-10-13',reference:'x',at:'',by:'',byId:''})),
      {id:'s-odd',kind:'receipt',receiptId:'r-cr',amount:1.01,currency:'USD',date:'2026-10-13',reference:'odd',at:'',by:'',byId:''},
      {id:'s-rev',kind:'receipt',receiptId:'r-cr',amount:5.0,currency:'USD',date:'2026-10-13',reference:'r',at:'',by:'',byId:'',reversed:{at:'',by:'',byId:'',reason:'冲回'}},
      {id:'s-nc',kind:'noncash',receiptId:'r-cr',amount:5.0,currency:'USD',date:'2026-10-13',reference:'n',at:'',by:'',byId:''},
     ],
    }],
   },
  }] as any;
  let intMsgCr='';
  try{assertOrderFundingIntegrity(s);}catch(err:any){intMsgCr=err.message;}
  expect(intMsgCr).toBe('存在到账的归属与核销合计超出到账金额，不能重复计入，请核对资金归属记录');
  expect(intMsgCr).not.toContain('98,999');
  let crAssignMsg='';
  try{applyOrderFundingCommand(s,{type:'funding.assign',payload:{receiptId:'r-cr',customerId:'c',orderId:null,amount:0.02,note:'核验追偿脱敏'}},f.context);}catch(err:any){crAssignMsg=err.message;}
  expect(crAssignMsg).toBe('此到账可用金额不足，归属与核销合计超出到账金额，请核对资金归属记录');
  expect(crAssignMsg).not.toContain('98,999');
  expect(crAssignMsg).not.toContain('902.03');
  const crIdx=createOrderFundingIndex(s);
  expect(orderFundingNonCustomerReceiptLimit(s,'r-cr')).toBe(0);
  expect(orderFundingNonCustomerReceiptLimit(s,'r-cr',crIdx)).toBe(0);
  expect(()=>customerReceiptUnappliedMinor(s,'r-cr','c',false)).toThrow('不一致');
  expect(()=>customerReceiptUnappliedMinor(s,'r-cr','c',false,crIdx)).toThrow('不一致');

  // 3. 追偿 1 分奇数尾精度边界（不依赖错误文案回显金额）：借 L/C 非证预算精确验证 0.01 放行、0.02 拦截，
  //    且当单笔水单内追偿多出 0.01 时剩余严格为 0（若 claimRecoveryReceiptUsedMinorBig 退回 Number 必丢 1 分误放行）
  const lcState=setup().state;
  lcState.orders=[
   {id:'o-lc',code:'O-LC',customerId:'c',currency:'USD',amount:1000,governance:{contract:{paymentMethod:'LC',depositPercent:0}}},
   {id:'o-other',code:'O-OTHER',customerId:'c',currency:'USD',amount:100,governance:{contract:{paymentMethod:'TT',depositPercent:0}}},
  ] as any;
  const bigLcReceipts=Array.from({length:99},(_,i)=>({
   id:`r-cr-big-${i}`,code:`RCB${i}`,payer:'客户',currency:'USD',amount:maxAllowed,remaining:maxAllowed,
   state:'unmatched' as const,date:'2026-10-13',ref:`rcb${i}`,
  }));
  const crBase={id:'r-cr-base',code:'RC-BASE',payer:'工厂',currency:'USD',amount:100,remaining:100,state:'unmatched' as const,date:'2026-10-13',ref:'rcbase'};
  const crTail={id:'r-cr-tail',code:'RC-TAIL',payer:'客户',currency:'USD',amount:1.01,remaining:1.01,state:'unmatched' as const,date:'2026-10-13',ref:'rctail'};
  lcState.receipts=[...bigLcReceipts,crBase,crTail];
  const invOther={id:'inv-other',code:'IO',orderId:'o-other',order:'O-OTHER',customer:'客户',due:'2026-12-01',amount:1.01,open:1.01,currency:'USD'};
  lcState.invoices=[invOther];
  lcState.letterOfCredits=[{
   id:'lc-cr',lcNo:'LC-CR-01',customerId:'c',orderIds:['o-lc'],currency:'USD',amount:1000,tolerancePct:0,
   expiryDate:'2027-01-01',latestShipmentDate:'2026-12-01',issuingBank:'Bank',advisingBank:'Bank',
   fileIds:[],cancelled:false,history:[],createdAt:'2026-10-01T00:00:00Z',actor:'单证',
   presentations:[{
    id:'p-cr',no:1,shipmentId:'s1',shipmentCode:'S1',shipmentDate:'2026-10-10',presentedAt:'2026-10-11',deadline:'2026-11-01',
    amount:101,documents:'CI',autoDiscrepancies:[],discrepancies:'',result:'honoured',honouredAmount:101,
    receiptIds:[...bigLcReceipts.map(r=>r.id),crBase.id,crTail.id],history:[],createdAt:'2026-10-11T00:00:00Z',actor:'单证',
   }],
  } as any];
  // maxNonLc = 99*maxAllowed + 100.00 + 1.01 - 101.00 = 98,999,999,999,901.01（奇数分且 > MAX_SAFE_INTEGER）
  // 追偿仅在 r-cr-base 上累计 99*maxAllowed + 0.01 -> totalNonLc === maxNonLc -> 剩余严格为 0
  lcState.platform.claims=[{
   id:'cl-cr-odd',coordination:{recoveries:[{id:'rec-odd',settlements:[
    ...Array.from({length:99},(_,i)=>({id:`sr-odd-${i}`,kind:'receipt',receiptId:crBase.id,amount:maxAllowed,currency:'USD',date:'2026-10-13',reference:'x',at:'',by:'',byId:''})),
    {id:'sr-odd-tail',kind:'receipt',receiptId:crBase.id,amount:0.01,currency:'USD',date:'2026-10-13',reference:'odd',at:'',by:'',byId:''},
   ]}]},
  }] as any;
  const crOddIdx=createOrderFundingIndex(lcState);
  expect(orderFundingReconciliationLimit(lcState,crTail.id,'inv-other')).toBe(0);
  expect(orderFundingReconciliationLimit(lcState,crTail.id,'inv-other',crOddIdx)).toBe(0);
  expect(lcReceiptReconciliationProblem(lcState,crTail.id,invOther,1)).toMatch(/不得侵占信用证承付额度/);
  expect(lcReceiptReconciliationProblem(lcState,crTail.id,invOther,1,crOddIdx)).toMatch(/不得侵占信用证承付额度/);
  expect(()=>applyOrderFundingCommand(lcState,{type:'funding.assign',payload:{receiptId:crTail.id,customerId:'c',orderId:'o-other',amount:0.01,note:'追偿奇数尾应拦截'}},f.context)).toThrow('不得侵占信用证承付额度');
  // 去掉 0.01 追偿尾数后剩余严格为 0.01：0.01 放行、0.02 拦截
  lcState.platform.claims=[{
   id:'cl-cr-even',coordination:{recoveries:[{id:'rec-even',settlements:Array.from({length:99},(_,i)=>({id:`sr-ev-${i}`,kind:'receipt',receiptId:crBase.id,amount:maxAllowed,currency:'USD',date:'2026-10-13',reference:'x',at:'',by:'',byId:''}))}]},
  }] as any;
  const crEvenIdx=createOrderFundingIndex(lcState);
  expect(orderFundingReconciliationLimit(lcState,crTail.id,'inv-other')).toBe(0.01);
  expect(orderFundingReconciliationLimit(lcState,crTail.id,'inv-other',crEvenIdx)).toBe(0.01);
  expect(lcReceiptReconciliationProblem(lcState,crTail.id,invOther,1)).toBeNull();
  expect(lcReceiptReconciliationProblem(lcState,crTail.id,invOther,1,crEvenIdx)).toBeNull();
  expect(lcReceiptReconciliationProblem(lcState,crTail.id,invOther,2)).toMatch(/不得侵占信用证承付额度/);
  expect(lcReceiptReconciliationProblem(lcState,crTail.id,invOther,2,crEvenIdx)).toMatch(/不得侵占信用证承付额度/);
  expect(()=>applyOrderFundingCommand(lcState,{type:'funding.assign',payload:{receiptId:crTail.id,customerId:'c',orderId:'o-other',amount:0.02,note:'超1分拦截'}},f.context)).toThrow('不得侵占信用证承付额度');
  // 将 99 笔追偿分散至各 999,999,999,999 的 bigLcReceipts（满足单笔水单不超额），验证 funding.assign 端到端 0.01 放行、0.02 拦截
  lcState.platform.claims=[{
   id:'cl-cr-dist',coordination:{recoveries:[{id:'rec-dist',settlements:bigLcReceipts.map((r,i)=>({id:`sr-d-${i}`,kind:'receipt',receiptId:r.id,amount:maxAllowed,currency:'USD',date:'2026-10-13',reference:'x',at:'',by:'',byId:''}))}]},
  }] as any;
  expect(()=>applyOrderFundingCommand(lcState,{type:'funding.assign',payload:{receiptId:crTail.id,customerId:'c',orderId:'o-other',amount:0.02,note:'分散超1分拦截'}},f.context)).toThrow('不得侵占信用证承付额度');
  expect(()=>applyOrderFundingCommand(lcState,{type:'funding.assign',payload:{receiptId:crTail.id,customerId:'c',orderId:'o-other',amount:0.01,note:'恰用1分放行'}},f.context)).not.toThrow();
 });

 it('Wave 100 Track A: preserves 1-cent odd tail beyond MAX_SAFE_INTEGER in L/C non-LC budget and usage (indexed & non-indexed)',()=>{
  const f=setup(),s=f.state;
  const maxAllowed=999_999_999_999; // 999,999,999,999.00
  // 99 * 999,999,999,999.00 + 100.00 + 1.01 - 101.00 = 98,999,999,999,901.01 (9,899,999,999,990,101 minor，奇数且 > MAX_SAFE_INTEGER)
  // 若以 IEEE 754 number 累加（ULP=2），最低位 1 分会被抹掉，导致剩余 0.01 可用非证空间被误判为 0 或 0.02！
  const usedOrders=Array.from({length:99},(_,i)=>({
   id:`o-used-${i}`,code:`O-USED-${i}`,customerId:'c',currency:'USD',amount:maxAllowed,
   governance:{contract:{paymentMethod:'TT',depositPercent:0}},
  })) as any[];
  s.orders=[
   {id:'o-lc',code:'O-LC',customerId:'c',currency:'USD',amount:1000,governance:{contract:{paymentMethod:'LC',depositPercent:0}}},
   ...usedOrders,
   {id:'o-other',code:'O-OTHER',customerId:'c',currency:'USD',amount:100,governance:{contract:{paymentMethod:'TT',depositPercent:0}}},
  ] as any;
  const bigReceipts=Array.from({length:99},(_,i)=>({
   id:`r-lc-big-${i}`,code:`RLB${i}`,payer:'客户',currency:'USD',amount:maxAllowed,remaining:maxAllowed,
   state:'unmatched' as const,date:'2026-10-13',ref:`rlb${i}`,
  }));
  const lcReceipt={id:'r-lc-base',code:'RLC-BASE',payer:'客户',currency:'USD',amount:100,remaining:100,state:'unmatched' as const,date:'2026-10-13',ref:'base'};
  const tailReceipt={id:'r-lc-tail',code:'RLC-TAIL',payer:'客户',currency:'USD',amount:1.01,remaining:1.01,state:'unmatched' as const,date:'2026-10-13',ref:'tail'};
  s.receipts=[...bigReceipts,lcReceipt,tailReceipt];
  const invOther={id:'inv-other',code:'IO',orderId:'o-other',order:'O-OTHER',customer:'客户',due:'2026-12-01',amount:1.01,open:1.01,currency:'USD'};
  s.invoices=[invOther];
  s.orderFunding={
   assignments:bigReceipts.map((r,i)=>({
    id:`a-lc-big-${i}`,receiptId:r.id,customerId:'c',orderId:`o-used-${i}`,amount:maxAllowed,currency:'USD',
    note:'n',state:'active' as const,createdAt:'',updatedAt:'',actor:'财务',history:[],
   })),
  };
  s.letterOfCredits=[{
   id:'lc-big',lcNo:'LC-BIG-01',customerId:'c',orderIds:['o-lc'],currency:'USD',amount:1000,tolerancePct:0,
   expiryDate:'2027-01-01',latestShipmentDate:'2026-12-01',issuingBank:'Bank',advisingBank:'Bank',
   fileIds:[],cancelled:false,history:[],createdAt:'2026-10-01T00:00:00Z',actor:'单证',
   presentations:[{
    id:'p-big',no:1,shipmentId:'s1',shipmentCode:'S1',shipmentDate:'2026-10-10',presentedAt:'2026-10-11',deadline:'2026-11-01',
    amount:101,documents:'CI',autoDiscrepancies:[],discrepancies:'',result:'honoured',honouredAmount:101,
    receiptIds:[...bigReceipts.map(r=>r.id),lcReceipt.id,tailReceipt.id],history:[],createdAt:'2026-10-11T00:00:00Z',actor:'单证',
   }],
  } as any];

  const idx=createOrderFundingIndex(s);
  expect(orderFundingReconciliationLimit(s,'r-lc-tail','inv-other')).toBe(0.01);
  expect(orderFundingReconciliationLimit(s,'r-lc-tail','inv-other',idx)).toBe(0.01);
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,1)).toBeNull();
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,1,idx)).toBeNull();
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,2)).toMatch(/不得侵占信用证承付额度/);
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,2,idx)).toMatch(/不得侵占信用证承付额度/);

  expect(()=>applyOrderFundingCommand(s,{type:'funding.assign',payload:{receiptId:'r-lc-tail',customerId:'c',orderId:'o-other',amount:0.02,note:'超1分'}},f.context)).toThrow('不得侵占信用证承付额度');
  applyOrderFundingCommand(s,{type:'funding.assign',payload:{receiptId:'r-lc-tail',customerId:'c',orderId:'o-other',amount:0.01,note:'恰用1分'}},f.context);
  const idxAfter=createOrderFundingIndex(s);
  expect(orderFundingReconciliationLimit(s,'r-lc-tail','inv-other')).toBe(0.01);
  expect(orderFundingReconciliationLimit(s,'r-lc-tail','inv-other',idxAfter)).toBe(0.01);
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,2)).toMatch(/不得侵占信用证承付额度/);
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,2,idxAfter)).toMatch(/不得侵占信用证承付额度/);

  // 退税/追偿在 lcReceiptNonLcUsage 内部叠加亦须保持 BigInt 奇数分精度（non-indexed 与 indexed 一致）
  s.orderFunding={assignments:[]};
  const taxCtx:MistContext={...f.context,can:scope=>scope==='sensitive:tax_base'};
  s.exportRebate={
   claims:[{
    id:'rc-lc-big',
    receipts:[
     ...bigReceipts.map(r=>({receiptId:r.id,amount:maxAllowed})),
     {receiptId:lcReceipt.id,amount:1.01},
    ],
   }],
  } as any;
  // totalNonLc = 99*maxAllowed + 1.01 = maxNonLc + 1.00 -> 已越界，剩余空间严格为 0
  const rbIdx=createOrderFundingIndex(s);
  expect(orderFundingReconciliationLimit(s,'r-lc-tail','inv-other')).toBe(0);
  expect(orderFundingReconciliationLimit(s,'r-lc-tail','inv-other',rbIdx)).toBe(0);
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,1)).toMatch(/不得侵占信用证承付额度/);
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,1,rbIdx)).toMatch(/不得侵占信用证承付额度/);
  // 去掉退税尾数 1.01 改用 1.00 的 99 个大额退税项，验证 99*maxAllowed 下精确剩 0.01
  s.exportRebate={claims:[{id:'rc-lc-big',receipts:bigReceipts.map(r=>({receiptId:r.id,amount:maxAllowed}))}]} as any;
  const rbIdxExact=createOrderFundingIndex(s);
  expect(orderFundingReconciliationLimit(s,'r-lc-tail','inv-other')).toBe(0.01);
  expect(orderFundingReconciliationLimit(s,'r-lc-tail','inv-other',rbIdxExact)).toBe(0.01);
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,1)).toBeNull();
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,1,rbIdxExact)).toBeNull();
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,2)).toMatch(/不得侵占信用证承付额度/);
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,2,rbIdxExact)).toMatch(/不得侵占信用证承付额度/);
  expect(()=>applyOrderFundingCommand(s,{type:'funding.assign',payload:{receiptId:'r-lc-tail',customerId:'c',orderId:'o-other',amount:0.02,note:'退税场景超1分'}},taxCtx)).toThrow('不得侵占信用证承付额度');

  // 单笔到账内退税累加本身超 MAX_SAFE_INTEGER 且含奇数分 .01：
  // 设 maxNonLc = 99*maxAllowed + 0.01，totalNonLc = 99*maxAllowed + 0.01 -> 剩余严格为 0，必拒绝 1 分！
  // 若退回 number 累加（ULP=2），totalNonLc 的最低位 1 分会被抹掉，产生假阳性放行。
  s.exportRebate={claims:[{id:'rc-lc-sgl',receipts:[...Array.from({length:99},()=>({receiptId:lcReceipt.id,amount:maxAllowed})),{receiptId:lcReceipt.id,amount:0.01}]}]} as any;
  const sglIdx=createOrderFundingIndex(s);
  expect(orderFundingReconciliationLimit(s,'r-lc-tail','inv-other')).toBe(0);
  expect(orderFundingReconciliationLimit(s,'r-lc-tail','inv-other',sglIdx)).toBe(0);
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,1)).toMatch(/不得侵占信用证承付额度/);
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,1,sglIdx)).toMatch(/不得侵占信用证承付额度/);
  // 再验证单笔到账内追偿累加超 MAX_SAFE_INTEGER 且含奇数分 .01，精准剩 0 拒绝 1 分；去掉 .01 后精准放行 1 分、拒绝 2 分
  s.exportRebate=undefined;
  s.platform.claims=[{id:'cl-lc-sgl',coordination:{recoveries:[{id:'rec-lc-sgl',settlements:[...Array.from({length:99},(_,i)=>({id:`sr-${i}`,kind:'receipt',receiptId:lcReceipt.id,amount:maxAllowed,currency:'USD',date:'2026-10-13',reference:'x',at:'',by:'',byId:''})),{id:'sr-odd',kind:'receipt',receiptId:lcReceipt.id,amount:0.01,currency:'USD',date:'2026-10-13',reference:'odd',at:'',by:'',byId:''}]}]}} as any];
  const crLcIdx=createOrderFundingIndex(s);
  expect(orderFundingReconciliationLimit(s,'r-lc-tail','inv-other')).toBe(0);
  expect(orderFundingReconciliationLimit(s,'r-lc-tail','inv-other',crLcIdx)).toBe(0);
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,1)).toMatch(/不得侵占信用证承付额度/);
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,1,crLcIdx)).toMatch(/不得侵占信用证承付额度/);
  s.platform.claims=[{id:'cl-lc-sgl',coordination:{recoveries:[{id:'rec-lc-sgl',settlements:Array.from({length:99},(_,i)=>({id:`sr-${i}`,kind:'receipt',receiptId:lcReceipt.id,amount:maxAllowed,currency:'USD',date:'2026-10-13',reference:'x',at:'',by:'',byId:''}))}]}} as any];
  const crLcIdxExact=createOrderFundingIndex(s);
  expect(orderFundingReconciliationLimit(s,'r-lc-tail','inv-other')).toBe(0.01);
  expect(orderFundingReconciliationLimit(s,'r-lc-tail','inv-other',crLcIdxExact)).toBe(0.01);
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,1)).toBeNull();
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,1,crLcIdxExact)).toBeNull();
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,2)).toMatch(/不得侵占信用证承付额度/);
  expect(lcReceiptReconciliationProblem(s,'r-lc-tail',invOther,2,crLcIdxExact)).toMatch(/不得侵占信用证承付额度/);
 });

 it('Wave 100 Track A (R2): rejects negative, fractional, NaN, and Infinity receiptCents in lcReceiptReconciliationProblem with VALIDATION',()=>{
  const f=setup(),s=f.state;
  s.orders=[
   {id:'o-lc',code:'O-LC',customerId:'c',currency:'USD',amount:100,governance:{contract:{paymentMethod:'LC',depositPercent:0}}},
   {id:'o-other',code:'O-OTHER',customerId:'c',currency:'USD',amount:100,governance:{contract:{paymentMethod:'TT',depositPercent:0}}},
  ] as any;
  s.receipts=[{id:'r-lc',code:'R-LC',payer:'客户',currency:'USD',amount:100,remaining:100,state:'unmatched' as const,date:'2026-10-13',ref:'lc'}];
  const invOther={id:'inv-other',code:'IO',orderId:'o-other',order:'O-OTHER',customer:'客户',due:'2026-12-01',amount:100,open:100,currency:'USD'};
  s.invoices=[invOther];
  s.letterOfCredits=[{
   id:'lc-1',lcNo:'LC-01',customerId:'c',orderIds:['o-lc'],currency:'USD',amount:100,tolerancePct:0,
   expiryDate:'2027-01-01',latestShipmentDate:'2026-12-01',issuingBank:'Bank',advisingBank:'Bank',
   fileIds:[],cancelled:false,history:[],createdAt:'2026-10-01T00:00:00Z',actor:'单证',
   presentations:[{
    id:'p-1',no:1,shipmentId:'s1',shipmentCode:'S1',shipmentDate:'2026-10-10',presentedAt:'2026-10-11',deadline:'2026-11-01',
    amount:100,documents:'CI',autoDiscrepancies:[],discrepancies:'',result:'honoured',honouredAmount:100,
    receiptIds:['r-lc'],history:[],createdAt:'2026-10-11T00:00:00Z',actor:'单证',
   }],
  } as any];
  for(const bad of [-100, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]){
   expect(()=>lcReceiptReconciliationProblem(s,'r-lc',invOther,bad)).toThrow(expect.objectContaining({code:'VALIDATION',message:'核销金额须为非负整数分'}));
  }
 });

 it('applyOrderFundingCommand 直接入口拒绝 undefined/null/数组/字符串及非法 type/payload 且零状态变更', () => {
  const f = setup();
  delete (f.state as any).orderFunding;
  const before = structuredClone(f.state);
  const badInputs: unknown[] = [
   undefined,
   null,
   [],
   'bad',
   { type: 123, payload: {} },
   { type: 'funding.assign', payload: undefined },
   { type: 'funding.assign', payload: null },
   { type: 'funding.assign', payload: [] },
   { type: 'funding.assign', payload: 'bad' },
  ];
  for (const input of badInputs) {
   let caught: unknown;
   try {
    applyOrderFundingCommand(f.state, input as any, f.context);
   } catch (err) {
    caught = err;
   }
   expect(caught).toBeInstanceOf(MistCommandError);
   expect(caught).not.toBeInstanceOf(TypeError);
   expect((caught as MistCommandError).code).toBe('VALIDATION');
   expect((caught as MistCommandError).message).toBe('操作格式无效');
   expect(f.state).toEqual(before);
   expect('orderFunding' in f.state).toBe(false);
  }
 });

 it('W158 P1-3/P1-5: rejects blank actorId and hides lcNo/presentation no in LC funding errors', () => {
  const f = setup();
  for (const actorId of [undefined, '', '   ']) {
   expect(() => applyOrderFundingCommand(f.state, { type: 'funding.assign', payload: { receiptId: 'r', customerId: 'c', orderId: 'o', amount: 1, note: '依据' } }, { ...f.context, actorId })).toThrow(
    expect.objectContaining({ code: 'FORBIDDEN', message: '资金归属需要真实操作账号' }),
   );
  }
  f.state.customers.push({ id: 'c-other', name: 'Other Corp', code: 'OC', country: '', city: '', industry: '', owner: '', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' });
  f.state.letterOfCredits = [{
   id: 'lc-sec', code: 'LC-2026-9999', lcNo: 'SECRET-LC-999', customerId: 'c', customer: '客户', orderIds: ['o'],
   issuingBank: 'Bank', advisingBank: '', confirmed: false, availableBy: 'sight', usanceDays: 0, currency: 'USD', amount: 50, tolerancePct: 0,
   issueDate: '2026-10-01', latestShipmentDate: '2026-10-20', expiryDate: '2026-11-01', expiryPlace: '', presentationDays: 21,
   partialShipment: true, transhipment: true, documentsRequired: '', note: '', fileIds: [], amendments: [], createdAt: '', actor: '',
   presentations: [{
    id: 'p-sec', no: 7, shipmentId: 's1', shipmentCode: 'S1', shipmentDate: '2026-10-10', presentedAt: '2026-10-11', deadline: '2026-11-01',
    amount: 50, documents: 'CI', autoDiscrepancies: [], discrepancies: '', result: 'honoured', honouredAmount: 50,
    receiptIds: ['r'], history: [], createdAt: '', actor: '',
   }],
  } as any];
  let assignCustMsg = '';
  try {
   applyOrderFundingCommand(f.state, { type: 'funding.assign', payload: { receiptId: 'r', customerId: 'c-other', orderId: null, amount: 10, note: '跨客' } }, f.context);
  } catch (err: any) { assignCustMsg = err.message; }
  expect(assignCustMsg).toBe('该到账已关联信用证交单，不能归属给其他客户');
  expect(assignCustMsg).not.toContain('SECRET-LC-999');
  expect(assignCustMsg).not.toContain('7');

  let assignOrderMsg = '';
  try {
   applyOrderFundingCommand(f.state, { type: 'funding.assign', payload: { receiptId: 'r', customerId: 'c', orderId: 'other', amount: 10, note: '非本证' } }, f.context);
  } catch (err: any) { assignOrderMsg = err.message; }
  expect(assignOrderMsg).toBe('该到账已关联信用证交单，归属非本信用证订单金额不得侵占信用证承付额度');
  expect(assignOrderMsg).not.toContain('SECRET-LC-999');
  expect(assignOrderMsg).not.toContain('7');

  const invOther = { orderId: 'other', customerId: 'c' };
  const reconMsg = lcReceiptReconciliationProblem(f.state, 'r', invOther, 1000) || '';
  expect(reconMsg).toBe('该到账已关联信用证交单，核销非本信用证应收金额不得侵占信用证承付额度');
  expect(reconMsg).not.toContain('SECRET-LC-999');
  expect(reconMsg).not.toContain('7');
 });

 it('W167: redacts net-cap error only on own-order anomalies (no shared-receipt reverse oracle) and preserves BigInt precision in advanceBalances', () => {
  const f = setup();
  const s = f.state;
  s.customers.push({ id: 'c-other', name: 'Other Corp', code: 'OC', country: '', city: '', industry: '', owner: '', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' });
  s.receipts = [
   { id: 'r-shared', code: 'R-SHARED', payer: '代付', currency: 'USD', amount: 100, remaining: 100, state: 'unmatched', date: '2026-10-13', ref: 'sh' },
   { id: 'r-own', code: 'R-OWN', payer: '客户', currency: 'USD', amount: 100, remaining: 100, state: 'unmatched', date: '2026-10-13', ref: 'own' },
  ];
  s.invoices = [{ id: 'inv-o', code: 'IO', orderId: 'o', order: 'O', customer: '客户', due: '2026-12-01', amount: 100, open: 80, currency: 'USD', financeStatus: 'confirmed', writeoffs: [{ id: 'w1', kind: 'correction', amount: 20, currency: 'USD', reason: '红冲', at: f.context.now, actor: '财务' }] } as any];
  // 1) Order netCap = 80; r-shared also serves c-other, which MUST NOT alter targetOrder's net-cap message (no reverse oracle)
  s.orderFunding = {
   assignments: [
    { id: 'a-other', receiptId: 'r-shared', customerId: 'c-other', orderId: null, amount: 23.45, currency: 'USD', note: '他客', state: 'active', createdAt: '', updatedAt: '', actor: '财务', history: [] },
    { id: 'a-own', receiptId: 'r-shared', customerId: 'c', orderId: 'o', amount: 70, currency: 'USD', note: '本客', state: 'active', createdAt: '', updatedAt: '', actor: '财务', history: [] },
   ],
  };
  let sharedNetCapMsg = '';
  try {
   applyOrderFundingCommand(s, { type: 'funding.assign', payload: { receiptId: 'r-own', customerId: 'c', orderId: 'o', amount: 15, note: '超净上限' } }, f.context);
  } catch (err: any) { sharedNetCapMsg = err.message; }
  expect(sharedNetCapMsg).toContain('有效可收净上限为 80.00 USD');
  expect(sharedNetCapMsg).not.toContain('23.45');

  // 2) Own-order anomaly (unauthorized rebate receipt directly touching targetOrder) MUST redact amounts
  const sReb = structuredClone(s);
  sReb.orderFunding!.assignments = [{ id: 'a-reb', receiptId: 'r-shared', customerId: 'c', orderId: 'o', amount: 70, currency: 'USD', note: '本客', state: 'active', createdAt: '', updatedAt: '', actor: '财务', history: [] }];
  sReb.exportRebate = { rates: [], claims: [{ id: 'rc-1', receipts: [{ receiptId: 'r-shared', amount: 5 }] }] } as any;
  let anomalyMsg = '';
  try {
   applyOrderFundingCommand(sReb, { type: 'funding.assign', payload: { receiptId: 'r-own', customerId: 'c', orderId: 'o', amount: 15, note: '超净上限' } }, { ...f.context, can: () => false });
  } catch (err: any) { anomalyMsg = err.message; }
  expect(anomalyMsg).toBe('订单 O 当前剩余可归属空间不足，请缩减归属金额或改登为客户余额');
  expect(anomalyMsg).not.toContain('80.00');
  expect(anomalyMsg).not.toContain('85.00');

  // 2b) Own-order anomaly (missing / partial-only receipt touching targetOrder) MUST redact amounts
  const sPartial = structuredClone(s);
  sPartial.receipts = [{ id: 'r-own', code: 'R-OWN', payer: '客户', currency: 'USD', amount: 100, remaining: 100, state: 'unmatched', date: '2026-10-13', ref: 'own' }];
  sPartial.partialReceipts = [{ id: 'r-shared', code: 'R-SHARED', date: '2026-10-13', payer: '代付', currency: 'USD', visibleAllocatedAmount: 70, hiddenCount: 1 }];
  sPartial.orderFunding!.assignments = [{ id: 'a-p', receiptId: 'r-shared', customerId: 'c', orderId: 'o', amount: 70, currency: 'USD', note: '本客', state: 'active', createdAt: '', updatedAt: '', actor: '财务', history: [] }];
  let partialMsg = '';
  try {
   applyOrderFundingCommand(sPartial, { type: 'funding.assign', payload: { receiptId: 'r-own', customerId: 'c', orderId: 'o', amount: 15, note: '超净上限' } }, f.context);
  } catch (err: any) { partialMsg = err.message; }
  expect(partialMsg).toBe('订单 O 当前剩余可归属空间不足，请缩减归属金额或改登为客户余额');
  expect(partialMsg).not.toContain('80.00');
  expect(partialMsg).not.toContain('85.00');

  // 2c) Single-customer order without restricted receipts keeps detailed netCap message
  s.orderFunding.assignments = s.orderFunding.assignments.filter(a => a.id !== 'a-other');
  expect(() => applyOrderFundingCommand(s, { type: 'funding.assign', payload: { receiptId: 'r-own', customerId: 'c', orderId: 'o', amount: 15, note: '超净上限' } }, f.context)).toThrow('有效可收净上限为 80.00 USD');

  // 3) advanceBalances appliedByPair accumulates with BigInt without losing 1-cent odd tail beyond MAX_SAFE_INTEGER
  const maxAllowed = 999_999_999_999;
  const sBig = setup().state;
  sBig.orders = [{ id: 'o-b', code: 'O-B', customerId: 'c', currency: 'USD', amount: maxAllowed, governance: { contract: { paymentMethod: 'TT', depositPercent: 0 } } } as any];
  sBig.receipts = [{ id: 'r-b', code: 'R-B', payer: '客户', currency: 'USD', amount: maxAllowed, remaining: maxAllowed, state: 'unmatched', date: '2026-10-13', ref: 'rb' }];
  sBig.invoices = [{ id: 'inv-b', code: 'IB', orderId: 'o-b', order: 'O-B', customer: '客户', due: '2026-12-01', amount: maxAllowed, open: maxAllowed, currency: 'USD', financeStatus: 'confirmed' }];
  sBig.orderFunding = { assignments: [{ id: 'ab', receiptId: 'r-b', customerId: 'c', orderId: 'o-b', amount: maxAllowed, currency: 'USD', note: 'n', state: 'active', createdAt: '', updatedAt: '', actor: '财务', history: [] }] };
  sBig.allocations = [
   ...Array.from({ length: 99 }, (_, i) => ({ id: `al-${i}`, receiptId: 'r-b', invoiceId: 'inv-b', amount: maxAllowed, currency: 'USD', createdAt: '', actor: '财务' })),
   { id: 'al-odd', receiptId: 'r-b', invoiceId: 'inv-b', amount: 0.01, currency: 'USD', createdAt: '', actor: '财务' },
  ];
  expect(advanceBalances(sBig)).toEqual([]);

  // 4) advanceBalances handles netCap > MAX_SAFE_INTEGER cleanly without false trapped hint, and throws if covered exceeds MAX_SAFE_INTEGER
  const sOv = setup().state;
  sOv.orders = [{ id: 'o-ov', code: 'O-OV', customerId: 'c', currency: 'USD', amount: maxAllowed, governance: { contract: { paymentMethod: 'TT', depositPercent: 0 } } } as any];
  sOv.receipts = [{ id: 'r-ov', code: 'R-OV', payer: '客户', currency: 'USD', amount: maxAllowed, remaining: maxAllowed, state: 'unmatched', date: '2026-10-13', ref: 'ro' }];
  sOv.invoices = Array.from({ length: 100 }, (_, i) => ({ id: `inv-ov-${i}`, code: `IOV${i}`, orderId: 'o-ov', order: 'O-OV', customer: '客户', due: '2026-12-01', amount: maxAllowed, open: maxAllowed, currency: 'USD', financeStatus: 'confirmed' as const }));
  sOv.orderFunding = { assignments: [{ id: 'a-ov', receiptId: 'r-ov', customerId: 'c', orderId: 'o-ov', amount: 100, currency: 'USD', note: 'n', state: 'active', createdAt: '', updatedAt: '', actor: '财务', history: [] }] };
  expect(advanceBalances(sOv)).toEqual([
   { assignmentId: 'a-ov', receiptId: 'r-ov', receiptCode: 'R-OV', customerId: 'c', orderId: 'o-ov', currency: 'USD', earmarked: 100, applied: 0, remaining: 100 },
  ]);
  sOv.allocations = Array.from({ length: 100 }, (_, i) => ({ id: `al-ov-${i}`, receiptId: 'r-ov', invoiceId: `inv-ov-${i}`, amount: maxAllowed, currency: 'USD', createdAt: '', actor: '财务' }));
  expect(advanceBalances(sOv)).toEqual([]);
  sOv.receipts.push({ id: 'r-ov-2', code: 'R-OV-2', payer: '客户', currency: 'USD', amount: maxAllowed, remaining: maxAllowed, state: 'unmatched', date: '2026-10-13', ref: 'ro2' });
  sOv.allocations = Array.from({ length: 100 }, (_, i) => ({ id: `al-ov2-${i}`, receiptId: 'r-ov-2', invoiceId: `inv-ov-${i}`, amount: maxAllowed, currency: 'USD', createdAt: '', actor: '财务' }));
  expect(() => advanceBalances(sOv)).toThrow(/超出支持范围/);
 });
});
