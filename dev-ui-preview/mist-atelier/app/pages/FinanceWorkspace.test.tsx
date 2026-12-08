// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {it,expect,vi,beforeEach,afterEach} from 'vitest';
import {getByText,queryByText} from '@testing-library/dom';
import {MistRoot} from '../../../../components/mist';
const store=vi.hoisted(()=>({value:null as any}));
vi.mock('../runtime/workspace',()=>({useMistWorkspace:()=>store.value}));
import {FinanceEntrances,financeArea,financeCurrencyTotals,financeCustomerReceivables,financeRecords,type FinanceArea} from './FinanceWorkspace';
import {createMistState} from '../../../../server/src/shared/mistWorkspace';
import {payableSources} from '../../../../server/src/shared/mistPayables';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
const empty=()=>createMistState({id:()=>'',actorName:'测试',now:'2026-10-14T00:00:00Z'},'empty');
it('combines order, development, sample and opening receivables by customer ID and currency', () => {
  const s=empty();
  s.customers=[{id:'c1',name:'客户新名'},{id:'c2',name:'客户新名'}] as any;
  s.orders=[{id:'o',customerId:'c1'}] as any;
  s.devs=[{id:'d',customerId:'c1'}] as any;
  const base={orderId:'',customer:'客户旧名',currency:'USD',amount:12,open:12};
  s.invoices=[
    {...base,id:'order',orderId:'o'}, {...base,id:'dev',devId:'d'},
    {...base,id:'sample',sampleRequestId:'sr',customerId:'c1'}, {...base,id:'opening',opening:{},customerId:'c1'},
    {...base,id:'other',opening:{},customerId:'c2'}, {...base,id:'eur',customerId:'c1',currency:'EUR'},
    {...base,id:'unknown1'}, {...base,id:'unknown2'}, {...base,id:'notposted',customerId:'c1',financeStatus:'pending'},
  ] as any;
  const rows=financeCustomerReceivables(s);
  expect(rows.find(r=>r.customerId==='c1'&&r.currency==='USD')).toMatchObject({name:'客户新名',amount:48,invoices:4});
  expect(rows.find(r=>r.customerId==='c2')).toMatchObject({amount:12,invoices:1});
  expect(rows.find(r=>r.currency==='EUR')).toMatchObject({amount:12,invoices:1});
  expect(rows.filter(r=>!r.customerId)).toHaveLength(2);
});
it('groups original currencies in cents without FX conversion or floating-point tails',()=>{expect(financeCurrencyTotals([{currency:'USD',amount:0.1},{currency:'EUR',amount:200},{currency:'USD',amount:0.2}])).toEqual([{currency:'EUR',amount:200},{currency:'USD',amount:0.3}]);});
it('maps legacy overdue and funding deep links to receivables',()=>{for(const section of [undefined,'open','overdue:fabric','funding:order'])expect(financeArea(section)).toBe('receivables');expect(financeArea('accounts')).toBe('accounts');});
it('uses exact customer identities, separate currencies and only active open invoices',()=>{const s=empty();s.orders=[{id:'o1',customerId:'c1'},{id:'o2',customerId:'c2'}] as any;s.invoices=[{id:'a',orderId:'o1',customer:'同名客户',currency:'EUR',amount:100,open:10},{id:'b',orderId:'o1',customer:'同名客户',currency:'USD',amount:100,open:20},{id:'c',orderId:'o2',customer:'同名客户',currency:'EUR',amount:100,open:30},{id:'void',orderId:'o1',customer:'同名客户',currency:'EUR',amount:100,open:100,voidedAt:'2026-10-01'},{id:'closed',orderId:'o1',customer:'同名客户',currency:'EUR',amount:100,open:0}] as any;expect(financeCustomerReceivables(s).map(({customerId,currency,amount})=>({customerId,currency,amount}))).toEqual([{customerId:'c1',currency:'EUR',amount:10},{customerId:'c1',currency:'USD',amount:20},{customerId:'c2',currency:'EUR',amount:30}]);});
it('keeps original receipt and payment facts, directions and chronological order',()=>{const s=empty();s.receipts=[{id:'r',code:'R',date:'2026-10-01',payer:'客户',amount:50,remaining:30,currency:'EUR',ref:'bank-r',state:'unmatched'}];s.payments=[{id:'p',code:'P',date:'2026-10-02',payee:'供应商',amount:20,currency:'USD',ref:'bank-p'}];const before=JSON.stringify(s),rows=financeRecords(s);expect(rows.map(r=>[r.id,r.direction,r.amount,r.currency])).toEqual([['p','payment',20,'USD'],['r','receipt',50,'EUR']]);expect(rows[1].receipt).toBe(s.receipts[0]);expect(JSON.stringify(s)).toBe(before);});

