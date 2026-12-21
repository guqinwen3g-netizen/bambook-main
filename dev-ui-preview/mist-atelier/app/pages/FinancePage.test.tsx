// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {getByRole,getAllByRole,getByText,getAllByText,getByLabelText,queryByRole,queryAllByRole} from '@testing-library/dom';
import { MIST_FINANCE_SCOPES } from '../../../../server/src/shared/mistFinancePermissions';
import {MistRoot,ToastProvider} from '../../../../components/mist';
import {createMistState,applyMistCommand} from '../../../../server/src/shared/mistWorkspace';
import {platformBusinessDate} from '../../../../server/src/shared/mistPlatform';
import {Nav} from '../nav';
const store=vi.hoisted(()=>({value:null as any}));
vi.mock('../runtime/workspace',()=>({useMistWorkspace:()=>store.value}));
vi.mock('../runtime/auth', () => { const useMistSession = ()=>({sessionKey:store.value?.sessionKey??'fin-session',user:{id:store.value?.userId??'finance'},hasPermission:(p:string)=>store.value?.canWrite!==false&&!store.value?.denied?.has(p)}); return { useMistSession, useOptionalMistSession: useMistSession }; });
import {FinancePage,parseMistReceiptCsv,financeAllocationAmount} from './FinancePage';
import {fmt} from '../data';
import {MistPresentedErrorContext} from '../runtime/errorPresentation';
let host:HTMLElement,root:Root,route:{view:string;id?:string;section?:string;customerId?:string;detail?:string};const go=vi.fn();
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
const today=()=>platformBusinessDate(new Date());
function render(){act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route,go,theme:'light',toggleTheme:vi.fn(),openAI:vi.fn(),openPalette:vi.fn()}}><FinancePage/></Nav.Provider></ToastProvider></MistRoot>));}
async function click(name:string){await act(async()=>getAllByRole(document.body,'button',{name})[0].click());}
function input(label:string,value:string){const control=getByLabelText(document.body,new RegExp('^'+label)) as HTMLInputElement|HTMLSelectElement;act(()=>{if(control instanceof HTMLSelectElement){control.value=value;control.dispatchEvent(new Event('change',{bubbles:true}));return;}Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(control,value);control.dispatchEvent(new Event('input',{bubbles:true}));});}
// The no-write empty surface uses the shared assistant illustration, which reads this browser API.
beforeEach(()=>vi.stubGlobal('matchMedia',(query:string)=>({matches:false,media:query,onchange:null,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){},dispatchEvent(){return true;}})));
beforeEach(()=>{let serial=0;const context={id:()=>`test-${++serial}`,actorName:'财务',actorId:'finance',now:new Date().toISOString()};const state=createMistState(context,'empty');state.customers=[{id:'customer',name:'客户',currency:'EUR'}] as any;state.orders=[{id:'o',code:'ORDER',type:'fabric',customerId:'customer',customer:'客户',season:'',lines:1,qty:1,amount:100,currency:'EUR',due:today(),progress:0,state:'',tone:'neutral',owner:'',img:'clay',checklist:[],handoffAt:null,createdAt:'',updatedAt:''}];state.orderLines=[{id:'line',orderId:'o',name:'商品',style:'A',img:'clay',qty:1,unit:'件',price:100,made:0,qc:0}];state.invoices=[{id:'invoice',code:'INV-EUR',orderId:'o',order:'ORDER',customer:'客户',due:today(),amount:100,open:100,currency:'EUR'}];state.receipts=[{id:'receipt',code:'R-EUR',date:today(),payer:'客户',amount:50,remaining:50,currency:'EUR',ref:'测试',state:'unmatched'}];store.value={state,workspace:{id:'space-a'},loading:false,saving:false,pending:null,error:'',refresh:vi.fn(),recover:vi.fn(),run:vi.fn(async(command)=>{const applied=applyMistCommand(store.value.state,command,context);store.value.state=applied.state;render();return{requestId:'req',revision:1,result:applied.result};})};go.mockReset();route={view:'payment-vouchers'};host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();vi.restoreAllMocks();vi.unstubAllGlobals();});
it('retains the other allocation amount when a selected invoice is settled in another session',async()=>{
  const state=store.value.state,first=state.invoices[0],second={...first,id:'retained',code:'I-RETAINED'};
  state.invoices.push(second);render();await click('多张 / 跨币种核销');
  input(first.code+' 核销金额','20');input(second.code+' 核销金额','10');
  first.open=0;state.receipts[0].remaining=30;render();
  const dialog=getByRole(document.body,'dialog',{name:/核销到多张发票/});
  expect((getByRole(dialog,'button',{name:'核销 2 张'}) as HTMLButtonElement).disabled).toBe(true);
  expect((getByLabelText(dialog,second.code+' 核销金额') as HTMLInputElement).value).toBe('10');
  expect(store.value.run).not.toHaveBeenCalled();
  await click('移除失效选择');await click('核销 1 张');
  expect(store.value.run).toHaveBeenCalledTimes(1);
  expect(store.value.run).toHaveBeenCalledWith({type:'finance.reconcile',payload:{receiptId:'receipt',lines:[{invoiceId:'retained',amount:10}]}});
});
it('keeps non-order invoices in the customer drilldown and opens the exact sample request',async()=>{
  const s=store.value.state,base={...s.invoices[0],orderId:'',customerId:'customer',currency:'EUR',open:12};
  s.devs=[{id:'dev',customerId:'customer'}];
  s.sampleRequests=[{id:'request',customerId:'customer',code:'SR-93'}];
  s.invoices.push({...base,id:'fee',code:'SF-93',sampleRequestId:'request'},{...base,id:'opening',code:'AR-OPEN',opening:{}},{...base,id:'dev-fee',code:'DI-8',customerId:undefined,devId:'dev'},{...base,id:'foreign',code:'AR-OTHER',customerId:'other'});
  route={view:'payment-vouchers',section:'open',customerId:'customer',id:'fee'};render();
  const list=getByRole(host,'table',{name:'发票'});for(const code of ['SF-93','AR-OPEN','DI-8'])expect(list.textContent).toContain(code);
  expect(list.textContent).not.toContain('AR-OTHER');
  const dialog=getByRole(document.body,'dialog',{name:'SF-93'});
  expect(queryByRole(dialog,'button',{name:'打开关联订单'})).toBeNull();
  await act(async()=>getByRole(dialog,'button',{name:'来源索样单'}).click());
  expect(go).toHaveBeenLastCalledWith('samples','request',{section:'requests'});
});
it('limits the customer ledger and matching suggestions to confirmed open invoices of that customer',()=>{
  const state=store.value.state,original=state.invoices[0];
  state.invoices.push({...original,id:'foreign',code:'OTHER-AR',customerId:'another'}, {...original,id:'rejected',code:'REJECTED-AR',financeStatus:'rejected'});
  Object.assign(state.receipts[0],{state:'suggested',suggest:'foreign',confidence:99,payer:original.customer});
  route={view:'payment-vouchers',section:'open',customerId:'customer'};render();
  const list=getByRole(host,'table',{name:'发票'});
  expect(list.textContent).toContain(original.code);
  expect(list.textContent).not.toContain('REJECTED-AR');expect(list.textContent).not.toContain('OTHER-AR');
  expect(queryByRole(host,'button',{name:'核对并采纳'})).toBeNull();
});
it.each(['not-visible','wrong-customer','no-product-read'])('disables a sample invoice source for %s',condition=>{
  const s=store.value.state;Object.assign(s.invoices[0],{orderId:'',customerId:'customer',sampleRequestId:'request'});
  s.sampleRequests=condition==='not-visible'?[]:[{id:'request',customerId:condition==='wrong-customer'?'other':'customer'}];
  if(condition==='no-product-read')store.value.denied=new Set(['products:read']);
  route.id=s.invoices[0].id;render();
  const d=getByRole(document.body,'dialog',{name:s.invoices[0].code});
  expect((getByRole(d,'button',{name:'来源索样单'}) as HTMLButtonElement).disabled).toBe(true);
});
it.each([undefined,'payables','records','accounts'])('does not present unread %s financial data as zero bank activity or enable importing',section=>{
 const original=store.value.state;route.section=section;store.value={...store.value,state:null,loading:false,error:'无法读取公司数据'};render();expect(host.textContent).toContain('财务数据未读取');expect(host.textContent).not.toContain('还没有银行流水');expect(host.textContent).not.toContain('0 笔流水');expect(getAllByRole(host,'button').some(b=>b.textContent==='导入流水'||b.textContent==='登记付款'||b.textContent==='导出')).toBe(false);
 store.value={...store.value,state:original,loading:false,error:''};render();expect(host.textContent).not.toContain('财务数据未读取');expect(host.textContent).toContain('财务管理');expect(store.value.run).not.toHaveBeenCalled();
});
it('keeps loading and pending-request recovery available before the financial workspace has been read',async()=>{
 store.value={...store.value,state:null,loading:true,error:''};render();expect(host.textContent).toContain('正在读取财务数据');expect((getByRole(host,'button',{name:'刷新',exact:true})as HTMLButtonElement).disabled).toBe(true);
 store.value={...store.value,loading:false,pending:{kind:'command',requestId:'lost-finance-request',command:{type:'finance.payment.save'}},recover:vi.fn().mockResolvedValue({result:{}})};render();await click('核对原操作结果');expect(store.value.recover).toHaveBeenCalledOnce();expect(host.textContent).not.toContain('还没有银行流水');expect(store.value.run).not.toHaveBeenCalled();
});
it.each(['2026-02-30,Client,1.00,USD,ref','2026-10-13,Client,1e3,USD,ref','2026-10-13,Client,1.001,USD,ref','2026-10-13,Client,"1,2",USD,ref'])('rejects malformed bank facts before import: %s',row=>{expect(()=>parseMistReceiptCsv('日期,付款方,金额,币种,附言\n'+row)).toThrow('第 2 行');});
it('does not mix last year into current-month totals or force EUR into a USD label',()=>{const now=new Date(),previous=new Date(now);previous.setFullYear(now.getFullYear()-1);store.value.state.allocations=[{id:'current',receiptId:'receipt',invoiceId:'invoice',amount:5,currency:'EUR',createdAt:now.toISOString(),actor:'财务'},{id:'old',receiptId:'receipt',invoiceId:'invoice',amount:90,currency:'EUR',createdAt:previous.toISOString(),actor:'财务'}];render();const stat=getByText(host,'本月已核销').parentElement!;expect(stat.textContent).toContain('5.00EUR');expect(stat.textContent).not.toContain('95.00');expect(getByText(host,'待核销到账').parentElement?.textContent).toContain('50.00EUR');});
it('counts the overdue card in the scope it was opened from',()=>{const yesterday=new Date(Date.now()-86400000);store.value.state.invoices[0].due=yesterday.toISOString().slice(0,10);
  route={view:'payment-vouchers',section:'overdue:garment'};render();const card=[...host.querySelectorAll<HTMLElement>('.mist-sumbar > div')].find(el=>el.textContent?.includes('逾期应收'));
  expect(card?.textContent).toContain('0.00');expect(card?.textContent).toContain('成衣订单');});
it('opens the exact incoming invoice and filters overdue results by source domain',()=>{const yesterday=new Date(Date.now()-86400000);store.value.state.invoices[0].due=yesterday.toISOString().slice(0,10);store.value.state.invoices.push({...store.value.state.invoices[0],id:'future',code:'INV-FUTURE',due:'2099-01-01'});route={view:'payment-vouchers',id:'invoice',section:'overdue:fabric',customerId:'customer'};render();expect(getByRole(document.body,'dialog',{name:'INV-EUR'})).toBeTruthy();expect(host.querySelector('[aria-label="发票"]')?.textContent).not.toContain('INV-FUTURE');});
it('offers recovery of the exact pending operation without a second command',async()=>{store.value.pending={kind:'command',command:{type:'finance.importReceipts'}};store.value.recover.mockResolvedValue({result:{imported:1}});render();await click('核对原操作结果');expect(store.value.recover).toHaveBeenCalledTimes(1);expect(store.value.run).not.toHaveBeenCalled();});
it('does not close a new payment form on an old workspace acknowledgement',async()=>{let resolve!:(value:unknown)=>void;store.value.run.mockReturnValue(new Promise(done=>resolve=done));render();await act(async()=>getByRole(host,'tab',{name:/付款凭证/}).click());await click('登记付款');input('收款方','旧收款方');input('金额','1');await click('保存付款');store.value={...store.value,workspace:{id:'space-b'}};render();await click('登记付款');input('收款方','新收款方');await act(async()=>resolve({result:{}}));expect(getByRole(document.body,'dialog',{name:'登记付款凭证'})).toBeTruthy();expect((getByLabelText(document.body,/^收款方/) as HTMLInputElement).value).toBe('新收款方');expect(host.textContent).not.toContain('付款凭证已保存');});
it('does not silently reconcile an unrelated receipt when an incoming target is absent',()=>{route={view:'payment-vouchers',id:'missing'};render();expect(host.textContent).toContain('未找到目标票据或流水');expect(host.textContent).toContain('请选择一笔到账流水');expect(store.value.run).not.toHaveBeenCalled();});
it('requires explicit payer relationship evidence before allocating to a different customer',async()=>{store.value.state.receipts[0].payer='实际代付公司';render();await act(async()=>getByRole(host,'radio',{name:/INV-EUR/}).click());expect((getByRole(host,'button',{name:'确认核销'}) as HTMLButtonElement).disabled).toBe(true);input('付款方关系依据','母公司代付');await click('确认核销');expect(store.value.state.allocations[0].payerBasis).toBe('母公司代付');});

