// @vitest-environment jsdom
import {materialDeliveryFixture} from '../../../../../server/src/mist/__tests__/materialDelivery';
import {fabricStagedFixture} from '../../../../../server/src/mist/__tests__/fabricStaged';
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {fireEvent,getAllByRole,getByRole,queryByRole} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {createMistState,type MistState} from '../../../../../server/src/shared/mistWorkspace';
import type {FulfillmentPurchase} from '../../../../../server/src/shared/mistFulfillment';
import {purchasePrepaymentReadback} from '../../../../../server/src/shared/mistPayables';
import * as mistPayables from '../../../../../server/src/shared/mistPayables';
import {Nav} from '../../nav';
const store=vi.hoisted(()=>({state:null as MistState|null,workspace:null as any,loading:false,error:'',saving:false,pending:null,run:vi.fn(),refresh:vi.fn(),uploadFile:vi.fn(),downloadFile:vi.fn(),recover:vi.fn()}));
const session=vi.hoisted(()=>({id:'buyer',denied:new Set<string>(),deniedViews:new Set<string>()}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>store,useOptionalMistWorkspace:()=>store}));
vi.mock('../../runtime/auth', () => { const useMistSession = ()=>({user:{id:session.id,displayName:'经办人'},sessionKey:'s',hasPermission:(p:string)=>!session.denied.has(p),canAccessView:(v:string)=>!session.deniedViews.has(v)}); return { useMistSession, useOptionalMistSession: useMistSession }; });
import {ProcurementPage,factoryDueFor,formatSafeMinor,isDomesticSupplier,safeExactMinor,safeProratedMinor,safePurchaseLineMinor} from './ProcurementPage';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../../services/interfaceLanguage';
import {BatchPurchaseEditor} from './BatchPurchaseEditor';
import { SIGNED, signPads } from '../../runtime/signTestUtils';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLElement,root:Root;const go=vi.fn();
function render(id?:string,mode:'full'|'list'=id?'full':'list',scope:Record<string,string>={}){const detail=mode==='full'?mode:undefined;act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'procurement',id,detail,...scope},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><ProcurementPage/></Nav.Provider></ToastProvider></MistRoot>));}
async function click(node:HTMLElement){await act(async()=>node.click());}
async function advanceRfqNeed(){
  const source=getByRole(host,'combobox',{name:'来源条目'}) as HTMLSelectElement;
  act(()=>{source.value=source.options[1].value;source.dispatchEvent(new Event('change',{bubbles:true}));});
  for(const [name,value] of [['询价内容','风衣加工'],['需求数量','100'],['需求交期','2099-01-31'],['交付地点','嘉兴仓']])typeInto((name==='需求交期'?host.querySelector('input[type="date"]'):getByRole(host,name==='需求数量'?'spinbutton':'textbox',{name})) as HTMLInputElement,value);
  await click(getByRole(host,'button',{name:'下一步',exact:true}));
}

function typeInto(input:HTMLInputElement|HTMLTextAreaElement,value:string){act(()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});}
function purchase(id:string,patch:Partial<FulfillmentPurchase>={}):FulfillmentPurchase{return {id,code:id.toUpperCase(),orderId:'o',lineId:'l',kind:'material',domain:'garment',supplierId:'s',supplier:'青禾辅料',description:'主唛与洗标',quantity:100,unit:'个',price:0.3,currency:'CNY',due:'2026-10-30',terms:'月结30天',destination:'江南成衣',note:'',fileIds:[],state:'draft',requesterId:'buyer',createdBy:'经办人',createdAt:'2026-10-01T08:00:00Z',reviewerIds:['boss'],configVersions:{},received:0,...patch};}
const approved=(patch:Partial<FulfillmentPurchase>={})=>({state:'approved' as const,submittedAt:'2026-10-02T08:00:00Z',decision:{actorId:'boss',actor:'审批人',at:'2026-10-03T08:00:00Z',decision:'approved' as const,note:'同意'},...patch});
it.each([false,true])('keeps procurement creation disabled without a read workspace (loading %s)',loading=>{
  store.state=null;store.loading=loading;render();
  for(const button of getAllByRole(host,'button',{name:'新建采购订单',exact:true}))expect((button as HTMLButtonElement).disabled).toBe(true);
  expect(host.textContent).toContain(loading?'正在读取采购资料':'采购资料未读取');
  expect(host.textContent).not.toContain('还没有成衣采购订单');
  expect(host.textContent).not.toContain('成衣业务 · 0');
  expect(host.querySelector('.mist-pipeline')).toBeNull();
  store.loading=false;
});
it.each([false,true])('does not present unread RFQ sources as an empty ledger (loading %s)',loading=>{
  store.state=null;store.loading=loading;render(undefined,'list',{section:'rfq'});
  expect(host.textContent).toContain(loading?'正在读取采购资料':'采购资料未读取');
  expect(host.textContent).not.toContain('还没有成衣询价');
  expect(queryByRole(host,'button',{name:/新建询价/})).toBeNull();
  expect(queryByRole(host,'table',{name:'询价单列表'})).toBeNull();
  store.loading=false;
});
it('keeps a genuinely read empty procurement ledger actionable',()=>{
  render();expect(host.textContent).toContain('还没有成衣采购订单');
  for(const button of getAllByRole(host,'button',{name:'新建采购订单',exact:true}))expect((button as HTMLButtonElement).disabled).toBe(false);
  expect(host.querySelector('.mist-pipeline')).not.toBeNull();
});
it('opens the original requested purchase after the initial read recovers',()=>{
  const state=store.state!;state.fulfillment.purchases.push(purchase('recovered'));
  store.state=null;render('recovered');expect(host.textContent).toContain('采购资料未读取');
  store.state=state;render('recovered');expect(host.textContent).toContain('RECOVERED');
  expect(host.textContent).not.toContain('采购资料未读取');expect(store.run).not.toHaveBeenCalled();
});
it('enables RFQ export when the visible RFQ exists without purchase orders',()=>{
  store.state!.rfqs=[{id:'rfq',code:'RFQ-1',orderId:'o',lineId:'l',kind:'material',domain:'garment',description:'Coat trims',quantity:100,unit:'个',currency:'CNY',due:'2099-01-31',destination:'Factory',deadline:'2099-01-10',supplierIds:[],quotes:[],note:'',state:'open',createdAt:'',actor:'Buyer'}];
  render(undefined,'list',{section:'rfq'});
  expect((getByRole(host,'button',{name:'导出',exact:true}) as HTMLButtonElement).disabled).toBe(false);
});
it('disables RFQ export for an empty RFQ ledger even when purchase orders exist',()=>{
  store.state!.fulfillment.purchases.push(purchase('purchase-only'));
  render(undefined,'list',{section:'rfq'});
  expect((getByRole(host,'button',{name:'导出',exact:true}) as HTMLButtonElement).disabled).toBe(true);
});
it('generates supplier PDFs through the server and keeps archived files available',async()=>{
  store.state!.fulfillment.purchases.push(purchase('pdf',approved({documents:[{id:'doc',fileId:'pdf-file',fileName:'PO-V1-01.pdf'} as any]})));
  store.state!.files.push({id:'pdf-file',name:'PO-V1-01.pdf',mimeType:'application/pdf',size:100,storageKey:'private',createdAt:''});
  render('pdf');await click(getByRole(host,'button',{name:'生成采购单'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.procurement.document',payload:{id:'pdf'}});
  expect(host.textContent).toContain('合同文件');expect(host.textContent).toContain('PO-V1-01.pdf');
  expect(queryByRole(host,'button',{name:'下载批准单据'})).toBeNull();
});
function scopedHandoffFixture(){const f=materialDeliveryFixture(20,false);store.state=f.state;store.state.orders=store.state.orders.filter(o=>o.id===f.source.orderId);store.state.orderLines=store.state.orderLines.filter(l=>l.orderId===f.source.orderId);store.state.productions=store.state.productions.filter(p=>p.id!==f.productionId);store.state.fulfillment.purchases=store.state.fulfillment.purchases.filter(p=>p.id===f.purchaseId);return f;}
it('uses the scoped direct handoff options without needing the destination order or contract in state',async()=>{
 const f=scopedHandoffFixture();
 store.workspace={id:'workspace',materialDeliveryTargets:{[f.purchaseId]:[{value:f.productionId,label:'PO-CMT · 接收工厂 · 可发20米',remaining:'20'}]}};render(f.purchaseId);await click(getByRole(host,'button',{name:'登记本次交付',exact:true}));const d=getByRole(document.body,'dialog',{name:'登记收料'}),path=getByRole(d,'combobox',{name:'交付路径'}) as HTMLSelectElement;act(()=>{path.value='supplier';path.dispatchEvent(new Event('change',{bubbles:true}));});const target=getByRole(d,'combobox',{name:'直送加工单'}) as HTMLSelectElement;expect([...target.options].map(o=>o.value)).toContain(f.productionId);act(()=>{target.value=f.productionId;target.dispatchEvent(new Event('change',{bubbles:true}));});typeInto(getByRole(d,'spinbutton',{name:'接收数量（米）'}) as HTMLInputElement,'5');typeInto(getByRole(d,'textbox',{name:'点数与交接依据'}) as HTMLTextAreaElement,'DO-A');await click(getByRole(d,'button',{name:'登记本次交付',exact:true}));expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.materials.deliver',payload:expect.objectContaining({id:f.purchaseId,quantity:5,targetProductionId:f.productionId})}));
});
it('blocks a scoped direct handoff while preserving the source quality gate',async()=>{
 const f=scopedHandoffFixture();store.workspace={id:'workspace',materialDeliveryTargets:{[f.purchaseId]:[{value:f.productionId,label:'PO-CMT · 接收工厂',remaining:'20',blocker:'来源面料生产QC未通过'}]}};render(f.purchaseId);await click(getByRole(host,'button',{name:'登记本次交付',exact:true}));const d=getByRole(document.body,'dialog',{name:'登记收料'}),target=getByRole(d,'combobox',{name:'直送加工单'}) as HTMLSelectElement,option=[...target.options].find(o=>o.value===f.productionId)!;expect(option.textContent).toContain('来源面料生产QC未通过');const path=getByRole(d,'combobox',{name:'交付路径'}) as HTMLSelectElement;act(()=>{path.value='supplier';path.dispatchEvent(new Event('change',{bubbles:true}));target.value=f.productionId;target.dispatchEvent(new Event('change',{bubbles:true}));});typeInto(getByRole(d,'textbox',{name:'点数与交接依据'}) as HTMLTextAreaElement,'DO-BLOCKED');await click(getByRole(d,'button',{name:'登记本次交付',exact:true}));expect(d.textContent).toContain('来源面料生产QC未通过');expect(store.run).not.toHaveBeenCalled();
});
it('keeps generation hidden for read-only procurement access',()=>{
  session.denied.add('procurement:write');store.state!.fulfillment.purchases.push(purchase('readonly',approved({kind:'processing'})));
  render('readonly');expect(queryByRole(host,'button',{name:'生成加工合同'})).toBeNull();
});

it('recognizes counted direct deliveries while keeping rejected goods awaiting return unresolved',()=>{
  const f=materialDeliveryFixture(20,false),id=f.run({type:'fulfillment.materials.deliver',payload:{id:f.purchaseId,quantity:20,rejected:0,location:'Factory',date:'2026-10-24',evidence:'Dispatch',fileIds:[],targetProductionId:f.productionId}}).id!;
  f.run({type:'fulfillment.materials.confirm',payload:{kind:'direct',id,acceptedQuantity:16,rejectedQuantity:4,expectedReceivingRevision:0,evidence:'Counted all'}},'garment');
  store.state=f.state;session.id='garment';render(f.processingId);
  expect(host.textContent).toContain('0 笔已收 · 0 笔待收 · 1 笔拒收待退');
  f.run({type:'fulfillment.procurement.return',payload:{receiptId:id,quantity:4,disposition:'replace',date:'2026-10-24',evidence:'Returned to mill'}});
  store.state=f.state;render(f.processingId);expect(host.textContent).toContain('1 笔已收 · 0 笔待收');
  expect(host.textContent).not.toContain('1 笔拒收待退');
});
beforeEach(()=>{store.loading=false;store.error='';store.pending=null;store.saving=false;store.uploadFile.mockReset();store.recover.mockReset();store.workspace=null;session.id='buyer';session.denied=new Set();session.deniedViews=new Set();store.state=createMistState({id:()=>crypto.randomUUID(),now:'2026-10-13T10:00:00Z',actorName:'经办人'},'empty');store.state.orders.push({id:'o',code:'SO-1',type:'garment',customerId:'c',currency:'USD'} as any);store.state.orderLines.push({id:'l',orderId:'o',name:'风衣',style:'TR-1',img:'coat',qty:100,unit:'件',price:10,made:0,qc:0,fulfillmentMode:'trims_cmt',cmtIncludedItems:[]});store.run.mockReset();store.run.mockResolvedValue({result:{}});go.mockReset();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();vi.useRealTimers();});

it('shows isolated stock disposal on its source purchase only to an inventory reader',()=>{
  store.state!.fulfillment.purchases.push(purchase('p1',approved()));
  store.state!.fulfillment.stock.push({id:'lot',purchaseId:'p1',orderId:'o',lineId:'l'} as any);
  store.state!.fulfillment.stockMovements.push({id:'ret',stockId:'lot',kind:'return',quarantinedQuantity:2,quarantineDisposition:{decision:'supplierReturn',actor:'仓库',at:'2026-10-13',evidence:'供应商已签收'}} as any);
  render('p1');expect(host.textContent).toContain('退供应商 2 个');expect(host.textContent).toContain('供应商已签收');expect(host.textContent).toContain('采购结算待核对');expect(getByRole(host,'button',{name:'查看来源库存',exact:true})).toBeTruthy();
  session.denied.add('inventory:read');render('p1');expect(host.textContent).not.toContain('供应商已签收');
  expect(queryByRole(host,'button',{name:'查看来源库存',exact:true})).toBeNull();
});

it('offers garment supplies and processing without a fabric purchase shortcut',async()=>{
  store.state!.orders.push({id:'fabric-order',code:'SO-F',type:'fabric',currency:'CNY'} as any);
  store.state!.orderLines.push({id:'fabric-line',orderId:'fabric-order',name:'斜纹',style:'FB',qty:100,unit:'米',price:10} as any);
  render();await click(getAllByRole(host,'button',{name:'新建采购订单'})[0]);
  const content=getByRole(host,'combobox',{name:'采购内容'}) as HTMLSelectElement;
  expect([...content.options].map(option=>option.value)).toEqual(['','finished','processing','material:trims','material:packaging']);
  const source=getByRole(host,'combobox',{name:'来源条目'}) as HTMLSelectElement;
  expect([...source.options].map(option=>option.value)).toEqual(['','line:l']);
  expect(content.value).toBe('');
});

it('stops at the first step when trims are bought for a pure CMT line or a CMT that already includes them',async()=>{
  store.state!.market.suppliers=[{id:'s',name:'青禾辅料',status:'active'} as any];
  const line=store.state!.orderLines[0];Object.assign(line,{fulfillmentMode:'cmt',cmtIncludedItems:[]});
  render();await click(getAllByRole(host,'button',{name:'新建采购订单'})[0]);
  const set=(name:string,value:string)=>{const el=getByRole(host,'combobox',{name}) as HTMLSelectElement;act(()=>{el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));});};
  set('来源条目','line:l');set('采购内容','material:trims');set('供应商','s');
  act(()=>{const d=getByRole(host,'textbox',{name:'采购品名'}) as HTMLInputElement;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(d,'纽扣');d.dispatchEvent(new Event('input',{bubbles:true}));});
  await click(getByRole(host,'button',{name:'下一步'}));
  expect(host.textContent).toContain('纯 CMT 不另行采购物料');
  expect(getByRole(host,'textbox',{name:'采购品名'})).toBeTruthy();
  Object.assign(line,{fulfillmentMode:'trims_cmt',cmtIncludedItems:['trims']});act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'procurement'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><ProcurementPage/></Nav.Provider></ToastProvider></MistRoot>));
  await click(getByRole(host,'button',{name:'下一步'}));
  expect(host.textContent).toContain('CMT 已包含此项，不能重复采购');
  set('采购内容','material:packaging');await click(getByRole(host,'button',{name:'下一步'}));
  expect(getByRole(host,'spinbutton',{name:'承诺数量'})).toBeTruthy();
  expect(store.run).not.toHaveBeenCalled();
});

it('preserves the material category when editing and sends it with the purchase kind',async()=>{
  store.state!.market.suppliers=[{id:'s',name:'青禾辅料',status:'active'} as any];
  store.state!.fulfillment.purchases.push(purchase('trims',{materialKind:'trims'}));
  render('trims');await click(getByRole(host,'button',{name:'编辑草稿'}));
  expect((getByRole(host,'combobox',{name:'采购内容'}) as HTMLSelectElement).value).toBe('material:trims');
  for(let i=0;i<3;i++)await click(getByRole(host,'button',{name:'下一步'}));
  await click(getByRole(host,'button',{name:'保存草稿'}));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.procurement.save',payload:expect.objectContaining({id:'trims',kind:'material',materialKind:'trims',orderId:'o',lineId:'l'})}));
});

it('keeps future supplier suspensions selectable and excludes suppliers unavailable on the Shanghai business day',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-10-13T16:30:00Z'));
  const base={type:'面料贸易',country:'CN',address:'',capabilities:'面料',capacity:100,capacityUnit:'米',leadDays:7,blockReason:'待核实',contacts:[],fileIds:[],note:'',createdAt:'',updatedAt:''};
  store.state!.market.suppliers=[
    {...base,id:'active',code:'A',name:'正常供应商',status:'active'},
    {...base,id:'future-paused',code:'FP',name:'明天暂停',status:'paused',statusFrom:'2026-10-15'},
    {...base,id:'future-blocked',code:'FB',name:'明天停用',status:'blocked',statusFrom:'2026-10-15'},
    {...base,id:'paused',code:'P',name:'今天已暂停',status:'paused',statusFrom:'2026-10-14'},
    {...base,id:'blocked',code:'B',name:'已停用',status:'blocked',statusFrom:'2026-10-13'},
  ];
  render();await click(getAllByRole(host,'button',{name:'新建采购订单'})[0]);
  const supplier=getByRole(host,'combobox',{name:'供应商'}) as HTMLSelectElement;
  expect([...supplier.options].map(option=>option.value)).toEqual(['','active','future-paused','future-blocked']);
  expect(store.run).not.toHaveBeenCalled();
});

it('preserves an existing draft supplier with its unavailable reason instead of clearing the reference',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-10-13T16:30:00Z'));
  store.state!.market.suppliers=[{id:'s',code:'S',name:'青禾辅料',type:'辅料',country:'CN',address:'',capabilities:'辅料',capacity:100,capacityUnit:'个',leadDays:7,status:'paused',statusFrom:'2026-10-14',blockReason:'交付整改',contacts:[],fileIds:[],note:'',createdAt:'',updatedAt:''}];
  store.state!.fulfillment.purchases.push(purchase('existing'));
  render('existing');await click(getByRole(host,'button',{name:'编辑草稿'}));
  const supplier=getByRole(host,'combobox',{name:'供应商'}) as HTMLSelectElement;
  expect(supplier.value).toBe('s');expect(supplier.selectedOptions[0].textContent).toContain('已暂停合作');
  expect(host.textContent).toContain('交付整改');expect(store.run).not.toHaveBeenCalled();
});

it('keeps purchase orders and outsourced processing as separate entries inside each business group',async()=>{
  store.state!.fulfillment.purchases.push(purchase('po-1'),purchase('wo-1',{kind:'processing',description:'水洗加工'}),purchase('fb-1',{domain:'fabric',description:'面料染色'}));
  render();
  expect(getByRole(host,'tab',{name:/^采购订单/}).getAttribute('aria-selected')).toBe('true');
  expect(getByRole(host,'tab',{name:/^采购订单/}).textContent).toContain('1');
  const table=getByRole(host,'table',{name:'采购订单列表'});
  expect(table.textContent).toContain('PO-1');expect(table.textContent).not.toContain('WO-1');expect(table.textContent).not.toContain('FB-1');
  await click(getByRole(host,'tab',{name:/^委外加工单/}));
  expect(getByRole(host,'table',{name:'委外加工单列表'}).textContent).toContain('WO-1');
  expect(getByRole(host,'button',{name:'新建委外加工单'})).toBeTruthy();
  await click(getByRole(host,'button',{name:/^面料业务/}));
  expect(getByRole(host,'table',{name:'采购订单列表'}).textContent).toContain('FB-1');
});

it('derives stages only from recorded facts and puts exceptions first',()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-10-13T10:00:00Z'));
  store.state!.fulfillment.purchases.push(
    purchase('a-draft'),purchase('b-pending',{state:'pending',submittedAt:'2026-10-02T08:00:00Z'}),
    purchase('c-unsent',approved({due:'2026-11-20'})),
    purchase('d-late',approved({due:'2026-10-01',offlineSend:{at:'2026-10-04T08:00:00Z',actor:'经办人',evidence:'邮件',fileIds:[],revision:1}})),
    purchase('e-over',approved({received:120,offlineSend:{at:'2026-10-04T08:00:00Z',actor:'经办人',evidence:'邮件',fileIds:[],revision:1},supplierConfirmation:{at:'2026-10-05T08:00:00Z',actor:'经办人',evidence:'回签',confirmedDue:'2026-10-30',fileIds:[],revision:1}})),
  );
  render();
  const pipeline=(label:string)=>getAllByRole(host,'button').find(button=>button.textContent?.startsWith(label))!;
  expect(pipeline('草稿').textContent).toBe('草稿1');
  expect(pipeline('待审批').textContent).toBe('待审批1');
  expect(pipeline('待供应商确认').textContent).toBe('待供应商确认2');
  expect(pipeline('已完成').textContent).toBe('已完成0');
  expect(pipeline('供应履约中').textContent).toBe('供应履约中1');
  const rows=getAllByRole(getByRole(host,'table',{name:'采购订单列表'}),'row').slice(1).map(row=>row.textContent?.match(/[A-E]-[A-Z]+/)?.[0]);
  expect(rows.slice(0,2).sort()).toEqual(['D-LATE','E-OVER']);
  expect(getByRole(host,'row',{name:/E-OVER/}).textContent).toContain('超收 20 个');
});

it('explains why delivery cannot be recorded before the supplier confirms and opens confirmation over the list',async()=>{
  store.state!.fulfillment.purchases.push(purchase('sent',approved({offlineSend:{at:'2026-10-04T08:00:00Z',actor:'经办人',evidence:'邮件',fileIds:[],revision:1}})));
  render('sent');
  const detail=host.querySelector('[data-purchase-detail="sent"]') as HTMLElement;
  expect(detail.textContent).toContain('合同已发出 · 待供应商确认');
  expect((getByRole(detail,'button',{name:'登记本次交付'}) as HTMLButtonElement).disabled).toBe(true);
  expect(detail.textContent).toContain('登记本次交付：请先登记供应商确认');
  expect(queryByRole(detail,'button',{name:'登记合同线下发出'})).toBeNull();
  await click(getByRole(detail,'button',{name:'登记供应商确认'}));
  const dialog=getByRole(document.body,'dialog');
  expect(host.querySelector('[data-list-detail-page]')).not.toBeNull();
  typeInto(getByRole(dialog,'textbox',{name:'供应商确认依据'}) as HTMLTextAreaElement,'盖章回签件');
  await click(getByRole(dialog,'button',{name:'登记确认'}));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.procurement.confirm',payload:expect.objectContaining({id:'sent',confirmedDue:'2026-10-30',evidence:'盖章回签件'})}));
});

