// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {fireEvent,getAllByRole,getByRole,queryByRole} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {createMistState,type MistState} from '../../../../../server/src/shared/mistWorkspace';
import {prepareGeneratedSnapshot} from '../../../../../server/src/shared/mistDocumentGeneration';
import {generatedDocFingerprint} from '../../../../../server/src/shared/mistGeneratedDocument';
import type {FulfillmentShipment,FulfillmentDocument} from '../../../../../server/src/shared/mistFulfillment';
import {Nav} from '../../nav';
const store=vi.hoisted(()=>({state:null as MistState|null,workspace:{id:'w',revision:0,shipmentStockOptions: [] as Array<{id:string;lineId:string;productionId?:string;name:string;location:string;available:number}>,shipmentReleaseGates:undefined as Record<string,{held:boolean;unusedAuthorized:boolean}>|undefined},loading:false,error:'',saving:false,pending:null,run:vi.fn(),refresh:vi.fn(),uploadFile:vi.fn(),downloadFile:vi.fn(),readFile:vi.fn()}));
const session=vi.hoisted(()=>({id:'biz',denied:new Set<string>()}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>store}));
vi.mock('../../runtime/auth', () => { const useMistSession = ()=>({user:{id:session.id,displayName:'经办人'},sessionKey:'s',hasPermission:(p:string)=>!session.denied.has(p),canAccessView:()=>true}); return { useMistSession, useOptionalMistSession: useMistSession }; });
import {MistPresentedErrorContext} from '../../runtime/errorPresentation';
import {PageNavigationGuardContext,usePageNavigationController} from '../../../../../components/mist/pageNavigation';
import { ShipmentsPage, groupShipmentLines, shipmentStage } from './ShipmentsPage';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../../services/interfaceLanguage';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLElement,root:Root;let presentedError:string|undefined;const go=vi.fn();
function render(id?:string,detail:'full'|'list'='full'){act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'shipments',id,...(id&&detail==='full'?{detail:'full' as const}:{})},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><MistPresentedErrorContext.Provider value={presentedError}><ShipmentsPage/></MistPresentedErrorContext.Provider></Nav.Provider></ToastProvider></MistRoot>));}
async function click(node:HTMLElement){await act(async()=>node.click());}
it('hands a new shipment request focus to its source without taking focus back during refresh',async()=>{
 render();await click(getAllByRole(host,'button',{name:'新建出运'})[0]);
 const source=getByRole(host,'combobox',{name:'来源条目 1'});expect(document.activeElement).toBe(source);
 const quantity=host.querySelector('input[type="number"]') as HTMLInputElement;quantity.focus();typeInto(quantity,'8');render();
 expect(document.activeElement).toBe(quantity);expect(quantity.value).toBe('8');expect(store.run).not.toHaveBeenCalled();
});
function typeInto(input:HTMLInputElement|HTMLTextAreaElement,value:string){act(()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});}
const shipment=(id:string,patch:Partial<FulfillmentShipment>={}):FulfillmentShipment=>({id,code:id.toUpperCase(),customerId:'c',customer:'Cedar',domain:'garment',consignee:'Cedar DC',mode:'sea',portOfLoading:'上海',portOfDischarge:'Felixstowe',incoterm:'FOB',plannedDate:'2099-01-01',booking:'',lines:[{orderId:'o',lineId:'l',productionId:'p',quantity:10,factoryConfirmedAt:'2026-10-09'}],note:'',fileIds:[],state:'preparing',requestedBy:'经办人',requesterId:'biz',createdAt:'2026-10-08T08:00:00Z',...patch});
const doc=(id:string,shipmentId:string,type:FulfillmentDocument['type'],status:FulfillmentDocument['status']='issued'):FulfillmentDocument=>({id,shipmentId,orderId:type==='CI'?'o':'',type,number:type+'-'+id,version:1,title:type,dueDate:'',content:'',fileIds:[],status,createdAt:'2026-10-10T08:00:00Z',actor:'后勤'});
const pack=(shipmentId:string,quantity:number)=>({id:shipmentId+quantity,shipmentId,lineId:'l',productionId:'p',carton:'1',quantity,netWeight:9,grossWeight:10,volume:0.1,note:''});
const customs=(shipmentId:string,status:'draft'|'submitted'|'cleared')=>({id:'cus-'+shipmentId,shipmentId,code:'CUS-'+shipmentId,status,declarationNo:'D1',broker:'报关行',hsCode:'6202',origin:'CN',tradeMode:'一般贸易',declaredAt:'2026-10-13',clearedAt:'',evidence:'',fileIds:[],note:''});
beforeEach(()=>{sessionStorage.clear();store.workspace.revision=0;store.workspace.shipmentReleaseGates=undefined;store.workspace.shipmentStockOptions=[];presentedError=undefined;store.error='';session.id='biz';session.denied=new Set();const s=createMistState({id:()=>crypto.randomUUID(),now:'2026-10-13T10:00:00Z',actorName:'经办人'},'empty');
  s.orders.push({id:'o',code:'SO-1',type:'garment',customerId:'c',customer:'Cedar',currency:'USD',amount:100,governance:{contract:{preShipmentPercent:0}}} as any);s.orderLines.push({id:'l',orderId:'o',name:'大衣',style:'COAT-1',img:'coat',qty:10,unit:'件',price:10,made:10,qc:10});
  store.state=s;store.run.mockReset();store.run.mockResolvedValue({result:{}});go.mockReset();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();store.loading=false;});

it('opens the saved arrival and POD basis and only the current batch’s authorised original',async()=>{
 const s=store.state!;
 const arrivedAt='2026-10-14T09:00:00Z',signedAt='2026-10-14T12:00:00Z';
 s.fulfillment.shipments.push(
  shipment('first',{state:'departed',arrival:{at:arrivedAt,evidence:'首批实际到港通知',actor:'后勤'},delivered:{at:signedAt,receiver:'收货组',evidence:'首批签收回执 A1',actor:'后勤',fileIds:['first-pod']}}),
  shipment('second',{state:'departed',delivered:{at:signedAt,receiver:'收货组',evidence:'尾批签收回执 B1',actor:'后勤',fileIds:['second-pod']}}),
 );
 s.files.push({id:'first-pod',name:'首批签收原件.pdf',size:10,mimeType:'application/pdf',createdAt:signedAt,storageKey:'w/first-pod'});
 render('first');
 await click(getByRole(host,'button',{name:'到港依据',exact:true}));
 await click(getByRole(host,'button',{name:'签收依据',exact:true}));
 expect(host.textContent).toContain('首批实际到港通知');
 expect(host.textContent).toContain('首批签收回执 A1');
 expect(getByRole(host,'button',{name:'首批签收原件.pdf',exact:true})).toBeTruthy();
 expect(host.textContent).not.toContain('尾批签收回执 B1');
 render('second');
 expect(queryByRole(host,'button',{name:'到港依据',exact:true})).toBeNull();
 const details=getByRole(host,'button',{name:'签收依据',exact:true});
 if(details.getAttribute('aria-expanded')!=='true')await click(details);
 expect(host.textContent).toContain('尾批签收回执 B1');
 expect(host.textContent).toContain('1份附件不可读');
 expect(queryByRole(host,'button',{name:'首批签收原件.pdf',exact:true})).toBeNull();
 expect(store.run).not.toHaveBeenCalled();
});

it('removes only the held branch from new shipment sources and blocks an already selected draft',async()=>{
 const state=store.state!;
 for(const id of ['first','second'])state.productions.push({id,code:id,orderId:'o',lineId:'l',order:'SO-1',name:'大衣',factory:'工厂',qty:10,due:'2026-11-01',pct:0,img:'coat',col:'cut'});
 render();await click(getAllByRole(host,'button',{name:'新建出运'})[0]);
 const select=getByRole(host,'combobox',{name:'来源条目 1'}) as HTMLSelectElement;
 act(()=>{select.value='production:first';select.dispatchEvent(new Event('change',{bubbles:true}));});
 state.fulfillment.productionFacts.push({productionId:'first',sizes:[],revision:1,hold:{actor:'业务员',at:'2026-10-13T10:00:00Z',category:'other',reason:'核对版本'}});
 store.state={...state};
 render();
 expect([...select.options].map(option=>option.value)).toEqual(['','production:second']);
 await click(getByRole(host,'button',{name:'下一步'}));expect(host.textContent).toContain('生产分支已暂停');expect(store.run).not.toHaveBeenCalled();
 delete state.fulfillment.productionFacts[0].hold;store.state={...state};render();expect([...select.options].map(option=>option.value)).toContain('production:first');
});

it.each([true,false])('distinguishes unread shipment data from an empty company (loading %s)',loading=>{
 store.state=null;store.loading=loading;store.error=loading?'':'本次读取暂时不可用';presentedError=store.error||undefined;render();
 expect(host.textContent).toContain(loading?'正在读取出运资料':'出运资料未读取');
 expect(host.textContent).not.toContain('还没有成衣出运');expect(host.querySelector('.mist-pipeline')).toBeNull();
 expect(queryByRole(host,'tab',{name:/成衣业务/})).toBeNull();
 expect((getByRole(host,'button',{name:'新建出运'}) as HTMLButtonElement).disabled).toBe(true);
 expect((getByRole(host,'button',{name:'核对合同收货条款'}) as HTMLButtonElement).disabled).toBe(true);
 expect((getByRole(host,'button',{name:'导出'}) as HTMLButtonElement).disabled).toBe(true);
 expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);expect(store.run).not.toHaveBeenCalled();
});

it('keeps a genuine empty company available for a new shipment',()=>{
 render();expect(host.textContent).toContain('还没有成衣出运');expect(host.querySelector('.mist-pipeline')).not.toBeNull();
 expect(getAllByRole(host,'button',{name:'新建出运'}).every(b=>!(b as HTMLButtonElement).disabled)).toBe(true);
 expect((getByRole(host,'button',{name:'核对合同收货条款'}) as HTMLButtonElement).disabled).toBe(false);
});

it('keeps the mobile arrival editor parent until close when the viewport widens',async()=>{
 const previous=window.matchMedia,listeners=new Set<()=>void>(),media={matches:true,addEventListener:(_type:string,fn:()=>void)=>listeners.add(fn),removeEventListener:(_type:string,fn:()=>void)=>listeners.delete(fn)};
 Object.defineProperty(window,'matchMedia',{configurable:true,writable:true,value:()=>media});
 try{
  store.state!.fulfillment.shipments.push(shipment('arrival-layer',{state:'departed',departedAt:'2026-10-12T08:00:00Z'}));render('arrival-layer','list');
  await click(getByRole(document.body,'button',{name:'登记到港',exact:true}));
  typeInto(getByRole(document.body,'textbox',{name:'到港依据'}) as HTMLTextAreaElement,'待核对到港通知');
  act(()=>{media.matches=false;listeners.forEach(fn=>fn());});
  expect(getAllByRole(document.body,'dialog')).toHaveLength(2);
  expect((getByRole(document.body,'textbox',{name:'到港依据'}) as HTMLTextAreaElement).value).toBe('待核对到港通知');
  await click(getByRole(getByRole(document.body,'dialog',{name:'登记到港'}),'button',{name:'取消',exact:true}));
  await click(getByRole(getByRole(document.body,'dialog',{name:'离开此页面？'}),'button',{name:'放弃更改离开',exact:true}));
  expect(document.activeElement).toBe(host.querySelector('.mist-preview'));expect(store.run).not.toHaveBeenCalled();
 }finally{Object.defineProperty(window,'matchMedia',{configurable:true,writable:true,value:previous});}
});

it('retains contract terms and prevents a command if their workspace becomes unread',async()=>{
 render();await click(getByRole(host,'button',{name:'核对合同收货条款'}));
 act(()=>fireEvent.change(getByRole(host,'combobox',{name:'来源订单'}),{target:{value:'o'}}));
 act(()=>fireEvent.change(getByRole(host,'combobox',{name:'分批条款'}),{target:{value:'line'}}));
 typeInto(getByRole(host,'textbox',{name:'合同收货方'}) as HTMLInputElement,'Cedar DC');
 typeInto(getByRole(host,'textbox',{name:'合同 / 信用证依据'}) as HTMLTextAreaElement,'已签客户合同');
 await click(getByRole(host,'button',{name:'下一步'}));
 store.state=null;render();await click(getByRole(host,'button',{name:'确认保存'}));
 expect(store.run).not.toHaveBeenCalled();expect(host.textContent).toContain('出运资料未读取');
 await click(getByRole(host,'button',{name:'上一步'}));expect((getByRole(host,'textbox',{name:'合同 / 信用证依据'}) as HTMLTextAreaElement).value).toBe('已签客户合同');
});

async function requestEditorDraft(){
 const state=store.state!;
 state.fulfillment.shippingTerms.push({orderId:'o',consignee:'Cedar DC',partialAllowed:true,mode:'sea',confirmedAt:'2026-10-12',evidence:'已签合同'});
 state.productions.push({id:'p',code:'PR-1',orderId:'o',lineId:'l',order:'SO-1',name:'大衣',factory:'工厂',qty:10,due:'2026-11-01',pct:100,img:'coat',col:'done'});
 state.fulfillment.shipments.push(shipment('request-conflict'));render('request-conflict');
 await click(getByRole(host,'button',{name:'编辑出运请求'}));await click(getByRole(host,'button',{name:'下一步'}));
 typeInto(getByRole(host,'textbox',{name:'后勤要求'}) as HTMLTextAreaElement,'本次尚未提交的包装要求');
 await click(getByRole(host,'button',{name:'下一步'}));
 return state;
}
it('keeps a contract terms draft from replacing terms recorded after it opened',async()=>{
 render();await click(getByRole(host,'button',{name:'核对合同收货条款'}));
 act(()=>fireEvent.change(getByRole(host,'combobox',{name:'来源订单'}),{target:{value:'o'}}));
 act(()=>fireEvent.change(getByRole(host,'combobox',{name:'分批条款'}),{target:{value:'line'}}));
 typeInto(getByRole(host,'textbox',{name:'合同收货方'}) as HTMLInputElement,'Cedar DC');
 typeInto(getByRole(host,'textbox',{name:'合同 / 信用证依据'}) as HTMLTextAreaElement,'本次待提交的合同核对');
 await click(getByRole(host,'button',{name:'下一步'}));
 store.state=structuredClone(store.state!);store.state.fulfillment.shippingTerms.push({orderId:'o',consignee:'Cedar New DC',partialAllowed:true,mode:'air',confirmedAt:'2026-10-12',evidence:'另一岗位已核对条款'});render();
 await click(getByRole(host,'button',{name:'确认保存'}));
 expect(store.run).not.toHaveBeenCalled();expect(host.textContent).toContain('合同来源已更新，请重新打开后核对');
 await click(getByRole(host,'button',{name:'上一步'}));expect((getByRole(host,'textbox',{name:'合同 / 信用证依据'}) as HTMLTextAreaElement).value).toBe('本次待提交的合同核对');
});
it('allows checked contract terms after unrelated synchronization with the checked revision',async()=>{
 render();await click(getByRole(host,'button',{name:'核对合同收货条款'}));
 act(()=>fireEvent.change(getByRole(host,'combobox',{name:'来源订单'}),{target:{value:'o'}}));
 act(()=>fireEvent.change(getByRole(host,'combobox',{name:'分批条款'}),{target:{value:'line'}}));
 typeInto(getByRole(host,'textbox',{name:'合同收货方'}) as HTMLInputElement,'Cedar DC');
 typeInto(getByRole(host,'textbox',{name:'合同 / 信用证依据'}) as HTMLTextAreaElement,'已签合同逐项核对');
 await click(getByRole(host,'button',{name:'下一步'}));
 store.state=structuredClone(store.state!);store.state.settings.profileName='新的公司简称';store.workspace.revision=9;render();
 await click(getByRole(host,'button',{name:'确认保存'}));
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.shipments.sourceTerms',payload:expect.objectContaining({orderId:'o',evidence:'已签合同逐项核对'})}),{expectedRevision:9});
});
it.each(['request','terms','branch'] as const)('preserves a shipment request draft when synchronization changes its %s',async source=>{
 const state=await requestEditorDraft();store.state=structuredClone(state);
 if(source==='request')store.state.fulfillment.shipments[0].portOfDischarge='Hamburg';
 else if(source==='terms')store.state.fulfillment.shippingTerms[0].mode='air';
 else store.state.productions[0].qty=11;
 render('request-conflict');
 await click(getByRole(host,'button',{name:'保存出运请求'}));
 expect(store.run).not.toHaveBeenCalled();expect(host.textContent).toContain('出运来源已更新，请重新打开后核对');
 await click(getByRole(host,'button',{name:'上一步'}));expect((getByRole(host,'textbox',{name:'后勤要求'}) as HTMLTextAreaElement).value).toBe('本次尚未提交的包装要求');
});

it('saves a checked shipment request after unrelated synchronization with that exact revision',async()=>{
 const state=await requestEditorDraft();store.state=structuredClone(state);store.state.settings.profileName='新的公司简称';store.workspace.revision=7;render('request-conflict');
 await click(getByRole(host,'button',{name:'保存出运请求'}));
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.shipments.save',payload:expect.objectContaining({id:'request-conflict',note:'本次尚未提交的包装要求'})}),{expectedRevision:7});
});

it('shows actual air departure states without sea-only labels or a duplicate instruction banner',()=>{
 const s=shipment('air',{mode:'air',state:'ready',documentsSentAt:'2026-10-13T08:00:00Z'});store.state!.fulfillment.shipments.push(s);render('air');expect(host.textContent).toContain('待起飞');expect(host.textContent).not.toContain('等待离港');expect(host.textContent).not.toContain('业务已对客发送；出口清关完成后才能登记实际离港。');s.state='departed';s.departedAt='2026-10-13T09:00:00Z';store.state={...store.state!};render('air');expect(host.textContent).toContain('已起飞');expect(host.textContent).not.toContain('已离港');
});

it('uses neutral package labels for fabric while keeping carton labels for garments', async () => {
 const f=store.state!.fulfillment;
 f.shipments.push(shipment('fabric',{domain:'fabric',booking:'BK-F'}),shipment('garment',{booking:'BK-G'}));
 f.packing.push(pack('fabric',10),pack('garment',10));
 render('fabric');
 expect(host.textContent).toContain('包件数');
 expect(host.textContent).toContain('1 件');
 expect(host.textContent).not.toContain('箱数');
 await click(getByRole(host,'button',{name:'分配装箱'}));
 expect(getByRole(host,'textbox',{name:'包件号'})).toBeTruthy();
 render('garment');
 expect(host.textContent).toContain('箱数');
 expect(host.textContent).toContain('1 箱');
});

it('shows the actual unit on each mixed-unit packing input and follows source changes without converting quantities',async()=>{
 const s=store.state!,f=s.fulfillment;s.orders[0].type='fabric';Object.assign(s.orderLines[0],{unit:'米',qty:130.5});
 s.orderLines.push({...s.orderLines[0],id:'yards',name:'塔丝隆',unit:'码',qty:110});
 f.shipments.push(shipment('mixed-units',{domain:'fabric',lines:[{orderId:'o',lineId:'l',productionId:'p',quantity:130.5,factoryConfirmedAt:'2026-10-09'},{orderId:'o',lineId:'yards',productionId:'py',quantity:110,factoryConfirmedAt:'2026-10-09'}]}));
 render('mixed-units');await click(getByRole(host,'button',{name:'分配装箱'}));
 const metres=getByRole(host,'spinbutton',{name:'装箱数量（米）'}) as HTMLInputElement,yards=getByRole(host,'spinbutton',{name:'装箱数量（码）'}) as HTMLInputElement;
 expect(metres.value).toBe('130.5');expect(yards.value).toBe('110');
 expect(metres.closest('.mist-input')?.querySelector('.mist-input-suffix')?.textContent).toBe('米');
 expect(yards.closest('.mist-input')?.querySelector('.mist-input-suffix')?.textContent).toBe('码');
 const source=getAllByRole(host,'combobox',{name:'装箱来源条目'})[0];
 act(()=>fireEvent.change(source,{target:{value:'yards::py'}}));
 expect(getAllByRole(host,'spinbutton',{name:'装箱数量（码）'})).toHaveLength(2);
 expect((getAllByRole(host,'spinbutton',{name:'装箱数量（码）'})[0] as HTMLInputElement).value).toBe('130.5');
 act(()=>fireEvent.change(source,{target:{value:'l::p'}}));
 await click(getByRole(host,'button',{name:'保存装箱分配'}));
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.shipments.pack',payload:expect.objectContaining({lines:expect.arrayContaining([expect.objectContaining({lineId:'l',quantity:130.5}),expect.objectContaining({lineId:'yards',quantity:110})])})}),{expectedRevision:0});
});

it('supplements signed fabric package colours without permitting physical edits',async()=>{
 const st=store.state!,f=st.fulfillment;st.orders[0].type='fabric';Object.assign(st.orderLines[0],{unit:'米',breakdown:{kind:'fabric',composition:'棉',width:150,weight:141,rows:[{color:'本白',quantity:5},{color:'藏蓝',quantity:5}]}});
 f.shipments.push(shipment('fab',{domain:'fabric',booking:'BK',packingDetailVersion:2}));f.packing.push({...pack('fab',5),id:'p1',carton:'R1'},{...pack('fab',5),id:'p2',carton:'R2'});f.documents.push(doc('pl','fab','PL'));
 render('fab');expect(host.textContent).toContain('请先核对每件面料的颜色');expect(host.textContent).toContain('装箱明细待核对');expect(host.textContent).not.toContain('装箱与计划不符');await click(getByRole(host,'button',{name:'补充颜色明细'}));
 expect((getAllByRole(host,'textbox',{name:'包件号'})[0] as HTMLInputElement).disabled).toBe(true);
 const white=getByRole(host,'combobox',{name:'颜色 · R1'}) as HTMLSelectElement,navy=getByRole(host,'combobox',{name:'颜色 · R2'}) as HTMLSelectElement;
 act(()=>{fireEvent.change(white,{target:{value:'本白'}});fireEvent.change(navy,{target:{value:'藏蓝'}});});
 typeInto(getByRole(host,'textbox',{name:'原单核对依据'}) as HTMLTextAreaElement,'按已签装箱单逐件核对');
 await click(getByRole(host,'button',{name:'补充颜色明细'}));
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.shipments.pack',payload:expect.objectContaining({id:'fab',packingColorVersion:1,supplementEvidence:'按已签装箱单逐件核对',lines:expect.arrayContaining([expect.objectContaining({carton:'R1',fabricColor:'本白'}),expect.objectContaining({carton:'R2',fabricColor:'藏蓝'})])})}),{expectedRevision:0});
});

