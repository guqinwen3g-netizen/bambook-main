// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {fireEvent,getAllByRole,getByRole,queryByRole} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../../services/interfaceLanguage';
import {createMistState,type MistState} from '../../../../../server/src/shared/mistWorkspace';
import type {FulfillmentSample} from '../../../../../server/src/shared/mistFulfillment';
import {confirmShippingSampleBasis,shippingSampleSourceSnapshot} from '../../../../../server/src/shared/mistShipmentSampleCustody';
import {Nav} from '../../nav';
import {MistPresentedErrorContext} from '../../runtime/errorPresentation';
const store=vi.hoisted(()=>({state:null as MistState|null,workspace:{id:'workspace',revision:1},loading:false,error:'',saving:false,pending:null,run:vi.fn(),refresh:vi.fn(),uploadFile:vi.fn(),downloadFile:vi.fn()}));
const write=vi.hoisted(()=>({allowed:true,denied:new Set<string>()}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>store}));
vi.mock('../../runtime/auth', () => { const useMistSession = ()=>({user:{id:'sales',displayName:'业务员'},sessionKey:'s',hasPermission:(scope:string)=>write.allowed&&!write.denied.has(scope),canAccessView:()=>true}); return { useMistSession, useOptionalMistSession: useMistSession }; });
import {parseOptionalSampleFeeAmount,SamplesPage} from './SamplesPage';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLElement,root:Root;let presentedError:string|undefined;const go=vi.fn();
function render(id?:string,context:Record<string,string>={}){act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'samples',id,...context},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><MistPresentedErrorContext.Provider value={presentedError}><SamplesPage/></MistPresentedErrorContext.Provider></Nav.Provider></ToastProvider></MistRoot>));}
const version={kind:'version' as const,devId:'dev',versionId:'ver'};
function shippingCustodyFixture(){
 const state=store.state!;state.orders.push({id:'custody-order',type:'garment',ownerId:'sales'}as any);state.orderLines.push({id:'custody-line',orderId:'custody-order',unit:'件'}as any);state.productions.push({id:'custody-production',orderId:'custody-order',lineId:'custody-line'}as any);
 state.fulfillment.shipments.push({id:'custody-ship',code:'SHP-CUSTODY',state:'departed',domain:'garment',departedAt:'2026-11-19T14:00:00Z',departureEvidence:'Original carrier confirmation',fileIds:[],lines:[{orderId:'custody-order',lineId:'custody-line',productionId:'custody-production',quantity:8}]}as any);
 state.fulfillment.packing.push({id:'custody-box',shipmentId:'custody-ship',lineId:'custody-line',productionId:'custody-production',carton:'A01',quantity:8,assortment:[{color:'Blue',size:'M',quantity:8}]}as any);
 const sample:FulfillmentSample={id:'custody-sample',code:'SMP-CUSTODY',name:'Shipping specimen',category:'成衣',form:'船样',unit:'件',quantity:4,available:4,location:'A01',positions:[{location:'A01',available:4}],color:'Blue',size:'M 4',sizeQuantities:[{size:'M',quantity:4}],role:'shipping',shipmentId:'custody-ship',source:{kind:'orderLine',orderId:'custody-order',lineId:'custody-line',productionId:'custody-production'},fileIds:[],note:'Not a machine-readable classification',createdAt:'2026-11-18T04:00:00Z'};state.fulfillment.samples.push(sample);return sample;
}
it('blocks borrowing an undeclared departed specimen and asks for an explicit quantity basis without a default',async()=>{
 const sample=shippingCustodyFixture();render(sample.id);const form=host.querySelector('[data-sample-form="'+sample.id+'"]')as HTMLElement;expect(queryByRole(form,'button',{name:'借出',exact:true})).toBeNull();expect(queryByRole(form,'button',{name:'寄出',exact:true})).toBeNull();expect(form.textContent).toContain('未确认');await act(async()=>getByRole(form,'button',{name:'确认数量口径',exact:true}).click());
 const dialog=getByRole(document.body,'dialog',{name:'补记样品数量口径'}),kind=getByRole(dialog,'combobox',{name:'数量口径'})as HTMLSelectElement;expect(kind.value).toBe('');expect(Array.from(kind.options).map(x=>x.label)).toContain('大货内随本批出运');expect(Array.from(kind.options).map(x=>x.label)).toContain('独立实物（不占本批大货）');
 act(()=>fireEvent.change(kind,{target:{value:'independent'}}));act(()=>fireEvent.change(getByRole(dialog,'textbox',{name:'独立实物来源与保管依据'}),{target:{value:'Factory supplied an extra specimen; physically stored in A01'}}));act(()=>fireEvent.change(getByRole(dialog,'textbox',{name:'确认依据'}),{target:{value:'Actual specimen and original carrier record checked'}}));await act(async()=>getByRole(dialog,'button',{name:'确认并补记'}).click());
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.samples.shippingBasis',payload:expect.objectContaining({id:sample.id,kind:'independent',independentSource:'Factory supplied an extra specimen; physically stored in A01',reconcileDeparted:true,sourceSnapshot:expect.objectContaining({sampleId:sample.id,shipmentId:'custody-ship',quantity:4,unit:'件'})})},{expectedRevision:1});
});
it('shows consumed quantity and history without restoring movement or correction actions',()=>{
 const sample=shippingCustodyFixture();const state=store.state!;
 const source={sampleId:sample.id,shipmentId:'custody-ship',orderId:'custody-order',lineId:'custody-line',productionId:'custody-production',quantity:4,unit:'件',color:'Blue',sizeQuantities:[{size:'M',quantity:4}],shipmentQuantity:8,commercialUnit:'件',packing:[{id:'custody-box',carton:'A01',quantity:8,color:'',assortment:[{color:'Blue',size:'M',quantity:8}]}]};
 confirmShippingSampleBasis(state,{id:sample.id,kind:'included',sourceSnapshot:source,evidence:'Original carrier evidence',fileIds:[],reconcileDeparted:true},{id:()=>crypto.randomUUID(),now:'2026-11-19T14:00:00Z',actorName:'Sales'});render(sample.id);const form=host.querySelector('[data-sample-form="'+sample.id+'"]')as HTMLElement;expect(form.textContent).toContain('已随货出运');expect(form.textContent).toContain('补记随货');expect(form.textContent).toContain('0 / 4');expect(queryByRole(form,'button',{name:'借出',exact:true})).toBeNull();expect(queryByRole(form,'button',{name:'更正口径',exact:true})).toBeNull();
});
it.each(['arrived','delivered'])('uses the same post-departure reconciliation UI and payload at %s',async phase=>{
 const sample=shippingCustodyFixture();(store.state!.fulfillment.shipments[0]as any).state=phase;render(sample.id);const form=host.querySelector('[data-sample-form="'+sample.id+'"]')as HTMLElement;expect(queryByRole(form,'button',{name:'借出',exact:true})).toBeNull();await act(async()=>getByRole(form,'button',{name:'确认数量口径',exact:true}).click());
 const dialog=getByRole(document.body,'dialog',{name:'补记样品数量口径'});act(()=>fireEvent.change(getByRole(dialog,'combobox',{name:'数量口径'}),{target:{value:'included'}}));act(()=>fireEvent.change(getByRole(dialog,'textbox',{name:'确认依据'}),{target:{value:'Original ATD and physical members checked'}}));await act(async()=>getByRole(dialog,'button',{name:'确认并补记'}).click());expect(store.run).toHaveBeenCalledWith({type:'fulfillment.samples.shippingBasis',payload:expect.objectContaining({id:sample.id,kind:'included',reconcileDeparted:true})},{expectedRevision:1});
});
it.each(['arrived','delivered'])('keeps the existing %s sample readable without creating a replacement shipping balance',phase=>{
 const sample=shippingCustodyFixture();(store.state!.fulfillment.shipments[0]as any).state=phase;render(sample.id,{section:'shipment:custody-ship',productionId:'custody-production'});expect(queryByRole(host,'button',{name:'新建样品',exact:true})).toBeNull();expect(host.querySelector('[data-sample-form="'+sample.id+'"]')).not.toBeNull();
});
it('requires current commercial source capability before lending an included group and blocks permanent disposition',()=>{
 const sample=shippingCustodyFixture(),state=store.state!,ship=state.fulfillment.shipments[0];ship.state='ready';delete ship.departedAt;
 confirmShippingSampleBasis(state,{id:sample.id,kind:'included',sourceSnapshot:shippingSampleSourceSnapshot(state,sample),evidence:'Actual4 members are inside commercial8',fileIds:[]},{id:()=>crypto.randomUUID(),now:'2026-11-19T14:00:00Z',actorName:'Sales'});render(sample.id);const form=host.querySelector('[data-sample-form="'+sample.id+'"]')as HTMLElement;getByRole(form,'button',{name:'移位',exact:true});expect((getByRole(form,'button',{name:'借出',exact:true})as HTMLButtonElement).disabled).toBe(true);for(const name of ['寄出','报废','退还工厂'])expect(queryByRole(form,'button',{name,exact:true})).toBeNull();expect(form.textContent).toContain('大货内随本批出运');
});
it('selects the actual bounded commercial source without requiring inventory access or a free-text source',async()=>{
 const sample=shippingCustodyFixture(),state=store.state!,ship=state.fulfillment.shipments[0];ship.state='ready';delete ship.departedAt;
 confirmShippingSampleBasis(state,{id:sample.id,kind:'included',sourceSnapshot:shippingSampleSourceSnapshot(state,sample),evidence:'Actual original group',fileIds:[]},{id:()=>crypto.randomUUID(),now:'2026-11-19T14:00:00Z',actorName:'Sales'});
 state.members=[{userId:'borrower',name:'借用同事',addedBy:'sales',addedByName:'业务员',addedAt:'2026-11-18T00:00:00Z'}];
 (store.workspace as any).commercialSampleLoanSources={[sample.id]:{status:'available',kind:'warehouse',quantity:4,unit:'件',options:[{stockId:'stock-source',location:'仓内A01',label:'PO-1 · 批次甲 · A01',maxQuantity:4,unit:'件'}]}};
 render(sample.id);await act(async()=>getByRole(host,'button',{name:'借出',exact:true}).click());const dialog=getByRole(document.body,'dialog',{name:'登记借出 · 船样'});
 expect((getByRole(dialog,'spinbutton',{name:/商业来源 · PO-1/})as HTMLInputElement).value).toBe('4');
 act(()=>fireEvent.change(getByRole(dialog,'combobox',{name:'借用人'}),{target:{value:'borrower'}}));await act(async()=>getByRole(dialog,'button',{name:'保存流转'}).click());
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.samples.move',payload:expect.objectContaining({id:sample.id,kind:'lend',quantity:4,borrowerId:'borrower',commercialSources:[{stockId:'stock-source',location:'仓内A01',quantity:4}]})},{expectedRevision:1});
 expect(JSON.stringify(store.run.mock.calls)).not.toContain('sampleLoan');
});
it('returns a commercial group through the original visible return facts while inventory identities remain absent',async()=>{
 const sample=shippingCustodyFixture(),state=store.state!,ship=state.fulfillment.shipments[0];ship.state='ready';delete ship.departedAt;sample.available=0;sample.positions![0].available=0;
 state.fulfillment.sampleMovements.push({id:'source-loan',sampleId:sample.id,kind:'lend',quantity:4,person:'借用同事',location:'',note:'原组借出',at:'2026-11-18T04:00:00Z',actor:'业务员',commercialReturn:{location:'A01',quantity:4,unit:'件'}});
 render(sample.id);await act(async()=>getByRole(host,'button',{name:'归还',exact:true}).click());const dialog=getByRole(document.body,'dialog',{name:'登记整组归还 · 船样'});
 expect((getByRole(dialog,'combobox',{name:'原借出'})as HTMLSelectElement).value).toBe('source-loan');expect((getByRole(dialog,'spinbutton',{name:'本次数量（件）'})as HTMLInputElement).value).toBe('4');expect((getByRole(dialog,'textbox',{name:'原归还位置'})as HTMLInputElement).value).toBe('A01');
 await act(async()=>getByRole(dialog,'button',{name:'保存流转'}).click());expect(store.run).toHaveBeenCalledWith({type:'fulfillment.samples.move',payload:expect.objectContaining({kind:'return',loanId:'source-loan',quantity:4,location:'A01'})},{expectedRevision:1});expect(JSON.stringify(store.run.mock.calls)).not.toContain('commercialSources');
});
it('requires quantity classification before generic movement even while the shipment is still preparing',()=>{
 const sample=shippingCustodyFixture(),ship=store.state!.fulfillment.shipments[0];ship.state='preparing';delete ship.departedAt;render(sample.id);const form=host.querySelector('[data-sample-form="'+sample.id+'"]')as HTMLElement;getByRole(form,'button',{name:'确认数量口径',exact:true});for(const name of ['借出','寄出','移位','报废','退还工厂'])expect(queryByRole(form,'button',{name,exact:true})).toBeNull();
});
function fabric(id:string,form:string,unit:string,quantity:number,available:number):FulfillmentSample{return {id,code:id.toUpperCase(),name:'亚麻平纹',category:'面料',form,unit,quantity,available,location:'A-01',size:'',color:'',source:version,fileIds:[],note:'',createdAt:'2026-10-10T08:00:00Z'};}
it('returns an incoming original to its exact development sample and does not offer factory-result QC',async()=>{
 store.state!.devs.push({id:'incoming-dev',code:'DEV-IN',values:{domain:'fabric'}}as any);const sample={...fabric('incoming-piece','米样','米',1,1),source:{kind:'developmentIncoming' as const,devId:'incoming-dev',receiptId:'receipt'}};store.state!.fulfillment.samples.push(sample);render(sample.id);
 await act(async()=>getByRole(host,'button',{name:'开发来样 · DEV-IN',exact:true}).click());expect(go).toHaveBeenCalledWith('development/detail','incoming-dev',{section:'incoming:'+sample.id});expect(queryByRole(host,'button',{name:/发起本样品QC/})).toBeNull();for(const name of ['借出','寄出','归还','退还工厂'])expect(queryByRole(host,'button',{name,exact:true})).toBeNull();expect(getByRole(host,'button',{name:'移位',exact:true})).toBeTruthy();expect(store.run).not.toHaveBeenCalled();
});
beforeEach(()=>{store.workspace={id:'workspace',revision:1};presentedError=undefined;store.error='';write.allowed=true;write.denied.clear();store.state=createMistState({id:()=>crypto.randomUUID(),now:'2026-10-13T10:00:00Z',actorName:'业务员'},'empty');store.run.mockReset();go.mockReset();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});

it('opens the exact directory record for a sample handler without CRM access',async()=>{
 const state=store.state!,row={...fabric('sample-dir','色样','份',1,1),source:{kind:'manual' as const,description:'客户来样'},manualLinks:{customerId:'client'}};
 state.fulfillment.samples.push(row);state.customers.push({id:'client',name:'Spring Textile'} as typeof state.customers[number]);
 state.market.relations.push({id:'directory-row',customerId:'client',name:'Spring Textile'} as typeof state.market.relations[number]);
 write.denied.add('crm:read');render(row.id);
 await act(async()=>getByRole(host,'button',{name:'关联客户 · Spring Textile'}).click());
 expect(go).toHaveBeenCalledWith('relations','directory-row',{detail:'full'});
});
it('keeps independent manual fabric records separate and groups only an explicit archive selection',()=>{
 const state=store.state!,base={...fabric('first','色样','份',1,1),source:{kind:'manual' as const,description:'展会来样'}};
 const other={...base,id:'second',code:'SECOND',location:'B'},child={...base,id:'third',code:'THIRD',manualLinks:{archiveId:base.id},form:'米样',unit:'米'};
 state.fulfillment.samples.push(base,other,child);render(other.id);
 expect([...host.querySelectorAll('[data-sample-form]')].map(el=>el.getAttribute('data-sample-form'))).toEqual([other.id]);
 render(child.id);expect([...host.querySelectorAll('[data-sample-form]')].map(el=>el.getAttribute('data-sample-form'))).toEqual([base.id,child.id]);
});
it('keeps server registrar metadata out of the manual specimen editor request',async()=>{
 const sample={...fabric('smp-registered-edit','米样','米',3,3),source:{kind:'manual' as const,description:'供应商目录留样'},registeredById:'sales',note:'登记原说明'};store.state!.fulfillment.samples.push(sample);store.run.mockResolvedValue({result:{id:sample.id},revision:2});render(sample.id);
 await act(async()=>getByRole(host,'button',{name:'编辑资料',exact:true}).click());const registrarField=queryByRole(document.body,'textbox',{name:/登记人|registeredBy/i})as HTMLInputElement|null;expect(!registrarField||registrarField.readOnly||registrarField.disabled).toBe(true);act(()=>fireEvent.change(getByRole(document.body,'textbox',{name:'备注',exact:true}),{target:{value:'登记后补充说明'}}));while(queryByRole(document.body,'button',{name:'下一步',exact:true}))await act(async()=>getByRole(document.body,'button',{name:'下一步',exact:true}).click());await act(async()=>getByRole(document.body,'button',{name:'确认保存',exact:true}).click());
 const command=store.run.mock.calls[0][0];expect(command).toEqual({type:'fulfillment.samples.edit',payload:{id:sample.id,name:sample.name,form:sample.form,size:sample.size,color:sample.color,location:sample.location,note:'登记后补充说明',fileIds:[]}});expect(command.payload).not.toHaveProperty('registeredById');expect(sample.registeredById).toBe('sales');
});

