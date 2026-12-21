// @vitest-environment jsdom
import {materialDeliveryFixture} from '../../../../../server/src/mist/__tests__/materialDelivery';
import {financialMaterialCostBasis} from '../../../../../server/src/shared/mistInternalFabric';
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {getByRole,getAllByRole,getByLabelText} from '@testing-library/dom';
import {MistRoot} from '../../../../../components/mist';
import {createMistState} from '../../../../../server/src/shared/mistWorkspace';
import {Nav} from '../../nav';
const store=vi.hoisted(()=>({w:null as any,write:true,denied:new Set<string>(),sessionKey:'cost-s1',local:undefined as boolean|undefined,canAccessOrders:true,csv:vi.fn()}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>store.w}));
vi.mock('../../runtime/auth', () => { const useMistSession = ()=>({user:{id:'actor'},sessionKey:store.sessionKey,localMode:store.local,hasPermission:(p:string)=>store.write && !store.denied.has(p),canAccessView:(v:unknown)=>v==='orders'?store.canAccessOrders:true}); return { useMistSession, useOptionalMistSession: useMistSession }; });
vi.mock('./ModuleWorkbench',()=>({downloadModuleCsv:store.csv}));
import {CostPage} from './CostPage';
import {costEvidenceRows,costOrderEvidence} from './CostEvidence';
let host:HTMLElement,root:Root,route:any;const go=vi.fn();
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
function render(){act(()=>root.render(<MistRoot><Nav.Provider value={{route,go,theme:'light',toggleTheme:vi.fn(),openAI:vi.fn(),openPalette:vi.fn()}}><CostPage reference={<p>原参考成本子页</p>}/></Nav.Provider></MistRoot>));}
async function click(name:string){await act(async()=>getAllByRole(document.body,'button',{name,exact:true})[0].click());}
function field(name:string,value:string){const e=getByLabelText(host,name) as HTMLInputElement;act(()=>{Object.getOwnPropertyDescriptor(e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value')!.set!.call(e,value);e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));});}
function search(value:string){const e=host.querySelector('input')!;act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(e,value);e.dispatchEvent(new Event('input',{bubbles:true}));});}
beforeEach(()=>{let n=0;const state=createMistState({id:()=>`id-${++n}`,now:'2026-10-14T00:00:00Z',actorName:'验收'},'empty');state.orders=[{id:'order',code:'SO-ONE',customerId:'client',customer:'客户甲',amount:100,currency:'USD',owner:'负责人'},{id:'other',code:'SO-TWO',customerId:'other-client',customer:'客户乙',amount:999,currency:'EUR',owner:'其他'}] as any;state.platform.boms=[{id:'ref',code:'BOM-OLD',orderId:'order',description:'旧版单位参考 CNY/件',currency:'CNY',total:4,lines:[],labor:1,overhead:0,state:'Confirmed',createdAt:'2026-10-01'},{id:'draft',code:'BOM-DRAFT',orderId:'order',description:'草稿',currency:'CNY',total:999,lines:[],labor:0,overhead:0,state:'Draft',createdAt:'2026-10-01'}];state.fulfillment.purchases=[{id:'purchase',code:'PO-ONE',orderId:'order',quantity:3,price:0.1,currency:'CNY',state:'approved',supplier:'工厂',description:'已批'},{id:'draft-purchase',code:'PO-DRAFT',orderId:'order',quantity:1,price:999,currency:'CNY',state:'draft'},{id:'usd',code:'PO-USD',orderId:'order',quantity:2,price:5,currency:'USD',state:'approved'},{id:'other-po',code:'PO-OTHER',orderId:'other',quantity:1,price:999,currency:'USD',state:'approved'}] as any;state.invoices=[{id:'invoice',code:'INV-A',orderId:'order',order:'SO-ONE',customer:'客户甲',due:'2026-10-01',amount:100,open:10,currency:'USD'},{id:'voided',code:'INV-VOID',orderId:'order',order:'SO-ONE',customer:'客户甲',due:'2026-10-01',amount:999,open:0,currency:'USD',voidedAt:'2026-10-02'}];state.payments=[{id:'payment',code:'PAY-ONE',date:'2026-10-14',payee:'工厂',ref:'SO-ONE 同名不能匹配',amount:2,currency:'CNY'}];store.w={state,workspace:{id:'space'},loading:false,saving:false,pending:null,error:'',run:vi.fn(),refresh:vi.fn(),recover:vi.fn()};store.write=true;store.denied=new Set();store.sessionKey='cost-s1';store.canAccessOrders=true;store.csv.mockReset();go.mockReset().mockImplementation((view,id,target)=>{route={view,id,...target};render();});route={view:'bom'};host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});
it.each(['orders','sources','period'])('does not turn unread %s cost data into empty evidence, zero accounting or an export',section=>{
 const original=store.w.state;route.section=section;store.w={...store.w,state:null,loading:false,error:'读取失败',refresh:vi.fn()};render();expect(host.textContent).toContain('核算数据未读取');expect(host.querySelector('[role="table"]')).toBeNull();expect(host.textContent).not.toContain('已核算订单');expect(getAllByRole(host,'button').some(b=>b.textContent==='导出当前证据')).toBe(false);
 store.w={...store.w,state:original,loading:false,error:''};render();expect(host.textContent).not.toContain('核算数据未读取');expect(host.textContent).toContain('成本与利润核算');expect(store.w.run).not.toHaveBeenCalled();
});
it('keeps the original request recovery available while cost data has not yet been read',async()=>{
 store.w={...store.w,state:null,loading:true,error:'',refresh:vi.fn(),pending:null};render();expect(host.textContent).toContain('正在读取核算数据');expect((getByRole(host,'button',{name:'刷新',exact:true})as HTMLButtonElement).disabled).toBe(true);
 store.w={...store.w,loading:false,pending:{kind:'command',requestId:'original-cost-request'},recover:vi.fn().mockResolvedValue({result:{}})};render();await click('核对原请求');expect(store.w.recover).toHaveBeenCalledOnce();expect(store.w.run).not.toHaveBeenCalled();
});
it('defaults to order-led accounting, not a BOM creation form',()=>{render();expect(getByRole(host,'heading',{name:'成本与利润核算'})).toBeTruthy();expect(getByRole(host,'table',{name:'订单核算'})).toBeTruthy();expect(host.textContent).not.toContain('原参考成本子页');expect(store.w.run).not.toHaveBeenCalled();});
it('keeps legacy reference deep links intact and never reinterprets a BOM id as an order',async()=>{route.id='ref';await act(async()=>render());expect(go).toHaveBeenLastCalledWith('bom','ref',{section:'reference',customerId:undefined});expect(host.textContent).toContain('原参考成本子页');expect(host.textContent).not.toContain('订单核算');});
it('groups approved commitments exactly by original currency, excluding other orders and drafts',()=>{const order=costOrderEvidence(store.w.state)[0];expect(order.commitments).toEqual([{currency:'CNY',amount:0.3},{currency:'USD',amount:10}]);expect(order.referenceCount).toBe(1);expect(order.receivableCount).toBe(1);});
it('does not multiply unit references into order costs or merge them with commitments',()=>{const order=costOrderEvidence(store.w.state)[0];expect(order.evidence.find(r=>r.sourceId==='ref')).toMatchObject({amount:4,unit:'参考单位成本（单位见依据）'});expect(order.commitments[0].amount).toBe(0.3);});
it('keeps unlinked payments unassigned despite a matching supplier and order code',()=>{const row=costEvidenceRows(store.w.state).find(r=>r.sourceId==='payment')!;expect(row.orderId).toBe('');expect(row.kind).toBe('unassigned');expect(costOrderEvidence(store.w.state)[0].evidence.some(r=>r.sourceId==='payment')).toBe(false);});
it('excludes voided invoices from current evidence without removing history',()=>{expect(costEvidenceRows(store.w.state).some(r=>r.code==='INV-VOID')).toBe(false);expect(store.w.state.invoices).toHaveLength(2);});
it('opens an exact order detail and exports only its evidence row',async()=>{render();await act(async()=>getByRole(host,'row',{name:/SO-ONE/}).click());expect(go).toHaveBeenLastCalledWith('bom','order',{section:'orders',customerId:undefined});expect(host.textContent).toContain('本单准确来源');await click('导出当前证据');expect(store.csv.mock.calls[0][2]).toHaveLength(1);expect(store.csv.mock.calls[0][2][0][0]).toBe('SO-ONE');});
it('shows the RMB actual-cost result and opens this order in the report instead of guessing a profit',async()=>{route={view:'bom',section:'orders',id:'order'};render();expect(host.textContent).toContain('缺汇率：USD');await click('查看订单核算');expect(go).toHaveBeenLastCalledWith('reports','order',{section:'actual'});expect(store.w.run).not.toHaveBeenCalled();store.write=false;route={view:'bom',section:'orders',id:'order'};render();expect(host.textContent).toContain('需报表管理权限查看');expect((getByRole(host,'button',{name:'查看订单核算'}) as HTMLButtonElement).disabled).toBe(true);});
it('filters and exports the exact source kind and order',async()=>{route.section='sources';render();field('核算来源订单','order');field('核算证据口径','commitment');await click('导出当前证据');expect(store.csv.mock.calls[0][2]).toHaveLength(2);expect(store.csv.mock.calls[0][2].every((r:any)=>r[1]==='SO-ONE'&&r[2]==='采购承诺')).toBe(true);});
it('opens exact procurement and invoice sources without modifying records',async()=>{route.section='sources';render();const before=JSON.stringify(store.w.state);await act(async()=>getByRole(host,'row',{name:/PO-ONE/}).click());expect(go).toHaveBeenLastCalledWith('procurement','purchase',{section:undefined});route={view:'bom',section:'sources'};render();await act(async()=>getByRole(host,'row',{name:/INV-A/}).click());expect(go).toHaveBeenLastCalledWith('invoices','invoice',{section:undefined});expect(JSON.stringify(store.w.state)).toBe(before);});
it('does not leak other customer orders or unassigned payments into a customer scope',()=>{route={view:'bom',section:'sources',customerId:'client'};render();expect(host.textContent).not.toContain('PO-OTHER');expect(host.textContent).not.toContain('PAY-ONE');});
it('summarises order-level RMB results and points to the report for months and rates',async()=>{route.section='period';render();expect(host.textContent).toContain('经营汇总');expect(host.textContent).not.toContain('不是会计期间损益');expect(host.textContent).not.toContain('采购成本¥0.00');await click('打开报表中心 · 订单核算');expect(go).toHaveBeenLastCalledWith('reports',undefined,{section:'actual'});expect(store.w.run).not.toHaveBeenCalled();});
it('clears no-result filters and returns actual source rows',async()=>{route.section='sources';render();search('NO-SUCH-COST');expect(host.textContent).toContain('没有符合条件的来源');await click('清除筛选');expect(host.textContent).toContain('PO-ONE');});
it('shows a true empty state instead of zero cost or profit',()=>{store.w.state.orders=[];store.w.state.platform.boms=[];store.w.state.fulfillment.purchases=[];store.w.state.invoices=[];store.w.state.payments=[];render();expect(host.textContent).toContain('尚无来源订单');route.section='sources';render();expect(host.textContent).toContain('尚无可核对的来源证据');});
it('never auto-selects another order when the target is missing',()=>{route={view:'bom',section:'orders',id:'missing'};render();expect(host.textContent).toContain('未找到指定核算订单');expect(host.textContent).not.toContain('本单准确来源');});
it('preserves readable evidence for a read-only actor',()=>{store.write=false;render();expect(host.textContent).toContain('需报表管理权限查看');expect(host.textContent).toContain('SO-ONE');expect(store.w.run).not.toHaveBeenCalled();});
it('masks approved purchase commitment amounts behind the same report permission as margin',()=>{
 render();expect(host.textContent).toContain('0.30 CNY');expect(host.textContent).toContain('10.00 USD');
 store.write=false;render();expect(host.textContent).not.toContain('0.30 CNY');expect(host.textContent).not.toContain('10.00 USD');expect(host.textContent).toContain('需报表管理权限查看');expect(host.textContent).toContain('SO-ONE');
 route={view:'bom',section:'orders',id:'order'};render();expect(host.textContent).toContain('已批准采购承诺');expect(host.textContent).not.toContain('0.30 CNY');expect(host.textContent).not.toContain('10.00 USD');
});
it('masks commitment amounts in the source table and in the exported evidence',async()=>{
 route.section='sources';render();field('核算证据口径','commitment');render();expect(host.textContent).toContain('0.30 CNY');
 store.write=false;render();expect(host.textContent).not.toContain('0.30 CNY');expect(host.textContent).toContain('PO-ONE');
 await click('导出当前证据');expect(store.csv.mock.calls[0][2].every((r:any)=>r[2]==='采购承诺'&&r[3]==='需报表管理权限查看')).toBe(true);
});
it('recovers only the original request and surfaces a still-unknown outcome',async()=>{store.w.pending={requestId:'old'};store.w.recover.mockResolvedValue(null);render();await click('核对原请求');expect(store.w.recover).toHaveBeenCalledTimes(1);expect(host.textContent).toContain('原请求仍待核对');expect(store.w.run).not.toHaveBeenCalled();});
it('ignores late recovery errors after switching workspace',async()=>{let reject!:(e:Error)=>void;store.w.pending={requestId:'old'};store.w.recover.mockReturnValue(new Promise((_,r)=>reject=r));render();await click('核对原请求');store.w={...store.w,workspace:{id:'new'},pending:null};render();await act(async()=>reject(Error('旧空间失败')));expect(host.textContent).not.toContain('旧空间失败');});
it('clears source filters on workspace switch',()=>{route.section='sources';render();field('核算证据口径','unassigned');store.w={...store.w,workspace:{id:'new'}};render();expect((getByLabelText(host,'核算证据口径') as HTMLSelectElement).value).toBe('all');});


it('uses the financial material proportions when inventory is hidden and otherwise marks cost unknown',()=>{
 const f=materialDeliveryFixture(),id=f.issue(50);f.run({type:'fulfillment.materials.confirm',payload:{kind:'issue',id,evidence:'Counted'}},'garment');const projected=structuredClone(f.state);projected.fulfillment.stock=[];projected.fulfillment.stockMovements=[];store.w.state=projected;store.w.workspace={id:'space',costMaterialBasis:financialMaterialCostBasis(f.state),access:{hidden:[{key:'inventory'}]}};route={view:'bom',id:f.target.orderId,section:'orders'};render();/* The fixture order is internal: its 3,420 is actual cost, not a negative sales margin. */expect(host.textContent).toContain('内部订单实际成本 ¥3,420.00');expect(host.textContent).not.toContain('¥-3,420.00');expect(host.textContent).not.toContain('证据归集不等于已完成核算');
 store.w.workspace.costMaterialBasis=undefined;render();expect(host.textContent).toContain('暂不能核算');expect(host.textContent).not.toContain('¥-20.00');
});
it('keeps order margin behind report permission for a local role profile',()=>{store.write=false;store.local=true;render();expect(host.textContent).toContain('需报表管理权限查看');store.local=undefined;});
const rates=()=>{store.w.state.fxPeriodRates=[{id:'fx-usd',currency:'USD',month:'2026-10',rate:'7.2'},{id:'fx-eur',currency:'EUR',month:'2026-10',rate:'8'}];};
const factLabels=()=>[...host.querySelectorAll('.mist-facts small')].map(e=>e.textContent);
it('splits invoiced revenue from open order value instead of one combined revenue figure',()=>{
 route.section='period';rates();render();
 const labels=factLabels();
 expect(labels).toContain('已开票收入');expect(labels).toContain('在手订单金额（未开票）');expect(labels).not.toContain('收入');
 expect(labels).toContain('采购成本（含在手订单）');expect(labels).toContain('费用（含在手订单）');expect(labels).toContain('毛利（含退税 · 含在手订单）');
 expect(host.textContent).toContain('已开票收入¥720.00');expect(host.textContent).toContain('在手订单金额（未开票）¥7,992.00');
 expect(store.w.run).not.toHaveBeenCalled();
});
it('shows zero open order value when every accounted order is fully invoiced',()=>{
 route.section='period';rates();store.w.state.invoices.push({id:'inv-eur',code:'INV-EUR',orderId:'other',order:'SO-TWO',customer:'客户乙',due:'2026-10-01',amount:999,open:999,currency:'EUR',financeStatus:'confirmed'} as any);render();
 expect(host.textContent).toContain('已开票收入¥8,712.00');expect(host.textContent).toContain('在手订单金额（未开票）¥0.00');
});
it('does not count voided, pending or rejected invoices as invoiced revenue',()=>{
 route.section='period';rates();const s=store.w.state;
 s.invoices.push({id:'inv-pending',code:'INV-PENDING',orderId:'other',order:'SO-TWO',customer:'客户乙',due:'2026-10-01',amount:999,open:999,currency:'EUR',financeStatus:'pending'} as any,
  {id:'inv-rejected',code:'INV-REJECTED',orderId:'other',order:'SO-TWO',customer:'客户乙',due:'2026-10-01',amount:999,open:0,currency:'EUR',financeStatus:'rejected'} as any,
  {id:'inv-void-eur',code:'INV-VOID-EUR',orderId:'other',order:'SO-TWO',customer:'客户乙',due:'2026-10-01',amount:999,open:0,currency:'EUR',voidedAt:'2026-10-02'} as any);
 render();
 expect(host.textContent).toContain('已开票收入¥720.00');expect(host.textContent).toContain('在手订单金额（未开票）¥7,992.00');
});
it('keeps the whole operating summary masked without report permission',()=>{
 route.section='period';rates();store.write=false;render();
 expect(host.textContent).toContain('仅报表管理者可查看');expect(factLabels()).toEqual([]);expect(host.textContent).not.toContain('已开票收入');expect(host.textContent).not.toContain('在手订单金额');expect(host.textContent).not.toContain('¥720.00');
});
it('shows the rebate-inclusive margin as hidden and gives the margin without rebate when rebate amounts are masked or unreadable',()=>{
 route.section='period';store.w.state.exportRebate={rates:[],claims:[{id:'rc',code:'RC-1',orderIds:['order'],lines:[],receipts:[],taxable:0,expected:0,taxMasked:true,state:'filed'}]};render();
 expect(host.textContent).toContain('毛利（不含退税 · 含在手订单）');expect(host.textContent).toContain('毛利（含退税 · 含在手订单）已隐藏');
 store.w.state={...store.w.state,exportRebate:{rates:[],claims:[]}};store.w.workspace={...(store.w.workspace||{}),access:{hidden:[{key:'exportRebate'}]}};render();
 expect(host.textContent).toContain('毛利（含退税 · 含在手订单）无权查看');
});
it('labels orders without approved procurement as 待采购 with neutral tone instead of 缺汇率',()=>{
 rates();
 store.w.state.fulfillment.purchases=[];
 render();
 const row=getByRole(host,'row',{name:/SO-ONE/});
 const pill=row.querySelector('.mist-pill');
 expect(pill?.textContent).toBe('待采购');
 expect(pill?.getAttribute('data-tone')).toBeNull();
 expect(row.textContent).not.toContain('缺汇率');
});
it('uses BackLink in order detail and hides empty-state 查看订单管理 without orders view access',()=>{
 route={view:'bom',section:'orders',id:'order'};render();
 const back=host.querySelector<HTMLButtonElement>('.mist-back');
 expect(back?.textContent).toContain('返回订单核算');
 route={view:'bom',section:'orders'};store.w.state.orders=[];store.canAccessOrders=false;render();
 expect(host.textContent).toContain('尚无来源订单');
 expect(host.textContent).not.toContain('查看订单管理');
 store.canAccessOrders=true;render();
 expect(host.textContent).toContain('查看订单管理');
});
it('W96: returns — for empty or non-finite period totals and uses BigInt cents accumulation',()=>{
 route.section='period';
 store.w.state.fulfillment.purchases=[];
 render();
 expect(host.textContent).toContain('采购成本（含在手订单）—');
 expect(host.textContent).toContain('费用（含在手订单）—');
 expect(host.textContent).toContain('毛利（含退税 · 含在手订单）—');
 expect(host.textContent).not.toContain('¥0.00');

 // Non-finite order amount must produce — instead of ¥NaN / ¥Infinity
 store.w.state.orders=[{id:'o-nan',code:'SO-NAN',customerId:'client',customer:'客户甲',amount:NaN,currency:'CNY',owner:'负责人'}] as any;
 store.w.state.fulfillment.purchases=[{id:'p-nan',code:'PO-NAN',orderId:'o-nan',quantity:1,price:10,currency:'CNY',state:'approved',supplier:'工厂',description:'ok'}] as any;
 store.w.state.invoices=[{id:'i-nan',code:'INV-NAN',orderId:'o-nan',order:'SO-NAN',customer:'客户甲',due:'2026-10-01',amount:NaN,open:0,currency:'CNY',financeStatus:'confirmed'}] as any;
 render();
 expect(host.textContent).not.toContain('NaN');
 expect(host.textContent).not.toContain('Infinity');
});
it('W96: localizes CostPage actualText, commitmentText, sourceColumns and period separators in en-US',async()=>{
 const {setInterfaceLanguage,ensureEnglishCatalogue}=await import('../../../../../services/interfaceLanguage');
 try{
  setInterfaceLanguage('en-US');
  await ensureEnglishCatalogue();
  route={view:'bom',section:'orders'};
  render();
  expect(host.textContent).toContain('0.30 CNY; 10.00 USD');
  expect(host.textContent).toContain('Missing exchange rate: USD');
  route={view:'bom',section:'sources'};
  render();
  expect(host.textContent).toContain('Reference cost');
  route={view:'bom',section:'period'};
  render();
  expect(host.textContent).not.toContain('（');
  expect(host.textContent).not.toContain('，');
  expect(host.textContent).not.toContain('；');
 }finally{
  setInterfaceLanguage('zh-CN');
 }
});

it('W4-C P0-2/P2-5: masks internal supply profit without sensitive:profit, blocks period when materialBasis is null, filters non-approved orders, and resets on sessionKey change', () => {
  // 1) Non-approved governance order excluded from orders list and period summary
  store.w.state.orders.push({ id: 'draft-ord', code: 'SO-DRAFT', customerId: 'client', customer: '客户甲', amount: 8888, currency: 'CNY', owner: '负责人', governance: { status: 'draft', contract: { kind: 'external' } } } as any);
  rates();
  route = { view: 'bom', section: 'orders' };
  render();
  expect(host.textContent).toContain('SO-ONE');
  expect(host.textContent).not.toContain('SO-DRAFT');

  // 2) Missing costMaterialBasis when inventory hidden -> shows 暂不能核算 in orders Pill (NOT 缺汇率) and blocking Banner in period tab
  store.w.workspace = { id: 'space', access: { hidden: [{ key: 'inventory' }] } };
  route = { view: 'bom', section: 'orders' };
  render();
  const row = getByRole(host, 'row', { name: /SO-ONE/ });
  expect(row.textContent).toContain('暂不能核算');
  expect(row.textContent).not.toContain('缺汇率');
  route = { view: 'bom', section: 'period' };
  render();
  expect(host.textContent).toContain('内部供料成本依据未读取');

  // 3) Without sensitive:profit, internal-supply-affected orders hide purchase & margin in orders and period
  const f = materialDeliveryFixture();
  const id = f.issue(50);
  f.run({ type: 'fulfillment.materials.confirm', payload: { kind: 'issue', id, evidence: 'Counted' } }, 'garment');
  store.w.state = f.state;
  store.w.workspace = { id: 'space', costMaterialBasis: financialMaterialCostBasis(f.state) };
  store.denied.add('sensitive:profit');
  route = { view: 'bom', section: 'period' };
  render();
  expect(host.textContent).toContain('内部加成率：已隐藏');
  expect(host.textContent).toContain('已隐藏');

  // 4) Switching sessionKey resets source filters even within same workspace.id
  store.denied.clear();
  route = { view: 'bom', section: 'sources' };
  render();
  field('核算证据口径', 'commitment');
  expect((getByLabelText(host, '核算证据口径') as HTMLSelectElement).value).toBe('commitment');
  store.sessionKey = 'cost-s2';
  render();
  expect((getByLabelText(host, '核算证据口径') as HTMLSelectElement).value).toBe('all');
});