it('preserves a transport draft and blocks saving after live synchronization changes its source',async()=>{
 const f=store.state!.fulfillment;f.shipments.push(shipment('transport-conflict',{booking:'BK'}));render('transport-conflict');
 await click(getByRole(host,'button',{name:'更新运输安排'}));
 const note=getByRole(document.body,'textbox',{name:'运输安排说明'}) as HTMLTextAreaElement;typeInto(note,'尚未提交的说明');
 store.state=structuredClone(store.state!);store.state!.fulfillment.shipments[0].note='另一岗位已核实的说明';render('transport-conflict');
 await click(getByRole(document.body,'button',{name:'保存',exact:true}));
 expect(store.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('运输安排已更新，请重新打开后核对');
 expect((getByRole(document.body,'textbox',{name:'运输安排说明'}) as HTMLTextAreaElement).value).toBe('尚未提交的说明');
});

it('allows transport edits when synchronization only changes unrelated data',async()=>{
 store.state!.fulfillment.shipments.push(shipment('transport-unchanged',{booking:'BK'}));render('transport-unchanged');
 await click(getByRole(host,'button',{name:'更新运输安排'}));typeInto(getByRole(document.body,'textbox',{name:'运输安排说明'}) as HTMLTextAreaElement,'本票核实说明');
 store.state=structuredClone(store.state!);store.workspace.revision=1;store.state!.settings.profileName='新的公司简称';render('transport-unchanged');
 await click(getByRole(document.body,'button',{name:'保存',exact:true}));
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.shipments.updateTransport',payload:expect.objectContaining({note:'本票核实说明'})}),{expectedRevision:1});
});

it('shows flight and cargo-cutoff fields for a new air arrangement without empty sea-only inputs',async()=>{
 store.state!.fulfillment.shipments.push(shipment('air-fields',{mode:'air'}));render('air-fields');
 await click(getByRole(host,'button',{name:'更新运输安排'}));
 expect(getByRole(document.body,'textbox',{name:'航班号'})).toBeTruthy();
 expect(getByRole(document.body,'textbox',{name:'截货时间'})).toBeTruthy();
 expect(queryByRole(document.body,'textbox',{name:'航次'})).toBeNull();
 expect(queryByRole(document.body,'textbox',{name:/柜型 柜号/})).toBeNull();
 typeInto(getByRole(document.body,'textbox',{name:'货代'}) as HTMLInputElement,'远川国际物流');
 await click(getByRole(document.body,'button',{name:'保存',exact:true}));
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.shipments.updateTransport',payload:expect.objectContaining({transport:expect.objectContaining({forwarder:'远川国际物流',voyage:'',containers:[]})})}),{expectedRevision:0});
});

it('keeps sea voyage and container entry while omitting its repeated teaching hint',async()=>{
 store.state!.fulfillment.shipments.push(shipment('sea-fields'));render('sea-fields');
 await click(getByRole(host,'button',{name:'更新运输安排'}));
 expect(getByRole(document.body,'textbox',{name:'航次'})).toBeTruthy();
 expect(getByRole(document.body,'textbox',{name:'柜型 柜号 封条号（每柜一行）'})).toBeTruthy();
 expect(document.body.textContent).not.toContain('如 40HQ CBHU1234567 SL001');
});

it('keeps nonempty historical voyage and container records editable on an air shipment',async()=>{
 const transport={vessel:'OLD-FLIGHT',voyage:'OLD-LEG',containers:[{type:'LD3',number:'ULD-1',seal:'S1'}]};
 store.state!.fulfillment.shipments.push(shipment('air-records',{mode:'air',transport}));render('air-records');
 await click(getByRole(host,'button',{name:'更新运输安排'}));
 expect((getByRole(document.body,'textbox',{name:'航次（已有记录）'}) as HTMLInputElement).value).toBe('OLD-LEG');
 expect((getByRole(document.body,'textbox',{name:'容器资料（已有记录，每柜一行）'}) as HTMLTextAreaElement).value).toBe('LD3 ULD-1 S1');
 typeInto(getByRole(document.body,'textbox',{name:'运输安排说明'}) as HTMLTextAreaElement,'核对当前运输说明');
 await click(getByRole(document.body,'button',{name:'保存',exact:true}));
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({payload:expect.objectContaining({transport:expect.objectContaining(transport)})}),{expectedRevision:0});
});

it('shows why the requester cannot cancel a booked shipment with issued documents',()=>{
  const f=store.state!.fulfillment;f.shipments.push(shipment('k',{booking:'BK-9',requesterId:'biz'}));f.documents.push(doc('ci','k','CI'));
  render('k');
  const detail=host.querySelector('[data-shipment-detail="k"]') as HTMLElement;
  expect((getByRole(detail,'button',{name:'取消请求'}) as HTMLButtonElement).disabled).toBe(true);
  expect(detail.textContent).toContain('取消请求：已有订舱号 BK-9');
  expect(detail.textContent).toContain('已有已出具的 CI / PL 等单据，请先作废');
});

it('derives the logistics stage only from recorded packing, booking, documents, dispatch and departure',()=>{
  const f=store.state!.fulfillment;
  f.shipments.push(shipment('a'),shipment('b',{booking:'BK'}),shipment('c',{state:'ready'}),shipment('d',{state:'ready',documentsSentAt:'2026-10-12T08:00:00Z'}),shipment('e',{state:'departed',departedAt:'2026-10-13T08:00:00Z'}),shipment('f',{state:'cancelled'}),shipment('g'));
  f.packing.push(pack('g',4));
  expect(f.shipments.map(s=>shipmentStage(store.state!,s))).toEqual(['intake','logistics','business','departure','departed','cancelled','logistics']);
  render();
  const pipeline=getByRole(host,'button',{name:/进行中与已出运/});expect(pipeline.textContent).toContain('6');
  expect(getByRole(host,'button',{name:/已取消/}).textContent).toContain('1');
  const rows=getAllByRole(getByRole(host,'table',{name:'出运列表'}),'row').slice(1);
  expect(rows[0].textContent).toContain('G');expect(rows[0].textContent).toContain('装箱与计划不符');
  expect(getByRole(host,'table',{name:'出运列表'}).textContent).not.toContain('已取消');
});

it('keeps fabric and garment shipments apart and filters to my own requests',async()=>{
  store.state!.fulfillment.shipments.push(shipment('mine'),shipment('other',{requesterId:'someone',requestedBy:'别人'}),shipment('fab',{domain:'fabric',code:'FAB-1'}));
  render();
  expect(getByRole(host,'tab',{name:/成衣业务\s*2/})).toBeTruthy();
  const table=()=>getByRole(host,'table',{name:'出运列表'});
  expect(table().textContent).not.toContain('FAB-1');
  await click(getByRole(host,'button',{name:/筛选/}));await click(getByRole(document.body,'menuitemradio',{name:'我发起的'}));
  expect(table().textContent).toContain('MINE');expect(table().textContent).not.toContain('OTHER');
  await click(getByRole(host,'tab',{name:/面料业务\s*1/}));
  expect(table().textContent).toContain('FAB-1');
});

it('shows why documents cannot be marked ready and disables request edits with reason once logistics has packed',()=>{
  const f=store.state!.fulfillment;f.shipments.push(shipment('s',{booking:'BK-1'}));f.packing.push(pack('s',10));f.documents.push(doc('pl','s','PL'),doc('ci','s','CI','draft'));
  render('s');
  const detail=host.querySelector('[data-shipment-detail="s"]') as HTMLElement;
  expect(detail.textContent).toContain('物流处理中');
  expect((getByRole(detail,'button',{name:'完成单证准备'}) as HTMLButtonElement).disabled).toBe(true);
  expect(detail.textContent).toContain('完成单证准备：请按原订单分别签发 CI');
  expect((getByRole(detail,'button',{name:'分配装箱'}) as HTMLButtonElement).disabled).toBe(true);
  expect(detail.textContent).toContain('分配装箱：已有有效 CI 或装箱单');
  expect((getByRole(detail,'button',{name:'编辑出运请求'}) as HTMLButtonElement).disabled).toBe(true);
  expect(detail.textContent).toContain('编辑出运请求：已有装箱、有效单据或申报记录，不能再改请求');
  expect(queryByRole(detail,'button',{name:'退回业务确认差异'})).toBeNull();
  expect(getByRole(detail,'table',{name:'S 来源范围'}).textContent).toContain('10 / 10 件');
});

it('gates departure on customer dispatch and export clearance, then records ATD in a dialog over the full detail page',async()=>{
  const f=store.state!.fulfillment;f.shipments.push(shipment('s',{state:'ready',booking:'BK',documentsSentAt:'2026-10-12T08:00:00Z'}));f.customs.push(customs('s','submitted'));
  render('s');
  let detail=host.querySelector('[data-shipment-detail="s"]') as HTMLElement;
  expect((getByRole(detail,'button',{name:'登记实际离港'}) as HTMLButtonElement).disabled).toBe(true);
  expect(detail.textContent).toContain('登记实际离港：出口清关尚未完成');
  f.customs[0].status='cleared';store.state={...store.state!};render('s');
  detail=host.querySelector('[data-shipment-detail="s"]') as HTMLElement;
  await click(getByRole(detail,'button',{name:'登记实际离港'}));
  const dialog=getByRole(document.body,'dialog');expect(host.querySelector('[data-list-detail-page]')).toBeTruthy();
  typeInto(getByRole(dialog,'textbox',{name:'实际离港 / 起飞依据'}) as HTMLTextAreaElement,'船公司离港通知');
  await click(getByRole(dialog,'button',{name:'登记离港'}));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.shipments.depart',payload:expect.objectContaining({id:'s',evidence:'船公司离港通知'})}),{expectedRevision:0});
});

it('lets a business-only user record the customer dispatch without logistics actions',async()=>{
  session.denied.add('shipments:write');
  store.state!.fulfillment.shipments.push(shipment('s',{state:'ready',booking:'BK'}));
  render('s');
  const detail=host.querySelector('[data-shipment-detail="s"]') as HTMLElement;
  expect(detail.textContent).toContain('资料已回业务');
  expect(queryByRole(detail,'button',{name:'分配装箱'})).toBeNull();
  expect(queryByRole(detail,'button',{name:'登记实际离港'})).toBeNull();
  await click(getByRole(detail,'button',{name:'登记已向客户发送CI/PL'}));
  await click(getByRole(getByRole(document.body,'dialog'),'button',{name:'登记发送'}));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.shipments.sent',payload:expect.objectContaining({id:'s'})}),{expectedRevision:0});
});

it('BB-ORD-6 warns before saving a shipment above the over-ship cap and offers an over-ship request; short shipments are only a hint',async()=>{
  const s=store.state!;s.orderLines[0].qty=1000;(s.orders[0] as any).governance={status:'approved',contract:{overPercent:3,shortPercent:3,incoterm:'FOB'}};
  s.productions.push({id:'p',code:'PR-1',orderId:'o',lineId:'l',order:'SO-1',name:'大衣',factory:'工厂',qty:1050,due:'2026-11-01',pct:100,img:'coat',col:'done'});
  s.fulfillment.shippingTerms.push({orderId:'o',consignee:'Cedar DC',partialAllowed:true,mode:'sea',confirmedAt:'2026-10-12',evidence:'合同'} as any);
  s.fulfillment.shipments.push(shipment('a',{lines:[{orderId:'o',lineId:'l',productionId:'p',quantity:1000,factoryConfirmedAt:'2026-10-09'}]}));
  render();await click(getByRole(host,'button',{name:'新建出运'}));
  const select=getByRole(host,'combobox',{name:'来源条目 1'}) as HTMLSelectElement;
  act(()=>{select.value='production:p';select.dispatchEvent(new Event('change',{bubbles:true}));});
  const qty=host.querySelector('input[type="number"]') as HTMLInputElement;typeInto(qty,'50');
  const over=host.querySelector('[data-over-ship="l"]')!;expect(host.textContent).toContain('超出允许溢装，须经理审批');expect(over.textContent).toContain('累计出运 1050');expect(over.textContent).toContain('溢装上限 1030');expect(over.textContent).toContain('超出 20');
  expect(host.querySelector('.mist-banner p p, .mist-banner p div')).toBeNull();
  await click(getByRole(host,'button',{name:'下一步'}));expect(host.textContent).not.toContain('Error:');expect(qty.value).toBe('50');
  const request=getByRole(host,'button',{name:'发起超量出运申请'}) as HTMLButtonElement;expect(request.disabled).toBe(true);
  typeInto(getByRole(host,'textbox',{name:'超量原因 COAT-1'}) as HTMLTextAreaElement,'客户要求多发补损');
  await click(request);
  expect(store.run).toHaveBeenCalledWith({type:'order.governance.requestOverShip',payload:{orderId:'o',lineId:'l',quantity:1050,reason:'客户要求多发补损'}},{expectedRevision:0});
  expect(host.textContent).toContain('已发起超量出运申请');
  await click(getByRole(host,'button',{name:'下一步'}));expect(host.textContent).toContain('请先发起超量出运申请并等待批准');
  s.fulfillment.shipments[0].lines[0].quantity=900;store.state={...s};render();typeInto(qty,'20');
  expect(host.querySelector('[data-over-ship]')).toBeNull();expect(host.querySelector('[data-short-ship="l"]')!.textContent).toContain('低于短装下限 970');expect(host.textContent).toContain('本条目预计短装');
});

it('keeps an uploaded departure original through a failed save and submits its file id on retry',async()=>{
  const f=store.state!.fulfillment;
  f.shipments.push(shipment('s',{state:'ready',booking:'BK',documentsSentAt:'2026-10-12T08:00:00Z'}));f.customs.push(customs('s','cleared'));
  render('s');await click(getByRole(host,'button',{name:'登记实际离港'}));
  const dialog=getByRole(document.body,'dialog');
  typeInto(getByRole(dialog,'textbox',{name:'实际离港 / 起飞依据'}) as HTMLTextAreaElement,'承运人开航确认');
  let completeUpload!:(file:any)=>void;store.uploadFile.mockReset();store.uploadFile.mockImplementation(()=>new Promise(resolve=>{completeUpload=resolve;}));
  const input=dialog.querySelector('input[type="file"]') as HTMLInputElement;
  await act(async()=>fireEvent.change(input,{target:{files:[new File(['proof'],'departure.pdf',{type:'application/pdf'})]}}));
  expect((getByRole(dialog,'button',{name:'登记离港'}) as HTMLButtonElement).disabled).toBe(true);
  const file={id:'departure-proof',name:'departure.pdf',mimeType:'application/pdf',storageKey:'proof',size:5,createdAt:'2026-10-13T00:00:00Z'};
  store.state!.files.push(file);await act(async()=>completeUpload(file));
  store.run.mockRejectedValueOnce(new Error('保存失败，请重试'));
  await click(getByRole(dialog,'button',{name:'登记离港'}));
  expect(dialog.textContent).toContain('保存失败，请重试');expect(dialog.textContent).toContain('departure.pdf');
  expect((getByRole(dialog,'textbox',{name:'实际离港 / 起飞依据'}) as HTMLTextAreaElement).value).toBe('承运人开航确认');
  await click(getByRole(dialog,'button',{name:'登记离港'}));
  expect(store.uploadFile).toHaveBeenCalledTimes(1);
  expect(store.run).toHaveBeenLastCalledWith({type:'fulfillment.shipments.depart',payload:expect.objectContaining({id:'s',evidence:'承运人开航确认',fileIds:['departure-proof']})},{expectedRevision:0});
});

it('allows an L/C shipment without demanding a T/T cash percentage while retaining other departure gates',()=>{
 const state=store.state!,contract=state.orders[0].governance!.contract;contract.paymentMethod='LC';delete contract.preShipmentPercent;
 state.fulfillment.shipments.push(shipment('lc',{state:'ready',documentsSentAt:'2026-10-12T08:00:00Z'}));state.fulfillment.customs.push(customs('lc','cleared'));
 render('lc');expect((getByRole(host,'button',{name:'登记实际离港'}) as HTMLButtonElement).disabled).toBe(false);expect(host.textContent).not.toContain('出运前累计收款比例');
 delete state.fulfillment.shipments[0].documentsSentAt;store.state={...state};render('lc');expect((getByRole(host,'button',{name:'登记实际离港'}) as HTMLButtonElement).disabled).toBe(true);expect(host.textContent).toContain('等待业务登记对客发送 CI / PL');
});

it('shows an unpaid contractual balance and prevents opening departure until the receipt belongs to this order',async()=>{
 const state=store.state!,f=state.fulfillment;state.orders[0].governance!.contract.preShipmentPercent=100;
 f.shipments.push(shipment('s',{state:'ready',documentsSentAt:'2026-10-12T08:00:00Z'}));f.customs.push(customs('s','cleared'));
 state.receipts.push({id:'r',code:'BR',payer:'Cedar',date:'2026-10-13',ref:'balance',amount:100,remaining:100,currency:'USD',state:'unmatched'});
 render('s');expect((getByRole(host,'button',{name:'登记实际离港'}) as HTMLButtonElement).disabled).toBe(true);expect(host.textContent).toContain('尚差 100.00 USD');expect(store.run).not.toHaveBeenCalled();
 state.orderFunding.assignments.push({id:'fund',receiptId:'r',customerId:'c',orderId:'o',amount:100,currency:'USD',state:'active',note:'合同收款',createdAt:'',updatedAt:'',actor:'财务',history:[]});store.state={...state};render('s');
 expect((getByRole(host,'button',{name:'登记实际离港'}) as HTMLButtonElement).disabled).toBe(false);
});


it('keeps departure evidence out of the status banner and makes the original record available on demand',async()=>{const evidence='Carrier reference and complete departure evidence retained';store.state!.fulfillment.shipments.push(shipment('short-status',{state:'departed',departedAt:'2026-10-13T08:00:00Z',departureEvidence:evidence}));render('short-status');const detail=host.querySelector('[data-shipment-detail="short-status"]') as HTMLElement;expect(detail.textContent).toContain('已离港');expect(detail.textContent).not.toContain(evidence);await click(getByRole(detail,'button',{name:'离港依据'}));expect(detail.textContent).toContain(evidence);});

it('keeps standalone packing failures but suppresses the same error already shown by the app',async()=>{
 store.state!.fulfillment.shipments.push(shipment('packing-feedback'));render('packing-feedback');await click(getByRole(host,'button',{name:'分配装箱'}));
 store.run.mockRejectedValueOnce(new Error('逐条目装箱数量必须等于本次计划数量'));await click(getByRole(host,'button',{name:'保存装箱分配'}));expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
 presentedError='另一个错误';render('packing-feedback');expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
 presentedError='逐条目装箱数量必须等于本次计划数量';render('packing-feedback');expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);expect((getByRole(host,'spinbutton',{name:/^装箱数量/}) as HTMLInputElement).value).toBe('10');expect(getByRole(host,'button',{name:'保存装箱分配'}).hasAttribute('disabled')).toBe(false);
});

it.each([
 {name:'only external originals',orders:['o'],pl:false,invoices:[],done:false,note:'未签发'},
 {name:'only PL',orders:['o'],pl:true,invoices:[],done:false,note:'部分签发'},
 {name:'only CI',orders:['o'],pl:false,invoices:['o'],done:false,note:'部分签发'},
 {name:'one complete order',orders:['o'],pl:true,invoices:['o'],done:true,note:'已签发'},
 {name:'one invoice missing from a combined shipment',orders:['o','o2'],pl:true,invoices:['o'],done:false,note:'部分签发'},
 {name:'all combined order invoices',orders:['o','o2'],pl:true,invoices:['o','o2'],done:true,note:'已签发'},
])('shows the CI/PL stage from the required trade documents: $name',scenario=>{
 const state=store.state!,f=state.fulfillment,s=shipment('s');
 if(scenario.orders.length===2){state.orders.push({...state.orders[0],id:'o2',code:'SO-2'});state.orderLines.push({...state.orderLines[0],id:'l2',orderId:'o2'});s.lines.push({...s.lines[0],orderId:'o2',lineId:'l2',productionId:'p2'});}
 f.shipments.push(s);f.documents.push({...doc('factory','s','OTHER'),number:'PK-1'},{...doc('booking','s','OTHER'),number:'BOOK-1'});
 if(scenario.pl)f.documents.push(doc('pl','s','PL'));
 for(const orderId of scenario.invoices)f.documents.push({...doc('ci-'+orderId,'s','CI'),orderId});
 render('s');const checkbox=getByRole(host,'checkbox',{name:'CI / PL 签发'});expect(checkbox.getAttribute('aria-checked')).toBe(String(scenario.done));expect(checkbox.parentElement!.querySelector('small')?.textContent).toBe(scenario.note);
 const documents=getByRole(host,'table',{name:'S 单据'});expect(documents.textContent).toContain('PK-1');expect(documents.textContent).toContain('BOOK-1');
});

it('shows only scoped shipment lines and no full-document actions for a partial shipment',()=>{store.state!.fulfillment.shipments.push(shipment('partial',{hiddenCount:1,lines:[{orderId:'o',lineId:'l',quantity:3}]}));render('partial');const detail=host.querySelector('[data-shipment-detail=partial]') as HTMLElement;expect(detail.textContent).toContain('部分可见');expect(detail.textContent).toContain('另含其他范围业务');expect(detail.textContent).not.toContain('编辑出运请求');expect(detail.textContent).not.toContain('附件');});

it.each(['missing','qc','customer','business','other-shipment','complete'] as const)('shows the exact shipping sample prerequisite before documents-ready: %s',stage=>{
 const state=store.state!,f=state.fulfillment;
 f.shipments.push(shipment('s',{booking:'BK'}));f.packing.push(pack('s',10));f.documents.push(doc('pl','s','PL'),doc('ci','s','CI'));
 state.productions.push({id:'p',orderId:'o',lineId:'l',qty:10,pct:100,col:'qc'} as any);
 if(stage!=='missing'){
  f.samples.push({id:'ss',code:'SHIP-SAMPLE',role:'shipping',shipmentId:stage==='other-shipment'?'other':'s',source:{kind:'orderLine',orderId:'o',lineId:'l',productionId:'p'},size:'M',color:'Blue',form:'样衣',qualityRevision:1} as any);
  f.qcTasks.push({id:'sq',kind:'sample',sampleId:'ss',source:{kind:'orderLine',orderId:'o',lineId:'l',productionId:'p'},state:stage==='qc'?'working':'reported',reportIds:stage==='qc'?[]:['sr'],...(stage==='business'||stage==='complete'?{businessConfirmation:{result:'approved'}}:{}),...(stage==='complete'?{businessContinued:{reportId:'sr'}}:{})} as any);
  if(stage!=='qc')f.qcReports.push({id:'sr',taskId:'sq',result:'pass',scopeRevision:1} as any);
 }
 render('s');const detail=host.querySelector('[data-shipment-detail="s"]') as HTMLElement;
 const button=getByRole(detail,'button',{name:'完成单证准备'}) as HTMLButtonElement;
 expect(button.disabled).toBe(stage!=='complete');
 if(stage!=='complete')expect(detail.textContent).toContain('船样');
 expect(store.run).not.toHaveBeenCalled();
});

it('waits for the supplier handover before allowing departure of completed factory goods',()=>{
 const state=store.state!,s=shipment('handover',{state:'ready',booking:'BK',documentsSentAt:'2026-10-12T08:00:00Z'});
 state.fulfillment.shipments.push(s);state.fulfillment.customs.push(customs(s.id,'cleared'));
 state.productions.push({id:'p',sourcePurchaseId:'po',orderId:'o',lineId:'l',qty:10,pct:100,col:'qc'} as any);
 state.fulfillment.purchases.push({id:'po',code:'PO-HANDOVER',unit:'件',received:4} as any);
 render(s.id);let detail=host.querySelector('[data-shipment-detail="handover"]') as HTMLElement;
 expect((getByRole(detail,'button',{name:'登记实际离港'}) as HTMLButtonElement).disabled).toBe(true);
 expect(detail.textContent).toContain('货物尚未完成交接');
 state.fulfillment.purchases[0].received=10;store.state={...state};render(s.id);detail=host.querySelector('[data-shipment-detail="handover"]') as HTMLElement;
 expect((getByRole(detail,'button',{name:'登记实际离港'}) as HTMLButtonElement).disabled).toBe(false);
 expect(store.run).not.toHaveBeenCalled();
});

it.each([undefined,'conflict-shipment'])('does not duplicate a workspace conflict in shipment list or detail (%s)',id=>{
 store.state!.fulfillment.shipments.push(shipment('conflict-shipment'));store.error='公司已被他人更新，请刷新后重新确认';presentedError=store.error;render(id);
 expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);
 presentedError=undefined;render(id);expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
});