it('attributes an advance receipt to an order before CI without consuming its bank balance',async()=>{store.value.state.invoices=[];store.value.state.customers=[{id:'customer',name:'客户'}];route.section='funding:o';route.customerId='customer';render();await click('关联订单定金 / 客户余额');expect((getByRole(document.body,'combobox',{name:'归属订单'}) as HTMLSelectElement).value).toBe('o');input('归属金额','30');input('资金归属依据','客户确认此款为订单定金');await click('保存资金归属');expect(store.value.state.orderFunding.assignments[0]).toMatchObject({receiptId:'receipt',customerId:'customer',orderId:'o',amount:30,state:'active'});expect(store.value.state.receipts[0].remaining).toBe(50);expect(store.value.state.allocations).toHaveLength(0);expect(store.value.state.invoices).toHaveLength(0);});
it('keeps rejected funding inputs and does not misreport the receipt as reconciled',async()=>{store.value.state.invoices=[];store.value.state.customers=[{id:'customer',name:'客户'}];route.section='funding:o';route.customerId='customer';render();await click('关联订单定金 / 客户余额');input('归属金额','60');input('资金归属依据','超额输入待修正');await click('保存资金归属');expect(getByRole(document.body,'dialog',{name:'关联订单定金 / 客户余额'})).toBeTruthy();expect((getByRole(document.body,'spinbutton',{name:'归属金额'}) as HTMLInputElement).value).toBe('60');expect(store.value.state.orderFunding.assignments).toHaveLength(0);expect(store.value.state.receipts[0].state).toBe('unmatched');});
it('keeps one funding error in the active dialog and clears it when the failed draft is cancelled',async()=>{
 store.value.state.invoices=[];store.value.state.customers=[{id:'customer',name:'客户'}];route.section='funding:o';route.customerId='customer';render();await click('关联订单定金 / 客户余额');input('归属金额','60');input('资金归属依据','超额边界');await click('保存资金归属');
 expect(getAllByText(document.body,/此到账金额.*超出到账金额/)).toHaveLength(1);expect((getByRole(document.body,'spinbutton',{name:'归属金额'}) as HTMLInputElement).value).toBe('60');
 await click('取消');
 const leaveDialog=getByRole(document.body,'dialog',{name:'离开此页面？'});
 await act(async()=>getByRole(leaveDialog,'button',{name:'放弃更改离开'}).click());
 expect(document.body.textContent).not.toContain('超出到账金额');expect(store.value.state.orderFunding.assignments).toHaveLength(0);
});
it('does not repeat a workspace error already presented by the enclosing app',()=>{
 store.value.error='读取财务失败';act(()=>root.render(<MistRoot><ToastProvider><div role="alert">读取财务失败</div><MistPresentedErrorContext.Provider value="读取财务失败"><Nav.Provider value={{route,go,theme:'light',toggleTheme:vi.fn(),openAI:vi.fn(),openPalette:vi.fn()}}><FinancePage/></Nav.Provider></MistPresentedErrorContext.Provider></ToastProvider></MistRoot>));
 expect(getAllByText(document.body,'读取财务失败')).toHaveLength(1);
});
it('shows an attributed advance as awaiting reconciliation and excludes it from unclaimed receipts',()=>{
 const state=store.value.state;state.orderFunding.assignments=[{id:'fund',receiptId:'receipt',customerId:'customer',orderId:'o',amount:30,currency:'EUR',state:'active',note:'实际订单定金',history:[]}];const before=JSON.stringify(state);render();expect(getByRole(host,'table',{name:'到账流水'}).textContent).toContain('已归属待核销');expect(getAllByText(host,'未认领')[0].parentElement?.textContent).toContain('0笔');expect(host.textContent).not.toContain('需联系付款方');expect(state.receipts[0]).toMatchObject({state:'unmatched',remaining:50});expect(JSON.stringify(state)).toBe(before);
});
it('shows a proven partial reconciliation separately while retaining its original unmatched state and balance',()=>{
 const state=store.value.state;state.allocations=[{id:'allocation',receiptId:'receipt',invoiceId:'invoice',amount:30,currency:'EUR',actor:'财务',createdAt:new Date().toISOString()}];state.receipts[0].remaining=20;state.invoices[0].open=70;const before=JSON.stringify(state);render();expect(getByRole(host,'table',{name:'到账流水'}).textContent).toContain('部分核销');expect(getAllByText(host,'未认领')[0].parentElement?.textContent).toContain('0笔');expect(state.receipts[0]).toMatchObject({state:'unmatched',remaining:20});expect(JSON.stringify(state)).toBe(before);
});
it('still counts a receipt with no active attribution or allocation proof as unclaimed',()=>{
 store.value.state.orderFunding.assignments=[{id:'released',receiptId:'receipt',customerId:'customer',orderId:'o',amount:30,currency:'EUR',state:'released',note:'已释放',history:[]}];render();expect(getByRole(host,'table',{name:'到账流水'}).textContent).toContain('未认领');expect(getAllByText(host,'未认领')[0].parentElement?.textContent).toContain('1笔');expect(host.textContent).toContain('待关联客户或核销发票');expect(store.value.run).not.toHaveBeenCalled();
});

it('keeps void invoice history readable while excluding it from reconciliation choices',()=>{
 const old=store.value.state.invoices[0];Object.assign(old,{voidedAt:'2026-10-13T10:00:00Z',voidReason:'原件更正重开',voidSourceDocumentId:'old-ci',open:100});
 store.value.state.invoices.push({...old,id:'active-invoice',code:'ACTIVE-EUR',amount:50,open:50,voidedAt:undefined,voidReason:undefined,voidSourceDocumentId:undefined});
 render();const choices=getByRole(host,'radiogroup',{name:'选择待核销发票'});expect(choices.textContent).toContain('ACTIVE-EUR');expect(choices.textContent).not.toContain('INV-EUR');
 route={view:'payment-vouchers',id:'invoice'};render();const detail=getByRole(document.body,'dialog',{name:'INV-EUR'});expect(detail.textContent).toContain('100.00 EUR');expect(detail.textContent).toContain('已作废');expect(detail.textContent).toContain('原件更正重开');
});
it('excludes a void invoice from the effective open-invoice view even if a stale balance was supplied',()=>{
 Object.assign(store.value.state.invoices[0],{voidedAt:'2026-10-13T10:00:00Z',voidReason:'更正',open:100});route={view:'payment-vouchers',section:'open'};render();expect(getByRole(host,'table',{name:'发票'}).textContent).not.toContain('INV-EUR');
});