it('shows a summary preview in the list and the complete purchase on its own page',()=>{
  store.state!.fulfillment.purchases.push(purchase('p1'));
  render('p1','list');
  const preview=host.querySelector('aside.mist-preview') as HTMLElement;
  expect(preview.textContent).toContain('P1');expect(preview.querySelector('[data-purchase-detail]')).toBeNull();
  act(()=>(getByRole(preview,'button',{name:/^打开/}) as HTMLButtonElement).click());
  expect(go).toHaveBeenLastCalledWith('procurement','p1',{detail:'full'});
  render('p1');
  expect(host.querySelector('[data-list-detail-page] [data-purchase-detail="p1"]')).not.toBeNull();expect(host.querySelector('[role="row"]')).toBeNull();
  act(()=>(getByRole(host,'button',{name:/返回采购管理/}) as HTMLButtonElement).click());
  expect(go).toHaveBeenLastCalledWith('procurement','p1',{},{keepScroll:true});
});
it('hides observer approval controls and retains returned notes and processing-only steps',()=>{
  store.state!.fulfillment.purchases.push(purchase('wait',{state:'pending',submittedAt:'2026-10-02T08:00:00Z',kind:'processing'}),purchase('back',{state:'rejected',decision:{actorId:'boss',actor:'审批人',at:'2026-10-03T08:00:00Z',decision:'rejected',note:'单价高于报价'}}));
  render('wait');
  let detail=host.querySelector('[data-purchase-detail="wait"]') as HTMLElement;
  expect(queryByRole(detail,'button',{name:'批准承诺'})).toBeNull();
  expect(queryByRole(detail,'button',{name:'退回修改'})).toBeNull();
  expect(detail.textContent).not.toContain('你不在本单提交时的审批名单中');
  expect(detail.textContent).toContain('物料接收');
  render('back');
  detail=host.querySelector('[data-purchase-detail="back"]') as HTMLElement;
  expect(detail.textContent).toContain('审批人：单价高于报价');
  expect((getByRole(detail,'button',{name:'提交审批'}) as HTMLButtonElement).disabled).toBe(true);
  expect((getByRole(detail,'button',{name:'编辑草稿'}) as HTMLButtonElement).disabled).toBe(false);
  expect(detail.textContent).not.toContain('物料接收');
});

it('keeps the ledger readable without write permission',()=>{
  session.denied=new Set(['procurement:write']);
  store.state!.fulfillment.purchases.push(purchase('ro'));
  render('ro');
  expect(host.textContent).toContain('只读查看');
  expect(queryByRole(host,'button',{name:'新建采购订单'})).toBeNull();
  expect(queryByRole(host,'button',{name:'提交审批'})).toBeNull();
  expect(queryByRole(host,'button',{name:'编辑草稿'})).toBeNull();
  expect(host.textContent).not.toContain('需要采购写权限');
  render('ro','list');
  expect(queryByRole(host,'button',{name:'新建采购订单'})).toBeNull();
  expect(host.textContent).toContain('只读查看');
});

it('records rejected goods returned to the supplier per receipt and shows replace / no-replace in the track',async()=>{
  store.state!.fulfillment.purchases.push(purchase('recv',approved({offlineSend:{at:'2026-10-04T08:00:00Z',actor:'经办人',evidence:'邮件',fileIds:[],revision:1},supplierConfirmation:{at:'2026-10-05T08:00:00Z',actor:'经办人',evidence:'回签',confirmedDue:'2026-10-30',fileIds:[],revision:1} as any,received:90})));
  store.state!.fulfillment.receipts.push({id:'r1',purchaseId:'recv',quantity:90,rejected:10,destination:'warehouse',location:'上海仓',date:'2026-10-12',evidence:'收货单',fileIds:[],actor:'仓库',createdAt:'2026-10-12T02:00:00Z',returns:[{id:'ret-1',quantity:4,disposition:'noReplace',date:'2026-10-12',evidence:'退货单',actor:'经办人',at:'2026-10-12T03:00:00Z'}]});
  render('recv');
  const detail=host.querySelector('[data-purchase-detail="recv"]') as HTMLElement;
  expect(detail.textContent).toContain('已拒收 10 个 · 不再补发 4 · 6 待登记退换');
  await click(getByRole(detail,'button',{name:'登记退货 / 换货'}));
  const dialog=getByRole(document.body,'dialog');
  expect((getByRole(dialog,'spinbutton',{name:'退回数量（个）'}) as HTMLInputElement).value).toBe('6');
  typeInto(getByRole(dialog,'textbox',{name:'供应商确认依据'}) as HTMLTextAreaElement,'退货单 RT-9');
  await click(getByRole(dialog,'button',{name:'登记退换'}));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.procurement.return',payload:expect.objectContaining({receiptId:'r1',quantity:6,disposition:'replace',evidence:'退货单 RT-9'})}));
});

it('cancels an approved contract without receipts, blocks it once goods arrived, and shows the cancelled banner',async()=>{
  store.state!.fulfillment.purchases.push(purchase('open',approved()),purchase('got',approved({received:20})),purchase('gone',{state:'cancelled',cancellation:{at:'2026-10-12T02:00:00Z',actor:'经办人',actorId:'buyer',reason:'客户取消订单',prepaid:0}} as any));
  store.state!.fulfillment.receipts.push({id:'rg',purchaseId:'got',quantity:20,rejected:0,destination:'warehouse',location:'上海仓',date:'2026-10-12',evidence:'收货单',fileIds:[],actor:'仓库',createdAt:'2026-10-12T02:00:00Z'} as any);
  render('open');
  let detail=host.querySelector('[data-purchase-detail="open"]') as HTMLElement;
  await click(getByRole(detail,'button',{name:'取消合同'}));
  const dialog=getByRole(document.body,'dialog');
  expect(dialog.textContent).toContain('取消后不恢复');
  typeInto(getByRole(dialog,'textbox',{name:'取消原因与工厂确认依据'}) as HTMLTextAreaElement,'客户取消，工厂邮件确认');
  await click(getByRole(dialog,'button',{name:'确认取消'}));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'payable.purchase.cancel',payload:expect.objectContaining({purchaseId:'open',reason:'客户取消，工厂邮件确认'})}));
  act(()=>root.unmount());host.remove();host=document.createElement('div');document.body.append(host);root=createRoot(host);
  render('got');
  detail=host.querySelector('[data-purchase-detail="got"]') as HTMLElement;
  expect(queryByRole(detail,'button',{name:'取消合同'})).toBeNull();
  act(()=>root.unmount());host.remove();host=document.createElement('div');document.body.append(host);root=createRoot(host);
  render('gone');
  detail=host.querySelector('[data-purchase-detail="gone"]') as HTMLElement;
  expect(detail.textContent).toContain('合同已取消');expect(detail.textContent).toContain('客户取消订单');
  expect(queryByRole(detail,'button',{name:'取消合同'})).toBeNull();
});

it('transfers an approved contract without receipts to another active supplier and links both contracts',async()=>{
  const base={type:'辅料',country:'CN',address:'',capabilities:'辅料',capacity:100,capacityUnit:'个',leadDays:7,blockReason:'',contacts:[],fileIds:[],note:'',createdAt:'',updatedAt:''};
  store.state!.market.suppliers=[{...base,id:'s',code:'S',name:'青禾辅料',status:'active'},{...base,id:'n',code:'N',name:'宝泰辅料',status:'active'},{...base,id:'x',code:'X',name:'已停用',status:'blocked',statusFrom:'2026-10-01',blockReason:'质量'}] as any;
  store.state!.fulfillment.purchases.push(purchase('open',approved()),purchase('moved',{state:'cancelled',cancellation:{at:'2026-10-12T02:00:00Z',actor:'经办人',reason:'转给 宝泰辅料：产能不足',prepaid:0},transferredTo:{purchaseId:'new',purchaseCode:'NEW',supplierId:'n',supplier:'宝泰辅料',reason:'产能不足',at:'2026-10-12T02:00:00Z',actor:'经办人'}} as any),purchase('new',{supplierId:'n',supplier:'宝泰辅料',transferredFrom:{purchaseId:'moved',purchaseCode:'MOVED',supplierId:'s',supplier:'青禾辅料',reason:'产能不足'}} as any));
  store.run.mockResolvedValue({result:{id:'new'}});
  render('open');
  let detail=host.querySelector('[data-purchase-detail="open"]') as HTMLElement;
  await click(getByRole(detail,'button',{name:'转给其他供应商'}));
  const dialog=getByRole(document.body,'dialog');
  expect(dialog.textContent).toContain('须重新提交审批');
  const supplier=getByRole(dialog,'combobox',{name:'新供应商'}) as HTMLSelectElement;
  expect([...supplier.options].map(o=>o.value)).toEqual(['','n']);
  act(()=>{supplier.value='n';supplier.dispatchEvent(new Event('change',{bubbles:true}));});
  typeInto(getByRole(dialog,'spinbutton',{name:/新单价/}) as HTMLInputElement,'0.32');
  typeInto(getByRole(dialog,'textbox',{name:'转移原因与原供应商确认依据'}) as HTMLTextAreaElement,'青禾产能不足，邮件同意取消');
  await click(getByRole(dialog,'button',{name:'确认转移'}));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'sourcing.purchase.transfer',payload:expect.objectContaining({purchaseId:'open',supplierId:'n',price:0.32,currency:'CNY',due:'2026-10-30',terms:'月结30天',reason:'青禾产能不足，邮件同意取消'})}));
  expect(go).toHaveBeenCalledWith('procurement','new');
  act(()=>root.unmount());host.remove();host=document.createElement('div');document.body.append(host);root=createRoot(host);
  render('moved');
  detail=host.querySelector('[data-purchase-detail="moved"]') as HTMLElement;
  expect(detail.textContent).toContain('已转给 宝泰辅料（NEW）');
  expect(queryByRole(detail,'button',{name:'转给其他供应商'})).toBeNull();
  act(()=>root.unmount());host.remove();host=document.createElement('div');document.body.append(host);root=createRoot(host);
  render('new');
  detail=host.querySelector('[data-purchase-detail="new"]') as HTMLElement;
  expect(detail.textContent).toContain('由 MOVED（青禾辅料）转入');
  await click(getByRole(detail,'button',{name:'查看原合同'}));
  expect(go).toHaveBeenCalledWith('procurement','moved',{detail:'full'});
});

it.each(['rfq',undefined])('opens the exact fabric RFQ from a return link with section %s',section=>{
 const f=materialDeliveryFixture(20);store.state=f.state;session.id='owner';
 store.state.rfqs=[{id:'rfq-return',code:'RFQ-RETURN',orderId:f.source.orderId,lineId:f.source.lineId,kind:'finished',domain:'fabric',description:'Twill supply',quantity:20,unit:'米',currency:'CNY',due:'2099-01-31',destination:'Factory',deadline:'2099-01-10',supplierIds:['mill','factory'],quotes:[],note:'',state:'open',createdAt:'2026-11-14',actor:'Fabric'}];
 render('rfq-return','list',section?{section}:{});
 expect((getByRole(host,'tab',{name:/^询价比价/}) as HTMLElement).getAttribute('aria-selected')).toBe('true');
 expect((getByRole(host,'button',{name:/^面料业务/}) as HTMLElement).getAttribute('aria-pressed')).toBe('true');
 expect(document.querySelector('[data-rfq-detail="rfq-return"]')?.textContent).toContain('Twill supply');
 expect(store.run).not.toHaveBeenCalled();
});
it('compares RFQ quotes in CNY, requires a reason to award a non-lowest quote, and preselects the supplier the user came from',async()=>{
  const st=store.state!,base={type:'成衣加工',country:'CN',address:'',capabilities:'',capacity:100,capacityUnit:'件',leadDays:7,blockReason:'',contacts:[],fileIds:[],note:'',createdAt:'',updatedAt:'',status:'active' as const};
  st.market.suppliers=[{...base,id:'a',code:'A',name:'江南成衣',ratings:[{id:'r',grade:'A',period:'2026 Q3',note:'',at:'',actor:''}]},{...base,id:'b',code:'B',name:'远山服装'},{...base,id:'c',code:'C',name:'恒彩印花',status:'paused',statusFrom:'2026-10-01'}] as any;
  (st as any).fxPeriodRates=[{id:'fx',currency:'USD',month:'2026-09',rate:'7.1180'}];
  const q=(id:string,supplierId:string,supplier:string,price:number,currency:string,promisedDue:string)=>({id,supplierId,supplier,declined:false,declineReason:'',price,currency,moq:0,promisedDue,terms:'月结 30 天',validUntil:'2099-12-31',note:'',fileIds:[],at:'2026-10-12T01:00:00Z',actor:'经办人'});
  (st as any).rfqs=[{id:'rfq1',code:'RFQ-2026-0001',orderId:'o',lineId:'l',kind:'processing',domain:'garment',description:'风衣 CMT',quantity:100,unit:'件',currency:'CNY',due:'2099-01-31',destination:'嘉兴仓',deadline:'2099-01-10',supplierIds:['a','b'],quotes:[q('qa','a','江南成衣',80,'CNY','2099-01-20'),q('qb','b','远山服装',12,'USD','2099-01-25')],note:'',state:'open',createdAt:'2026-10-11T01:00:00Z',actor:'经办人'}];
  act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'procurement',section:'rfq:a'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><ProcurementPage/></Nav.Provider></ToastProvider></MistRoot>));
  const list=getByRole(host,'table',{name:'询价单列表'});
  expect(list.textContent).toContain('RFQ-2026-0001');expect(list.textContent).toContain('80.00 CNY');expect(list.textContent).toContain('2 / 2 家');
  await click(getByRole(list,'row',{name:/RFQ-2026-0001/}));
  const detail=host.querySelector('[data-rfq-detail="rfq1"]') as HTMLElement;
  const cmp=getByRole(detail,'table',{name:'RFQ-2026-0001 比价'});
  expect(cmp.textContent).toContain('最低价');expect(cmp.textContent).toContain('≈ 85.416 CNY');expect(cmp.textContent).toContain('评级 A');
  await click(getByRole(detail,'button',{name:'定标 远山服装'}));
  let dialog=getByRole(document.body,'dialog');
  expect(dialog.textContent).toContain('非最低价（排名第 2）');
  await click(getByRole(dialog,'button',{name:'定标并生成采购草稿'}));
  expect(store.run).not.toHaveBeenCalled();
  typeInto(getByRole(dialog,'textbox',{name:'定标理由'}) as HTMLTextAreaElement,'交期更稳');
  await click(getByRole(dialog,'button',{name:'定标并生成采购草稿'}));
  expect(store.run).toHaveBeenLastCalledWith({type:'rfq.award',payload:{id:'rfq1',quoteId:'qb',reason:'交期更稳'}});
  await click(getByRole(host,'button',{name:'发起询价'}));
  expect(queryByRole(document.body,'dialog')).toBeNull();
  await advanceRfqNeed();
  dialog=host;
  expect((getByRole(dialog,'checkbox',{name:/江南成衣/}) as HTMLInputElement).checked).toBe(true);
  expect((getByRole(dialog,'checkbox',{name:/远山服装/}) as HTMLInputElement).checked).toBe(false);
  expect(queryByRole(dialog,'checkbox',{name:/恒彩印花/})).toBeNull();
});

function postReceiptFixture(){
  store.state!.fulfillment.purchases.push(purchase('post',approved({received:110})));
  store.state!.fulfillment.receipts.push({id:'r-post',purchaseId:'post',quantity:110,rejected:0,destination:'warehouse',location:'上海仓',date:'2026-10-12',evidence:'原收货单',fileIds:[],actor:'仓库',createdAt:'2026-10-12T02:00:00Z'});
  store.state!.fulfillment.stock.push({id:'stock-post',receiptId:'r-post',purchaseId:'post',quantity:110,available:110,location:'上海仓'} as any);
}
it.each(['finished','processing','material'] as const)('limits a production hold to matching delivery kinds: %s',async kind=>{
 const state=store.state!,p={...wholeGarmentPurchase(),kind};
 state.fulfillment.purchases.push(p,{...p,id:'other',code:'OTHER'});
 state.productions.push({id:'paused',sourcePurchaseId:p.id,code:'PAUSED',orderId:'o',lineId:'l',order:'SO-1',name:'风衣',factory:'工厂',qty:100,due:p.due,pct:0,img:'coat',col:'cut'});
 state.fulfillment.productionFacts.push({productionId:'paused',sizes:[],revision:1,hold:{actor:'业务员',at:'2026-10-13T10:00:00Z',category:'other',reason:'核对工艺'}});
 const label=kind==='processing'?'登记加工回交':'登记本次交付';
 render(p.id);const action=getByRole(host,'button',{name:label}) as HTMLButtonElement;
 expect(action.disabled).toBe(kind!=='material');
 if(kind!=='material'){expect(action.title).toContain('暂停');await click(action);expect(document.querySelector('[role="dialog"]')).toBeNull();}
 render('other');expect((getByRole(host,'button',{name:label}) as HTMLButtonElement).disabled).toBe(false);
 expect(store.run).not.toHaveBeenCalled();
});

it('stops a prepared garment delivery when its own production is put on hold',async()=>{
 const state=store.state!,p=wholeGarmentPurchase();
 state.fulfillment.purchases.push(p);state.productions.push({id:'branch',sourcePurchaseId:p.id,orderId:'o',lineId:'l',order:'SO-1',name:'风衣',factory:'工厂',code:'PR',qty:100,due:p.due,pct:0,img:'coat',col:'cut'});
 render(p.id);await click(getByRole(host,'button',{name:'登记本次交付'}));
 const dialog=getByRole(document.body,'dialog',{name:'登记成品交接'});
 typeInto(getByRole(dialog,'textbox',{name:'点数与交接依据'}) as HTMLTextAreaElement,'待复核交接单');
 state.fulfillment.productionFacts.push({productionId:'branch',sizes:[],revision:1,hold:{actor:'业务员',at:'2026-10-13T10:00:00Z',category:'other',reason:'待复核'}});
 render(p.id);await click(getByRole(dialog,'button',{name:'登记本次交付'}));
 expect(dialog.textContent).toContain('生产分支已暂停');expect(store.run).not.toHaveBeenCalled();
});