it('records each carton colour and size without inferring the ordered ratio',async()=>{
 const state=store.state!;state.orderLines[0].breakdown={kind:'garment',sizes:['M','L'],rows:[{color:'蓝',quantities:[6,4]}]} as any;
 state.fulfillment.shipments.push(shipment('sku'));
 render('sku');await click(getByRole(host,'button',{name:'分配装箱'}));
 expect((getByRole(host,'button',{name:'保存装箱分配'}) as HTMLButtonElement).disabled).toBe(true);
 await click(getByRole(host,'button',{name:'分色分码 · 1'}));
 const dialog=getByRole(document.body,'dialog',{name:'箱 1 · 分色分码'});
 expect((getByRole(dialog,'spinbutton',{name:'蓝 · M 数量'}) as HTMLInputElement).value).toBe('0');
 typeInto(getByRole(dialog,'spinbutton',{name:'蓝 · M 数量'}) as HTMLInputElement,'6');typeInto(getByRole(dialog,'spinbutton',{name:'蓝 · L 数量'}) as HTMLInputElement,'4');
 await click(getByRole(dialog,'button',{name:'确定'}));await click(getByRole(host,'button',{name:'保存装箱分配'}));
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.shipments.pack',payload:expect.objectContaining({packingDetailVersion:2,lines:[expect.objectContaining({assortment:[{color:'蓝',size:'M',quantity:6},{color:'蓝',size:'L',quantity:4}]})]})},{expectedRevision:0});
});
it('locks signed physical packing fields while supplementing missing colour-size details',async()=>{
 const state=store.state!;state.orderLines[0].breakdown={kind:'garment',sizes:['M'],rows:[{color:'蓝',quantities:[10]}]} as any;
 state.fulfillment.shipments.push(shipment('signed-sku'));state.fulfillment.packing.push(pack('signed-sku',10));state.fulfillment.documents.push(doc('pl','signed-sku','PL'));
 render('signed-sku');await click(getByRole(host,'button',{name:'补充分色分码'}));
 expect((getByRole(host,'textbox',{name:'箱号'}) as HTMLInputElement).disabled).toBe(true);
 expect((getByRole(host,'spinbutton',{name:/^装箱数量/}) as HTMLInputElement).disabled).toBe(true);
 expect((getByRole(host,'button',{name:'增加装箱行'}) as HTMLButtonElement).disabled).toBe(true);
 expect(getByRole(host,'textbox',{name:'原单核对依据'})).toBeTruthy();
 expect((getByRole(host,'button',{name:'补充分色分码'}) as HTMLButtonElement).disabled).toBe(true);
});
it('requires legacy garment detail in the current UI before document handoff',()=>{
 const state=store.state!;state.orderLines[0].breakdown={kind:'garment',sizes:['M'],rows:[{color:'蓝',quantities:[10]}]} as any;
 state.fulfillment.shipments.push(shipment('legacy'));state.fulfillment.packing.push(pack('legacy',10));state.fulfillment.documents.push(doc('pl','legacy','PL'),doc('ci','legacy','CI'));
 render('legacy');expect((getByRole(host,'button',{name:'完成单证准备'}) as HTMLButtonElement).disabled).toBe(true);expect(host.textContent).toContain('请填写每箱分色分码数量');
});
it('keeps signed carton assortment available to read after editing is frozen',async()=>{
 const state=store.state!;state.orderLines[0].breakdown={kind:'garment',sizes:['M'],rows:[{color:'蓝',quantities:[10]}]} as any;
 state.fulfillment.shipments.push(shipment('recorded',{packingDetailVersion:2}));state.fulfillment.packing.push({...pack('recorded',10),assortment:[{color:'蓝',size:'M',quantity:10}]});state.fulfillment.documents.push(doc('pl','recorded','PL'));
 render('recorded');await click(getByRole(host,'button',{name:'逐箱明细'}));expect(host.textContent).toContain('蓝 · M 10');
 expect((getByRole(host,'button',{name:'分配装箱'}) as HTMLButtonElement).disabled).toBe(true);
});

it('registers missing contract terms from the new shipment form, prefilled from the order, and returns to the same source with the contract incoterm',async()=>{
  const s=store.state!;(s.orders[0] as any).governance={status:'approved',contract:{kind:'external',poNumber:'PO-77',incoterm:'CIF 洛杉矶',deliveryPlace:''}};
  s.productions.push({id:'p',code:'PR-1',orderId:'o',lineId:'l',order:'SO-1',name:'大衣',factory:'工厂',qty:10,due:'2026-11-01',pct:100,img:'coat',col:'done'});
  render();await click(host.querySelectorAll<HTMLButtonElement>('button').values().find(b=>b.textContent==='新建出运')!);
  const select=getByRole(host,'combobox',{name:'来源条目 1'}) as HTMLSelectElement;
  act(()=>{select.value='production:p';select.dispatchEvent(new Event('change',{bubbles:true}));});
  typeInto(host.querySelector('input[type="number"]') as HTMLInputElement,'7');
  expect(host.textContent).toContain('来源订单尚未核对合同收货条款');
  await click(getByRole(host,'button',{name:'核对合同收货条款'}));
  expect(host.textContent).toContain('核对来源合同收货与分批条款');
  expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('客户 PO PO-77');
  s.fulfillment.shippingTerms.push({orderId:'o',consignee:'Cedar DC',partialAllowed:true,mode:'sea',confirmedAt:'2026-10-12',evidence:'客户 PO PO-77'} as any);
  await click(getByRole(host,'button',{name:'返回列表'}));
  expect((getByRole(host,'combobox',{name:'来源条目 1'}) as HTMLSelectElement).value).toBe('production:p');
  expect((host.querySelector('input[type="number"]') as HTMLInputElement).value).toBe('7');
  expect(host.textContent).toContain('Cedar DC');
  typeInto(host.querySelector('input[type="number"]') as HTMLInputElement,'10');
  await click(getByRole(host,'button',{name:'下一步'}));
  expect([...host.querySelectorAll('select')].map(x=>x.getAttribute('aria-label')+'='+x.value).join(';')).toContain('贸易术语=CIF');
  s.orders.push({...s.orders[0],id:'o2',code:'SO-2',governance:{...(s.orders[0] as any).governance,contract:{...(s.orders[0] as any).governance.contract,incoterm:'FOB 上海'}}} as any);s.orderLines.push({...s.orderLines[0],id:'l2',orderId:'o2'});s.productions.push({...s.productions[0],id:'p2',code:'PR-2',orderId:'o2',lineId:'l2'});s.fulfillment.shippingTerms.push({...s.fulfillment.shippingTerms[0],orderId:'o2'});store.state={...s};render();await click(getByRole(host,'button',{name:'上一步'}));const nextSource=getByRole(host,'combobox',{name:'来源条目 1'}) as HTMLSelectElement;act(()=>{nextSource.value='production:p2';nextSource.dispatchEvent(new Event('change',{bubbles:true}));});await click(getByRole(host,'button',{name:'下一步'}));expect((getByRole(host,'combobox',{name:'贸易术语'}) as HTMLSelectElement).value).toBe('FOB');
});
it('retains all source rows and entered quantities when contract checking is cancelled',async()=>{
 const s=store.state!;(s.orders[0] as any).governance={status:'approved',contract:{kind:'external',poNumber:'PO-77',incoterm:'FOB 上海'}};s.productions.push({id:'p',code:'PR-1',orderId:'o',lineId:'l',order:'SO-1',name:'大衣',factory:'工厂',qty:10,due:'2026-11-01',pct:100,img:'coat',col:'done'});
 render();await click(getAllByRole(host,'button',{name:'新建出运'})[0]);const select=getByRole(host,'combobox',{name:'来源条目 1'}) as HTMLSelectElement;act(()=>{select.value='production:p';select.dispatchEvent(new Event('change',{bubbles:true}));});typeInto(host.querySelector('input[type="number"]') as HTMLInputElement,'8');await click(getByRole(host,'button',{name:'增加来源条目'}));const quantities=getAllByRole(host,'spinbutton') as HTMLInputElement[];typeInto(quantities[1],'3');await click(getByRole(host,'button',{name:'核对合同收货条款'}));await click(getByRole(host,'button',{name:'返回列表'}));expect((getByRole(host,'combobox',{name:'来源条目 1'}) as HTMLSelectElement).value).toBe('production:p');expect((getByRole(host,'combobox',{name:'来源条目 2'}) as HTMLSelectElement).value).toBe('');expect((getAllByRole(host,'spinbutton') as HTMLInputElement[]).map(x=>x.value)).toEqual(['8','3']);expect(store.run).not.toHaveBeenCalled();
});

it('hands off 2,900 metres with one commercial line and separate factory and warehouse allocations', async () => {
 const state = store.state!;
 state.orderLines[0] = {...state.orderLines[0], qty:2900, unit:'米'};
 state.fulfillment.shippingTerms.push({orderId:'o',consignee:'Cedar DC',mode:'sea',partialAllowed:true,confirmedAt:'2026-10-12',evidence:'模拟合同'});
 state.productions.push({id:'p',code:'PR-1',orderId:'o',lineId:'l',order:'SO-1',name:'模拟面料',factory:'模拟工厂',qty:2900,due:'2026-11-01',pct:100,img:'coat',col:'done'});
 store.workspace.shipmentStockOptions = [{id:'lot',lineId:'l',productionId:'p',name:'模拟批次',location:'A01',available:1100}];
 render();
 await click(getAllByRole(host,'button',{name:'新建出运'})[0]);
 act(() => fireEvent.change(getByRole(host,'combobox',{name:'来源条目 1'}),{target:{value:'production:p'}}));
 act(() => fireEvent.change(getByRole(host,'combobox',{name:'发货来源 1'}),{target:{value:'factory'}}));
 typeInto(getAllByRole(host,'spinbutton')[0] as HTMLInputElement,'1800');
 await click(getByRole(host,'button',{name:'增加来源条目'}));
 act(() => fireEvent.change(getByRole(host,'combobox',{name:'来源条目 2'}),{target:{value:'production:p'}}));
 act(() => fireEvent.change(getByRole(host,'combobox',{name:'发货来源 2'}),{target:{value:'lot'}}));
 typeInto(getAllByRole(host,'spinbutton')[1] as HTMLInputElement,'1100');
 await click(getByRole(host,'button',{name:'下一步'}));
 for (const [name,value] of [['起运港','上海'],['目的港','鹿特丹']]) {
  act(() => fireEvent.change(getByRole(host,'combobox',{name}),{target:{value:'__custom__'}}));
  typeInto(getByRole(host,'textbox',{name:`${name}（手动填写）`}) as HTMLInputElement,value);
 }
 await click(getByRole(host,'button',{name:'下一步'}));
 const submit = getByRole(host,'button',{name:'提交后勤'}) as HTMLButtonElement;
 expect(submit.disabled).toBe(true);
 for (const name of ['拟发范围确认','收货与贸易条款确认','收款条件核对']) {
  await click(getByRole(host,'checkbox',{name}));
 }
 expect(submit.disabled).toBe(false);
 await click(submit);
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({
  type:'fulfillment.shipments.save',
  payload:expect.objectContaining({
   handoff:{scope:true,terms:true,payment:true},
   lines:[expect.objectContaining({orderId:'o',lineId:'l',productionId:'p',quantity:2900,
    sources:[{kind:'factory',quantity:1800},{kind:'warehouse',stockId:'lot',quantity:1100}],
   })],
  }),
 }),{expectedRevision:0});
});

it('gates an explicit batch on logistics acceptance and offers warehouse issue to a stock operator', async () => {
 const state = store.state!;
 const handoff = {at:'2026-10-13T09:00:00Z',actor:'业务员',actorId:'biz'};
 const request = shipment('batch',{handoff,lines:[{orderId:'o',lineId:'l',productionId:'p',quantity:10,factoryConfirmedAt:'2026-10-13',
  sources:[{kind:'factory',quantity:6},{kind:'warehouse',stockId:'lot',quantity:4}],
 }]});
 store.workspace.shipmentStockOptions = [{id:'lot',lineId:'l',productionId:'p',name:'模拟批次',location:'A01',available:0}];
 state.fulfillment.shipments.push(request);
 render('batch');
 expect(shipmentStage(state,request)).toBe('intake');
 expect((getByRole(host,'button',{name:'分配装箱'}) as HTMLButtonElement).disabled).toBe(true);
 await click(getByRole(host,'button',{name:'接手本票'}));
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.shipments.accept',payload:{id:'batch'}},{expectedRevision:0});
 request.accepted = {at:'2026-10-13T09:10:00Z',actor:'后勤',actorId:'logistics'};
 session.denied = new Set(['shipments:write','orders:write']);
 render('batch');
 expect(shipmentStage(state,request)).toBe('logistics');
 expect(queryByRole(host,'button',{name:'登记工厂交运'})).toBeNull();
 await click(getByRole(host,'button',{name:'登记出库 · 模拟批次 · A01'}));
 typeInto(getByRole(document.body,'textbox',{name:'出库依据'}) as HTMLTextAreaElement,'模拟批次交运');
 await click(getByRole(document.body,'button',{name:'确认出库'}));
 expect(store.run).toHaveBeenLastCalledWith({type:'fulfillment.shipments.warehouseIssue',payload:{id:'batch',stockId:'lot',evidence:'模拟批次交运'}},{expectedRevision:0});
});

async function packingEditorDraft(){
 const state=store.state!;state.fulfillment.shipments.push(shipment('packing-source'));
 state.fulfillment.packing.push(pack('packing-source',10));render('packing-source');
 await click(getByRole(host,'button',{name:'分配装箱'}));
 typeInto(getByRole(host,'spinbutton',{name:'毛重'}) as HTMLInputElement,'11');
 return state;
}
it('retains the old packing input and refuses to overwrite a colleague packing update after sync',async()=>{
 const state=await packingEditorDraft();
 store.state={...state,fulfillment:{...state.fulfillment,packing:state.fulfillment.packing.map(row=>({...row,netWeight:7,grossWeight:8}))}};
 store.workspace.revision=7;render('packing-source');await click(getByRole(host,'button',{name:'保存装箱分配'}));
 expect(store.run).not.toHaveBeenCalled();expect(host.textContent).toContain('装箱来源已更新，请重新打开后核对');
 expect((getByRole(host,'spinbutton',{name:'毛重'}) as HTMLInputElement).value).toBe('11');
});
it('refuses an old packing plan when the shipment source quantity changed',async()=>{
 const state=await packingEditorDraft();
 store.state={...state,fulfillment:{...state.fulfillment,shipments:state.fulfillment.shipments.map(row=>({...row,lines:row.lines.map(line=>({...line,quantity:8}))}))}};
 store.workspace.revision=7;render('packing-source');await click(getByRole(host,'button',{name:'保存装箱分配'}));
 expect(store.run).not.toHaveBeenCalled();expect(host.textContent).toContain('装箱来源已更新，请重新打开后核对');
 expect((getByRole(host,'spinbutton',{name:'装箱数量（件）'}) as HTMLInputElement).value).toBe('10');
});
it('binds packing to the checked revision while allowing an unrelated task event',async()=>{
 const state=await packingEditorDraft();
 store.state={...state,events:[...state.events,{id:'other-event',entityType:'task',entityId:'other-task',actor:'同事',at:'2026-10-13T10:01:00Z',text:'新增个人待办',fileIds:[]}]};
 store.workspace.revision=7;render('packing-source');await click(getByRole(host,'button',{name:'保存装箱分配'}));
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.shipments.pack',payload:expect.objectContaining({lines:[expect.objectContaining({grossWeight:11})]})}),{expectedRevision:7});
});
it('keeps an unread packing source from submitting while retaining entered weights',async()=>{
 await packingEditorDraft();store.state=null;render('packing-source');await click(getByRole(host,'button',{name:'保存装箱分配'}));
 expect(store.run).not.toHaveBeenCalled();expect(host.textContent).toContain('装箱资料未读取，请重新打开后核对');
 expect((getByRole(host,'spinbutton',{name:'毛重'}) as HTMLInputElement).value).toBe('11');
});

it.each([true,false])('lets the logistics reader consume only current release metadata (authorized %s)',authorized=>{
 session.denied.add('risk:read');session.denied.add('orders:write');session.id='warehouse';const f=store.state!.fulfillment;
 f.shipments.push(shipment('s',{state:'ready',booking:'BK',documentsSentAt:'2026-10-12T08:00:00Z'}));f.customs.push(customs('s','cleared'));
 store.state!.market.relations=[{id:'relation',customerId:'c',supplierId:'',name:'Cedar',hold:{at:'2026-10-12T08:00:00Z',actor:'财务',reason:'经营复核'}}]as any;store.state!.platform.risks=[];
 store.workspace.shipmentReleaseGates={s:{held:true,unusedAuthorized:authorized}};render('s');
 const detail=host.querySelector('[data-shipment-detail="s"]') as HTMLElement;expect((getByRole(detail,'button',{name:'登记实际离港'})as HTMLButtonElement).disabled).toBe(!authorized);expect(store.state!.platform.risks).toEqual([]);expect(store.run).not.toHaveBeenCalled();
});
it('keeps export clearance blocking even with an unused credit release',()=>{
 const f=store.state!.fulfillment;f.shipments.push(shipment('s',{state:'ready',documentsSentAt:'2026-10-12T08:00:00Z'}));f.customs.push(customs('s','submitted'));store.workspace.shipmentReleaseGates={s:{held:true,unusedAuthorized:true}};render('s');const detail=host.querySelector('[data-shipment-detail="s"]')as HTMLElement;expect((getByRole(detail,'button',{name:'登记实际离港'})as HTMLButtonElement).disabled).toBe(true);expect(detail.textContent).toContain('出口清关尚未完成');
});

it('keeps customer document dispatch blocking even with an unused credit release',()=>{
 const f=store.state!.fulfillment;f.shipments.push(shipment('s',{state:'ready'}));f.customs.push(customs('s','cleared'));store.workspace.shipmentReleaseGates={s:{held:true,unusedAuthorized:true}};render('s');const detail=host.querySelector('[data-shipment-detail="s"]')as HTMLElement;expect((getByRole(detail,'button',{name:'登记实际离港'})as HTMLButtonElement).disabled).toBe(true);expect(detail.textContent).toContain('等待业务登记对客发送 CI / PL');
});