it('saves an explicit partial allocation and keeps the original receipt selected',async()=>{store.value.state.receipts.push({...store.value.state.receipts[0],id:'second',code:'R-SECOND'});render();await act(async()=>getByRole(host,'radio',{name:/INV-EUR/}).click());input('本次核销金额','20');await click('确认核销');expect(store.value.run).toHaveBeenCalledWith({type:'finance.reconcile',payload:{receiptId:'receipt',invoiceId:'invoice',amount:20}});expect(store.value.state.receipts[0]).toMatchObject({amount:50,remaining:30});expect(store.value.state.invoices[0].open).toBe(80);expect(host.textContent).toContain('R-EUR');expect(getByText(host,'核销到发票').parentElement?.textContent).not.toContain('R-SECOND');expect(store.value.state.allocations[0].amount).toBe(20);});
it.each(['0','-1','50.01','1.001','1e1',''])('rejects unsafe allocation amount %s',value=>{expect(financeAllocationAmount(value,50)).toBeNull();});
it('hides finance write entrances but keeps read paths available without write permission',async()=>{store.value.canWrite=false;store.value.state.receipts[0]={...store.value.state.receipts[0],state:'suggested',suggest:'invoice',confidence:90};render();for(const name of ['导入流水','全部采纳','确认核销','关联订单定金 / 客户余额'])expect(queryByRole(host,'button',{name})).toBeNull();expect((getByLabelText(host,'银行流水文件') as HTMLInputElement).disabled).toBe(true);await act(async()=>getByRole(host,'tab',{name:'收付款记录'}).click());expect(getByRole(host,'table',{name:'收付款记录'}).textContent).toContain('R-EUR');expect(queryByRole(host,'button',{name:'登记付款'})).toBeNull();expect(store.value.run).not.toHaveBeenCalled();});
it('opens all finance entrances without inventing payable or bank balances',async()=>{render();await act(async()=>getByRole(host,'tab',{name:'应付待办'}).click());expect(go).toHaveBeenLastCalledWith('payment-vouchers',undefined,{section:'payables'});expect(host.textContent).toContain('还没有登记供应商票据');expect((getByRole(host,'button',{name:'登记供应商票据'}) as HTMLButtonElement).disabled).toBe(false);await act(async()=>getByRole(host,'tab',{name:'账户与余额'}).click());expect(host.textContent).toContain('还没有登记公司银行账户');expect(getByRole(host,'table',{name:'客户应收余额（原币）'}).textContent).toContain('100.00 EUR');expect(getAllByRole(host,'button',{name:'新增账户'}).length).toBeGreaterThanOrEqual(1);expect(getAllByRole(host,'button',{name:'新增账户'}).every(b=>!(b as HTMLButtonElement).disabled)).toBe(true);expect((getByRole(host,'button',{name:'登记结汇'}) as HTMLButtonElement).disabled).toBe(true);expect(store.value.run).not.toHaveBeenCalled();});
it('previews a payment record as a summary and opens the full transaction on its own page',async()=>{store.value.state.payments=[{id:'payment',code:'PAY-EUR',date:today(),payee:'供应商',amount:25,currency:'EUR',ref:'payment-ref'}];route={view:'payment-vouchers',section:'records',id:'payment'};render();const preview=host.querySelector('aside.mist-preview') as HTMLElement;expect(preview.textContent).toContain('PAY-EUR');expect(preview.querySelector('[data-finance-record]')).toBeNull();await act(async()=>getByRole(preview,'button',{name:'打开交易详情'}).click());expect(go).toHaveBeenLastCalledWith('payment-vouchers','payment',{section:'records',detail:'full'});route={view:'payment-vouchers',section:'records',id:'payment',detail:'full'};render();expect(host.querySelector('[data-list-detail-page] [data-finance-record="payment"]')).not.toBeNull();await act(async()=>getByRole(host,'button',{name:/返回收付款记录/}).click());expect(go).toHaveBeenLastCalledWith('payment-vouchers','payment',{section:'records'},{keepScroll:true});});
it('recognizes an exact payment-record deep link and does not open an unrelated receipt',()=>{store.value.state.payments=[{id:'payment',code:'PAY-EUR',date:today(),payee:'供应商',amount:25,currency:'EUR',ref:'payment-ref'}];route={view:'payment-vouchers',section:'records',id:'payment',detail:'full'};render();expect(host.textContent).not.toContain('未找到目标票据或流水');expect(host.textContent).toContain('一般付款');expect(host.textContent).toContain('payment-ref');expect(host.textContent).not.toContain('核销到发票');});
it('shows factory receipt usage without an unrelated receivable allocation',async()=>{
 const state=store.value.state;state.receipts[0].remaining=30;
 state.platform.claims=[{id:'claim',code:'CLAIM-FACTORY',coordination:{recoveries:[{id:'recovery',settlements:[{id:'active',kind:'receipt',receiptId:'receipt',amount:20,currency:'EUR',date:today(),by:'财务'},{id:'reversed',kind:'receipt',receiptId:'receipt',amount:10,currency:'EUR',date:today(),by:'财务',reversed:{reason:'更正'}}]}]}}];
 route={view:'payment-vouchers',section:'records',id:'receipt',detail:'full'};render();
 expect(host.textContent).toContain('工厂补偿');expect(host.textContent).toContain('20.00 EUR');expect(getAllByRole(host,'button',{name:'查看索赔案件'})).toHaveLength(1);
 await click('查看索赔案件');expect(go).toHaveBeenLastCalledWith('claims','claim');
 route={view:'payment-vouchers',id:'receipt'};render();expect(host.textContent).toContain('CLAIM-FACTORY');expect(getAllByRole(document.body,'button',{name:'查看索赔案件'})).toHaveLength(1);
});
it('links a customer refund to its exact claim instead of offering supplier allocation',async()=>{
 const state=store.value.state;state.payments=[{id:'refund',code:'REFUND',date:today(),payee:'客户',amount:25,currency:'EUR',ref:'refund-ref'}];
 state.platform.claims=[{id:'claim',code:'CLAIM-REFUND'}];state.platform.credits=[{id:'credit',code:'CREDIT',claimId:'claim'}];state.platform.creditApplications=[{creditId:'credit',paymentId:'refund'}];
 route={view:'payment-vouchers',section:'records',id:'refund',detail:'full'};render();expect(host.textContent).toContain('客户退款 · CREDIT');expect(host.textContent).not.toContain('未关联供应商');expect(host.textContent).not.toContain('分配到应付');
 await click('查看索赔案件');expect(go).toHaveBeenLastCalledWith('claims','claim');expect(store.value.run).not.toHaveBeenCalled();
});
it('separates receipt and payment filters without combining currencies',async()=>{store.value.state.payments=[{id:'payment',code:'PAY-USD',date:today(),payee:'供应商',amount:25,currency:'USD',ref:'payment-ref'}];route.section='records';render();await act(async()=>getByRole(host,'button',{name:'付款 · 1'}).click());expect(getByRole(host,'table',{name:'收付款记录'}).textContent).toContain('PAY-USD');expect(getByRole(host,'table',{name:'收付款记录'}).textContent).not.toContain('R-EUR');expect(store.value.run).not.toHaveBeenCalled();});
it('does not show an old payment acknowledgement as success on another finance route',async()=>{let resolve!:(value:unknown)=>void;store.value.run.mockReturnValue(new Promise(done=>resolve=done));render();await act(async()=>getByRole(host,'tab',{name:/付款凭证/}).click());await click('登记付款');input('收款方','供应商');input('金额','10');await click('保存付款');route={view:'payment-vouchers',section:'accounts'};render();await act(async()=>resolve({result:{}}));expect(host.textContent).not.toContain('付款凭证已保存');expect(host.textContent).toContain('还没有登记公司银行账户');});
it('accepts an exact payable bill deep link without the unknown-target warning',()=>{store.value.state.payables={bills:[{id:'bill',code:'AP-2026-0001',supplierId:'s',supplier:'供应商',invoiceNo:'V1',invoiceDate:today(),currency:'CNY',amount:10,taxAmount:0,taxRate:'',lines:[],terms:[],due:today(),dueBasis:'测试',fileIds:[],note:'',state:'open',registeredAt:new Date().toISOString(),registeredBy:'财务'}],payments:[],allocations:[]};route={view:'payment-vouchers',section:'payables',id:'bill'};render();expect(host.textContent).not.toContain('未找到目标票据或流水');expect(host.textContent).toContain('V1');});
it('accepts an exact prepayment plan deep link without the unknown-target warning',()=>{store.value.state.payables={bills:[],payments:[],allocations:[],plans:[{id:'plan',code:'PP-2026-0001',purchaseId:'po',purchaseCode:'PO-2026-00009',supplierId:'s',supplier:'供应商',currency:'CNY',amount:30,trigger:'回签后 7 天',basis:'测试条款',due:'',note:'',state:'active',registeredAt:new Date().toISOString(),registeredBy:'财务'}],requests:[]};route={view:'payment-vouchers',section:'payables',id:'plan'};render();expect(host.textContent).not.toContain('未找到目标票据或流水');expect(host.textContent).toContain('PP-2026-0001');});
it('accepts an exact settlement deep link without the unknown-target warning',()=>{store.value.state.payables={bills:[],payments:[],allocations:[],plans:[],requests:[],settlements:[{id:'st',code:'ST-2026-0001',purchaseId:'po',purchaseCode:'PO-2026-00009',supplierId:'s',supplier:'供应商',currency:'CNY',unit:'米',price:2,receiptIds:[],quantity:10,rejected:0,amount:20,final:false,disputes:[],note:'',fileIds:[],state:'pending',submitterId:'sales',submittedBy:'业务',submittedAt:new Date().toISOString()}]};route={view:'payment-vouchers',section:'payables',id:'st'};render();expect(host.textContent).not.toContain('未找到目标票据或流水');expect(host.textContent).toContain('ST-2026-0001');});
it('accepts a purchase-contract settlement deep link without the unknown-target warning',()=>{store.value.state.payables={bills:[],payments:[],allocations:[],plans:[],requests:[],settlements:[]};store.value.state.fulfillment={...(store.value.state.fulfillment||{}),purchases:[{id:'po',code:'PO-2026-00009',supplierId:'s',supplier:'供应商',state:'approved',kind:'material',currency:'CNY',amount:20,price:2,unit:'米',quantity:10,received:10,lines:[]}]};route={view:'payment-vouchers',section:'payables',id:'po'};render();expect(host.textContent).not.toContain('未找到目标票据或流水');});
it('reverses an allocation only with a written reason and keeps the reversed record visible',async()=>{
 render();await act(async()=>getByRole(host,'radio',{name:/INV-EUR/}).click());input('本次核销金额','20');await click('确认核销');expect(store.value.state.allocations).toHaveLength(1);render();
 await click('核销冲回');const dialog=getByRole(document.body,'dialog',{name:'核销冲回'});expect((getByRole(dialog,'button',{name:'确认冲回'}) as HTMLButtonElement).disabled).toBe(true);
 input('冲回原因','核错发票');await click('确认冲回');
 expect(store.value.run).toHaveBeenLastCalledWith({type:'finance.allocation.reverse',payload:{allocationId:expect.any(String),reason:'核错发票'}});
 expect(store.value.state.allocations).toHaveLength(0);expect(store.value.state.receipts[0].remaining).toBe(50);expect(store.value.state.invoices[0].open).toBe(100);render();
 expect(host.textContent).toContain('核错发票');expect(host.textContent).toContain('已冲回');
});
it('hides allocation reversal from a reader without reconcile permission',async()=>{
 render();await act(async()=>getByRole(host,'radio',{name:/INV-EUR/}).click());input('本次核销金额','20');await click('确认核销');
 store.value.denied=new Set([MIST_FINANCE_SCOPES.reconcile]);render();
 expect(queryByRole(host,'button',{name:'核销冲回'})).toBeNull();expect(getAllByRole(host,'button',{name:'查看核销票据'}).length).toBeGreaterThan(0);
});
it('reverses a finance voucher with a counter voucher and blocks supplier-payment vouchers',async()=>{
 store.value.state.payments=[{id:'manual',code:'PAY-M',date:today(),payee:'物流商',amount:25,currency:'EUR',ref:'m',origin:'finance'},{id:'supplier',code:'PAY-S',date:today(),payee:'工厂',amount:9,currency:'EUR',ref:'s'}];
 store.value.state.payables={...store.value.state.payables,payments:[{id:'sp',paymentId:'supplier',code:'SP-1',supplierId:'s',supplier:'工厂',date:today(),amount:9,currency:'EUR',reference:'s',fileIds:[],note:'',createdAt:'',actor:'财务'}]};render();await act(async()=>getByRole(host,'tab',{name:/付款凭证/}).click());
 const table=getByRole(host,'table',{name:'付款凭证'});expect(table.textContent).toContain('应付页冲回');expect(getAllByRole(table,'button',{name:'冲回'})).toHaveLength(1);
 await act(async()=>getByRole(table,'button',{name:'冲回'}).click());input('冲回原因','重复登记');await click('确认冲回');
 expect(store.value.run).toHaveBeenLastCalledWith({type:'finance.payment.reverse',payload:{paymentId:'manual',reason:'重复登记'}});
 expect(store.value.state.payments.find((p:any)=>p.reversalOf==='manual')).toMatchObject({amount:-25,currency:'EUR'});render();
 const after=getByRole(host,'table',{name:'付款凭证'});expect(after.textContent).toContain('已冲回');expect(after.textContent).toContain('反向凭证');
});
it('registers a bank account with an opening balance and attributes a receipt so the balance is opening + receipts',async()=>{
 route={view:'payment-vouchers',section:'accounts'};render();expect(host.textContent).toContain('还没有登记公司银行账户');expect(host.textContent).toContain('未登记账户');
 await click('新增账户');input('账户名称','欧元户');input('开户行','中国银行');input('银行账号','6222 0001');input('币种','EUR');input('期初余额','100.5');await click('保存账户');
 expect(store.value.state.bankAccounts).toHaveLength(1);const account=store.value.state.bankAccounts[0];expect(account).toMatchObject({currency:'EUR',accountNo:'62220001',openingBalance:100.5});
 const table=getByRole(host,'table',{name:'公司银行账户'});expect(table.textContent).toContain('100.50 EUR');
 const receipt=store.value.state.receipts[0];receipt.date=today();route={view:'payment-vouchers',section:'records',id:receipt.id,detail:'full'};render();
 expect(host.textContent).toContain('未归属');await click('归属账户');await click('确认归属');
 expect(store.value.run).toHaveBeenLastCalledWith({type:'finance.account.assign',payload:{kind:'receipt',id:receipt.id,accountId:account.id}});
 expect(store.value.state.receipts[0].accountId).toBe(account.id);
 route={view:'payment-vouchers',section:'accounts'};render();const after=getByRole(host,'table',{name:'公司银行账户'});
 expect(after.textContent).toContain(((100.5+receipt.amount).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}))+' EUR');
});
it('records an FX lock and a settlement against it, moving both account balances without estimating rates',async()=>{
 let serial=100;const ctx={id:()=>`fx-${++serial}`,actorName:'财务',now:new Date().toISOString()};
 for(const [name,no,currency] of [['美元户','1111','USD'],['人民币户','2222','CNY']])store.value.state=applyMistCommand(store.value.state,{type:'finance.account.save',payload:{name,bankName:'中国银行',accountNo:no,currency,openingDate:'2026-01-01',openingBalance:currency==='USD'?5000:0}},ctx).state;
 route={view:'payment-vouchers',section:'accounts'};render();
 await click('登记锁汇');input('锁汇合同号','FW-9');input('原币金额','1000');input('锁定汇率','7.1');input('交割截止日','2099-12-31');await click('保存锁汇');
 expect(store.value.state.fxRecords[0]).toMatchObject({kind:'lock',localAmount:7100,rate:'7.1',currency:'USD',localCurrency:'CNY'});
 await click('交割');input('银行水单号','BK-1');input('卖出原币金额','400');input('入账本币金额','2841.2');expect(document.body.textContent).toContain('成交汇率 7.103000');input('备注','提前交割点差');await click('保存结汇');
 expect(store.value.run).toHaveBeenLastCalledWith(expect.objectContaining({type:'finance.fx.settle',payload:expect.objectContaining({amount:400,localAmount:2841.2,lockId:store.value.state.fxRecords[0].id})}));
 const table=getByRole(host,'table',{name:'公司银行账户'});expect(table.textContent).toContain('4,600.00 USD');expect(table.textContent).toContain('2,841.20 CNY');
 expect(getByRole(host,'table',{name:'锁汇与结汇记录'}).textContent).toContain('剩余 600.00 USD');
});
it('links a settlement to receipts in the selling account so order margins can use the actual rate; the unlinked rest stays flagged',async()=>{
 let serial=200;const ctx={id:()=>`fl-${++serial}`,actorName:'财务',now:new Date().toISOString()};
 for(const [name,no,currency] of [['美元户','1111','USD'],['人民币户','2222','CNY']])store.value.state=applyMistCommand(store.value.state,{type:'finance.account.save',payload:{name,bankName:'中国银行',accountNo:no,currency,openingDate:'2026-01-01',openingBalance:currency==='USD'?100:0}},ctx).state;
 const usd=store.value.state.bankAccounts.find((a:any)=>a.currency==='USD');
 store.value.state=applyMistCommand(store.value.state,{type:'finance.importReceipts',payload:{accountId:usd.id,receipts:[{date:today(),payer:'Nordic',amount:300,currency:'USD',ref:'TT-77'}]}},ctx).state;
 const receipt=store.value.state.receipts.find((r:any)=>r.ref==='TT-77');
 route={view:'payment-vouchers',section:'accounts'};render();
 await click('登记结汇');expect(document.body.textContent).toContain('对应到账');
 input('银行水单号','BK-7');input('卖出原币金额','400');input('入账本币金额','2840');await click('全额');await click('保存结汇');
 expect(store.value.run).toHaveBeenLastCalledWith(expect.objectContaining({type:'finance.fx.settle',payload:expect.objectContaining({receipts:[{receiptId:receipt.id,amount:300}]})}));
 const fxTable=getByRole(host,'table',{name:'锁汇与结汇记录'});expect(fxTable.textContent).toContain('未对应到账 100.00 USD');
 await click('对应到账');expect(document.body.textContent).toContain('没有未结汇的到账');
});
it('confirms an already-issued development invoice without creating it for the business',async()=>{
 store.value.state.invoices.push({id:'dev-invoice',code:'DI-2026-0001',orderId:'',order:'DEV-A',customer:'客户',customerId:'customer',amount:120,open:0,currency:'EUR',due:today(),devId:'dev-a',financeStatus:'pending'});
 render();expect(host.textContent).toContain('开发发票待确认');await click('确认应收');
 expect(store.value.run).toHaveBeenLastCalledWith({type:'finance.receivable.confirm',payload:{invoiceId:'dev-invoice'}});
 expect(store.value.state.invoices.find((row:any)=>row.id==='dev-invoice')).toMatchObject({financeStatus:'confirmed',open:120});
});