function wholeGarmentPurchase(){
 store.state!.orderLines[0].fulfillmentMode='full_package';
 return purchase('whole',approved({kind:'finished',unit:'件',offlineSend:{at:'2026-10-10T08:00:00Z',actor:'经办人',evidence:'线下发出',fileIds:[]},supplierConfirmation:{at:'2026-10-11T08:00:00Z',actor:'经办人',confirmedDue:'2026-10-30',evidence:'供方确认',fileIds:[]}}));
}
it('blocks fractional finished garment receipt and rejection before sending a command',async()=>{
 store.state!.fulfillment.purchases.push(wholeGarmentPurchase());render('whole');await click(getByRole(host,'button',{name:'登记本次交付'}));const dialog=getByRole(document.body,'dialog',{name:'登记成品交接'});
 typeInto(getByRole(dialog,'spinbutton',{name:'接收数量（件）'}) as HTMLInputElement,'0.5');typeInto(getByRole(dialog,'textbox',{name:'点数与交接依据'}) as HTMLTextAreaElement,'点数交接');await click(getByRole(dialog,'button',{name:'登记本次交付'}));expect(store.run).not.toHaveBeenCalled();expect(dialog.textContent).toContain('成衣接收数量须为整数');
 typeInto(getByRole(dialog,'spinbutton',{name:'接收数量（件）'}) as HTMLInputElement,'1');typeInto(getByRole(dialog,'spinbutton',{name:'拒收数量（件）'}) as HTMLInputElement,'0.5');await click(getByRole(dialog,'button',{name:'登记本次交付'}));expect(store.run).not.toHaveBeenCalled();expect(dialog.textContent).toContain('成衣拒收数量须为整数');
});
it('blocks fractional finished garment post-receipt rejection before changing inventory',async()=>{
 postReceiptFixture();Object.assign(store.state!.fulfillment.purchases[0],{kind:'finished',unit:'件'});store.state!.orderLines[0].fulfillmentMode='full_package';render('post');await click(getByRole(host,'button',{name:'转为拒收'}));const dialog=getByRole(document.body,'dialog');typeInto(getByRole(dialog,'spinbutton',{name:'转拒收数量（件）'}) as HTMLInputElement,'0.5');typeInto(getByRole(dialog,'textbox',{name:'拒收货物位置'}) as HTMLInputElement,'拒收区');typeInto(getByRole(dialog,'textbox',{name:'拒收依据'}) as HTMLTextAreaElement,'复核');await click(getByRole(dialog,'button',{name:'确认拒收'}));expect(store.run).not.toHaveBeenCalled();expect(dialog.textContent).toContain('成衣转拒收数量须为整数');
});
it('blocks fractional finished garment return before consuming rejected quantities',async()=>{
 const p=wholeGarmentPurchase();p.received=98;store.state!.fulfillment.purchases.push(p);store.state!.fulfillment.receipts.push({id:'r-whole',purchaseId:p.id,quantity:98,rejected:2,destination:'warehouse',location:'仓库',date:'2026-10-12',evidence:'点数',fileIds:[],actor:'仓库',createdAt:'2026-10-12T02:00:00Z'});render(p.id);await click(getByRole(host,'button',{name:'登记退货 / 换货'}));const dialog=getByRole(document.body,'dialog');typeInto(getByRole(dialog,'spinbutton',{name:'退回数量（件）'}) as HTMLInputElement,'0.5');typeInto(getByRole(dialog,'textbox',{name:'供应商确认依据'}) as HTMLTextAreaElement,'供方同意');await click(getByRole(dialog,'button',{name:'登记退换'}));expect(store.run).not.toHaveBeenCalled();expect(dialog.textContent).toContain('成衣退换数量须为整数');
});
it('submits a post-receipt rejection for the exact receipt and defaults to its over-delivery',async()=>{
  postReceiptFixture();render('post');await click(getByRole(host,'button',{name:'转为拒收'}));
  const dialog=getByRole(document.body,'dialog');
  expect((getByRole(dialog,'spinbutton',{name:'转拒收数量（个）'}) as HTMLInputElement).value).toBe('10');
  typeInto(getByRole(dialog,'textbox',{name:'拒收货物位置'}) as HTMLInputElement,'拒收区');
  typeInto(getByRole(dialog,'textbox',{name:'拒收依据'}) as HTMLTextAreaElement,'多交货物不予接受');
  await click(getByRole(dialog,'button',{name:'确认拒收'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.procurement.rejectReceived',payload:{receiptId:'r-post',quantity:10,location:'拒收区',evidence:'多交货物不予接受'}});
});
it('hides receipt rejection for read-only users and blocks settled receipts',()=>{
  postReceiptFixture();session.denied.add('procurement:write');render('post');
  expect(queryByRole(host,'button',{name:'转为拒收'})).toBeNull();
  session.denied.clear();store.state!.payables!.settlements!.push({id:'settled',purchaseId:'post',receiptIds:['r-post'],state:'confirmed',quantity:110,amount:33,submittedAt:'2026-10-12T02:00:00Z',confirmation:{actorId:'finance',actor:'财务',at:'2026-10-12T03:00:00Z',suggestedPrepayment:0,prepaymentApplied:0,adjustReason:'',note:''}} as any);render('post');
  const button=getByRole(host,'button',{name:'转为拒收'}) as HTMLButtonElement;expect(button.disabled).toBe(true);expect(button.title).toContain('结算');
});

it('uses the source product name and keeps full contract wording available on request',async()=>{
  store.state!.orderLines[0].style='FAB-1';
  store.state!.market.products.push({id:'product',sku:'FAB-1',name:'羊毛混纺斜纹'} as any);
  store.state!.fulfillment.purchases.push(purchase('brief',approved({kind:'finished',description:'羊毛70%，再生涤纶30%，300g，幅宽148cm，按确认样生产',note:'深藏青、浅石色各1500米'})));
  render('brief');
  const detail=host.querySelector('[data-purchase-detail="brief"]') as HTMLElement;
  expect(detail.querySelector('.mist-h2')?.textContent).toBe('羊毛混纺斜纹');
  expect(detail.textContent).not.toContain('羊毛70%');
  await click(getByRole(detail,'button',{name:'规格与约定'}));
  expect(detail.textContent).toContain('羊毛70%，再生涤纶30%，300g，幅宽148cm，按确认样生产');
  expect(store.state!.fulfillment.purchases[0].description).toContain('羊毛70%');
});

it.each(['warehouse','supplier'] as const)('records the processing target only on direct supplier receipts: %s',async destination=>{
  const f=materialDeliveryFixture(100.3,false);store.state=f.state;session.id='owner';render(f.purchaseId);
  await click(getByRole(host,'button',{name:'登记本次交付',exact:true}));
  const dialog=getByRole(document.body,'dialog',{name:'登记收料'}),path=getByRole(dialog,'combobox',{name:'交付路径'}) as HTMLSelectElement;
  act(()=>{path.value=destination;path.dispatchEvent(new Event('change',{bubbles:true}));});
  expect((getByRole(dialog,'combobox',{name:'直送加工单'}) as HTMLSelectElement).value).toBe(f.productionId);
  typeInto(getByRole(dialog,'textbox',{name:'点数与交接依据'}) as HTMLTextAreaElement,'Delivery note');
  await click(getByRole(dialog,'button',{name:'登记本次交付',exact:true}));
  const command=store.run.mock.calls.at(-1)![0],payload=command.payload;expect(command.type).toBe(destination==='supplier'?'fulfillment.materials.deliver':'fulfillment.procurement.receive');expect(payload.destination).toBe(destination==='warehouse'?'warehouse':undefined);expect(payload.targetProductionId).toBe(destination==='supplier'?f.productionId:undefined);
});

it('sends greige straight to the same item\'s dyeing contract and lets the dyed fabric enter stock',async()=>{
  const f=fabricStagedFixture();store.state=f.state;session.id='sales';render(f.greige);
  await click(getByRole(host,'button',{name:'登记本次交付',exact:true}));
  let dialog=getByRole(document.body,'dialog',{name:'登记收料'});const path=getByRole(dialog,'combobox',{name:'交付路径'}) as HTMLSelectElement;
  act(()=>{path.value='supplier';path.dispatchEvent(new Event('change',{bubbles:true}));});
  expect((getByRole(dialog,'combobox',{name:'直送加工单'}) as HTMLSelectElement).value).toBe(f.branch.id);
  typeInto(getByRole(dialog,'textbox',{name:'点数与交接依据'}) as HTMLTextAreaElement,'织厂送货单 WJ-1013');
  await click(getByRole(dialog,'button',{name:'登记本次交付',exact:true}));
  expect(store.run.mock.calls.at(-1)![0]).toMatchObject({type:'fulfillment.materials.deliver',payload:{id:f.greige,targetProductionId:f.branch.id,quantity:3800}});
  render(f.dyeing);await click(getByRole(host,'button',{name:'登记加工回交'}));
  dialog=getByRole(document.body,'dialog',{name:'登记加工回交'});const paths=getByRole(dialog,'combobox',{name:'交付路径'}) as HTMLSelectElement;
  expect(paths.value).toBe('warehouse');expect([...paths.options].filter(o=>o.value).map(o=>o.textContent)).toEqual(['入我方仓库','加工厂直送客户或指定地点']);
});
it('shows counted greige against returned fabric and the agreed loss on the dyeing contract',()=>{
  const f=fabricStagedFixture({lossPercent:5}),id=f.deliver();
  f.run({type:'fulfillment.materials.confirm',payload:{kind:'direct',id,acceptedQuantity:3800,rejectedQuantity:0,expectedReceivingRevision:0,evidence:'染厂验坯'}});
  f.release();f.run({type:'fulfillment.procurement.receive',payload:{id:f.dyeing,quantity:3550,rejected:0,destination:'warehouse',location:'上海仓',date:'2026-10-13',evidence:'码单',fileIds:[]}});
  store.state=f.state;session.id='sales';render(f.dyeing);
  const text=host.textContent!;
  expect(text).toContain('投入与产出');expect(text).toContain('3800 米');expect(text).toContain('3550 米');expect(text).toContain('6.58%');
  expect(text).toContain('损耗超出约定');expect(text).toContain('约定加工损耗 5%');
  render(f.greige);expect(host.textContent).not.toContain('投入与产出');
});
it('asks for the weight per metre only on greige bought by kilogram, and the loss only on fabric processing',async()=>{
  const f=fabricStagedFixture();store.state=f.state;session.id='sales';
  render(undefined,'list',{orderLineId:f.lineId,section:'order:'+f.orderId});
  await click(getAllByRole(host,'button',{name:/^新建(采购订单|委外加工单)$/})[0]);
  const pick=(name:string|RegExp,value:string)=>{const el=getByRole(host,'combobox',{name}) as HTMLSelectElement;act(()=>{el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));});};
  pick('来源条目','line:'+f.lineId);pick('采购内容','material:greige');pick(/供应商/,'weaver');
  typeInto(getByRole(host,'textbox',{name:'采购品名'}) as HTMLInputElement,'CT-2103 坯布');
  await click(getByRole(host,'button',{name:'下一步',exact:true}));
  const unit=getByRole(host,'combobox',{name:'计量单位'}) as HTMLSelectElement;
  expect(queryByRole(host,'spinbutton',{name:'每米重量（公斤/米）'})).toBeNull();
  act(()=>{unit.value='公斤';unit.dispatchEvent(new Event('change',{bubbles:true}));});
  expect(getByRole(host,'spinbutton',{name:'每米重量（公斤/米）'})).toBeTruthy();
  expect(queryByRole(host,'spinbutton',{name:'约定加工损耗（%）'})).toBeNull();
  typeInto(getByRole(host,'spinbutton',{name:'每米重量（公斤/米）'}) as HTMLInputElement,'0.72');
  await click(getByRole(host,'button',{name:'下一步',exact:true}));
  expect(host.textContent).toContain('入库前来料检验');
});
it('lets greige go to an intermediate dyeing contract and the dyed fabric on to the finishing contract',async()=>{
  const f=fabricStagedFixture({intermediateDyeing:true}),finishing=f.contract('processing',3600,'米',{lossPercent:3},'finisher');
  const finishBranch=f.state.productions.find(p=>p.sourcePurchaseId===finishing)!;
  store.state=f.state;session.id='sales';render(f.greige);
  await click(getByRole(host,'button',{name:'登记本次交付',exact:true}));
  let dialog=getByRole(document.body,'dialog',{name:'登记收料'});
  const path=getByRole(dialog,'combobox',{name:'交付路径'}) as HTMLSelectElement;act(()=>{path.value='supplier';path.dispatchEvent(new Event('change',{bubbles:true}));});
  const target=getByRole(dialog,'combobox',{name:'直送加工单'}) as HTMLSelectElement;
  expect([...target.options].filter(o=>o.value).map(o=>o.value)).toEqual(['contract:'+f.dyeing,finishBranch.id]);
  act(()=>{target.value='contract:'+f.dyeing;target.dispatchEvent(new Event('change',{bubbles:true}));});
  typeInto(getByRole(dialog,'textbox',{name:'点数与交接依据'}) as HTMLTextAreaElement,'织厂送货单');
  await click(getByRole(dialog,'button',{name:'登记本次交付',exact:true}));
  const sent=store.run.mock.calls.at(-1)![0];expect(sent).toMatchObject({type:'fulfillment.materials.deliver',payload:{id:f.greige,targetPurchaseId:f.dyeing}});expect(sent.payload.targetProductionId).toBeUndefined();
  render(f.dyeing);expect(host.textContent).not.toContain('待放行');expect(host.textContent).toContain('前道加工，成品交下一道加工厂');
  await click(getByRole(host,'button',{name:'登记加工回交'}));
  dialog=getByRole(document.body,'dialog',{name:'登记加工回交'});
  const paths=getByRole(dialog,'combobox',{name:'交付路径'}) as HTMLSelectElement;expect([...paths.options].filter(o=>o.value).map(o=>o.textContent)).toEqual(['入我方仓库','直送下一道加工厂']);
});
it('does not call confirmed processing started until the exact production branch has a release',()=>{
  store.state!.fulfillment.purchases.push(purchase('start',approved({kind:'processing',offlineSend:{at:'2026-10-04T08:00:00Z',actor:'经办人',evidence:'交厂',fileIds:[],revision:1},supplierConfirmation:{at:'2026-10-05T08:00:00Z',actor:'经办人',evidence:'回函',confirmedDue:'2026-10-30',fileIds:[],revision:1}})));
  store.state!.productions.push({id:'branch',sourcePurchaseId:'start',orderId:'o',lineId:'l',col:'cut',pct:0} as any);
  render('start');expect(host.textContent).toContain('待放行');expect(host.textContent).not.toContain('加工中 ·');
  store.state!.fulfillment.productionFacts.push({productionId:'other',release:{at:'',actor:'',note:''}} as any);render('start');expect(host.textContent).toContain('待放行');
  store.state!.fulfillment.productionFacts.push({productionId:'branch',release:{at:'',actor:'',note:''}} as any);render('start');expect(host.textContent).not.toContain('待放行');expect(host.textContent).toContain('加工中');
  (store.state!.fulfillment.productionFacts.at(-1) as any).hold={at:'',actor:'',category:'material',reason:'待料'};render('start');expect(host.textContent).toContain('已暂停');
});

it('excludes service providers from production purchases and RFQ invitations',async()=>{
  store.state!.market.suppliers.push({id:'service',code:'LOG-001',name:'浦江物流',type:'服务商',status:'active',capabilities:'成衣面料物流',capacity:0,capacityUnit:'',leadDays:0,contacts:[],country:'中国',address:'上海',blockReason:'',fileIds:[],note:'',createdAt:'',updatedAt:''});
  render();await click(getAllByRole(host,'button',{name:'新建采购订单'})[0]);
  const supplier=getByRole(document.body,'combobox',{name:'供应商'});expect(supplier.textContent).not.toContain('浦江物流');
  await click(getByRole(document.body,'button',{name:'返回列表',exact:true}));
  await click(getByRole(host,'tab',{name:/^询价比价/}));await click(getAllByRole(host,'button',{name:'发起询价',exact:true})[0]);
  await advanceRfqNeed();
  expect(queryByRole(document.body,'checkbox',{name:'浦江物流 · 服务商'})).toBeNull();
});

it('excludes void, cancelled and pending-cancellation orders from new procurement sources',async()=>{
  for(const [id,governance] of [['void',{status:'void'}],['cancelled',{status:'cancelled'}],['cancelling',{status:'approved',cancellation:{status:'pending'}}]] as const){
    store.state!.orders.push({id,code:id,type:'garment',currency:'USD',governance} as any);
    store.state!.orderLines.push({...store.state!.orderLines[0],id:id+'-line',orderId:id});
  }
  render();await click(getAllByRole(host,'button',{name:'新建采购订单'})[0]);
  expect([...(getByRole(host,'combobox',{name:'来源条目'}) as HTMLSelectElement).options].map(o=>o.value)).toEqual(['','line:l']);
  await click(getByRole(host,'button',{name:'返回列表',exact:true}));
  await click(getByRole(host,'tab',{name:/^询价比价/}));await click(getByRole(host,'button',{name:'发起询价',exact:true}));
  expect([...(getByRole(host,'combobox',{name:'来源条目'}) as HTMLSelectElement).options].map(o=>o.value)).toEqual(['','line:l']);
});
it.each(['void','cancelled','cancelling'])('disables new procurement from a locked order route: %s',async status=>{
  store.state!.orders[0].governance=(status==='cancelling'?{status:'approved',cancellation:{status:'pending'}}:{status}) as any;
  render(undefined,'list',{section:'order:o',orderLineId:'l'});
  expect(getAllByRole(host,'button',{name:'新建采购订单'}).every(button=>(button as HTMLButtonElement).disabled)).toBe(true);
  await click(getByRole(host,'tab',{name:/^询价比价/}));expect((getByRole(host,'button',{name:'发起询价',exact:true}) as HTMLButtonElement).disabled).toBe(true);
});

it('keeps an order-scoped RFQ list on that line and carries its need into the page form',async()=>{
 const st=store.state!;st.orders[0].due='2099-01-31';st.orders[0].governance={contract:{deliveryPlace:'嘉兴仓'}} as any;
 st.orders.push({id:'other',code:'OTHER',type:'garment'} as any);st.orderLines.push({...st.orderLines[0],id:'other-line',orderId:'other'});
 const request=(id:string,lineId:string,orderId:string)=>({id,code:id,orderId,lineId,kind:'processing',domain:'garment',description:id,quantity:100,unit:'件',currency:'CNY',due:'2099-01-31',destination:'嘉兴仓',deadline:'2099-01-10',supplierIds:[],quotes:[],note:'',state:'open',createdAt:'',actor:''});
 (st as any).rfqs=[request('CURRENT','l','o'),request('OTHER-RFQ','other-line','other')];
 render(undefined,'list',{section:'order:o',orderLineId:'l'});await click(getByRole(host,'tab',{name:/^询价比价\s*1$/}));
 const list=getByRole(host,'table',{name:'询价单列表'});expect(list.textContent).toContain('CURRENT');expect(list.textContent).not.toContain('OTHER-RFQ');
 await click(getByRole(host,'button',{name:'发起询价',exact:true}));expect(queryByRole(document.body,'dialog')).toBeNull();
 expect((getByRole(host,'combobox',{name:'来源条目'}) as HTMLSelectElement).value).toBe('line:l');
 expect((getByRole(host,'textbox',{name:'询价内容'}) as HTMLInputElement).value).toBe('风衣');
 expect((getByRole(host,'spinbutton',{name:'需求数量'}) as HTMLInputElement).value).toBe('100');
 expect((getByRole(host,'textbox',{name:'交付地点'}) as HTMLInputElement).value).toBe('嘉兴仓');
 expect((host.querySelector('input[type="date"]') as HTMLInputElement).value).toBe('2099-01-31');
});
it.each(['purchase','rfq'])('closes and discards a %s editor when write access is revoked',async kind=>{
 render();if(kind==='rfq')await click(getByRole(host,'tab',{name:/^询价比价/}));
 await click(getAllByRole(host,'button',{name:kind==='rfq'?'发起询价':'新建采购订单',exact:true})[0]);
 expect(getByRole(host,'button',{name:'返回列表',exact:true})).toBeTruthy();
 session.denied.add('procurement:write');render();expect(queryByRole(host,'button',{name:'返回列表',exact:true})).toBeNull();
 session.denied.delete('procurement:write');render();expect(queryByRole(host,'button',{name:'返回列表',exact:true})).toBeNull();
});

it.each([false,true])('keeps assigned approval independent of procurement write access: %s',async canWrite=>{
 session.id='boss';if(!canWrite)session.denied.add('procurement:write');
 store.state!.fulfillment.purchases.push(purchase('approve-only',{state:'pending',submittedAt:'2026-10-02T08:00:00Z'}));
 render('approve-only');await click(getByRole(host,'button',{name:'批准承诺',exact:true}));
 let dialog=getByRole(document.body,'dialog');
 typeInto(getByRole(dialog,'textbox',{name:'审批意见',exact:true}) as HTMLTextAreaElement,'规格及报价已核对');
 await click(getByRole(dialog,'button',{name:'批准',exact:true}));
 expect(store.run).not.toHaveBeenCalled();expect(dialog.textContent).toContain('请先手写签字');
 await signPads(dialog);await click(getByRole(dialog,'button',{name:'批准',exact:true}));
 expect(store.run).toHaveBeenLastCalledWith({type:'fulfillment.procurement.decide',payload:{id:'approve-only',decision:'approved',note:'规格及报价已核对'}},SIGNED);
 await click(getByRole(host,'button',{name:'批准承诺',exact:true}));expect(getByRole(document.body,'dialog')).toBeTruthy();
 session.denied.add('procurement:approve');render('approve-only');expect(queryByRole(document.body,'dialog')).toBeNull();
 session.denied.delete('procurement:approve');render('approve-only');expect(queryByRole(document.body,'dialog')).toBeNull();
 expect(store.run).toHaveBeenCalledTimes(1);
});

it.each(['awarded','cancelled'])('keeps closed RFQ history visible without obsolete action controls: %s',async state=>{
 (store.state as any).rfqs=[{id:'closed',code:'RFQ-CLOSED',orderId:'o',lineId:'l',kind:'processing',domain:'garment',description:'风衣加工',quantity:100,unit:'件',currency:'CNY',due:'2099-01-31',destination:'嘉兴仓',deadline:'2099-01-10',supplierIds:[],quotes:[],note:'原要求',state,createdAt:'',actor:'经办人',...(state==='cancelled'?{cancelled:{reason:'需求结束'}}:{award:{supplier:'江南成衣',purchaseId:'po',purchaseCode:'PO-CLOSED',flags:[],reason:''}})}];
 render();await click(getByRole(host,'tab',{name:/^询价比价/}));await click(getByRole(getByRole(host,'table',{name:'询价单列表'}),'row',{name:/RFQ-CLOSED/}));
 const detail=host.querySelector('[data-rfq-detail="closed"]') as HTMLElement;expect(detail.textContent).toContain('原要求');
 for(const name of ['登记报价','登记谢绝','追加邀请','取消询价'])expect(queryByRole(detail,'button',{name,exact:true})).toBeNull();
});

it('prepares a full-package garment as a finished-goods purchase rather than processing',async()=>{
 store.state!.orderLines[0].fulfillmentMode='full_package';
 render(undefined,'list',{section:'order:o',orderLineId:'l'});
 await click(getAllByRole(host,'button',{name:'新建采购订单'})[0]);
 const content=getByRole(host,'combobox',{name:'采购内容'}) as HTMLSelectElement;
 expect([...content.options].map(option=>option.value)).toContain('finished');
 expect(content.value).toBe('finished');
});

it.each(['finished','processing'] as const)('names %s handover paths by the real goods or service',async kind=>{
 const p=purchase('handover',approved({kind,unit:'件',offlineSend:{at:'2026-10-13T08:00:00Z',actor:'业务',evidence:'已发出',fileIds:[]},supplierConfirmation:{at:'2026-10-13T08:30:00Z',actor:'业务',evidence:'已确认',fileIds:[],confirmedDue:'2026-10-30'}}));
 store.state!.fulfillment.purchases.push(p);render(p.id);await click(getByRole(host,'button',{name:kind==='processing'?'登记加工回交':'登记本次交付'}));
 const dialog=getByRole(document.body,'dialog',{name:kind==='finished'?'登记成品交接':'登记加工回交'});
 const paths=getByRole(dialog,'combobox',{name:'交付路径'}) as HTMLSelectElement;
 if(kind==='finished'){expect(paths.textContent).toContain('工厂或指定地点交接');expect(paths.textContent).not.toContain('加工方');}
 else{expect([...paths.options].some(option=>option.value==='warehouse')).toBe(true);expect(paths.textContent).toContain('成品入我方仓库');expect(paths.value).toBe('supplier');}
});
it('defaults a new purchase due date before the order delivery and treats mainland suppliers as domestic',()=>{
 expect(factoryDueFor('2026-12-20','2026-10-31')).toBe('2026-12-10');
 expect(factoryDueFor('2026-11-03','2026-10-31')).toBe('2026-10-31');
 expect(factoryDueFor(undefined,'2026-10-31')).toBe('2026-10-31');
 expect(isDomesticSupplier({country:'中国'})).toBe(true);expect(isDomesticSupplier({country:'China'})).toBe(true);
 expect(isDomesticSupplier({country:'中国香港'})).toBe(false);expect(isDomesticSupplier({country:'Vietnam'})).toBe(false);
});
it('points to supplier setup when no supplier can take a purchase order',async()=>{
  store.state!.suppliers=[];render();
  expect(host.textContent).toContain('还没有可下采购单的供应商');
  await click(getByRole(host,'button',{name:'去建立供应商'}));expect(go).toHaveBeenCalledWith('suppliers');
  session.denied.add('suppliers:write');render();
  expect(queryByRole(host,'button',{name:'去建立供应商'})).toBeNull();expect(host.textContent).toContain('请业务负责人先建立供应商档案');
  session.denied.add('procurement:write');render();expect(host.textContent).not.toContain('还没有可下采购单的供应商');
});

it('opens SettlementSubmitDialog in-place once goods are delivered even without finance view access',async()=>{
  store.state!.fulfillment.purchases.push(purchase('fresh',approved()),purchase('done',approved({received:100})));
  store.state!.fulfillment.receipts.push({id:'rc-done',purchaseId:'done',quantity:100,rejected:0,destination:'warehouse',location:'嘉兴仓',date:'2026-10-12',evidence:'点数合格',fileIds:[],actor:'仓库',createdAt:'2026-10-12T08:00:00Z'});
  session.deniedViews.add('payment-vouchers');
  render('fresh');expect(queryByRole(host,'button',{name:'提交结算'})).toBeNull();
  render('done');await click(getByRole(host,'button',{name:'提交结算'}));
  expect(go).not.toHaveBeenCalledWith('payment-vouchers','done',{section:'payables'});
  const dialog=getByRole(document.body,'dialog',{name:'提交结算'});
  expect(dialog.querySelector<HTMLInputElement>('[data-settle-receipt="rc-done"] input')!.checked).toBe(true);
  store.run.mockResolvedValueOnce({result:{id:'st-new'}});
  await click(getByRole(dialog,'button',{name:'提交复核'}));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'payable.settlement.submit',payload:expect.objectContaining({purchaseId:'done',receiptIds:['rc-done']})}));
  expect(queryByRole(document.body,'dialog',{name:'提交结算'})).toBeNull();
  session.denied.add('procurement:write');render('done');expect(queryByRole(host,'button',{name:'提交结算'})).toBeNull();
});
it('shows settlement and payment overview on approved purchase and hides all amounts for H2 masked roles',async()=>{
  store.state!.fulfillment.purchases.push(purchase('fin-po',approved({quantity:100,price:50,received:60})));
  store.state!.payables={
    bills:[{id:'b1',code:'AP-1',supplierId:'s',supplier:'青禾辅料',invoiceNo:'INV-1',invoiceDate:'2026-10-10',currency:'CNY',amount:3000,taxAmount:0,taxRate:'13%',lines:[{purchaseId:'fin-po',purchaseCode:'FIN-PO',kind:'material',amount:3000,settlementId:'st1'}],due:'2026-11-10',dueBasis:'月结30天',state:'open',registeredAt:'2026-10-10T00:00:00Z',registeredBy:'财务',fileIds:[],note:''} as any],
    payments:[
      {id:'pay-pre',code:'SP-PRE',purpose:'prepayment',purchaseId:'fin-po',supplierId:'s',supplier:'青禾辅料',currency:'CNY',amount:1000,date:'2026-10-05',reference:'PRE-1',actor:'财务',createdAt:'2026-10-05T00:00:00Z',fileIds:[],note:''} as any,
      {id:'pay-bill',code:'SP-BILL',purpose:'bill',supplierId:'s',supplier:'青禾辅料',currency:'CNY',amount:500,date:'2026-10-11',reference:'BILL-1',actor:'财务',createdAt:'2026-10-11T00:00:00Z',fileIds:[],note:''} as any,
    ],
    allocations:[{id:'al1',supplierPaymentId:'pay-bill',billId:'b1',amount:500,currency:'CNY',at:'2026-10-11T00:00:00Z',actor:'财务'} as any],
    reversals:[],requests:[],plans:[],deductions:[],prepaymentMoves:[],
    settlements:[{id:'st1',code:'ST-1',purchaseId:'fin-po',purchaseCode:'FIN-PO',supplierId:'s',supplier:'青禾辅料',currency:'CNY',unit:'个',price:50,receiptIds:['r1'],quantity:60,rejected:0,amount:3000,final:false,disputes:[],note:'',fileIds:[],state:'confirmed',submitterId:'buyer',submittedBy:'经办人',submittedAt:'2026-10-09T00:00:00Z',confirmation:{actorId:'fin',actor:'财务',at:'2026-10-09T10:00:00Z',suggestedPrepayment:600,prepaymentApplied:600,adjustReason:'',note:''}} as any],
  };
  render('fin-po');
  const box=host.querySelector('[data-procurement-finance-summary="fin-po"]')!;
  expect(box).toBeTruthy();
  expect(box.textContent).toContain('5,000.00 CNY');
  expect(box.textContent).toContain('3,000.00 CNY');
  expect(box.textContent).toContain('1,500.00 CNY');
  expect(box.textContent).toContain('3,500.00 CNY');
  await click(getByRole(box as HTMLElement,'button',{name:'查看票据'}));
  expect(go).toHaveBeenCalledWith('payment-vouchers','b1',{section:'payables'});
  // H2 掩码角色（如 QC，无采购写权限且无 reports:admin）不得看到结算与付款概览及任何金额。
  session.denied.add('procurement:write');session.denied.add('reports:admin');
  render('fin-po');
  expect(host.querySelector('[data-procurement-finance-summary="fin-po"]')).toBeNull();
  expect(host.textContent).not.toContain('5,000.00 CNY');
});