it('generates PL and CI drafts, previews and issues with optional seal inline on shipment detail',async()=>{
 const s=store.state!,f=s.fulfillment;
 s.settings.companyProfile={legalName:'模拟公司',englishName:'Sim Co',address:'上海',englishAddress:'Shanghai',phone:'123',email:'a@b.com',taxId:'TAX',customsCode:'CUS',bankName:'Bank',swift:'SW',bankAccount:'123'} as any;
 s.seals=[{id:'seal-1',name:'报关专用章',kind:'customs',fileId:'seal-file',status:'active',userIds:['biz'],createdAt:'2026-10-01T00:00:00Z',actor:'管理员'} as any];
 s.files.push({id:'ci-pdf',name:'CI-1.pdf',mimeType:'application/pdf',size:100,storageKey:'w/ci-pdf',createdAt:'2026-10-10T00:00:00Z'});
 f.shipments.push(shipment('doc-ship',{booking:'BK-1'}));
 f.packing.push(pack('doc-ship',10));
 store.workspace.revision=4;
 render('doc-ship');
 const detail=host.querySelector('[data-shipment-detail="doc-ship"]') as HTMLElement;
 // Generate PL directly inline
 await click(getByRole(detail,'button',{name:'生成 PL',exact:true}));
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.documents.generate',payload:{shipmentId:'doc-ship',type:'PL'}},{expectedRevision:4});
 // Generate CI opens dialog with dueDate and submits
 store.run.mockClear();
 await click(getByRole(detail,'button',{name:'生成 CI',exact:true}));
 const ciDialog=getByRole(document.body,'dialog',{name:'生成 CI'});
 typeInto(ciDialog.querySelector('input[type="date"]') as HTMLInputElement,'2026-12-31');
 await click(getByRole(ciDialog,'button',{name:'生成 CI',exact:true}));
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.documents.generate',payload:{shipmentId:'doc-ship',type:'CI',orderId:'o',dueDate:'2026-12-31'}},{expectedRevision:4});
 // Stale generated CI draft disables issue and surfaces Regenerate button
 const staleDraft:FulfillmentDocument={...doc('ci-stale','doc-ship','CI','draft'),orderId:'o',dueDate:'2026-12-31',fileIds:['ci-pdf'],generated:[{fileId:'ci-pdf',kind:'CI',snapshot:{kind:'PL'} as any,generatedAt:'2026-10-10T08:00:00Z',actor:'后勤'} as any]};
 f.documents.push(staleDraft);
 render('doc-ship');
 expect((getByRole(host,'button',{name:'签发',exact:true}) as HTMLButtonElement).disabled).toBe(true);
 expect(getByRole(host,'button',{name:'重新生成',exact:true})).toBeTruthy();
 // Replace with a genuinely generated CI draft from prepareGeneratedSnapshot and test preview + issue with seal
 const genCtx={id:()=>'gen-id',now:'2026-10-10T08:00:00Z',actorId:'biz',actorName:'经办人'};
 const snapshot=prepareGeneratedSnapshot(s,{type:'fulfillment.documents.generate',payload:{shipmentId:'doc-ship',type:'CI',orderId:'o',dueDate:'2026-12-31'}},genCtx);
 const generatedDoc:FulfillmentDocument={id:'generated-ci',shipmentId:'doc-ship',orderId:'o',type:'CI',number:snapshot.number,version:1,title:'商业发票',dueDate:'2026-12-31',content:'原正文',fileIds:['ci-pdf'],status:'draft',createdAt:genCtx.now,actor:'后勤',generated:[{id:'ci-gen',kind:'CI',number:snapshot.number,fileId:'ci-pdf',fileName:'CI-1.pdf',sha256:'x',bytes:100,templateVersion:1,snapshotFingerprint:generatedDocFingerprint(snapshot),snapshot,generatedAt:genCtx.now,generatedBy:'后勤'}]};
 f.documents=[generatedDoc];
 store.readFile.mockReset().mockResolvedValue(new Blob(['%PDF'],{type:'application/pdf'}));
 store.downloadFile.mockReset().mockResolvedValue(undefined);
 const openSpy=vi.spyOn(window,'open');
 try{
  render('doc-ship');
  await click(getByRole(host,'button',{name:'预览',exact:true}));
  const viewer=document.body.querySelector('[data-file-preview="ci-pdf"]') as HTMLElement;
  expect(viewer).not.toBeNull();
  expect(viewer.textContent).toContain('CI-1.pdf');
  expect(store.readFile).toHaveBeenCalledWith(expect.objectContaining({id:'ci-pdf'}), expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(openSpy).not.toHaveBeenCalled();
  await click(getByRole(viewer,'button',{name:'下载',exact:true}));
  expect(store.downloadFile).toHaveBeenCalledWith(expect.objectContaining({id:'ci-pdf'}));
  await click(getByRole(viewer,'button',{name:'关闭',exact:true}));
  expect(document.body.querySelector('[data-file-preview="ci-pdf"]')).toBeNull();
 }finally{openSpy.mockRestore();}
 // Issue CI draft inline with seal selection
 store.run.mockClear();
 await click(getByRole(host,'button',{name:'签发',exact:true}));
 const issueDialog=getByRole(document.body,'dialog',{name:new RegExp(`签发 ${generatedDoc.number}`)});
 act(()=>fireEvent.change(getByRole(issueDialog,'combobox',{name:'加盖印章'}),{target:{value:'seal-1'}}));
 typeInto(getByRole(issueDialog,'textbox',{name:'用印事由'}) as HTMLInputElement,'本票商业发票签发');
 await click(getByRole(issueDialog,'button',{name:'确认签发',exact:true}));
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.documents.issue',payload:{id:'generated-ci',sealId:'seal-1',sealReason:'本票商业发票签发'}},{expectedRevision:4});
});

it('creates a customs draft inline with one click and hides document/customs actions without customs:write or when cancelled',async()=>{
 const f=store.state!.fulfillment;
 f.shipments.push(shipment('cus-ship'));
 render('cus-ship');
 const detail=host.querySelector('[data-shipment-detail="cus-ship"]') as HTMLElement;
 await click(getByRole(detail,'button',{name:'一键建报关草稿',exact:true}));
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.customs.save',payload:expect.objectContaining({shipmentId:'cus-ship',status:'draft',channel:'general'})},{expectedRevision:0});
 // Once created, shows status and direct link to edit items
 f.customs.push(customs('cus-ship','draft'));
 render('cus-ship');
 expect(queryByRole(host,'button',{name:'一键建报关草稿',exact:true})).toBeNull();
 await click(getByRole(host,'button',{name:'完善报关商品项',exact:true}));
 expect(go).toHaveBeenCalledWith('customs','cus-cus-ship',{section:'cus-ship'});
 // Without customs:write, buttons are hidden
 f.customs=[];session.denied.add('customs:write');render('cus-ship');
 expect(queryByRole(host,'button',{name:'生成 CI',exact:true})).toBeNull();
 expect(queryByRole(host,'button',{name:'生成 PL',exact:true})).toBeNull();
 expect(queryByRole(host,'button',{name:'一键建报关草稿',exact:true})).toBeNull();
 // Cancelled shipment hides inline generate and customs draft buttons even with permission
 session.denied.delete('customs:write');f.shipments[0].state='cancelled';render('cus-ship');
 expect(queryByRole(host,'button',{name:'生成 CI',exact:true})).toBeNull();
 expect(queryByRole(host,'button',{name:'一键建报关草稿',exact:true})).toBeNull();
});

it('displays shipping sample quantity basis and allows editing it inline on shipment detail',async()=>{
 const s=store.state!,f=s.fulfillment;
 s.productions.push({id:'p',code:'PR-1',orderId:'o',lineId:'l',order:'SO-1',name:'大衣',factory:'工厂',qty:10,due:'2026-11-01',pct:100,img:'coat',col:'done'});
 f.shipments.push(shipment('smp-ship'));
 f.packing.push({...pack('smp-ship',10),assortment:[{color:'Blue',size:'M',quantity:10}]});
 f.samples.push({id:'smp-1',code:'SMP-1',name:'大衣船样',category:'成衣',form:'船样',unit:'件',quantity:2,available:2,location:'A01',positions:[{location:'A01',available:2}],color:'Blue',size:'M 2',sizeQuantities:[{size:'M',quantity:2}],role:'shipping',shipmentId:'smp-ship',source:{kind:'orderLine',orderId:'o',lineId:'l',productionId:'p'},fileIds:[],note:'',createdAt:'2026-10-10T08:00:00Z',shippingQuantityBasis:{id:'b1',kind:'independent',sourceSnapshot:{sampleId:'smp-1',shipmentId:'smp-ship',orderId:'o',lineId:'l',productionId:'p',quantity:2,unit:'件',color:'Blue',sizeQuantities:[{size:'M',quantity:2}],shipmentQuantity:10,commercialUnit:'件',packing:[]},evidence:'默认口径',independentSource:'工厂另行提供船样',fileIds:[],at:'2026-10-10T08:00:00Z',actor:'经办人',custodySnapshot:{available:2,positions:[{location:'A01',available:2}],openLoans:[]}}});
 render('smp-ship');
 const row=host.querySelector('[data-shipping-sample-basis="smp-1"]') as HTMLElement;
 expect(row).toBeTruthy();
 expect(row.textContent).toContain('另做/额外样品，不扣大货');
 await click(getByRole(row,'button',{name:'修改数量口径',exact:true}));
 const dialog=getByRole(document.body,'dialog',{name:'修改船样数量口径'});
 await click(getByRole(dialog,'radio',{name:'大货内随货出运'}));
 typeInto(getByRole(dialog,'textbox',{name:'确认依据'}) as HTMLTextAreaElement,'已核对随大货装箱出运');
 await click(getByRole(dialog,'button',{name:'保存数量口径',exact:true}));
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.samples.shippingBasis',payload:expect.objectContaining({id:'smp-1',kind:'included',evidence:'已核对随大货装箱出运'})},{expectedRevision:0});
});

it('shows an inline preview error state and failure notice when a document file cannot be loaded or is missing',async()=>{
 const s=store.state!,f=s.fulfillment;
 s.files.push({id:'pl-pdf',name:'PL-2612-002.pdf',mimeType:'application/pdf',size:256,storageKey:'w/pl-pdf',createdAt:'2026-10-10T08:00:00Z'});
 f.shipments.push(shipment('preview-ship'));
 f.documents.push(
  {...doc('pl-ok','preview-ship','PL','issued'),fileIds:['pl-pdf']},
  {...doc('ci-missing','preview-ship','CI','issued'),fileIds:['missing-file-id']},
 );
 store.readFile.mockReset().mockRejectedValueOnce(new Error('文件原件读取失败'));
 render('preview-ship');
 const buttons=getAllByRole(host,'button',{name:'预览',exact:true});
 await click(buttons[0]);
 const viewer=document.body.querySelector('[data-file-preview="pl-pdf"]') as HTMLElement;
 expect(viewer).not.toBeNull();
 expect(viewer.textContent).toContain('预览未能打开');
 expect(viewer.textContent).toContain('文件原件读取失败');
 await click(getByRole(viewer,'button',{name:'关闭',exact:true}));
 await click(buttons[1]);
 expect(document.body.querySelector('[data-file-preview]')).toBeNull();
 expect(host.textContent).toContain('未找到可预览的单据文件');
});

it('switches to shipping plans tab, creates cross-PO plans from backlog pool, and converts a plan into shipment editor',async()=>{
 const s=store.state!;
 s.orders[0]={...s.orders[0],state:'生产中',governance:{status:'approved',contract:{kind:'external',poNumber:'PO-101',incoterm:'FOB 上海',preShipmentPercent:0}}} as any;
 s.orders.push({id:'o2',code:'SO-2',type:'garment',customerId:'c',customer:'Cedar',currency:'USD',amount:200,state:'生产中',governance:{status:'approved',contract:{kind:'external',poNumber:'PO-102',incoterm:'FOB 上海',preShipmentPercent:0}}} as any);
 (s.orderLines[0] as any).due='2027-01-10';
 s.orderLines.push({id:'l2',orderId:'o2',name:'风衣',style:'TRENCH-1',img:'',qty:20,unit:'件',price:10,made:0,qc:0,due:'2027-01-20',note:'二批配色'} as any);
 s.productions.push({id:'p',code:'PR-1',orderId:'o',lineId:'l',order:'SO-1',name:'大衣',factory:'华泰成衣厂',qty:10,due:'2027-01-05',pct:100,img:'',col:'done'});
 s.fulfillment.shippingPlans=[{
  id:'spl-1',code:'SPL-2612-001',customerId:'c',customer:'Cedar',domain:'garment',
  targetDate:'2027-01-15',consignee:'PT. DAESE',portOfDischarge:'',mode:'sea',
  lines:[{orderId:'o',lineId:'l',productionId:'p',quantity:6}],
  note:'FOB 待定目的港',state:'planned',ownerId:'biz',ownerName:'经办人',
  createdAt:'2026-12-10T00:00:00Z',updatedAt:'2026-12-10T00:00:00Z',
 }];
 render();
 await click(getByRole(host,'tab',{name:/出运计划\s*1/}));
 const planTable=getByRole(host,'table',{name:'出运计划列表'});
 expect(planTable.textContent).toContain('SPL-2612-001');
 expect(planTable.textContent).toContain('PT. DAESE');
 expect(planTable.textContent).toContain('FOB 待定');
 const poolTable=getByRole(host,'table',{name:'待发余量池'});
 expect(poolTable.textContent).toContain('PO-101');
 expect(poolTable.textContent).toContain('PO-102');

 // 从待发余量池跨 PO 勾选两条并编入出运计划
 await click(getByRole(poolTable,'checkbox',{name:'勾选 SO-1 COAT-1'}));
 await click(getByRole(poolTable,'checkbox',{name:'勾选 SO-2 TRENCH-1'}));
 await click(getByRole(host,'button',{name:'编入出运计划',exact:true}));
 const planDialog=getByRole(document.body,'dialog',{name:'新建出运计划'});
 typeInto(getByRole(planDialog,'textbox',{name:'拟发收货方 / 指定成衣厂'}) as HTMLInputElement,'SWISS GARMENTS');
 await click(getByRole(planDialog,'button',{name:'保存计划',exact:true}));
 expect(store.run).toHaveBeenCalledWith({
  type:'fulfillment.shippingPlans.save',
  payload:expect.objectContaining({
   consignee:'SWISS GARMENTS',
   lines:[
    expect.objectContaining({orderId:'o',lineId:'l',productionId:'p',quantity:4}),
    expect.objectContaining({orderId:'o2',lineId:'l2',quantity:20}),
   ],
  }),
 },{expectedRevision:0});

 // 点击转正式出运办理，带入预填草稿与条目交期辨识，并支持在 consigneePerShipment 下自定义本票收货方提交
 s.fulfillment.shippingTerms.push({orderId:'o',consignee:'Cedar HQ',consigneePerShipment:true,partialAllowed:true,mode:'sea',confirmedAt:'2026-10-12',evidence:'主合同允许每票指定收货方'});
 render();
 await click(getByRole(host,'tab',{name:/出运计划\s*1/}));
 await click(getByRole(getByRole(host,'table',{name:'出运计划列表'}),'button',{name:'转正式出运办理',exact:true}));
 const srcSelect=getByRole(host,'combobox',{name:'来源条目 1'}) as HTMLSelectElement;
 expect(srcSelect.value).toBe('production:p');
 expect([...srcSelect.options].find(opt=>opt.value==='production:p')?.textContent).toContain('交期 2027-01-10');
 await click(getByRole(host,'button',{name:'下一步'}));
 const consigneeInput=getByRole(host,'textbox',{name:'收货方（Consignee）'}) as HTMLInputElement;
 expect(consigneeInput.value).toBe('PT. DAESE');
 typeInto(consigneeInput,'SWISS GARMENTS');
 act(()=>fireEvent.change(getByRole(host,'combobox',{name:'目的港'}),{target:{value:'__custom__'}}));
 typeInto(getByRole(host,'textbox',{name:'目的港（手动填写）'}) as HTMLInputElement,'Alexandria');
 await click(getByRole(host,'button',{name:'下一步'}));
 for(const label of ['拟发范围确认','收货与贸易条款确认','收款条件核对'])await click(getByRole(host,'checkbox',{name:label}));
 await click(getByRole(host,'button',{name:'提交后勤'}));
 expect(store.run).toHaveBeenLastCalledWith(
  {type:'fulfillment.shipments.save',payload:expect.objectContaining({shippingPlanId:'spl-1',consignee:'SWISS GARMENTS',portOfDischarge:'Alexandria'})},
  {expectedRevision:0},
 );
});

it('supports consigneePerShipment checkbox in terms and custom consignee in shipment editor, plus customer/factory filters and CI externalRef',async()=>{
 const s=store.state!;
 s.orders.push({id:'o2',code:'SO-2',type:'garment',customerId:'c2',customer:'Nordic',currency:'USD',amount:200} as any);
 s.orderLines.push({id:'l2',orderId:'o2',name:'夹克',style:'JK-1',img:'',qty:15,unit:'件',price:10,made:15,qc:15});
 s.productions.push(
  {id:'p',code:'PR-1',orderId:'o',lineId:'l',order:'SO-1',name:'大衣',factory:'华泰成衣厂',qty:10,due:'2026-11-01',pct:100,img:'',col:'done'},
  {id:'p2',code:'PR-2',orderId:'o2',lineId:'l2',order:'SO-2',name:'夹克',factory:'宏远成衣厂',qty:15,due:'2026-11-01',pct:100,img:'',col:'done'},
 );
 s.fulfillment.shipments.push(
  shipment('s1',{customerId:'c',customer:'Cedar',lines:[{orderId:'o',lineId:'l',productionId:'p',quantity:10,factoryConfirmedAt:'2026-10-09'}]}),
  shipment('s2',{customerId:'c2',customer:'Nordic',lines:[{orderId:'o2',lineId:'l2',productionId:'p2',quantity:15,factoryConfirmedAt:'2026-10-09'}]}),
 );
 render();
 const table=()=>getByRole(host,'table',{name:'出运列表'});
 expect(table().textContent).toContain('S1');expect(table().textContent).toContain('S2');
 // 工厂筛选
 await click(getByRole(host,'button',{name:/工厂/}));
 await click(getByRole(document.body,'menuitemradio',{name:'宏远成衣厂'}));
 expect(table().textContent).not.toContain('S1');expect(table().textContent).toContain('S2');
 // 清除筛选后测试客户筛选
 await click(getByRole(host,'button',{name:/工厂/}));
 await click(getByRole(document.body,'menuitemradio',{name:'全部工厂'}));
 await click(getByRole(host,'button',{name:/客户/}));
 await click(getByRole(document.body,'menuitemradio',{name:'Cedar'}));
 expect(table().textContent).toContain('S1');expect(table().textContent).not.toContain('S2');

 // 核对合同收货条款支持勾选 consigneePerShipment
 await click(getByRole(host,'button',{name:'核对合同收货条款'}));
 act(()=>fireEvent.change(getByRole(host,'combobox',{name:'来源订单'}),{target:{value:'o'}}));
 act(()=>fireEvent.change(getByRole(host,'combobox',{name:'分批条款'}),{target:{value:'allowed'}}));
 typeInto(getByRole(host,'textbox',{name:'合同收货方'}) as HTMLInputElement,'Cedar HQ');
 await click(getByRole(host,'checkbox',{name:'允许每票出运单独指定收货方（如指定成衣厂）'}));
 typeInto(getByRole(host,'textbox',{name:'合同 / 信用证依据'}) as HTMLTextAreaElement,'主合同允许每票指定成衣厂');
 await click(getByRole(host,'button',{name:'下一步'}));
 await click(getByRole(host,'button',{name:'确认保存'}));
 expect(store.run).toHaveBeenCalledWith({
  type:'fulfillment.shipments.sourceTerms',
  payload:expect.objectContaining({orderId:'o',consignee:'Cedar HQ',consigneePerShipment:true,partialAllowed:true}),
 },{expectedRevision:0});

 // 编辑草稿 CI 外部/自编发票号
 s.fulfillment.documents.push(doc('ci-draft','s1','CI','draft'));
 render('s1');
 const detail=host.querySelector('[data-shipment-detail="s1"]') as HTMLElement;
 await click(getByRole(detail,'button',{name:'外部号',exact:true}));
 const extDialog=getByRole(document.body,'dialog',{name:/编辑外部\/自编发票号/});
 typeInto(getByRole(extDialog,'textbox',{name:'外部/自编发票号'}) as HTMLInputElement,'PRLS2612005');
 await click(getByRole(extDialog,'button',{name:'保存',exact:true}));
 expect(store.run).toHaveBeenLastCalledWith({
  type:'fulfillment.documents.save',
  payload:expect.objectContaining({id:'ci-draft',type:'CI',externalRef:'PRLS2612005'}),
 },{expectedRevision:0});
});

it('deduplicates source line options in ShippingPlanEditorDialog when editing SPL-* with an active production branch', async () => {
  const s = store.state!;
  s.orders[0].governance = { status: 'approved', contract: { poNumber: 'PO-SPL-DUP' }, rounds: [] } as any;
  s.productions.push({
    id: 'prod-1',
    code: 'PR-101',
    orderId: 'o',
    lineId: 'l',
    order: 'SO-1',
    name: '大衣',
    factory: '华泰成衣厂',
    qty: 10,
    due: '2026-11-01',
    pct: 100,
    img: '',
    col: 'done',
  });
  (s.fulfillment as any).shippingPlans = [
    {
      id: 'spl-edit-1',
      code: 'SPL-G-26-001',
      domain: 'garment',
      customerId: 'c',
      customer: 'Cedar',
      targetDate: '2026-11-20',
      consignee: 'PT. DAESE',
      portOfDischarge: 'Jakarta',
      mode: 'sea',
      note: '',
      state: 'planned',
      lines: [{ orderId: 'o', lineId: 'l', quantity: 6 }],
      createdAt: '2026-11-01T00:00:00Z',
      updatedAt: '2026-11-01T00:00:00Z',
    },
  ];
  render();
  await click(getByRole(host, 'tab', { name: /出运计划\s*1/ }));
  const planTable = getByRole(host, 'table', { name: '出运计划列表' });
  await click(getByRole(planTable, 'button', { name: '编辑', exact: true }));
  const dialog = getByRole(document.body, 'dialog', { name: /编辑出运计划/ });
  const select = getByRole(dialog, 'combobox', { name: '计划条目 1' }) as HTMLSelectElement;
  const lineOptions = [...select.options].filter(opt => opt.value.includes(':l'));
  // 同一 orderLineId 只保留一条带工厂名与可排余量的唯一选项，不重复生成无工厂名的 line: 选项
  expect(lineOptions.length).toBe(1);
  expect(lineOptions[0].value).toBe('prod:o:l:prod-1');
  expect(lineOptions[0].textContent).toContain('华泰成衣厂');
  expect(lineOptions[0].textContent).toContain('可排 10 件');
  expect(select.value).toBe('prod:o:l:prod-1');
});

it('preselects incoming orderLineId in ShippingPlansPanel, prefills ShipmentEditor from productionId, and links departed shipment to finance & customs', async () => {
  const s = store.state!;
  s.orders[0].governance = { status: 'approved', contract: { kind: 'external', poNumber: 'PO-PLAN', preShipmentPercent: 0 } } as any;
  s.productions.push({ id: 'p', code: 'PROD-P', orderId: 'o', lineId: 'l', factory: '华泰厂', qty: 10, pct: 100, col: 'done', closed: false, due: '2099-01-01' } as any);
  s.fulfillment.productionFacts.push({ productionId: 'p', sizes: [], release: { at: '2026-10-05T00:00:00Z', actor: '经办人', note: '放行' }, completion: { quantity: 10, date: '2026-10-10', evidence: '完工', actor: '经办人', at: '2026-10-10T00:00:00Z', fileIds: [] } });
  s.fulfillment.shippingTerms.push({ orderId: 'o', consignee: 'Cedar DC', partialAllowed: true, mode: 'sea', confirmedAt: '2026-10-05', evidence: 'PO-PLAN' } as any);

  // 1. Incoming section:'plans' with orderLineId + productionId pre-highlights open line and offers 1-click plan creation
  act(() => root.render(<MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'shipments', section: 'plans', customerId: 'c', orderLineId: 'l', productionId: 'p' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><MistPresentedErrorContext.Provider value={presentedError}><ShipmentsPage /></MistPresentedErrorContext.Provider></Nav.Provider></ToastProvider></MistRoot>));
  expect(host.textContent).toContain('已定位待排条目 · SO-1 · COAT-1');
  await click(getByRole(host, 'button', { name: '立即编入出运计划' }));
  const planDialog = getByRole(document.body, 'dialog', { name: '新建出运计划' });
  const planSelect = getByRole(planDialog, 'combobox', { name: '计划条目 1' }) as HTMLSelectElement;
  expect(planSelect.value).toBe('prod:o:l:p');
  await click(getByRole(planDialog, 'button', { name: '取消' }));

  // 2. Incoming section:'order:o' with productionId prefills ShipmentEditor source and factory dispatch automatically
  act(() => root.render(<MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'shipments', section: 'order:o', customerId: 'c', orderLineId: 'l', productionId: 'p' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><MistPresentedErrorContext.Provider value={presentedError}><ShipmentsPage /></MistPresentedErrorContext.Provider></Nav.Provider></ToastProvider></MistRoot>));
  await click(getAllByRole(host, 'button', { name: '新建出运' })[0]);
  const srcSelect = getByRole(host, 'combobox', { name: '来源条目 1' }) as HTMLSelectElement;
  expect(srcSelect.value).toBe('production:p');
  const dispatchSelect = getByRole(host, 'combobox', { name: '发货来源 1' }) as HTMLSelectElement;
  expect(dispatchSelect.value).toBe('factory');

  // 3. Departed shipment status banner links directly to Finance reconciliation & Customs rebate
  s.fulfillment.shipments.push(shipment('shp-dep', { state: 'departed', departedAt: '2026-10-13T08:00:00Z' }));
  s.fulfillment.customs.push(customs('shp-dep', 'cleared'));
  render('shp-dep');
  const nextBanner = host.querySelector('[data-shipment-next-banner]') as HTMLElement;
  expect(nextBanner).not.toBeNull();
  await click(getByRole(nextBanner, 'button', { name: '查看收款核销' }));
  expect(go).toHaveBeenCalledWith('payment-vouchers', undefined, { section: 'funding:o', customerId: 'c' });
  await click(getByRole(nextBanner, 'button', { name: '报关与退税' }));
  expect(go).toHaveBeenCalledWith('customs', 'cus-shp-dep', { section: 'shp-dep' });
});

it('removes sea-freight jargon on pure domestic shipments and makes customer POD primary over arrival reversal', () => {
  const s = store.state!;
  (s.orders[0] as any).tradeScope = 'domestic';
  s.orders[0].governance = { status: 'approved', contract: { kind: 'external', poNumber: 'DOM-PO-1', tradeScope: 'domestic' } } as any;
  s.fulfillment.shipments.push(shipment('shp-dom', {
    code: 'SHP-DOM-001',
    mode: 'sea',
    portOfLoading: '',
    portOfDischarge: '',
    incoterm: '',
    booking: 'SF1234567890',
    state: 'departed',
    departedAt: '2026-10-12T08:00:00Z',
    arrival: { at: '2026-10-13T08:00:00Z', evidence: '已到客户仓库', actor: '后勤', recordedAt: '2026-10-13T08:00:00Z' },
    transport: { forwarder: '顺丰冷链', vessel: '沪A88888', etd: '2026-10-12', eta: '2026-10-13' },
  }));

  // List & preview summary hide sea-freight terms
  render();
  expect(host.textContent).toContain('国内物流 · 顺丰冷链 · 沪A88888');
  expect(host.textContent).toContain('物流单号 SF1234567890');
  expect(host.textContent).toContain('已到达目的地');
  expect(host.textContent).not.toContain('海运 ·  →');
  expect(host.textContent).not.toContain('已到港');

  // Full detail page keeps domestic terminology and highlights customer POD as primary
  render('shp-dom');
  const detail = host.querySelector('[data-shipment-detail="shp-dom"]') as HTMLElement;
  expect(detail.textContent).toContain('已到达目的地');
  expect(detail.textContent).toContain('国内物流方式');
  expect(detail.textContent).toContain('快递 / 车牌单号');
  expect(detail.textContent).not.toContain('贸易术语');
  expect(detail.textContent).not.toContain('订舱号');
  expect(detail.textContent).not.toContain('撤回误登记到港');
  const deliverBtn = getByRole(detail, 'button', { name: '登记客户签收' });
  const reverseBtn = getByRole(detail, 'button', { name: '撤回误登记到达' });
  expect(deliverBtn.getAttribute('data-variant')).toBe('primary');
  expect(reverseBtn.getAttribute('data-variant')).not.toBe('primary');
});

it('shows total active shipping plan count on the tab badge instead of 0 when converted plans exist', () => {
  const s = store.state!;
  (s.fulfillment as any).shippingPlans = [
    { id: 'sp-1', code: 'SPL-001', domain: 'garment', customerId: 'c', customer: 'Cedar', targetDate: '2026-10-20', state: 'converted', shipmentId: 'shp-1', lines: [{ orderId: 'o', lineId: 'l', quantity: 5 }], createdAt: '2026-10-01', createdBy: '业务' },
    { id: 'sp-2', code: 'SPL-002', domain: 'garment', customerId: 'c', customer: 'Cedar', targetDate: '2026-10-25', state: 'converted', shipmentId: 'shp-2', lines: [{ orderId: 'o', lineId: 'l', quantity: 5 }], createdAt: '2026-10-02', createdBy: '业务' },
  ];
  render();
  expect(getByRole(host, 'tab', { name: /出运计划\s*2/ })).toBeTruthy();
});

it('guards ShipmentEditor against losing unsaved changes, releases on save, and restores on failure', async () => {
  const s = store.state!;
  s.productions.push({ id: 'p', code: 'PR-1', orderId: 'o', lineId: 'l', order: 'SO-1', name: '大衣', factory: '工厂', qty: 10, due: '2026-11-01', pct: 100, img: 'coat', col: 'done' });
  s.fulfillment.shippingTerms.push({ id: 't1', orderId: 'o', consignee: 'Cedar DC', mode: 'sea', partialAllowed: true, partialScope: 'line', evidence: '合同确认', checkedAt: '2026-10-10T00:00:00Z', checkedBy: '经办人' } as any);

  let attemptNav: (proceed: () => void) => void = p => p();
  function GuardedHost() {
    const ctrl = usePageNavigationController();
    attemptNav = ctrl.attempt;
    return (
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'shipments' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <PageNavigationGuardContext.Provider value={ctrl.register}>
              <MistPresentedErrorContext.Provider value={presentedError}>
                <ShipmentsPage />
              </MistPresentedErrorContext.Provider>
            </PageNavigationGuardContext.Provider>
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>
    );
  }
  act(() => root.render(<GuardedHost />));

  // Clean form exits immediately without unsaved prompt
  await click(getAllByRole(host, 'button', { name: '新建出运' })[0]);
  await click(getByRole(host, 'button', { name: '返回货运管理' }));
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect(getAllByRole(host, 'button', { name: '新建出运' }).length).toBeGreaterThan(0);

  // Dirty form intercepts BackLink and in-app navigation
  await click(getAllByRole(host, 'button', { name: '新建出运' })[0]);
  const select = getByRole(host, 'combobox', { name: '来源条目 1' }) as HTMLSelectElement;
  act(() => { select.value = 'production:p'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  const qty = host.querySelector('input[type="number"]') as HTMLInputElement;
  typeInto(qty, '6');

  await click(getByRole(host, 'button', { name: '返回货运管理' }));
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await click(getByRole(document.body, 'button', { name: '继续编辑' }));
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect((host.querySelector('input[type="number"]') as HTMLInputElement).value).toBe('6');

  // In-app navigation is also intercepted
  const navProceed = vi.fn();
  act(() => attemptNav(navProceed));
  expect(navProceed).not.toHaveBeenCalled();
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await click(getByRole(document.body, 'button', { name: '继续编辑' }));

  // Advance to step 3 and verify failed save restores guard, then successful save releases guard
  await click(getByRole(host, 'button', { name: '下一步' }));
  for (const [name, value] of [['起运港', '上海'], ['目的港', 'Felixstowe']]) {
    act(() => fireEvent.change(getByRole(host, 'combobox', { name }), { target: { value: '__custom__' } }));
    typeInto(getByRole(host, 'textbox', { name: `${name}（手动填写）` }) as HTMLInputElement, value);
  }
  await click(getByRole(host, 'button', { name: '下一步' }));
  for (const label of ['拟发范围确认', '收货与贸易条款确认', '收款条件核对']) {
    await click(getByRole(host, 'checkbox', { name: label }));
  }

  store.run.mockRejectedValueOnce(new Error('网络中断'));
  await click(getByRole(host, 'button', { name: '提交后勤' }));
  expect(host.textContent).toContain('网络中断');
  // Guard restored after failure
  await click(getByRole(host, 'button', { name: '返回货运管理' }));
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await click(getByRole(document.body, 'button', { name: '继续编辑' }));

  // Successful save releases guard and closes without dialog
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(host, 'button', { name: '提交后勤' }));
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect(getAllByRole(host, 'button', { name: '新建出运' }).length).toBeGreaterThan(0);
});

it('guards PackingEditor against losing unsaved rows, releases on save, and restores on failure', async () => {
  const s = store.state!;
  s.fulfillment.shipments.push(shipment('pack-guard', { handoff: { scope: true, terms: true, payment: true, at: '2026-10-09T08:00:00Z', actor: '经办人' }, accepted: { at: '2026-10-09T09:00:00Z', actor: '后勤' } }));
  s.fulfillment.packing.push(pack('pack-guard', 10));
  render('pack-guard');

  // Clean PackingEditor exits immediately without dialog
  await click(getByRole(host, 'button', { name: '分配装箱' }));
  await click(getByRole(host, 'button', { name: '返回出运详情' }));
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // Edit carton -> dirty -> BackLink opens confirm dialog
  await click(getByRole(host, 'button', { name: '分配装箱' }));
  const carton = getByRole(host, 'textbox', { name: '箱号' }) as HTMLInputElement;
  typeInto(carton, 'CTN-01');
  await click(getByRole(host, 'button', { name: '返回出运详情' }));
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await click(getByRole(document.body, 'button', { name: '继续编辑' }));
  expect((getByRole(host, 'textbox', { name: '箱号' }) as HTMLInputElement).value).toBe('CTN-01');

  // Failed save restores guard
  store.run.mockRejectedValueOnce(new Error('装箱保存失败'));
  await click(getByRole(host, 'button', { name: '保存装箱分配' }));
  expect(host.textContent).toContain('装箱保存失败');
  await click(getByRole(host, 'button', { name: '返回出运详情' }));
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await click(getByRole(document.body, 'button', { name: '继续编辑' }));

  // Successful save releases guard and closes cleanly
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(host, 'button', { name: '保存装箱分配' }));
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect(host.querySelector('[data-packing-editor]')).toBeNull();
});

it('sends externalRef atomically in fulfillment.documents.generate on shipment detail CI creation and regeneration without a second save', async () => {
  const s = store.state!, f = s.fulfillment;
  s.settings.companyProfile = { legalName: '模拟公司', englishName: 'Sim Co', address: '上海', englishAddress: 'Shanghai', phone: '123', email: 'a@b.com', taxId: 'TAX', customsCode: 'CUS', bankName: 'Bank', swift: 'SW', bankAccount: '123' } as any;
  f.shipments.push(shipment('ci-ext-ship', { booking: 'BK-EXT' }));
  store.run.mockResolvedValue({ result: { id: 'gen-ci', fileId: 'new-ci-pdf' } });
  render('ci-ext-ship');
  const detail = host.querySelector('[data-shipment-detail="ci-ext-ship"]') as HTMLElement;

  // Initial CI generation with externalRef: single generate call only, never a follow-up documents.save
  await click(getByRole(detail, 'button', { name: '生成 CI', exact: true }));
  let dialog = getByRole(document.body, 'dialog', { name: '生成 CI' });
  typeInto(dialog.querySelector('input[type="date"]') as HTMLInputElement, '2026-12-31');
  typeInto(getByRole(dialog, 'textbox', { name: '外部/自编发票号' }) as HTMLInputElement, '  PRLS2612005  ');
  await click(getByRole(dialog, 'button', { name: '生成 CI', exact: true }));
  expect(store.run).toHaveBeenCalledTimes(1);
  expect(store.run).toHaveBeenCalledWith({
    type: 'fulfillment.documents.generate',
    payload: { shipmentId: 'ci-ext-ship', type: 'CI', orderId: 'o', dueDate: '2026-12-31', externalRef: 'PRLS2612005' },
  }, { expectedRevision: 0 });

  // Regenerating an existing CI draft with updated externalRef: single generate call, never overwrites new PDF via stale save
  f.documents.push({
    ...doc('draft-ci', 'ci-ext-ship', 'CI', 'draft'),
    orderId: 'o',
    dueDate: '2026-12-31',
    externalRef: 'PRLS-OLD',
    fileIds: ['old-ci-pdf'],
    generated: [{ fileId: 'old-ci-pdf', kind: 'CI', snapshot: { kind: 'PL' } as any, generatedAt: '2026-10-10T08:00:00Z', actor: '后勤' } as any],
  });
  store.run.mockClear();
  store.run.mockResolvedValue({ result: { id: 'draft-ci', fileId: 'fresh-ci-pdf' } });
  render('ci-ext-ship');
  await click(getByRole(host, 'button', { name: '重新生成', exact: true }));
  dialog = getByRole(document.body, 'dialog', { name: '生成 CI' });
  const refInput = getByRole(dialog, 'textbox', { name: '外部/自编发票号' }) as HTMLInputElement;
  expect(refInput.value).toBe('PRLS-OLD');
  typeInto(refInput, 'PRLS-NEW');
  await click(getByRole(dialog, 'button', { name: '生成 CI', exact: true }));
  expect(store.run).toHaveBeenCalledTimes(1);
  expect(store.run).toHaveBeenCalledWith({
    type: 'fulfillment.documents.generate',
    payload: { shipmentId: 'ci-ext-ship', type: 'CI', orderId: 'o', dueDate: '2026-12-31', externalRef: 'PRLS-NEW' },
  }, { expectedRevision: 0 });

  // Clearing externalRef during regeneration sends explicit empty string in single generate call
  store.run.mockClear();
  await click(getByRole(host, 'button', { name: '重新生成', exact: true }));
  dialog = getByRole(document.body, 'dialog', { name: '生成 CI' });
  typeInto(getByRole(dialog, 'textbox', { name: '外部/自编发票号' }) as HTMLInputElement, '   ');
  await click(getByRole(dialog, 'button', { name: '生成 CI', exact: true }));
  expect(store.run).toHaveBeenCalledTimes(1);
  expect(store.run).toHaveBeenCalledWith({
    type: 'fulfillment.documents.generate',
    payload: { shipmentId: 'ci-ext-ship', type: 'CI', orderId: 'o', dueDate: '2026-12-31', externalRef: '' },
  }, { expectedRevision: 0 });

  // Reopening V3 after V1/V2 (with externalRef) were voided prefills latest version's externalRef and submits it in a single generate call
  f.documents = [
    { ...doc('ci-v1', 'ci-ext-ship', 'CI', 'void'), orderId: 'o', version: 1, dueDate: '2026-12-31', externalRef: 'PRLS-V1' },
    { ...doc('ci-v2', 'ci-ext-ship', 'CI', 'void'), orderId: 'o', version: 2, dueDate: '2026-12-31', externalRef: 'PRLS-V2' },
  ];
  store.run.mockClear();
  store.run.mockResolvedValue({ result: { id: 'ci-v3', fileId: 'v3-pdf' } });
  render('ci-ext-ship');
  await click(getByRole(host, 'button', { name: '生成 CI', exact: true }));
  dialog = getByRole(document.body, 'dialog', { name: '生成 CI' });
  expect((getByRole(dialog, 'textbox', { name: '外部/自编发票号' }) as HTMLInputElement).value).toBe('PRLS-V2');
  await click(getByRole(dialog, 'button', { name: '生成 CI', exact: true }));
  expect(store.run).toHaveBeenCalledTimes(1);
  expect(store.run).toHaveBeenCalledWith({
    type: 'fulfillment.documents.generate',
    payload: { shipmentId: 'ci-ext-ship', type: 'CI', orderId: 'o', dueDate: '2099-01-01', externalRef: 'PRLS-V2' },
  }, { expectedRevision: 0 });

  // When a draft exists with externalRef cleared, reopening Regenerate keeps it empty rather than resurrecting voided externalRef
  f.documents.push({
    ...doc('ci-v3', 'ci-ext-ship', 'CI', 'draft'),
    orderId: 'o',
    version: 3,
    dueDate: '2026-12-31',
    fileIds: ['v3-pdf'],
    generated: [{ fileId: 'v3-pdf', kind: 'CI', snapshot: { kind: 'PL' } as any, generatedAt: '2026-10-10T08:00:00Z', actor: '后勤' } as any],
  });
  render('ci-ext-ship');
  await click(getByRole(host, 'button', { name: '重新生成', exact: true }));
  dialog = getByRole(document.body, 'dialog', { name: '生成 CI' });
  expect((getByRole(dialog, 'textbox', { name: '外部/自编发票号' }) as HTMLInputElement).value).toBe('');
});

it('W26: pre-indexes stage counts, flag-priority sort, and refreshes ShipmentsPage & ShipmentEditor copy on language switch without stale cache', async () => {
  const s = store.state!, f = s.fulfillment;
  (s.orderLines[0] as any).due = '2027-02-15';
  s.productions.push({ id: 'p', code: 'PR-1', orderId: 'o', lineId: 'l', order: 'SO-1', name: '大衣', factory: '华泰成衣厂', qty: 10, due: '2027-02-10', pct: 100, img: '', col: 'done' });
  f.shipments.push(
    shipment('s-normal', { code: 'SHP-NORM', plannedDate: '2099-05-01', booking: 'BK-N' }),
    shipment('s-overdue', { code: 'SHP-OVER', plannedDate: '2020-01-01' }),
    shipment('s-cancelled', { code: 'SHP-CANC', state: 'cancelled', plannedDate: '2020-01-01' }),
  );
  try {
    setInterfaceLanguage('zh-CN');
    render();
    expect(host.textContent).toContain('货运管理');
    expect(host.textContent).toContain('待物流接手');
    // Flagged overdue shipment sorts ahead of non-flagged logistics shipment; cancelled excluded from 'all' count
    const table = getByRole(host, 'table', { name: '出运列表' });
    const bodyRows = getAllByRole(table, 'row').slice(1);
    expect(bodyRows).toHaveLength(2);
    expect(bodyRows[0].textContent).toContain('SHP-OVER');
    expect(bodyRows[1].textContent).toContain('SHP-NORM');
    expect(host.textContent).toContain('计划出运日已过');

    // Switch language zh-CN -> en-US dynamically on list view
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    expect(host.textContent).toContain('Shipments');
    expect(host.textContent).toContain('Awaiting logistics');
    expect(host.textContent).not.toContain('货运管理');

    // Open ShipmentEditor and verify memoized sourceOptionsForShipment updates across language switches (Due <-> 交期)
    await click(getAllByRole(host, 'button', { name: 'Create New Shipment' })[0]);
    const srcSelect = getByRole(host, 'combobox', { name: 'Source Entry 1' }) as HTMLSelectElement;
    expect([...srcSelect.options].find(opt => opt.value === 'production:p')?.textContent).toContain('Due 2027-02-15');

    await act(async () => {
      setInterfaceLanguage('zh-CN');
    });
    expect([...srcSelect.options].find(opt => opt.value === 'production:p')?.textContent).toContain('交期 2027-02-15');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W37: splits contract incoterm/ports from order context (CIF/FOB/EXW/domestic) and auto-preselects single warehouse stock lot', async () => {
  const s = store.state!;
  s.orders[0].type = 'fabric';
  s.orderLines[0] = { ...s.orderLines[0], qty: 800, unit: '米', name: '成品精纺面料' };
  (s.orders[0] as any).governance = { status: 'approved', contract: { kind: 'external', poNumber: 'PO-DF-SHIP', incoterm: 'CIF 洛杉矶', deliveryPlace: '' } };
  s.fulfillment.purchases.push({
    id: 'po-df', code: 'CG-DF-1', orderId: 'o', lineId: 'l', kind: 'material', materialKind: 'fabric',
    domain: 'fabric', state: 'approved', quantity: 800, unit: '米', received: 800,
  } as any);
  s.fulfillment.stock.push({
    id: 'lot-only', orderId: 'o', lineId: 'l', purchaseId: 'po-df', name: '精纺成品批',
    unit: '米', quantity: 800, available: 800, locked: 0, location: 'A01', owner: '仓管', createdAt: '2026-10-10T00:00:00Z',
  } as any);
  s.fulfillment.shippingTerms.push({ orderId: 'o', consignee: 'Cedar DC', partialAllowed: true, mode: 'sea', confirmedAt: '2026-10-10', evidence: 'PO-DF-SHIP' } as any);
  store.workspace.shipmentStockOptions = [{ id: 'lot-only', lineId: 'l', name: '精纺成品批', location: 'A01', available: 800 }];

  // 1) Enter from OrderDetail with hasOrderContext + orderLineId: auto-preselects single warehouse stock lot AND splits CIF 洛杉矶
  act(() => root.render(<MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'shipments', section: 'order:o', customerId: 'c', orderLineId: 'l' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><MistPresentedErrorContext.Provider value={presentedError}><ShipmentsPage /></MistPresentedErrorContext.Provider></Nav.Provider></ToastProvider></MistRoot>));
  await click(getAllByRole(host, 'button', { name: '新建出运' })[0]);
  expect((getByRole(host, 'combobox', { name: '来源条目 1' }) as HTMLSelectElement).value).toBe('line:l');
  expect((getByRole(host, 'combobox', { name: '发货来源 1' }) as HTMLSelectElement).value).toBe('lot-only');
  await click(getByRole(host, 'button', { name: '下一步' }));
  expect((getByRole(host, 'combobox', { name: '贸易术语' }) as HTMLSelectElement).value).toBe('CIF');
  expect((getByRole(host, 'combobox', { name: '目的港' }) as HTMLSelectElement).value).toBe('洛杉矶');
  expect((getByRole(host, 'combobox', { name: '起运港' }) as HTMLSelectElement).value).toBe('');

  // 2) FOB 上海 with order context (no orderLineId preset -> selectLine also auto-preselects single stock lot)
  (s.orders[0] as any).governance = { status: 'approved', contract: { kind: 'external', poNumber: 'PO-DF-FOB', incoterm: 'FOB 上海', deliveryPlace: '' } };
  act(() => root.render(<MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'shipments', section: 'order:o', customerId: 'c' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><MistPresentedErrorContext.Provider value={presentedError}><ShipmentsPage /></MistPresentedErrorContext.Provider></Nav.Provider></ToastProvider></MistRoot>));
  await click(getAllByRole(host, 'button', { name: '新建出运' })[0]);
  act(() => fireEvent.change(getByRole(host, 'combobox', { name: '来源条目 1' }), { target: { value: 'line:l' } }));
  expect((getByRole(host, 'combobox', { name: '发货来源 1' }) as HTMLSelectElement).value).toBe('lot-only');
  typeInto(host.querySelector('input[type="number"]') as HTMLInputElement, '800');
  await click(getByRole(host, 'button', { name: '下一步' }));
  expect((getByRole(host, 'combobox', { name: '贸易术语' }) as HTMLSelectElement).value).toBe('FOB');
  expect((getByRole(host, 'combobox', { name: '起运港' }) as HTMLSelectElement).value).toBe('上海');
  expect((getByRole(host, 'combobox', { name: '目的港' }) as HTMLSelectElement).value).toBe('');

  // 3) Multiple warehouse lots: must NOT auto-preselect dispatchSource
  store.workspace.shipmentStockOptions = [
    { id: 'lot-1', lineId: 'l', name: '批次A', location: 'A01', available: 500 },
    { id: 'lot-2', lineId: 'l', name: '批次B', location: 'A02', available: 300 },
  ];
  await click(getByRole(host, 'button', { name: '上一步' }));
  act(() => fireEvent.change(getByRole(host, 'combobox', { name: '来源条目 1' }), { target: { value: '' } }));
  act(() => fireEvent.change(getByRole(host, 'combobox', { name: '来源条目 1' }), { target: { value: 'line:l' } }));
  expect((getByRole(host, 'combobox', { name: '发货来源 1' }) as HTMLSelectElement).value).toBe('');

  // 4) EXW 绍兴 with order context: sets incoterm=EXW and keeps both sea ports empty
  (s.orders[0] as any).governance = { status: 'approved', contract: { kind: 'external', poNumber: 'PO-DF-EXW', incoterm: 'EXW 绍兴', deliveryPlace: '' } };
  store.workspace.shipmentStockOptions = [{ id: 'lot-only', lineId: 'l', name: '精纺成品批', location: 'A01', available: 800 }];
  await click(getByRole(host, 'button', { name: '返回货运管理' }));
  await click(getByRole(document.body, 'button', { name: '放弃更改离开' }));
  await click(getAllByRole(host, 'button', { name: '新建出运' })[0]);
  act(() => fireEvent.change(getByRole(host, 'combobox', { name: '来源条目 1' }), { target: { value: 'line:l' } }));
  typeInto(host.querySelector('input[type="number"]') as HTMLInputElement, '800');
  await click(getByRole(host, 'button', { name: '下一步' }));
  expect((getByRole(host, 'combobox', { name: '贸易术语' }) as HTMLSelectElement).value).toBe('EXW');
  expect((getByRole(host, 'combobox', { name: '起运港' }) as HTMLSelectElement).value).toBe('');
  expect((getByRole(host, 'combobox', { name: '目的港' }) as HTMLSelectElement).value).toBe('');

  // 5) Domestic order context: never fills sea ports or FOB from domestic delivery method
  (s.orders[0] as any).tradeScope = 'domestic';
  (s.orders[0] as any).governance = { status: 'approved', contract: { kind: 'external', poNumber: 'DOM-1', incoterm: '送货到厂', deliveryPlace: '杭州' } };
  await click(getByRole(host, 'button', { name: '返回货运管理' }));
  await click(getByRole(document.body, 'button', { name: '放弃更改离开' }));
  await click(getAllByRole(host, 'button', { name: '新建出运' })[0]);
  act(() => fireEvent.change(getByRole(host, 'combobox', { name: '来源条目 1' }), { target: { value: 'line:l' } }));
  expect((getByRole(host, 'combobox', { name: '发货来源 1' }) as HTMLSelectElement).value).toBe('lot-only');
  typeInto(host.querySelector('input[type="number"]') as HTMLInputElement, '800');
  await click(getByRole(host, 'button', { name: '下一步' }));
  await click(getByRole(host, 'button', { name: '下一步' }));
  for (const name of ['拟发范围确认', '收货与贸易条款确认', '收款条件核对']) {
    await click(getByRole(host, 'checkbox', { name }));
  }
  await click(getByRole(host, 'button', { name: '提交后勤' }));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({
    type: 'fulfillment.shipments.save',
    payload: expect.objectContaining({ incoterm: '', portOfLoading: '', portOfDischarge: '' }),
  }), { expectedRevision: 0 });
});

it('W37: auto-preselects single warehouse stock lot when converting a direct-fabric shipping plan', async () => {
  const s = store.state!;
  s.orders[0].type = 'fabric';
  s.orderLines[0] = { ...s.orderLines[0], qty: 600, unit: '米', name: '精纺羊毛' };
  (s.orders[0] as any).governance = { status: 'approved', contract: { kind: 'external', poNumber: 'PO-SPL-DF', incoterm: 'FOB 宁波', deliveryPlace: '' } };
  s.fulfillment.purchases.push({
    id: 'po-spl-df', code: 'CG-SPL-DF', orderId: 'o', lineId: 'l', kind: 'material', materialKind: 'fabric',
    domain: 'fabric', state: 'approved', quantity: 600, unit: '米', received: 600,
  } as any);
  s.fulfillment.stock.push({
    id: 'lot-plan', orderId: 'o', lineId: 'l', purchaseId: 'po-spl-df', name: '精纺成品批',
    unit: '米', quantity: 600, available: 600, locked: 0, location: 'B02', owner: '仓管', createdAt: '2026-10-10T00:00:00Z',
  } as any);
  s.fulfillment.shippingTerms.push({ orderId: 'o', consignee: 'Cedar DC', partialAllowed: true, mode: 'sea', confirmedAt: '2026-10-10', evidence: 'PO-SPL-DF' } as any);
  (s.fulfillment as any).shippingPlans = [{
    id: 'spl-df-1', code: 'SPL-DF-001', customerId: 'c', customer: 'Cedar', domain: 'fabric',
    targetDate: '2027-01-15', consignee: 'Cedar DC', portOfDischarge: '', mode: 'sea',
    lines: [{ orderId: 'o', lineId: 'l', quantity: 600 }], note: '', state: 'planned',
    ownerId: 'biz', ownerName: '经办人', createdAt: '2026-10-10T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z',
  }];
  store.workspace.shipmentStockOptions = [{ id: 'lot-plan', lineId: 'l', name: '精纺成品批', location: 'B02', available: 600 }];

  act(() => root.render(<MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'shipments', section: 'plans' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><MistPresentedErrorContext.Provider value={presentedError}><ShipmentsPage /></MistPresentedErrorContext.Provider></Nav.Provider></ToastProvider></MistRoot>));
  await click(getByRole(host, 'tab', { name: /面料业务/ }));
  await click(getByRole(host, 'button', { name: '转正式出运办理', exact: true }));
  expect((getByRole(host, 'combobox', { name: '来源条目 1' }) as HTMLSelectElement).value).toBe('line:l');
  expect((getByRole(host, 'combobox', { name: '发货来源 1' }) as HTMLSelectElement).value).toBe('lot-plan');
  await click(getByRole(host, 'button', { name: '下一步' }));
  expect((getByRole(host, 'combobox', { name: '贸易术语' }) as HTMLSelectElement).value).toBe('FOB');
  expect((getByRole(host, 'combobox', { name: '起运港' }) as HTMLSelectElement).value).toBe('宁波');
});

it('W59A S2: denies logistics accept/return/pack/depart actions for a standard sales user holding orders:write and shipments:write without logistics:handle', () => {
  session.denied = new Set(['logistics:handle']);
  const req = shipment('sales-submitted', {
    state: 'preparing',
    handoff: { at: '2026-10-13T09:00:00Z', actor: '业务员', scope: true, terms: true, payment: true },
  });
  store.state!.fulfillment.shipments.push(req);
  render('sales-submitted');
  const detail = host.querySelector('[data-shipment-detail="sales-submitted"]') as HTMLElement;
  expect(detail.textContent).toContain('待物流接手');
  for (const forbidden of ['接手本票', '退回业务员', '分配装箱', '更新运输安排', '完成单证准备', '登记实际离港']) {
    expect(queryByRole(detail, 'button', { name: forbidden }), forbidden).toBeNull();
  }
  expect(getByRole(detail, 'button', { name: '编辑出运请求' })).toBeTruthy();
  expect(getByRole(detail, 'button', { name: '取消请求' })).toBeTruthy();
});

it('W67-Fix-B: guards packing summary totals against missing or non-finite net, gross and volume values', () => {
  const s = store.state!;
  s.fulfillment.shipments.push(shipment('pack-nan'));
  s.fulfillment.packing.push(
    { ...pack('pack-nan', 4), id: 'pk-valid', netWeight: 9, grossWeight: 10, volume: 0.2 },
    { ...pack('pack-nan', 6), id: 'pk-missing', netWeight: undefined as any, grossWeight: Number.NaN, volume: Number.POSITIVE_INFINITY },
  );
  render('pack-nan');
  const detail = host.querySelector('[data-shipment-detail="pack-nan"]') as HTMLElement;
  expect(detail.textContent).not.toContain('NaN');
  expect(detail.textContent).not.toContain('Infinity');
  expect(detail.textContent).toContain('9 / 10 kg');
  expect(detail.textContent).toContain('0.2 m³');
});

it('W78-Fix-B: warns on accepted edits, draft packing return, ownership hints, warehouse issue tooltip, plans return link, and unified status labels', async () => {
  const s = store.state!;
  // 1) Accepted shipment edit warning + draft packing return warning + awaiting acceptance tooltip
  s.fulfillment.shipments.push(
    shipment('acc', {
      handoff: { at: '2026-10-12T08:00:00Z', actor: '业务', scope: true, terms: true, payment: true },
      accepted: { at: '2026-10-12T09:00:00Z', actor: '后勤' },
    }),
    shipment('await-wh', {
      handoff: { at: '2026-10-12T08:00:00Z', actor: '业务', scope: true, terms: true, payment: true },
      lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity: 10, factoryConfirmedAt: '2026-10-09', sources: [{ kind: 'warehouse', stockId: 'st-1', quantity: 10 }] }],
    }),
    shipment('ret-biz', {
      state: 'preparing',
      handoff: { at: '2026-10-12T08:00:00Z', actor: '业务', scope: true, terms: true, payment: true },
      returned: { at: '2026-10-12T10:00:00Z', actor: '后勤', reason: '数量待核' },
    }),
    shipment('wh-dep', {
      state: 'ready',
      documentsSentAt: '2026-10-12T10:00:00Z',
      handoff: { at: '2026-10-12T08:00:00Z', actor: '业务', scope: true, terms: true, payment: true },
      accepted: { at: '2026-10-12T09:00:00Z', actor: '后勤' },
      lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity: 10, factoryConfirmedAt: '2026-10-09', sources: [{ kind: 'warehouse', stockId: 'st-1', quantity: 10 }] }],
    }),
    shipment('ready-go', {
      state: 'ready',
      documentsSentAt: '2026-10-12T10:00:00Z',
      handoff: { at: '2026-10-12T08:00:00Z', actor: '业务', scope: true, terms: true, payment: true },
      accepted: { at: '2026-10-12T09:00:00Z', actor: '后勤' },
    }),
  );
  s.fulfillment.packing.push(pack('acc', 10));
  s.fulfillment.customs.push(customs('wh-dep', 'cleared'), customs('ready-go', 'cleared'));
  s.fulfillment.documents.push({
    ...doc('ext-bl', 'wh-dep', 'BL', 'issued'),
    externalIssue: { issuer: 'MSC', at: '2026-10-12T11:00:00Z', evidence: '正本提单扫描件', actor: '单证' },
  } as any);

  // Return dialog warns about draft packing rows
  render('acc');
  await click(getByRole(host, 'button', { name: '退回业务员' }));
  expect(getByRole(document.body, 'dialog').textContent).toContain('确认退回将清除当前 1 条草稿装箱');
  await click(getByRole(document.body, 'button', { name: '取消' }));

  // Accepted shipment editor shows reset warning
  s.fulfillment.packing = [];
  store.state = { ...s };
  render('acc');
  await click(getByRole(host, 'button', { name: '编辑出运请求' }));
  expect(host.textContent).toContain('保存后将重置后勤接手状态');

  // Awaiting acceptance disables warehouse issue button with tooltip + intake owner hint for non-logistics
  session.denied = new Set(['logistics:handle']);
  render('await-wh');
  expect((getByRole(host, 'button', { name: /登记出库/ }) as HTMLButtonElement).title).toBe('请先由后勤接手本票');
  expect(host.textContent).toContain('待后勤接手');

  // Ready-to-depart owner hint for non-logistics + unified customs label & external doc status
  render('ready-go');
  expect(host.textContent).toContain('待后勤登记离港');
  expect(host.textContent).toContain('已放行');
  expect(host.textContent).not.toContain('已清关');

  // Returned banner owner hint for non-business user
  session.denied = new Set(['orders:write']);
  render('ret-biz');
  expect(host.textContent).toContain('待业务员重提');

  // Warehouse blocker hint & inventory link when user lacks inventory:write
  session.denied = new Set(['inventory:write']);
  render('wh-dep');
  expect(host.textContent).toContain('待仓库完成本票出库');
  expect(host.textContent).toContain('外部原件已归档');
  await click(getByRole(host, 'button', { name: '查看库存' }));
  expect(go).toHaveBeenCalledWith('inventory');

  // Plans tab with orderLineId shows 返回来源订单 and onOpenShipment drops section: 'plans'
  session.denied = new Set();
  (s.fulfillment as any).shippingPlans = [{
    id: 'sp-1', code: 'SP-1', domain: 'garment', customerId: 'c', customer: 'Cedar',
    lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity: 10 }],
    targetDate: '2026-12-20', mode: 'sea', state: 'converted', shipmentId: 'ready-go',
    ownerId: 'biz', ownerName: '经办人', createdAt: '2026-10-10T08:00:00Z', updatedAt: '2026-10-10T08:00:00Z',
  }];
  store.state = { ...s };
  go.mockReset();
  act(() => root.render(
    <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'shipments', section: 'plans', orderLineId: 'l' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><MistPresentedErrorContext.Provider value={presentedError}><ShipmentsPage /></MistPresentedErrorContext.Provider></Nav.Provider></ToastProvider></MistRoot>,
  ));
  await click(getByRole(host, 'button', { name: '返回来源订单' }));
  expect(go).toHaveBeenCalledWith('orders/detail', 'o', { customerId: 'c', section: 'garment', orderLineId: 'l' });
  go.mockReset();
  await click(getByRole(host, 'button', { name: /状态/ }));
  await click(getByRole(document.body, 'menuitemradio', { name: '全部' }));
  await click(getByRole(host, 'button', { name: '查看出运单' }));
  expect(go).toHaveBeenCalledWith('shipments', 'ready-go', {}, { keepScroll: true });
});