it('shows pending commercial CI balances as unconfirmed and links to the invoice without inventing collection',async()=>{
 const state=store.value.state,invoice=state.invoices[0];Object.assign(invoice,{financeStatus:'pending',open:0});route.id=invoice.id;const before=JSON.stringify(state);render();const dialog=getByRole(document.body,'dialog',{name:invoice.code});expect(getByText(dialog,'待财务确认')).toBeTruthy();expect(()=>getByText(dialog,'0.00 EUR',{exact:true})).toThrow();await click('查看发票');expect(go).toHaveBeenCalledWith('invoices',invoice.id);expect(JSON.stringify(state)).toBe(before);expect(store.value.run).not.toHaveBeenCalled();
});


it('enters exact invoice reconciliation instead of a preview and allocates only its linked deposit',async()=>{
 const state=store.value.state,invoice=state.invoices[0],receipt=state.receipts[0];receipt.payer=invoice.customer;state.customers=[{id:'customer',name:invoice.customer}];state.receipts.push({...receipt,id:'other-receipt',code:'OTHER-BANK',payer:'Other Customer',ref:'unrelated-bank'});state.invoices.push({...invoice,id:'other-invoice',code:'OTHER'});state.orderFunding.assignments=[{id:'deposit',receiptId:receipt.id,orderId:invoice.orderId,customerId:'customer',amount:30,currency:receipt.currency,state:'active',note:'Deposit',history:[]}];route.id=undefined;route.section='invoice:'+invoice.id;render();expect(()=>getByRole(document.body,'dialog',{name:invoice.code})).toThrow();expect(getAllByText(host,invoice.code,{exact:true}).length).toBeGreaterThan(0);expect(getByRole(host,'radio',{name:new RegExp('^'+invoice.code)}).getAttribute('aria-checked')).toBe('true');await click('确认核销');expect(store.value.state.allocations[0]).toMatchObject({invoiceId:invoice.id,receiptId:receipt.id,amount:50});expect(state.invoices.find((row:any)=>row.id==='other-invoice').open).toBe(100);expect(host.textContent).toContain('请选择一笔到账流水');
});
it('does not fall back to another invoice when an incoming reconciliation source is missing',()=>{
 Object.assign(store.value.state.receipts[0],{state:'suggested',confidence:99,suggest:store.value.state.invoices[0].id,payer:store.value.state.invoices[0].customer});route.section='invoice:missing';render();expect(host.textContent).toContain('来源发票不可用');expect(()=>getByRole(host,'button',{name:'全部采纳'})).toThrow();expect(store.value.run).not.toHaveBeenCalled();
});

it('excludes fully reserved cash from another order and caps partial headroom without changing its earmark',async()=>{
 const state=store.value.state;state.orders.push({...state.orders[0],id:'other',code:'OTHER'});state.orderLines.push({...state.orderLines[0],id:'line-other',orderId:'other'});state.invoices.push({...state.invoices[0],id:'other-invoice',code:'INV-OTHER',orderId:'other'});
 const row={id:'assigned',receiptId:'receipt',customerId:'customer',orderId:'o',amount:50,currency:'EUR',state:'active',note:'订单定金',history:[],createdAt:'',updatedAt:'',actor:'财务'};state.orderFunding={assignments:[row]};render();
 expect(getAllByRole(host,'radio')).toHaveLength(1);expect(host.textContent).not.toContain('INV-OTHER');
 row.amount=30;store.value.state={...state};render();await act(async()=>getByRole(host,'radio',{name:/INV-OTHER/}).click());expect((getByLabelText(host,'本次核销金额') as HTMLInputElement).value).toBe('20');
 await click('确认核销');expect(store.value.run).toHaveBeenCalledWith({type:'finance.reconcile',payload:{receiptId:'receipt',invoiceId:'other-invoice',amount:20}});expect(store.value.state.receipts[0].remaining).toBe(30);expect(store.value.state.orderFunding.assignments[0].amount).toBe(30);
});
it('does not bulk-accept a suggestion that exceeds the receipt funding headroom',()=>{
 const s=store.value.state;s.orders.push({...s.orders[0],id:'other',code:'OTHER'});s.invoices.push({...s.invoices[0],id:'other-invoice',code:'INV-OTHER',orderId:'other'});s.receipts[0]={...s.receipts[0],state:'suggested',suggest:'other-invoice',confidence:99};s.orderFunding={assignments:[{id:'assigned',receiptId:'receipt',customerId:'customer',orderId:'o',amount:50,currency:'EUR',state:'active',note:'订单定金',history:[],createdAt:'',updatedAt:'',actor:'财务'}]};render();expect(host.textContent).not.toContain('全部采纳');expect(host.textContent).not.toContain('INV-OTHER');expect(store.value.run).not.toHaveBeenCalled();
});

it('disables the payer-evidence input for a read-only account',()=>{store.value.canWrite=false;store.value.state.receipts[0].payer='付款方别名';store.value.state.receipts[0].suggest='invoice';render();expect((getByLabelText(host,/付款方关系依据/) as HTMLInputElement).disabled).toBe(true);expect(store.value.run).not.toHaveBeenCalled();});

it('opens the unassigned bank worklist, includes missing account references and preserves the scope across row navigation',async()=>{
 const st=store.value.state,original=st.receipts[0];st.bankAccounts=[{id:'eur-bank',code:'BA-EUR',name:'欧元户',bankName:'示例银行',accountNo:'0001',currency:'EUR',openingDate:'2026-01-01',openingBalance:0,createdAt:'',actor:'财务'}];
 st.receipts=[{...original,accountId:'eur-bank'},{...original,id:'unassigned-receipt',code:'R-UNASSIGNED',accountId:undefined,ref:'r-u'},{...original,id:'orphan-receipt',code:'R-ORPHAN',accountId:'missing',ref:'r-x'}];
 st.payments=[{id:'unassigned-payment',code:'P-UNASSIGNED',date:today(),payee:'供应商',amount:25,currency:'USD',ref:'p-u'},{id:'assigned-payment',code:'P-ASSIGNED',date:today(),payee:'供应商',amount:10,currency:'EUR',ref:'p-a',accountId:'eur-bank'}];
 const before=JSON.stringify(st);route.section='accounts';render();await click('查看未归属流水');expect(go).toHaveBeenLastCalledWith('payment-vouchers',undefined,{section:'records:unassigned'});
 route={view:'payment-vouchers',section:'records:unassigned'};render();let table=getByRole(host,'table',{name:'收付款记录'});
 for(const name of ['R-UNASSIGNED','R-ORPHAN','P-UNASSIGNED'])expect(table.textContent).toContain(name);
 expect(table.textContent).not.toContain('R-EUR');expect(table.textContent).not.toContain('P-ASSIGNED');
 await act(async()=>getByRole(table,'row',{name:/R-UNASSIGNED/}).click());expect(go).toHaveBeenLastCalledWith('payment-vouchers','unassigned-receipt',{section:'records:unassigned'},{keepScroll:true});
 await click('USD');table=getByRole(host,'table',{name:'收付款记录'});expect(table.textContent).toContain('P-UNASSIGNED');expect(table.textContent).not.toContain('R-UNASSIGNED');
 await click('全部币种');await click('全部 · 5');expect(go).toHaveBeenLastCalledWith('payment-vouchers',undefined,{section:'records'},{keepScroll:true});table=getByRole(host,'table',{name:'收付款记录'});expect(table.textContent).toContain('R-EUR');expect(table.textContent).toContain('P-ASSIGNED');
 expect(JSON.stringify(st)).toBe(before);expect(store.value.run).not.toHaveBeenCalled();
});
it('shows the lock entrance only to fx:lock holders; voucher writers without it can still settle',async()=>{
 store.value.denied=new Set(['fx:lock']);route.section='accounts';render();
 expect(queryByRole(host,'button',{name:'登记锁汇'})).toBeNull();expect(queryByRole(host,'button',{name:'登记结汇'})).not.toBeNull();
 store.value.denied=new Set();render();expect(queryAllByRole(host,'button',{name:'登记锁汇'}).length).toBeGreaterThanOrEqual(1);
});
it('keeps company bank accounts with finance staff and transaction facts readable without write entrances',async()=>{
 store.value.canWrite=false;route.section='accounts';render();for(const name of ['新增账户','登记锁汇','登记结汇'])expect(queryByRole(host,'button',{name})).toBeNull();
 expect(host.textContent).not.toContain('还没有登记公司银行账户');expect(host.textContent).not.toContain('公司账户余额');expect(queryByRole(host,'tab',{name:'账户与余额'})).toBeNull();route={view:'payment-vouchers',section:'records',id:'receipt',detail:'full'};render();expect(host.textContent).toContain('R-EUR');expect(queryByRole(host,'button',{name:'归属账户'})).toBeNull();expect(getByRole(host,'button',{name:'查看收款核销'})).toBeTruthy();expect(store.value.run).not.toHaveBeenCalled();
});

it('labels partially visible receipts without showing an invented original total or balance',()=>{store.value.state.receipts=[];store.value.state.partialReceipts=[{id:'r-part',code:'R-PART',date:today(),payer:'客户',currency:'EUR',visibleAllocatedAmount:40,hiddenCount:1}];render();const partial=getByRole(host,'list',{name:'部分可见到账'});expect(partial.textContent).toContain('R-PART');expect(partial.textContent).toContain('本范围已核销');expect(partial.textContent).toContain('40.00');expect(partial.textContent).toContain('另含其他范围业务');expect(partial.textContent).not.toContain('100.00');expect(getByText(host,'到账待核销').parentElement?.textContent).toContain('部分到账余额不可见');expect(getByText(host,'待核销到账').parentElement?.textContent).toContain('部分到账余额不可见');});

it('allows closing an uncertain bank dialog to recover the original request without issuing another command',async()=>{
  route={view:'payment-vouchers',section:'accounts'};render();await click('新增账户');
  store.value.pending={kind:'command',command:{type:'finance.account.save',payload:{name:'备用户'}}};render();
  const dialog=getByRole(document.body,'dialog',{name:'新增银行账户'});
  expect((getByRole(dialog,'button',{name:'保存账户'}) as HTMLButtonElement).disabled).toBe(true);
  const close=getAllByRole(dialog,'button',{name:'关闭',exact:true})[0] as HTMLButtonElement;
  expect(getAllByRole(dialog,'button',{name:'关闭',exact:true}).some(button=>button.textContent==='关闭')).toBe(true);
  expect(close.disabled).toBe(false);await act(async()=>close.click());
  expect(queryByRole(document.body,'dialog',{name:'新增银行账户'})).toBeNull();
  store.value.recover.mockImplementation(async()=>{store.value.pending=null;render();return{result:{id:'account'}};});
  await click('核对原操作结果');expect(store.value.recover).toHaveBeenCalledTimes(1);expect(store.value.run).not.toHaveBeenCalled();
});
it('keeps a bank dialog locked while its original save is actually in flight',async()=>{
  route={view:'payment-vouchers',section:'accounts'};render();await click('新增账户');
  input('账户名称','备用户');input('开户行','中国银行');input('银行账号','SIM-ZERO');input('币种','CNY');input('期初余额','0');
  let resolve!:(value:unknown)=>void;store.value.run.mockReturnValue(new Promise(done=>resolve=done));await click('保存账户');
  const dialog=getByRole(document.body,'dialog',{name:'新增银行账户'});
  expect((getByRole(dialog,'button',{name:'取消',exact:true})as HTMLButtonElement).disabled).toBe(true);
  await act(async()=>resolve({result:{id:'account'}}));
});

it('does not turn a confirmed receivable with an unresolved due date into overdue debt',()=>{
 store.value.state.invoices[0].due='';route={view:'payment-vouchers',section:'overdue:fabric'};render();
 const card=[...host.querySelectorAll<HTMLElement>('.mist-sumbar > div')].find(el=>el.textContent?.includes('逾期应收'));expect(card?.textContent).toContain('0.00');expect(host.querySelector('[aria-label="发票"]')?.textContent||'').not.toContain('INV-EUR');
});