it('keeps qualified transaction filter routes in the records area',()=>{for(const section of ['records:unassigned','records:receipt','records:payment'])expect(financeArea(section)).toBe('records');});
it('does not treat a partial scoped allocation as an original bank transaction',()=>{const s=empty();s.partialReceipts=[{id:'part',code:'PART',date:'2026-10-01',payer:'客户',currency:'USD',visibleAllocatedAmount:40,hiddenCount:1}];expect(financeRecords(s)).toEqual([]);});

const contract=(id:string,code:string,quantity:number,price:number,currency='CNY')=>({id,code,supplierId:'supplier-'+id,supplier:'供应商',state:'approved',kind:'material',currency,quantity,price,unit:'米',received:0,terms:'月结 30 天',description:'面料',lines:[]}) as any;
const registeredBill=(purchaseId:string,purchaseCode:string,amount:number,currency='CNY')=>({id:'bill-'+purchaseId,code:'AP-'+purchaseId,supplierId:'supplier-'+purchaseId,supplier:'供应商',invoiceNo:'V-'+purchaseId,invoiceDate:'2026-10-14',currency,amount,taxAmount:0,taxRate:'',lines:[{purchaseId,purchaseCode,kind:'material',amount}],terms:[],due:'2026-11-14',dueBasis:'合同付款条件',fileIds:[],note:'',state:'open',registeredAt:'2026-10-14T00:00:00Z',registeredBy:'财务'}) as any;
const money=(value:number)=>value.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
let host:HTMLElement,root:Root,onChange:ReturnType<typeof vi.fn>;
const render=(state:any,hidden:Array<{key:string;label:string}>=[])=>{store.value={workspace:{id:'space',access:{hidden}}};act(()=>root.render(<MistRoot><FinanceEntrances state={state} area={'payables' as FinanceArea} onChange={onChange}/></MistRoot>));};
const card=(label:string)=>getByText(host,label).closest('.mist-stat') as HTMLElement;
beforeEach(()=>{onChange=vi.fn();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});

it('待登记票据卡与待登记来源列表同源：金额合计与合同数一致',()=>{
  const s=empty();
  s.fulfillment.purchases=[contract('po1','PO-1',1000,113),contract('po2','PO-2',100,1000)] as any;
  s.payables={bills:[registeredBill('po1','PO-1',13000)],payments:[],allocations:[]} as any;
  const rows=payableSources(s).filter(row=>row.uninvoiced>0),total=rows.reduce((sum,row)=>sum+Math.round(row.uninvoiced*100),0)/100;
  expect(rows.map(row=>[row.purchase.code,row.uninvoiced])).toEqual([['PO-1',100000],['PO-2',100000]]);
  render(s);
  const c=card('待登记票据');
  expect(c.textContent).toContain(money(total));
  expect(c.textContent).toContain('CNY');
  expect(c.textContent).toContain(rows.length+' 张合同');
});
it('已批准合同全部登记票据后待登记票据卡回到空态',()=>{
  const s=empty();
  s.fulfillment.purchases=[contract('po1','PO-1',1000,113)] as any;
  s.payables={bills:[registeredBill('po1','PO-1',113000)],payments:[],allocations:[]} as any;
  render(s);
  const c=card('待登记票据');
  expect(c.textContent).toContain('暂无');
  expect(c.textContent).not.toContain('张合同');
  expect(c.textContent).not.toContain('113,000.00');
});
it('点击待登记票据卡跳到应付的待登记来源视图',()=>{
  const s=empty();
  s.fulfillment.purchases=[contract('po1','PO-1',1000,113)] as any;
  render(s);
  act(()=>(getByText(host,'待登记票据').closest('button') as HTMLButtonElement).click());
  expect(onChange).toHaveBeenCalledWith('payables','payables:sources');
  expect(financeArea('payables:sources')).toBe('payables');
});
it('应付读权限被隐藏时不显示待登记票据卡，不给出金额',()=>{
  const s=empty();
  s.fulfillment.purchases=[contract('po1','PO-1',1000,113)] as any;
  render(s,[{key:'payables',label:'供应商票据与应付'}]);
  expect(queryByText(host,'待登记票据')).toBeNull();
  expect(host.textContent).not.toContain('113,000.00');
});
it('部分票据不可见时待登记票据卡沿用掩码，不泄露金额',()=>{
  const s=empty();
  s.fulfillment.purchases=[contract('po1','PO-1',1000,113)] as any;
  s.partialPayableBills=[{id:'part',code:'AP-PART',supplier:'供应商',currency:'CNY',lines:[{purchaseId:'po1',purchaseCode:'PO-1',kind:'material',amount:40000}],hiddenCount:1,voided:false}] as any;
  render(s);
  const c=card('待登记票据');
  expect(c.textContent).toContain('—');
  expect(c.textContent).toContain('部分票据余额不可完整核对');
  expect(c.textContent).not.toContain('113,000.00');
});