it('W78-Fix-R2 SF1: derives fabric domain when opening section plans with a fabric orderLineId even for a garment-preferring user', async () => {
  const s = store.state!;
  s.orders.push({ id: 'o-fab', code: 'SO-FAB-1', type: 'fabric', customerId: 'c-fab', customer: 'FabCo', currency: 'USD', amount: 200, governance: { status: 'approved', contract: { preShipmentPercent: 0 } } } as any);
  s.orderLines.push({ id: 'l-fab', orderId: 'o-fab', name: '棉斜纹', style: 'TW-1', img: 'coat', qty: 50, unit: '米', price: 4, made: 50, qc: 50 });
  s.fulfillment.shipments.push(shipment('g-1', { domain: 'garment' }), shipment('g-2', { domain: 'garment' }));
  (s.fulfillment as any).shippingPlans = [{
    id: 'sp-fab', code: 'SP-FAB-1', domain: 'fabric', customerId: 'c-fab', customer: 'FabCo',
    lines: [{ orderId: 'o-fab', lineId: 'l-fab', quantity: 50 }],
    targetDate: '2026-12-22', mode: 'sea', state: 'planned',
    ownerId: 'biz', ownerName: '经办人', createdAt: '2026-10-10T08:00:00Z', updatedAt: '2026-10-10T08:00:00Z',
  }];
  store.state = { ...s };
  localStorage.setItem('bambook.mist.domain-pref:biz:w', JSON.stringify({ last: 'garment', counts: { garment: 1, fabric: 0 }, updatedAt: Date.now() }));
  try {
    act(() => root.render(
      <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'shipments', section: 'plans', orderLineId: 'l-fab' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><MistPresentedErrorContext.Provider value={presentedError}><ShipmentsPage /></MistPresentedErrorContext.Provider></Nav.Provider></ToastProvider></MistRoot>,
    ));
    const fabricTab = getByRole(host, 'tab', { name: /面料业务/ });
    expect(fabricTab.getAttribute('aria-selected')).toBe('true');
    expect(host.textContent).toContain('SP-FAB-1');
    await click(getByRole(host, 'button', { name: '返回来源订单' }));
    expect(go).toHaveBeenCalledWith('orders/detail', 'o-fab', { customerId: 'c-fab', section: 'fabric', orderLineId: 'l-fab' });
  } finally {
    localStorage.clear();
  }
});