it('issues a domestic VAT invoice from receivables with live tax split preview and displays its domestic badge and breakdown', async () => {
  const st = store.value.state;
  st.orders.push({
    id: 'o-dom', code: 'SO-G-DOM-01', type: 'garment', tradeScope: 'domestic',
    customerId: 'customer', customer: '华东品牌', season: '26AW', lines: 1, qty: 100, amount: 11300,
    currency: 'CNY', due: today(), progress: 0, state: '已生效', tone: 'ok', owner: '财务', ownerId: 'finance',
    img: 'coat', checklist: [], handoffAt: null, createdAt: '', updatedAt: '',
    governance: {
      status: 'approved', effectiveVersion: 1, rounds: [],
      approvedSnapshot: {
        orderId: 'o-dom', code: 'SO-G-DOM-01', type: 'garment', customerId: 'customer', customer: '华东品牌',
        season: '26AW', currency: 'CNY', due: today(),
        contract: { kind: 'external', poNumber: 'PO-CN', confirmationFileIds: [], internalPurpose: '', receiver: '', paymentMethod: 'OA', depositPercent: null, paymentNote: '月结', incoterm: '', deliveryPlace: '上海' },
        lines: [{ id: 'l-dom', name: '双面呢大衣', style: 'CN-1', img: 'coat', qty: 100, unit: '件', price: 113 }],
      },
      contract: { kind: 'external', poNumber: 'PO-CN', confirmationFileIds: [], internalPurpose: '', receiver: '', paymentMethod: 'OA', depositPercent: null, paymentNote: '月结', incoterm: '', deliveryPlace: '上海' },
    },
  });
  st.orderLines.push({ id: 'l-dom', orderId: 'o-dom', name: '双面呢大衣', style: 'CN-1', img: 'coat', qty: 100, unit: '件', price: 113, made: 0, qc: 0 });
  render();

  await click('开具国内发票');
  const dialog = getByRole(document.body, 'dialog', { name: '开具国内含税发票' });
  expect(dialog.textContent).toContain('10,000.00 CNY');
  expect(dialog.textContent).toContain('1,300.00 CNY');
  // 切换税率到 9%，实时预览重算
  await act(async () => getByRole(dialog, 'button', { name: '9%' }).click());
  expect(dialog.textContent).toContain('10,366.97 CNY');
  expect(dialog.textContent).toContain('933.03 CNY');
  // 切回 13% 并填写税务发票号提交
  await act(async () => getByRole(dialog, 'button', { name: '13%' }).click());
  input('税务发票号', '310026-888');
  await act(async () => getByRole(dialog, 'button', { name: '开具国内发票' }).click());

  expect(store.value.run).toHaveBeenLastCalledWith({
    type: 'finance.domesticInvoice.issue',
    payload: expect.objectContaining({ orderId: 'o-dom', amount: 11300, vatRate: 13, vatInvoiceNo: '310026-888' }),
  });

  // 发票列表中清晰显示「国内发票（含税 13%）」标识
  const table = getByRole(host, 'table', { name: '发票' });
  expect(table.textContent).toContain('国内发票（含税 13%）');
  expect(table.textContent).toContain('SO-G-DOM-01');

  // 点击该行打开详情弹窗，查看不含税/销项税并可确认应收
  const domInvoice = store.value.state.invoices.find((i: any) => i.invoiceKind === 'domestic_vat')!;
  await act(async () => getByRole(table, 'row', { name: new RegExp(domInvoice.code) }).click());
  const detailDialog = getByRole(document.body, 'dialog', { name: domInvoice.code });
  expect(detailDialog.textContent).toContain('国内发票（含税 13%）');
  expect(detailDialog.textContent).toContain('10,000.00 CNY');
  expect(detailDialog.textContent).toContain('1,300.00 CNY');
  expect(detailDialog.textContent).toContain('310026-888');
  await act(async () => getByRole(detailDialog, 'button', { name: '确认应收' }).click());
  expect(store.value.state.invoices.find((i: any) => i.id === domInvoice.id)).toMatchObject({ financeStatus: 'confirmed', open: 11300 });
});

it('L3: renders DomesticInvoiceDialog tax breakdown directly below VAT rate and before tax invoice number and note', async () => {
  const st = store.value.state;
  st.orders.push({
    id: 'o-dom2', code: 'SO-DOM-02', type: 'garment', tradeScope: 'domestic',
    customerId: 'customer', customer: '内销客户2', season: '26AW', lines: 1, qty: 10, amount: 1130, currency: 'CNY',
    due: today(), progress: 0, state: '已生效', tone: 'ok', owner: '财务', ownerId: 'finance',
    img: 'coat', checklist: [], handoffAt: null, createdAt: '', updatedAt: '',
    governance: {
      status: 'approved', effectiveVersion: 1, rounds: [],
      approvedSnapshot: {
        orderId: 'o-dom2', code: 'SO-DOM-02', type: 'garment', customerId: 'customer', customer: '内销客户2',
        season: '26AW', currency: 'CNY', due: today(),
        contract: { kind: 'external', poNumber: 'PO-2', confirmationFileIds: [], internalPurpose: '', receiver: '', paymentMethod: 'OA', depositPercent: null, paymentNote: '', incoterm: '', deliveryPlace: '上海' },
        lines: [{ id: 'l-dom2', name: '外套', style: 'CN-2', img: 'coat', qty: 10, unit: '件', price: 113 }],
      },
      contract: { kind: 'external', poNumber: 'PO-2', confirmationFileIds: [], internalPurpose: '', receiver: '', paymentMethod: 'OA', depositPercent: null, paymentNote: '', incoterm: '', deliveryPlace: '上海' },
    },
  });
  st.orderLines.push({ id: 'l-dom2', orderId: 'o-dom2', name: '外套', style: 'CN-2', img: 'coat', qty: 10, unit: '件', price: 113, made: 0, qc: 0 });
  render();
  await click('开具国内发票');
  const dialog = getByRole(document.body, 'dialog', { name: '开具国内含税发票' });
  const text = dialog.textContent || '';
  const idxRate = text.indexOf('增值税率');
  const idxNet = text.indexOf('不含税金额');
  const idxTaxNo = text.indexOf('税务发票号');
  const idxNote = text.indexOf('备注');
  expect(idxRate).toBeGreaterThan(-1);
  expect(idxNet).toBeGreaterThan(idxRate);
  expect(idxTaxNo).toBeGreaterThan(idxNet);
  expect(idxNote).toBeGreaterThan(idxTaxNo);
});