it('does not echo the server registrar when associating an uploaded manual-sample attachment',async()=>{
 const sample={...fabric('smp-registered-file','米样','米',3,3),source:{kind:'manual' as const,description:'供应商目录留样'},registeredById:'sales',fileIds:['registered-old'],note:'登记原说明'};store.state!.fulfillment.samples.push(sample);store.state!.files.push({id:'registered-old',name:'old.txt'}as any,{id:'registered-upload',name:'new.txt'}as any);store.uploadFile.mockResolvedValue({id:'registered-upload',name:'new.txt'});store.run.mockResolvedValue({result:{id:sample.id},revision:2});render(sample.id);
 const group=getByRole(host,'group',{name:'SMP-REGISTERED-FILE · 附件',exact:true}),input=group.querySelector<HTMLInputElement>('input[type=file]')!;await act(async()=>{Object.defineProperty(input,'files',{value:[new File(['source'],'new.txt',{type:'text/plain'})],configurable:true});input.dispatchEvent(new Event('change',{bubbles:true}));});
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.samples.edit',payload:{id:sample.id,location:sample.location,note:sample.note,fileIds:['registered-old','registered-upload']}},{expectedRevision:1});expect(store.run.mock.calls[0][0].payload).not.toHaveProperty('registeredById');expect(sample.registeredById).toBe('sales');
});
it.each([true,false])('does not expose an empty sample ledger or enable operations before its workspace is read (loading %s)',loading=>{
 store.state=null;store.loading=loading;store.error=loading?'':'服务读取失败';try{render();expect((getByRole(host,'button',{name:'新建样品',exact:true})as HTMLButtonElement).disabled).toBe(true);expect((getByRole(host,'button',{name:'同步已返样版本',exact:true})as HTMLButtonElement).disabled).toBe(true);expect(queryByRole(host,'table',{name:'样品台账'})).toBeNull();expect(queryByRole(host,'button',{name:/^全部\s*0$/})).toBeNull();expect(queryByRole(host,'tab',{name:/^面料\s*0$/})).toBeNull();expect(host.textContent).not.toContain('还没有样品档案');expect(store.run).not.toHaveBeenCalled();}finally{store.loading=false;}
});

it('keeps an open sample movement above a responsive detail drawer and retains its location',async()=>{
 const previous=window.matchMedia,listeners=new Set<()=>void>(),media={matches:false,addEventListener:(_type:string,fn:()=>void)=>listeners.add(fn),removeEventListener:(_type:string,fn:()=>void)=>listeners.delete(fn)};Object.defineProperty(window,'matchMedia',{configurable:true,writable:true,value:()=>media});
 try{store.state!.fulfillment.samples.push(fabric('smp-layer','A4','张',2,2));render();await act(async()=>getByRole(getByRole(host,'table',{name:'样品台账'}),'row',{name:/SMP-LAYER/}).click());await act(async()=>getByRole(host,'button',{name:'移位',exact:true}).click());const d=getByRole(document.body,'dialog',{name:'登记移位 · A4',exact:true}),location=getByRole(d,'textbox',{name:'新位置',exact:true})as HTMLInputElement;act(()=>fireEvent.change(location,{target:{value:'复核位置'}}));act(()=>{media.matches=true;listeners.forEach(fn=>fn());});expect(getAllByRole(document.body,'dialog')).toHaveLength(1);expect(location.value).toBe('复核位置');await act(async()=>getByRole(d,'button',{name:'取消',exact:true}).click());await act(async()=>getByRole(document.body,'button',{name:'放弃更改离开',exact:true}).click());expect(getByRole(document.body,'dialog',{name:'亚麻平纹',exact:true})).toBeTruthy();expect(store.run).not.toHaveBeenCalled();}finally{Object.defineProperty(window,'matchMedia',{configurable:true,writable:true,value:previous});}
});

it('opens a linked sample on compact screens and opens the next linked sample after closing',async()=>{
  const matchMedia=window.matchMedia;
  window.matchMedia=vi.fn().mockImplementation((query:string)=>({matches:query==='(max-width: 1180px)',media:query,addEventListener:vi.fn(),removeEventListener:vi.fn()}));
  try{
    store.state!.fulfillment.samples.push(
      {...fabric('smp-one','开发样','件',1,1),category:'成衣',name:'羊毛短大衣'},
      {...fabric('smp-two','开发样','件',1,1),category:'成衣',name:'棉麻夹克'},
    );
    render('smp-one');
    let drawer=getByRole(document.body,'dialog',{name:'羊毛短大衣'});
    expect(drawer.textContent).toContain('SMP-ONE');
    await act(async()=>getByRole(drawer,'button',{name:'关闭',exact:true}).click());
    expect(queryByRole(document.body,'dialog')).toBeNull();
    render('smp-two');
    drawer=getByRole(document.body,'dialog',{name:'棉麻夹克'});
    expect(drawer.textContent).toContain('SMP-TWO');
    render();
    expect(queryByRole(document.body,'dialog')).toBeNull();
  }finally{window.matchMedia=matchMedia;}
});

it.each([{domain:'fabric',category:'羊毛混纺斜纹'},{domain:'garment',category:'面料拼接夹克'}] as const)('sends a returned sample to its explicit $domain QC domain',async({domain,category})=>{
  store.state!.devs.push({id:'dev',code:'DEV-DOMAIN',values:{domain,category}} as any);
  store.state!.versions.push({id:'ver',devId:'dev',factory:'试样厂',label:'R1-A'} as any);
  store.state!.fulfillment.samples.push(fabric('smp-domain','米样','米',3,3));
  store.run.mockResolvedValue({result:{id:'qc-new'}});
  render('smp-domain');
  await act(async()=>getByRole(host,'button',{name:'查看 / 发起本样品QC'}).click());
  await act(async()=>getByRole(host,'button',{name:'下一步'}).click());
  await act(async()=>getByRole(host,'button',{name:'发起送检'}).click());
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.qc.request',payload:expect.objectContaining({source:version,sampleId:'smp-domain',domain,kind:'sample'})},{expectedRevision:1});
});

it('groups fabric forms of one archive into a single row and never sums different units',()=>{
  store.state!.fulfillment.samples.push(fabric('smp-m','米样','米',12.5,12.5),fabric('smp-c','色卡','份',3,3));
  render();
  const table=getByRole(host,'table',{name:'样品台账'});
  expect(getAllByRole(table,'row').filter(row=>row.textContent?.includes('亚麻平纹'))).toHaveLength(1);
  expect(table.textContent).toContain('米样 · 12.5 米 可用');expect(table.textContent).toContain('色卡 · 3 份 可用');
  expect(table.textContent).not.toContain('15.5');
  expect(host.querySelectorAll('[data-sample-form]')).toHaveLength(2);
});

it('identifies each physical fabric specimen and uploads evidence to that specimen',async()=>{
 const old={...fabric('smp-old','米样','米',2.5,2.5),note:'原批次 P1',fileIds:['old-file']},current={...fabric('smp-new','米样','米',2.5,2.5),note:'重送批次 P2'};store.state!.fulfillment.samples.push(old,current);store.state!.files.push({id:'old-file',name:'P1.txt'} as any,{id:'new-upload',name:'P2.txt'} as any);store.uploadFile.mockReset();store.uploadFile.mockResolvedValue({id:'new-upload',name:'P2.txt'});
 render('smp-new');const form=host.querySelector('[data-sample-form="smp-new"]') as HTMLElement;expect(form.textContent).toContain('SMP-NEW');expect(form.textContent).toContain('重送批次 P2');const files=host.querySelector('[data-sample-files="smp-new"]') as HTMLElement;expect(files).toBeTruthy();
 await act(async()=>{const input=files.querySelector('input[type="file"]')!;Object.defineProperty(input,'files',{value:[new File(['P2'],'P2.txt',{type:'text/plain'})],configurable:true});input.dispatchEvent(new Event('change',{bubbles:true}));});
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.samples.edit',payload:{id:'smp-new',location:'A-01',note:'重送批次 P2',fileIds:['new-upload']}},{expectedRevision:1});expect(old.fileIds).toEqual(['old-file']);
});
it('edits the selected specimen and can remove a misassociated attachment without editing its sibling',async()=>{
 store.state!.fulfillment.samples.push({...fabric('smp-old','米样','米',2.5,2.5),note:'原批次 P1',fileIds:['old-file']},{...fabric('smp-new','米样','米',2.5,2.5),note:'重送批次 P2',fileIds:['new-file']});store.state!.files.push({id:'old-file',name:'P1.txt'} as any,{id:'new-file',name:'P2.txt'} as any);render('smp-new');const form=host.querySelector('[data-sample-form="smp-new"]') as HTMLElement;
 await act(async()=>getByRole(form,'button',{name:'编辑资料',exact:true}).click());getByRole(host,'heading',{name:'编辑样品资料'});const d=host;expect((getByRole(d,'textbox',{name:'备注'}) as HTMLInputElement).value).toBe('重送批次 P2');expect(d.textContent).toContain('P2.txt');expect(d.textContent).not.toContain('P1.txt');await act(async()=>getByRole(d,'button',{name:'移除',exact:true}).click());await act(async()=>getByRole(d,'button',{name:'下一步',exact:true}).click());await act(async()=>getByRole(d,'button',{name:'确认保存',exact:true}).click());
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.samples.edit',payload:expect.objectContaining({id:'smp-new',note:'重送批次 P2',fileIds:[]})},{expectedRevision:1});
});
it('keeps return available for an open loan and hides it when no loan remains',()=>{
  const sample=fabric('smp-m','米样','米',10,8);store.state!.fulfillment.samples.push(sample);
  store.state!.fulfillment.sampleMovements.push({id:'loan',sampleId:'smp-m',kind:'lend',quantity:2,person:'李工',location:'工厂',note:'',at:'2026-10-01T08:00:00Z',actor:'业务员',expectedReturn:'2026-10-05'});
  render('smp-m');
  expect(host.textContent).toContain('1 笔借出已超过预计归还日');expect(host.textContent).toContain('逾期未还');
  expect((getByRole(host,'button',{name:'归还'}) as HTMLButtonElement).disabled).toBe(false);
  store.state!.fulfillment.sampleMovements=[];render('smp-m');
  expect(queryByRole(host,'button',{name:'归还'})).toBeNull();
  expect(host.textContent).not.toContain('归还：没有未归还的借出');
});

it('keeps the ledger readable and hides unauthorized actions',()=>{
  write.allowed=false;store.state!.fulfillment.samples.push(fabric('smp-m','米样','米',10,10),fabric('smp-new','米样','米',2.5,2.5));render('smp-m');
  expect(getByRole(host,'table',{name:'样品台账'})).toBeTruthy();
  for(const label of ['借出','寄出','归还','移位','查看 / 发起本样品QC'])expect(getAllByRole(host,'button').some(button=>button.textContent===label)).toBe(false);
  expect(host.textContent).not.toContain('新建样品');
  expect(queryByRole(host,'button',{name:'编辑资料'})).toBeNull();expect(host.querySelectorAll('[data-sample-files] input[type=file]')).toHaveLength(0);
});

it('opens a quick movement dialog over the ledger instead of replacing the page',async()=>{
  store.state!.fulfillment.samples.push({...fabric('smp-g','开发样','件',1,1),category:'成衣',size:'M',color:'藏青'});render('smp-g');
  await act(async()=>getByRole(host,'button',{name:'寄出'}).click());
  expect(getByRole(document.body,'dialog',{name:/登记永久寄出/})).toBeTruthy();
  expect(getByRole(host,'table',{name:'样品台账'})).toBeTruthy();
  expect((getByRole(document.body,'textbox',{name:'运单号'}) as HTMLInputElement).value).toBe('');
});

it('keeps a fully dispatched sample readable without inapplicable movement buttons or repeated notes',()=>{
  store.state!.fulfillment.samples.push(fabric('sent','米样','米',1,0));
  store.state!.fulfillment.sampleMovements.push({id:'dispatch',sampleId:'sent',kind:'send',sendPurpose:'confirmation',quantity:1,person:'客户',location:'Paris',note:'',at:'2026-10-10T08:00:00Z',actor:'业务员'});
  render('sent');expect(host.textContent).toContain('已寄出');
  for(const name of ['借出','寄出','归还','移位'])expect(queryByRole(host,'button',{name,exact:true})).toBeNull();
  expect(host.textContent).not.toContain('当前没有可用数量');expect(getByRole(host,'button',{name:'查看 / 发起本样品QC'})).toBeTruthy();
});

it('allows the outstanding borrowed quantity to return even when warehouse availability is zero',()=>{
  store.state!.fulfillment.samples.push(fabric('lent','米样','米',2,0));
  store.state!.fulfillment.sampleMovements.push({id:'loan',sampleId:'lent',kind:'lend',quantity:2,person:'同事',location:'办公室',note:'',at:'2026-10-10T08:00:00Z',actor:'业务员'});
  render('lent');expect((getByRole(host,'button',{name:'归还'}) as HTMLButtonElement).disabled).toBe(false);
  for(const name of ['借出','寄出','移位'])expect(queryByRole(host,'button',{name,exact:true})).toBeNull();
});

it('links a dispatch movement created on the development version back to that development',()=>{
  store.state!.devs.push({id:'dev',code:'DEV-6',name:'亚麻平纹'} as any);
  store.state!.fulfillment.samples.push(fabric('smp-m','米样','米',5,3));
  store.state!.fulfillment.sampleMovements.push({id:'send',sampleId:'smp-m',kind:'send',quantity:2,person:'客户 Anna',location:'',note:'寄样 DEV-6 R1-A-1；运单 SF123',at:'2026-10-13T09:00:00Z',actor:'业务员',trackingNo:'SF123',development:{devId:'dev',versionId:'ver',dispatchId:'d-1'}});
  render('smp-m');
  const link=[...document.body.querySelectorAll('button')].find(button=>button.textContent?.trim()==='查看开发案 DEV-6') as HTMLButtonElement;
  expect(link).toBeTruthy();act(()=>link.click());
  expect(go).toHaveBeenCalledWith('development/detail','dev',{versionId:'ver'});
});