it('W80-Fix-A B8 & B9: distinguishes domestic invoice statuses (已作废/已驳回/已确认应收/待财务确认), shows 计划发货日已过, and exposes shipment handoff guide selectors', async () => {
  const s = store.state!;
  (s.orders[0] as any).tradeScope = 'domestic';
  s.orders[0].currency = 'CNY';
  s.orders[0].governance = { status: 'approved', contract: { kind: 'external', poNumber: 'DOM-B8', tradeScope: 'domestic' } } as any;
  s.fulfillment.shipments.push(shipment('shp-dom-b8', {
    code: 'SHP-DOM-B8',
    tradeScope: 'domestic',
    mode: 'domestic',
    portOfLoading: '',
    portOfDischarge: '',
    incoterm: '',
    plannedDate: '2026-10-01', // overdue relative to test clock 2026-10-13
    state: 'preparing',
    handoff: { at: '2026-10-10T08:00:00Z', actor: '业务', scope: true, terms: true, payment: true },
  }));
  s.invoices.push(
    { id: 'dvi-pending', code: 'DVI-001', orderId: 'o', order: 'SO-1', customer: 'Cedar', currency: 'CNY', amount: 20, open: 0, due: '2026-11-01', invoiceKind: 'domestic_vat', vatRate: 13, financeStatus: 'pending', domesticShipmentId: 'shp-dom-b8' } as any,
    { id: 'dvi-confirmed', code: 'DVI-002', orderId: 'o', order: 'SO-1', customer: 'Cedar', currency: 'CNY', amount: 20, open: 20, due: '2026-11-01', invoiceKind: 'domestic_vat', vatRate: 13, financeStatus: 'confirmed', domesticShipmentId: 'shp-dom-b8' } as any,
    { id: 'dvi-rejected', code: 'DVI-003', orderId: 'o', order: 'SO-1', customer: 'Cedar', currency: 'CNY', amount: 20, open: 0, due: '2026-11-01', invoiceKind: 'domestic_vat', vatRate: 13, financeStatus: 'rejected', domesticShipmentId: 'shp-dom-b8' } as any,
    { id: 'dvi-voided', code: 'DVI-004', orderId: 'o', order: 'SO-1', customer: 'Cedar', currency: 'CNY', amount: 20, open: 0, due: '2026-11-01', invoiceKind: 'domestic_vat', vatRate: 13, financeStatus: 'confirmed', voidedAt: '2026-10-12T00:00:00Z', domesticShipmentId: 'shp-dom-b8' } as any,
  );
  store.state = { ...s };

  render('shp-dom-b8');
  const detail = host.querySelector('[data-shipment-detail="shp-dom-b8"]') as HTMLElement;
  expect(detail.textContent).toContain('计划发货日已过');
  expect(detail.textContent).not.toContain('计划出运日已过');

  const invTable = getByRole(detail, 'table', { name: 'SHP-DOM-B8 国内发票' });
  expect(invTable.textContent).toContain('待财务确认');
  expect(invTable.textContent).toContain('已确认应收');
  expect(invTable.textContent).toContain('已驳回');
  expect(invTable.textContent).toContain('已作废');

  // Verify data-ai-guide selectors on key handoff buttons
  expect(detail.querySelector('[data-ai-guide="shipment-detail.accept"]')).toBeTruthy();
  expect(detail.querySelector('[data-ai-guide="shipment-detail.pack"]')).toBeTruthy();
  expect(detail.querySelector('[data-ai-guide="shipment-detail.logistics"]')).toBeTruthy();
  expect(detail.querySelector('[data-ai-guide="shipment-detail.ready"]')).toBeTruthy();
  expect(detail.querySelector('[data-ai-guide="shipment-detail.domestic-invoice"]')).toBeTruthy();
  // List header button
  render();
  expect(host.querySelector('[data-ai-guide="shipments.check-terms"]')).toBeTruthy();
});

it('W80-Fix-A B6: uses domestic delivery mode options and labels in 核对合同收货条款 for domestic orders', async () => {
  const s = store.state!;
  (s.orders[0] as any).tradeScope = 'domestic';
  s.orders[0].governance = { status: 'approved', contract: { kind: 'external', poNumber: 'DOM-PO-B6' } } as any;
  store.state = { ...s };

  render();
  await click(getByRole(host, 'button', { name: '核对合同收货条款' }));
  const orderSelect = getByRole(host, 'combobox', { name: '来源订单' }) as HTMLSelectElement;
  act(() => { orderSelect.value = 'o'; orderSelect.dispatchEvent(new Event('change', { bubbles: true })); });
  const modeSelect = getByRole(host, 'combobox', { name: '约定运输方式' }) as HTMLSelectElement;
  const optionValues = [...modeSelect.options].map(o => o.value);
  expect(optionValues).toContain('domestic');
  expect(optionValues).toContain('land');
  expect(modeSelect.value).toBe('domestic');
});

it('Wave 80 Red Team SF5: displays 国内水运 for domestic orders whose shipping terms use sea mode', async () => {
  const s = store.state!;
  (s.orders[0] as any).tradeScope = 'domestic';
  s.orders[0].currency = 'CNY';
  s.orders[0].governance = { status: 'approved', contract: { kind: 'external', poNumber: 'DOM-PO-SEA' } } as any;
  s.orders[0].handoffAt = '2026-10-10T08:00:00Z';
  s.productions.push({ id: 'p', code: 'PR-DOM', orderId: 'o', lineId: 'l', order: 'SO-1', name: '大衣', factory: 'F1', qty: 10, due: '2026-10-20', pct: 100, img: 'coat', col: 'done' });
  s.fulfillment.productionFacts.push({ productionId: 'p', sizes: [], revision: 1, completion: { id: 'comp-dom', quantity: 10, sizeQuantities: [], date: '2026-10-10', at: '2026-10-10T08:00:00Z', actor: '跟单', evidence: '完工', fileIds: [] } } as any);
  s.fulfillment.shippingTerms = [{ orderId: 'o', consignee: '南京仓', partialAllowed: true, mode: 'sea', confirmedAt: '2026-10-10', evidence: '内河驳船运输' }];
  store.state = { ...s };

  render();
  await click(getAllByRole(host, 'button', { name: '新建出运' })[0]);
  const select = getByRole(host, 'combobox', { name: '来源条目 1' }) as HTMLSelectElement;
  act(() => { select.value = 'production:p'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(host.textContent).toContain('国内交付方式');
  expect(host.textContent).toContain('国内水运');
  expect(host.textContent).not.toContain('国内物流直发');
});

it('W83-Fix-B: keeps plans tab active and highlights target plan without polluting execution drawer on plans deep link', () => {
  const s = store.state!;
  (s.fulfillment as any).shippingPlans = [
    {
      id: 'spl-deep-1',
      code: 'SPL-DEEP-01',
      customerId: 'c',
      customer: 'Cedar',
      domain: 'garment',
      targetDate: '2027-02-01',
      lines: [{ orderId: 'o', lineId: 'l', quantity: 5 }],
      state: 'converted',
      ownerId: 'biz',
      ownerName: '经办人',
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    },
  ];
  store.state = { ...s };
  act(() =>
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'shipments', section: 'plans', id: 'spl-deep-1' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <MistPresentedErrorContext.Provider value={presentedError}>
              <ShipmentsPage />
            </MistPresentedErrorContext.Provider>
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    ),
  );
  const plansTab = getByRole(host, 'tab', { name: /出运计划/ });
  expect(plansTab.getAttribute('aria-selected')).toBe('true');
  expect(queryByRole(document.body, 'dialog')).toBeNull();
  const planTable = getByRole(host, 'table', { name: '出运计划列表' });
  expect(planTable.textContent).toContain('SPL-DEEP-01');
  const selectedRow = planTable.querySelector('[aria-selected="true"], [data-selected="true"]');
  expect(selectedRow).toBeTruthy();
  expect(selectedRow!.textContent).toContain('SPL-DEEP-01');
});

it('W83-Fix-B RT: resets domainChoice and picked on route.section=plans without route.id', async () => {
  const s = store.state!;
  s.fulfillment.shipments.push(
    shipment('shp-garment-1', { domain: 'garment' }),
    shipment('shp-fabric-1', { domain: 'fabric' }),
  );
  store.state = { ...s };
  render('shp-fabric-1', 'list');
  const fabricTab = getByRole(host, 'tab', { name: /面料业务/ });
  await click(fabricTab);
  expect(fabricTab.getAttribute('aria-selected')).toBe('true');

  // Navigate to section:'plans' with garment orderLineId and NO route.id -> must clear domainChoice and picked
  act(() =>
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'shipments', section: 'plans', orderLineId: 'l' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <MistPresentedErrorContext.Provider value={presentedError}>
              <ShipmentsPage />
            </MistPresentedErrorContext.Provider>
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    ),
  );
  expect(getByRole(host, 'tab', { name: /出运计划/ }).getAttribute('aria-selected')).toBe('true');
  expect(getByRole(host, 'tab', { name: /成衣业务/ }).getAttribute('aria-selected')).toBe('true');
  expect(queryByRole(document.body, 'dialog')).toBeNull();
});

it('W85-Fix-A: allows opening domestic invoice dialog on departed/delivered domestic shipments while keeping cancelled, unauthorized, export, and other closed actions guarded', async () => {
  const s = store.state!;
  (s.orders[0] as any).tradeScope = 'domestic';
  s.orders[0].currency = 'CNY';
  s.orders[0].amount = 100;
  s.orders[0].due = '2026-11-30';
  s.orders[0].governance = { status: 'approved', contract: { kind: 'external', poNumber: 'DOM-W85', tradeScope: 'domestic' } } as any;
  s.orders.push({ id: 'o-exp', code: 'SO-EXP-1', type: 'garment', customerId: 'c', customer: 'Cedar', currency: 'USD', amount: 100, tradeScope: 'export', governance: { status: 'approved', contract: { kind: 'external', poNumber: 'EXP-W85', tradeScope: 'export' } } } as any);
  s.orderLines.push({ id: 'l-exp', orderId: 'o-exp', name: '导出大衣', style: 'EXP-1', img: 'coat', qty: 10, unit: '件', price: 10, made: 10, qc: 10 });

  s.fulfillment.shipments.push(
    shipment('shp-dom-dep', {
      code: 'SHP-DOM-DEP',
      tradeScope: 'domestic',
      mode: 'domestic',
      portOfLoading: '',
      portOfDischarge: '',
      incoterm: '',
      state: 'departed',
      departedAt: '2026-10-12T08:00:00Z',
    }),
    shipment('shp-dom-deliv', {
      code: 'SHP-DOM-DELIV',
      tradeScope: 'domestic',
      mode: 'domestic',
      portOfLoading: '',
      portOfDischarge: '',
      incoterm: '',
      state: 'departed',
      departedAt: '2026-10-12T08:00:00Z',
      arrival: { at: '2026-10-12T12:00:00Z', evidence: '已到达', actor: '后勤' },
      delivered: { at: '2026-10-12T15:00:00Z', receiver: '李四', evidence: '签收完成', actor: '后勤' },
    }),
    shipment('shp-dom-cancel', {
      code: 'SHP-DOM-CANCEL',
      tradeScope: 'domestic',
      mode: 'domestic',
      portOfLoading: '',
      portOfDischarge: '',
      incoterm: '',
      state: 'cancelled',
      cancelled: { at: '2026-10-12T09:00:00Z', actor: '业务', reason: '取消' } as any,
    }),
    shipment('shp-exp-dep', {
      code: 'SHP-EXP-DEP',
      tradeScope: 'export',
      mode: 'sea',
      state: 'departed',
      departedAt: '2026-10-12T08:00:00Z',
      lines: [{ orderId: 'o-exp', lineId: 'l-exp', quantity: 10, factoryConfirmedAt: '2026-10-09' }],
    }),
  );
  store.state = { ...s };

  // 1) Departed pure domestic shipment: button visible & opens dialog, other closed actions stay hidden
  render('shp-dom-dep');
  const depDetail = host.querySelector('[data-shipment-detail="shp-dom-dep"]') as HTMLElement;
  const depBtn = depDetail.querySelector('[data-ai-guide="shipment-detail.domestic-invoice"]') as HTMLButtonElement;
  expect(depBtn).toBeTruthy();
  expect(depDetail.querySelector('[data-ai-guide="shipment-detail.accept"]')).toBeNull();
  expect(depDetail.querySelector('[data-ai-guide="shipment-detail.pack"]')).toBeNull();
  expect(depDetail.querySelector('[data-ai-guide="shipment-detail.logistics"]')).toBeNull();
  expect(queryByRole(depDetail, 'button', { name: '取消请求' })).toBeNull();

  await click(depBtn);
  const dialog = getByRole(document.body, 'dialog');
  expect(dialog.textContent).toContain('开具国内含税发票');
  expect((getByRole(dialog, 'combobox', { name: '内销订单' }) as HTMLSelectElement).value).toBe('o');
  expect((getByRole(dialog, 'combobox', { name: '关联内销发运' }) as HTMLSelectElement).value).toBe('shp-dom-dep');
  await click(getByRole(dialog, 'button', { name: '开具国内发票' }));
  expect(store.run).toHaveBeenCalledTimes(1);
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({
    type: 'finance.domesticInvoice.issue',
    payload: expect.objectContaining({ orderId: 'o', shipmentId: 'shp-dom-dep', amount: 100 }),
  }), { expectedRevision: 0 });
  expect(queryByRole(document.body, 'dialog')).toBeNull();

  // 2) Delivered pure domestic shipment: button visible & opens dialog with shipment preselected
  render('shp-dom-deliv');
  const delivDetail = host.querySelector('[data-shipment-detail="shp-dom-deliv"]') as HTMLElement;
  const delivBtn = delivDetail.querySelector('[data-ai-guide="shipment-detail.domestic-invoice"]') as HTMLButtonElement;
  expect(delivBtn).toBeTruthy();
  await click(delivBtn);
  const delivDialog = getByRole(document.body, 'dialog');
  expect((getByRole(delivDialog, 'combobox', { name: '关联内销发运' }) as HTMLSelectElement).value).toBe('shp-dom-deliv');
  await click(getByRole(delivDialog, 'button', { name: '取消' }));

  // 3) Cancelled pure domestic shipment: button hidden
  render('shp-dom-cancel');
  const cancelDetail = host.querySelector('[data-shipment-detail="shp-dom-cancel"]') as HTMLElement;
  expect(cancelDetail.querySelector('[data-ai-guide="shipment-detail.domestic-invoice"]')).toBeNull();

  // 4) Export departed shipment: button never appears
  render('shp-exp-dep');
  const expDetail = host.querySelector('[data-shipment-detail="shp-exp-dep"]') as HTMLElement;
  expect(expDetail.querySelector('[data-ai-guide="shipment-detail.domestic-invoice"]')).toBeNull();

  // 5) Unauthorized (no invoices:write) on departed/delivered pure domestic shipment: button hidden
  session.denied.add('invoices:write');
  render('shp-dom-dep');
  expect((host.querySelector('[data-shipment-detail="shp-dom-dep"]') as HTMLElement).querySelector('[data-ai-guide="shipment-detail.domestic-invoice"]')).toBeNull();
  render('shp-dom-deliv');
  expect((host.querySelector('[data-shipment-detail="shp-dom-deliv"]') as HTMLElement).querySelector('[data-ai-guide="shipment-detail.domestic-invoice"]')).toBeNull();
});