function draftConcurrencyFixture(){
 store.workspace={id:'workspace',revision:7};
 store.state!.market.suppliers=[{id:'s',name:'青禾辅料',country:'CN',status:'active'} as any];
 store.state!.fulfillment.purchases=[purchase('draft-race',{supplierId:'s',supplier:'青禾辅料',materialKind:'trims',price:0.3,terms:'到货验收合格后付款'})];
}
async function advanceDraftToReview(){for(let i=0;i<3;i++)await click(getByRole(host,'button',{name:'下一步',exact:true}));}
it('retains the local purchase draft but refuses to overwrite a new supplier price received in the background',async()=>{
 draftConcurrencyFixture();render('draft-race');await click(getByRole(host,'button',{name:'编辑草稿',exact:true}));
 store.state=structuredClone(store.state);store.state!.fulfillment.purchases[0].price=0.4;store.workspace={id:'workspace',revision:8};render('draft-race');
 await advanceDraftToReview();await click(getByRole(host,'button',{name:'保存草稿',exact:true}));
 expect(store.run).not.toHaveBeenCalled();expect(host.textContent).toContain('采购草稿已更新，请重新打开后核对');
 await click(getByRole(host,'button',{name:'上一步',exact:true}));await click(getByRole(host,'button',{name:'上一步',exact:true}));
 expect((getByRole(host,'spinbutton',{name:'含税 / 约定单价',exact:true}) as HTMLInputElement).value).toBe('0.3');
});
it('allows unrelated workspace updates while binding the purchase save to its checked revision',async()=>{
 draftConcurrencyFixture();render('draft-race');await click(getByRole(host,'button',{name:'编辑草稿',exact:true}));
 store.state=structuredClone(store.state);store.workspace={id:'workspace',revision:8};render('draft-race');
 await advanceDraftToReview();await click(getByRole(host,'button',{name:'保存草稿',exact:true}));
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.procurement.save',payload:expect.objectContaining({id:'draft-race',price:0.3})}),{expectedRevision:8});
});
it('refuses a stale purchase editor after another actor submits that draft for approval',async()=>{
 draftConcurrencyFixture();render('draft-race');await click(getByRole(host,'button',{name:'编辑草稿',exact:true}));
 store.state=structuredClone(store.state);store.state!.fulfillment.purchases[0].state='pending';store.workspace={id:'workspace',revision:8};render('draft-race');
 await advanceDraftToReview();await click(getByRole(host,'button',{name:'保存草稿',exact:true}));
 expect(store.run).not.toHaveBeenCalled();expect(host.textContent).toContain('采购草稿已更新，请重新打开后核对');
});

function approvedAmendmentFixture(){
 store.workspace={id:'workspace',revision:7};
 store.state!.market.suppliers=[{id:'s',name:'青禾辅料',country:'CN',status:'active'} as any];
 store.state!.fulfillment.purchases=[purchase('amend-race',{...approved(),materialKind:'trims',price:0.3})];
}
async function closureDialog(action:'cancel'|'transfer'){
 approvedAmendmentFixture();store.state!.market.suppliers.push({id:'next',name:'新供方',country:'CN',type:'辅料',status:'active'} as any);
 render('amend-race');await click(getByRole(host,'button',{name:action==='cancel'?'取消合同':'转给其他供应商',exact:true}));
 const d=getByRole(document.body,'dialog',{name:action==='cancel'?'取消合同':'转给其他供应商',exact:true});
 const reason=getByRole(d,'textbox',{name:action==='cancel'?'取消原因与工厂确认依据':'转移原因与原供应商确认依据'}) as HTMLTextAreaElement;typeInto(reason,'原供方同意未执行合同终止，数量与规格须以当前合同核对。');
 if(action==='transfer'){const supplier=getByRole(d,'combobox',{name:'新供应商'}) as HTMLSelectElement;act(()=>{supplier.value='next';supplier.dispatchEvent(new Event('change',{bubbles:true}));});}
 return{d,reason,submit:()=>click(getByRole(d,'button',{name:action==='cancel'?'确认取消':'确认转移',exact:true}))};
}
it.each(['cancel','transfer'] as const)('refuses a %s form after the source contract changes without losing its reason',async action=>{
 const{d,reason,submit}=await closureDialog(action);store.state=structuredClone(store.state);store.state!.fulfillment.purchases[0].price=0.4;store.workspace={id:'workspace',revision:8};render('amend-race');await submit();expect(store.run).not.toHaveBeenCalled();expect(d.textContent).toContain('采购合同已更新，请重新打开后核对');expect(reason.value).toContain('原供方同意');
});
it.each(['cancel','transfer'] as const)('refuses a %s form after a colleague posts new prepayment on its source',async action=>{
 const{d,submit}=await closureDialog(action);store.state=structuredClone(store.state);store.state!.payables.payments.push({id:'new-prepay',paymentId:'cash',purpose:'prepayment',purchaseId:'amend-race',supplierId:'s',currency:'CNY',amount:10} as any);expect(purchasePrepaymentReadback(store.state!,'amend-race').available).toBe(10);store.workspace={id:'workspace',revision:8};render('amend-race');await submit();expect(store.run).not.toHaveBeenCalled();expect(d.textContent).toContain('采购合同已更新，请重新打开后核对');
});
it.each(['cancel','transfer'] as const)('permits unrelated changes for %s and binds the checked workspace revision',async action=>{
 const{submit}=await closureDialog(action);store.state=structuredClone(store.state);store.workspace={id:'workspace',revision:8};render('amend-race');await submit();expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:action==='cancel'?'payable.purchase.cancel':'sourcing.purchase.transfer'}),{expectedRevision:8});
});
async function fillAmendmentDialog(){
 const d=getByRole(document.body,'dialog',{name:'变更合同 AMEND-RACE',exact:true});
 typeInto(d.querySelector('input[aria-label="交期"]') as HTMLInputElement,'2026-11-24');
 typeInto(getByRole(d,'textbox',{name:'变更原因',exact:true}) as HTMLTextAreaElement,'仅调整交期，数量和单价保持现行合同。');
 typeInto(getByRole(d,'textbox',{name:'供应商同意依据',exact:true}) as HTMLTextAreaElement,'供方同意11月24日交货，其他条款保持。');
 return d;
}
it('preserves a local contract-change draft but refuses an old price after another approved amendment syncs',async()=>{
 approvedAmendmentFixture();render('amend-race');await click(getByRole(host,'button',{name:'变更合同',exact:true}));const d=await fillAmendmentDialog();
 store.state=structuredClone(store.state);store.state!.fulfillment.purchases[0].price=0.4;store.workspace={id:'workspace',revision:8};render('amend-race');
 await click(getByRole(d,'button',{name:'提交审批',exact:true}));expect(store.run).not.toHaveBeenCalled();expect(d.textContent).toContain('采购合同已更新，请重新打开后核对');
 expect((getByRole(d,'spinbutton',{name:'单价（CNY）',exact:true}) as HTMLInputElement).value).toBe('0.3');
 expect((d.querySelector('input[aria-label="交期"]') as HTMLInputElement).value).toBe('2026-11-24');
});
it('allows unrelated changes while binding a contract-change proposal to the checked workspace revision',async()=>{
 approvedAmendmentFixture();render('amend-race');await click(getByRole(host,'button',{name:'变更合同',exact:true}));const d=await fillAmendmentDialog();
 store.state=structuredClone(store.state);store.workspace={id:'workspace',revision:8};render('amend-race');
 await click(getByRole(d,'button',{name:'提交审批',exact:true}));expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.procurement.amend',payload:expect.objectContaining({id:'amend-race',price:0.3,due:'2026-11-24'})}),{expectedRevision:8});
});

it('refuses an old contract-change dialog when a new pending proposal arrives without changing effective terms',async()=>{
 approvedAmendmentFixture();render('amend-race');await click(getByRole(host,'button',{name:'变更合同',exact:true}));const d=await fillAmendmentDialog();
 store.state=structuredClone(store.state);store.state!.fulfillment.purchases[0].amendments=[{id:'other-proposal',state:'pending',from:{quantity:100,price:0.3,due:'2026-10-30'},to:{quantity:100,price:0.4,due:'2026-10-30'}} as any];store.workspace={id:'workspace',revision:8};render('amend-race');
 await click(getByRole(d,'button',{name:'提交审批',exact:true}));expect(store.run).not.toHaveBeenCalled();expect(d.textContent).toContain('采购合同已更新，请重新打开后核对');
});

async function startRecordUpload(file:File){
 const input=host.querySelector('input[type="file"]') as HTMLInputElement;expect(input).toBeTruthy();
 Object.defineProperty(input,'files',{configurable:true,value:[file]});
 await act(async()=>{input.dispatchEvent(new Event('change',{bubbles:true}));});
}
it('associates a recovered upload against current purchase values and files, without restoring a removed old reference',async()=>{
 draftConcurrencyFixture();const p=store.state!.fulfillment.purchases[0];p.fileIds=['removed-old'];
 const meta=(id:string)=>({id,name:id+'.txt',mimeType:'text/plain',size:1,storageKey:'workspace/'+id,createdAt:''});
 store.state!.files=[meta('removed-old')];
 store.uploadFile.mockImplementation(async()=>{store.pending={kind:'upload',workspaceId:'workspace',requestId:'lost-upload'} as any;throw new Error('上传回执丢失');});
 let finish!:(value:unknown)=>void;store.recover.mockImplementation(()=>new Promise(resolve=>{finish=resolve}));
 render('draft-race');await startRecordUpload(new File(['new'],'new.txt',{type:'text/plain'}));
 await click(getByRole(host,'button',{name:'核对并关联',exact:true}));
 store.state=structuredClone(store.state);store.state!.fulfillment.purchases[0].price=0.4;store.state!.fulfillment.purchases[0].fileIds=['peer-added'];store.state!.files.push(meta('peer-added'),meta('new-upload'));store.workspace={id:'workspace',revision:8};store.pending=null;render('draft-race');
 await act(async()=>{finish({requestId:'lost-upload',revision:8,result:{fileId:'new-upload'}});});
 expect(store.run).toHaveBeenCalledTimes(1);expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.procurement.save',payload:expect.objectContaining({id:'draft-race',price:0.4,fileIds:['peer-added','new-upload']})}),{expectedRevision:8});
 expect(store.uploadFile).toHaveBeenCalledTimes(1);expect(store.recover).toHaveBeenCalledTimes(1);
});
it('does not associate a late upload to its former record after the page target changes',async()=>{
 draftConcurrencyFixture();store.state!.fulfillment.purchases.push(purchase('other-record',{materialKind:'trims'}));let finish!:(value:unknown)=>void;store.uploadFile.mockImplementation(()=>new Promise(resolve=>{finish=resolve}));
 render('draft-race');await startRecordUpload(new File(['new'],'new.txt',{type:'text/plain'}));render('other-record');
 await act(async()=>{finish({id:'new-upload',name:'new.txt',mimeType:'text/plain',size:3,storageKey:'workspace/new-upload',createdAt:''});});
 expect(store.run).not.toHaveBeenCalled();
});
it('retains uploaded files for recovery when the purchase becomes locked before association',async()=>{
 draftConcurrencyFixture();let finish!:(value:unknown)=>void;store.uploadFile.mockImplementation(()=>new Promise(resolve=>{finish=resolve}));
 render('draft-race');await startRecordUpload(new File(['new'],'new.txt',{type:'text/plain'}));store.state=structuredClone(store.state);store.state!.fulfillment.purchases[0].state='pending';store.workspace={id:'workspace',revision:8};render('draft-race');
 await act(async()=>{finish({id:'new-upload',name:'new.txt',mimeType:'text/plain',size:3,storageKey:'workspace/new-upload',createdAt:''});});
 expect(store.run).not.toHaveBeenCalled();expect(host.textContent).toContain('采购已不在草稿状态');expect((getByRole(host,'button',{name:'重试关联已上传附件',exact:true}) as HTMLButtonElement).disabled).toBe(true);
});
it('keeps attachment additions available on a rejected purchase that can be revised',async()=>{
 draftConcurrencyFixture();store.state!.fulfillment.purchases[0].state='rejected';store.uploadFile.mockResolvedValue({id:'new-upload',name:'new.txt',mimeType:'text/plain',size:3,storageKey:'workspace/new-upload',createdAt:''});
 render('draft-race');await startRecordUpload(new File(['new'],'new.txt',{type:'text/plain'}));
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.procurement.save',payload:expect.objectContaining({id:'draft-race',fileIds:['new-upload']})}),{expectedRevision:7});
});
it('does not rewrite a purchase when a recovered file is already associated',async()=>{
 draftConcurrencyFixture();store.state!.fulfillment.purchases[0].fileIds=['same-upload'];store.uploadFile.mockResolvedValue({id:'same-upload',name:'same.txt',mimeType:'text/plain',size:3,storageKey:'workspace/same-upload',createdAt:''});
 render('draft-race');await startRecordUpload(new File(['new'],'same.txt',{type:'text/plain'}));expect(store.run).not.toHaveBeenCalled();expect(queryByRole(host,'button',{name:'重试关联已上传附件',exact:true})).toBeNull();
});

it('displays line due date and short note for same-PO same-style source lines in both single and batch purchase editors',async()=>{
 const state=createMistState({id:()=>'id',now:'2026-12-01T00:00:00Z',actorId:'buyer',actorName:'经办人'},'empty');
 state.customers.push({id:'c1',code:'C1',name:'Acme',tier:'A',country:'US',currency:'USD',creditLimit:10000,paymentTerms:'T/T 30',ownerId:'buyer',owner:'经办人',status:'active'} as any);
 state.market.suppliers.push({id:'s1',code:'S1',name:'青禾制衣',kind:'garment',country:'CN',currency:'CNY',status:'active',paymentTerms:'月结30天'} as any);
 state.orders.push({id:'o1',code:'144749',type:'garment',customerId:'c1',customer:'Acme',season:'SS27',lines:2,qty:400,amount:4000,currency:'USD',due:'2027-01-15',progress:0,state:'待排产',tone:'accent',owner:'经办人',ownerId:'buyer',checklist:[],handoffAt:null,createdAt:'2026-12-01T00:00:00Z',updatedAt:'2026-12-01T00:00:00Z'} as any);
 (state.orderLines as any[]).push(
  {id:'l1',orderId:'o1',name:'针织上衣',style:'RD7302/PCHR',img:'',qty:200,unit:'件',price:10,made:0,qc:0,fulfillmentMode:'full_package',cmtIncludedItems:[],due:'2027-01-15',note:'第一批美东仓'},
  {id:'l2',orderId:'o1',name:'针织上衣',style:'RD7302/PCHR',img:'',qty:200,unit:'件',price:10,made:0,qc:0,fulfillmentMode:'full_package',cmtIncludedItems:[],due:'2027-02-20',note:'第二批美西仓加急发货安排备注超长测试截断效果检查多余字符'},
  {id:'l3',orderId:'o1',name:'纯棉卫衣',style:'RD7305/BLK',img:'',qty:150,unit:'件',price:12,made:0,qc:0,fulfillmentMode:'full_package',cmtIncludedItems:[],due:'2027-03-10',note:''},
 );
 store.state=state;store.workspace={id:'ws',revision:3};
 render();
 await click(getAllByRole(host,'button',{name:'新建采购订单',exact:true})[0]);
 const source=getByRole(host,'combobox',{name:'来源条目'}) as HTMLSelectElement;
 const labels=[...source.options].map(o=>o.textContent||'');
 const l1Label=labels.find(t=>t.includes('2027-01-15'))||'';
 const l2Label=labels.find(t=>t.includes('2027-02-20'))||'';
 const l3Label=labels.find(t=>t.includes('2027-03-10'))||'';
 expect(l1Label).toContain('交期 2027-01-15 · 第一批美东仓');
 expect(l1Label.match(/交期 2027-01-15/g)?.length).toBe(1);
 expect(l1Label.trim().endsWith('·')).toBe(false);
 expect(l2Label).toContain('交期 2027-02-20 · 第二批美西仓加急发货安排备注超长测试截断效果检查…');
 expect(l2Label.match(/交期 2027-02-20/g)?.length).toBe(1);
 expect(l3Label.match(/交期 2027-03-10/g)?.length).toBe(1);
 expect(l3Label.trim().endsWith('·')).toBe(false);

 // 选择来源条目后自动带出采购品名；手工改写后切换来源不再覆盖
 const pickSelect=(name:string,value:string)=>{const el=getByRole(host,'combobox',{name}) as HTMLSelectElement;act(()=>{el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));});};
 pickSelect('来源条目','line:l1');
 const descInput=getByRole(host,'textbox',{name:'采购品名'}) as HTMLInputElement;
 expect(descInput.value).toBe('RD7302/PCHR 针织上衣');
 pickSelect('来源条目','line:l3');
 expect(descInput.value).toBe('RD7305/BLK 纯棉卫衣');
 typeInto(descInput,'自定义采购品名');
 pickSelect('来源条目','line:l1');
 expect(descInput.value).toBe('自定义采购品名');

 // 单笔采购「主要交付地点」包含「指定仓库」快捷芯片
 pickSelect('采购内容','finished');
 pickSelect('供应商','s1');
 await click(getByRole(host,'button',{name:'下一步'}));
 typeInto(getByRole(host,'spinbutton',{name:'含税 / 约定单价'}) as HTMLInputElement,'50');
 await click(getByRole(host,'button',{name:'下一步'}));
 expect(getByRole(host,'button',{name:'指定仓库',exact:true})).toBeTruthy();

 // 合并采购建单勾选列表完整展示备注（不硬截断）+ title 悬停全显 + 包含「指定仓库」芯片
 act(()=>root.render(
  <MistRoot>
   <ToastProvider>
    <BatchPurchaseEditor state={state} domain="garment" entry="purchase" day="2026-12-01" run={vi.fn(async()=>({result:{}}))} onCancel={vi.fn()} onCreated={vi.fn()} />
   </ToastProvider>
  </MistRoot>,
 ));
 const identityNodes=[...host.querySelectorAll('[data-line-identity]')] as HTMLElement[];
 const identities=identityNodes.map(el=>el.textContent||'');
 expect(identities).toEqual([
  '交期 2027-01-15 · 第一批美东仓',
  '交期 2027-02-20 · 第二批美西仓加急发货安排备注超长测试截断效果检查多余字符',
  '交期 2027-03-10',
 ]);
 expect(identityNodes[1].getAttribute('title')).toBe('交期 2027-02-20 · 第二批美西仓加急发货安排备注超长测试截断效果检查多余字符');
 expect(getByRole(host,'button',{name:'指定仓库',exact:true})).toBeTruthy();
});