it('W4: auto-selects sole bank account on manual receipt, focuses created receipt, and launches prefilled FxDialog with amount auto-sync', async () => {
  const st = store.value.state;
  st.bankAccounts = [
    { id: 'acc-usd', code: 'BA-001', name: '美元基本户', bankName: '中行', accountNo: '62220001', currency: 'USD', openingDate: '2026-01-01', openingBalance: 0 },
    { id: 'acc-eur', code: 'BA-002', name: '欧元基本户', bankName: '中行', accountNo: '62220002', currency: 'EUR', openingDate: '2026-01-01', openingBalance: 0 },
    { id: 'acc-cny', code: 'BA-003', name: '人民币户', bankName: '中行', accountNo: '62220003', currency: 'CNY', openingDate: '2026-01-01', openingBalance: 0 },
  ];
  st.receipts = [
    { id: 'r-old', code: 'BR-OLD', date: today(), payer: '旧客户', amount: 100, remaining: 100, currency: 'USD', ref: 'OLD-1', state: 'unmatched', accountId: 'acc-usd' },
  ];
  render();
  await click('登记到账');
  const drawer = getByRole(document.body, 'dialog', { name: '登记银行到账' });
  expect((getByLabelText(drawer, '收款入账账户') as HTMLSelectElement).value).toBe('acc-usd');
  // 切换币种到 EUR，自动联动唯一的 EUR 账户
  input('到账币种', 'EUR');
  expect((getByLabelText(drawer, '收款入账账户') as HTMLSelectElement).value).toBe('acc-eur');
  // 切回 USD 并保存新到账，保存后自动选中刚建流水
  input('到账币种', 'USD');
  expect((getByLabelText(drawer, '收款入账账户') as HTMLSelectElement).value).toBe('acc-usd');
  input('付款方', '新外币客户');
  input('到账金额', '250');
  input('银行参考号 / 附言', 'TT-NEW-250');
  await click('保存收款');
  const created = store.value.state.receipts.find((r: any) => r.ref === 'TT-NEW-250');
  expect(created).toBeTruthy();
  expect(created.accountId).toBe('acc-usd');
  // 右侧核销面板聚焦新流水，并显示入账账户、未结汇余额与「结汇入人民币户」入口
  expect(host.textContent).toContain(created.code);
  expect(host.textContent).toContain('BA-001 · 美元基本户');
  expect(host.textContent).toContain('250.00 USD');
  await click('结汇入人民币户');
  const fxDlg = getByRole(document.body, 'dialog', { name: '登记结汇' });
  expect((getByLabelText(fxDlg, '卖出账户') as HTMLSelectElement).value).toBe('acc-usd');
  expect((getByLabelText(fxDlg, '入账账户') as HTMLSelectElement).value).toBe('acc-cny');
  expect((getByLabelText(fxDlg, '卖出原币金额') as HTMLInputElement).value).toBe('250.00');
  expect((getByLabelText(fxDlg, `${created.code} 分配金额`) as HTMLInputElement).value).toBe('250.00');
  // 在 ReceiptLinksField 点击另一笔到账（BR-OLD）的「全额」，顶部卖出原币金额自动同步为合计 350.00
  const oldRow = getByLabelText(fxDlg, 'BR-OLD 分配金额').closest('.mist-row') as HTMLElement;
  await act(async () => getByRole(oldRow, 'button', { name: '全额' }).click());
  expect((getByLabelText(fxDlg, '卖出原币金额') as HTMLInputElement).value).toBe('350.00');
  // 手工修改顶部卖出原币金额后，不再被勾选联动覆盖
  input('卖出原币金额', '400');
  await act(async () => {
    const inp = getByLabelText(fxDlg, `${created.code} 分配金额`) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(inp, '100');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect((getByLabelText(fxDlg, '卖出原币金额') as HTMLInputElement).value).toBe('400');
});

it('W7: routes fx lock deep link to accounts without unknown-target warning and highlights lock with quick settle', async () => {
  const st = store.value.state;
  st.bankAccounts = [
    { id: 'acc-usd', code: 'BA-001', name: '美元户', bankName: '中行', accountNo: '62220001', currency: 'USD', openingDate: '2026-01-01', openingBalance: 1000 },
    { id: 'acc-cny', code: 'BA-002', name: '人民币户', bankName: '中行', accountNo: '62220002', currency: 'CNY', openingDate: '2026-01-01', openingBalance: 0 },
  ];
  st.fxRecords = [
    { id: 'fx-lock-1', code: 'FX-001', kind: 'lock', date: today(), bankName: '中行', currency: 'USD', amount: 500, rate: '7.15', localCurrency: 'CNY', localAmount: 3575, settleBy: today(), ref: 'LOCK-001', note: '', createdAt: new Date().toISOString(), actor: '财务' },
  ];
  route = { view: 'payment-vouchers', id: 'fx-lock-1', section: 'accounts' };
  render();
  expect(host.textContent).not.toContain('未找到目标票据或流水');
  const fxTable = getByRole(host, 'table', { name: '锁汇与结汇记录' });
  expect(fxTable.querySelector('[data-selected="true"]')?.textContent).toContain('FX-001');
  await click('立即交割');
  const dlg = getByRole(document.body, 'dialog', { name: '登记结汇' });
  expect((getByLabelText(dlg, '交割锁汇合同') as HTMLSelectElement).value).toBe('fx-lock-1');
});

it('W8: supports search, payer preference/filter, row full-fill, and due-date auto-fill in FinanceMultiAllocate', async () => {
  const st = store.value.state;
  st.receipts = [{ id: 'rc-m', code: 'BR-M', date: today(), payer: 'Alpha Co', amount: 150, remaining: 150, currency: 'USD', ref: 'TT-M', state: 'unmatched' }];
  st.invoices = [
    { id: 'inv-other', code: 'INV-OTHER', orderId: 'o1', order: 'SO-OTHER', customer: 'Beta Ltd', due: '2026-10-01', amount: 80, open: 80, currency: 'USD' },
    { id: 'inv-a2', code: 'INV-A2', orderId: 'o2', order: 'SO-A2', customer: 'Alpha Co', due: '2026-10-20', amount: 100, open: 100, currency: 'USD' },
    { id: 'inv-a1', code: 'INV-A1', orderId: 'o3', order: 'SO-A1', customer: 'Alpha Co', due: '2026-10-10', amount: 90, open: 90, currency: 'USD' },
  ];
  render();
  await click('多张 / 跨币种核销');
  const dlg = getByRole(document.body, 'dialog', { name: /核销到多张发票/ });
  // 默认优先显示本付款方 Alpha Co（按到期日 INV-A1 在 INV-A2 前，INV-OTHER 排最后）
  const rows = Array.from(dlg.querySelectorAll('[role="row"]')).slice(1).map(r => r.textContent || '');
  expect(rows[0]).toContain('INV-A1');
  expect(rows[1]).toContain('INV-A2');
  expect(rows[2]).toContain('INV-OTHER');
  // 切换「仅同客户」筛选后隐藏 Beta Ltd
  await act(async () => getByRole(dlg, 'button', { name: /仅同客户/ }).click());
  expect(dlg.textContent).not.toContain('INV-OTHER');
  // 一键「按到期日顺次填满」：150 USD 先填满 INV-A1 (90.00)，再填 INV-A2 (60.00)
  await act(async () => getByRole(dlg, 'button', { name: '按到期日顺次填满' }).click());
  expect((getByLabelText(dlg, 'INV-A1 核销金额') as HTMLInputElement).value).toBe('90.00');
  expect((getByLabelText(dlg, 'INV-A2 核销金额') as HTMLInputElement).value).toBe('60.00');
  // 清空后测试搜索与单行「全额」按钮
  await act(async () => getByRole(dlg, 'button', { name: '清空' }).click());
  const search = getByRole(dlg, 'textbox', { name: '搜索发票号、客户或订单号' }) as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'SO-A2');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(dlg.textContent).toContain('INV-A2');
  expect(dlg.textContent).not.toContain('INV-A1');
  await act(async () => getByRole(dlg, 'button', { name: '全额' }).click());
  expect((getByLabelText(dlg, 'INV-A2 核销金额') as HTMLInputElement).value).toBe('100.00');
});

it('displays and filters invoices by externalRef in both reconciliation candidates and invoice ledger', async () => {
  const st = store.value.state;
  (st.invoices[0] as any).externalRef = 'PRLS2612005';
  st.invoices.push({
    ...st.invoices[0],
    id: 'inv-second',
    code: 'INV-EUR-2',
    order: 'ORDER-2',
    externalRef: 'EXT-999',
  } as any);
  render();

  // 收款核销候选发票展示外部发票号并支持按外部发票号检索
  const choices = getByRole(host, 'radiogroup', { name: '选择待核销发票' });
  expect(choices.textContent).toContain('PRLS2612005');
  expect(choices.textContent).toContain('EXT-999');
  const candidateSearch = host.querySelector('input[placeholder*="外部发票号"]') as HTMLInputElement;
  expect(candidateSearch).toBeTruthy();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(candidateSearch, 'PRLS2612005');
    candidateSearch.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(choices.textContent).toContain('INV-EUR');
  expect(choices.textContent).not.toContain('INV-EUR-2');

  // 切换到发票台账 Tab，展示外部发票号并支持按外部发票号过滤与预览弹窗展示
  await act(async () => getByRole(host, 'tab', { name: /^发票/ }).click());
  const invTable = getByRole(host, 'table', { name: '发票' });
  expect(invTable.textContent).toContain('PRLS2612005');
  expect(invTable.textContent).toContain('EXT-999');
  const invSearch = host.querySelector('input[placeholder*="外部发票号"]') as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(invSearch, 'prls2612005');
    invSearch.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(invTable.textContent).toContain('INV-EUR');
  expect(invTable.textContent).not.toContain('INV-EUR-2');

  // 点击行打开预览弹窗应展示外部发票号
  const row = [...invTable.querySelectorAll<HTMLElement>('[role="row"][tabindex]')].find(r => r.textContent?.includes('INV-EUR'))!;
  await act(async () => row.click());
  const preview = getByRole(document.body, 'dialog', { name: 'INV-EUR' });
  expect(preview.textContent).toContain('外部发票号');
  expect(preview.textContent).toContain('PRLS2612005');
});

it('hides empty-state receipt creation and import buttons when user only has read-only finance access', () => {
  store.value.canWrite = false;
  store.value.state.receipts = [];
  render();
  for (const name of ['登记到账', '导入流水', '下载流水模板']) {
    expect(queryByRole(host, 'button', { name })).toBeNull();
  }
  expect(host.textContent).toContain('到账与核销明细');
  expect(host.textContent).not.toContain('核销到发票');
});

it('W13: filters receipts & payments with SearchField/Segmented, wraps money columns in mist-num, and auto-selects matching bank account on payment currency switch', async () => {
  const s = store.value.state;
  s.receipts = [
    { id: 'r-open', code: 'RC-OPEN', date: '2026-10-12', payer: 'Nordic Wool AB', amount: 5000, remaining: 5000, currency: 'USD', ref: 'TT-OPEN-1', state: 'unmatched' },
    { id: 'r-done', code: 'RC-DONE', date: '2026-10-10', payer: 'Alpine GmbH', amount: 2000, remaining: 0, currency: 'EUR', ref: 'TT-DONE-2', state: 'reconciled' },
  ];
  s.payments = [
    { id: 'p-1', code: 'PV-101', date: '2026-10-12', payee: '顺丰国际物流', amount: 1280.5, currency: 'CNY', ref: 'FREIGHT-01' },
    { id: 'p-2', code: 'PV-102', date: '2026-10-11', payee: 'Euro Freight', amount: 450, currency: 'EUR', ref: 'FREIGHT-02' },
  ];
  s.bankAccounts = [
    { id: 'acct-usd', code: 'BA-USD', name: '招商美元户', currency: 'USD', openingDate: '2026-01-01', openingBalance: 10000, accountNo: '62250001' } as any,
    { id: 'acct-eur', code: 'BA-EUR', name: '中行欧元户', currency: 'EUR', openingDate: '2026-01-01', openingBalance: 8000, accountNo: '62250002' } as any,
  ];
  render();

  // 1. 到账流水 SearchField + 「只看待核销 / 全部」切换
  const recvTable = getByRole(host, 'table', { name: '到账流水' });
  expect(recvTable.textContent).toContain('Nordic Wool AB');
  expect(recvTable.textContent).toContain('Alpine GmbH');
  await act(async () => getByRole(host, 'button', { name: /只看待核销/ }).click());
  expect(recvTable.textContent).toContain('Nordic Wool AB');
  expect(recvTable.textContent).not.toContain('Alpine GmbH');
  await act(async () => getByRole(host, 'button', { name: '全部' }).click());
  const recvSearch = host.querySelector('input[placeholder*="搜索流水号"]') as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(recvSearch, 'TT-DONE-2');
    recvSearch.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(recvTable.textContent).toContain('Alpine GmbH');
  expect(recvTable.textContent).not.toContain('Nordic Wool AB');

  // 2. 付款凭证 SearchField + mist-num 金额列
  await act(async () => getByRole(host, 'tab', { name: /^付款凭证/ }).click());
  const payTable = getByRole(host, 'table', { name: '付款凭证' });
  expect(payTable.querySelectorAll('.mist-num').length).toBeGreaterThanOrEqual(2);
  const paySearch = host.querySelector('input[placeholder*="搜索凭证号"]') as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(paySearch, '顺丰');
    paySearch.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(payTable.textContent).toContain('PV-101');
  expect(payTable.textContent).not.toContain('PV-102');

  // 3. 登记付款抽屉：打开自动选中唯一 USD 账户，切换币种至 EUR 自动选中唯一 EUR 账户，切至无账户的 GBP 时清空
  await act(async () => getByRole(host, 'button', { name: '登记付款' }).click());
  const drawer = getByRole(document.body, 'dialog', { name: '登记付款凭证' });
  const acctSelect = getByLabelText(drawer, '付款账户') as HTMLSelectElement;
  const curSelect = getByLabelText(drawer, '币种') as HTMLSelectElement;
  expect(acctSelect.value).toBe('acct-usd');
  act(() => {
    curSelect.value = 'EUR';
    curSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(acctSelect.value).toBe('acct-eur');
  act(() => {
    curSelect.value = 'GBP';
    curSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(acctSelect.value).toBe('');

  // 4. 发票 Tab：票面金额与未收余额均包 mist-num
  await act(async () => getByRole(host, 'tab', { name: /^发票/ }).click());
  const invTable = getByRole(host, 'table', { name: '发票' });
  expect(invTable.querySelectorAll('.mist-num').length).toBeGreaterThanOrEqual(2);
});

it('W58: guards reversal dialog edits with unsaved confirmation and provides clear-search empty state on invoices tab', async () => {
  const s = store.value.state;
  s.allocations = [{ id: 'alloc-1', receiptId: 'receipt', invoiceId: 'invoice', amount: 10, currency: 'EUR', actor: '财务', createdAt: '2026-10-12T08:00:00Z' }];
  render();

  // 1. 核销冲回弹窗未保存保护
  await click('核销冲回');
  const revDialog = getByRole(document.body, 'dialog', { name: '核销冲回' });
  input('冲回原因', '核错发票需更正');
  await act(async () => getByRole(revDialog, 'button', { name: '取消' }).click());
  const guardDialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => getByRole(guardDialog, 'button', { name: '继续编辑' }).click());
  expect(getByRole(document.body, 'dialog', { name: '核销冲回' })).toBeTruthy();
  await act(async () => getByRole(revDialog, 'button', { name: '取消' }).click());
  const guardDialog2 = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => getByRole(guardDialog2, 'button', { name: '放弃更改离开' }).click());
  expect(queryByRole(document.body, 'dialog', { name: '核销冲回' })).toBeNull();

  // 2. 发票列表搜索空态与清空搜索按钮
  await act(async () => getByRole(host, 'tab', { name: /^发票/ }).click());
  const invSearch = host.querySelector('input[placeholder*="搜索发票号"]') as HTMLInputElement;
  expect(invSearch).toBeTruthy();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(invSearch, 'NO-SUCH-INVOICE');
    invSearch.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.textContent).toContain('没有匹配的发票');
  await click('清空搜索');
  expect(invSearch.value).toBe('');
  expect(getByRole(host, 'table', { name: '发票' }).textContent).toContain('INV-EUR');
});

it('W67-Fix-C: hardens fmt, error state, drawer cancel/aria-label, 0 confidence, mist-finance-split, and multi-currency hints', async () => {
  expect(fmt(NaN, 2)).toBe('—');
  expect(fmt(Infinity, 2)).toBe('—');
  expect(fmt(-Infinity, 2)).toBe('—');
  expect(fmt(1234.5, 2)).toBe('1,234.50');

  // 1) !state with error renders FailureNotice + retry calling refresh
  const originalState = store.value.state;
  store.value.refresh.mockClear();
  store.value = { ...store.value, state: null, loading: false, error: '网络超时' };
  render();
  expect(host.textContent).toContain('网络超时');
  await act(async () => getByRole(host, 'button', { name: '重试' }).click());
  expect(store.value.refresh).toHaveBeenCalledTimes(1);

  // 2) Restore state with multi-currency allocations & overdue invoices + confidence 0
  const todayStr = today();
  store.value = { ...store.value, state: originalState, error: '' };
  const s = store.value.state;
  s.orders.push({ ...s.orders[0], id: 'o-usd', code: 'SO-USD', currency: 'USD' });
  s.invoices.push({ id: 'inv-usd', code: 'INV-USD', orderId: 'o-usd', order: 'SO-USD', customer: '客户', due: '2020-01-01', amount: 80, open: 80, currency: 'USD' });
  s.receipts[0] = { ...s.receipts[0], state: 'suggested', suggest: 'invoice', confidence: 0 };
  s.receipts.push({ id: 'r-usd', code: 'R-USD', date: todayStr, payer: '客户', amount: 25, remaining: 0, currency: 'USD', ref: 'USD-REF', state: 'matched' });
  s.allocations = [
    { id: 'al-eur', receiptId: 'receipt', invoiceId: 'invoice', amount: 10, currency: 'EUR', actor: '财务', createdAt: `${todayStr}T02:00:00Z` },
    { id: 'al-usd', receiptId: 'r-usd', invoiceId: 'inv-usd', amount: 25, currency: 'USD', actor: '财务', createdAt: `${todayStr}T02:00:00Z` },
  ];
  render();

  const split = host.querySelector('.mist-detail.mist-finance-split') as HTMLElement;
  expect(split).toBeTruthy();
  expect(split.getAttribute('style') ?? '').not.toContain('grid-template-columns');
  expect(getByRole(host, 'button', { name: '登记付款' })).toBeTruthy();
  expect(host.textContent).toContain('0% 匹配');
  expect(host.textContent).toContain('25.00 USD');
  expect(host.textContent).toContain('80.00 USD');

  // 3) 登记到账 / 登记付款 抽屉均提供取消按钮且付款日期/附言具 aria-label
  await click('登记到账');
  const recvDrawer = getByRole(document.body, 'dialog', { name: '登记银行到账' });
  await act(async () => getByRole(recvDrawer, 'button', { name: '取消' }).click());
  expect(queryByRole(document.body, 'dialog', { name: '登记银行到账' })).toBeNull();

  await click('登记付款');
  const payDrawer = getByRole(document.body, 'dialog', { name: '登记付款凭证' });
  expect(getByLabelText(payDrawer, '付款日期')).toBeTruthy();
  expect(getByLabelText(payDrawer, '附言')).toBeTruthy();
  await act(async () => getByRole(payDrawer, 'button', { name: '取消' }).click());
  expect(queryByRole(document.body, 'dialog', { name: '登记付款凭证' })).toBeNull();

  // 4) 作废发票时间按 Asia/Shanghai 格式化
  store.value = {
    ...store.value,
    state: {
      ...s,
      invoices: s.invoices.map((inv: any, idx: number) =>
        idx === 0 ? { ...inv, voidedAt: '2026-10-12T18:30:00.000Z', voidReason: '开错' } : inv,
      ),
    },
  };
  route = { view: 'payment-vouchers', id: 'invoice' };
  render();
  const invDlg = getByRole(document.body, 'dialog', { name: 'INV-EUR' });
  expect(invDlg.textContent).toContain('02:30:00');
  expect(invDlg.textContent).not.toContain('18:30:00Z');
});

it('W82-Fix-C: enforces 2-decimal precision on manual receipt/payment/funding and trims payment payee/ref', async () => {
  route = { view: 'payment-vouchers' };
  render();
  // Manual payment: rejects 3 decimals, trims payee and ref on valid submit
  await click('登记付款');
  let payDrawer = getByRole(document.body, 'dialog', { name: '登记付款凭证' });
  input('收款方', '  Demo Vendor  ');
  input('金额', '10.123');
  input('附言', '  PAY-REF-1  ');
  await click('保存付款');
  expect(store.value.run).not.toHaveBeenCalled();
  expect(payDrawer.textContent).toContain('最多两位小数');

  input('金额', '10.25');
  await click('保存付款');
  expect(store.value.run).toHaveBeenCalledWith(expect.objectContaining({
    type: 'finance.payment.save',
    payload: expect.objectContaining({ payee: 'Demo Vendor', ref: 'PAY-REF-1', amount: 10.25 }),
  }));

  // Manual receipt: rejects 3 decimals
  store.value.run.mockClear();
  await click('登记到账');
  const recvDrawer = getByRole(document.body, 'dialog', { name: '登记银行到账' });
  input('付款方', 'Demo Payer');
  input('到账金额', '12.345');
  await click('保存收款');
  expect(store.value.run).not.toHaveBeenCalled();
  expect(recvDrawer.textContent).toContain('最多两位小数');

  // financeAllocationAmount exact precision boundary
  expect(financeAllocationAmount('0.30', 0.3)).toBe(0.3);
  expect(financeAllocationAmount('1.005', 2)).toBeNull();
});

it('W103: paginates receipts, payments and invoices at 20 rows per page and resets to page 1 on filter or tab change', async () => {
  const s = store.value.state;
  const d = today();
  s.receipts = Array.from({ length: 23 }, (_, i) => ({
    id: `rc-${i + 1}`,
    code: `R-${String(i + 1).padStart(3, '0')}`,
    date: d,
    payer: i === 22 ? 'SpecialPayer' : `Payer-${i + 1}`,
    amount: 100 + i,
    remaining: 100 + i,
    currency: 'EUR',
    ref: `REF-${i + 1}`,
    state: 'unmatched',
  }));
  s.payments = Array.from({ length: 22 }, (_, i) => ({
    id: `pay-${i + 1}`,
    code: `PAY-${String(i + 1).padStart(3, '0')}`,
    date: d,
    payee: `Vendor-${i + 1}`,
    amount: 50,
    currency: 'EUR',
    ref: `PREF-${i + 1}`,
  }));
  s.invoices = Array.from({ length: 21 }, (_, i) => ({
    id: `inv-${i + 1}`,
    code: `INV-${String(i + 1).padStart(3, '0')}`,
    orderId: 'o',
    order: 'ORDER',
    customer: `Client-${i + 1}`,
    due: d,
    amount: 100,
    open: 100,
    currency: 'EUR',
  }));
  render();

  const receiptTable = () => getByRole(host, 'table', { name: '到账流水' });
  expect(getAllByRole(receiptTable(), 'row').slice(1)).toHaveLength(20);
  expect(receiptTable().textContent).toContain('23 笔流水');
  expect(receiptTable().textContent).toContain('1 / 2');
  expect(receiptTable().textContent).not.toContain('REF-23');

  // 翻到第 2 页显示余下 3 笔，且顶部统计栏仍基于全量 23 笔
  await act(async () => getByRole(receiptTable(), 'button', { name: '下一页' }).click());
  expect(getAllByRole(receiptTable(), 'row').slice(1)).toHaveLength(3);
  expect(receiptTable().textContent).toContain('REF-23');
  expect(receiptTable().textContent).toContain('2 / 2');
  const pendingCard = [...host.querySelectorAll<HTMLElement>('.mist-sumbar > div')].find(el => el.textContent?.includes('待核销到账'));
  expect(pendingCard?.textContent).toContain('23 笔流水');
  const unclaimedCard = [...host.querySelectorAll<HTMLElement>('.mist-sumbar > div')].find(el => el.textContent?.includes('未认领'));
  expect(unclaimedCard?.textContent).toContain('23');

  // 搜索筛选重置回第 1 页，仅匹配 1 条时隐藏分页器；清空搜索恢复 >20 条后页码必须仍是 1 / 2
  const receiptSearch = host.querySelector<HTMLInputElement>('input[placeholder*="流水号"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(receiptSearch, 'SpecialPayer');
    receiptSearch.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(getAllByRole(receiptTable(), 'row').slice(1)).toHaveLength(1);
  expect(queryByRole(receiptTable(), 'button', { name: '下一页' })).toBeNull();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(receiptSearch, '');
    receiptSearch.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(getAllByRole(receiptTable(), 'row').slice(1)).toHaveLength(20);
  expect(receiptTable().textContent).toContain('1 / 2');

  // 切回付款凭证 Tab，page 已重置回 1 并显示 20 条
  await act(async () => getByRole(host, 'tab', { name: /付款凭证/ }).click());
  const payTable = () => getByRole(host, 'table', { name: '付款凭证' });
  expect(getAllByRole(payTable(), 'row').slice(1)).toHaveLength(20);
  expect(payTable().textContent).toContain('1 / 2');
  await act(async () => getByRole(payTable(), 'button', { name: '下一页' }).click());
  expect(getAllByRole(payTable(), 'row').slice(1)).toHaveLength(2);
  expect(payTable().textContent).toContain('PAY-022');

  // 切到发票 Tab，自动重置回第 1 页
  await act(async () => getByRole(host, 'tab', { name: /发票/ }).click());
  const invTable = () => getByRole(host, 'table', { name: '发票' });
  expect(getAllByRole(invTable(), 'row').slice(1)).toHaveLength(20);
  expect(invTable().textContent).toContain('1 / 2');
  await act(async () => getByRole(invTable(), 'button', { name: '下一页' }).click());
  expect(getAllByRole(invTable(), 'row').slice(1)).toHaveLength(1);
  expect(invTable().textContent).toContain('INV-021');
});

it('W104: sorts full receipt and invoice lists before pagination and uses mutex reset/clamp', async () => {
  const s = store.value.state;
  const d = today();
  // 45 receipts: 3 pages; item 22 has largest amount (999,999.00) on page 2; 25 match "MATCH-"
  s.receipts = Array.from({ length: 45 }, (_, i) => ({
    id: `rc-${i + 1}`,
    code: `R-${String(i + 1).padStart(3, '0')}`,
    date: d,
    payer: i === 21 ? 'PAYER-MAX-22' : i < 25 ? `MATCH-Payer-${i + 1}` : `Other-Payer-${i + 1}`,
    amount: i === 21 ? 999999 : 100 + i,
    remaining: i === 21 ? 999999 : 100 + i,
    currency: 'EUR',
    ref: `REF-${i + 1}`,
    state: 'unmatched',
  }));
  // 22 invoices: item 22 has largest amount (888,888.00) and open balance (777,777.00) on page 2
  s.invoices = Array.from({ length: 22 }, (_, i) => ({
    id: `inv-${i + 1}`,
    code: i === 21 ? 'INV-MAX-22' : `INV-${String(i + 1).padStart(3, '0')}`,
    orderId: 'o',
    order: 'ORDER',
    customer: `Client-${i + 1}`,
    due: d,
    amount: i === 21 ? 888888 : 100 + i,
    open: i === 21 ? 777777 : 100 + i,
    currency: 'EUR',
  }));
  render();

  const receiptTable = () => getByRole(host, 'table', { name: '到账流水' });
  const receiptRows = () => getAllByRole(receiptTable(), 'row').slice(1);
  // 初始第 1 页看不到第 2 页的最大金额流水
  expect(receiptRows()[0].textContent).not.toContain('PAYER-MAX-22');

  // 点击「金额」升序 -> 再点击降序：第 2 页最大金额立即浮到第 1 页第 1 行
  await act(async () => getByRole(receiptTable(), 'columnheader', { name: '金额' }).click());
  expect(getByRole(receiptTable(), 'columnheader', { name: '金额' }).getAttribute('aria-sort')).toBe('ascending');
  await act(async () => getByRole(receiptTable(), 'columnheader', { name: '金额' }).click());
  expect(getByRole(receiptTable(), 'columnheader', { name: '金额' }).getAttribute('aria-sort')).toBe('descending');
  expect(receiptRows()[0].textContent).toContain('PAYER-MAX-22');
  expect(receiptRows()[0].textContent).toContain('999,999.00');

  // 清除排序并验证互斥 reset/clamp：从第 3 页筛选出 25 条（2 页）必须回到 1 / 2 而非被 clamp 成 2 / 2
  await act(async () => getByRole(receiptTable(), 'columnheader', { name: '金额' }).click());
  await act(async () => getByRole(receiptTable(), 'button', { name: '下一页' }).click());
  await act(async () => getByRole(receiptTable(), 'button', { name: '下一页' }).click());
  expect(receiptTable().textContent).toContain('3 / 3');
  const receiptSearch = host.querySelector<HTMLInputElement>('input[placeholder*="流水号"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(receiptSearch, 'MATCH-');
    receiptSearch.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(receiptTable().textContent).toContain('1 / 2');

  // 切换到「发票」Tab：验证票面金额 / 未收余额全量降序排序把第 2 页 INV-MAX-22 拉到第 1 页第 1 行
  await act(async () => getByRole(host, 'tab', { name: /发票/ }).click());
  const invTable = () => getByRole(host, 'table', { name: '发票' });
  const invRows = () => getAllByRole(invTable(), 'row').slice(1);
  expect(invRows()[0].textContent).not.toContain('INV-MAX-22');
  await act(async () => getByRole(invTable(), 'columnheader', { name: '未收余额' }).click());
  await act(async () => getByRole(invTable(), 'columnheader', { name: '未收余额' }).click());
  expect(invRows()[0].textContent).toContain('INV-MAX-22');
  expect(invRows()[0].textContent).toContain('777,777.00');
  await act(async () => getByRole(invTable(), 'columnheader', { name: '票面金额' }).click());
  await act(async () => getByRole(invTable(), 'columnheader', { name: '票面金额' }).click());
  expect(invRows()[0].textContent).toContain('INV-MAX-22');
  expect(invRows()[0].textContent).toContain('888,888.00');
});

it('W149: locks open-time expectedRevision (including 0) for dialogs, retains on failure retry, advances via receipt, consumes stale revisions, and omits invalid revisions', async () => {
  const run = store.value.run;
  store.value.workspace = { id: 'space-a', ownerId: 'owner-a', revision: 0 };
  render();

  // 1) Open receipt drawer at revision 0; background bump to 5 ignored while open
  await click('登记到账');
  store.value.workspace = { id: 'space-a', ownerId: 'owner-a', revision: 5 };
  render();
  input('付款方', '测试付款方');
  input('到账金额', '100');
  run.mockRejectedValueOnce(new Error('临时错误'));
  await click('保存收款');
  expect(run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'finance.importReceipts' }),
    { expectedRevision: 0 },
  );

  // 2) Failure retains drawer and original revision 0 on retry; receipt advances monotonic revision to 6
  run.mockResolvedValueOnce({ requestId: 'req-1', revision: 6, result: { imported: 0 } });
  await click('保存收款');
  expect(run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'finance.importReceipts' }),
    { expectedRevision: 0 },
  );

  // 3) Inline confirm uses live monotonic revision 6 even while prop is 5; missing receipt revision consumes 6
  await act(async () => getByRole(host, 'radio', { name: /INV-EUR/ }).click());
  run.mockResolvedValueOnce({ requestId: 'req-2', result: {} });
  await click('确认核销');
  expect(run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'finance.reconcile' }),
    { expectedRevision: 6 },
  );

  // 4) Stale revision 6 omitted; strictly greater 7 clears consumed and sends 7
  store.value.workspace = { id: 'space-a', ownerId: 'owner-a', revision: 6 };
  render();
  run.mockResolvedValueOnce({ requestId: 'req-3', result: {} });
  await click('确认核销');
  expect(run.mock.calls.at(-1)?.length).toBe(1);

  store.value.workspace = { id: 'space-a', ownerId: 'owner-a', revision: 7 };
  render();
  run.mockResolvedValueOnce({ requestId: 'req-4', result: {} });
  await click('确认核销');
  expect(run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'finance.reconcile' }),
    { expectedRevision: 7 },
  );

  // 5) Scope switch clears consumed/monotonic refs; invalid revision (-1) stays single-arg
  store.value.workspace = { id: 'space-b', ownerId: 'owner-b', revision: -1 };
  render();
  await act(async () => getByRole(host, 'radio', { name: /INV-EUR/ }).click());
  run.mockResolvedValueOnce({ requestId: 'req-5', result: {} });
  await click('确认核销');
  expect(run.mock.calls.at(-1)?.length).toBe(1);
});