it('W85-Fix-A RT: hides domestic invoice button on fully invoiced, returned, or ineligible/missing orders and preselects remaining order in multi-order shipments', async () => {
  const s = store.state!;
  const makeDomesticOrder = (id: string, code: string, patch: Record<string, any> = {}) => {
    s.orders.push({
      id, code, type: 'garment', customerId: 'c', customer: 'Cedar', currency: 'CNY', amount: 100, due: '2026-11-30',
      tradeScope: 'domestic',
      governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-' + code, tradeScope: 'domestic' } },
      ...patch,
    } as any);
    s.orderLines.push({ id: 'l-' + id, orderId: id, name: '内销大衣', style: 'ST-' + id, img: 'coat', qty: 10, unit: '件', price: 10, made: 10, qc: 10 });
  };
  const makeDomShipment = (id: string, orderIds: string[], patch: Partial<FulfillmentShipment> = {}) => {
    s.fulfillment.shipments.push(shipment(id, {
      code: id.toUpperCase(),
      tradeScope: 'domestic',
      mode: 'domestic',
      portOfLoading: '',
      portOfDischarge: '',
      incoterm: '',
      state: 'departed',
      departedAt: '2026-10-12T08:00:00Z',
      lines: orderIds.map(orderId => ({ orderId, lineId: 'l-' + orderId, quantity: 10, factoryConfirmedAt: '2026-10-09' })),
      ...patch,
    }));
  };

  // 1) Fully invoiced departed domestic shipment -> hidden
  makeDomesticOrder('o-full', 'SO-FULL');
  s.invoices.push({ id: 'inv-full', code: 'DVI-FULL', orderId: 'o-full', order: 'SO-FULL', customer: 'Cedar', currency: 'CNY', amount: 100, open: 100, due: '2026-11-30', invoiceKind: 'domestic_vat', vatRate: 13, financeStatus: 'confirmed' } as any);
  makeDomShipment('shp-full', ['o-full']);

  // 2) Returned domestic shipment -> hidden
  makeDomesticOrder('o-ret', 'SO-RET');
  makeDomShipment('shp-ret', ['o-ret'], {
    state: 'preparing',
    departedAt: undefined,
    handoff: { at: '2026-10-10T08:00:00Z', actor: '业务', scope: true, terms: true, payment: true },
    returned: { at: '2026-10-11T08:00:00Z', actor: '后勤', reason: '资料不全' },
  });

  // 3) Ineligible orders -> hidden
  makeDomesticOrder('o-cancelled', 'SO-CANCEL', { governance: { status: 'cancelled', contract: { kind: 'external', tradeScope: 'domestic' } } });
  makeDomShipment('shp-o-cancelled', ['o-cancelled']);
  makeDomesticOrder('o-cancel-pend', 'SO-CPEND', { governance: { status: 'approved', contract: { kind: 'external', tradeScope: 'domestic' }, cancellation: { status: 'pending' } } });
  makeDomShipment('shp-o-cancel-pend', ['o-cancel-pend']);
  makeDomesticOrder('o-unapproved', 'SO-UNAPP', { governance: { status: 'pending', contract: { kind: 'external', tradeScope: 'domestic' } } });
  makeDomShipment('shp-o-unapproved', ['o-unapproved']);
  makeDomesticOrder('o-internal', 'SO-INT', { governance: { status: 'approved', contract: { kind: 'internal', tradeScope: 'domestic' } } });
  makeDomShipment('shp-o-internal', ['o-internal']);
  makeDomesticOrder('o-replace', 'SO-REPL', { replacementSource: { claimId: 'clm-1' } });
  makeDomShipment('shp-o-replace', ['o-replace']);
  makeDomesticOrder('o-usd', 'SO-USD', { currency: 'USD' });
  makeDomShipment('shp-o-usd', ['o-usd']);
  makeDomShipment('shp-o-missing', ['o-does-not-exist']);

  // 4) Multi-order shipment: first order fully invoiced, second has remaining room -> visible & opens second order
  makeDomesticOrder('o-room', 'SO-ROOM');
  makeDomShipment('shp-multi', ['o-full', 'o-room']);

  store.state = { ...s };

  for (const hiddenId of [
    'shp-full',
    'shp-ret',
    'shp-o-cancelled',
    'shp-o-cancel-pend',
    'shp-o-unapproved',
    'shp-o-internal',
    'shp-o-replace',
    'shp-o-usd',
    'shp-o-missing',
  ]) {
    render(hiddenId);
    const d = host.querySelector(`[data-shipment-detail="${hiddenId}"]`) as HTMLElement;
    expect(d, `missing detail for ${hiddenId}`).toBeTruthy();
    expect(d.querySelector('[data-ai-guide="shipment-detail.domestic-invoice"]'), `expected button hidden for ${hiddenId}`).toBeNull();
  }

  render('shp-multi');
  const multiDetail = host.querySelector('[data-shipment-detail="shp-multi"]') as HTMLElement;
  const multiBtn = multiDetail.querySelector('[data-ai-guide="shipment-detail.domestic-invoice"]') as HTMLButtonElement;
  expect(multiBtn).toBeTruthy();
  await click(multiBtn);
  const dialog = getByRole(document.body, 'dialog');
  expect((getByRole(dialog, 'combobox', { name: '内销订单' }) as HTMLSelectElement).value).toBe('o-room');
  expect((getByRole(dialog, 'combobox', { name: '关联内销发运' }) as HTMLSelectElement).value).toBe('shp-multi');
});

it('W103: paginates shipment list at 20 rows per page and resets to page 1 on search', async () => {
  const s = store.state!;
  s.fulfillment.shipments = Array.from({ length: 23 }, (_, i) =>
    shipment(`shp-pg-${i + 1}`, {
      code: `SHP-${String(i + 1).padStart(3, '0')}`,
      plannedDate: `2099-01-${String((i % 28) + 1).padStart(2, '0')}`,
    }),
  );
  render();

  const table = () => getByRole(host, 'table', { name: '出运列表' });
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');
  expect(table().textContent).not.toContain('SHP-023');

  // 翻到第 2 页显示余下 3 条
  await click(getByRole(table(), 'button', { name: '下一页' }));
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(3);
  expect(table().textContent).toContain('SHP-023');
  expect(table().textContent).toContain('2 / 2');

  // 搜索筛选重置回第 1 页并隐藏分页器；清空搜索恢复 >20 条后页码必须仍是 1 / 2
  const search = host.querySelector<HTMLInputElement>('input[placeholder*="出运号"]')!;
  typeInto(search, 'SHP-023');
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(1);
  expect(queryByRole(table(), 'button', { name: '下一页' })).toBeNull();
  typeInto(search, '');
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');
});

it('W104: resets page 3 -> 1/2 instead of clamp-overriding to 2/2 when filtering 42->22, and clamps 22->20->21 to 1/2 without filter change', async () => {
  const s = store.state!;
  const grp = Array.from({ length: 22 }, (_, i) =>
    shipment(`shp-fx-grp-${i + 1}`, {
      code: `GRP-${String(i + 1).padStart(3, '0')}`,
      plannedDate: `2099-01-${String((i % 28) + 1).padStart(2, '0')}`,
    }),
  );
  const oth = Array.from({ length: 20 }, (_, i) =>
    shipment(`shp-fx-oth-${i + 1}`, {
      code: `OTH-${String(i + 1).padStart(3, '0')}`,
      plannedDate: `2099-02-${String((i % 28) + 1).padStart(2, '0')}`,
    }),
  );
  s.fulfillment.shipments = [...grp, ...oth];
  render();

  const table = () => getByRole(host, 'table', { name: '出运列表' });
  expect(table().textContent).toContain('1 / 3');
  await click(getByRole(table(), 'button', { name: '下一页' }));
  await click(getByRole(table(), 'button', { name: '下一页' }));
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(2);
  expect(table().textContent).toContain('3 / 3');

  const search = host.querySelector<HTMLInputElement>('input[placeholder*="出运号"]')!;
  typeInto(search, 'GRP-');
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');

  // 不改筛选：翻到 2 / 2 后数据从 22 缩至 20（clamp 到 1），再涨回 21 仍留 1 / 2
  await click(getByRole(table(), 'button', { name: '下一页' }));
  expect(table().textContent).toContain('2 / 2');
  store.state = { ...s, fulfillment: { ...s.fulfillment, shipments: [...grp.slice(0, 20), ...oth] } };
  render();
  expect(queryByRole(table(), 'button', { name: '下一页' })).toBeNull();
  store.state = { ...s, fulfillment: { ...s.fulfillment, shipments: [...grp.slice(0, 21), ...oth] } };
  render();
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');
});

it('W109: gates over-ship approval request on orders:write (disabled button, fail-closed handler, localized en-US hint)', async () => {
  const s = store.state!;
  s.orderLines[0].qty = 1000;
  (s.orders[0] as any).governance = { status: 'approved', contract: { overPercent: 3, shortPercent: 3, incoterm: 'FOB' } };
  s.productions.push({ id: 'p', code: 'PR-1', orderId: 'o', lineId: 'l', order: 'SO-1', name: '大衣', factory: '工厂', qty: 1050, due: '2026-11-01', pct: 100, img: 'coat', col: 'done' });
  s.fulfillment.shippingTerms.push({ orderId: 'o', consignee: 'Cedar DC', partialAllowed: true, mode: 'sea', confirmedAt: '2026-10-12', evidence: '合同' } as any);
  s.fulfillment.shipments.push(shipment('a', { lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity: 1000, factoryConfirmedAt: '2026-10-09' }] }));

  // Enter the editor and prepare an over-ship draft with reason filled
  render();
  await click(getByRole(host, 'button', { name: '新建出运' }));
  const select = getByRole(host, 'combobox', { name: '来源条目 1' }) as HTMLSelectElement;
  act(() => { select.value = 'production:p'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  typeInto(host.querySelector('input[type="number"]') as HTMLInputElement, '50');
  typeInto(getByRole(host, 'textbox', { name: '超量原因 COAT-1' }) as HTMLTextAreaElement, '客户要求多发补损');

  // Revoke orders:write for the same user (switching user id closes ShipmentEditor per W144 scope guard)
  session.denied = new Set(['orders:write']);
  store.state = { ...s };
  render();

  const hint = host.querySelector('[data-over-ship-permission-hint="l"]')!;
  expect(hint).not.toBeNull();
  expect(hint.textContent).toBe('当前账号没有订单写权限。');
  const requestBtn = getByRole(host, 'button', { name: '发起超量出运申请' }) as HTMLButtonElement;
  expect(requestBtn.disabled).toBe(true);
  expect(requestBtn.title).toBe('当前账号没有订单写权限。');

  // Clicking disabled button must not submit
  await click(requestBtn);
  expect(store.run).not.toHaveBeenCalled();

  // Directly invoking the React onClick handler must still fail closed
  const reactPropsKey = Object.keys(requestBtn).find(k => k.startsWith('__reactProps$'));
  expect(reactPropsKey).toBeTruthy();
  await act(async () => {
    (requestBtn as any)[reactPropsKey!].onClick?.({ preventDefault() {}, stopPropagation() {} });
  });
  expect(store.run).not.toHaveBeenCalled();

  // en-US mode: zero CJK leakage on the permission hint and tooltip
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    render();
    const enHint = host.querySelector('[data-over-ship-permission-hint="l"]')!;
    expect(enHint.textContent).toBe('This account does not have order write permission.');
    expect(enHint.textContent).not.toMatch(/[\u4e00-\u9fff]/);
    const enBtn = getByRole(host, 'button', { name: 'Initiate Excess Shipment Application' }) as HTMLButtonElement;
    expect(enBtn.disabled).toBe(true);
    expect(enBtn.title).toBe('This account does not have order write permission.');
    expect(enBtn.title).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    await act(async () => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }

  // Restore sales role with orders:write: hint disappears, button enables and submits normally
  session.id = 'biz';
  session.denied = new Set();
  store.state = { ...s };
  render();

  expect(host.querySelector('[data-over-ship-permission-hint="l"]')).toBeNull();
  const bizBtn = getByRole(host, 'button', { name: '发起超量出运申请' }) as HTMLButtonElement;
  expect(bizBtn.disabled).toBe(false);
  expect(bizBtn.title).toBe('');
  await click(bizBtn);
  expect(store.run).toHaveBeenCalledWith({
    type: 'order.governance.requestOverShip',
    payload: { orderId: 'o', lineId: 'l', quantity: 1050, reason: '客户要求多发补损' },
  }, { expectedRevision: 0 });
  expect(host.textContent).toContain('已发起超量出运申请');
});

it('W111-Fix: step-1 over-ship validation notice does not claim unsaved request, and hint reflects approved over-ship limit', async () => {
  const s = store.state!;
  s.orderLines[0].qty = 1200;
  s.orderLines[0].unit = '件';
  (s.orders[0] as any).governance = { status: 'approved', contract: { overPercent: 0, shortPercent: 0, incoterm: 'FOB' } };
  s.productions.push({ id: 'p-ov', code: 'PR-OV', orderId: 'o', lineId: 'l', order: 'SO-1', name: '大衣', factory: '工厂', qty: 1200, due: '2026-11-01', pct: 100, img: 'coat', col: 'done' });
  s.fulfillment.shippingTerms.push({ orderId: 'o', consignee: 'Cedar DC', partialAllowed: true, mode: 'sea', confirmedAt: '2026-10-12', evidence: '合同' } as any);

  // 1) Step-1 over-ship interception must NOT display "出运请求未保存"
  render();
  await click(host.querySelector('[data-ai-guide="shipments.create"]') as HTMLElement);
  const select = getByRole(host, 'combobox', { name: '来源条目 1' }) as HTMLSelectElement;
  act(() => { select.value = 'production:p-ov'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  typeInto(host.querySelector('input[type="number"]') as HTMLInputElement, '1240');
  await click(getByRole(host, 'button', { name: '下一步' }));
  expect(host.textContent).toContain('操作未完成');
  expect(host.textContent).not.toContain('出运请求未保存');
  expect(host.textContent).toContain('请先发起超量出运申请并等待批准');

  try {
    await act(async () => { setInterfaceLanguage('en-US'); await ensureEnglishCatalogue(); });
    render();
    expect(host.textContent).toContain('Action could not be completed');
    expect(host.textContent).not.toContain('Shipment request not saved');
  } finally {
    await act(async () => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }

  // 2) After manager approves over-ship limit 1,240, quantity hint reflects 1,240 limit in zh-CN and en-US
  (s.orderLines[0] as any).overShips = [{ id: 'os-1', status: 'approved', quantity: 1240, max: 1200, excess: 40, reason: '加单', requester: 'biz', requestedAt: '2026-10-12T00:00:00Z' }];
  store.state = { ...s };
  render();
  expect(host.textContent).toContain('剩余可排 1,240 件');
  expect(host.textContent).toContain('已批准上限 1,240 件');

  try {
    await act(async () => { setInterfaceLanguage('en-US'); await ensureEnglishCatalogue(); });
    render();
    const qtyHint = host.querySelector('.mist-field-hint, .mist-hint') || host;
    expect(qtyHint.textContent).toContain('Remaining 1,240 pcs · Approved Limit 1,240 pcs');
    expect(qtyHint.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    await act(async () => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }

  // 3) Unit "个" in en-US renders "pcs" without blank unit/double space, and empty unit omits extra whitespace
  for (const [unitValue, expectedHint] of [
    ['个', 'Total 1200 · Scheduled 0 · Shipped 0 · Remaining 1,240 pcs · Approved Limit 1,240 pcs'],
    ['', 'Total 1200 · Scheduled 0 · Shipped 0 · Remaining 1,240 · Approved Limit 1,240'],
  ] as const) {
    s.orderLines[0].unit = unitValue;
    store.state = { ...s };
    try {
      await act(async () => { setInterfaceLanguage('en-US'); await ensureEnglishCatalogue(); });
      render();
      const qtyHint = host.querySelector('.mist-field-hint, .mist-hint')!;
      expect(qtyHint.textContent).toBe(expectedHint);
      expect(qtyHint.textContent).not.toContain('  ');
      expect(qtyHint.textContent).toBe(qtyHint.textContent!.trim());
      expect(qtyHint.textContent).not.toMatch(/[\u4e00-\u9fff]/);
    } finally {
      await act(async () => { setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
    }
  }
  s.orderLines[0].unit = '件';
  store.state = { ...s };

  // 4) Non-zero departed shipment (1000) with approved limit (1240) gives remaining 240 without double deduction
  s.fulfillment.shipments.push(shipment('dep-1', { state: 'departed', lines: [{ orderId: 'o', lineId: 'l', productionId: 'p-ov', quantity: 1000, factoryConfirmedAt: '2026-10-09' }] }));
  store.state = { ...s };
  render();
  expect(host.textContent).toContain('总量 1200 · 已排 1000 · 已出 1000 · 剩余可排 240 件 · 已批准上限 1,240 件');
  // Remove departed shipment to test requestOverShip failure title cleanly before step-3 save failure
  s.fulfillment.shipments = s.fulfillment.shipments.filter(x => x.id !== 'dep-1');
  (s.orderLines[0] as any).overShips = [];
  store.state = { ...s };
  render();
  typeInto(getByRole(host, 'textbox', { name: '超量原因 COAT-1' }) as HTMLTextAreaElement, '客户加量');
  store.run.mockRejectedValueOnce(new Error('申请失败测试'));
  await click(getByRole(host, 'button', { name: '发起超量出运申请' }));
  expect(host.textContent).toContain('操作未完成');
  expect(host.textContent).not.toContain('出运请求未保存');
  expect(host.textContent).toContain('申请失败测试');

  // Restore approved over-ship limit and verify step-3 save failure switches title back to "出运请求未保存"
  (s.orderLines[0] as any).overShips = [{ id: 'os-1', status: 'approved', quantity: 1240, max: 1200, excess: 40, reason: '加单', requester: 'biz', requestedAt: '2026-10-12T00:00:00Z' }];
  store.state = { ...s };
  render();

  // 5) Actual save failure on step 3 still shows "出运请求未保存"
  await click(getByRole(host, 'button', { name: '下一步' }));
  for (const [name, value] of [['起运港', '上海'], ['目的港', '鹿特丹'], ['贸易术语', 'FOB']]) {
    act(() => fireEvent.change(getByRole(host, 'combobox', { name }), { target: { value } }));
  }
  await click(getByRole(host, 'button', { name: '下一步' }));
  for (const box of host.querySelectorAll('input[type="checkbox"]')) {
    await click(box as HTMLElement);
  }
  store.run.mockRejectedValueOnce(new Error('保存失败测试'));
  await click(getByRole(host, 'button', { name: '提交后勤' }));
  expect(host.textContent).toContain('出运请求未保存');
  expect(host.textContent).toContain('保存失败测试');
});

it('W122 S14/NIT-1/NIT-2: renders uiUnit("个") as pcs in dispatchOptions, toleranceNotices (with check.min unit), and PackingEditor with randomUUID fallback', async () => {
  const s = store.state!;
  s.orderLines = [{
    ...s.orderLines[0],
    id: 'l',
    orderId: 'o',
    style: 'BAG-1',
    name: 'Tote',
    qty: 1000,
    unit: '个',
  } as any];
  (s.orders[0] as any).governance = {
    contract: { incoterm: 'FOB', portOfLoading: '上海', portOfDischarge: '鹿特丹', overPercent: 5, shortPercent: 5, approved: { at: '2026-10-01T00:00:00Z', by: 'boss' } },
  };
  s.productions = [{
    id: 'p-bag', orderId: 'o', lineId: 'l', code: 'PR-BAG', order: 'SO-1', name: 'Tote', factory: 'F1', qty: 1000,
    due: '2026-10-20', pct: 100, img: 'coat', col: 'done',
  } as any];
  s.fulfillment.productionFacts = [{
    productionId: 'p-bag', sizes: [], revision: 1,
    completion: { quantity: 1000, at: '2026-10-09T08:00:00Z', actor: 'QC' },
  } as any];
  (s.fulfillment as any).stock = [{
    id: 'stk-1', orderId: 'o', lineId: 'l', productionId: 'p-bag', name: 'Tote lot',
    location: 'A-1', unit: '个', quantity: 500, available: 500,
  }];
  store.workspace.shipmentStockOptions = [{
    id: 'stk-1', lineId: 'l', productionId: 'p-bag', name: 'Tote lot', location: 'A-1', available: 500,
  }];
  store.state = { ...s };

  try {
    await act(async () => { await ensureEnglishCatalogue(); setInterfaceLanguage('en-US'); });
    render();
    await click(getAllByRole(host, 'button', { name: /New shipment/i })[0]);
    act(() => fireEvent.change(getByRole(host, 'combobox', { name: /Source Entry 1/i }), { target: { value: 'production:p-bag' } }));
    const dispatchSelect = getByRole(host, 'combobox', { name: /Dispatch|Shipping/i }) as HTMLSelectElement;
    const optionTexts = [...dispatchSelect.options].map(o => o.textContent || '');
    expect(optionTexts.some(t => t.includes('1000 pcs'))).toBe(true);
    expect(optionTexts.some(t => t.includes('500 pcs'))).toBe(true);
    expect(optionTexts.join(' ')).not.toContain('个');

    // Short-ship notice includes check.min unit
    act(() => fireEvent.change(dispatchSelect, { target: { value: 'factory' } }));
    const qtyInput = getByRole(host, 'spinbutton', { name: /Quantity/i }) as HTMLInputElement;
    typeInto(qtyInput, '900');
    const shortBanner = host.querySelector('[data-short-ship="l"]') as HTMLElement;
    expect(shortBanner).toBeTruthy();
    expect(shortBanner.textContent).toContain('900 pcs');
    expect(shortBanner.textContent).toContain('950 pcs');
    expect(shortBanner.textContent).not.toContain('个');

    // Over-ship notice includes numeric current shipment qty (not passed through uiText) and pcs unit
    typeInto(qtyInput, '1100');
    const overSection = host.querySelector('[data-over-ship="l"]') as HTMLElement;
    expect(overSection).toBeTruthy();
    expect(overSection.textContent).toContain('1100 pcs');
    expect(overSection.textContent).toContain('1100');
    expect(overSection.textContent).toContain('50 pcs');
    expect(overSection.textContent).not.toContain('个');

    // PackingEditor translates unit and works without crypto.randomUUID
    const existing = shipment('pk-en', {
      state: 'preparing',
      lines: [{ orderId: 'o', lineId: 'l', productionId: 'p-bag', quantity: 1000, factoryConfirmedAt: '2026-10-09' }],
    });
    s.fulfillment.shipments = [existing];
    store.state = { ...s };
    const origRandomUUID = crypto.randomUUID;
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      render('pk-en');
      await click(getByRole(host, 'button', { name: /Pack/i }));
      expect(host.querySelector('[data-packing-editor]')!.textContent).toContain('1000 pcs');
      expect(host.querySelector('[data-packing-editor]')!.textContent).not.toContain('个');
      await click(getByRole(host, 'button', { name: /Add Packing Line/i }));
      const qtyPackInputs = getAllByRole(host, 'spinbutton', { name: /（pcs）/i });
      expect(qtyPackInputs.length).toBe(2);
      expect([...host.querySelectorAll('.mist-suffix, .mist-input')].some(el => el.textContent?.includes('pcs'))).toBe(true);
    } finally {
      Object.defineProperty(crypto, 'randomUUID', { value: origRandomUUID, configurable: true });
    }
  } finally {
    await act(async () => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W122 RT: groupShipmentLines shallow-clones without mutating input lines, sources, or allocations', () => {
  const firstAlloc = { kind: 'factory' as const, quantity: 100 };
  const secondAlloc = { kind: 'factory' as const, quantity: 50 };
  const whAlloc = { kind: 'warehouse' as const, stockId: 'stk-1', quantity: 25 };
  const firstLine = { orderId: 'o1', lineId: 'l1', productionId: 'p1', quantity: 100, factoryConfirmedAt: '2026-10-01', sources: [firstAlloc] };
  const secondLine = { orderId: 'o1', lineId: 'l1', productionId: 'p1', quantity: 50, factoryConfirmedAt: '2026-10-05', sources: [secondAlloc] };
  const thirdLine = { orderId: 'o1', lineId: 'l1', productionId: 'p1', quantity: 25, factoryConfirmedAt: '2026-10-03', sources: [whAlloc] };
  const input = [firstLine, secondLine, thirdLine];
  const snapshot = structuredClone(input);

  const grouped = groupShipmentLines(input);
  expect(grouped).toHaveLength(1);
  expect(grouped[0].quantity).toBe(175);
  expect(grouped[0].factoryConfirmedAt).toBe('2026-10-05');
  expect(grouped[0].sources).toEqual([
    { kind: 'factory', quantity: 150 },
    { kind: 'warehouse', stockId: 'stk-1', quantity: 25 },
  ]);
  expect(grouped[0]).not.toBe(firstLine);
  expect(grouped[0].sources).not.toBe(firstLine.sources);
  expect(grouped[0].sources![0]).not.toBe(firstAlloc);
  expect(grouped[0].sources![1]).not.toBe(whAlloc);
  expect(input).toEqual(snapshot);
});

it('W144: locks opened expectedRevision for sent, cancel, return, factory handover, and omits missing revision', async () => {
  const s = store.state!;
  const f = s.fulfillment;
  f.shipments.push(
    shipment('w144-send', { state: 'ready', booking: 'BK-S' }),
    shipment('w144-cancel', { state: 'draft' }),
    shipment('w144-hand', {
      state: 'preparing',
      booking: 'BK-H',
      accepted: { at: '2026-10-13T09:00:00Z', actor: '后勤', actorId: 'biz' },
      handoff: { at: '2026-10-13T08:00:00Z', actor: '业务', actorId: 'biz', scope: true, terms: true, payment: true },
      lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity: 10, factoryConfirmedAt: '2026-10-09', sources: [{ kind: 'factory', quantity: 10 }] }],
    }),
  );
  f.documents.push(doc('pl-s', 'w144-send', 'PL'));
  f.packing.push(pack('w144-hand', 10));

  // 1. sent dialog: opened at rev 3, bg advances to 8, fails once, retry keeps rev 3
  store.workspace.revision = 3;
  store.run.mockRejectedValueOnce(new Error('409 conflict'));
  store.run.mockResolvedValueOnce({ result: {} });
  render('w144-send');
  await click(getByRole(host, 'button', { name: '登记已向客户发送CI/PL' }));
  const sentDialog = getByRole(document.body, 'dialog', { name: '登记已向客户发送 CI / PL' });
  store.workspace.revision = 8;
  render('w144-send');
  await click(getByRole(sentDialog, 'button', { name: '登记发送' }));
  expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'fulfillment.shipments.sent' }), { expectedRevision: 3 });
  await click(getByRole(sentDialog, 'button', { name: '登记发送' }));
  expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'fulfillment.shipments.sent' }), { expectedRevision: 3 });

  // 2. cancel dialog: opened at rev 8, bg advances to 11 -> sends 8
  store.run.mockReset(); store.run.mockResolvedValueOnce({ result: {} });
  render('w144-cancel');
  await click(getByRole(host, 'button', { name: '取消请求' }));
  const cancelDialog = getByRole(document.body, 'dialog', { name: '取消本次出运请求' });
  typeInto(getByRole(cancelDialog, 'textbox', { name: '取消原因' }) as HTMLTextAreaElement, '计划变更');
  store.workspace.revision = 11;
  render('w144-cancel');
  await click(getByRole(cancelDialog, 'button', { name: '确认取消' }));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'fulfillment.shipments.cancel' }), { expectedRevision: 8 });

  // 3. factoryHandover dialog: opened at rev 11, bg advances to 14 -> sends 11
  store.run.mockReset(); store.run.mockResolvedValueOnce({ result: {} });
  render('w144-hand');
  await click(getByRole(host, 'button', { name: '登记工厂交运' }));
  const handDialog = getByRole(document.body, 'dialog', { name: '登记工厂交运' });
  typeInto(getByRole(handDialog, 'textbox', { name: '交运依据' }) as HTMLTextAreaElement, '工厂签收单');
  store.workspace.revision = 14;
  render('w144-hand');
  await click(getByRole(handDialog, 'button', { name: '确认交运' }));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'fulfillment.shipments.factoryHandover' }), { expectedRevision: 11 });

  // 4. return dialog: opened at rev 14, bg advances to 17 -> sends 14
  store.run.mockReset(); store.run.mockResolvedValueOnce({ result: {} });
  render('w144-hand');
  await click(getByRole(host, 'button', { name: '退回业务员' }));
  const retDialog = getByRole(document.body, 'dialog', { name: '退回业务员修改' });
  typeInto(getByRole(retDialog, 'textbox', { name: '退回原因' }) as HTMLTextAreaElement, '数量需重核');
  store.workspace.revision = 17;
  render('w144-hand');
  await click(getByRole(retDialog, 'button', { name: '确认退回' }));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'fulfillment.shipments.return' }), { expectedRevision: 14 });

  // 5. missing revision omits options (single-arg call)
  store.run.mockReset(); store.run.mockResolvedValueOnce({ result: {} });
  (store.workspace as any).revision = undefined;
  render('w144-cancel');
  await click(getByRole(host, 'button', { name: '取消请求' }));
  const legacyDialog = getByRole(document.body, 'dialog', { name: '取消本次出运请求' });
  typeInto(getByRole(legacyDialog, 'textbox', { name: '取消原因' }) as HTMLTextAreaElement, '兼容旧版');
  await click(getByRole(legacyDialog, 'button', { name: '确认取消' }));
  expect(store.run).toHaveBeenCalledTimes(1);
  expect(store.run.mock.calls[0]).toHaveLength(1);
});