it.each(['fabric','garment'] as const)('follows the linked production domain when the other category already has samples: %s',async domain=>{
  store.state!.orders.push({id:'linked-order',code:'SO-LINKED',type:domain} as any);
  store.state!.orderLines.push({id:'linked-line',orderId:'linked-order',name:'Linked item',style:'LINKED',img:'coat',qty:10,unit:domain==='fabric'?'米':'件',price:1,made:0,qc:0});
  store.state!.productions.push({id:'linked-production',orderId:'linked-order',lineId:'linked-line',order:'SO-LINKED',code:'PO-LINKED',name:'Linked item',factory:'Factory',qty:10,pct:0,col:'cut',img:'coat',due:'2026-12-01'});
  store.state!.fulfillment.samples.push({...fabric('opposite','样衣','件',1,1),category:domain==='fabric'?'成衣':'面料'});
  render(undefined,{productionId:'linked-production'});
  expect(getByRole(host,'tab',{name:domain==='fabric'?/^面料/:/^成衣/}).getAttribute('aria-selected')).toBe('true');
  await act(async()=>getAllByRole(host,'button',{name:'新建样品',exact:true})[0].click());
  expect((getByRole(host,'combobox',{name:'大类'}) as HTMLSelectElement).value).toBe(domain==='fabric'?'面料':'成衣');
  const source=getByRole(host,'combobox',{name:'来源'}) as HTMLSelectElement;
  expect(source.value).toBe('production:linked-production');expect(source.disabled).toBe(true);
  expect([...source.options].filter(option=>option.value).map(option=>option.value)).toEqual(['production:linked-production']);
  expect((getByRole(host,'combobox',{name:'大类'}) as HTMLSelectElement).disabled).toBe(true);
  expect((getByRole(host,'textbox',{name:'名称'}) as HTMLInputElement).value).toBe('Linked item');
  expect((getByRole(host,'combobox',{name:'样品用途'}) as HTMLSelectElement).value).toBe(domain==='fabric'?'pioneer':'pp');
  expect(host.textContent).not.toContain('出运批次');
});

it('scopes the ledger, selection and return to the exact production before grouping',()=>{
  const state=store.state!;state.orders.push({id:'order',code:'SO',type:'fabric'} as any);
  state.productions.push({id:'branch',orderId:'order',lineId:'line',order:'SO',code:'FUL-ONE',factory:'One',qty:20,pct:0} as any);
  const sample=(id:string,orderId:string,lineId:string,productionId:string)=>({...fabric(id,'米样','米',1,1),name:id,source:{kind:'orderLine' as const,orderId,lineId,productionId}});
  state.fulfillment.samples.push(fabric('development','米样','米',1,1),sample('other-branch','order','line','other'),sample('wrong-line','order','else','branch'),sample('wrong-order','else','line','branch'),sample('exact-branch','order','line','branch'));
  render('development',{productionId:'branch'});
  const table=getByRole(host,'table',{name:'样品台账'});
  expect(table.textContent).toContain('exact-branch');
  for(const other of ['DEVELOPMENT','other-branch','wrong-line','wrong-order'])expect(table.textContent).not.toContain(other);
  expect(host.textContent).not.toContain('同步已返样版本');
  act(()=>getByRole(host,'button',{name:'返回生产单'}).click());
  expect(go).toHaveBeenCalledWith('production-board',undefined,{productionId:'branch',orderLineId:'line'});
  expect(store.run).not.toHaveBeenCalled();
});

it.each([false,true])('never falls back to all samples or offers creation for an unavailable branch (closed=%s)',closed=>{
  const state=store.state!;state.fulfillment.samples.push(fabric('development','米样','米',1,1));
  if(closed)state.productions.push({id:'missing',orderId:'order',lineId:'line',code:'FUL-CLOSED',closed:true} as any);
  render('development',{productionId:'missing'});
  expect(getAllByRole(host,'button').some(button=>button.textContent==='新建样品')).toBe(false);
  expect(getByRole(host,'table',{name:'样品台账'}).textContent).not.toContain('DEVELOPMENT');
  expect(host.textContent).toContain(closed?'生产单已关闭':'生产单已不可用');
  expect(store.run).not.toHaveBeenCalled();
});

it('shows optional shipment only for a production shipping sample, keeping manual samples free of order roles',async()=>{
  store.state!.orders.push({id:'order',code:'SO',type:'fabric'} as any);
  store.state!.productions.push({id:'branch',orderId:'order',lineId:'line',order:'SO',code:'FUL',factory:'Factory',qty:20,pct:0} as any);
  render();await act(async()=>getAllByRole(host,'button',{name:'新建样品',exact:true})[0].click());
  expect(host.textContent).not.toContain('样品用途');expect(host.textContent).not.toContain('对应出运批次');
  const change=async(label:string,value:string)=>{const select=getByRole(host,'combobox',{name:label}) as HTMLSelectElement;await act(async()=>{select.value=value;select.dispatchEvent(new Event('change',{bubbles:true}));});};
  await change('来源','production:branch');await change('样品用途','pioneer');
  expect(host.textContent).not.toContain('对应出运批次');
  await change('样品用途','shipping');expect(getByRole(host,'combobox',{name:'对应出运批次（选填）'})).toBeTruthy();
  const name=getByRole(host,'textbox',{name:'名称'}) as HTMLInputElement;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(name,'Fabric');name.dispatchEvent(new Event('input',{bubbles:true}));});
  await act(async()=>getByRole(host,'button',{name:'下一步'}).click());
  expect(host.textContent).toContain('形态与数量');expect(store.run).not.toHaveBeenCalled();
  await act(async()=>getByRole(host,'button',{name:'上一步'}).click());
  await change('来源','manual');expect(host.textContent).not.toContain('样品用途');expect(host.textContent).not.toContain('对应出运批次');
});

it('registers one factory/shipment sample set from actual size counts without copying the bulk allocation',async()=>{
 const state=store.state!;state.orders.push({id:'ship-order',code:'SO-SHIP',type:'garment'} as any);state.orderLines.push({id:'ship-line',orderId:'ship-order',name:'Jacket',style:'JK',qty:600,unit:'件',price:1,img:'coat',made:0,qc:0});state.productions.push({id:'ship-production',orderId:'ship-order',lineId:'ship-line',order:'SO-SHIP',code:'PROD-SHIP',name:'Jacket',factory:'Factory',qty:600,pct:100,col:'done',img:'coat',due:'2026-12-01'});state.fulfillment.shipments.push({id:'ship',code:'SHP-SET',domain:'garment',state:'preparing',customerId:'buyer',lines:[{orderId:'ship-order',lineId:'ship-line',productionId:'ship-production',quantity:600}]} as any);
 render(undefined,{section:'shipment:ship'});await act(async()=>getAllByRole(host,'button',{name:'新建样品',exact:true})[0].click());
 const fill=async(name:RegExp,value:string)=>{const input=getByRole(host,'textbox',{name}) as HTMLInputElement|HTMLTextAreaElement;await act(async()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});};
 await fill(/^名称/,'Jacket');await act(async()=>getByRole(host,'button',{name:'下一步'}).click());expect(host.textContent).toContain('尺码与件数');expect(host.textContent).not.toContain('数量 / 长度');
 for(const [i,s] of [['S','1'],['M','1'],['L','1']].entries()){await act(async()=>getByRole(host,'button',{name:'添加尺码'}).click());await fill(new RegExp(`^第 ${i+1} 行尺码`),s[0]);const num=getByRole(host,'spinbutton',{name:new RegExp(`^第 ${i+1} 行数量`)}) as HTMLInputElement;await act(async()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(num),'value')!.set!.call(num,s[1]);num.dispatchEvent(new Event('input',{bubbles:true}));});}
 await act(async()=>getByRole(host,'button',{name:'下一步'}).click());await fill(/^存放位置/,'Sample room');await act(async()=>getByRole(host,'button',{name:'下一步'}).click());await act(async()=>getByRole(host,'button',{name:'登记样品'}).click());
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.samples.create',payload:expect.objectContaining({quantity:3,unit:'件',role:'shipping',shipmentId:'ship',sizeQuantities:[{size:'S',quantity:1},{size:'M',quantity:1},{size:'L',quantity:1}],source:{kind:'orderLine',orderId:'ship-order',lineId:'ship-line',productionId:'ship-production'}})},{expectedRevision:1});
});

it('can inspect the second colour in a grouped fabric archive using its own physical sample',async()=>{
  const state=store.state!;state.orders.push({id:'order',code:'SO',type:'fabric'} as any);
  state.productions.push({id:'branch',orderId:'order',lineId:'line',order:'SO',code:'FUL',factory:'Factory',qty:20,pct:0} as any);
  const source={kind:'orderLine' as const,orderId:'order',lineId:'line',productionId:'branch'};
  state.fulfillment.samples.push({...fabric('camel','米样','米',0.5,0.5),source,role:'pioneer',color:'驼色'},{...fabric('charcoal','米样','米',0.5,0.5),source,role:'pioneer',color:'炭灰'});
  store.run.mockResolvedValue({result:{id:'qc-charcoal'}});render(undefined,{productionId:'branch'});
  const second=host.querySelector('[data-sample-form="charcoal"]') as HTMLElement;
  const table=getByRole(host,'table',{name:'样品台账'});
  expect(table.textContent).toContain('2份样品');expect(table.textContent).toContain('驼色');expect(table.textContent).toContain('炭灰');expect(host.textContent).not.toContain('2 种形态');
  expect(second.textContent).toContain('炭灰');
  await act(async()=>getByRole(second,'button',{name:'查看 / 发起本样品QC'}).click());
  await act(async()=>getByRole(host,'button',{name:'下一步'}).click());
  await act(async()=>getByRole(host,'button',{name:'发起送检'}).click());
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.qc.request',payload:expect.objectContaining({source,sampleId:'charcoal',domain:'fabric'})},{expectedRevision:1});
});

it('keeps all of a multi-branch shipment selectable while excluding samples outside the shipment',async()=>{
  const state=store.state!;state.orders.push({id:'order',code:'SO',type:'fabric'} as any);
  for(const id of ['first','second','outside'])state.productions.push({id,orderId:'order',lineId:'line',order:'SO',code:id,factory:id,qty:10,pct:0} as any);
  state.fulfillment.shipments.push({id:'ship',code:'SHP',domain:'fabric',state:'preparing',lines:['first','second'].map(productionId=>({productionId,orderId:'order',lineId:'line',quantity:10}))} as any);
  for(const id of ['first','second','outside'])state.fulfillment.samples.push({...fabric(id,'米样','米',1,1),name:id,source:{kind:'orderLine',orderId:'order',lineId:'line',productionId:id},role:'shipping',shipmentId:'ship'});
  render('outside',{section:'shipment:ship',productionId:'outside'});
  expect(getByRole(host,'table',{name:'样品台账'}).textContent).not.toContain('outside');
  await act(async()=>getAllByRole(host,'button',{name:'新建样品',exact:true})[0].click());
  const source=getByRole(host,'combobox',{name:'来源'}) as HTMLSelectElement;
  expect(source.disabled).toBe(false);expect(source.value).toBe('');
  expect([...source.options].filter(option=>option.value).map(option=>option.value)).toEqual(['production:first','production:second']);
});

it('keeps workspace conflicts in their existing presentation without reporting a failed read',()=>{
 store.error='公司已被他人更新，请刷新后重新确认';presentedError=store.error;render();
 expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);
 presentedError=undefined;render();expect(host.textContent).toContain('样品操作未完成');
 expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
});
it('appends uploaded evidence using the current specimen location, note and file references',async()=>{
 store.state!.fulfillment.samples.push({...fabric('sample-files','米样','米',2.5,2.5),note:'旧备注',fileIds:['old']});let finish!:(value:unknown)=>void;store.uploadFile.mockImplementation(()=>new Promise(resolve=>{finish=resolve}));
 render('sample-files');const input=host.querySelector('[data-sample-files="sample-files"] input[type="file"]')!;Object.defineProperty(input,'files',{configurable:true,value:[new File(['new'],'new.txt',{type:'text/plain'})]});await act(async()=>{input.dispatchEvent(new Event('change',{bubbles:true}));});
 store.state=structuredClone(store.state);Object.assign(store.state!.fulfillment.samples[0],{location:'B-02',note:'另一岗位已复核',fileIds:['old','peer']});store.workspace={id:'workspace',revision:2};render('sample-files');
 await act(async()=>{finish({id:'upload',name:'new.txt',mimeType:'text/plain',size:3,storageKey:'workspace/upload',createdAt:''});});
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.samples.edit',payload:{id:'sample-files',location:'B-02',note:'另一岗位已复核',fileIds:['old','peer','upload']}},{expectedRevision:2});
});