it('links approved procurement directly to its production branch and post-delivery shipping plans while respecting view permissions', async () => {
 const s = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-13T10:00:00Z', actorName: '经办人' }, 'empty');
 s.orders.push({ id: 'o', code: 'SO-1', type: 'garment', customerId: 'cust-1', customer: 'Cedar', currency: 'USD', amount: 100, governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-1' } } } as any);
 s.orderLines.push({ id: 'l', orderId: 'o', name: '风衣', style: 'CT-1', img: 'coat', qty: 100, unit: '件', price: 10, made: 0, qc: 0 });
 s.fulfillment.purchases.push(purchase('po-proc', { ...approved(), kind: 'processing', offlineSend: { at: '2026-10-04T00:00:00Z', actor: '经办人', evidence: '微信' }, supplierConfirmation: { at: '2026-10-05T00:00:00Z', actor: '经办人', confirmedDue: '2026-10-25', evidence: '回签' } }));
 s.productions.push({ id: 'br-1', code: 'PROD-1', orderId: 'o', lineId: 'l', sourcePurchaseId: 'po-proc', factory: '华泰厂', qty: 100, pct: 0, col: 'cut', closed: false, due: '2026-10-25' } as any);
 store.state = s;

 render('po-proc');
 await click(getAllByRole(host, 'button', { name: '进入生产进度' })[0]);
 expect(go).toHaveBeenCalledWith('production-board', undefined, { productionId: 'br-1', orderLineId: 'l' });

 // Delivered processing PO must NOT show 排入出运计划 until its branch is completed AND QC passed
 store.state = {
   ...s,
   fulfillment: {
     ...s.fulfillment,
     purchases: s.fulfillment.purchases.map((p, idx) => (idx === 0 ? { ...p, received: 100 } : p)),
   },
 };
 render('po-proc');
 expect(queryByRole(host, 'button', { name: '排入出运计划' })).toBeNull();

 // Once branch is completed AND production QC passes, jumps directly to shipping plans with customerId + orderLineId + productionId
 store.state = {
   ...store.state,
   fulfillment: {
     ...store.state.fulfillment,
     productionFacts: [{ productionId: 'br-1', revision: 1, sizes: [{ size: 'M', quantity: 100 }], release: { at: '2026-10-06T00:00:00Z', actor: '业务员', note: 'OK' }, completion: { id: 'cmp-1', quantity: 100, sizeQuantities: [{ size: 'M', quantity: 100 }], date: '2026-10-12', at: '2026-10-12T00:00:00Z', actor: '业务员', evidence: 'OK', fileIds: [] } }],
     qcTasks: [{ id: 'qc-br-1', code: 'QC-BR-1', source: { kind: 'orderLine', orderId: 'o', lineId: 'l', productionId: 'br-1' }, domain: 'garment', kind: 'production', factory: '华泰厂', location: '车间', contact: '', due: '2026-10-12', requestedBy: '业务', assignee: 'QC', state: 'reported', reportIds: ['rep-br-1'], createdAt: '2026-10-10T00:00:00Z' }],
     qcReports: [{ id: 'rep-br-1', taskId: 'qc-br-1', scopeRevision: 1, sizeChecks: [{ size: 'M', inspected: 10, result: 'pass', evidence: 'OK' }], result: 'pass', report: 'OK', opinion: 'OK', measurements: [], fileIds: [], reviewer: 'QC', reviewedAt: '2026-10-12T00:00:00Z' }],
   } as any,
 };
 render('po-proc');
 await click(getAllByRole(host, 'button', { name: '排入出运计划' })[0]);
 expect(go).toHaveBeenCalledWith('shipments', undefined, { section: 'plans', customerId: 'cust-1', orderLineId: 'l', productionId: 'br-1' });

 // Without production-board / shipments view access, both shortcuts disappear
 session.deniedViews = new Set(['production-board', 'shipments']);
 render('po-proc');
 expect(queryByRole(host, 'button', { name: '进入生产进度' })).toBeNull();
 expect(queryByRole(host, 'button', { name: '排入出运计划' })).toBeNull();
});

it('hides shipping action button for read-only QC viewers on completed domestic procurement detail even when shipments view is readable', () => {
 const s = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-13T10:00:00Z', actorName: '经办人' }, 'empty');
 s.orders.push({ id: 'o-dom', code: 'SO-DOM', type: 'garment', tradeScope: 'domestic', customerId: 'cust-1', customer: '内销客', currency: 'CNY', amount: 100, governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-DOM', tradeScope: 'domestic' } } } as any);
 s.orderLines.push({ id: 'l-dom', orderId: 'o-dom', name: '夹克', style: 'JK-1', img: 'coat', qty: 100, unit: '件', price: 10, made: 0, qc: 0 });
 s.fulfillment.purchases.push(purchase('po-dom', { ...approved(), orderId: 'o-dom', lineId: 'l-dom', kind: 'finished', received: 100, offlineSend: { at: '2026-10-04T00:00:00Z', actor: '经办人', evidence: '微信' }, supplierConfirmation: { at: '2026-10-05T00:00:00Z', actor: '经办人', confirmedDue: '2026-10-25', evidence: '回签' } }));
 store.state = s;

 session.denied = new Set(['procurement:write', 'orders:write', 'shipments:write', 'procurement:approve']);
 session.deniedViews = new Set();
 render('po-dom');
 expect(host.textContent).toContain('只读查看');
 expect(queryByRole(host, 'button', { name: '去安排发货' })).toBeNull();
 expect(queryByRole(host, 'button', { name: '排入出运计划' })).toBeNull();
});

it('W25: pre-indexes order/line labels and group counts for search and refreshes copy on language switch', async () => {
  const s = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-13T10:00:00Z', actorName: '经办人' }, 'empty');
  s.orders.push({ id: 'o-idx', code: 'SO-IDX-88', type: 'garment', customerId: 'cust-1', customer: 'Cedar', currency: 'USD', amount: 100, governance: { status: 'approved', contract: { kind: 'external' } } } as any);
  s.orderLines.push({ id: 'l-idx', orderId: 'o-idx', name: '双排扣大衣', style: 'ST-88', img: 'coat', qty: 100, unit: '件', price: 10, made: 0, qc: 0 });
  s.fulfillment.purchases.push(
    purchase('po-grp-1', { ...approved(), orderId: 'o-idx', lineId: 'l-idx', groupId: 'grp-1', groupCode: 'CG-GRP-1', description: '大衣主料', due: '2026-10-01' }),
    purchase('po-grp-2', { ...approved(), orderId: 'o-idx', lineId: 'l-idx', groupId: 'grp-1', groupCode: 'CG-GRP-1', description: '大衣里布', received: 120, quantity: 100 }),
  );
  store.state = s;
  try {
    setInterfaceLanguage('zh-CN');
    render(undefined, 'list');
    expect(host.textContent).toContain('采购管理');
    expect(host.textContent).toContain('SO-IDX-88 · ST-88');
    expect(host.textContent).toContain('合单 CG-GRP-1 · 2 项');
    expect(host.textContent).toContain('超收 20 个');
    const search = getByRole(host, 'textbox', { name: /搜索单据号/ }) as HTMLInputElement;
    typeInto(search, 'SO-IDX-88');
    expect(getByRole(host, 'table', { name: '采购订单列表' }).textContent).toContain('大衣主料');

    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    expect(host.textContent).not.toContain('采购管理');

    await act(async () => {
      setInterfaceLanguage('zh-CN');
    });
    expect(host.textContent).toContain('采购管理');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W78-Fix-A: hides 排入出运计划 for delivered raw-material/trim PO and keeps IQC link for reported-but-unreleased direct fabric incoming tasks', async () => {
  const s = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-13T10:00:00Z', actorName: '经办人' }, 'empty');
  s.orders.push(
    { id: 'o-trim', code: 'SO-TRIM', type: 'garment', customerId: 'c1', customer: 'C1', currency: 'USD', amount: 100, governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-T' } } } as any,
    { id: 'o-fab', code: 'SO-FAB', type: 'fabric', customerId: 'c1', customer: 'C1', currency: 'USD', amount: 100, governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-F' } } } as any,
  );
  s.orderLines.push(
    { id: 'l-trim', orderId: 'o-trim', name: '外套', style: 'CT-T', img: 'coat', qty: 100, unit: '件', price: 10, made: 0, qc: 0 },
    { id: 'l-fab', orderId: 'o-fab', name: '斜纹布', style: 'FB-1', img: 'coat', qty: 100, unit: '米', price: 10, made: 0, qc: 0 },
  );
  s.fulfillment.purchases.push(
    purchase('po-trim', { ...approved(), orderId: 'o-trim', lineId: 'l-trim', domain: 'garment', kind: 'material', materialKind: 'trims', unit: '个', quantity: 100, received: 100, offlineSend: { at: '2026-10-04T00:00:00Z', actor: '经办人', evidence: '微信' }, supplierConfirmation: { at: '2026-10-05T00:00:00Z', actor: '经办人', confirmedDue: '2026-10-25', evidence: '回签' } }),
    purchase('po-fab', { ...approved(), orderId: 'o-fab', lineId: 'l-fab', domain: 'fabric', kind: 'material', materialKind: 'fabric', unit: '米', quantity: 100, received: 100, iqcRequired: true, offlineSend: { at: '2026-10-04T00:00:00Z', actor: '经办人', evidence: '微信' }, supplierConfirmation: { at: '2026-10-05T00:00:00Z', actor: '经办人', confirmedDue: '2026-10-25', evidence: '回签' } }),
  );
  s.fulfillment.receipts.push(
    { id: 'rec-rev', purchaseId: 'po-fab', quantity: 100, rejected: 0, destination: 'warehouse', location: '主仓', date: '2026-10-10', evidence: '误收', fileIds: [], reversed: { at: '2026-10-10T01:00:00Z', actor: '经办人', reason: '录错' } } as any,
    { id: 'rec-ok', purchaseId: 'po-fab', quantity: 100, rejected: 0, destination: 'warehouse', location: '主仓', date: '2026-10-11', evidence: '正收', fileIds: [] } as any,
  );
  s.fulfillment.qcTasks.push(
    { id: 'iqc-superseded', code: 'QC-OLD', source: { kind: 'orderLine', orderId: 'o-fab', lineId: 'l-fab' }, domain: 'fabric', kind: 'incoming', incoming: { receiptId: 'rec-rev', stockId: 'stk-old', quantity: 100, unit: '米', name: '斜纹布' }, factory: '华茂', location: '主仓', contact: '', due: '2026-10-11', requestedBy: '仓管', assignee: 'QC', state: 'pending', reportIds: [], createdAt: '2026-10-10T00:00:00Z' } as any,
    { id: 'iqc-unreleased', code: 'QC-NEW', source: { kind: 'orderLine', orderId: 'o-fab', lineId: 'l-fab' }, domain: 'fabric', kind: 'incoming', incoming: { receiptId: 'rec-ok', stockId: 'stk-ok', quantity: 100, unit: '米', name: '斜纹布' }, factory: '华茂', location: '主仓', contact: '', due: '2026-10-12', requestedBy: '仓管', assignee: 'QC', state: 'reported', reportIds: ['rep-iqc'], createdAt: '2026-10-11T00:00:00Z' } as any,
  );
  s.fulfillment.qcReports.push({ id: 'rep-iqc', taskId: 'iqc-unreleased', result: 'pass', report: 'OK', opinion: 'OK', measurements: [], fileIds: [], reviewer: 'QC', reviewedAt: '2026-10-12T00:00:00Z' } as any);
  store.state = s;

  // 1) Normal trim PO delivered -> NO 排入出运计划
  render('po-trim');
  expect(queryByRole(host, 'button', { name: '排入出运计划' })).toBeNull();

  // 2) Direct finished-fabric PO with reported-but-unreleased IQC -> NO 排入出运计划, links to incoming QC (ignoring superseded reversed task)
  render('po-fab');
  expect(queryByRole(host, 'button', { name: '排入出运计划' })).toBeNull();
  await click(getAllByRole(host, 'button', { name: '查看来料 QC' })[0]);
  expect(go).toHaveBeenCalledWith('qc-workbench', 'iqc-unreleased', { orderLineId: 'l-fab', section: 'incoming' });

  // 3) Once warehouse releases incoming stock -> shows 排入出运计划
  s.fulfillment.qcTasks[1].incoming!.releasedAt = '2026-10-13T09:00:00Z';
  render('po-fab');
  await click(getAllByRole(host, 'button', { name: '排入出运计划' })[0]);
  expect(go).toHaveBeenCalledWith('shipments', undefined, { section: 'plans', customerId: 'c1', orderLineId: 'l-fab' });
});

it('W29: reopens detail drawer on compact viewport when route.id changes after closing', async () => {
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query === '(max-width: 1180px)',
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as typeof window.matchMedia;
  try {
    const s = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-13T10:00:00Z', actorName: '经办人' }, 'empty');
    s.fulfillment.purchases.push(
      purchase('po-dl-1', { code: 'PO-DL-01', description: '首单面料' }),
      purchase('po-dl-2', { code: 'PO-DL-02', description: '二单面料' }),
    );
    store.state = s;
    render('po-dl-1', 'list');
    expect(getByRole(document.body, 'dialog').textContent).toContain('PO-DL-01');
    await click(getByRole(getByRole(document.body, 'dialog'), 'button', { name: '关闭' }));
    expect(queryByRole(document.body, 'dialog')).toBeNull();

    render('po-dl-2', 'list');
    expect(getByRole(document.body, 'dialog').textContent).toContain('PO-DL-02');
  } finally {
    window.matchMedia = originalMatchMedia;
  }
});

it('W31 (W30-V1/V3): localizes main table aria-label without Chinese mix and uses concise English search placeholder', async () => {
  const s = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-13T10:00:00Z', actorName: 'Buyer' }, 'empty');
  s.orders.push({ id: 'o-en', code: 'SO-EN-1', type: 'garment', customerId: 'cust-1', customer: 'Cedar', currency: 'USD', amount: 100, governance: { status: 'approved', contract: { kind: 'external' } } } as any);
  s.orderLines.push({ id: 'l-en', orderId: 'o-en', name: 'Coat', style: 'CT-1', img: 'coat', qty: 100, unit: '件', price: 10, made: 0, qc: 0 });
  s.fulfillment.purchases.push(purchase('po-en-1', { ...approved(), orderId: 'o-en', lineId: 'l-en', description: 'Main Fabric' }));
  store.state = s;
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    render(undefined, 'list');
    const table = getByRole(host, 'table', { name: 'Purchase order List' });
    expect(table.getAttribute('aria-label')).toBe('Purchase order List');
    expect(/[\u4e00-\u9fff]/.test(table.getAttribute('aria-label') || '')).toBe(false);

    const search = host.querySelector('.mist-search input') as HTMLInputElement;
    expect(search.placeholder).toBe('Search doc, supplier, item, or order');
    expect(search.placeholder.length).toBeLessThanOrEqual(40);
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W78-Fix-A: hides 排入出运计划 for delivered raw-material/trim PO and keeps IQC link for reported-but-unreleased direct fabric incoming tasks', async () => {
  const s = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-13T10:00:00Z', actorName: '经办人' }, 'empty');
  s.orders.push(
    { id: 'o-trim', code: 'SO-TRIM', type: 'garment', customerId: 'c1', customer: 'C1', currency: 'USD', amount: 100, governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-T' } } } as any,
    { id: 'o-fab', code: 'SO-FAB', type: 'fabric', customerId: 'c1', customer: 'C1', currency: 'USD', amount: 100, governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-F' } } } as any,
  );
  s.orderLines.push(
    { id: 'l-trim', orderId: 'o-trim', name: '外套', style: 'CT-T', img: 'coat', qty: 100, unit: '件', price: 10, made: 0, qc: 0 },
    { id: 'l-fab', orderId: 'o-fab', name: '斜纹布', style: 'FB-1', img: 'coat', qty: 100, unit: '米', price: 10, made: 0, qc: 0 },
  );
  s.fulfillment.purchases.push(
    purchase('po-trim', { ...approved(), orderId: 'o-trim', lineId: 'l-trim', domain: 'garment', kind: 'material', materialKind: 'trims', unit: '个', quantity: 100, received: 100, offlineSend: { at: '2026-10-04T00:00:00Z', actor: '经办人', evidence: '微信' }, supplierConfirmation: { at: '2026-10-05T00:00:00Z', actor: '经办人', confirmedDue: '2026-10-25', evidence: '回签' } }),
    purchase('po-fab', { ...approved(), orderId: 'o-fab', lineId: 'l-fab', domain: 'fabric', kind: 'material', materialKind: 'fabric', unit: '米', quantity: 100, received: 100, iqcRequired: true, offlineSend: { at: '2026-10-04T00:00:00Z', actor: '经办人', evidence: '微信' }, supplierConfirmation: { at: '2026-10-05T00:00:00Z', actor: '经办人', confirmedDue: '2026-10-25', evidence: '回签' } }),
  );
  s.fulfillment.receipts.push(
    { id: 'rec-rev', purchaseId: 'po-fab', quantity: 100, rejected: 0, destination: 'warehouse', location: '主仓', date: '2026-10-10', evidence: '误收', fileIds: [], reversed: { at: '2026-10-10T01:00:00Z', actor: '经办人', reason: '录错' } } as any,
    { id: 'rec-ok', purchaseId: 'po-fab', quantity: 100, rejected: 0, destination: 'warehouse', location: '主仓', date: '2026-10-11', evidence: '正收', fileIds: [] } as any,
  );
  s.fulfillment.qcTasks.push(
    { id: 'iqc-superseded', code: 'QC-OLD', source: { kind: 'orderLine', orderId: 'o-fab', lineId: 'l-fab' }, domain: 'fabric', kind: 'incoming', incoming: { receiptId: 'rec-rev', stockId: 'stk-old', quantity: 100, unit: '米', name: '斜纹布' }, factory: '华茂', location: '主仓', contact: '', due: '2026-10-11', requestedBy: '仓管', assignee: 'QC', state: 'pending', reportIds: [], createdAt: '2026-10-10T00:00:00Z' } as any,
    { id: 'iqc-unreleased', code: 'QC-NEW', source: { kind: 'orderLine', orderId: 'o-fab', lineId: 'l-fab' }, domain: 'fabric', kind: 'incoming', incoming: { receiptId: 'rec-ok', stockId: 'stk-ok', quantity: 100, unit: '米', name: '斜纹布' }, factory: '华茂', location: '主仓', contact: '', due: '2026-10-12', requestedBy: '仓管', assignee: 'QC', state: 'reported', reportIds: ['rep-iqc'], createdAt: '2026-10-11T00:00:00Z' } as any,
  );
  s.fulfillment.qcReports.push({ id: 'rep-iqc', taskId: 'iqc-unreleased', result: 'pass', report: 'OK', opinion: 'OK', measurements: [], fileIds: [], reviewer: 'QC', reviewedAt: '2026-10-12T00:00:00Z' } as any);
  store.state = s;

  // 1) Normal trim PO delivered -> NO 排入出运计划
  render('po-trim');
  expect(queryByRole(host, 'button', { name: '排入出运计划' })).toBeNull();

  // 2) Direct finished-fabric PO with reported-but-unreleased IQC -> NO 排入出运计划, links to incoming QC (ignoring superseded reversed task)
  render('po-fab');
  expect(queryByRole(host, 'button', { name: '排入出运计划' })).toBeNull();
  await click(getAllByRole(host, 'button', { name: '查看来料 QC' })[0]);
  expect(go).toHaveBeenCalledWith('qc-workbench', 'iqc-unreleased', { orderLineId: 'l-fab', section: 'incoming' });

  // 3) Once warehouse releases incoming stock -> shows 排入出运计划
  s.fulfillment.qcTasks[1].incoming!.releasedAt = '2026-10-13T09:00:00Z';
  render('po-fab');
  await click(getAllByRole(host, 'button', { name: '排入出运计划' })[0]);
  expect(go).toHaveBeenCalledWith('shipments', undefined, { section: 'plans', customerId: 'c1', orderLineId: 'l-fab' });
});

it('W32 (P0-1): renders 3-4 decimal purchase unit prices without rounding to 2 decimals and computes exact consolidated totals', () => {
  store.state!.fulfillment.purchases.push(
    purchase('trim-1', approved({ code: 'CG-2026-001-01', groupId: 'grp-trim', groupCode: 'CG-2026-001', description: '天然牛角扣', quantity: 10000, unit: '粒', price: 0.085, currency: 'CNY' })),
    purchase('trim-2', approved({ code: 'CG-2026-001-02', groupId: 'grp-trim', groupCode: 'CG-2026-001', description: '洗水标', quantity: 5000, unit: '粒', price: 0.0325, currency: 'CNY' })),
  );
  render('trim-1');
  const detail = host.querySelector('[data-purchase-detail="trim-1"]')!;
  expect(detail.textContent).toContain('10000 粒 × 0.085 CNY');
  expect(detail.textContent).toContain('5000 粒 × 0.0325');
  expect(detail.textContent).toContain('850.00 CNY');
  expect(detail.textContent).toContain('162.50 CNY');
  expect(detail.textContent).toContain('1,012.50 CNY');
});

it('W46: shows and retains deliverToSupplierId only for fabric greige or intermediate processing', async () => {
  store.state!.orders.push({ id: 'of', code: 'SO-F1', type: 'fabric', customerId: 'c', currency: 'CNY', due: '2026-12-20', governance: { status: 'approved', contract: { kind: 'external' } } } as any);
  store.state!.orderLines.push({ id: 'lf', orderId: 'of', name: '斜纹布', style: 'TW-1', img: 'fabric', qty: 500, unit: '米', price: 20, made: 0, qc: 0 } as any);
  store.state!.market.suppliers = [
    { id: 'sup-weave', name: '织造厂', status: 'active', country: '中国', defaultCurrency: 'CNY' } as any,
    { id: 'sup-dye', name: '印染厂', status: 'active', country: '中国', defaultCurrency: 'CNY' } as any,
  ];
  render();
  await click(getByRole(host, 'button', { name: /^面料业务/ }));
  await click(getByRole(host, 'tab', { name: /委外加工单/ }));
  await click(getAllByRole(host, 'button', { name: '新建委外加工单' })[0]);

  const setSelect = (name: string, value: string) => {
    const el = getByRole(host, 'combobox', { name }) as HTMLSelectElement;
    act(() => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  // Step 1: 来源与供应商（kind 已默认 processing）
  setSelect('来源条目', 'line:lf');
  setSelect('供应商', 'sup-weave');
  await click(getByRole(host, 'button', { name: '下一步' }));

  // Step 2: 数量与费用（未勾选前道加工）
  typeInto(getByRole(host, 'spinbutton', { name: '含税 / 约定单价' }) as HTMLInputElement, '12');
  await click(getByRole(host, 'button', { name: '下一步' }));

  // Step 3: 交付约定 —— 非前道委外加工不得显示“收货加工厂”
  expect(queryByRole(host, 'combobox', { name: '收货加工厂' })).toBeNull();

  // 返回 Step 2 勾选“前道加工”，再进 Step 3 展示“收货加工厂”并选择印染厂
  await click(getByRole(host, 'button', { name: '上一步' }));
  await click(getByRole(host, 'checkbox', { name: '前道加工（成品交下一道加工厂）' }));
  await click(getByRole(host, 'button', { name: '下一步' }));
  expect(getByRole(host, 'combobox', { name: '收货加工厂' })).toBeTruthy();
  setSelect('收货加工厂', 'sup-dye');
  expect((getByRole(host, 'combobox', { name: '收货加工厂' }) as HTMLSelectElement).value).toBe('sup-dye');

  // 返回 Step 2 取消勾选“前道加工”，收货加工厂被隐藏且值清空
  await click(getByRole(host, 'button', { name: '上一步' }));
  await click(getByRole(host, 'checkbox', { name: '前道加工（成品交下一道加工厂）' }));
  await click(getByRole(host, 'button', { name: '下一步' }));
  expect(queryByRole(host, 'combobox', { name: '收货加工厂' })).toBeNull();

  // 重新勾选“前道加工”，确认先前的 sup-dye 已被清空而非残留
  await click(getByRole(host, 'button', { name: '上一步' }));
  await click(getByRole(host, 'checkbox', { name: '前道加工（成品交下一道加工厂）' }));
  await click(getByRole(host, 'button', { name: '下一步' }));
  expect((getByRole(host, 'combobox', { name: '收货加工厂' }) as HTMLSelectElement).value).toBe('');
});

it('Wave 64-Fix-C: trim procurement leaves unit price draft blank when refPrice and cost are empty, preserves explicit 0', async () => {
  store.state!.market.suppliers.push({ id: 's', code: 'SUP-TR', name: '青禾辅料', type: '辅料厂', country: 'CN', address: '', capabilities: '', capacity: 0, capacityUnit: '', leadDays: 7, status: 'active', blockReason: '', contacts: [], fileIds: [], createdAt: '', actor: '' } as any);
  store.state!.market.products.push(
    { id: 'trim-blank', sku: 'TR-BLANK', name: '空白单价辅料', category: 'trimming', status: 'active', supplierId: 's', supplierCode: 'SUP-TR', composition: '', specification: '', color: '', unit: '粒', refPrice: '', cost: '', currency: 'CNY', season: '', sourceDevId: '', sourceVersionId: '', fileIds: [], createdAt: '', actor: '' } as any,
    { id: 'trim-zero', sku: 'TR-ZERO', name: '零单价辅料', category: 'trimming', status: 'active', supplierId: 's', supplierCode: 'SUP-TR', composition: '', specification: '', color: '', unit: '粒', refPrice: '', cost: '0', currency: 'CNY', season: '', sourceDevId: '', sourceVersionId: '', fileIds: [], createdAt: '', actor: '' } as any,
  );
  const selectSource = () => {
    const el = getByRole(host, 'combobox', { name: '来源条目' }) as HTMLSelectElement;
    act(() => { el.value = 'line:l'; el.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  render(undefined, 'list', { section: 'trim:trim-blank' });
  selectSource();
  await click(getByRole(host, 'button', { name: '下一步' }));
  expect((getByRole(host, 'spinbutton', { name: '含税 / 约定单价' }) as HTMLInputElement).value).toBe('');

  await act(async () => root.unmount());
  host.remove();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  render(undefined, 'list', { section: 'trim:trim-zero' });
  selectSource();
  await click(getByRole(host, 'button', { name: '下一步' }));
  expect((getByRole(host, 'spinbutton', { name: '含税 / 约定单价' }) as HTMLInputElement).value).toBe('0');
});

it('W68-Fix-C: guards act against synchronous double-click and skips post-unmount state/toast mutations on act and onDelete', async () => {
  let resolveSubmit!: () => void;
  const submitDeferred = new Promise<{ result: Record<string, unknown> }>(res => { resolveSubmit = () => res({ result: {} }); });
  store.run.mockReturnValueOnce(submitDeferred);
  store.state!.fulfillment.purchases.push(purchase('dbl-po'));
  render('dbl-po');
  const submitBtn = getByRole(host, 'button', { name: '提交审批' });
  await act(async () => {
    submitBtn.click();
    submitBtn.click();
  });
  expect(store.run).toHaveBeenCalledTimes(1);
  await act(async () => {
    resolveSubmit();
    await Promise.resolve();
  });

  // Unmount before act resolves: should not throw or leave a toast from the unmounted page
  let resolveUnmounted!: () => void;
  store.run.mockReset();
  store.run.mockReturnValueOnce(new Promise<{ result: Record<string, unknown> }>(res => { resolveUnmounted = () => res({ result: {} }); }));
  await click(getByRole(host, 'button', { name: '提交审批' }));
  expect(store.run).toHaveBeenCalledTimes(1);
  act(() => root.unmount());
  host.remove();
  await act(async () => {
    resolveUnmounted();
    await Promise.resolve();
  });
  expect(document.querySelector('.mist-toast')).toBeNull();

  // Unmount before onDelete resolves: should not throw or show delete toast
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  let resolveDelete!: () => void;
  store.run.mockReset();
  store.run.mockReturnValueOnce(new Promise<{ result: Record<string, unknown> }>(res => { resolveDelete = () => res({ result: {} }); }));
  store.state!.fulfillment.purchases.push(purchase('del-po', { state: 'cancelled' }));
  render('del-po');
  await click(getByRole(host, 'button', { name: '删除' }));
  const delDialog = getByRole(document.body, 'dialog');
  await click(getByRole(delDialog, 'button', { name: '确认删除' }));
  expect(store.run).toHaveBeenCalledWith({ type: 'fulfillment.procurement.delete', payload: { id: 'del-po' } });
  act(() => root.unmount());
  host.remove();
  await act(async () => {
    resolveDelete();
    await Promise.resolve();
  });
  expect(document.querySelector('.mist-toast')).toBeNull();

  // Restore host/root for afterEach
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

it('W68-Fix-C: translates dynamic promised due and empty-state procurement strings via ui template keys in en-US', async () => {
  store.state!.fulfillment.purchases.push(
    purchase('en-due', approved({
      due: '2026-10-30',
      supplierConfirmation: { at: '2026-10-05T08:00:00Z', actor: 'Buyer', evidence: 'Signed', confirmedDue: '2026-11-02', fileIds: [], revision: 1 },
    })),
  );
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    render(undefined, 'list');
    expect(host.textContent).toContain('Commitment 2026-11-02');
    expect(host.textContent).not.toContain('承诺 2026-11-02');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W78-Fix-A: hides 排入出运计划 for delivered raw-material/trim PO and keeps IQC link for reported-but-unreleased direct fabric incoming tasks', async () => {
  const s = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-13T10:00:00Z', actorName: '经办人' }, 'empty');
  s.orders.push(
    { id: 'o-trim', code: 'SO-TRIM', type: 'garment', customerId: 'c1', customer: 'C1', currency: 'USD', amount: 100, governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-T' } } } as any,
    { id: 'o-fab', code: 'SO-FAB', type: 'fabric', customerId: 'c1', customer: 'C1', currency: 'USD', amount: 100, governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-F' } } } as any,
  );
  s.orderLines.push(
    { id: 'l-trim', orderId: 'o-trim', name: '外套', style: 'CT-T', img: 'coat', qty: 100, unit: '件', price: 10, made: 0, qc: 0 },
    { id: 'l-fab', orderId: 'o-fab', name: '斜纹布', style: 'FB-1', img: 'coat', qty: 100, unit: '米', price: 10, made: 0, qc: 0 },
  );
  s.fulfillment.purchases.push(
    purchase('po-trim', { ...approved(), orderId: 'o-trim', lineId: 'l-trim', domain: 'garment', kind: 'material', materialKind: 'trims', unit: '个', quantity: 100, received: 100, offlineSend: { at: '2026-10-04T00:00:00Z', actor: '经办人', evidence: '微信' }, supplierConfirmation: { at: '2026-10-05T00:00:00Z', actor: '经办人', confirmedDue: '2026-10-25', evidence: '回签' } }),
    purchase('po-fab', { ...approved(), orderId: 'o-fab', lineId: 'l-fab', domain: 'fabric', kind: 'material', materialKind: 'fabric', unit: '米', quantity: 100, received: 100, iqcRequired: true, offlineSend: { at: '2026-10-04T00:00:00Z', actor: '经办人', evidence: '微信' }, supplierConfirmation: { at: '2026-10-05T00:00:00Z', actor: '经办人', confirmedDue: '2026-10-25', evidence: '回签' } }),
  );
  s.fulfillment.receipts.push(
    { id: 'rec-rev', purchaseId: 'po-fab', quantity: 100, rejected: 0, destination: 'warehouse', location: '主仓', date: '2026-10-10', evidence: '误收', fileIds: [], reversed: { at: '2026-10-10T01:00:00Z', actor: '经办人', reason: '录错' } } as any,
    { id: 'rec-ok', purchaseId: 'po-fab', quantity: 100, rejected: 0, destination: 'warehouse', location: '主仓', date: '2026-10-11', evidence: '正收', fileIds: [] } as any,
  );
  s.fulfillment.qcTasks.push(
    { id: 'iqc-superseded', code: 'QC-OLD', source: { kind: 'orderLine', orderId: 'o-fab', lineId: 'l-fab' }, domain: 'fabric', kind: 'incoming', incoming: { receiptId: 'rec-rev', stockId: 'stk-old', quantity: 100, unit: '米', name: '斜纹布' }, factory: '华茂', location: '主仓', contact: '', due: '2026-10-11', requestedBy: '仓管', assignee: 'QC', state: 'pending', reportIds: [], createdAt: '2026-10-10T00:00:00Z' } as any,
    { id: 'iqc-unreleased', code: 'QC-NEW', source: { kind: 'orderLine', orderId: 'o-fab', lineId: 'l-fab' }, domain: 'fabric', kind: 'incoming', incoming: { receiptId: 'rec-ok', stockId: 'stk-ok', quantity: 100, unit: '米', name: '斜纹布' }, factory: '华茂', location: '主仓', contact: '', due: '2026-10-12', requestedBy: '仓管', assignee: 'QC', state: 'reported', reportIds: ['rep-iqc'], createdAt: '2026-10-11T00:00:00Z' } as any,
  );
  s.fulfillment.qcReports.push({ id: 'rep-iqc', taskId: 'iqc-unreleased', result: 'pass', report: 'OK', opinion: 'OK', measurements: [], fileIds: [], reviewer: 'QC', reviewedAt: '2026-10-12T00:00:00Z' } as any);
  store.state = s;

  // 1) Normal trim PO delivered -> NO 排入出运计划
  render('po-trim');
  expect(queryByRole(host, 'button', { name: '排入出运计划' })).toBeNull();

  // 2) Direct finished-fabric PO with reported-but-unreleased IQC -> NO 排入出运计划, links to incoming QC (ignoring superseded reversed task)
  render('po-fab');
  expect(queryByRole(host, 'button', { name: '排入出运计划' })).toBeNull();
  await click(getAllByRole(host, 'button', { name: '查看来料 QC' })[0]);
  expect(go).toHaveBeenCalledWith('qc-workbench', 'iqc-unreleased', { orderLineId: 'l-fab', section: 'incoming' });

  // 3) Once warehouse releases incoming stock -> shows 排入出运计划
  s.fulfillment.qcTasks[1].incoming!.releasedAt = '2026-10-13T09:00:00Z';
  render('po-fab');
  await click(getAllByRole(host, 'button', { name: '排入出运计划' })[0]);
  expect(go).toHaveBeenCalledWith('shipments', undefined, { section: 'plans', customerId: 'c1', orderLineId: 'l-fab' });
});

it('W78-Fix-R2 SF2: isolates incoming IQC tasks per PO receipts so sibling POs on the same line never cross-contaminate', () => {
  const s = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-13T10:00:00Z', actorName: '经办人' }, 'empty');
  s.orders.push({ id: 'o-sib', code: 'SO-SIB', type: 'fabric', customerId: 'c1', customer: 'C1', currency: 'USD', amount: 200, governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-S' } } } as any);
  s.orderLines.push({ id: 'l-sib', orderId: 'o-sib', name: '棉布', style: 'FB-S', img: 'coat', qty: 200, unit: '米', price: 1, made: 0, qc: 0 });
  const sent = { offlineSend: { at: '2026-10-04T00:00:00Z', actor: '经办人', evidence: '微信' }, supplierConfirmation: { at: '2026-10-05T00:00:00Z', actor: '经办人', confirmedDue: '2026-10-25', evidence: '回签' } };
  s.fulfillment.purchases.push(
    purchase('po-1', { ...approved(), ...sent, orderId: 'o-sib', lineId: 'l-sib', domain: 'fabric', kind: 'material', materialKind: 'fabric', unit: '米', quantity: 100, received: 100, iqcRequired: true }),
    purchase('po-2', { ...approved(), ...sent, orderId: 'o-sib', lineId: 'l-sib', domain: 'fabric', kind: 'material', materialKind: 'fabric', unit: '米', quantity: 100, received: 100, iqcRequired: true }),
  );
  s.fulfillment.receipts.push(
    { id: 'rec-po1', purchaseId: 'po-1', quantity: 100, rejected: 0, destination: 'warehouse', location: '主仓', date: '2026-10-11', evidence: '收1', fileIds: [] } as any,
    { id: 'rec-po2', purchaseId: 'po-2', quantity: 100, rejected: 0, destination: 'warehouse', location: '主仓', date: '2026-10-11', evidence: '收2', fileIds: [] } as any,
  );
  // (a) PO-1 has passed & released IQC; PO-2 has no IQC task yet -> PO-2 must NOT be unblocked by PO-1
  s.fulfillment.qcReports.push({ id: 'rep-po1', taskId: 'iqc-po1', result: 'pass', report: 'OK', opinion: 'OK', measurements: [], fileIds: [], reviewer: 'QC', reviewedAt: '2026-10-12T00:00:00Z' } as any);
  s.fulfillment.qcTasks.push(
    { id: 'iqc-po1', code: 'QC-PO1', source: { kind: 'orderLine', orderId: 'o-sib', lineId: 'l-sib' }, domain: 'fabric', kind: 'incoming', incoming: { receiptId: 'rec-po1', stockId: 'stk-po1', quantity: 100, unit: '米', name: '棉布', releasedAt: '2026-10-12T09:00:00Z' }, factory: '华茂', location: '主仓', contact: '', due: '2026-10-12', requestedBy: '仓管', assignee: 'QC', state: 'reported', reportIds: ['rep-po1'], createdAt: '2026-10-11T00:00:00Z' } as any,
  );
  store.state = s;
  render('po-1');
  expect(getAllByRole(host, 'button', { name: '排入出运计划' }).length).toBeGreaterThan(0);
  render('po-2');
  expect(queryByRole(host, 'button', { name: '排入出运计划' })).toBeNull();
  expect(queryByRole(host, 'button', { name: '查看来料 QC' })).toBeNull();

  // (b) PO-1 has pending IQC; PO-2 is exempt (iqcRequired=false) -> PO-1 pending IQC must NOT show on PO-2
  s.fulfillment.purchases[1].iqcRequired = false;
  s.fulfillment.qcTasks[0].state = 'pending';
  s.fulfillment.qcTasks[0].reportIds = [];
  delete s.fulfillment.qcTasks[0].incoming!.releasedAt;
  store.state = { ...s };
  render('po-1');
  expect(getAllByRole(host, 'button', { name: '查看来料 QC' }).length).toBeGreaterThan(0);
  render('po-2');
  expect(queryByRole(host, 'button', { name: '查看来料 QC' })).toBeNull();
  expect(getAllByRole(host, 'button', { name: '排入出运计划' }).length).toBeGreaterThan(0);
});

it('W83-Fix-C: computes exact minor units without float rounding bugs and never crashes on abnormal values', () => {
  expect(safeExactMinor(1.005)).toBe(101);
  expect(safeExactMinor(-1.005)).toBe(-101);
  expect(safeExactMinor(0.1 + 0.2)).toBe(30);
  expect(safeExactMinor(1e-7)).toBe(0);
  expect(safeExactMinor(NaN)).toBeNull();
  expect(safeExactMinor(Infinity)).toBeNull();
  expect(safeExactMinor(Number.MAX_SAFE_INTEGER)).toBeNull();
  expect(safeProratedMinor(1, 1, 2)).toBe(50);
  expect(safeProratedMinor(0.01, 1, 2)).toBe(1);
  expect(safeProratedMinor(2, 1, 3)).toBe(67);
  expect(safeProratedMinor(10, 5, 0)).toBeNull();
  expect(safePurchaseLineMinor(1000, 0.085)).toBe(8500);
  expect(safePurchaseLineMinor(NaN, 1)).toBeNull();

  // Corrupted payment amount in finance summary must render safely as '—' instead of crashing.
  const po = purchase('fin-bad', approved({ quantity: 10, price: 100 }));
  store.state!.fulfillment.purchases.push(po);
  store.state!.payables = {
    plans: [], schedule: [], bills: [],
    settlements: [],
    payments: [{ id: 'pay-bad', purpose: 'settlement', purchaseId: 'fin-bad', supplierId: 's', currency: 'CNY', amount: Infinity as any, date: '2026-10-10', method: 'bank', actor: '财务', at: '2026-10-10T00:00:00Z' } as any],
    reversals: [],
  } as any;
  render('fin-bad');
  const box = host.querySelector('[data-procurement-finance-summary="fin-bad"]')!;
  expect(box.textContent).toContain('— CNY');
});

it('W83-Fix-C: hides withdraw button when legacy pending purchase lacks requesterId', () => {
  const legacyPending = purchase('legacy-pend', { state: 'pending', submittedAt: '2026-10-02T08:00:00Z', requesterId: undefined as any });
  const ownPending = purchase('own-pend', { state: 'pending', submittedAt: '2026-10-02T08:00:00Z', requesterId: 'buyer' });
  store.state!.fulfillment.purchases.push(legacyPending, ownPending);
  render('legacy-pend');
  expect(queryByRole(host, 'button', { name: '撤回申请' })).toBeNull();
  render('own-pend');
  expect(getByRole(host, 'button', { name: '撤回申请' })).toBeTruthy();
});

it('W83-Fix-C: resets local state and ignores late async response when workspace switches', async () => {
  let resolveRun!: (v: any) => void;
  store.workspace = { id: 'ws-a' };
  store.state!.fulfillment.purchases.push(purchase('po-late'));
  store.run.mockImplementationOnce(() => new Promise(resolve => { resolveRun = resolve; }));
  render('po-late');
  await click(getByRole(host, 'button', { name: '提交审批' }));
  expect(store.run).toHaveBeenCalledTimes(1);

  store.workspace = { id: 'ws-b' };
  render(undefined, 'list');
  expect(host.querySelector('[data-purchase-detail="po-late"]')).toBeNull();

  await act(async () => { resolveRun({ result: {} }); });
  expect(document.body.textContent).not.toContain('已提交审批');
});

it('W83-Fix-C: aligns rejectReceived min to 0.0001 and explains disabled receipt actions when locked', async () => {
  store.state!.fulfillment.purchases.push(purchase('lk', approved({ received: 10, offlineSend: { at: '2026-10-04T00:00:00Z', actor: '经办人', evidence: 'ok', fileIds: [], revision: 1 }, supplierConfirmation: { at: '2026-10-05T00:00:00Z', actor: '经办人', evidence: 'ok', confirmedDue: '2026-10-30', fileIds: [], revision: 1 } })));
  store.state!.fulfillment.receipts.push({ id: 'r-lk', purchaseId: 'lk', quantity: 10, rejected: 0, destination: 'warehouse', location: '主仓', date: '2026-10-12', evidence: '收货', fileIds: [], actor: '仓管', createdAt: '2026-10-12T00:00:00Z' });
  store.state!.fulfillment.stock.push({ id: 's-lk', purchaseId: 'lk', receiptId: 'r-lk', orderId: 'o', lineId: 'l', quantity: 10, available: 10, reserved: 0, unit: '个', positions: [{ location: '主仓', quantity: 10, available: 10, reserved: 0 }] } as any);
  store.saving = true;
  render('lk');
  const rejectBtn = getByRole(host, 'button', { name: '转为拒收' }) as HTMLButtonElement;
  const reverseBtn = getByRole(host, 'button', { name: '冲回' }) as HTMLButtonElement;
  expect(rejectBtn.disabled).toBe(true);
  expect(rejectBtn.title).toBe('正在处理');
  expect(reverseBtn.disabled).toBe(true);
  expect(reverseBtn.title).toBe('正在处理');

  store.saving = false;
  render('lk');
  await click(getByRole(host, 'button', { name: '转为拒收' }));
  const input = getByRole(getByRole(document.body, 'dialog'), 'spinbutton', { name: '转拒收数量（个）' }) as HTMLInputElement;
  expect(input.min).toBe('0.0001');
});

it('W83-Fix-C SF2: formatSafeMinor formats MAX_SAFE_INTEGER with pure BigInt precision', () => {
  expect(formatSafeMinor(BigInt('9007199254740991'))).toBe('90,071,992,547,409.91');
  expect(formatSafeMinor(BigInt('-9007199254740991'))).toBe('-90,071,992,547,409.91');
  expect(formatSafeMinor(BigInt(0))).toBe('0.00');
  expect(formatSafeMinor(BigInt(-5))).toBe('-0.05');
  expect(formatSafeMinor(null)).toBe('—');
});

it('W83-Fix-C SF3: renders — instead of 0 when billed bill.amount is NaN', () => {
  const po = purchase('fin-nan', approved({ quantity: 10, price: 100 }));
  store.state!.fulfillment.purchases.push(po);
  const spy = vi.spyOn(mistPayables, 'purchasePayableReadback').mockReturnValue([
    { bill: { id: 'bill-nan', amount: NaN, paid: 50, deducted: 0, open: 50, status: 'unpaid' } as any, lineAmount: 100 },
  ]);
  try {
    render('fin-nan');
    const box = host.querySelector('[data-procurement-finance-summary="fin-nan"]')!;
    expect(box.textContent).toContain('已付（含预付）— CNY');
    expect(box.textContent).toContain('未付余额— CNY');
  } finally {
    spy.mockRestore();
  }
});

it('W83-Fix-C B2 & SF4: preserves deep-link on cold hydrate and throws (no fake success) when delete hits busyRef', async () => {
  let resolveFirst!: (v: any) => void;
  store.workspace = null;
  store.state!.fulfillment.purchases.push(
    purchase('po-draft-busy'),
    purchase('po-hyd', { state: 'cancelled', cancellation: { at: '2026-10-12T00:00:00Z', actor: '经办人', actorId: 'buyer', reason: '取消', prepaid: 0 } } as any),
  );
  render('po-hyd');
  expect(host.querySelector('[data-purchase-detail="po-hyd"]')).not.toBeNull();

  // Cold hydrate null -> real workspace id for same user keeps deep-link open
  store.workspace = { id: 'ws-hyd' };
  render('po-hyd');
  expect(host.querySelector('[data-purchase-detail="po-hyd"]')).not.toBeNull();

  // Start an in-flight act() on another PO in the SAME workspace so busyRef.current === true
  store.run.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }));
  render('po-draft-busy');
  await click(getByRole(host, 'button', { name: '提交审批' }));
  expect(store.run).toHaveBeenCalledTimes(1);

  // Switch to cancelled PO and attempt delete while busyRef is held -> must throw, stay open, no fake success
  render('po-hyd');
  await click(getByRole(host, 'button', { name: '删除' }));
  const dlg = getByRole(document.body, 'dialog');
  await click(getByRole(dlg, 'button', { name: '确认删除' }));
  expect(dlg.textContent).toContain('正在处理其他操作，请稍候重试');
  expect(store.run).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).not.toContain('已删除 PO-HYD');
  await act(async () => { resolveFirst({ result: {} }); });
});

it('W88-Fix-B: purchase track excludes dataError and held bills from done/已付清 and labels 数据待核对', () => {
  store.state!.fulfillment.purchases.push(purchase('po-err-track', approved({ quantity: 10, price: 100, received: 10 })));
  store.state!.fulfillment.receipts.push({ id: 'rc-err-track', purchaseId: 'po-err-track', quantity: 10, rejected: 0, destination: 'warehouse', location: '主仓', date: '2026-10-12', evidence: '收货单', fileIds: [], actor: '仓库', createdAt: '2026-10-12T02:00:00Z' } as any);
  store.state!.payables!.settlements!.push({
    id: 'st-err-track', code: 'ST-ERR-T', purchaseId: 'po-err-track', purchaseCode: 'PO-ERR-TRACK', supplierId: 's', supplier: '青禾辅料',
    currency: 'CNY', unit: '个', price: 100, receiptIds: ['rc-err-track'], quantity: 10, rejected: 0, amount: 1000, final: true, disputes: [],
    note: '', fileIds: [], state: 'confirmed', submitterId: 'buyer', submittedBy: '经办人', submittedAt: '2026-10-12T03:00:00Z',
    confirmation: { actorId: 'fin', actor: '财务', at: '2026-10-12T04:00:00Z', suggestedPrepayment: 0, prepaymentApplied: 0, deductionAmount: Number.NaN as any, adjustReason: '', note: '' },
  });
  store.state!.payables!.bills.push({
    id: 'b-err-track', code: 'AP-ERR-T', supplierId: 's', supplier: '青禾辅料', invoiceNo: 'INV-ERR-T', invoiceDate: '2026-10-12',
    currency: 'CNY', amount: 1000, taxAmount: 0, taxRate: '0%',
    lines: [{ purchaseId: 'po-err-track', purchaseCode: 'PO-ERR-TRACK', kind: 'material', amount: 1000, settlementId: 'st-err-track' }],
    terms: [], due: '2026-11-12', dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: '2026-10-12T05:00:00Z', registeredBy: '财务',
  });
  render('po-err-track');
  const detail = host.querySelector('[data-purchase-detail="po-err-track"]')!;
  expect(detail.textContent).toContain('1 张数据待核对');
  expect(detail.textContent).not.toContain('已付清');
});

it('W104: paginates procurement list at 20 rows per page, keeps page across detail open (including fabric processing), and resets to page 1 without clamp override', async () => {
  const grp = Array.from({ length: 22 }, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    return purchase(`pog-${n}`, { code: `POG-${n}`, due: `2026-11-${n}` });
  });
  const oth = Array.from({ length: 20 }, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    return purchase(`pox-${n}`, { code: `POX-${n}`, due: `2026-12-${n}` });
  });
  const fabProc = Array.from({ length: 22 }, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    return purchase(`fp-${n}`, { code: `FP-${n}`, domain: 'fabric', kind: 'processing', due: `2026-11-${n}` });
  });
  store.state!.fulfillment.purchases.push(...grp, ...oth, ...fabProc);
  render();
  const table = () => getByRole(host, 'table', { name: '采购订单列表' });
  expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
  expect(table().textContent).toContain('1 / 3');

  await click(getByRole(table(), 'button', { name: '下一页' }));
  await click(getByRole(table(), 'button', { name: '下一页' }));
  expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(2);
  expect(table().textContent).toContain('3 / 3');
  expect(table().textContent).toContain('POX-20');

  const row20 = [...table().querySelectorAll<HTMLElement>('.mist-tr[role="row"]')].find(r => r.textContent?.includes('POX-20'))!;
  await click(row20);
  expect(go).toHaveBeenCalledWith('procurement', 'pox-20', {}, { keepScroll: true });
  render('pox-20', 'list');
  expect(table().textContent).toContain('3 / 3');
  expect(getByRole(host, 'button', { name: '打开采购订单' })).toBeTruthy();

  // Scenario 2 (BLOCKER-1): page=3 -> filter down to 22 rows (pages=2) must land on 1 / 2, NOT 2 / 2.
  const search = host.querySelector<HTMLInputElement>('input[aria-label="搜索单据号、供应商、内容或来源订单"]')!;
  typeInto(search, 'POG-');
  expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
  expect(table().textContent).toContain('1 / 2');

  // Scenario 1: page=2 -> filter matching 22 rows (pages stays 2) must reset to 1 / 2.
  await click(getByRole(table(), 'button', { name: '下一页' }));
  expect(table().textContent).toContain('2 / 2');
  typeInto(search, 'POG');
  expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
  expect(table().textContent).toContain('1 / 2');

  // SHOULD_FIX: non-default domain/entry (fabric + processing) keeps page 2 on row click.
  typeInto(search, '');
  await click(getByRole(host, 'button', { name: /面料业务/ }));
  await click(getByRole(host, 'tab', { name: /委外加工单/ }));
  const procTable = () => getByRole(host, 'table', { name: '委外加工单列表' });
  expect(procTable().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
  expect(procTable().textContent).toContain('1 / 2');
  await click(getByRole(procTable(), 'button', { name: '下一页' }));
  expect(procTable().textContent).toContain('2 / 2');
  const fp22Row = [...procTable().querySelectorAll<HTMLElement>('.mist-tr[role="row"]')].find(r => r.textContent?.includes('FP-22'))!;
  await click(fp22Row);
  expect(go).toHaveBeenCalledWith('procurement', 'fp-22', {}, { keepScroll: true });
  render('fp-22', 'list');
  expect(procTable().textContent).toContain('2 / 2');
  expect(getByRole(host, 'button', { name: '打开委外加工单' })).toBeTruthy();
});

it('passes expectedRevision and enforces freight/freightBy linkage in return dialog', async () => {
  const seed = () => {
    store.state!.fulfillment.purchases = [purchase('recv', approved({
      offlineSend: { at: '2026-10-04T08:00:00Z', actor: '经办人', evidence: '邮件', fileIds: [], revision: 1 },
      supplierConfirmation: { at: '2026-10-05T08:00:00Z', actor: '经办人', evidence: '回签', confirmedDue: '2026-10-30', fileIds: [], revision: 1 } as any,
      received: 90,
    }))];
    store.state!.fulfillment.receipts = [{
      id: 'r1', purchaseId: 'recv', quantity: 90, rejected: 10, destination: 'warehouse', location: '上海仓',
      date: '2026-10-12', evidence: '收货单', fileIds: [], actor: '仓库', createdAt: '2026-10-12T02:00:00Z',
    }];
  };
  const openDialog = async () => {
    render('recv');
    const detail = host.querySelector('[data-purchase-detail="recv"]') as HTMLElement;
    await click(getByRole(detail, 'button', { name: '登记退货 / 换货' }));
    return getByRole(document.body, 'dialog');
  };

  store.workspace = { id: 'ws-ret', revision: 12 };
  seed();
  let dialog = await openDialog();
  const freightInput = getByRole(dialog, 'spinbutton', { name: /退货运费/ }) as HTMLInputElement;
  const freightBySelect = getByRole(dialog, 'combobox', { name: '运费承担' }) as HTMLSelectElement;
  expect(freightBySelect.value).toBe('');

  // freight > 0 without freightBy must be blocked client-side.
  typeInto(freightInput, '50');
  typeInto(getByRole(dialog, 'textbox', { name: '供应商确认依据' }) as HTMLTextAreaElement, '退货单 RT-10');
  await click(getByRole(dialog, 'button', { name: '登记退换' }));
  expect(store.run).not.toHaveBeenCalled();
  expect(dialog.textContent).toContain('运费承担');

  // Transitional freight values ('0', '0.', '0.5', '', '80') must NOT wipe selected freightBy.
  act(() => { freightBySelect.value = 'supplier'; freightBySelect.dispatchEvent(new Event('change', { bubbles: true })); });
  for (const step of ['0', '0.', '0.5', '50', '', '80']) {
    typeInto(freightInput, step);
    expect(freightBySelect.value).toBe('supplier');
  }

  // Negative freight / deduction must be rejected client-side.
  typeInto(freightInput, '-5');
  await click(getByRole(dialog, 'button', { name: '登记退换' }));
  expect(store.run).not.toHaveBeenCalled();
  typeInto(freightInput, '80');
  const deductionInput = getByRole(dialog, 'spinbutton', { name: /扣款金额/ }) as HTMLInputElement;
  typeInto(deductionInput, '-1');
  await click(getByRole(dialog, 'button', { name: '登记退换' }));
  expect(store.run).not.toHaveBeenCalled();
  typeInto(deductionInput, '0');

  // Selecting valid freightBy submits with freight, freightBy, and expectedRevision; blank returnNo & zero deduction omitted.
  typeInto(getByRole(dialog, 'textbox', { name: '退货单号' }) as HTMLInputElement, '   ');
  act(() => { freightBySelect.value = 'us'; freightBySelect.dispatchEvent(new Event('change', { bubbles: true })); });
  await click(getByRole(dialog, 'button', { name: '登记退换' }));
  expect(store.run).toHaveBeenCalledTimes(1);
  const [posCmd, posOpts] = store.run.mock.calls[0];
  expect(posCmd.type).toBe('fulfillment.procurement.return');
  expect(posCmd.payload).toMatchObject({ receiptId: 'r1', quantity: 10, freight: 80, freightBy: 'us', evidence: '退货单 RT-10' });
  expect(posCmd.payload.returnNo).toBeUndefined();
  expect(posCmd.payload.deduction).toBeUndefined();
  expect(posOpts).toEqual({ expectedRevision: 12 });

  // '0.00' omits both freight and freightBy even when freightBy was selected, and keeps freightBy intact in the control.
  store.run.mockReset();
  store.run.mockResolvedValue({ result: {} });
  store.workspace = { id: 'ws-ret', revision: 15 };
  dialog = await openDialog();
  const freight2 = getByRole(dialog, 'spinbutton', { name: /退货运费/ }) as HTMLInputElement;
  const freightBy2 = getByRole(dialog, 'combobox', { name: '运费承担' }) as HTMLSelectElement;
  act(() => { freightBy2.value = 'supplier'; freightBy2.dispatchEvent(new Event('change', { bubbles: true })); });
  typeInto(freight2, '0.00');
  expect(freightBy2.value).toBe('supplier');
  typeInto(getByRole(dialog, 'textbox', { name: '供应商确认依据' }) as HTMLTextAreaElement, '无运费退货');
  await click(getByRole(dialog, 'button', { name: '登记退换' }));
  expect(store.run).toHaveBeenCalledTimes(1);
  const [zeroCmd, zeroOpts] = store.run.mock.calls[0];
  expect(zeroCmd.payload.freight).toBeUndefined();
  expect(zeroCmd.payload.freightBy).toBeUndefined();
  expect(zeroOpts).toEqual({ expectedRevision: 15 });

  // Empty freight and empty deduction/returnNo also submit cleanly.
  store.run.mockReset();
  store.run.mockResolvedValue({ result: {} });
  store.workspace = { id: 'ws-ret', revision: 16 };
  dialog = await openDialog();
  typeInto(getByRole(dialog, 'textbox', { name: '供应商确认依据' }) as HTMLTextAreaElement, '空运费退货');
  await click(getByRole(dialog, 'button', { name: '登记退换' }));
  expect(store.run).toHaveBeenCalledTimes(1);
  const [emptyCmd, emptyOpts] = store.run.mock.calls[0];
  expect(emptyCmd.payload.freight).toBeUndefined();
  expect(emptyCmd.payload.freightBy).toBeUndefined();
  expect(emptyCmd.payload.deduction).toBeUndefined();
  expect(emptyCmd.payload.returnNo).toBeUndefined();
  expect(emptyOpts).toEqual({ expectedRevision: 16 });

  // Concurrent change to receipt (new return added) must reject submit instead of forwarding newer revision.
  for (const mutate of [
    (s: MistState) => {
      s.fulfillment.receipts[0].returns = [{ id: 'ret-other', quantity: 2, disposition: 'noReplace', date: '2026-10-12', evidence: '并发退货', actor: '同事', at: '2026-10-12T04:00:00Z' }];
    },
    (s: MistState) => {
      s.fulfillment.receipts[0].reversed = { at: '2026-10-12T05:00:00Z', actor: '同事', reason: '误登记' };
    },
    (s: MistState) => {
      s.fulfillment.purchases[0].state = 'cancelled';
    },
  ]) {
    store.run.mockReset();
    store.run.mockResolvedValue({ result: {} });
    seed();
    store.workspace = { id: 'ws-ret', revision: 20 };
    dialog = await openDialog();
    typeInto(getByRole(dialog, 'textbox', { name: '供应商确认依据' }) as HTMLTextAreaElement, '并发核对');
    const nextState = structuredClone(store.state!);
    mutate(nextState);
    store.state = nextState;
    store.workspace = { id: 'ws-ret', revision: 21 };
    render('recv');
    await click(getByRole(dialog, 'button', { name: '登记退换' }));
    expect(store.run).not.toHaveBeenCalled();
    expect(dialog.textContent).toContain('单据已更新，请重新打开后核对');
    await click(getByRole(dialog, 'button', { name: '取消' }));
    const confirmDiscard = queryByRole(document.body, 'button', { name: /放弃/ });
    if (confirmDiscard) await click(confirmDiscard);
  }

  // Unrelated revision bump keeps baseline intact and proceeds with latest expectedRevision.
  store.run.mockReset();
  store.run.mockResolvedValue({ result: {} });
  seed();
  store.workspace = { id: 'ws-ret', revision: 30 };
  dialog = await openDialog();
  typeInto(getByRole(dialog, 'textbox', { name: '供应商确认依据' }) as HTMLTextAreaElement, '无关更新');
  const unrelatedState = structuredClone(store.state!);
  unrelatedState.orders[0].season = 'SS27';
  store.state = unrelatedState;
  store.workspace = { id: 'ws-ret', revision: 31 };
  render('recv');
  await click(getByRole(dialog, 'button', { name: '登记退换' }));
  expect(store.run).toHaveBeenCalledTimes(1);
  expect(store.run.mock.calls[0][1]).toEqual({ expectedRevision: 31 });
});

it('W111-Fix: guards receive-return reverse button for non-approved purchases, settlement-carried deductions, and bottom clearance', async () => {
  const seedReturn = (poState: FulfillmentPurchase['state'], settlements: any[] = []) => {
    const s = store.state!;
    s.fulfillment.purchases = [purchase('ret-guard', {
      ...approved({ received: 8, offlineSend: { at: '2026-10-04T00:00:00Z', actor: '经办人', evidence: 'ok', fileIds: [], revision: 1 }, supplierConfirmation: { at: '2026-10-05T00:00:00Z', actor: '经办人', evidence: 'ok', confirmedDue: '2026-10-30', fileIds: [], revision: 1 } }),
      state: poState,
    })];
    s.fulfillment.receipts = [{
      id: 'rc-guard', purchaseId: 'ret-guard', quantity: 8, rejected: 2, destination: 'warehouse', location: '主仓',
      date: '2026-10-12', evidence: '到货', fileIds: [], actor: '仓管', createdAt: '2026-10-12T00:00:00Z',
      returns: [{ id: 'ret-row-1', quantity: 2, disposition: 'noReplace', date: '2026-10-13', evidence: '拒收退回', deduction: 60, actor: '经办人', at: '2026-10-13T00:00:00Z' }],
    }];
    s.payables = { ...(s.payables || {}), settlements } as any;
    store.state = { ...s };
  };
  const invokeReactClick = async (btn: HTMLButtonElement) => {
    const key = Object.keys(btn).find(k => k.startsWith('__reactProps$'));
    expect(key).toBeTruthy();
    await act(async () => { (btn as any)[key!].onClick?.({ preventDefault() {}, stopPropagation() {} }); });
  };

  // 1) Non-approved purchase: disabled, explained, fail-closed, and bottom safe padding present
  seedReturn('cancelled');
  render('ret-guard');
  const detail = host.querySelector('[data-purchase-detail="ret-guard"]') as HTMLElement;
  expect(detail.style.paddingBottom).toBe('84px');
  const returnRow = host.querySelector('[data-receipt-return="ret-row-1"]') as HTMLElement;
  let reverseBtn = getByRole(returnRow, 'button', { name: '冲回' }) as HTMLButtonElement;
  expect(reverseBtn.disabled).toBe(true);
  expect(reverseBtn.title).toBe('当前状态不能办理该变动。');
  await click(reverseBtn);
  await invokeReactClick(reverseBtn);
  expect(queryByRole(document.body, 'dialog')).toBeNull();
  expect(store.run).not.toHaveBeenCalled();

  try {
    await act(async () => { setInterfaceLanguage('en-US'); await ensureEnglishCatalogue(); });
    render('ret-guard');
    const enBtn = getByRole(host.querySelector('[data-receipt-return="ret-row-1"]') as HTMLElement, 'button') as HTMLButtonElement;
    expect(enBtn.disabled).toBe(true);
    expect(enBtn.title).toBe('This change is unavailable in the current status.');
    expect(enBtn.title).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    await act(async () => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }

  // 2) Pending settlement carrying this return deduction: disabled with settlement code
  seedReturn('approved', [{ id: 'st-1', code: 'ST-2026-001', purchaseId: 'ret-guard', state: 'pending', receiptIds: ['rc-guard'], disputes: [{ id: 'd-1', returnId: 'ret-row-1', description: '退货扣款', amount: 60 }] }]);
  render('ret-guard');
  reverseBtn = getByRole(host.querySelector('[data-receipt-return="ret-row-1"]') as HTMLElement, 'button', { name: '冲回' }) as HTMLButtonElement;
  expect(reverseBtn.disabled).toBe(true);
  expect(reverseBtn.title).toBe('请先撤回或冲回对应结算 · ST-2026-001');
  await click(reverseBtn);
  await invokeReactClick(reverseBtn);
  expect(queryByRole(document.body, 'dialog')).toBeNull();
  expect(store.run).not.toHaveBeenCalled();

  try {
    await act(async () => { setInterfaceLanguage('en-US'); await ensureEnglishCatalogue(); });
    render('ret-guard');
    const enBtn = getByRole(host.querySelector('[data-receipt-return="ret-row-1"]') as HTMLElement, 'button') as HTMLButtonElement;
    expect(enBtn.disabled).toBe(true);
    expect(enBtn.title).toBe('Withdraw or reverse the related settlement first · ST-2026-001');
    expect(enBtn.title).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    await act(async () => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }

  // 3) Confirmed settlement carrying this return deduction: also disabled
  seedReturn('approved', [{ id: 'st-2', code: 'ST-2026-002', purchaseId: 'ret-guard', state: 'confirmed', receiptIds: ['rc-guard'], amount: 240, quantity: 8, confirmation: { prepaymentApplied: 0, actor: '财务', at: '2026-10-14T00:00:00Z' }, disputes: [{ id: 'd-2', returnId: 'ret-row-1', description: '退货扣款', amount: 60 }] }]);
  render('ret-guard');
  reverseBtn = getByRole(host.querySelector('[data-receipt-return="ret-row-1"]') as HTMLElement, 'button', { name: '冲回' }) as HTMLButtonElement;
  expect(reverseBtn.disabled).toBe(true);
  expect(reverseBtn.title).toContain('ST-2026-002');

  // 4) Locked state while saving: disabled with Processing tooltip
  seedReturn('approved', []);
  store.saving = true;
  render('ret-guard');
  reverseBtn = getByRole(host.querySelector('[data-receipt-return="ret-row-1"]') as HTMLElement, 'button', { name: '冲回' }) as HTMLButtonElement;
  expect(reverseBtn.disabled).toBe(true);
  expect(reverseBtn.title).toBe('正在处理');
  store.saving = false;

  // 5) Approved purchase with only returned settlement (not active): enabled and opens dialog
  seedReturn('approved', [{ id: 'st-3', code: 'ST-2026-003', purchaseId: 'ret-guard', state: 'returned', receiptIds: ['rc-guard'], disputes: [{ id: 'd-3', returnId: 'ret-row-1', description: '退货扣款', amount: 60 }] }]);
  render('ret-guard');
  reverseBtn = getByRole(host.querySelector('[data-receipt-return="ret-row-1"]') as HTMLElement, 'button', { name: '冲回' }) as HTMLButtonElement;
  expect(reverseBtn.disabled).toBe(false);
  expect(reverseBtn.title).toBe('');
  await click(reverseBtn);
  expect(getByRole(document.body, 'dialog').textContent).toContain('冲回退换登记');
});

it('W113: avoids double periods in cancellation banner, deduplicates shared ActionBar blocker reasons, and shows closed production branch cleanly in zh-CN and en-US', async () => {
  const renderFresh = (id: string) => {
    act(() => root.unmount());
    host.remove();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    render(id);
  };
  // 1) Cancellation reason punctuation normalization (single period, no double period, no stray dot when empty)
  const cases: Array<{ id: string; reason: string; expected: string; forbidden: string[] }> = [
    { id: 'c-cn-dot', reason: '客户取消订单。', expected: '客户取消订单。取消时没有已付预付。', forbidden: ['。。', '.。', '..'] },
    { id: 'c-cn-double', reason: '客户取消订单。。', expected: '客户取消订单。取消时没有已付预付。', forbidden: ['。。', '.。', '..'] },
    { id: 'c-cn-plain', reason: '客户取消订单', expected: '客户取消订单。取消时没有已付预付。', forbidden: ['。。', '.。', '..'] },
    { id: 'c-en-dot', reason: 'Customer cancelled.', expected: 'Customer cancelled.取消时没有已付预付。', forbidden: ['。。', '.。', '..'] },
    { id: 'c-en-double', reason: 'Customer cancelled..', expected: 'Customer cancelled.取消时没有已付预付。', forbidden: ['。。', '.。', '..'] },
    { id: 'c-empty', reason: '   ', expected: ' · 取消时没有已付预付。', forbidden: [' · 。', '。。'] },
  ];
  for (const c of cases) {
    store.state!.fulfillment.purchases.push(purchase(c.id, {
      state: 'cancelled',
      cancellation: { at: '2026-10-12T02:00:00Z', actor: '经办人', reason: c.reason, prepaid: 0 },
    } as any));
    renderFresh(c.id);
    const detail = host.querySelector(`[data-purchase-detail="${c.id}"]`) as HTMLElement;
    expect(detail.textContent).toContain(c.expected);
    for (const bad of c.forbidden) expect(detail.textContent).not.toContain(bad);
  }

  // 2) Deduplicate shared disabled reason for Cancel contract & Transfer when supplier bill is open
  store.state!.fulfillment.purchases.push(purchase('billed-po', approved()));
  store.state!.payables.bills.push({
    id: 'bill-1',
    code: 'BILL-1',
    supplierId: 's',
    supplier: '青禾辅料',
    currency: 'CNY',
    amount: 30,
    date: '2026-10-12',
    due: '2026-11-12',
    state: 'open',
    lines: [{ purchaseId: 'billed-po', description: '主唛与洗标', amount: 30 }],
  } as any);
  renderFresh('billed-po');
  const billedDetail = host.querySelector('[data-purchase-detail="billed-po"]') as HTMLElement;
  const cancelBtn = getByRole(billedDetail, 'button', { name: '取消合同', exact: true }) as HTMLButtonElement;
  const transferBtn = getByRole(billedDetail, 'button', { name: '转给其他供应商', exact: true }) as HTMLButtonElement;
  expect(cancelBtn.disabled).toBe(true);
  expect(transferBtn.disabled).toBe(true);
  const reasonsBox = billedDetail.querySelector('[data-action-reasons]') as HTMLElement;
  const reasonMatches = reasonsBox.textContent?.match(/已登记供应商票据，请先由财务作废票据/g) || [];
  expect(reasonMatches).toHaveLength(1);
  expect(reasonsBox.textContent).toContain('取消合同、转给其他供应商：已登记供应商票据，请先由财务作废票据');
  const sharedReasonSpan = [...reasonsBox.querySelectorAll('span[id]')].find(el => el.textContent?.includes('已登记供应商票据，请先由财务作废票据')) as HTMLElement;
  expect(sharedReasonSpan?.id).toBeTruthy();
  expect((cancelBtn.getAttribute('aria-describedby') || '').split(/\s+/)).toContain(sharedReasonSpan.id);
  expect((transferBtn.getAttribute('aria-describedby') || '').split(/\s+/)).toContain(sharedReasonSpan.id);

  // 3) Show associated closed production branch code & status on cancelled contract in zh-CN and en-US
  store.state!.productions.push({
    id: 'br-closed',
    code: 'FUL-2612-001',
    sourcePurchaseId: 'c-cn-dot',
    orderId: 'o',
    lineId: 'l',
    order: 'SO-1',
    name: '风衣加工',
    factory: '江南成衣',
    qty: 100,
    due: '2026-10-30',
    pct: 0,
    img: 'coat',
    col: 'cut',
    risk: '合同已取消，生产分支关闭',
    closed: { at: '2026-10-12T02:00:00Z', actor: '经办人', reason: '合同 C-CN-DOT 取消：客户取消订单。' },
  });
  renderFresh('c-cn-dot');
  const closedDetail = host.querySelector('[data-purchase-detail="c-cn-dot"]') as HTMLElement;
  const closedBranchEl = closedDetail.querySelector('[data-cancelled-branches="c-cn-dot"]') as HTMLElement;
  expect(closedBranchEl).not.toBeNull();
  expect(closedBranchEl.textContent).toBe('FUL-2612-001 · 生产分支已关闭');
  const closedFactWrap = closedBranchEl.closest('div') as HTMLElement;
  expect(closedFactWrap.querySelector('small')?.textContent).toBe('生产分支');

  try {
    await act(async () => { setInterfaceLanguage('en-US'); await ensureEnglishCatalogue(); });
    render('c-cn-dot');
    const enDetail = host.querySelector('[data-purchase-detail="c-cn-dot"]') as HTMLElement;
    const enBranchEl = enDetail.querySelector('[data-cancelled-branches="c-cn-dot"]') as HTMLElement;
    const enFactWrap = enBranchEl.closest('div') as HTMLElement;
    expect(enFactWrap.querySelector('small')?.textContent).toBe('Production branch');
    expect(enBranchEl.textContent).toBe('FUL-2612-001 · Production branch is closed');
    expect(enBranchEl.textContent).not.toContain('Off');
    expect(enFactWrap.textContent).not.toMatch(/[\u4e00-\u9fff]/);
    expect(enDetail.textContent).toContain('Contract cancelled');
  } finally {
    await act(async () => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W119: renders reversed receipt return inline with actor and reason anchored beside the status pill in zh-CN and en-US', async () => {
  const s = store.state!;
  s.fulfillment.purchases = [purchase('ret-rev-1', {
    ...approved({ received: 8, offlineSend: { at: '2026-10-04T00:00:00Z', actor: '经办人', evidence: 'ok', fileIds: [], revision: 1 }, supplierConfirmation: { at: '2026-10-05T00:00:00Z', actor: '经办人', evidence: 'ok', confirmedDue: '2026-10-30', fileIds: [], revision: 1 } }),
    state: 'approved',
  })];
  s.fulfillment.receipts = [{
    id: 'rc-rev-1',
    purchaseId: 'ret-rev-1',
    date: '2026-10-12',
    quantity: 8,
    rejected: 2,
    destination: 'warehouse',
    location: '主仓 A',
    evidence: '收货单 RC-1',
    fileIds: [],
    actor: '仓管',
    createdAt: '2026-10-12T00:00:00Z',
    returns: [{
      id: 'ret-row-rev',
      quantity: 2,
      disposition: 'replace',
      date: '2026-10-13',
      evidence: '退回原厂复检，这是一段比较长的退换登记凭证说明用于验证右侧状态标签不会单独换到第二行靠左显示',
      actor: '采购员',
      at: '2026-10-13T01:00:00Z',
      reversed: {
        at: '2026-10-14T02:30:00Z',
        actor: '周主管',
        reason: '供应商已改发良品冲销退换记录',
      },
    }, {
      id: 'ret-row-rev-ws',
      quantity: 1,
      disposition: 'noReplace',
      date: '2026-10-13',
      evidence: '空白冲回字段边界',
      actor: '采购员',
      at: '2026-10-13T02:00:00Z',
      reversed: {
        at: '',
        actor: '   ',
        reason: '  ',
      },
    }],
  }];
  store.state = { ...s };
  render('ret-rev-1');
  const row = host.querySelector('[data-receipt-return="ret-row-rev"]') as HTMLElement;
  expect(row).not.toBeNull();
  expect(row.style.alignItems).toBe('flex-start');
  expect(row.style.flexWrap).toBe('nowrap');
  expect(row.textContent).toContain('已冲回：周主管');
  expect(row.textContent).toContain('供应商已改发良品冲销退换记录');
  const pill = row.querySelector('.mist-pill') as HTMLElement;
  expect(pill).not.toBeNull();
  expect(pill.textContent).toBe('已冲回');
  expect(pill.parentElement?.style.flex).toBe('0 0 auto');
  const wsRow = host.querySelector('[data-receipt-return="ret-row-rev-ws"]') as HTMLElement;
  expect(wsRow.textContent).not.toContain('已冲回：');
  expect(wsRow.textContent).not.toContain(' ·  · ');

  try {
    await act(async () => { setInterfaceLanguage('en-US'); await ensureEnglishCatalogue(); });
    render('ret-rev-1');
    const enRow = host.querySelector('[data-receipt-return="ret-row-rev"]') as HTMLElement;
    expect(enRow.textContent).toContain('Reversed: 周主管');
    expect(enRow.textContent).not.toContain('：');
    const enWsRow = host.querySelector('[data-receipt-return="ret-row-rev-ws"]') as HTMLElement;
    expect(enWsRow.textContent).not.toContain('Reversed:');
    expect(enWsRow.textContent).not.toContain('：');
  } finally {
    await act(async () => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W139: captures opened expectedRevision for send, confirm, return.reverse, receive.reverse, decide, amend.withdraw, delete and preserves stale lock on failure and 0 boundary', async () => {
  const pushPurchase = (row: FulfillmentPurchase) => {
    store.state = { ...store.state!, fulfillment: { ...store.state!.fulfillment, purchases: [...store.state!.fulfillment.purchases, row] } };
  };
  // 1) delete: background revision bump keeps opened revision 0; failure keeps dialog & old revision; retry sends 0; success cleans up
  store.workspace = { id: 'ws-lock', revision: 0 };
  pushPurchase(purchase('lock-del', { state: 'cancelled' }));
  render('lock-del');
  await click(getByRole(host, 'button', { name: '删除' }));
  const delDialog = getByRole(document.body, 'dialog');
  store.workspace = { id: 'ws-lock', revision: 5 };
  render('lock-del');
  store.run.mockRejectedValueOnce(new Error('版本冲突'));
  await click(getByRole(delDialog, 'button', { name: '确认删除' }));
  expect(store.run).toHaveBeenLastCalledWith({ type: 'fulfillment.procurement.delete', payload: { id: 'lock-del' } }, { expectedRevision: 0 });
  expect(queryByRole(document.body, 'dialog')).toBeTruthy();
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(delDialog, 'button', { name: '确认删除' }));
  expect(store.run).toHaveBeenLastCalledWith({ type: 'fulfillment.procurement.delete', payload: { id: 'lock-del' } }, { expectedRevision: 0 });
  expect(queryByRole(document.body, 'dialog')).toBeNull();

  // 2) send & confirm capture opened revision across background bump
  store.run.mockReset();
  store.run.mockResolvedValue({ result: {} });
  store.workspace = { id: 'ws-lock', revision: 3 };
  pushPurchase(purchase('lock-send', approved()));
  render('lock-send');
  await click(getByRole(host, 'button', { name: '登记合同线下发出' }));
  const sendDlg = getByRole(document.body, 'dialog');
  typeInto(getByRole(sendDlg, 'textbox', { name: '发出方式与依据' }) as HTMLTextAreaElement, '邮件发送');
  store.workspace = { id: 'ws-lock', revision: 9 };
  render('lock-send');
  await click(getByRole(sendDlg, 'button', { name: '登记发出' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.procurement.send', payload: expect.objectContaining({ id: 'lock-send' }) }),
    { expectedRevision: 3 },
  );

  store.workspace = { id: 'ws-lock', revision: 4 };
  pushPurchase(purchase('lock-cfm', approved({ offlineSend: { at: '2026-10-04T08:00:00Z', actor: '经办人', evidence: '邮件', fileIds: [], revision: 1 } })));
  render('lock-cfm');
  await click(getByRole(host, 'button', { name: '登记供应商确认' }));
  const cfmDlg = getByRole(document.body, 'dialog');
  typeInto(getByRole(cfmDlg, 'textbox', { name: '供应商确认依据' }) as HTMLTextAreaElement, '回签确认');
  store.workspace = { id: 'ws-lock', revision: 11 };
  render('lock-cfm');
  await click(getByRole(cfmDlg, 'button', { name: '登记确认' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.procurement.confirm', payload: expect.objectContaining({ id: 'lock-cfm' }) }),
    { expectedRevision: 4 },
  );

  // 3) decide captures opened revision alongside signature
  const prevSessionId = session.id;
  session.id = 'boss';
  render();
  store.workspace = { id: 'ws-lock', revision: 6 };
  pushPurchase(purchase('lock-dec', { state: 'pending', submittedAt: '2026-10-02T08:00:00Z' }));
  render('lock-dec');
  await click(getByRole(host, 'button', { name: '批准承诺', exact: true }));
  const decDlg = getByRole(document.body, 'dialog');
  typeInto(getByRole(decDlg, 'textbox', { name: '审批意见', exact: true }) as HTMLTextAreaElement, '同意采购');
  await signPads(decDlg);
  store.workspace = { id: 'ws-lock', revision: 12 };
  render('lock-dec');
  await click(getByRole(decDlg, 'button', { name: '批准', exact: true }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.procurement.decide', payload: { id: 'lock-dec', decision: 'approved', note: '同意采购' } },
    { ...SIGNED, expectedRevision: 6 },
  );
  session.id = prevSessionId;
  render();

  // 4) amend.withdraw sends current rendered revision (including 0)
  store.workspace = { id: 'ws-lock', revision: 0 };
  pushPurchase(purchase('lock-amd', approved({
    amendments: [{ id: 'amd-1', state: 'pending', from: { quantity: 100, price: 0.3, due: '2026-10-30' }, to: { quantity: 110, price: 0.3, due: '2026-10-30' }, reason: '加单', evidence: '邮件', fileIds: [], requesterId: 'buyer', requestedBy: '经办人', requestedAt: '2026-10-05T00:00:00Z', reviewerIds: ['boss'] } as any],
  })));
  render('lock-amd');
  await click(getByRole(host, 'button', { name: '撤回' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.procurement.amend.withdraw', payload: { id: 'amd-1' } },
    { expectedRevision: 0 },
  );

  // 5) return.reverse and receive.reverse capture opened revision across background bump
  store.state = {
    ...store.state!,
    fulfillment: {
      ...store.state!.fulfillment,
      purchases: [...store.state!.fulfillment.purchases, purchase('lock-rev', approved({
        received: 5,
        offlineSend: { at: '2026-10-04T08:00:00Z', actor: '经办人', evidence: '邮件', fileIds: [], revision: 1 },
        supplierConfirmation: { at: '2026-10-05T08:00:00Z', actor: '经办人', evidence: '回签', confirmedDue: '2026-10-30', fileIds: [], revision: 1 } as any,
      }))],
      receipts: [...store.state!.fulfillment.receipts, {
        id: 'rc-lock', purchaseId: 'lock-rev', quantity: 5, rejected: 2, destination: 'warehouse', location: 'A-1', date: '2026-10-12', evidence: '收货', fileIds: [], actor: '经办人', at: '2026-10-12T00:00:00Z',
        returns: [{ id: 'rt-lock', quantity: 1, disposition: 'replace', date: '2026-10-13', evidence: '退换', actor: '经办人', at: '2026-10-13T00:00:00Z' }],
      }],
    },
  };
  store.workspace = { id: 'ws-lock', revision: 7 };
  render('lock-rev');
  await click(getByRole(host.querySelector('[data-receipt-return="rt-lock"]') as HTMLElement, 'button', { name: '冲回' }));
  const retRevDlg = getByRole(document.body, 'dialog');
  typeInto(getByRole(retRevDlg, 'textbox', { name: '冲回原因' }) as HTMLTextAreaElement, '录入错误');
  store.workspace = { id: 'ws-lock', revision: 15 };
  render('lock-rev');
  await click(getByRole(retRevDlg, 'button', { name: '确认冲回' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.procurement.return.reverse', payload: { receiptId: 'rc-lock', returnId: 'rt-lock', reason: '录入错误' } },
    { expectedRevision: 7 },
  );

  store.state = {
    ...store.state!,
    fulfillment: {
      ...store.state!.fulfillment,
      receipts: store.state!.fulfillment.receipts.map(r => r.id === 'rc-lock'
        ? { ...r, returns: undefined }
        : r),
      stock: [...store.state!.fulfillment.stock, {
        id: 'stk-rc-lock', sourceKind: 'purchase', purchaseId: 'lock-rev', receiptId: 'rc-lock', orderId: 'o', lineId: 'l', name: '主唛与洗标', unit: '个', quantity: 5, available: 5, location: 'A-1', owner: '公司货权', createdAt: '2026-10-12T00:00:00Z',
      }],
    },
  };
  store.workspace = { id: 'ws-lock', revision: 8 };
  render('lock-rev');
  await click(getByRole(host, 'button', { name: '冲回' }));
  const rcvRevDlg = getByRole(document.body, 'dialog');
  typeInto(getByRole(rcvRevDlg, 'textbox', { name: '冲回原因' }) as HTMLTextAreaElement, '重复收货');
  store.workspace = { id: 'ws-lock', revision: 16 };
  render('lock-rev');
  await click(getByRole(rcvRevDlg, 'button', { name: '确认冲回' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.procurement.receive.reverse', payload: { receiptId: 'rc-lock', reason: '重复收货' } },
    { expectedRevision: 8 },
  );
});

it('W149: locks expectedRevision (incl. 0, failure retry, consumed revision) for submit, withdraw, sendWarehouse, receive, rejectReceived, document, and executeSettle', async () => {
  const pushPurchase = (row: FulfillmentPurchase) => {
    store.state = { ...store.state!, fulfillment: { ...store.state!.fulfillment, purchases: [...store.state!.fulfillment.purchases, row] } };
  };
  store.run.mockReset();
  store.run.mockResolvedValue({ result: {} });

  // 1) submit at revision 0, then withdraw after advancing to 1
  store.workspace = { id: 'ws-p149', revision: 0 };
  pushPurchase(purchase('p149-draft'));
  render('p149-draft');
  await click(getByRole(host, 'button', { name: '提交审批' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.procurement.submit', payload: { id: 'p149-draft' } },
    { expectedRevision: 0 },
  );
  store.state = {
    ...store.state!,
    fulfillment: {
      ...store.state!.fulfillment,
      purchases: store.state!.fulfillment.purchases.map(p => p.id === 'p149-draft'
        ? { ...p, state: 'pending', requesterId: 'buyer', submittedAt: '2026-10-02T08:00:00Z' }
        : p),
    },
  };
  store.workspace = { id: 'ws-p149', revision: 1 };
  render('p149-draft');
  await click(getByRole(host, 'button', { name: '撤回申请' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.procurement.withdraw', payload: { id: 'p149-draft' } },
    { expectedRevision: 1 },
  );

  // 2) sendWarehouse captures opened revision across bump 2 -> 6 and retains on failure
  store.state!.fulfillment.warehouses.push({ id: 'wh-149', code: 'WH-149', name: '松江仓', address: '上海', active: true });
  pushPurchase(purchase('p149-app', approved({
    offlineSend: { at: '2026-10-04T08:00:00Z', actor: '经办人', evidence: '邮件', fileIds: [], revision: 1 },
    supplierConfirmation: { at: '2026-10-05T08:00:00Z', actor: '经办人', evidence: '回签', confirmedDue: '2026-10-30', fileIds: [], revision: 1 } as any,
  })));
  store.workspace = { id: 'ws-p149', revision: 2 };
  render('p149-app');
  await click(getByRole(host, 'button', { name: '发往仓库' }));
  const whDlg = getByRole(document.body, 'dialog', { name: '发往仓库' });
  typeInto(getByRole(whDlg, 'textbox', { name: '发往仓库依据' }) as HTMLTextAreaElement, '物流单WH1');
  store.workspace = { id: 'ws-p149', revision: 6 };
  render('p149-app');
  store.run.mockRejectedValueOnce(new Error('版本冲突'));
  await click(getByRole(whDlg, 'button', { name: '确认发往仓库' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.procurement.sendWarehouse', payload: expect.objectContaining({ id: 'p149-app', warehouseId: 'wh-149' }) }),
    { expectedRevision: 2 },
  );
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(whDlg, 'button', { name: '确认发往仓库' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.procurement.sendWarehouse', payload: expect.objectContaining({ id: 'p149-app', warehouseId: 'wh-149' }) }),
    { expectedRevision: 2 },
  );

  // 3) receive captures opened revision 6 across bump to 8
  await click(getByRole(host, 'button', { name: '登记本次交付' }));
  const rcvDlg = getByRole(document.body, 'dialog', { name: '登记收料' });
  typeInto(getByRole(rcvDlg, 'textbox', { name: '点数与交接依据' }) as HTMLTextAreaElement, '实点数');
  store.workspace = { id: 'ws-p149', revision: 8 };
  render('p149-app');
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(rcvDlg, 'button', { name: '登记本次交付' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.procurement.receive', payload: expect.objectContaining({ id: 'p149-app' }) }),
    { expectedRevision: 6 },
  );

  // 4) direct document generation captures revision 8
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(host, 'button', { name: '生成采购单' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.procurement.document', payload: { id: 'p149-app' } },
    { expectedRevision: 8 },
  );
  // Same revision 8 consumed -> next click omits expectedRevision
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(host, 'button', { name: '生成采购单' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.procurement.document', payload: { id: 'p149-app' } },
  );

  // 5) rejectReceived captures revision 9 (> 8) across bump to 12
  store.state = {
    ...store.state!,
    fulfillment: {
      ...store.state!.fulfillment,
      receipts: [...store.state!.fulfillment.receipts, { id: 'rc-149', purchaseId: 'p149-app', quantity: 10, rejected: 0, destination: 'warehouse', location: 'A-1', date: '2026-10-12', evidence: '收货', fileIds: [], actor: '经办人', at: '2026-10-12T00:00:00Z' }],
      stock: [...store.state!.fulfillment.stock, { id: 'stk-149', sourceKind: 'purchase', purchaseId: 'p149-app', receiptId: 'rc-149', orderId: 'o', lineId: 'l', name: '主唛', unit: '个', quantity: 10, available: 10, location: 'A-1', owner: '公司货权', createdAt: '2026-10-12T00:00:00Z' }],
    },
  };
  store.workspace = { id: 'ws-p149', revision: 9 };
  render('p149-app');
  await click(getByRole(host, 'button', { name: '转为拒收' }));
  const rejDlg = getByRole(document.body, 'dialog', { name: '收货后转为拒收' });
  typeInto(getByRole(rejDlg, 'spinbutton', { name: /转拒收数量/ }) as HTMLInputElement, '2');
  typeInto(getByRole(rejDlg, 'textbox', { name: '拒收货物位置' }) as HTMLInputElement, 'Q-1');
  typeInto(getByRole(rejDlg, 'textbox', { name: '拒收依据' }) as HTMLTextAreaElement, '疵点');
  store.workspace = { id: 'ws-p149', revision: 12 };
  render('p149-app');
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(rejDlg, 'button', { name: '确认拒收' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.procurement.rejectReceived', payload: expect.objectContaining({ receiptId: 'rc-149', quantity: 2 }) }),
    { expectedRevision: 9 },
  );

  // 6) SettlementSubmitDialog (executeSettle) captures opened revision 12 across bump to 15
  store.state = {
    ...store.state!,
    fulfillment: {
      ...store.state!.fulfillment,
      purchases: store.state!.fulfillment.purchases.map(p => p.id === 'p149-app' ? { ...p, received: 10 } : p),
    },
  };
  store.workspace = { id: 'ws-p149', revision: 12 };
  render('p149-app');
  await click(getByRole(host, 'button', { name: '提交结算' }));
  const stDlg = getByRole(document.body, 'dialog', { name: '提交结算' });
  store.workspace = { id: 'ws-p149', revision: 15 };
  render('p149-app');
  const noteInput = stDlg.querySelector('textarea') as HTMLTextAreaElement | null;
  if (noteInput) typeInto(noteInput, '按实收结算');
  const stRc = stDlg.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
  if (stRc && !stRc.checked) await click(stRc);
  store.run.mockResolvedValueOnce({ result: { id: 'st-149' } });
  await click(getByRole(stDlg, 'button', { name: '提交复核' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'payable.settlement.submit' }),
    { expectedRevision: 12 },
  );
});

it('W4-C P1: defensively hides price on priceMasked purchase and ignores reversed receipts in FinanceSettlements banner', async () => {
  store.state!.fulfillment.purchases.push(
    purchase('p-masked', approved({ price: 0, priceMasked: true, quantity: 50, received: 10 })),
  );
  store.state!.fulfillment.receipts.push(
    { id: 'rc-rev-stl', purchaseId: 'p-masked', quantity: 0, rejected: 10, destination: 'warehouse', location: 'A-1', date: '2026-10-12', evidence: '已冲回', fileIds: [], actor: '经办人', at: '2026-10-12T00:00:00Z', reversed: { at: '2026-10-13T00:00:00Z', actor: '经办人', reason: '冲回' }, returns: [{ id: 'ret-1', quantity: 10, disposition: 'noReplace', date: '2026-10-12', evidence: '不再补发' }] } as any,
    { id: 'rc-live-stl', purchaseId: 'p-masked', quantity: 10, rejected: 0, destination: 'warehouse', location: 'A-1', date: '2026-10-12', evidence: '有效实收', fileIds: [], actor: '经办人', at: '2026-10-12T00:00:00Z' } as any,
  );
  store.workspace = { id: 'ws-pm', revision: 1 };
  render('p-masked');
  expect(host.textContent).not.toContain('× 0');
  expect(host.textContent).not.toContain('结算与付款概览');

  // Open SettlementSubmitDialog -> reversed receipt must NOT trigger 拒收与退换 banner
  await click(getByRole(host, 'button', { name: '提交结算' }));
  const stDlg = getByRole(document.body, 'dialog', { name: '提交结算' });
  expect(stDlg.textContent).not.toContain('拒收与退换');
});

it('W5-C: adds 前往应付结算 shortcut on fully delivered purchase status banner when payables access is allowed', async () => {
  store.state!.fulfillment.purchases.push(
    purchase('p-done-pay', approved({
      quantity: 100,
      received: 100,
      offlineSend: { at: '2026-10-04T00:00:00Z', actor: '经办人', evidence: 'ok', fileIds: [], revision: 1 },
      supplierConfirmation: { at: '2026-10-05T00:00:00Z', actor: '经办人', evidence: 'ok', confirmedDue: '2026-10-30', fileIds: [], revision: 1 },
    })),
  );
  store.workspace = { id: 'ws-done', revision: 1 };
  render('p-done-pay');
  const detail = host.querySelector('[data-purchase-detail="p-done-pay"]') as HTMLElement;
  go.mockClear();
  await click(getByRole(detail, 'button', { name: '前往应付结算' }));
  expect(go).toHaveBeenCalledWith('payment-vouchers', undefined, { section: 'payables' });
});