it('W144: ShipmentEditor.requestOverShip advances revision monotonically on receipt and consumes stale revision when receipt omits revision', async () => {
  const s = store.state!;
  s.orderLines[0].qty = 1000;
  (s.orders[0] as any).governance = { status: 'approved', contract: { overPercent: 3, shortPercent: 3, incoterm: 'FOB' } };
  s.productions.push({ id: 'p', code: 'PR-1', orderId: 'o', lineId: 'l', order: 'SO-1', name: '大衣', factory: '工厂', qty: 1050, due: '2026-11-01', pct: 100, img: 'coat', col: 'done' });
  s.fulfillment.productionFacts.push({ productionId: 'p', sizes: [], revision: 1 });
  s.fulfillment.shippingTerms.push({ orderId: 'o', consignee: 'Cedar', partialAllowed: true, mode: 'sea', confirmedAt: '2026-10-10', evidence: '合同' } as any);
  s.fulfillment.shipments.push(shipment('w144-existing', { lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity: 1000, factoryConfirmedAt: '2026-10-09' }] }));
  store.workspace.revision = 5;
  store.run
    .mockResolvedValueOnce({ revision: 7, result: {} })
    .mockResolvedValueOnce({ result: {} })
    .mockResolvedValueOnce({ result: {} });

  render();
  await click(getByRole(host, 'button', { name: '新建出运' }));
  const select = getByRole(host, 'combobox', { name: '来源条目 1' }) as HTMLSelectElement;
  act(() => { select.value = 'production:p'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  typeInto(host.querySelector('input[type="number"]') as HTMLInputElement, '50');
  typeInto(getByRole(host, 'textbox', { name: '超量原因 COAT-1' }) as HTMLTextAreaElement, '多发补损');

  const btn = () => getByRole(host, 'button', { name: '发起超量出运申请' });
  // 1st click: sends rev 5, receipt returns 7
  await click(btn());
  expect(store.run).toHaveBeenNthCalledWith(1, expect.objectContaining({ type: 'order.governance.requestOverShip' }), { expectedRevision: 5 });

  // Stale render (rev 6 < ack 7): still sends 7 (never regresses); receipt omits revision -> consumes 7
  store.workspace.revision = 6;
  render();
  await click(btn());
  expect(store.run).toHaveBeenNthCalledWith(2, expect.objectContaining({ type: 'order.governance.requestOverShip' }), { expectedRevision: 7 });

  // Immediate repeat with unchanged workspace.revision (6) -> 7 was consumed, omits expectedRevision
  await click(btn());
  expect(store.run).toHaveBeenCalledTimes(3);
  expect(store.run.mock.calls[2]).toHaveLength(1);
});

it('W144 R2: consumed revision survives stale 6/7 refreshes, clears on >7, and ShipmentEditor.save uses monotonic ackRevision', async () => {
  const s = store.state!;
  s.orderLines[0].qty = 1000;
  (s.orders[0] as any).governance = { status: 'approved', contract: { overPercent: 3, shortPercent: 3, incoterm: 'FOB' } };
  s.productions.push({ id: 'p', code: 'PR-1', orderId: 'o', lineId: 'l', order: 'SO-1', name: '大衣', factory: '工厂', qty: 1050, due: '2026-11-01', pct: 100, img: 'coat', col: 'done' });
  s.fulfillment.productionFacts.push({ productionId: 'p', sizes: [], revision: 1 });
  s.fulfillment.shippingTerms.push({ orderId: 'o', consignee: 'Cedar', partialAllowed: true, mode: 'sea', confirmedAt: '2026-10-10', evidence: '合同' } as any);
  s.fulfillment.shipments.push(shipment('w144-r2-existing', { lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity: 1000, factoryConfirmedAt: '2026-10-09' }] }));
  store.workspace.revision = 5;
  store.run
    .mockResolvedValueOnce({ revision: 7, result: {} })
    .mockResolvedValueOnce({ result: {} })
    .mockResolvedValueOnce({ result: {} })
    .mockResolvedValueOnce({ result: {} })
    .mockResolvedValueOnce({ result: {} });

  render();
  await click(getByRole(host, 'button', { name: '新建出运' }));
  const select = getByRole(host, 'combobox', { name: '来源条目 1' }) as HTMLSelectElement;
  act(() => { select.value = 'production:p'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  typeInto(host.querySelector('input[type="number"]') as HTMLInputElement, '50');
  typeInto(getByRole(host, 'textbox', { name: '超量原因 COAT-1' }) as HTMLTextAreaElement, '多发补损');

  const btn = () => getByRole(host, 'button', { name: '发起超量出运申请' });
  // 1st click: rev 5 -> receipt returns 7
  await click(btn());
  expect(store.run).toHaveBeenNthCalledWith(1, expect.objectContaining({ type: 'order.governance.requestOverShip' }), { expectedRevision: 5 });

  // 2nd click: stale rev 6 -> still sends 7; receipt omits revision -> consumes 7
  store.workspace.revision = 6;
  render();
  await click(btn());
  expect(store.run).toHaveBeenNthCalledWith(2, expect.objectContaining({ type: 'order.governance.requestOverShip' }), { expectedRevision: 7 });

  // 3rd click: stale refresh to 7 (equal to consumed 7) -> MUST NOT resend 7
  store.workspace.revision = 7;
  render();
  await click(btn());
  expect(store.run.mock.calls[2]).toHaveLength(1);

  // 4th click: stale regression back to 6 (< consumed 7) -> MUST NOT resend 6 or 7
  store.workspace.revision = 6;
  render();
  await click(btn());
  expect(store.run.mock.calls[3]).toHaveLength(1);

  // 5th click: genuine advance to 8 (> consumed 7) -> clears consumed and sends 8
  store.workspace.revision = 8;
  render();
  await click(btn());
  expect(store.run).toHaveBeenNthCalledWith(5, expect.objectContaining({ type: 'order.governance.requestOverShip' }), { expectedRevision: 8 });

  // Now verify ShipmentEditor.save() reuses ackRevisionRef when workspace.revision lags behind receipt
  store.run.mockReset();
  store.run.mockResolvedValueOnce({ revision: 9, result: {} });
  store.run.mockResolvedValueOnce({ result: {} });
  store.workspace.revision = 5;
  act(() => root.unmount());
  root = createRoot(host);
  render();
  await click(getByRole(host, 'button', { name: '新建出运' }));
  const select2 = getByRole(host, 'combobox', { name: '来源条目 1' }) as HTMLSelectElement;
  act(() => { select2.value = 'production:p'; select2.dispatchEvent(new Event('change', { bubbles: true })); });
  typeInto(host.querySelector('input[type="number"]') as HTMLInputElement, '50');
  typeInto(getByRole(host, 'textbox', { name: '超量原因 COAT-1' }) as HTMLTextAreaElement, '补发申请');
  await click(getByRole(host, 'button', { name: '发起超量出运申请' }));
  expect(store.run).toHaveBeenNthCalledWith(1, expect.objectContaining({ type: 'order.governance.requestOverShip' }), { expectedRevision: 5 });

  // Reduce quantity within allowed limit (<=30) while workspace.revision lags at 6 (< ack 9) -> save sends expectedRevision: 9
  store.workspace.revision = 6;
  render();
  typeInto(host.querySelector('input[type="number"]') as HTMLInputElement, '20');
  await click(getByRole(host, 'button', { name: '下一步' }));
  act(() => {
    for (const name of ['起运港', '目的港', '贸易术语']) {
      const sel = getByRole(host, 'combobox', { name }) as HTMLSelectElement;
      if (!sel.value && sel.options.length > 1) {
        fireEvent.change(sel, { target: { value: sel.options[1].value } });
      }
    }
  });
  await click(getByRole(host, 'button', { name: '下一步' }));
  for (const box of host.querySelectorAll('input[type="checkbox"]')) {
    await click(box as HTMLElement);
  }
  await click(getByRole(host, 'button', { name: '提交后勤' }));
  expect(store.run).toHaveBeenNthCalledWith(2, expect.objectContaining({ type: 'fulfillment.shipments.save' }), { expectedRevision: 9 });
});

it('W144 R2: scope switch A->B->A closes ShipmentEditor and PackingEditor and resets actionLock', async () => {
  const s = store.state!;
  s.fulfillment.shipments.push(shipment('w144-r2-ship'));

  // Open PackingEditor in workspace A
  store.workspace = { ...store.workspace, id: 'ws-a', revision: 4 };
  render('w144-r2-ship');
  await click(getByRole(host, 'button', { name: '分配装箱' }));
  expect(host.querySelector('[data-packing-editor]')).not.toBeNull();

  // Switch workspace A -> B: PackingEditor must close immediately
  store.workspace = { ...store.workspace, id: 'ws-b', revision: 1 };
  render('w144-r2-ship');
  expect(host.querySelector('[data-packing-editor]')).toBeNull();

  // Switch back B -> A: PackingEditor stays closed
  store.workspace = { ...store.workspace, id: 'ws-a', revision: 4 };
  render('w144-r2-ship');
  expect(host.querySelector('[data-packing-editor]')).toBeNull();

  // Open ShipmentEditor in A -> switch to B -> closes immediately
  await click(getByRole(host, 'button', { name: '编辑出运请求' }));
  expect(host.textContent).toContain('编辑出运请求');
  store.workspace = { ...store.workspace, id: 'ws-b', revision: 2 };
  render('w144-r2-ship');
  expect(host.querySelector('[data-shipment-detail="w144-r2-ship"]')).not.toBeNull();

  // Reset workspace id to 'w' default
  store.workspace = { ...store.workspace, id: 'w', revision: 0 };
});

it('W178: PackingEditor guards unmount after save, falls back missing orderLine to 来源条目, and preserves fabricColor label in en-US', async () => {
  // 1) Unmount guard during in-flight PackingEditor.save()
  let rejectSave!: (reason?: unknown) => void;
  store.state!.fulfillment.shipments.push(shipment('w178-unmount-ship'));
  store.workspace = { ...store.workspace, id: 'ws-u', revision: 3 };
  render('w178-unmount-ship');
  await click(getByRole(host, 'button', { name: '分配装箱' }));
  expect(host.querySelector('[data-packing-editor]')).not.toBeNull();
  typeInto(getByRole(host, 'spinbutton', { name: '净重' }) as HTMLInputElement, '9');
  typeInto(getByRole(host, 'spinbutton', { name: '毛重' }) as HTMLInputElement, '10');
  typeInto(getByRole(host, 'spinbutton', { name: '体积' }) as HTMLInputElement, '0.1');
  store.run.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSave = reject; }));
  await click(getByRole(host, 'button', { name: '保存装箱分配' }));
  expect(store.run).toHaveBeenCalledTimes(1);
  // Unmount before rejection settles -> must not warn or update unmounted state
  const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  act(() => { root.unmount(); });
  await act(async () => { rejectSave(new Error('晚到的错误')); });
  expect(errSpy).not.toHaveBeenCalled();
  errSpy.mockRestore();

  // 2) Missing orderLine fallback -> '来源条目', never 'undefined · undefined'
  root = createRoot(host);
  store.state!.fulfillment.shipments.push(shipment('w178-missing-line', {
    lines: [{ orderId: 'o', lineId: 'missing-line', productionId: 'missing-prod', quantity: 5, factoryConfirmedAt: '2026-10-09' }],
  }));
  render('w178-missing-line');
  await click(getByRole(host, 'button', { name: '分配装箱' }));
  const sourceSelect = getByRole(host, 'combobox', { name: '装箱来源条目' }) as HTMLSelectElement;
  expect(sourceSelect.options[0].textContent).toBe('来源条目');
  expect(sourceSelect.options[0].textContent).not.toContain('undefined');
  expect(host.textContent).toContain('来源条目：已分配');
  expect(host.textContent).not.toContain('undefined：已分配');

  // 3) fabricColor options keep preserveLabel in en-US (colliding dict key '确认关闭' stays verbatim)
  await ensureEnglishCatalogue();
  setInterfaceLanguage('en-US');
  try {
    store.state!.orders.push({ id: 'o-fab-178', code: 'SO-FAB-178', type: 'fabric', customerId: 'c', customer: '确认关闭', currency: 'USD', amount: 100, governance: { contract: { preShipmentPercent: 0 } } } as any);
    store.state!.orderLines.push({
      id: 'l-fab-178', orderId: 'o-fab-178', name: '斜纹布', style: 'FAB-178', img: 'fabric', qty: 10, unit: '米', price: 10, made: 10, qc: 10,
      breakdown: { kind: 'fabric', rows: [{ color: '确认关闭', quantity: 10 }] },
    } as any);
    store.state!.fulfillment.shipments.push(shipment('w178-fab-ship', {
      domain: 'fabric',
      customer: '确认关闭',
      lines: [{ orderId: 'o-fab-178', lineId: 'l-fab-178', quantity: 10, factoryConfirmedAt: '2026-10-09' }],
    }));
    act(() => { root.unmount(); });
    root = createRoot(host);
    render('w178-fab-ship');
    await click(getByRole(host, 'button', { name: 'Assigned for packing' }));
    const colorSelect = getByRole(host, 'combobox', { name: /· 1$/ }) as HTMLSelectElement;
    const optionTexts = Array.from(colorSelect.options).map(o => o.textContent);
    expect(optionTexts).toContain('确认关闭');
    expect(optionTexts).not.toContain('Confirm close');
    // Verify ShipmentEditor PageHeader description keeps dynamic customer verbatim when opened from orderId context
    act(() => { root.unmount(); });
    root = createRoot(host);
    act(() => root.render(
      <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'shipments', section: 'order:o-fab-178' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
        <MistPresentedErrorContext.Provider value={presentedError}><ShipmentsPage /></MistPresentedErrorContext.Provider>
      </Nav.Provider></ToastProvider></MistRoot>,
    ));
    await click(getAllByRole(host, 'button', { name: 'Create New Shipment' })[0]);
    const header = host.querySelector('.mist-page-head') as HTMLElement;
    expect(header.textContent).toContain('SO-FAB-178 · 确认关闭');
    expect(header.textContent).not.toContain('Confirm close');
  } finally {
    setInterfaceLanguage('zh-CN');
    store.workspace = { ...store.workspace, id: 'w', revision: 0 };
  }
});

it('W5-C: surfaces domestic invoice banner & clickable invoice link, export in-page CI/customs creation, and issued CI receivables jump', async () => {
  const s = store.state!;
  // 1) Pure domestic departed shipment without invoice -> banner puts 开具国内发票 first
  s.orders.push({
    id: 'o-dom-w5c', code: 'SO-DOM-W5C', type: 'garment', tradeScope: 'domestic',
    customerId: 'c', customer: '内销甲', currency: 'CNY', amount: 1000,
    governance: { status: 'approved', contract: { kind: 'external' } },
  } as any);
  s.orderLines.push({ id: 'l-dom-w5c', orderId: 'o-dom-w5c', name: '外套', style: 'DM-1', img: 'coat', qty: 10, unit: '件', price: 100, made: 10, qc: 10 } as any);
  s.fulfillment.shipments.push(shipment('shp-dom-w5c', {
    tradeScope: 'domestic',
    state: 'departed',
    departedAt: '2026-10-14T08:00:00Z',
    customer: '内销甲',
    lines: [{ orderId: 'o-dom-w5c', lineId: 'l-dom-w5c', quantity: 10 }],
  }));
  render('shp-dom-w5c');
  const domDetail = host.querySelector('[data-shipment-detail="shp-dom-w5c"]') as HTMLElement;
  const domBanner = domDetail.querySelector('[data-shipment-next-banner]') as HTMLElement;
  const bannerButtons = [...domBanner.querySelectorAll('button')].map(b => b.textContent?.trim());
  expect(bannerButtons[0]).toBe('开具国内发票');

  // When a domestic invoice exists, its code is clickable and jumps to go('invoices', inv.id)
  s.invoices.push({
    id: 'inv-dom-w5c', code: 'DI-W5C-01', orderId: 'o-dom-w5c', order: 'SO-DOM-W5C',
    customer: '内销甲', amount: 1000, open: 1000, currency: 'CNY', due: '2026-11-30',
    invoiceKind: 'domestic_vat', vatRate: 13,
  } as any);
  store.state = { ...s };
  render('shp-dom-w5c');
  go.mockClear();
  const invLink = getByRole(host, 'button', { name: 'DI-W5C-01' });
  await click(invLink);
  expect(go).toHaveBeenCalledWith('invoices', 'inv-dom-w5c');

  // 2) Export preparing shipment (accepted + booked + packed) missing CI/PL -> banner generates CI in-page
  s.settings.companyProfile = { legalName: '示例贸易有限公司' } as any;
  s.fulfillment.shipments.push(shipment('shp-exp-w5c', {
    state: 'preparing',
    accepted: { at: '2026-10-13T09:00:00Z', actor: '后勤', actorId: 'biz' },
    handoff: { at: '2026-10-13T08:00:00Z', actor: '业务', actorId: 'biz', scope: true, terms: true, payment: true },
    booking: 'BK-W5C',
  } as any));
  s.fulfillment.packing.push(pack('shp-exp-w5c', 10));
  store.state = { ...s };
  store.run.mockReset();
  store.run.mockResolvedValue({ result: {} });
  act(() => { root.unmount(); });
  root = createRoot(host);
  render('shp-exp-w5c');
  const expDetail = host.querySelector('[data-shipment-detail="shp-exp-w5c"]') as HTMLElement;
  const expBanner = expDetail.querySelector('[data-shipment-next-banner]') as HTMLElement;
  expect(getByRole(expBanner, 'button', { name: '立即生成 CI' })).toBeTruthy();
  await click(getByRole(expBanner, 'button', { name: '立即生成 CI' }));
  const ciGenDialog = getByRole(document.body, 'dialog');
  await click(ciGenDialog.querySelector<HTMLButtonElement>('button[data-variant="primary"]')!);
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'fulfillment.documents.generate', payload: expect.objectContaining({ shipmentId: 'shp-exp-w5c', type: 'CI' }) }), expect.anything());

  // With ready + documentsSentAt + issued CI (linked to invoice) & PL, banner promotes in-page customs draft & CI row offers 查看应收
  const expShip = s.fulfillment.shipments.find(x => x.id === 'shp-exp-w5c')!;
  expShip.state = 'ready';
  expShip.documentsSentAt = '2026-10-13T10:00:00Z';
  s.fulfillment.documents.push(
    { ...doc('ci-w5c', 'shp-exp-w5c', 'CI'), status: 'issued', invoiceId: 'inv-ci-w5c' } as any,
    { ...doc('pl-w5c', 'shp-exp-w5c', 'PL'), status: 'issued' } as any,
  );
  store.state = { ...s };
  store.run.mockReset();
  store.run.mockResolvedValue({ result: { id: 'cus-new' } });
  render('shp-exp-w5c');
  const expDetail2 = host.querySelector('[data-shipment-detail="shp-exp-w5c"]') as HTMLElement;
  const expBanner2 = expDetail2.querySelector('[data-shipment-next-banner]') as HTMLElement;
  await click(getByRole(expBanner2, 'button', { name: '建立报关草稿' }));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'fulfillment.customs.save', payload: expect.objectContaining({ shipmentId: 'shp-exp-w5c', status: 'draft' }) }), expect.anything());
  go.mockClear();
  await click(getByRole(expDetail2, 'button', { name: '查看应收' }));
  expect(go).toHaveBeenCalledWith('invoices', 'inv-ci-w5c');
});