it('requires actual shipping specimen size counts instead of inventing them from the factory plan',async()=>{
 const s=store.state!;s.orders.push({id:'tail-order',code:'SO-TAIL',type:'garment'} as any);
 s.orderLines.push({id:'tail-line',orderId:'tail-order',name:'Shirt',style:'SH',qty:12,unit:'件',price:42,img:'coat',made:12,qc:12});
 s.productions.push({id:'tail-prod',orderId:'tail-order',lineId:'tail-line',order:'SO-TAIL',code:'PROD-TAIL',name:'Shirt',factory:'Factory',qty:12,pct:100,col:'done',img:'coat',due:'2026-12-01'});
 s.fulfillment.productionFacts.push({productionId:'tail-prod',revision:1,sizes:[{size:'S',quantity:2},{size:'M',quantity:4},{size:'L',quantity:4},{size:'XL',quantity:2}]});
 s.fulfillment.shipments.push({id:'tail-ship',code:'SHP-TAIL',domain:'garment',state:'preparing',customerId:'buyer',lines:[{orderId:'tail-order',lineId:'tail-line',productionId:'tail-prod',quantity:4}]} as any);
 s.fulfillment.packing.push({id:'tail-pack',shipmentId:'tail-ship',lineId:'tail-line',productionId:'tail-prod',carton:'B01',quantity:4,netWeight:2,grossWeight:2.4,volume:0.028,note:'',assortment:[{color:'Blue',size:'M',quantity:2},{color:'Blue',size:'L',quantity:2}]});
 render(undefined,{section:'shipment:tail-ship'});await act(async()=>getAllByRole(host,'button',{name:'新建样品',exact:true})[0].click());
 const fill=async(name:RegExp,value:string)=>{const input=getByRole(host,'textbox',{name}) as HTMLInputElement|HTMLTextAreaElement;await act(async()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});};
 await fill(/^名称/,'Shirt');await act(async()=>getByRole(host,'button',{name:'下一步'}).click());
 expect(getByRole(host,'group',{name:/^尺码与件数/}).querySelectorAll('input')).toHaveLength(0);
 await act(async()=>getByRole(host,'button',{name:'下一步'}).click());expect(host.textContent).toContain('请填写尺码与件数');expect(store.run).not.toHaveBeenCalled();
 for(const [i,s] of [['M','1'],['L','1']].entries()){await act(async()=>getByRole(host,'button',{name:'添加尺码'}).click());await fill(new RegExp(`^第 ${i+1} 行尺码`),s[0]);const num=getByRole(host,'spinbutton',{name:new RegExp(`^第 ${i+1} 行数量`)}) as HTMLInputElement;await act(async()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(num),'value')!.set!.call(num,s[1]);num.dispatchEvent(new Event('input',{bubbles:true}));});}
 await act(async()=>getByRole(host,'button',{name:'下一步'}).click());await fill(/^存放位置/,'Warehouse B01');await act(async()=>getByRole(host,'button',{name:'下一步'}).click());await act(async()=>getByRole(host,'button',{name:'登记样品'}).click());
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.samples.create',payload:expect.objectContaining({quantity:2,unit:'件',role:'shipping',shipmentId:'tail-ship',sizeQuantities:[{size:'M',quantity:1},{size:'L',quantity:1}],source:{kind:'orderLine',orderId:'tail-order',lineId:'tail-line',productionId:'tail-prod'}})},{expectedRevision:1});
});
it('shows actual incoming receipt and custody dates for backdated entry while retaining the recording timestamp',()=>{
 const at='2026-11-18T04:00:00Z',sample={...fabric('incoming-dated','米样','米',3,2.5),createdAt:at,source:{kind:'developmentIncoming' as const,devId:'dated-dev',receiptId:'receipt'},incoming:{receivedAt:'2026-11-14',providerKind:'customer' as const,providerId:'customer',providerName:'客户',contact:'',recordedAt:at,recordedBy:'业务员',recordedById:'sales'}};store.state!.devs.push({id:'dated-dev',code:'DEV-DATE',values:{domain:'fabric'}}as any);store.state!.fulfillment.samples.push(sample);const transfer={dispatchId:'parcel',devId:'dated-dev',taskVersionId:'version',supplierId:'factory',supplierName:'工厂',returnExpected:true,delivery:{kind:'courier' as const,recipient:'工厂收件人',address:'工厂',carrier:'顺丰',trackingNo:'SF-LOCAL',evidence:''}};store.state!.fulfillment.sampleMovements.push({id:'receive-date',sampleId:sample.id,kind:'receive',quantity:3,person:'业务员',location:'A01',note:'',actor:'业务员',at},{id:'loan-date',sampleId:sample.id,kind:'lend',quantity:1,person:'工厂收件人',location:'工厂',note:'',actor:'业务员',at,expectedReturn:'2026-11-16',incomingTransfer:{...transfer,direction:'out',occurredAt:'2026-11-15'}},{id:'return-date',sampleId:sample.id,kind:'return',loanId:'loan-date',quantity:.5,person:'业务员',location:'B02',note:'',actor:'业务员',at,incomingTransfer:{...transfer,direction:'return',occurredAt:'2026-11-17',returnBatchId:'return-batch'}});const before=structuredClone(store.state);render(sample.id);const timeline=[...host.querySelectorAll('.mist-timeline .mist-tl')];expect(timeline.map(row=>row.querySelector('small')?.textContent)).toEqual(['· 2026-11-17','· 2026-11-15','· 2026-11-14']);for(const row of timeline){expect(row.querySelector('.mist-tl-text')?.textContent).toContain('登记');expect(row.querySelector('.mist-tl-text')?.textContent).toContain('2026/11/18');}expect(host.textContent).toContain('实际收样日');expect(host.textContent).toContain('2026-11-14');expect(store.state).toEqual(before);expect(store.run).not.toHaveBeenCalled();
});
it('keeps ordinary specimen timeline and loan choices on their existing recording dates',async()=>{
 const sample=fabric('ordinary-dated','米样','米',3,2);store.state!.fulfillment.samples.push(sample);store.state!.fulfillment.sampleMovements.push({id:'ordinary-loan',sampleId:sample.id,kind:'lend',quantity:1,person:'同事',location:'',note:'原借出',actor:'业务员',at:'2026-11-18T04:00:00Z',incomingTransfer:{occurredAt:'2026-11-15'}as any});render(sample.id);const row=host.querySelector('.mist-timeline .mist-tl')!;expect(row.querySelector('small')?.textContent).toContain('2026/11/18');expect(row.querySelector('.mist-tl-text')?.textContent).not.toContain('登记');await act(async()=>getByRole(host,'button',{name:'归还',exact:true}).click());expect((getByRole(document.body,'combobox',{name:'原借出'})as HTMLSelectElement).options[1].textContent).toContain('2026-11-18');expect(store.run).not.toHaveBeenCalled();
});
it('shows reference custody occurrence days while retaining immutable recording timestamps and the original manual source',()=>{
 const at='2026-11-18T04:00:00Z',sample={...fabric('reference-dated','米样','米',3,3),createdAt:'2026-11-14T04:00:00Z',source:{kind:'manual' as const,description:'公司留样'},registeredById:'sales'},transfer={devId:'reference-dev',taskVersionId:'reference-task',referenceId:'reference-link',snapshotId:'reference-snapshot',dispatchId:'reference-parcel',supplierId:'factory',supplierName:'工厂',direction:'out' as const,occurredAt:'2026-11-15',delivery:{kind:'handover' as const,recipient:'工厂联系人',address:'工厂样品室',carrier:'',trackingNo:'',evidence:'完整参考段交接'}};
 store.state!.fulfillment.samples.push(sample);store.state!.fulfillment.sampleMovements.push({id:'reference-loan',sampleId:sample.id,kind:'lend',quantity:.5,person:'工厂联系人',borrowerId:'',location:'工厂样品室',note:'参考借送',actor:'业务员',at,referenceTransfer:transfer},{id:'reference-return',sampleId:sample.id,kind:'return',loanId:'reference-loan',quantity:.5,person:'业务员',location:'A01',note:'原段归还',actor:'业务员',at,referenceTransfer:{...transfer,direction:'return',occurredAt:'2026-11-17',returnBatchId:'reference-return-batch'}});
 const before=structuredClone(store.state);render(sample.id);const rows=[...host.querySelectorAll('.mist-timeline .mist-tl')];expect(rows.map(row=>row.querySelector('small')?.textContent)).toEqual(['· 2026-11-17','· 2026-11-15']);for(const row of rows){expect(row.querySelector('.mist-tl-text')?.textContent).toContain('登记');expect(row.querySelector('.mist-tl-text')?.textContent).toContain('2026/11/18');}expect(store.state).toEqual(before);expect(store.run).not.toHaveBeenCalled();expect(sample.source.kind).toBe('manual');
});
it('hides size input for fabric samples in create and edit forms while keeping it for garments',async()=>{
 const s=store.state!;s.orders.push({id:'fab-ord',code:'SO-FAB',type:'fabric'} as any,{id:'gar-ord',code:'SO-GAR',type:'garment'} as any);
 s.orderLines.push({id:'fab-line',orderId:'fab-ord',name:'纯棉斜纹',style:'FAB-01',qty:500,unit:'米',price:28,img:'swatch',made:500,qc:0},{id:'gar-line',orderId:'gar-ord',name:'风衣',style:'GAR-01',qty:100,unit:'件',price:180,img:'coat',made:0,qc:0});
 s.productions.push({id:'fab-prod',orderId:'fab-ord',lineId:'fab-line',order:'SO-FAB',code:'PROD-FAB',name:'纯棉斜纹',factory:'染整厂',qty:500,pct:100,col:'done',img:'swatch',due:'2026-12-20'},{id:'gar-prod',orderId:'gar-ord',lineId:'gar-line',order:'SO-GAR',code:'PROD-GAR',name:'风衣',factory:'制衣厂',qty:100,pct:0,col:'doing',img:'coat',due:'2026-12-25'});
 const fabSample=fabric('smp-fab-no-size','船样','米',2,2);s.fulfillment.samples.push(fabSample);
 render(fabSample.id);
 await act(async()=>getByRole(host,'button',{name:'编辑资料',exact:true}).click());
 expect(host.textContent).toContain('编辑样品资料');
 expect(queryByRole(host,'textbox',{name:/^尺码/})).toBeNull();
 await act(async()=>getByRole(host,'button',{name:'返回列表'}).click());
 await act(async()=>getAllByRole(host,'button',{name:'新建样品',exact:true})[0].click());
 const selectSource=getByRole(host,'combobox',{name:/^来源/}) as HTMLSelectElement;
 await act(async()=>{selectSource.value='production:fab-prod';selectSource.dispatchEvent(new Event('change',{bubbles:true}));});
 const selectRole=getByRole(host,'combobox',{name:/^样品用途/}) as HTMLSelectElement;
 await act(async()=>{selectRole.value='shipping';selectRole.dispatchEvent(new Event('change',{bubbles:true}));});
 await act(async()=>getByRole(host,'button',{name:'下一步'}).click());
 await act(async()=>getByRole(host,'button',{name:'下一步'}).click());
 expect(host.textContent).toContain('颜色');
 expect(host.textContent).toContain('存放位置');
 expect(queryByRole(host,'textbox',{name:/^尺码/})).toBeNull();
 await act(async()=>getByRole(host,'button',{name:'上一步'}).click());
 await act(async()=>getByRole(host,'button',{name:'上一步'}).click());
 await act(async()=>{const nextSource=getByRole(host,'combobox',{name:/^来源/}) as HTMLSelectElement;nextSource.value='production:gar-prod';nextSource.dispatchEvent(new Event('change',{bubbles:true}));});
 await act(async()=>getByRole(host,'button',{name:'下一步'}).click());
 await act(async()=>getByRole(host,'button',{name:'下一步'}).click());
 expect(queryByRole(host,'textbox',{name:/^尺码/})).not.toBeNull();
});
it('shows delete action for scrapped samples with no custody/QC and dispatches fulfillment.samples.delete',async()=>{
 const sample=fabric('smp-scrapped','米样','米',2,0);
 store.state!.fulfillment.samples.push(sample);
 store.state!.fulfillment.sampleMovements.push(
  {id:'mv-recv',sampleId:sample.id,kind:'receive',quantity:2,person:'业务员',location:'A-01',note:'',actor:'业务员',at:'2026-10-10T08:00:00Z'},
  {id:'mv-scrap',sampleId:sample.id,kind:'scrap',quantity:2,person:'',location:'',note:'剪坏报废',actor:'业务员',at:'2026-10-11T08:00:00Z'},
 );
 render(sample.id);
 await act(async()=>getByRole(host,'button',{name:'删除',exact:true}).click());
 const dialog=getByRole(document.body,'dialog',{name:`删除样品 · ${sample.code}`});
 act(()=>{fireEvent.change(getByRole(dialog,'textbox',{name:'删除原因'}),{target:{value:'清理测试废弃样'}});});
 await act(async()=>getByRole(dialog,'button',{name:'确认删除'}).click());
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.samples.delete',payload:{id:sample.id,reason:'清理测试废弃样'}},{expectedRevision:1});
 const sentSample=fabric('smp-sent-blocked','米样','米',2,0);
 store.state!.fulfillment.samples.push(sentSample);
 store.state!.fulfillment.sampleMovements.push({id:'mv-send',sampleId:sentSample.id,kind:'send',sendPurpose:'confirmation',quantity:2,person:'客户',location:'Paris',note:'',actor:'业务员',at:'2026-10-12T08:00:00Z'});
 render(sentSample.id);
 const sentGroup=host.querySelector(`[data-sample-form="${sentSample.id}"]`) as HTMLElement;
 const blockedDelete=getByRole(sentGroup,'button',{name:'删除',exact:true}) as HTMLButtonElement;
 expect(blockedDelete.disabled).toBe(true);
 expect(blockedDelete.getAttribute('title')).toContain('已发生借出、寄送或退厂等流转的样品不能删除');
 await act(async()=>{blockedDelete.parentElement?.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));});
 expect(document.body.querySelector('[role="tooltip"]')?.textContent).toContain('已发生借出、寄送或退厂等流转的样品不能删除');
 expect(sentGroup.querySelector('[data-action-reasons]')).toBeNull();
});
it('distinguishes sibling order lines with the same style code and shows production and PO codes in details',()=>{
 const s=store.state!;
 s.orders.push({id:'ord-dup',code:'SO-F-2026-0001',type:'fabric'} as any);
 s.orderLines.push(
  {id:'dup-l1',orderId:'ord-dup',name:'藏青全棉斜纹',style:'144750',qty:200,unit:'米',price:20,img:'swatch',made:0,qc:0},
  {id:'dup-l2',orderId:'ord-dup',name:'米白全棉斜纹',style:'144750',qty:200,unit:'米',price:20,img:'swatch',made:0,qc:0},
 );
 s.fulfillment.purchases.push({id:'dup-po1',code:'PO-2026-0001'} as any,{id:'dup-po2',code:'PO-2026-0002'} as any);
 s.productions.push(
  {id:'dup-p1',orderId:'ord-dup',lineId:'dup-l1',order:'SO-F-2026-0001',code:'PROD-101',sourcePurchaseId:'dup-po1',name:'藏青全棉斜纹',factory:'华东染厂',qty:200,due:'2026-12-20',pct:0,img:'swatch',col:'cut'},
  {id:'dup-p2',orderId:'ord-dup',lineId:'dup-l2',order:'SO-F-2026-0001',code:'PROD-102',sourcePurchaseId:'dup-po2',name:'米白全棉斜纹',factory:'苏南染厂',qty:200,due:'2026-12-20',pct:0,img:'swatch',col:'cut'},
 );
 const smp1={...fabric('smp-dup-1','先锋样','米',2,2),name:'藏青斜纹样',source:{kind:'orderLine' as const,orderId:'ord-dup',lineId:'dup-l1',productionId:'dup-p1'}};
 const smp2={...fabric('smp-dup-2','先锋样','米',2,2),name:'米白斜纹样',source:{kind:'orderLine' as const,orderId:'ord-dup',lineId:'dup-l2',productionId:'dup-p2'}};
 s.fulfillment.samples.push(smp1,smp2);
 render(smp1.id);
 expect(host.textContent).toContain('SO-F-2026-0001');
 expect(host.textContent).toContain('PO-2026-0001');
 expect(host.textContent).toContain('PO-2026-0002');
 expect(host.textContent).not.toContain('#1');
 expect(host.textContent).toContain('生产单');
 expect(host.textContent).toContain('PROD-101 · 华东染厂');
 expect(host.textContent).toContain('对应采购');
 expect(host.textContent).toContain('PO-2026-0001');
});

it('defaults shipping sample quantity basis radio to independent and allows switching to included',async()=>{
 const s=store.state!;
 s.orders.push({id:'basis-ord',code:'SO-BASIS',type:'fabric'} as any);
 s.orderLines.push({id:'basis-line',orderId:'basis-ord',name:'纯棉斜纹',style:'TW-1',qty:500,unit:'米',price:18,img:'swatch',made:500,qc:500});
 s.productions.push({id:'basis-prod',orderId:'basis-ord',lineId:'basis-line',order:'SO-BASIS',code:'PROD-BASIS',name:'纯棉斜纹',factory:'染厂',qty:500,pct:100,col:'done',img:'swatch',due:'2026-12-01'});
 s.fulfillment.shipments.push({id:'basis-ship',code:'SHP-BASIS',domain:'fabric',state:'preparing',customerId:'buyer',lines:[{orderId:'basis-ord',lineId:'basis-line',productionId:'basis-prod',quantity:500}]} as any);
 render(undefined,{section:'shipment:basis-ship'});
 await act(async()=>getAllByRole(host,'button',{name:'新建样品',exact:true})[0].click());
 const independentRadio=getByRole(host,'radio',{name:'另做/额外样品，不扣大货'});
 const includedRadio=getByRole(host,'radio',{name:'大货内随货出运'});
 expect(independentRadio.getAttribute('aria-checked')).toBe('true');
 expect(includedRadio.getAttribute('aria-checked')).toBe('false');
 await act(async()=>includedRadio.click());
 expect(includedRadio.getAttribute('aria-checked')).toBe('true');
 while(queryByRole(host,'button',{name:'下一步',exact:true}))await act(async()=>getByRole(host,'button',{name:'下一步',exact:true}).click());
 await act(async()=>getByRole(host,'button',{name:'登记样品',exact:true}).click());
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.samples.create',payload:expect.objectContaining({role:'shipping',shipmentId:'basis-ship',shippingQuantityBasisKind:'included'})},{expectedRevision:1});
});