it('W149-R2: isolates A->B->A in-flight execute, closes drawer on session switch, works under StrictMode, and recaptures previewInvoice on direct invoice switch', async () => {
  const renderStrict = () => act(() => root.render(
    <React.StrictMode>
      <MistRoot><ToastProvider><Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}><FinancePage /></Nav.Provider></ToastProvider></MistRoot>
    </React.StrictMode>,
  ));
  store.value.workspace = { id: 'space-a', ownerId: 'owner-a', revision: 2 };
  store.value.sessionKey = 'sess-1';
  store.value.state.invoices.push({
    ...store.value.state.invoices[0],
    id: 'invoice-b',
    code: 'INV-B',
    financeStatus: 'pending',
    open: 0,
  });
  store.value.state.invoices[0].financeStatus = 'pending';
  store.value.state.invoices[0].open = 0;

  // 1) StrictMode + session switch closes open receipt drawer
  renderStrict();
  await click('登记到账');
  expect(document.body.querySelector('input[aria-label="付款方"]')).toBeTruthy();
  store.value.sessionKey = 'sess-2';
  renderStrict();
  expect(document.body.querySelector('input[aria-label="付款方"]')).toBeNull();

  // 2) A -> B -> A in-flight execute does not pollute revision or close new dialog
  let resolveOld!: (v: any) => void;
  store.value.run.mockImplementationOnce(() => new Promise(r => { resolveOld = r; }));
  store.value.workspace = { id: 'space-a', ownerId: 'owner-a', revision: 4 };
  renderStrict();
  await click('登记到账');
  input('付款方', '旧会话付款方');
  input('到账金额', '80');
  await click('保存收款');
  store.value.workspace = { id: 'space-b', ownerId: 'owner-b', revision: 1 };
  renderStrict();
  store.value.workspace = { id: 'space-a', ownerId: 'owner-a', revision: 4 };
  renderStrict();
  await act(async () => { resolveOld({ requestId: 'old-a', revision: 99, result: { imported: 1 } }); });
  // Next open captures 4 (NOT leaked 99 from discarded A->B->A request)
  await click('登记到账');
  input('付款方', '新会话付款方');
  input('到账金额', '50');
  store.value.run.mockResolvedValueOnce({ requestId: 'new-a', revision: 5, result: { imported: 0 } });
  await click('保存收款');
  expect(store.value.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'finance.importReceipts' }),
    { expectedRevision: 4 },
  );

  // 3) previewInvoice direct route switch (invoice -> invoice-b) recaptures opening revision
  route = { view: 'payment-vouchers', id: 'invoice' };
  store.value.workspace = { id: 'space-a', ownerId: 'owner-a', revision: 10 };
  renderStrict();
  route = { view: 'payment-vouchers', id: 'invoice-b' };
  store.value.workspace = { id: 'space-a', ownerId: 'owner-a', revision: 15 };
  renderStrict();
  store.value.run.mockResolvedValueOnce({ requestId: 'inv-confirm', revision: 16, result: {} });
  await click('确认应收');
  expect(store.value.run).toHaveBeenLastCalledWith(
    { type: 'finance.receivable.confirm', payload: { invoiceId: 'invoice-b' } },
    { expectedRevision: 15 },
  );
});