it('shows branch actual sizes as quick chips with default qty 1 and validates step 2 immediately on Next',async()=>{
 const s=store.state!;
 s.orders.push({id:'sz-ord',code:'SO-SZ',type:'garment'} as any);
 s.orderLines.push({id:'sz-line',orderId:'sz-ord',name:'风衣',style:'TR-1',qty:60,unit:'件',price:120,img:'coat',made:60,qc:60});
 s.productions.push({id:'sz-prod',orderId:'sz-ord',lineId:'sz-line',order:'SO-SZ',code:'PROD-SZ',name:'风衣',factory:'制衣厂',qty:60,pct:100,col:'done',img:'coat',due:'2026-12-01'});
 s.fulfillment.productionFacts.push({productionId:'sz-prod',revision:1,sizes:[{size:'S',quantity:20},{size:'M',quantity:20},{size:'L',quantity:20}]});
 s.fulfillment.shipments.push({id:'sz-ship',code:'SHP-SZ',domain:'garment',state:'preparing',customerId:'buyer',lines:[{orderId:'sz-ord',lineId:'sz-line',productionId:'sz-prod',quantity:60}]} as any);
 render(undefined,{section:'shipment:sz-ship'});
 await act(async()=>getAllByRole(host,'button',{name:'新建样品',exact:true})[0].click());
 await act(async()=>getByRole(host,'button',{name:'下一步',exact:true}).click());
 expect(getByRole(host,'button',{name:'+ S',exact:true})).toBeTruthy();
 expect(getByRole(host,'button',{name:'+ M',exact:true})).toBeTruthy();
 expect(getByRole(host,'button',{name:'+ L',exact:true})).toBeTruthy();
 expect(queryByRole(host,'button',{name:'+ 均码 F'})).toBeNull();
 // Manual row with empty quantity is rejected immediately on Step 2 Next
 await act(async()=>getByRole(host,'button',{name:'添加尺码',exact:true}).click());
 await act(async()=>getByRole(host,'button',{name:'下一步',exact:true}).click());
 expect(host.textContent).toContain('尺码与件数请逐行填写');
 expect(host.textContent).toContain('形态与数量');
 // Clicking quick chip + S fills quantity 1 for existing empty row, and + M adds M:1
 await act(async()=>getByRole(host,'button',{name:'+ S',exact:true}).click());
 await act(async()=>getByRole(host,'button',{name:'+ M',exact:true}).click());
 await act(async()=>getByRole(host,'button',{name:'下一步',exact:true}).click());
 expect(host.textContent).toContain('规格与位置');
 await act(async()=>getByRole(host,'button',{name:'下一步',exact:true}).click());
 await act(async()=>getByRole(host,'button',{name:'登记样品',exact:true}).click());
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.samples.create',payload:expect.objectContaining({quantity:2,role:'shipping',shipmentId:'sz-ship',sizeQuantities:[{size:'S',quantity:1},{size:'M',quantity:1}]})},{expectedRevision:1});
});
it('exposes Wave 11 samples AI guide anchors, danger actions, and wraps multi-sample buttons in mist-row',async()=>{
 const st=store.state!;
 st.fulfillment.samples.push(
  {id:'s-w11-a',code:'SP-W11-1',name:'测试面料样',category:'面料',form:'手掌样',unit:'份',quantity:2,available:2,size:'',color:'米白',location:'A架',note:'',fileIds:[],createdAt:'2026-10-10T00:00:00Z',source:{kind:'version',devId:'d',versionId:'v'}},
  {id:'s-w11-b',code:'SP-W11-2',name:'测试面料样',category:'面料',form:'色卡',unit:'份',quantity:1,available:1,size:'',color:'藏青',location:'A架',note:'',fileIds:[],createdAt:'2026-10-10T00:00:00Z',source:{kind:'version',devId:'d',versionId:'v'}},
 );
 render('s-w11-a');
 expect(host.querySelector('[data-ai-guide="samples.create"]')).toBeTruthy();
 expect(host.querySelector('[data-ai-guide="samples.sync"]')).toBeTruthy();
 expect(host.querySelector('[data-ai-guide="samples.search"]')).toBeTruthy();
 expect(host.querySelector('[data-ai-guide="samples.tab.requests"]')).toBeTruthy();
 const formGroup=host.querySelector('[data-sample-form="s-w11-a"]') as HTMLElement;
 expect(getByRole(formGroup,'button',{name:'报废',exact:true}).getAttribute('data-variant')).toBe('danger');
 const deleteBtn=getByRole(formGroup,'button',{name:'删除',exact:true});
 expect(deleteBtn.getAttribute('data-variant')).toBe('danger');
 const qcBtn=getByRole(formGroup,'button',{name:'查看 / 发起本样品QC',exact:true});
 const editBtn=getByRole(formGroup,'button',{name:'编辑资料',exact:true});
 expect(qcBtn.closest('.mist-row')).toBeTruthy();
 expect(editBtn.closest('.mist-row')).toBe(qcBtn.closest('.mist-row'));
 await act(async()=>deleteBtn.click());
 const dialog=getByRole(document.body,'dialog');
 expect(getByRole(dialog,'button',{name:'确认删除',exact:true}).getAttribute('data-variant')).toBe('danger');
});
it('computes decimal partial loan returns, overdue/lent pipeline counts, and pre-indexed multi-table search accurately and refreshes on language switch',async()=>{
 const st=store.state!;
 st.customers.push({id:'cust-idx',name:'Nordic Apparel'} as any);
 st.market.products.push({id:'prod-idx',sku:'FAB-908',name:'精纺斜纹',category:'fabric',status:'active',supplierCode:'SUP-908'} as any);
 st.market.suppliers.push({id:'sup-idx',name:'苏南毛纺',status:'active',contacts:[]} as any);
 const overdueSample:FulfillmentSample={
  id:'smp-idx-1',code:'SMP-IDX-1',name:'精纺斜纹样布',category:'面料',form:'米样',unit:'米',
  quantity:3,available:1.5,location:'A-01',positions:[{location:'A-01',available:1.5}],size:'',color:'藏青',
  source:{kind:'manual',description:'展会留样'},manualLinks:{productId:'prod-idx',customerId:'cust-idx',supplierId:'sup-idx'},
  fileIds:[],note:'',createdAt:'2026-10-01T08:00:00Z',
 };
 const availSample:FulfillmentSample={
  id:'smp-idx-2',code:'SMP-IDX-2',name:'纯棉平纹样布',category:'面料',form:'色卡',unit:'份',
  quantity:2,available:2,location:'B-02',positions:[{location:'B-02',available:2}],size:'',color:'米白',
  source:{kind:'manual',description:'目录色卡'},fileIds:[],note:'',createdAt:'2026-10-02T08:00:00Z',
 };
 st.fulfillment.samples.push(overdueSample,availSample);
 st.fulfillment.sampleMovements.push(
  {id:'loan-1',sampleId:overdueSample.id,kind:'lend',quantity:1.5,person:'林晨',location:'A-01',note:'外借核样',expectedReturn:'2020-01-01',at:'2026-10-05T08:00:00Z',actor:'业务员'},
  {id:'ret-1',sampleId:overdueSample.id,kind:'return',loanId:'loan-1',quantity:0.25,person:'林晨',location:'A-01',note:'归还部分1',at:'2026-10-06T08:00:00Z',actor:'业务员'},
  {id:'ret-2',sampleId:overdueSample.id,kind:'return',loanId:'loan-1',quantity:0.5,person:'林晨',location:'A-01',note:'归还部分2',at:'2026-10-07T08:00:00Z',actor:'业务员'},
 );

 try{
  setInterfaceLanguage('zh-CN');
  render(overdueSample.id);
  // 1.5 - 0.25 - 0.5 = 0.75 lent remaining
  expect(host.textContent).toContain('借出未还 0.75 米');
  expect(host.textContent).toContain('1 笔借出已超过预计归还日');
  // Search matches linked customer / SKU / supplier via pre-indexed searchTextByRowId
  const searchInput=host.querySelector<HTMLInputElement>('input[aria-label="搜索档案号、名称、来源或位置"]')!;
  await act(async()=>{
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(searchInput,'FAB-908');
   searchInput.dispatchEvent(new Event('input',{bubbles:true}));
  });
  const table=getByRole(host,'table',{name:'样品台账'});
  expect(table.textContent).toContain('精纺斜纹样布');
  expect(table.textContent).not.toContain('纯棉平纹样布');

  await act(async()=>{
   setInterfaceLanguage('en-US');
   await ensureEnglishCatalogue();
  });
  expect(host.textContent).not.toContain('样品仓库');

  await act(async()=>{
   setInterfaceLanguage('zh-CN');
  });
  expect(host.textContent).toContain('样品仓库');
 }finally{
  act(()=>{setInterfaceLanguage('zh-CN');});
  localStorage.removeItem('bambook.device.locale');
 }
});

it('W28: translates QC delete blocker tooltip, return-to-factory action, and timeline movement labels in en-US', async () => {
  const state = store.state!;
  state.fulfillment.samples.push({
    id: 'smp-en-1',
    code: 'SMP-EN-1',
    name: 'Linen Swatch',
    category: '面料',
    form: '米样',
    unit: '米',
    quantity: 5,
    available: 2,
    location: 'Rack A',
    positions: [{ location: 'Rack A', available: 2 }],
    color: 'Ivory',
    size: '',
    source: { kind: 'manual', description: 'Mill sample' },
    fileIds: [],
    note: '',
    createdAt: '2026-10-01T08:00:00Z',
  } as any);
  state.fulfillment.qcTasks.push({
    id: 'qc-link-1',
    code: 'QC-EN-1',
    sampleId: 'smp-en-1',
    source: { kind: 'version', devId: 'd-1', versionId: 'v-1' },
    domain: 'fabric',
    kind: 'sample',
    factory: 'Mill A',
    location: 'Room 1',
    contact: '',
    due: '2026-10-10',
    requestedBy: 'Sam',
    assignee: '',
    state: 'pending',
    reportIds: [],
    createdAt: '2026-10-02T08:00:00Z',
  } as any);
  state.fulfillment.sampleMovements.push(
    { id: 'mv-1', sampleId: 'smp-en-1', kind: 'receive', quantity: 5, person: 'Sam', location: 'Rack A', note: '', at: '2026-10-01T08:00:00Z', actor: 'Sam' },
    { id: 'mv-2', sampleId: 'smp-en-1', kind: 'send', quantity: 2, person: 'Buyer A', location: 'Rack A', note: '', fee: { amount: 25, currency: 'USD' }, at: '2026-10-03T08:00:00Z', actor: 'Sam' },
    { id: 'mv-3', sampleId: 'smp-en-1', kind: 'returnFactory', quantity: 1, person: 'Mill A', location: 'Rack A', note: 'Remake', at: '2026-10-04T08:00:00Z', actor: 'Sam' },
  );

  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    render('smp-en-1');
    const detail = host.querySelector<HTMLElement>('[data-sample-detail]')!;
    expect(detail).toBeTruthy();

    const deleteBtn = [...detail.querySelectorAll<HTMLButtonElement>('button')].find(b => b.disabled && /Delete/i.test(b.textContent || ''))!;
    expect(deleteBtn).toBeTruthy();
    expect(deleteBtn.getAttribute('title')).toBe('Samples linked to a QC inspection task cannot be deleted');
    expect(deleteBtn.getAttribute('title')).not.toContain('Linked  QC');
    expect(deleteBtn.getAttribute('title')).not.toMatch(/[\u4e00-\u9fff]/);

    expect(detail.textContent).toContain('Return to factory');
    expect(detail.textContent).not.toContain('退还工厂');

    const timelineText = detail.querySelector('.mist-timeline')!.textContent || '';
    expect(timelineText).toContain('Stock in');
    expect(timelineText).toContain('Sent');
    expect(timelineText).toContain('Return to factory');
    expect(timelineText).not.toContain('入库');
    expect(timelineText).not.toContain('寄出');
    expect(timelineText).not.toContain('退还工厂');
    expect(timelineText).not.toContain('寄样费');
    expect(timelineText).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W68-Fix-E: handles missing source dev in openSampleQc gracefully and prevents duplicate sync / post-unmount updates', async () => {
  const sample = fabric('smp-missing-dev', '米样', '米', 2, 2);
  store.state!.versions.push({ id: 'ver', devId: 'dev', factory: '试样厂', label: 'R1-A' } as any);
  store.state!.fulfillment.samples.push(sample);
  // Deliberately omit state.devs entry for 'dev'
  render(sample.id);
  await act(async () => getByRole(host, 'button', { name: '查看 / 发起本样品QC' }).click());
  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
  await act(async () => getByRole(host, 'button', { name: '发起送检' }).click());
  expect(host.textContent).toContain('来源开发案不可用或无权读取');
  expect(store.run).not.toHaveBeenCalled();

  // Synchronous double-click on synchronize fires only once and unmount mid-flight is safe
  await act(async () => getByRole(host, 'button', { name: '返回列表' }).click());
  let rejectSync!: (err: unknown) => void;
  store.run.mockImplementationOnce(() => new Promise((_res, rej) => { rejectSync = rej; }));
  const syncBtn = getByRole(host, 'button', { name: '同步已返样版本' });
  await act(async () => { syncBtn.click(); syncBtn.click(); });
  expect(store.run).toHaveBeenCalledTimes(1);
  act(() => root.unmount());
  host.remove();
  await act(async () => { rejectSync(new Error('late error')); await Promise.resolve(); });
  // Re-mount cleanly so afterEach unmount succeeds
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});

it('W68-Fix-E: translates multi-sample count in fabric archive metadata in en-US', async () => {
  store.state!.fulfillment.samples.push(
    fabric('smp-multi-1', '米样', '米', 3, 3),
    fabric('smp-multi-2', '色卡', '份', 2, 2),
  );
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    render();
    const table = getByRole(host, 'table', { name: 'Sample ledger' });
    expect(table.textContent).toContain('· 2 samples');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W98-Fix-SampleRoomAcl: disables sample movement and delete buttons when lacking sample:room:write and enables them with both permissions', () => {
  const sample = fabric('smp-acl', '米样', '米', 5, 3);
  const deletable = fabric('smp-acl-del', '色卡', '份', 2, 2);
  store.state!.fulfillment.samples.push(sample, deletable);
  store.state!.fulfillment.sampleMovements.push({
    id: 'loan-acl', sampleId: sample.id, kind: 'lend', quantity: 2, person: '同事', location: '', note: '', at: '2026-10-12T04:00:00Z', actor: '业务员',
  });

  write.denied.add('sample:room:write');
  render(sample.id);
  const form = host.querySelector(`[data-sample-form="${sample.id}"]`) as HTMLElement;
  for (const label of ['借出', '寄出', '归还', '移位', '退还工厂', '报废', '删除']) {
    const btn = getByRole(form, 'button', { name: label, exact: true }) as HTMLButtonElement;
    expect(btn.disabled, `${label} should be disabled without sample:room:write`).toBe(true);
    expect(btn.getAttribute('title')).toBe('需要样品间权限');
  }
  const delFormDenied = host.querySelector(`[data-sample-form="${deletable.id}"]`) as HTMLElement;
  const delBtnDenied = getByRole(delFormDenied, 'button', { name: '删除', exact: true }) as HTMLButtonElement;
  expect(delBtnDenied.disabled).toBe(true);
  expect(delBtnDenied.getAttribute('title')).toBe('需要样品间权限');
  expect((getByRole(form, 'button', { name: '编辑资料', exact: true }) as HTMLButtonElement).disabled).toBe(false);
  expect((getByRole(delFormDenied, 'button', { name: '编辑资料', exact: true }) as HTMLButtonElement).disabled).toBe(false);
  expect((getByRole(host, 'button', { name: '新建样品', exact: true }) as HTMLButtonElement).disabled).toBe(false);

  write.denied.delete('sample:room:write');
  render(sample.id);
  const formAllowed = host.querySelector(`[data-sample-form="${sample.id}"]`) as HTMLElement;
  for (const label of ['借出', '寄出', '归还', '移位', '退还工厂', '报废']) {
    const btn = getByRole(formAllowed, 'button', { name: label, exact: true }) as HTMLButtonElement;
    expect(btn.disabled, `${label} should be enabled with both permissions`).toBe(false);
  }
  // 存在未还借出时，删除仍受业务约束禁用
  expect((getByRole(formAllowed, 'button', { name: '删除', exact: true }) as HTMLButtonElement).disabled).toBe(true);
  // 无借出/QC 的样品在双权齐全时允许删除
  const delFormAllowed = host.querySelector(`[data-sample-form="${deletable.id}"]`) as HTMLElement;
  expect((getByRole(delFormAllowed, 'button', { name: '删除', exact: true }) as HTMLButtonElement).disabled).toBe(false);
});

it('W104: sorts full sample ledger before 10/page pagination and resets page on sort change', () => {
  store.state!.fulfillment.samples = Array.from({ length: 12 }, (_, i) => ({
    ...fabric(`smp-sort-${i + 1}`, '米样', '米', 5, 5),
    name: i === 11 ? 'ZZZ-末页档案' : `AAA-档案-${String(i + 1).padStart(2, '0')}`,
    source: { kind: 'manual' as const, description: `来源-${i + 1}` },
  }));
  render();

  const table = () => getByRole(host, 'table', { name: '样品台账' });
  const rows = () => getAllByRole(table(), 'row').slice(1);
  expect(rows()).toHaveLength(10);
  expect(table().textContent).not.toContain('ZZZ-末页档案');

  // 翻到第 2 页确认末页档案在那里
  act(() => getByRole(table(), 'button', { name: '下一页' }).click());
  expect(table().textContent).toContain('2 / 2');
  expect(table().textContent).toContain('ZZZ-末页档案');

  // 点击「面料档案」升序→降序：重置回 1 / 2 且末页 ZZZ-末页档案浮到第 1 页第 1 行
  act(() => getByRole(table(), 'columnheader', { name: '面料档案' }).click());
  expect(table().textContent).toContain('1 / 2');
  act(() => getByRole(table(), 'columnheader', { name: '面料档案' }).click());
  expect(getByRole(table(), 'columnheader', { name: '面料档案' }).getAttribute('aria-sort')).toBe('descending');
  expect(rows()[0].textContent).toContain('ZZZ-末页档案');
});

it('W108: clamps internal page state when sample ledger shrinks from 3 pages to 2 pages', () => {
  const fullSamples = Array.from({ length: 22 }, (_, i) => ({
    ...fabric(`smp-w108-${i + 1}`, '米样', '米', 5, 5),
    name: `档案-${String(i + 1).padStart(2, '0')}`,
    source: { kind: 'manual' as const, description: `来源-${i + 1}` },
  }));
  store.state = { ...store.state!, fulfillment: { ...store.state!.fulfillment, samples: fullSamples } };
  render();

  const table = () => getByRole(host, 'table', { name: '样品台账' });
  act(() => getByRole(table(), 'button', { name: '下一页' }).click());
  act(() => getByRole(table(), 'button', { name: '下一页' }).click());
  expect(table().textContent).toContain('3 / 3');

  store.state = { ...store.state!, fulfillment: { ...store.state!.fulfillment, samples: fullSamples.slice(0, 12) } };
  render();
  expect(table().textContent).toContain('2 / 2');

  // 恢复 22 条后停留在第 2 页，证明内部 page 已回夹而非仅渲染期截断
  store.state = { ...store.state!, fulfillment: { ...store.state!.fulfillment, samples: fullSamples } };
  render();
  expect(table().textContent).toContain('2 / 3');
});

it('W109: prefills single known sample location on partial return, falls back when cleared, and never prefills 多个位置 or 位置未记录', async () => {
  // 1) 单一明确位置（部分在库、部分借出）
  const single = { ...fabric('smp-ret-single', '米样', '米', 5, 3), source: { kind: 'manual' as const, description: '单位置留样' }, location: '样品间 A架', positions: [{ location: '样品间 A架', available: 3 }] };
  store.state!.fulfillment.samples.push(single);
  store.state!.fulfillment.sampleMovements.push({
    id: 'loan-ret-single', sampleId: single.id, kind: 'lend', quantity: 2, person: '李工', location: '', note: '', at: '2026-10-12T04:00:00Z', actor: '业务员',
  });
  store.run.mockResolvedValue({ result: { id: 'mv-ret-1' }, revision: 2 });
  render(single.id);

  await act(async () => getByRole(host.querySelector(`[data-sample-form="${single.id}"]`) as HTMLElement, 'button', { name: '归还', exact: true }).click());
  let dialog = getByRole(document.body, 'dialog', { name: '登记分次归还 · 米样' });
  let locInput = getByRole(dialog, 'textbox', { name: '新位置', exact: true }) as HTMLInputElement;
  expect(locInput.value).toBe('样品间 A架');
  expect(dialog.textContent).toContain('留空将归还至 样品间 A架');

  // 清空或仅输入空格后提交仍保留当前单一位置，避免产生“位置未记录”或裂变成“多个位置”
  act(() => fireEvent.change(getByRole(dialog, 'spinbutton', { name: '本次数量（米）' }), { target: { value: '1' } }));
  act(() => fireEvent.change(locInput, { target: { value: '' } }));
  await act(async () => getByRole(dialog, 'button', { name: '保存流转' }).click());
  expect(store.run).toHaveBeenLastCalledWith({
    type: 'fulfillment.samples.move',
    payload: expect.objectContaining({ id: single.id, kind: 'return', loanId: 'loan-ret-single', quantity: 1, location: '样品间 A架' }),
  }, { expectedRevision: 1 });

  await act(async () => getByRole(host.querySelector(`[data-sample-form="${single.id}"]`) as HTMLElement, 'button', { name: '归还', exact: true }).click());
  dialog = getByRole(document.body, 'dialog', { name: '登记分次归还 · 米样' });
  locInput = getByRole(dialog, 'textbox', { name: '新位置', exact: true }) as HTMLInputElement;
  act(() => fireEvent.change(getByRole(dialog, 'spinbutton', { name: '本次数量（米）' }), { target: { value: '1' } }));
  act(() => fireEvent.change(locInput, { target: { value: '   ' } }));
  await act(async () => getByRole(dialog, 'button', { name: '保存流转' }).click());
  expect(store.run).toHaveBeenLastCalledWith({
    type: 'fulfillment.samples.move',
    payload: expect.objectContaining({ id: single.id, kind: 'return', loanId: 'loan-ret-single', quantity: 1, location: '样品间 A架' }),
  }, { expectedRevision: 1 });

  // 显式改填新位置时提交新位置
  await act(async () => getByRole(host.querySelector(`[data-sample-form="${single.id}"]`) as HTMLElement, 'button', { name: '归还', exact: true }).click());
  dialog = getByRole(document.body, 'dialog', { name: '登记分次归还 · 米样' });
  locInput = getByRole(dialog, 'textbox', { name: '新位置', exact: true }) as HTMLInputElement;
  act(() => fireEvent.change(getByRole(dialog, 'spinbutton', { name: '本次数量（米）' }), { target: { value: '1' } }));
  act(() => fireEvent.change(locInput, { target: { value: '样品间 B架' } }));
  await act(async () => getByRole(dialog, 'button', { name: '保存流转' }).click());
  expect(store.run).toHaveBeenLastCalledWith({
    type: 'fulfillment.samples.move',
    payload: expect.objectContaining({ id: single.id, kind: 'return', loanId: 'loan-ret-single', quantity: 1, location: '样品间 B架' }),
  }, { expectedRevision: 1 });

  // 2) 全部借出（available === 0）但原单一位置已知时仍预填原位置
  const allLent = { ...fabric('smp-ret-zero', '米样', '米', 2, 0), source: { kind: 'manual' as const, description: '全借出留样' }, location: '样品间 C架', positions: [{ location: '样品间 C架', available: 0 }] };
  store.state!.fulfillment.samples.push(allLent);
  store.state!.fulfillment.sampleMovements.push({
    id: 'loan-ret-zero', sampleId: allLent.id, kind: 'lend', quantity: 2, person: '王工', location: '', note: '', at: '2026-10-12T05:00:00Z', actor: '业务员',
  });
  render(allLent.id);
  await act(async () => getByRole(host.querySelector(`[data-sample-form="${allLent.id}"]`) as HTMLElement, 'button', { name: '归还', exact: true }).click());
  dialog = getByRole(document.body, 'dialog', { name: '登记分次归还 · 米样' });
  locInput = getByRole(dialog, 'textbox', { name: '新位置', exact: true }) as HTMLInputElement;
  expect(locInput.value).toBe('样品间 C架');
  await act(async () => getByRole(dialog, 'button', { name: '取消', exact: true }).click());

  // 3) 当前为“多个位置”时不误填字面量“多个位置”，并提示留空语义
  const multi = {
    ...fabric('smp-ret-multi', '米样', '米', 5, 3),
    source: { kind: 'manual' as const, description: '多位置留样' },
    location: '多个位置',
    positions: [{ location: '样品间 A架', available: 2 }, { location: '样品间 B架', available: 1 }],
  };
  store.state!.fulfillment.samples.push(multi);
  store.state!.fulfillment.sampleMovements.push({
    id: 'loan-ret-multi', sampleId: multi.id, kind: 'lend', quantity: 2, person: '赵工', location: '', note: '', at: '2026-10-12T06:00:00Z', actor: '业务员',
  });
  render(multi.id);
  await act(async () => getByRole(host.querySelector(`[data-sample-form="${multi.id}"]`) as HTMLElement, 'button', { name: '归还', exact: true }).click());
  dialog = getByRole(document.body, 'dialog', { name: '登记分次归还 · 米样' });
  locInput = getByRole(dialog, 'textbox', { name: '新位置', exact: true }) as HTMLInputElement;
  expect(locInput.value).toBe('');
  expect(locInput.value).not.toBe('多个位置');
  expect(dialog.textContent).toContain('留空将记为位置未记录');
  act(() => fireEvent.change(getByRole(dialog, 'spinbutton', { name: '本次数量（米）' }), { target: { value: '1' } }));
  act(() => fireEvent.change(locInput, { target: { value: '展示厅' } }));
  await act(async () => getByRole(dialog, 'button', { name: '保存流转' }).click());
  expect(store.run).toHaveBeenLastCalledWith({
    type: 'fulfillment.samples.move',
    payload: expect.objectContaining({ id: multi.id, kind: 'return', loanId: 'loan-ret-multi', quantity: 1, location: '展示厅' }),
  }, { expectedRevision: 1 });

  // 4) 字面量“位置未记录”也不误填
  const unrecorded = { ...fabric('smp-ret-unrec', '米样', '米', 2, 1), source: { kind: 'manual' as const, description: '未记录位置留样' }, location: '位置未记录', positions: [{ location: '位置未记录', available: 1 }] };
  store.state!.fulfillment.samples.push(unrecorded);
  store.state!.fulfillment.sampleMovements.push({
    id: 'loan-ret-unrec', sampleId: unrecorded.id, kind: 'lend', quantity: 1, person: '陈工', location: '', note: '', at: '2026-10-12T07:00:00Z', actor: '业务员',
  });
  render(unrecorded.id);
  await act(async () => getByRole(host.querySelector(`[data-sample-form="${unrecorded.id}"]`) as HTMLElement, 'button', { name: '归还', exact: true }).click());
  dialog = getByRole(document.body, 'dialog', { name: '登记分次归还 · 米样' });
  locInput = getByRole(dialog, 'textbox', { name: '新位置', exact: true }) as HTMLInputElement;
  expect(locInput.value).toBe('');
  expect(dialog.textContent).toContain('留空将记为位置未记录');
  await act(async () => getByRole(dialog, 'button', { name: '取消', exact: true }).click());

  // 5) 多条 positions 中仅 1 条 available > 0、其余 available === 0 时预填唯一在库位置
  const onePositive = {
    ...fabric('smp-ret-one-pos', '米样', '米', 4, 2),
    source: { kind: 'manual' as const, description: '单正余额留样' },
    location: '多个位置',
    positions: [{ location: '旧架位', available: 0 }, { location: '样品间 D架', available: 2 }],
  };
  store.state!.fulfillment.samples.push(onePositive);
  store.state!.fulfillment.sampleMovements.push({
    id: 'loan-ret-one-pos', sampleId: onePositive.id, kind: 'lend', quantity: 2, person: '孙工', location: '', note: '', at: '2026-10-12T08:00:00Z', actor: '业务员',
  });
  render(onePositive.id);
  await act(async () => getByRole(host.querySelector(`[data-sample-form="${onePositive.id}"]`) as HTMLElement, 'button', { name: '归还', exact: true }).click());
  dialog = getByRole(document.body, 'dialog', { name: '登记分次归还 · 米样' });
  locInput = getByRole(dialog, 'textbox', { name: '新位置', exact: true }) as HTMLInputElement;
  expect(locInput.value).toBe('样品间 D架');
  expect(dialog.textContent).toContain('留空将归还至 样品间 D架');
  await act(async () => getByRole(dialog, 'button', { name: '取消', exact: true }).click());
});