it('W166: surfaces failures inside suggestConfirm and previewInvoice dialogs and clears stale page failure before opening', async () => {
  const s = store.value.state;
  s.receipts[0] = { ...s.receipts[0], state: 'suggested', suggest: 'invoice', confidence: 92 };
  s.invoices[0] = { ...s.invoices[0], financeStatus: 'confirmed', open: 100 };
  route = { view: 'payment-vouchers' };
  render();

  // Trigger a stale page-level failure via inline reconcile, then verify suggestConfirm opens clean.
  store.value.run.mockClear();
  store.value.run.mockRejectedValueOnce(new Error('页面旧错-建议'));
  await click('确认核销');
  expect(store.value.run).toHaveBeenCalledTimes(1);
  await click('核对并采纳');
  const suggestDlg = getByRole(document.body, 'dialog', { name: '采纳匹配建议' });
  expect(suggestDlg.textContent).not.toContain('页面旧错-建议');
  store.value.run.mockRejectedValueOnce(new Error('批量核销失败'));
  await act(async () => getByRole(suggestDlg, 'button', { name: /核销 1 笔/ }).click());
  expect(store.value.run).toHaveBeenCalledTimes(2);
  expect(suggestDlg.textContent).toContain('批量核销失败');
  await act(async () => getByRole(suggestDlg, 'button', { name: '取消' }).click());

  // Add an allocation row so 查看核销票据 is rendered, trigger a stale page-level failure, then open previewInvoice.
  store.value = { ...store.value, state: { ...s, allocations: [{ id: 'al-w166', receiptId: 'receipt', invoiceId: 'invoice', amount: 10, currency: 'EUR', actor: '财务', createdAt: `${today()}T02:00:00Z` }] } };
  render();
  input('本次核销金额', '10');
  store.value.run.mockClear();
  store.value.run.mockRejectedValueOnce(new Error('页面旧错-明细'));
  await click('确认核销');
  expect(store.value.run).toHaveBeenCalledTimes(1);
  await click('查看核销票据');
  let previewDlg = getByRole(document.body, 'dialog', { name: 'INV-EUR' });
  expect(previewDlg.textContent).not.toContain('页面旧错-明细');
  await act(async () => getByRole(previewDlg, 'button', { name: '关闭' }).click());

  // Trigger a stale page-level failure, then verify previewInvoice opened via invoices tab row click clears it.
  store.value.run.mockClear();
  store.value.run.mockRejectedValueOnce(new Error('页面旧错-列表'));
  await click('确认核销');
  expect(store.value.run).toHaveBeenCalledTimes(1);
  await act(async () => getByRole(host, 'tab', { name: /^发票/ }).click());
  const invTable = getByRole(host, 'table', { name: '发票' });
  await act(async () => getAllByRole(invTable, 'row')[1].click());
  previewDlg = getByRole(document.body, 'dialog', { name: 'INV-EUR' });
  expect(previewDlg.textContent).not.toContain('页面旧错-列表');
  await act(async () => getByRole(previewDlg, 'button', { name: '关闭' }).click());

  store.value = { ...store.value, state: { ...s, invoices: s.invoices.map((inv: any, idx: number) => idx === 0 ? { ...inv, financeStatus: 'pending', open: 0 } : inv) } };
  store.value.run.mockClear();
  store.value.run.mockRejectedValueOnce(new Error('应收确认失败'));
  route = { view: 'payment-vouchers', id: 'invoice' };
  render();
  previewDlg = getByRole(document.body, 'dialog', { name: 'INV-EUR' });
  await act(async () => getByRole(previewDlg, 'button', { name: '确认应收' }).click());
  expect(store.value.run).toHaveBeenCalledTimes(1);
  expect(previewDlg.textContent).toContain('应收确认失败');
});

it('W178: preserves dynamic Select labels, Dialog metadata, import DataTable cells, and raw Banner failure in en-US', async () => {
  const { setInterfaceLanguage, ensureEnglishCatalogue } = await import('../../../../services/interfaceLanguage');
  try {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');

    const s = store.value.state;
    s.customers = [{ id: 'cust-178', name: '确认关闭', currency: 'EUR' }] as any;
    s.orders = [{ ...s.orders[0], id: 'ord-178', code: '保存', customerId: 'cust-178', customer: '确认关闭', currency: 'EUR' }];
    s.invoices = [{ ...s.invoices[0], id: 'inv-178', code: '状态', orderId: 'ord-178', order: '保存', customer: '确认关闭', financeStatus: 'pending', open: 0 }];
    s.bankAccounts = [{
      id: 'ba-178',
      code: 'BA-178',
      name: '取消',
      bankName: 'ACME Bank',
      accountNo: '1234567890',
      currency: 'EUR',
      openingDate: '2026-01-01',
      openingBalance: 100,
    }] as any;

    // 1. Receipt drawer account Select preserves account name '取消' while placeholder translates
    render();
    await click('Record receipt');
    const drawer = getByRole(document.body, 'dialog', { name: 'Record bank receipt' });
    const currencySel = getByLabelText(drawer, 'Receipt currency') as HTMLSelectElement;
    act(() => {
      currencySel.value = 'EUR';
      currencySel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const drawerSel = getByLabelText(drawer, 'Receiving bank account') as HTMLSelectElement;
    const drawerOpts = [...drawerSel.options].map(o => o.textContent || '');
    expect(drawerOpts.some(t => t.includes('BA-178') && t.includes('取消'))).toBe(true);
    expect(drawerOpts.some(t => t.includes('Cancel'))).toBe(false);
    // 1a. Local static validation message translates in en-US
    await act(async () => getByRole(drawer, 'button', { name: 'Save receipt' }).click());
    expect(drawer.querySelector('.mist-banner p')?.textContent).toBe('Enter receipt date, payer, and a positive amount with up to two decimal places.');
    await act(async () => getByRole(drawer, 'button', { name: 'Cancel' }).click());

    // 2. Preview invoice dialog title ('状态') and Banner raw failure ('保存') stay verbatim
    store.value.run = vi.fn().mockRejectedValueOnce(new Error('保存'));
    route = { view: 'payment-vouchers', id: 'inv-178' };
    render();
    const previewDlg = getByRole(document.body, 'dialog');
    expect(previewDlg.querySelector('.mist-h2')?.textContent).toBe('状态');
    await act(async () => getByRole(previewDlg, 'button', { name: 'Confirm receivable' }).click());
    expect(previewDlg.querySelector('.mist-banner p')?.textContent).toBe('保存');
    await act(async () => getByRole(previewDlg, 'button', { name: 'Close' }).click());

    // 3. Import bank CSV dialog: description (fileName), Select account, DataTable payer/ref, and Banner raw failure stay verbatim
    store.value.run = vi.fn().mockRejectedValueOnce(new Error('保存'));
    route = { view: 'payment-vouchers' };
    render();
    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement;
    const csv = 'date,payer,amount,currency,ref\n2026-02-01,确认关闭,50.00,EUR,状态\n';
    const file = new File([csv], '保存', { type: 'text/csv' });
    Object.defineProperty(file, 'text', { value: async () => csv });
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] });
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })); });
    const importDlg = getByRole(document.body, 'dialog', { name: 'Import bank transactions' });
    expect(importDlg.querySelector('[id$="-description"]')?.textContent).toBe('保存');
    const importAcctSel = getByLabelText(importDlg, 'Credited Account') as HTMLSelectElement;
    expect([...importAcctSel.options].some(o => (o.textContent || '').includes('取消'))).toBe(true);
    expect([...importAcctSel.options].some(o => (o.textContent || '').includes('Cancel'))).toBe(false);
    const importTable = getByRole(importDlg, 'table', { name: 'Import bank transactions' });
    expect(importTable.textContent).toContain('确认关闭');
    expect(importTable.textContent).not.toContain('Confirm close');
    expect(importTable.textContent).toContain('状态');
    expect(importTable.textContent).not.toContain('Status');
    await act(async () => getByRole(importDlg, 'button', { name: /Confirm import/i }).click());
    expect(importDlg.querySelector('.mist-banner p')?.textContent).toBe('保存');
  } finally {
    setInterfaceLanguage('zh-CN');
  }
});

it('W5-C: syncs route.id with keepScroll on receipt selection and invoice preview, and guides empty invoice tab', async () => {
  const s = store.value.state;
  s.receipts.push({ id: 'receipt-2', code: 'R-EUR-2', date: today(), payer: '客户二', amount: 80, remaining: 80, currency: 'EUR', ref: '二号流水', state: 'unmatched' });
  route = { view: 'payment-vouchers', section: 'receivables' };
  render();
  go.mockClear();
  const receiptRows = getAllByRole(getByRole(host, 'table', { name: '到账流水' }), 'row');
  await act(async () => receiptRows[2].click());
  expect(go).toHaveBeenCalledWith('payment-vouchers', 'receipt-2', { section: 'receivables' }, { keepScroll: true });

  // Switch to invoice tab and open/close invoice preview -> syncs and clears route.id preserving section
  await act(async () => getByRole(host, 'tab', { name: /发票/ }).click());
  go.mockClear();
  const invRows = getAllByRole(getByRole(host, 'table', { name: '发票' }), 'row');
  await act(async () => invRows[1].click());
  expect(go).toHaveBeenCalledWith('payment-vouchers', 'invoice', { section: 'receivables' }, { keepScroll: true });
  const previewDlg = getByRole(document.body, 'dialog', { name: 'INV-EUR' });
  go.mockClear();
  await act(async () => getByRole(previewDlg, 'button', { name: '关闭' }).click());
  expect(go).toHaveBeenCalledWith('payment-vouchers', undefined, { section: 'receivables' }, { keepScroll: true });

  // Empty invoice tab shows concise prerequisite guidance and jump button
  s.invoices = [];
  route = { view: 'payment-vouchers' };
  render();
  await act(async () => getByRole(host, 'tab', { name: /发票/ }).click());
  expect(host.textContent).toContain('签发出口 CI 或开具国内发票后显示');
  go.mockClear();
  await act(async () => getByRole(host, 'button', { name: '前往货运管理' }).click());
  expect(go).toHaveBeenCalledWith('shipments');
});