it('W109: translates return location blank-handling hints cleanly in en-US with zero Chinese remnants', async () => {
  const singleEn = {
    ...fabric('smp-ret-en-single', '米样', '米', 3, 2),
    source: { kind: 'manual' as const, description: 'Single rack sample' },
    location: 'Rack A',
    positions: [{ location: 'Rack A', available: 2 }],
  };
  const multiEn = {
    ...fabric('smp-ret-en-multi', '米样', '米', 5, 3),
    source: { kind: 'manual' as const, description: 'Multi rack sample' },
    location: '多个位置',
    positions: [{ location: 'Rack A', available: 2 }, { location: 'Rack B', available: 1 }],
  };
  store.state!.fulfillment.samples.push(singleEn, multiEn);
  store.state!.fulfillment.sampleMovements.push(
    { id: 'loan-ret-en-1', sampleId: singleEn.id, kind: 'lend', quantity: 2, person: 'Sam', location: '', note: '', at: '2026-10-12T04:00:00Z', actor: 'Sam' },
    { id: 'ret-ret-en-hist', sampleId: singleEn.id, kind: 'return', loanId: 'loan-ret-en-1', quantity: 1, person: 'Sam', location: 'Rack A', note: '', at: '2026-10-12T06:00:00Z', actor: 'Sam' },
    { id: 'loan-ret-en-2', sampleId: multiEn.id, kind: 'lend', quantity: 2, person: 'Sam', location: '', note: '', at: '2026-10-12T05:00:00Z', actor: 'Sam' },
  );
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    render(singleEn.id);
    // Timeline history keeps past-tense "Returned" while action button uses verb "Return"
    expect(host.querySelector('.mist-timeline')?.textContent).toContain('Returned');
    const singleGroup = host.querySelector(`[data-sample-form="${singleEn.id}"]`) as HTMLElement;
    expect(queryByRole(singleGroup, 'button', { name: 'Returned', exact: true })).toBeNull();
    await act(async () => getByRole(singleGroup, 'button', { name: 'Return', exact: true }).click());
    let dialog = getByRole(document.body, 'dialog', { name: 'Register Partial Return · Meter sample' });
    expect(getByRole(dialog, 'spinbutton', { name: 'Quantity (m)' })).toBeTruthy();
    expect(getByRole(dialog, 'textbox', { name: 'New location', exact: true })).toBeTruthy();
    expect(getByRole(dialog, 'button', { name: 'Save movement', exact: true })).toBeTruthy();
    let hintEl = dialog.querySelector('.mist-field-hint') as HTMLElement;
    expect(hintEl).not.toBeNull();
    expect(hintEl.textContent).toBe('Leave blank to return to Rack A');
    expect(hintEl.textContent).not.toMatch(/[\u4e00-\u9fff]/);
    await act(async () => getByRole(dialog, 'button', { name: 'Cancel', exact: true }).click());

    render(multiEn.id);
    await act(async () => getByRole(host.querySelector(`[data-sample-form="${multiEn.id}"]`) as HTMLElement, 'button', { name: 'Return', exact: true }).click());
    dialog = getByRole(document.body, 'dialog', { name: 'Register Partial Return · Meter sample' });
    expect(getByRole(dialog, 'spinbutton', { name: 'Quantity (m)' })).toBeTruthy();
    expect(getByRole(dialog, 'textbox', { name: 'New location', exact: true })).toBeTruthy();
    expect(getByRole(dialog, 'button', { name: 'Save movement', exact: true })).toBeTruthy();
    hintEl = dialog.querySelector('.mist-field-hint') as HTMLElement;
    expect(hintEl).not.toBeNull();
    expect(hintEl.textContent).toBe('Leave blank to record location as unrecorded');
    expect(hintEl.textContent).not.toMatch(/[\u4e00-\u9fff]/);
    await act(async () => getByRole(dialog, 'button', { name: 'Cancel', exact: true }).click());

    // Ensure official unit '个' (which maps to '' in en-US-reviewed.ts) never renders 'Quantity ()'
    const pcsUnitEn = {
      ...fabric('smp-ret-en-ge', '米样', '个', 3, 2),
      source: { kind: 'manual' as const, description: 'Unit-ge sample' },
      location: 'Rack C',
      positions: [{ location: 'Rack C', available: 2 }],
    };
    store.state!.fulfillment.samples.push(pcsUnitEn);
    store.state!.fulfillment.sampleMovements.push(
      { id: 'loan-ret-en-ge', sampleId: pcsUnitEn.id, kind: 'lend', quantity: 1, person: 'Sam', location: '', note: '', at: '2026-10-12T07:00:00Z', actor: 'Sam' },
    );
    render(pcsUnitEn.id);
    await act(async () => getByRole(host.querySelector(`[data-sample-form="${pcsUnitEn.id}"]`) as HTMLElement, 'button', { name: 'Return', exact: true }).click());
    dialog = getByRole(document.body, 'dialog', { name: 'Register Partial Return · Meter sample' });
    expect(getByRole(dialog, 'spinbutton', { name: 'Quantity (pcs)' })).toBeTruthy();
    expect(dialog.textContent).not.toContain('Quantity ()');
    await act(async () => getByRole(dialog, 'button', { name: 'Cancel', exact: true }).click());
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W112: uses imperative verbs on en-US sample action buttons while keeping past participles in timeline and pcs unit', async () => {
  const sample = {
    ...fabric('smp-w112-verbs', '米样', '个', 5, 3),
    source: { kind: 'manual' as const, description: 'Verb and unit sample' },
    location: 'Rack D',
    positions: [{ location: 'Rack D', available: 3 }],
  };
  store.state!.fulfillment.samples.push(sample);
  store.state!.fulfillment.sampleMovements.push(
    { id: 'mv-lend', sampleId: sample.id, kind: 'lend', quantity: 2, person: 'Lin', location: 'Rack D', note: '', at: '2026-10-12T01:00:00Z', actor: 'Lin' },
    { id: 'mv-send', sampleId: sample.id, kind: 'send', quantity: 1, person: 'Acme', location: 'Rack D', note: '', at: '2026-10-12T02:00:00Z', actor: 'Lin' },
    { id: 'mv-move', sampleId: sample.id, kind: 'move', quantity: 0, person: 'Lin', location: 'Rack D', note: '', at: '2026-10-12T03:00:00Z', actor: 'Lin' },
    { id: 'mv-ret', sampleId: sample.id, kind: 'return', loanId: 'mv-lend', quantity: 1, person: 'Lin', location: 'Rack D', note: '', at: '2026-10-12T04:00:00Z', actor: 'Lin' },
  );
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    render(sample.id);
    const group = host.querySelector(`[data-sample-form="${sample.id}"]`) as HTMLElement;
    expect(getByRole(group, 'button', { name: 'Lend', exact: true })).toBeTruthy();
    expect(getByRole(group, 'button', { name: 'Send', exact: true })).toBeTruthy();
    expect(getByRole(group, 'button', { name: 'Return', exact: true })).toBeTruthy();
    expect(getByRole(group, 'button', { name: 'Relocate', exact: true })).toBeTruthy();
    expect(queryByRole(group, 'button', { name: 'Borrowed', exact: true })).toBeNull();
    expect(queryByRole(group, 'button', { name: 'Sent', exact: true })).toBeNull();
    expect(queryByRole(group, 'button', { name: 'Returned', exact: true })).toBeNull();
    expect(queryByRole(group, 'button', { name: 'Relocated', exact: true })).toBeNull();
    expect(group.textContent).toContain('3 / 5 pcs');
    expect(group.textContent).not.toContain('3 / 5 个');
    const timelineText = host.querySelector('.mist-timeline')?.textContent || '';
    expect(timelineText).toContain('Borrowed');
    expect(timelineText).toContain('Sent');
    expect(timelineText).toContain('Relocated');
    expect(timelineText).toContain('Returned');
    expect(timelineText).toContain('2 pcs');
    expect(timelineText).not.toContain('2 个');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W109: exposes safe bottom clearance and sticky ledger card hooks for SamplesPage and its wizard', async () => {
  store.state!.fulfillment.samples.push(fabric('smp-layout', '米样', '米', 3, 3));
  render('smp-layout');

  expect(host.querySelector('.mist-split > [data-samples-list]')).not.toBeNull();
  expect(host.querySelector('[data-sample-detail]')).not.toBeNull();
  expect(host.querySelector('[data-sample-form="smp-layout"]')).not.toBeNull();

  await act(async () => getByRole(host, 'button', { name: '新建样品', exact: true }).click());
  expect(host.querySelector('[data-samples-wizard] > .mist-page')).not.toBeNull();

  const fs = await import('node:fs');
  const path = await import('node:path');
  const css = fs.readFileSync(path.resolve(__dirname, '../../../../../styles/mist/patterns.css'), 'utf8');
  expect(css).toMatch(/\.mist-scroll\s*\{[^}]*padding:\s*8px 32px 88px;/);
  expect(css).not.toMatch(/\.mist-page:has\(\[data-sample-detail\],\s*\[data-samples-list\]\)/);
  expect(css).not.toMatch(/\[data-samples-wizard\]\s*>\s*\.mist-page\s*\{\s*padding-bottom:/);
  expect(css).toContain('[data-samples-wizard] .mist-wizard > .mist-card { scroll-margin-bottom: 112px; }');
  expect(css).toMatch(/@media\s*\(min-width:\s*1181px\)\s*\{[\s\S]*?\.mist-split\s*>\s*\[data-samples-list\]\s*\{[\s\S]*?position:\s*sticky;[\s\S]*?overflow-y:\s*auto;/);
});

it('W126: pins expectedRevision at dialog open (including revision 0 and re-renders) for all sample commands', async () => {
  const sample = shippingCustodyFixture();
  store.workspace = { id: 'workspace', revision: 0 };
  render(sample.id);

  // 1) shippingBasis pins revision 0 even after workspace bumps to 9 AND React re-renders
  await act(async () => getByRole(host.querySelector(`[data-sample-form="${sample.id}"]`) as HTMLElement, 'button', { name: '确认数量口径', exact: true }).click());
  store.workspace = { id: 'workspace', revision: 9 };
  render(sample.id);
  let dialog = getByRole(document.body, 'dialog', { name: '补记样品数量口径' });
  act(() => fireEvent.change(getByRole(dialog, 'combobox', { name: '数量口径' }), { target: { value: 'included' } }));
  act(() => fireEvent.change(getByRole(dialog, 'textbox', { name: '确认依据' }), { target: { value: 'Revision pinned check' } }));
  await act(async () => getByRole(dialog, 'button', { name: '确认并补记' }).click());
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.samples.shippingBasis', payload: expect.objectContaining({ id: sample.id, kind: 'included' }) },
    { expectedRevision: 0 },
  );

  // 2) movement pins revision 9 even after workspace bumps to 12 AND React re-renders
  const ordinary = fabric('smp-rev-move', '米样', '米', 2, 2);
  store.state!.fulfillment.samples.push(ordinary);
  render(ordinary.id);
  await act(async () => getByRole(host.querySelector(`[data-sample-form="${ordinary.id}"]`) as HTMLElement, 'button', { name: '移位', exact: true }).click());
  store.workspace = { id: 'workspace', revision: 12 };
  render(ordinary.id);
  dialog = getByRole(document.body, 'dialog', { name: '登记移位 · 米样' });
  act(() => fireEvent.change(getByRole(dialog, 'textbox', { name: '新位置', exact: true }), { target: { value: 'Rack Z' } }));
  await act(async () => getByRole(dialog, 'button', { name: '保存流转' }).click());
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.samples.move', payload: expect.objectContaining({ id: ordinary.id, kind: 'move', location: 'Rack Z' }) },
    { expectedRevision: 9 },
  );

  // 3) delete pins revision 12 even after workspace bumps to 15 AND React re-renders
  const scrapped = fabric('smp-rev-del', '米样', '米', 1, 0);
  store.state!.fulfillment.samples.push(scrapped);
  store.state!.fulfillment.sampleMovements.push(
    { id: 'mv-rev-del-recv', sampleId: scrapped.id, kind: 'receive', quantity: 1, person: '业务员', location: 'A-01', note: '', actor: '业务员', at: '2026-10-10T08:00:00Z' },
    { id: 'mv-rev-del-scrap', sampleId: scrapped.id, kind: 'scrap', quantity: 1, person: '', location: '', note: 'damaged', actor: '业务员', at: '2026-10-11T08:00:00Z' },
  );
  render(scrapped.id);
  await act(async () => getByRole(host.querySelector(`[data-sample-form="${scrapped.id}"]`) as HTMLElement, 'button', { name: '删除', exact: true }).click());
  store.workspace = { id: 'workspace', revision: 15 };
  render(scrapped.id);
  dialog = getByRole(document.body, 'dialog', { name: `删除样品 · ${scrapped.code}` });
  act(() => fireEvent.change(getByRole(dialog, 'textbox', { name: '删除原因' }), { target: { value: 'cleanup' } }));
  await act(async () => getByRole(dialog, 'button', { name: '确认删除' }).click());
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.samples.delete', payload: { id: scrapped.id, reason: 'cleanup' } },
    { expectedRevision: 12 },
  );

  // 4) editSpec (ordinary field without manualLinks) pins revision 15 after bump to 18 & re-render
  store.run.mockResolvedValue({ result: { id: ordinary.id }, revision: 16 });
  render(ordinary.id);
  await act(async () => getByRole(host.querySelector(`[data-sample-form="${ordinary.id}"]`) as HTMLElement, 'button', { name: '编辑资料', exact: true }).click());
  store.workspace = { id: 'workspace', revision: 18 };
  render(ordinary.id);
  act(() => fireEvent.change(getByRole(host, 'textbox', { name: '备注', exact: true }), { target: { value: 'Updated note' } }));
  while (queryByRole(host, 'button', { name: '下一步', exact: true })) {
    await act(async () => getByRole(host, 'button', { name: '下一步', exact: true }).click());
  }
  await act(async () => getByRole(host, 'button', { name: '确认保存', exact: true }).click());
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.samples.edit', payload: expect.objectContaining({ id: ordinary.id, note: 'Updated note' }) },
    { expectedRevision: 15 },
  );

  // 5) openSampleQc pins revision 18 after bump to 21 & re-render
  store.state!.devs.push({ id: 'dev', code: 'DEV-QC', values: { domain: 'fabric' } } as any);
  store.state!.versions.push({ id: 'ver', devId: 'dev', factory: '试样厂', label: 'R1' } as any);
  store.run.mockResolvedValue({ result: { id: 'qc-new' }, revision: 19 });
  render(ordinary.id);
  await act(async () => getByRole(host.querySelector(`[data-sample-form="${ordinary.id}"]`) as HTMLElement, 'button', { name: '查看 / 发起本样品QC', exact: true }).click());
  store.workspace = { id: 'workspace', revision: 21 };
  render(ordinary.id);
  await act(async () => getByRole(host, 'button', { name: '下一步', exact: true }).click());
  await act(async () => getByRole(host, 'button', { name: '发起送检', exact: true }).click());
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.qc.request', payload: expect.objectContaining({ sampleId: ordinary.id, domain: 'fabric', kind: 'sample' }) },
    { expectedRevision: 18 },
  );

  // 6) create pins revision 21 after bump to 24 & re-render
  store.run.mockResolvedValue({ result: { id: 'smp-created' }, revision: 22 });
  render();
  await act(async () => getByRole(host, 'button', { name: '新建样品', exact: true }).click());
  store.workspace = { id: 'workspace', revision: 24 };
  render();
  act(() => fireEvent.change(getByRole(host, 'textbox', { name: /名称/ }), { target: { value: 'Pinned create' } }));
  await act(async () => getByRole(host, 'button', { name: '下一步', exact: true }).click());
  act(() => fireEvent.change(getByRole(host, 'combobox', { name: /^形态/ }), { target: { value: '米样' } }));
  while (queryByRole(host, 'button', { name: '下一步', exact: true })) {
    await act(async () => getByRole(host, 'button', { name: '下一步', exact: true }).click());
  }
  await act(async () => getByRole(host, 'button', { name: '登记样品', exact: true }).click());
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.samples.create', payload: expect.objectContaining({ name: 'Pinned create' }) },
    { expectedRevision: 21 },
  );

  // 7) synchronize sends current revision 24
  await act(async () => getByRole(host, 'button', { name: '同步已返样版本', exact: true }).click());
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.samples.sync', payload: {} },
    { expectedRevision: 24 },
  );
});

it('W126: blocks non-finite, negative, excess-precision, and non-decimal feeAmount aligned with mistMoneyMinor', async () => {
  // Direct guard coverage aligned with server/src/shared/mistWorkspacePure.ts mistMoneyMinor
  for (const bad of [
    Infinity, -Infinity, NaN, -0, -5, 1e-7, 1e13, 12.345,
    'Infinity', 'NaN', '1e309', '-0', '-5', '1e-7', '0x10', '0b10', '0o10',
    '12abc', '1,000', '12.345', '10000000000000', 'abc', true, false,
  ]) {
    expect(parseOptionalSampleFeeAmount(bad, 'zh-CN')).toEqual({ error: '寄样费须为最多两位小数的非负金额' });
    expect(parseOptionalSampleFeeAmount(bad, 'en-US')).toEqual({ error: 'Sample sending fee must be a valid non-negative number with up to 2 decimal places' });
  }
  for (const empty of [undefined, null, '', '   ']) {
    expect(parseOptionalSampleFeeAmount(empty, 'zh-CN')).toEqual({});
    expect(parseOptionalSampleFeeAmount(empty, 'en-US')).toEqual({});
  }
  expect(parseOptionalSampleFeeAmount('0', 'zh-CN')).toEqual({ value: 0 });
  expect(parseOptionalSampleFeeAmount('0.00', 'en-US')).toEqual({ value: 0 });
  expect(parseOptionalSampleFeeAmount(0, 'en-US')).toEqual({ value: 0 });
  expect(parseOptionalSampleFeeAmount('18.5', 'en-US')).toEqual({ value: 18.5 });
  expect(parseOptionalSampleFeeAmount('18.50', 'zh-CN')).toEqual({ value: 18.5 });

  // End-to-end dialog coverage
  const sample = fabric('smp-fee-check', '米样', '米', 2, 2);
  store.state!.fulfillment.samples.push(sample);
  render(sample.id);
  await act(async () => getByRole(host.querySelector(`[data-sample-form="${sample.id}"]`) as HTMLElement, 'button', { name: '寄出', exact: true }).click());
  let dialog = getByRole(document.body, 'dialog', { name: '登记永久寄出 · 米样' });
  act(() => fireEvent.change(getByRole(dialog, 'textbox', { name: '收件人 / 公司' }), { target: { value: 'Acme Corp' } }));
  let feeInput = getByRole(dialog, 'spinbutton', { name: '寄样费' }) as HTMLInputElement;
  expect(feeInput.step).toBe('0.01');

  for (const bad of ['-5', '12.345']) {
    act(() => fireEvent.change(feeInput, { target: { value: bad } }));
    await act(async () => getByRole(dialog, 'button', { name: '保存流转' }).click());
    expect(dialog.textContent).toContain('寄样费须为最多两位小数的非负金额');
    expect(store.run).not.toHaveBeenCalled();
  }

  // '0', '', and '   ' submit cleanly without a fee payload
  for (const zeroLike of ['0', '', '   ']) {
    render(sample.id);
    await act(async () => getByRole(host.querySelector(`[data-sample-form="${sample.id}"]`) as HTMLElement, 'button', { name: '寄出', exact: true }).click());
    dialog = getByRole(document.body, 'dialog', { name: '登记永久寄出 · 米样' });
    act(() => fireEvent.change(getByRole(dialog, 'textbox', { name: '收件人 / 公司' }), { target: { value: 'Acme Corp' } }));
    feeInput = getByRole(dialog, 'spinbutton', { name: '寄样费' }) as HTMLInputElement;
    act(() => fireEvent.change(feeInput, { target: { value: zeroLike } }));
    await act(async () => getByRole(dialog, 'button', { name: '保存流转' }).click());
    const lastPayload = store.run.mock.calls.at(-1)?.[0]?.payload;
    expect(lastPayload).not.toHaveProperty('fee');
  }

  render(sample.id);
  await act(async () => getByRole(host.querySelector(`[data-sample-form="${sample.id}"]`) as HTMLElement, 'button', { name: '寄出', exact: true }).click());
  dialog = getByRole(document.body, 'dialog', { name: '登记永久寄出 · 米样' });
  act(() => fireEvent.change(getByRole(dialog, 'textbox', { name: '收件人 / 公司' }), { target: { value: 'Acme Corp' } }));
  feeInput = getByRole(dialog, 'spinbutton', { name: '寄样费' }) as HTMLInputElement;
  act(() => fireEvent.change(feeInput, { target: { value: '18.5' } }));
  await act(async () => getByRole(dialog, 'button', { name: '保存流转' }).click());
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.samples.move', payload: expect.objectContaining({ id: sample.id, kind: 'send', fee: { amount: 18.5, currency: 'CNY' } }) },
    { expectedRevision: 1 },
  );
});

it('W126: renders en-US pills, movement/delete/basis dialogs, and validation errors without Chinese remnants', async () => {
  const shipping = shippingCustodyFixture();
  const state = store.state!;
  state.fulfillment.productionFacts = [{ productionId: 'custody-production', sizes: [{ size: 'M', quantity: 8 }] }] as any;
  state.fulfillment.shipments[0].state = 'ready';
  delete state.fulfillment.shipments[0].departedAt;
  confirmShippingSampleBasis(
    state,
    { id: shipping.id, kind: 'included', sourceSnapshot: shippingSampleSourceSnapshot(state, shipping), evidence: 'Actual 4 members', fileIds: [] },
    { id: () => crypto.randomUUID(), now: '2026-11-19T14:00:00Z', actorName: 'Sales' },
  );
  state.members = [{ userId: 'borrower', name: 'Sam', addedBy: 'sales', addedByName: 'Sales', addedAt: '2026-11-18T00:00:00Z' }];
  (store.workspace as any).commercialSampleLoanSources = {
    [shipping.id]: { status: 'available', kind: 'warehouse', quantity: 4, unit: '件', options: [{ stockId: 'stock-en', location: 'Rack A', label: 'PO-1', maxQuantity: 4, unit: '件' }] },
  };
  const multiLoc = {
    ...fabric('smp-en-multi-loc', '米样', '米', 5, 5),
    location: '多个位置',
    positions: [{ location: '', available: 2 }, { location: 'Rack B', available: 3 }],
    source: { kind: 'manual' as const, description: 'Multi location' },
  };
  const lentEn = {
    ...fabric('smp-en-lent', '米样', '米', 3, 1),
    location: 'Rack A',
    positions: [{ location: 'Rack A', available: 1 }],
    source: { kind: 'manual' as const, description: 'Lent sample' },
  };
  const scrappedEn = {
    ...fabric('smp-en-del', '米样', '米', 1, 0),
    source: { kind: 'manual' as const, description: 'Scrapped sample' },
  };
  state.fulfillment.samples.push(multiLoc, lentEn, scrappedEn);
  state.fulfillment.sampleMovements.push(
    { id: 'loan-en-1', sampleId: lentEn.id, kind: 'lend', quantity: 2, person: 'Sam', location: '', note: '', at: '2026-10-12T04:00:00Z', actor: 'Sam' },
    { id: 'recv-en-del', sampleId: scrappedEn.id, kind: 'receive', quantity: 1, person: 'Sam', location: 'Rack A', note: '', at: '2026-10-10T08:00:00Z', actor: 'Sam' },
    { id: 'scrap-en-del', sampleId: scrappedEn.id, kind: 'scrap', quantity: 1, person: '', location: '', note: 'damaged', at: '2026-10-11T08:00:00Z', actor: 'Sam' },
  );

  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });

    // 1) Detail pills (category + status + role) & commercial lend dialog
    render(shipping.id);
    const pills = [...host.querySelectorAll('[data-sample-detail] .mist-pill')].map(el => el.textContent?.trim() || '');
    expect(pills).toContain('Garment');
    expect(pills).toContain('Sample for shipping');
    for (const pill of pills) expect(pill).not.toMatch(/[\u4e00-\u9fff]/);

    await act(async () => getByRole(host.querySelector(`[data-sample-form="${shipping.id}"]`) as HTMLElement, 'button', { name: 'Lend', exact: true }).click());
    let dialog = getByRole(document.body, 'dialog', { name: 'Register Loan · Sample for shipping' });
    expect(dialog.textContent).toContain('Commercial source · PO-1 (maximum 4 pcs)');
    expect(dialog.textContent).not.toMatch(/[\u4e00-\u9fff]/);
    await act(async () => getByRole(dialog, 'button', { name: 'Cancel', exact: true }).click());

    // 2) Confirm quantity basis readonly quantity unit
    await act(async () => getByRole(host.querySelector(`[data-sample-form="${shipping.id}"]`) as HTMLElement, 'button', { name: 'Correct quantity basis', exact: true }).click());
    dialog = getByRole(document.body, 'dialog', { name: 'Confirm sample quantity basis' });
    expect((getByRole(dialog, 'textbox', { name: 'Physical quantity' }) as HTMLInputElement).value).toBe('4 pcs');
    expect(dialog.textContent).not.toMatch(/[\u4e00-\u9fff]/);
    await act(async () => getByRole(dialog, 'button', { name: 'Cancel', exact: true }).click());

    // 3) Multi-location send dialog options & sendPurpose
    render(multiLoc.id);
    await act(async () => getByRole(host.querySelector(`[data-sample-form="${multiLoc.id}"]`) as HTMLElement, 'button', { name: 'Send', exact: true }).click());
    dialog = getByRole(document.body, 'dialog', { name: 'Register Permanent Dispatch · Meter sample' });
    const srcSelect = getByRole(dialog, 'combobox', { name: 'This Shipment Location' }) as HTMLSelectElement;
    expect(Array.from(srcSelect.options).map(o => o.textContent)).toEqual([
      'Please Select a Location',
      'Location Not Recorded · 2 m',
      'Rack B · 3 m',
    ]);
    act(() => fireEvent.change(srcSelect, { target: { value: 'Rack B' } }));
    act(() => fireEvent.change(getByRole(dialog, 'textbox', { name: 'Recipient / company' }), { target: { value: 'Acme Corp' } }));
    act(() => fireEvent.change(getByRole(dialog, 'spinbutton', { name: 'Sample sending fee' }), { target: { value: '-5' } }));
    await act(async () => getByRole(dialog, 'button', { name: 'Save movement' }).click());
    expect(dialog.textContent).toContain('Sample sending fee must be a valid non-negative number with up to 2 decimal places');
    expect(dialog.textContent).not.toMatch(/[\u4e00-\u9fff]/);
    await act(async () => getByRole(dialog, 'button', { name: 'Cancel', exact: true }).click());

    // 4) Return loan option uses English unit and Outstanding label
    render(lentEn.id);
    await act(async () => getByRole(host.querySelector(`[data-sample-form="${lentEn.id}"]`) as HTMLElement, 'button', { name: 'Return', exact: true }).click());
    dialog = getByRole(document.body, 'dialog', { name: 'Register Partial Return · Meter sample' });
    const loanSelect = getByRole(dialog, 'combobox', { name: 'Original loan' }) as HTMLSelectElement;
    expect(loanSelect.options[1].textContent).toContain('Sam · Outstanding 2 m · 2026-10-12');
    expect(dialog.textContent).not.toMatch(/[\u4e00-\u9fff]/);
    await act(async () => getByRole(dialog, 'button', { name: 'Cancel', exact: true }).click());

    // 5) Delete sample dialog title in en-US
    render(scrappedEn.id);
    await act(async () => getByRole(host.querySelector(`[data-sample-form="${scrappedEn.id}"]`) as HTMLElement, 'button', { name: 'Delete', exact: true }).click());
    dialog = getByRole(document.body, 'dialog', { name: `Delete sample · ${scrappedEn.code}` });
    expect(dialog.textContent).not.toMatch(/[\u4e00-\u9fff]/);
    await act(async () => getByRole(dialog, 'button', { name: 'Cancel', exact: true }).click());

    // 6) Shipping sample size branch & parseShippingSampleSizes errors in en-US (L518 / L525-529)
    render(undefined, { section: 'shipment:custody-ship', productionId: 'custody-production' });
    await act(async () => getByRole(host, 'button', { name: 'New sample', exact: true }).click());
    act(() => fireEvent.change(getByRole(host, 'textbox', { name: /Name/ }), { target: { value: 'Branch size test' } }));
    await act(async () => getByRole(host, 'button', { name: 'Next', exact: true }).click());
    const sizeGroup = getByRole(host, 'group', { name: 'Sizes and piece counts' });
    await act(async () => getByRole(sizeGroup, 'button', { name: 'Add Size', exact: true }).click());
    let sizeInput = sizeGroup.querySelector('input[type="text"], input:not([type])') as HTMLInputElement;
    let qtyInput = sizeGroup.querySelector('input[type="number"]') as HTMLInputElement;
    // Empty quantity triggers parseShippingSampleSizes format error mapped in en-US
    act(() => fireEvent.change(sizeInput, { target: { value: 'M' } }));
    act(() => fireEvent.change(qtyInput, { target: { value: '' } }));
    await act(async () => getByRole(host, 'button', { name: 'Next', exact: true }).click());
    expect(host.textContent).toContain('Enter sizes and quantities one per line, e.g. M:1');
    expect(host.textContent).not.toContain('尺码与件数请逐行填写');
    // Duplicate size triggers duplicate error mapped in en-US
    act(() => fireEvent.change(qtyInput, { target: { value: '1' } }));
    await act(async () => getByRole(sizeGroup, 'button', { name: 'Add Size', exact: true }).click());
    const sizeInputs = sizeGroup.querySelectorAll<HTMLInputElement>('input[type="text"], input:not([type])');
    const qtyInputs = sizeGroup.querySelectorAll<HTMLInputElement>('input[type="number"]');
    act(() => fireEvent.change(sizeInputs[1], { target: { value: 'm' } }));
    act(() => fireEvent.change(qtyInputs[1], { target: { value: '2' } }));
    await act(async () => getByRole(host, 'button', { name: 'Next', exact: true }).click());
    expect(host.textContent).toContain('Shipping sample sizes and piece counts are invalid or duplicated');
    expect(host.textContent).not.toContain('船样尺码与件数无效或重复');
    // Wrong branch size triggers branch error mapped in en-US
    await act(async () => getByRole(sizeGroup, 'button', { name: 'Remove row 2 size', exact: true }).click());
    sizeInput = sizeGroup.querySelector('input[type="text"], input:not([type])') as HTMLInputElement;
    qtyInput = sizeGroup.querySelector('input[type="number"]') as HTMLInputElement;
    act(() => fireEvent.change(sizeInput, { target: { value: 'XL' } }));
    act(() => fireEvent.change(qtyInput, { target: { value: '1' } }));
    await act(async () => getByRole(host, 'button', { name: 'Next', exact: true }).click());
    expect(host.textContent).toContain('Shipping sample sizes do not belong to this factory production branch (available: M)');
    expect(host.textContent).not.toContain('船样尺码不属于');
    await act(async () => getByRole(host, 'button', { name: 'Back to list', exact: true }).click());
    const discardBtn = queryByRole(document.body, 'button', { name: /Discard/i });
    if (discardBtn) await act(async () => discardBtn.click());

    // 7) Whole-number unit validation error in en-US (L589)
    render();
    await act(async () => getByRole(host, 'button', { name: 'New sample', exact: true }).click());
    act(() => fireEvent.change(getByRole(host, 'combobox', { name: /Category/ }), { target: { value: '成衣' } }));
    act(() => fireEvent.change(getByRole(host, 'textbox', { name: /Name/ }), { target: { value: 'Fractional garment' } }));
    await act(async () => getByRole(host, 'button', { name: 'Next', exact: true }).click());
    act(() => fireEvent.change(getByRole(host, 'combobox', { name: /^Form/ }), { target: { value: '船样' } }));
    act(() => fireEvent.change(getByRole(host, 'spinbutton', { name: /Quantity/ }), { target: { value: '1.5' } }));
    await act(async () => getByRole(host, 'button', { name: 'Next', exact: true }).click());
    await act(async () => getByRole(host, 'button', { name: 'Next', exact: true }).click());
    await act(async () => getByRole(host, 'button', { name: 'Register sample', exact: true }).click());
    expect(host.textContent).toContain('Samples measured in pcs must be registered as whole numbers');
    expect(host.textContent).not.toContain('须按整数登记');
    await act(async () => getByRole(host, 'button', { name: 'Back to list', exact: true }).click());
    const discardBtn2 = queryByRole(document.body, 'button', { name: /Discard/i });
    if (discardBtn2) await act(async () => discardBtn2.click());

    // 8) openSampleQc title in en-US has zero Chinese remnants
    state.devs.push({ id: 'qc-en-dev', code: 'DEV-EN-QC', values: { domain: 'fabric' } } as any);
    state.versions.push({ id: 'qc-en-ver', devId: 'qc-en-dev', factory: 'Mill A', label: 'R1' } as any);
    const qcSample = { ...fabric('smp-en-qc', '米样', '米', 2, 2), source: { kind: 'version' as const, devId: 'qc-en-dev', versionId: 'qc-en-ver' } };
    state.fulfillment.samples.push(qcSample);
    render(qcSample.id);
    await act(async () => getByRole(host, 'button', { name: 'View / Initiate QC for this sample', exact: true }).click());
    expect(host.textContent).toContain(`Send ${qcSample.code} for QC`);
    expect(host.textContent).not.toContain(`送检 ${qcSample.code}`);
    await act(async () => getByRole(host, 'button', { name: 'Back to list', exact: true }).click());

    // 9) balanceLines translates built-in form; custom form/location/category are preserved verbatim without regex mangling
    const customSample: FulfillmentSample = {
      id: 'smp-custom-keep',
      code: 'SMP-CUSTOM',
      name: 'Custom specimen',
      category: '特种辅料类',
      form: '确认样',
      unit: '件',
      quantity: 1,
      available: 1,
      location: '确认架',
      positions: [{ location: '确认架', available: 1 }],
      size: '',
      color: '',
      source: { kind: 'manual', description: 'Customer custom' },
      fileIds: [],
      note: '',
      createdAt: '2026-10-10T08:00:00Z',
    };
    state.fulfillment.samples.push(customSample);
    render(qcSample.id);
    const fabricTableText = host.querySelector('[data-samples-list]')?.textContent || '';
    expect(fabricTableText).toContain('Meter sample');
    expect(fabricTableText).not.toContain('米样');

    render(customSample.id);
    const detailText = host.querySelector('[data-sample-detail]')?.textContent || '';
    expect(detailText).toContain('特种辅料类');
    expect(detailText).toContain('确认样');
    expect(detailText).toContain('确认架');
    expect(detailText).not.toContain('Confirm 样');
    expect(detailText).not.toContain('Confirm 架');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W4-C P1-6: guards MOVE_LABEL & SAMPLE_SEND_PURPOSES prototype keys and suppresses stale synchronize errors after workspace switch', async () => {
  const s = store.state!;
  const smp = { ...fabric('smp-proto', '色样', '份', 2, 1), source: { kind: 'manual' as const, description: '测试' } };
  s.fulfillment.samples.push(smp);
  s.fulfillment.sampleMovements.push({
    id: 'mv-proto-1',
    sampleId: smp.id,
    kind: 'toString' as any,
    sendPurpose: 'constructor' as any,
    quantity: 1,
    person: '测试员',
    location: 'A-1',
    note: '原型键测试',
    at: '2026-10-13T10:00:00Z',
    actor: '业务员',
  });

  render(smp.id);
  const detailText = host.querySelector('[data-sample-detail]')?.textContent || '';
  expect(detailText).toContain('原型键测试');
  expect(detailText).not.toContain('function toString');
  expect(detailText).not.toContain('function Object');

  // Stale synchronize rejection after workspace switch must NOT show error banner
  let rejectSync!: (e: Error) => void;
  store.run.mockImplementationOnce(() => new Promise((_, rej) => { rejectSync = rej; }));
  store.workspace = { id: 'ws-smp-1', revision: 1 };
  render();
  await act(async () => getByRole(host, 'button', { name: '同步已返样版本' }).click());
  store.workspace = { id: 'ws-smp-2', revision: 2 };
  render();
  await act(async () => { rejectSync(new Error('旧工作区同步失败')); });
  expect(host.textContent).not.toContain('旧工作区同步失败');
});
