// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {getAllByRole,getByRole,queryByRole} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {GENERATED_EXPORT_EVENT,type GeneratedExportRequest} from '../../runtime/exportRequests';
import {createMistState,type MistState} from '../../../../../server/src/shared/mistWorkspace';
import type {FulfillmentShipment,FulfillmentDocument,FulfillmentCustoms} from '../../../../../server/src/shared/mistFulfillment';
import {Nav} from '../../nav';
const store=vi.hoisted(()=>({state:null as MistState|null,workspace:{id:'workspace',revision:1},loading:false,error:'',saving:false,pending:null,run:vi.fn(),refresh:vi.fn(),uploadFile:vi.fn(),downloadFile:vi.fn()}));
const session=vi.hoisted(()=>({userId:'ops',sessionKey:'s',denied:new Set<string>()}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>store,useOptionalMistWorkspace:()=>store}));
vi.mock('../../runtime/auth', () => { const useMistSession = ()=>({user:{id:session.userId,displayName:'后勤'},sessionKey:session.sessionKey,hasPermission:(p:string)=>!session.denied.has(p),canAccessView:()=>true}); return { useMistSession, useOptionalMistSession: useMistSession }; });
import {CustomsPage,createDialogRevisionStack,customsFlags,rebateEvidence} from './CustomsPage';
import {adjustItemSpec,translateCustomsBlocker} from './CustomsDeclarationPanel';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../../services/interfaceLanguage';
import {MistPresentedErrorContext} from '../../runtime/errorPresentation';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLElement,root:Root;const go=vi.fn();
function render(id?:string,section?:string){act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'customs',id,section},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><CustomsPage/></Nav.Provider></ToastProvider></MistRoot>));}
async function click(node:HTMLElement){await act(async()=>node.click());}

it('shows the unresolved bank discrepancy in both the ledger and detail when the credit is fully occupied',async()=>{
 const st=store.state!;st.orders[0].governance={status:'approved',contract:{paymentMethod:'LC'}} as any;
 st.letterOfCredits=[{id:'lc-alert',code:'LC-ALERT',lcNo:'LC-ALERT',customerId:'c',customer:'Cedar',orderIds:['o'],issuingBank:'Issuing bank',advisingBank:'Advising bank',confirmed:false,availableBy:'sight',usanceDays:0,currency:'USD',amount:100,tolerancePct:0,issueDate:'2026-09-01',latestShipmentDate:'2099-01-31',expiryDate:'2099-02-21',expiryPlace:'上海',presentationDays:21,partialShipment:true,transhipment:false,documentsRequired:'CI, PL, BL',note:'',fileIds:[],amendments:[],presentations:[{id:'p-alert',no:1,shipmentId:'s',shipmentCode:'S',shipmentDate:'2026-10-10',presentedAt:'2026-10-12',deadline:'2026-10-31',amount:100,documents:'CI, PL, BL',autoDiscrepancies:[],discrepancies:'缺一份正本',result:'discrepant',history:[],createdAt:'2026-10-12T01:00:00Z',actor:'单证'}],createdAt:'2026-09-02T01:00:00Z',actor:'单证'}];
 render();await click(getByRole(host,'tab',{name:/信用证/}));const ledger=getByRole(host,'table',{name:'信用证台账'});
 expect(ledger.textContent).toContain('第 1 次交单有不符点');await click(getByRole(ledger,'row',{name:/LC-ALERT/}));
 const detail=host.querySelector('[data-lc-detail="lc-alert"]') as HTMLElement;expect(detail.textContent).toContain('需要关注');expect(detail.textContent).toContain('第 1 次交单有不符点');expect(detail.textContent).not.toContain('待申请人答复');expect(store.run).not.toHaveBeenCalled();
});
function typeInto(input:HTMLInputElement|HTMLTextAreaElement,value:string){act(()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});}
function choose(select:HTMLSelectElement,value:string){act(()=>{select.value=value;select.dispatchEvent(new Event('change',{bubbles:true}));});expect(select.value).toBe(value);}
const shipment=(id:string,patch:Partial<FulfillmentShipment>={}):FulfillmentShipment=>({id,code:id.toUpperCase(),customerId:'c',customer:'Cedar',domain:'garment',consignee:'Cedar DC',mode:'sea',portOfLoading:'上海',portOfDischarge:'Felixstowe',incoterm:'FOB',plannedDate:'2099-01-01',booking:'',lines:[{orderId:'o',lineId:'l',productionId:'p',quantity:10,factoryConfirmedAt:'2026-10-09'}],note:'',fileIds:[],state:'preparing',requestedBy:'业务',requesterId:'biz',createdAt:'2026-10-08T08:00:00Z',...patch});
const pack=(shipmentId:string,quantity:number)=>({id:shipmentId+quantity,shipmentId,lineId:'l',productionId:'p',carton:'1',quantity,netWeight:9,grossWeight:10,volume:0.1,note:''});

it.each([false,true])('申报调整按真实第一/第二法定单位拦截半件，连续单位仍可保存小数（第二单位按件：%s）',async countOnSecond=>{
  const st=store.state!,f=st.fulfillment;f.shipments.push(shipment('unit-check'));
  const item={no:1,classificationId:'class-unit',lineKeys:['l:p'],styles:[],hsCode:'6203310000',declaredName:'羊毛西服上衣',elements:'3|0|机织|西服上衣|男式|100%羊毛|Northwind|货号S',quantity:10,unit:'件',legalQty:countOnSecond?9:10,legalUnit:countOnSecond?'千克':'件',secondQty:countOnSecond?10:9,secondUnit:countOnSecond?'件':'千克',unitPrice:10,amount:100,currency:'USD',origin:'中国',destination:'英国'};
  f.customs.push(customs('unit-check','draft',{items:[item]} as any));render('cus-unit-check');
  await click(getByRole(host,'button',{name:'调整商品项 1'}));const dialog=getByRole(host,'dialog');
  const countField=getByRole(dialog,'spinbutton',{name:countOnSecond?'第二数量（件）':'法定数量（件）'}) as HTMLInputElement;
  const continuousField=getByRole(dialog,'spinbutton',{name:countOnSecond?'法定数量（千克）':'第二数量（千克）'}) as HTMLInputElement;
  typeInto(getByRole(dialog,'textbox',{name:'调整原因'}) as HTMLTextAreaElement,'核对法定数量与磅单');typeInto(countField,'0.5');
  await click(getByRole(dialog,'button',{name:'保存调整'}));expect(store.run).not.toHaveBeenCalled();expect(dialog.textContent).toContain('整数');
  typeInto(countField,'10');typeInto(continuousField,'0.00001');await click(getByRole(dialog,'button',{name:'保存调整'}));expect(store.run).not.toHaveBeenCalled();expect(dialog.textContent).toContain('须大于 0');
  typeInto(continuousField,'9.125');await click(getByRole(dialog,'button',{name:'保存调整'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.customs.item.adjust',payload:expect.objectContaining({id:'cus-unit-check',no:1,legalQty:countOnSecond?9.125:10,secondQty:countOnSecond?10:9.125})},{expectedRevision:1});
});
const customs=(shipmentId:string,status:FulfillmentCustoms['status'],patch:Partial<FulfillmentCustoms>={}):FulfillmentCustoms=>({id:'cus-'+shipmentId,shipmentId,code:'CUS-'+shipmentId.toUpperCase(),status,declarationNo:status==='draft'?'':'D-'+shipmentId,broker:'上港报关',hsCode:'6202.13',origin:'CN',tradeMode:'一般贸易',declaredAt:status==='draft'?'':'2026-10-12',clearedAt:status==='cleared'?'2026-10-13':'',evidence:'',fileIds:[],note:'',...patch});
const ci=(shipmentId:string,invoiceId?:string):FulfillmentDocument=>({id:'ci-'+shipmentId,shipmentId,orderId:'o',type:'CI',number:'CI-'+shipmentId,version:1,title:'CI',dueDate:'2026-11-01',content:'',fileIds:[],status:'issued',createdAt:'2026-10-10T08:00:00Z',actor:'后勤',...(invoiceId?{invoiceId}:{})} as FulfillmentDocument);
beforeEach(()=>{store.workspace={id:'workspace',revision:1};session.denied=new Set();const s=createMistState({id:()=>crypto.randomUUID(),now:'2026-10-13T10:00:00Z',actorName:'后勤'},'empty');
  s.orders.push({id:'o',code:'SO-1',type:'garment',customerId:'c',customer:'Cedar',currency:'USD',due:'2026-11-08'} as any);s.orderLines.push({id:'l',orderId:'o',name:'大衣',style:'COAT-1',img:'coat',qty:10,unit:'件',price:10,made:10,qc:10} as any);
  store.state=s;store.run.mockReset();store.run.mockResolvedValue({result:{}});go.mockReset();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});

it.each([
 ['draft','编辑报关资料','保存'],['draft','登记已申报','登记已申报'],['submitted','登记海关放行','登记放行'],['cleared','登记改单','保存'],
]as const)('keeps the old %s / %s form from dropping a newly associated original',async(status,action,submit)=>{
 const f=store.state!.fulfillment;f.shipments.push(shipment('source-original'));f.packing.push(pack('source-original',10));f.customs.push(customs('source-original',status));render('cus-source-original');
 const detail=host.querySelector('[data-customs-detail="cus-source-original"]')as HTMLElement;await click(getByRole(detail,'button',{name:action,exact:true}));const d=getByRole(document.body,'dialog');
 if(action==='登记已申报')typeInto(getByRole(d,'textbox',{name:'报关单号',exact:true})as HTMLInputElement,'D-REVIEWED');
 if(action==='登记海关放行')typeInto(getByRole(d,'textbox',{name:'放行依据',exact:true})as HTMLTextAreaElement,'已核对本票回执，输入保留');
 if(action==='登记改单')typeInto(getByRole(d,'textbox',{name:'改单内容与海关回执',exact:true})as HTMLTextAreaElement,'原回执补充说明，输入保留');
 store.state=structuredClone(store.state);store.state!.fulfillment.customs[0].fileIds=['new-reviewed-original'];store.workspace={id:'workspace',revision:2};render('cus-source-original');await click(getByRole(d,'button',{name:submit,exact:true}));
 expect(store.run).not.toHaveBeenCalled();expect(d.textContent).toContain('报关资料或来源已更新');if(action==='登记已申报')expect((getByRole(d,'textbox',{name:'报关单号',exact:true})as HTMLInputElement).value).toBe('D-REVIEWED');
});
it('uses the checked revision after an unrelated update while keeping the current customs original',async()=>{
 const f=store.state!.fulfillment;f.shipments.push(shipment('current-original'));f.packing.push(pack('current-original',10));f.customs.push(customs('current-original','draft',{fileIds:['reviewed-original']}));render('cus-current-original');await click(getByRole(host.querySelector('[data-customs-detail="cus-current-original"]')as HTMLElement,'button',{name:'登记已申报',exact:true}));const d=getByRole(document.body,'dialog');typeInto(getByRole(d,'textbox',{name:'报关单号',exact:true})as HTMLInputElement,'D-CURRENT');
 store.state={...store.state!,tasks:[...store.state!.tasks,{id:'unrelated-review-task'}as any]};store.workspace={id:'workspace',revision:2};render('cus-current-original');await click(getByRole(d,'button',{name:'登记已申报',exact:true}));expect(store.run).toHaveBeenCalledWith({type:'fulfillment.customs.save',payload:expect.objectContaining({id:'cus-current-original',fileIds:['reviewed-original'],declarationNo:'D-CURRENT',status:'submitted'})},{expectedRevision:2});
});
it('requires a new customs review when the packing facts change while the record itself stays the same',async()=>{
 const f=store.state!.fulfillment;f.shipments.push(shipment('packing-source'));f.packing.push(pack('packing-source',10));f.customs.push(customs('packing-source','submitted'));render('cus-packing-source');await click(getByRole(host.querySelector('[data-customs-detail="cus-packing-source"]')as HTMLElement,'button',{name:'登记海关放行',exact:true}));const d=getByRole(document.body,'dialog');typeInto(getByRole(d,'textbox',{name:'放行依据',exact:true})as HTMLTextAreaElement,'已核净重与回执');
 store.state=structuredClone(store.state);store.state!.fulfillment.packing[0].netWeight+=1;store.workspace={id:'workspace',revision:2};render('cus-packing-source');await click(getByRole(d,'button',{name:'登记放行',exact:true}));expect(store.run).not.toHaveBeenCalled();expect(d.textContent).toContain('报关资料或来源已更新');expect((getByRole(d,'textbox',{name:'放行依据',exact:true})as HTMLTextAreaElement).value).toBe('已核净重与回执');
});
it('keeps a customs declaration window above the detail drawer when its viewport narrows',async()=>{
 const previous=window.matchMedia,listeners=new Set<()=>void>(),media={matches:false,addEventListener:(_type:string,fn:()=>void)=>listeners.add(fn),removeEventListener:(_type:string,fn:()=>void)=>listeners.delete(fn)};Object.defineProperty(window,'matchMedia',{configurable:true,writable:true,value:()=>media});
 try{const f=store.state!.fulfillment;f.shipments.push(shipment('resize'));f.packing.push(pack('resize',10));f.customs.push(customs('resize','draft'));render('cus-resize');await click(getByRole(host.querySelector('[data-customs-detail="cus-resize"]')as HTMLElement,'button',{name:'登记已申报',exact:true}));const d=getByRole(document.body,'dialog',{name:'登记已向海关申报',exact:true});typeInto(getByRole(d,'textbox',{name:'报关单号',exact:true})as HTMLInputElement,'D-KEPT');act(()=>{media.matches=true;listeners.forEach(fn=>fn());});expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);expect(getByRole(document.body,'dialog',{name:'登记已向海关申报',exact:true})).toBe(d);expect((getByRole(d,'textbox',{name:'报关单号',exact:true})as HTMLInputElement).value).toBe('D-KEPT');expect(store.run).not.toHaveBeenCalled();}finally{Object.defineProperty(window,'matchMedia',{configurable:true,writable:true,value:previous});}
});

it('shows fabric packing as packages without asserting they are cartons',()=>{
 const f=store.state!.fulfillment;f.shipments.push(shipment('fabric',{domain:'fabric'}));f.packing.push(pack('fabric',10));f.customs.push(customs('fabric','draft'));
 render('cus-fabric');const detail=host.querySelector('[data-customs-detail="cus-fabric"]') as HTMLElement;
 expect(detail.textContent).toContain('包件数');expect(detail.textContent).toContain('1 件');expect(detail.textContent).not.toContain('箱数');
});

it('derives customs reminders and rebate evidence only from recorded shipment, packing and receivable facts',()=>{
  const st=store.state!,f=st.fulfillment;
  f.shipments.push(shipment('a',{state:'ready',documentsSentAt:'2026-10-12T08:00:00Z'}),shipment('b'),shipment('c'),shipment('d',{state:'cancelled'}),shipment('e',{state:'departed'}));
  f.packing.push(pack('a',10),pack('c',4));
  const a=customs('a','submitted'),b=customs('b','draft'),c=customs('c','draft'),d=customs('d','submitted'),e=customs('e','cleared');
  expect(customsFlags(st,a).map(x=>x.key)).toEqual(['awaiting']);
  expect(customsFlags(st,b).map(x=>x.key)).toEqual(['unpacked']);
  expect(customsFlags(st,c).map(x=>x.key)).toEqual(['packing']);
  expect(customsFlags(st,d).map(x=>x.key)).toEqual(['cancelled']);
  expect(customsFlags(st,e)).toEqual([]);
  expect(rebateEvidence(st,e)).toMatchObject({released:true,collected:false,ready:1});
  f.documents.push(ci('e','inv-e'));st.invoices.push({id:'inv-e',code:'CI-e',orderId:'o',order:'SO-1',customer:'Cedar',due:'2026-11-01',amount:100,open:40,currency:'USD'});
  expect(rebateEvidence(st,e)).toMatchObject({collected:false,open:[{currency:'USD',amount:40}],ready:1});
  st.invoices[0].open=0;
  expect(rebateEvidence(st,e)).toMatchObject({collected:true,ready:2});
  st.invoices[0].voidedAt='2026-10-13T00:00:00Z';
  expect(rebateEvidence(st,e).collected).toBe(false);
  // 待财务确认的 CI 应收 open=0 只是尚未入账，不能当作已收汇。
  delete st.invoices[0].voidedAt;st.invoices[0].financeStatus='pending';
  expect(rebateEvidence(st,e)).toMatchObject({collected:false,invoices:[]});
});

it('hides the customs-cleared option without customs:clear and explains that logistics must record it',()=>{
  const f=store.state!.fulfillment;f.shipments.push(shipment('s'));f.packing.push(pack('s',10));f.customs.push(customs('s','submitted'));
  session.denied.add('customs:clear');render('cus-s');
  const detail=host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement;
  expect(queryByRole(detail,'button',{name:'登记海关放行'})).toBeNull();
  expect(queryByRole(detail,'button',{name:'更正申报信息'})).toBeNull();
  expect(detail.textContent).toContain('申报与清关须由后勤/单证登记');
  session.denied.delete('customs:clear');store.state={...store.state!};render('cus-s');
  const allowed=host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement;
  expect(getByRole(allowed,'button',{name:'登记海关放行'})).toBeTruthy();
  expect(getByRole(allowed,'button',{name:'更正申报信息'})).toBeTruthy();
  expect(allowed.textContent).not.toContain('申报与清关须由后勤/单证登记');
});

it('hides the declare action on drafts without customs:clear',()=>{
  const f=store.state!.fulfillment;f.shipments.push(shipment('s'));f.packing.push(pack('s',10));f.customs.push(customs('s','draft'));
  session.denied.add('customs:clear');render('cus-s');
  const detail=host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement;
  expect(queryByRole(detail,'button',{name:'登记已申报'})).toBeNull();
  expect(detail.textContent).toContain('申报与清关须由后勤/单证登记');
  session.denied.delete('customs:clear');store.state={...store.state!};render('cus-s');
  expect(getByRole(host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement,'button',{name:'登记已申报'})).toBeTruthy();
});

it('lists shipments still awaiting a customs record and creates the draft from that row',async()=>{
  const f=store.state!.fulfillment;f.shipments.push(shipment('s1'),shipment('s2'),shipment('s3',{state:'departed'}));f.customs.push(customs('s2','draft'));
  render();
  const pending=getByRole(host,'table',{name:'待建报关的出运'});
  expect(pending.textContent).toContain('S1');expect(pending.textContent).not.toContain('S2');expect(pending.textContent).not.toContain('S3');
  expect(getByRole(host,'table',{name:'报关列表'}).textContent).toContain('CUS-S2');
  await click(getByRole(pending,'button',{name:'为 S1 建立报关记录'}));
  const dialog=getByRole(document.body,'dialog');expect(getByRole(host,'table',{name:'报关列表'})).toBeTruthy();
  await click(getByRole(dialog,'button',{name:'建立记录'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.customs.save',payload:expect.objectContaining({shipmentId:'s1',status:'draft',declarationNo:'',fileIds:[]})},{expectedRevision:1});
});

it('registers the declaration and then the release in dialogs, and stops edits once released',async()=>{
  const f=store.state!.fulfillment;f.shipments.push(shipment('s'));f.packing.push(pack('s',10));f.customs.push(customs('s','draft'));
  render('cus-s');
  let detail=host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement;
  expect(detail.textContent).toContain('未申报');
  expect(detail.textContent).not.toContain('向海关申报后，登记');
  await click(getByRole(detail,'button',{name:'登记已申报'}));
  let dialog=getByRole(document.body,'dialog');
  typeInto(getByRole(dialog,'textbox',{name:'报关单号'}) as HTMLInputElement,'223320260001');
  await click(getByRole(dialog,'button',{name:'登记已申报'}));
  expect(store.run).toHaveBeenLastCalledWith({type:'fulfillment.customs.save',payload:expect.objectContaining({id:'cus-s',shipmentId:'s',status:'submitted',declarationNo:'223320260001',broker:'上港报关',hsCode:'6202.13'})},{expectedRevision:1});
  Object.assign(f.customs[0],{status:'submitted',declarationNo:'223320260001',declaredAt:'2026-10-12'});store.state={...store.state!};render('cus-s');
  detail=host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement;
  expect(queryByRole(detail,'button',{name:'编辑报关资料'})).toBeNull();
  await click(getByRole(detail,'button',{name:'登记海关放行'}));
  dialog=getByRole(document.body,'dialog');
  typeInto(getByRole(dialog,'textbox',{name:'放行依据'}) as HTMLTextAreaElement,'海关放行通知');
  await click(getByRole(dialog,'button',{name:'登记放行'}));
  expect(store.run).toHaveBeenLastCalledWith({type:'fulfillment.customs.save',payload:expect.objectContaining({id:'cus-s',status:'cleared',declarationNo:'223320260001',declaredAt:'2026-10-12',evidence:'海关放行通知'})},{expectedRevision:1});
  Object.assign(f.customs[0],{status:'cleared',clearedAt:'2026-10-13',evidence:'海关放行通知'});store.state={...store.state!};render('cus-s');
  detail=host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement;
  expect(queryByRole(detail,'button',{name:'登记海关放行'})).toBeNull();
  expect(getByRole(detail,'button',{name:'登记改单'})).toBeTruthy();expect(getByRole(detail,'button',{name:'补充附件'})).toBeTruthy();
  expect(detail.textContent).toContain('增值税专用发票');
});

it('explains why a departed shipment\'s record is locked and keeps users without customs permission read-only',()=>{
  const f=store.state!.fulfillment;f.shipments.push(shipment('s',{state:'departed'}),shipment('t'));f.customs.push(customs('s','submitted'));
  render('cus-s');
  const detail=host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement;
  expect((getByRole(detail,'button',{name:'登记海关放行'}) as HTMLButtonElement).disabled).toBe(true);
  expect(detail.textContent).toContain('出运已离港或已取消，报关记录不能再修改');
  session.denied.add('customs:write');session.denied.add('customs:clear');render('cus-s');
  expect(host.textContent).not.toContain('你的账号没有报关单证权限');
  expect(queryByRole(host,'button',{name:'建立报关记录'})).toBeNull();
  expect(queryByRole(host,'button',{name:'为 T 建立报关记录'})).toBeNull();
  expect(queryByRole(host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement,'button',{name:'登记海关放行'})).toBeNull();
});

it('keeps a letter of credit ledger with terms, presentations and bank results, and flags approved LC orders without a registered credit',async()=>{
  const st=store.state!,f=st.fulfillment;
  const gov=(note:string)=>({status:'approved',rounds:[],effectiveVersion:1,contract:{kind:'external',poNumber:'PO',confirmationFileIds:[],internalPurpose:'',receiver:'',paymentMethod:'LC',depositPercent:null,paymentNote:note,incoterm:'FOB',deliveryPlace:'上海'}});
  (st.orders[0] as any).governance=gov('L/C at sight');
  st.orders.push({id:'o2',code:'SO-2',type:'garment',customerId:'c',customer:'Cedar',currency:'USD',due:'2026-12-01',governance:gov('L/C 60 days')} as any);
  f.shipments.push(shipment('s',{state:'departed'}),shipment('t'),shipment('u',{state:'departed'}));
  (st as any).letterOfCredits=[{id:'lc1',code:'LC-2026-0001',lcNo:'LCA2026001',customerId:'c',customer:'Cedar',orderIds:['o'],issuingBank:'Barclays London',advisingBank:'中国银行上海分行',confirmed:false,availableBy:'sight',usanceDays:0,currency:'USD',amount:100,tolerancePct:5,issueDate:'2026-09-01',latestShipmentDate:'2099-01-31',expiryDate:'2099-02-21',expiryPlace:'中国',presentationDays:21,partialShipment:true,transhipment:false,documentsRequired:'商业发票一式三份',note:'',fileIds:[],
    amendments:[{no:1,date:'2026-09-20',changes:[{field:'expiryDate',label:'有效期',from:'2099-01-21',to:'2099-02-21'}],note:'展期',at:'2026-09-20T01:00:00Z',actor:'单证'}],
    presentations:[{id:'p1',no:1,shipmentId:'s',shipmentCode:'S',shipmentDate:'2026-10-10',presentedAt:'2026-10-12',deadline:'2026-10-31',amount:60,documents:'发票',autoDiscrepancies:[],discrepancies:'',result:'pending',history:[],createdAt:'2026-10-12T01:00:00Z',actor:'单证'}],createdAt:'2026-09-02T01:00:00Z',actor:'单证'}];
  render();
  await click(getByRole(host,'tab',{name:/信用证/}));
  expect(host.textContent).toContain('未登记来证 · 1');
  const ledger=getByRole(host,'table',{name:'信用证台账'});
  expect(ledger.textContent).toContain('LCA2026001');expect(ledger.textContent).toContain('可用 45.00 USD');expect(ledger.textContent).toContain('有效');
  const orders=getByRole(host,'table',{name:'信用证付款订单'});
  expect(orders.textContent).toContain('SO-2');expect(orders.textContent).toContain('未登记来证');expect(orders.textContent).toContain('L/C 60 days');
  await click(getByRole(ledger,'row',{name:/LCA2026001/}));
  const detail=host.querySelector('[data-lc-detail="lc1"]') as HTMLElement;
  expect(detail.textContent).toContain('有效期：2099-01-21 → 2099-02-21');expect(detail.textContent).toContain('装运后 21 天内');
  expect((getByRole(detail,'button',{name:'注销信用证'}) as HTMLButtonElement).disabled).toBe(true);
  await click(getByRole(detail,'button',{name:'登记第 1 次交单审单结果'}));
  let dialog=getByRole(document.body,'dialog');
  await click(getByRole(dialog,'button',{name:'登记结果'}));
  expect(store.run).toHaveBeenLastCalledWith({type:'lc.presentation.result',payload:expect.objectContaining({id:'lc1',presentationId:'p1',result:'complying'})},{expectedRevision:1});
  await click(getByRole(dialog,'button',{name:'取消'}));
  await click(getByRole(detail,'button',{name:'登记交单'}));
  dialog=getByRole(document.body,'dialog');
  const presentationSources=getByRole(dialog,'combobox',{name:'出运'}).textContent;
  expect(presentationSources).toContain('U ·');
  expect(presentationSources).not.toContain('T ·');
  expect(presentationSources).not.toContain('S ·');
  await click(getByRole(dialog,'button',{name:'取消'}));
  await click(getByRole(host,'button',{name:'登记信用证'}));
  expect(queryByRole(document.body,'dialog')).toBeNull();expect(getByRole(host,'heading',{name:'登记信用证'})).toBeTruthy();
  typeInto(host.querySelector('input[aria-label="信用证号"]') as HTMLInputElement,'lcb-2');typeInto(host.querySelector('input[aria-label="开证行"]') as HTMLInputElement,'HSBC');expect(queryByRole(host,'spinbutton',{name:'远期天数'})).toBeNull();
  await click(getByRole(host,'button',{name:'下一步'}));await click(getByRole(host,'checkbox',{name:/SO-2/}));await click(getByRole(host,'button',{name:'下一步'}));
  typeInto(host.querySelector('input[aria-label="信用证金额"]') as HTMLInputElement,'500');typeInto(host.querySelector('input[aria-label="最晚装运日"]') as HTMLInputElement,'2099-01-10');typeInto(host.querySelector('input[aria-label="有效期"]') as HTMLInputElement,'2099-01-31');
  expect(queryByRole(host,'spinbutton',{name:'金额容差 %'})).toBeTruthy();await click(getByRole(host,'button',{name:'下一步'}));await click(getByRole(host,'button',{name:'下一步'}));await click(getByRole(host,'button',{name:'登记信用证'}));
  expect(store.run).toHaveBeenLastCalledWith({type:'lc.save',payload:{input:expect.objectContaining({lcNo:'lcb-2',issuingBank:'HSBC',orderIds:['o2'],currency:'USD',amount:'500',availableBy:'sight',latestShipmentDate:'2099-01-10',expiryDate:'2099-01-31',presentationDays:'21'})}},{expectedRevision:1});
});

it('lists rebate evidence without inventing refund amounts',async()=>{
  const st=store.state!,f=st.fulfillment;
  f.shipments.push(shipment('s',{state:'departed'}));f.customs.push(customs('s','cleared'));f.documents.push(ci('s','inv'));
  st.invoices.push({id:'inv',code:'CI-s',orderId:'o',order:'SO-1',customer:'Cedar',due:'2026-11-01',amount:100,open:0,currency:'USD'});
  render();
  await click(getByRole(host,'tab',{name:/退税/}));
  const rebate=getByRole(host,'table',{name:'退税资料核对'});
  expect(rebate.textContent).toContain('已全部收汇');expect(rebate.textContent).toContain('未登记');expect(rebate.textContent).toContain('缺退税率');expect(rebate.textContent).toContain('2 / 3');
  expect(host.textContent).toContain('还没有退税率');
});

it('lets finance match VAT special invoices to a departed declaration and file the rebate claim',async()=>{
  const st=store.state!,f=st.fulfillment;
  f.shipments.push(shipment('s',{state:'departed',departedAt:'2026-10-13T02:00:00Z'} as any));f.customs.push(customs('s','cleared',{hsCode:'6202.1300'}));
  f.purchases.push({id:'po',code:'PC-1',orderId:'o',lineId:'l',quantity:10} as any);
  st.files.push({id:'vat-proof',name:'vat-special.pdf',mimeType:'application/pdf',size:10,storageKey:'test/vat-proof',createdAt:'2026-10-10T00:00:00Z'});
  st.payables!.bills.push({invoiceType:'vat-special',id:'b1',code:'AP-1',supplierId:'sup',supplier:'嘉兴制衣',invoiceNo:'0451001',invoiceDate:'2026-10-10',currency:'CNY',amount:113000,taxAmount:13000,taxRate:'13%',lines:[{purchaseId:'po',amount:113000}],terms:[],due:'2026-11-10',dueBasis:'',fileIds:['vat-proof'],note:'',state:'open',registeredAt:'2026-10-10T00:00:00Z',registeredBy:'财务'} as any);
  (st as any).exportRebate={rates:[{id:'rt',code:'RR-1',hsCode:'6202.13',rate:'13',effectiveFrom:'2020-03-20',basis:'公告',createdAt:'2026-10-01T00:00:00Z',actor:'财务'}],claims:[]};
  render();
  await click(getByRole(host,'tab',{name:/退税/}));
  const table=getByRole(host,'table',{name:'退税资料核对'});
  expect(table.textContent).toContain('可配 1 张');expect(table.textContent).toContain('预计 13,000.00 CNY');expect(table.textContent).toContain('2 / 3');
  await click(Array.from(table.querySelectorAll('[role="row"]')).find(r=>r.textContent?.includes('D-s')) as HTMLElement);
  const detail=host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement;
  expect(getByRole(detail,'table',{name:'CUS-S 可配专票'}).textContent).toContain('0451001');
  await click(getByRole(detail,'button',{name:'登记退税申报'}));
  const dialog=getByRole(document.body,'dialog');
  typeInto(getByRole(dialog,'textbox',{name:'申报批次号 / 受理回执号'}) as HTMLInputElement,'202610-01');
  await click(getByRole(dialog,'button',{name:'登记申报'}));
  expect(store.run).toHaveBeenLastCalledWith({type:'rebate.claim.file',payload:expect.objectContaining({customsId:'cus-s',billIds:['b1'],batchRef:'202610-01'})},{expectedRevision:1});
  // 2026-11 改码：退税申报按 tax:write 判定，开票权 invoices:write 不再决定退税入口。
  session.denied.add('invoices:write');render();
  expect(queryByRole(host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement,'button',{name:'登记退税申报'})).not.toBeNull();
  session.denied.add('tax:write');render();
  expect(queryByRole(host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement,'button',{name:'登记退税申报'})).toBeNull();
});

it('distinguishes the published rebate rate from a lower input VAT ceiling',async()=>{
 const st=store.state!,f=st.fulfillment;
 f.shipments.push(shipment('low-rate',{state:'departed',departedAt:'2026-10-13T02:00:00Z'} as any));f.customs.push(customs('low-rate','cleared',{hsCode:'6202200000'}));
 f.purchases.push({id:'low-po',code:'PO-LOW',orderId:'o',lineId:'l',quantity:10} as any);
 st.files.push({id:'low-vat',name:'input-vat.pdf',mimeType:'application/pdf',size:10,storageKey:'test/input-vat',createdAt:'2026-10-10T00:00:00Z'});
 st.payables!.bills.push({invoiceType:'vat-special',id:'low-bill',code:'AP-LOW',supplierId:'sup',supplier:'嘉兴制衣',invoiceNo:'LOW-3',invoiceDate:'2026-10-10',currency:'CNY',amount:10300,taxAmount:300,taxRate:'3%',lines:[{purchaseId:'low-po',amount:10300}],terms:[],due:'2026-11-10',dueBasis:'月结',fileIds:['low-vat'],note:'',state:'open',registeredAt:'2026-10-10T00:00:00Z',registeredBy:'财务'} as any);
 st.exportRebate={rates:[{id:'low-policy',code:'RR-LOW',hsCode:'6202200000',rate:'13',effectiveFrom:'2020-03-20',basis:'文库',createdAt:'2026-10-01T00:00:00Z',actor:'财务'}],claims:[]};
 render();await click(getByRole(host,'tab',{name:/退税/}));const table=getByRole(host,'table',{name:'退税资料核对'});expect(table.textContent).toContain('预计 300.00 CNY');await click(Array.from(table.querySelectorAll('[role="row"]')).find(r=>r.textContent?.includes('D-low-rate')) as HTMLElement);
 const detail=host.querySelector('[data-customs-detail="cus-low-rate"]') as HTMLElement;expect(detail.textContent).toContain('适用退税率');expect(detail.textContent).not.toContain('文库退税率');const bills=getByRole(detail,'table',{name:'CUS-LOW-RATE 可配专票'});expect(bills.textContent).toContain('对应进项税额');expect(bills.textContent).toContain('进项封顶');expect(bills.textContent).not.toContain('1,300.00');expect(store.run).not.toHaveBeenCalled();
});

it('computes the rebate per declaration item HS once items exist, and blocks filing until every item has a rate',async()=>{
  const st=store.state!,f=st.fulfillment;
  f.shipments.push(shipment('s',{state:'departed',departedAt:'2026-10-13T02:00:00Z',lines:[{orderId:'o',lineId:'l1',productionId:'p',quantity:10,factoryConfirmedAt:'2026-10-09'},{orderId:'o',lineId:'l2',productionId:'p',quantity:10,factoryConfirmedAt:'2026-10-09'}]} as any));
  const item=(no:number,hsCode:string,key:string)=>({no,classificationId:'c'+no,lineKeys:[key],styles:[],hsCode,declaredName:'x',elements:'',quantity:1,unit:'件',legalQty:1,legalUnit:'件',secondQty:null,secondUnit:'',unitPrice:1,amount:1,currency:'USD',origin:'CN',destination:'US'});
  f.customs.push(customs('s','cleared',{hsCode:'6202.1300',items:[item(1,'6203.3100','l1:p'),item(2,'6204.6200','l2:p')]} as any));
  f.purchases.push({id:'po1',code:'PC-1',orderId:'o',lineId:'l1',quantity:10} as any,{id:'po2',code:'PC-2',orderId:'o',lineId:'l2',quantity:10} as any);
  st.files.push({id:'vat-proof',name:'vat-special.pdf',mimeType:'application/pdf',size:10,storageKey:'test/vat-proof',createdAt:'2026-10-10T00:00:00Z'});
  st.payables!.bills.push({invoiceType:'vat-special',id:'b1',code:'AP-1',supplierId:'sup',supplier:'嘉兴制衣',invoiceNo:'0451001',invoiceDate:'2026-10-10',currency:'CNY',amount:113000,taxAmount:13000,taxRate:'13%',lines:[{purchaseId:'po1',purchaseCode:'PC-1',amount:56500},{purchaseId:'po2',purchaseCode:'PC-2',amount:56500}],terms:[],due:'2026-11-10',dueBasis:'',fileIds:['vat-proof'],note:'',state:'open',registeredAt:'2026-10-10T00:00:00Z',registeredBy:'财务'} as any);
  (st as any).exportRebate={rates:[{id:'rt',code:'RR-1',hsCode:'6203.31',rate:'13',effectiveFrom:'2020-03-20',basis:'公告',createdAt:'2026-10-01T00:00:00Z',actor:'财务'}],claims:[]};
  render();
  await click(getByRole(host,'tab',{name:/退税/}));
  await click(Array.from(getByRole(host,'table',{name:'退税资料核对'}).querySelectorAll('[role="row"]')).find(r=>r.textContent?.includes('D-s')) as HTMLElement);
  let detail=host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement;
  expect(detail.textContent).toContain('按商品项');
  expect((getByRole(detail,'button',{name:'登记退税申报'}) as HTMLButtonElement).disabled).toBe(true);
  (st as any).exportRebate.rates.push({id:'rt9',code:'RR-2',hsCode:'6204.62',rate:'9',effectiveFrom:'2020-03-20',basis:'公告',createdAt:'2026-10-01T00:00:00Z',actor:'财务'});
  render();
  detail=host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement;
  const table=getByRole(detail,'table',{name:'CUS-S 可配专票'});
  expect(table.textContent).toContain('第 1 项 13%');expect(table.textContent).toContain('第 2 项 9%');
  // 计税 50000 × 13% + 50000 × 9% = 11000
  expect(table.textContent).toContain('11,000.00 CNY');
  expect((getByRole(detail,'button',{name:'登记退税申报'}) as HTMLButtonElement).disabled).toBe(false);
});
it('lists missing classifications instead of guessing, and creates a style classification from the 商品归类 tab',async()=>{
  const f=store.state!.fulfillment;f.shipments.push(shipment('s'));f.packing.push(pack('s',10));f.customs.push(customs('s','draft'));
  render('cus-s');
  const detail=host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement;
  expect(detail.textContent).toContain('款号 COAT-1 · 大衣 尚未建立商品归类');
  expect((getByRole(detail,'button',{name:'生成申报商品项'}) as HTMLButtonElement).disabled).toBe(true);
  await click(getByRole(detail,'button',{name:'维护商品归类'}));
  expect(getByRole(host,'tab',{name:/商品归类/}).getAttribute('aria-selected')).toBe('true');
  await click(getAllByRole(host,'button',{name:'新建归类'})[0]);
  const dialog=getByRole(document.body,'dialog');
  for(const [name,value] of [['商品编号（10 位）','6202.9300.00'],['申报品名','女式化纤制大衣'],['适用款号','COAT-1'],['成分含量','100%涤纶']]) typeInto(getByRole(dialog,'textbox',{name}) as HTMLInputElement,value);
  for(const [name,value] of [['织造方法','机织'],['种类','大衣'],['类别','女式']]) choose(getByRole(dialog,'combobox',{name}) as HTMLSelectElement,value);
  await click(getByRole(dialog,'button',{name:'建立归类'}));
  expect(store.run).toHaveBeenLastCalledWith({type:'fulfillment.customs.classify.save',payload:expect.objectContaining({family:'garment',hsCode:'6202.9300.00',declaredName:'女式化纤制大衣',styles:['COAT-1'],brandType:'0',preference:'0',elements:['机织','大衣','女式','100%涤纶','无品牌'],secondUnit:'千克'})},{expectedRevision:1});
});

it('lets logistics explicitly scope a fabric classification to its recorded colours',async()=>{
 const st=store.state!,f=st.fulfillment;st.orders[0].type='fabric';Object.assign(st.orderLines[0],{unit:'米',breakdown:{kind:'fabric',composition:'棉',width:150,weight:141,rows:[{color:'本白',quantity:5},{color:'藏蓝',quantity:5}]}});
 f.shipments.push(shipment('s',{domain:'fabric',packingColorVersion:1}));f.packing.push({...pack('s',10),fabricColor:'本白'});f.customs.push(customs('s','draft'));
 render('cus-s');const detail=host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement;await click(getByRole(detail,'button',{name:'维护商品归类'}));await click(getAllByRole(host,'button',{name:'新建归类'})[0]);
 const form=getByRole(document.body,'dialog');
 for(const [name,value] of [['商品编号（10 位）','5513110000'],['申报品名','漂白面料'],['适用款号','COAT-1'],['适用颜色','本白'],['成分含量','100%棉'],['规格（幅宽、克重）','150cm / 141g']])typeInto(getByRole(form,'textbox',{name}) as HTMLInputElement,value);
 for(const [name,value] of [['织造方法','机织'],['染整方法','漂白']])choose(getByRole(form,'combobox',{name}) as HTMLSelectElement,value);
 await click(getByRole(form,'button',{name:'建立归类'}));
 expect(store.run).toHaveBeenLastCalledWith({type:'fulfillment.customs.classify.save',payload:expect.objectContaining({family:'fabric',styles:['COAT-1'],colors:['本白'],elements:['机织','漂白','100%棉','150cm / 141g','无品牌']})},{expectedRevision:1});
});

it('generates declaration items on the server once every shipped style is classified',async()=>{
  const st=store.state!,f=st.fulfillment;f.shipments.push(shipment('s',{state:'ready'}));f.packing.push(pack('s',10));f.customs.push(customs('s','draft'));
  f.customsClassifications=[{id:'hs1',code:'HSC-0001',family:'garment',hsCode:'6202930000',declaredName:'女式化纤制大衣',brandType:'0',preference:'0',elements:['机织','大衣','女式','100%涤纶','无品牌'],legalUnit:'件',secondUnit:'千克',styles:['COAT-1'],note:'',createdAt:'2026-10-12T08:00:00Z',actor:'后勤'}];
  render('cus-s');
  const detail=host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement;
  expect(detail.textContent).not.toContain('尚未建立商品归类');
  await click(getByRole(detail,'button',{name:'生成申报商品项'}));
  expect(store.run).toHaveBeenLastCalledWith({type:'fulfillment.customs.items',payload:{id:'cus-s'}},{expectedRevision:1});
});

it('adjusts a generated declaration item by hand with a reason and shows the adjustment trail',async()=>{
  const st=store.state!,f=st.fulfillment;f.shipments.push(shipment('s',{state:'ready'}));f.packing.push(pack('s',10));
  const item={no:1,classificationId:'hs1',lineKeys:['l1:'],styles:['COAT-1'],hsCode:'6202930000',declaredName:'女式化纤制大衣',elements:'0|0|机织|大衣|女式|100%涤纶|无品牌|货号COAT-1',quantity:10,unit:'件',legalQty:10,legalUnit:'件',secondQty:10,secondUnit:'千克',unitPrice:50,amount:500,currency:'USD',origin:'中国',destination:'瑞典'};
  f.customs.push({...customs('s','draft'),items:[item,{...item,no:2,declaredName:'女式棉制大衣',adjusted:{at:'2026-10-18T02:00:00Z',actor:'后勤',reason:'报关行审单',fields:['declaredName']},generated:{declaredName:'女式化纤制大衣'}}],itemsAt:'2026-10-18T01:00:00Z',itemsBy:'后勤'} as never);
  render('cus-s');
  const detail=host.querySelector('[data-customs-detail="cus-s"]') as HTMLElement;
  expect(detail.querySelector('[data-customs-item-adjusted="2"]')?.textContent).toContain('申报品名 · 后勤 · 报关行审单');
  await click(getByRole(detail,'button',{name:'调整商品项 1'}));
  const dialog=getByRole(document.body,'dialog');
  expect(queryByRole(dialog,'spinbutton',{name:/单价|总价|成交数量/})).toBeNull();
  typeInto(getByRole(dialog,'textbox',{name:'申报品名'}) as HTMLInputElement,'女式涤纶制大衣');
  typeInto(getByRole(dialog,'textbox',{name:'调整原因'}) as HTMLInputElement,'按规范申报目录');
  await click(getByRole(dialog,'button',{name:'保存调整'}));
  expect(store.run).toHaveBeenLastCalledWith({type:'fulfillment.customs.item.adjust',payload:{id:'cus-s',no:1,declaredName:'女式涤纶制大衣',elements:item.elements,legalQty:10,secondQty:10,reason:'按规范申报目录'}},{expectedRevision:1});
});


it('opens classification maintenance inside an exact shipment context and returns to that same declaration',async()=>{
 const f=store.state!.fulfillment;f.shipments.push(shipment('scoped'));f.packing.push(pack('scoped',10));f.customs.push(customs('scoped','draft'));render('cus-scoped','scoped');
 const detail=host.querySelector('[data-customs-detail="cus-scoped"]') as HTMLElement;await click(getByRole(detail,'button',{name:'维护商品归类'}));expect(getAllByRole(host,'button',{name:'新建归类'}).length).toBeGreaterThanOrEqual(1);expect(getByRole(host,'button',{name:'返回出运'})).toBeTruthy();expect(host.querySelector('[data-customs-detail]')).toBeNull();
 await click(getByRole(host,'button',{name:'返回本票报关'}));expect(host.querySelector('[data-customs-detail="cus-scoped"]')).toBeTruthy();expect(go).not.toHaveBeenCalled();expect(store.run).not.toHaveBeenCalled();
});

it('requires usance days only for a usance credit and closes a page editor when write authority is revoked',async()=>{
 const order=store.state!.orders[0];order.governance={status:'approved',contract:{paymentMethod:'LC'}} as any;render();await click(getByRole(host,'tab',{name:/信用证/}));await click(getByRole(host,'button',{name:'登记信用证'}));expect(queryByRole(host,'spinbutton',{name:'远期天数'})).toBeNull();
 const method=getByRole(host,'combobox',{name:'付款期限'}) as HTMLSelectElement;await act(async()=>{method.value='usance';method.dispatchEvent(new Event('change',{bubbles:true}));});expect(getByRole(host,'spinbutton',{name:'远期天数'})).toBeTruthy();typeInto(host.querySelector('input[aria-label="信用证号"]') as HTMLInputElement,'LC-NEW');typeInto(host.querySelector('input[aria-label="开证行"]') as HTMLInputElement,'Issuing bank');await click(getByRole(host,'button',{name:'下一步'}));expect(host.textContent).toContain('请填写远期天数');
 typeInto(host.querySelector('input[aria-label="远期天数"]') as HTMLInputElement,'30');await click(getByRole(host,'button',{name:'下一步'}));expect(getByRole(host,'checkbox',{name:/SO-1/})).toBeTruthy();session.denied.add('customs:write');render();expect(queryByRole(host,'heading',{name:'登记信用证'})).toBeNull();expect(queryByRole(host,'button',{name:'登记信用证'})).toBeNull();expect(store.run).not.toHaveBeenCalled();
});

it('shows partially visible credit without the full bank amount or original file',async()=>{store.state!.partialLettersOfCredit=[{id:'partial-lc',code:'LC-P',lcNo:'LC-PARTIAL',customerId:'c',customer:'Cedar',currency:'USD',orderIds:['o'],hiddenCount:1,cancelled:false}];render();await click(getByRole(host,'tab',{name:/信用证/}));const list=getByRole(host,'list',{name:'部分可见信用证'});expect(list.textContent).toContain('LC-PARTIAL');expect(list.textContent).toContain('另含其他范围业务');expect(list.textContent).not.toContain('1000');});

it('shows the rebate claim as not viewable without tax:read',async()=>{
  const st=store.state!,f=st.fulfillment;session.denied.add('tax:read');
  f.shipments.push(shipment('m',{state:'departed',departedAt:'2026-10-13T02:00:00Z'} as any));f.customs.push(customs('m','cleared',{hsCode:'6202.1300'}));
  render();await click(getByRole(host,'tab',{name:/退税/}));
  const table=getByRole(host,'table',{name:'退税资料核对'});
  expect(table.textContent).toContain('无权查看');expect(table.textContent).not.toContain('预计');
});
it('shows the rebate taxable base and expected refund as hidden when the server masked them',async()=>{
  const st=store.state!,f=st.fulfillment;
  f.shipments.push(shipment('m',{state:'departed',departedAt:'2026-10-13T02:00:00Z'} as any));f.customs.push(customs('m','cleared',{hsCode:'6202.1300'}));
  (st as any).exportRebate={rates:[],claims:[{id:'rc-m',code:'RC-M',customsId:'cus-m',customsCode:'CUS-M',declarationNo:'D-m',shipmentId:'s-m',shipmentCode:'S-M',orderIds:[],hsCode:'6202.13',exportDate:'2026-10-13',rateId:'rt',rate:'13',lines:[{billId:'b',billCode:'AP-1',invoiceNo:'0451009',supplier:'嘉兴制衣',invoiceDate:'2026-10-10',taxable:0,rebate:0}],taxable:0,expected:0,taxMasked:true,filedAt:'2026-10-14',batchRef:'B-1',fileIds:[],note:'',state:'filed',receipts:[],createdAt:'2026-10-14T00:00:00Z',actor:'财务'}]};
  render();await click(getByRole(host,'tab',{name:/退税/}));
  const table=getByRole(host,'table',{name:'退税资料核对'});
  expect(table.textContent).toContain('应退 已隐藏');expect(table.textContent).not.toContain('0.00 CNY');
});

it('hides the tax approval and receipt matching actions when the rebate amounts are masked',async()=>{
  const st=store.state!,f=st.fulfillment;
  f.shipments.push(shipment('m',{state:'departed',departedAt:'2026-10-13T02:00:00Z'} as any));f.customs.push(customs('m','cleared',{hsCode:'6202.1300'}));
  st.receipts.push({id:'r-cny',code:'BR-1',date:'2026-10-14',payer:'国家金库',amount:100,remaining:100,currency:'CNY',ref:'',state:'unmatched'});
  const claim=(masked:boolean,state:string)=>({id:'rc-m',code:'RC-M',customsId:'cus-m',customsCode:'CUS-M',declarationNo:'D-m',shipmentId:'s-m',shipmentCode:'S-M',orderIds:[],hsCode:'6202.13',exportDate:'2026-10-13',rateId:'rt',rate:'13',lines:[],taxable:masked?0:100,expected:masked?0:13,...(masked?{taxMasked:true}:{}),...(state==='approved'?{approved:{date:'2026-10-14',amount:masked?0:13,ref:'A',reason:'',at:'',actor:''}}:{}),filedAt:'2026-10-14',batchRef:'B-1',fileIds:[],note:'',state,receipts:[],createdAt:'2026-10-14T00:00:00Z',actor:'财务'});
  const actions=async(masked:boolean,state:string)=>{(st as any).exportRebate={rates:[],claims:[claim(masked,state)]};store.state={...st};act(()=>root.unmount());root=createRoot(host);render('cus-m');const detail=host.querySelector('[data-customs-detail="cus-m"]') as HTMLElement;return {approve:!!queryByRole(detail,'button',{name:'登记税务核准'}),receive:!!queryByRole(detail,'button',{name:'勾稽到账'})};};
  expect((await actions(false,'filed')).approve).toBe(true);expect((await actions(false,'approved')).receive).toBe(true);
  expect(await actions(true,'filed')).toEqual({approve:false,receive:false});expect(await actions(true,'approved')).toEqual({approve:false,receive:false});
});
it('passes the handwritten tax approval signature from Customs to the workspace command',async()=>{
 const st=store.state!;
 st.fulfillment.shipments.push(shipment('signed-rebate',{state:'departed',departedAt:'2026-10-13T02:00:00Z'}));
 st.fulfillment.customs.push(customs('signed-rebate','cleared',{hsCode:'6202.1300'}));
 st.exportRebate={rates:[],claims:[{id:'signed-claim',code:'RB-01',customsId:'cus-signed-rebate',customsCode:'CUS-SIGNED-REBATE',declarationNo:'D-signed-rebate',shipmentId:'s-signed-rebate',shipmentCode:'S-SIGNED-REBATE',orderIds:['o'],hsCode:'6202130000',exportDate:'2026-10-13',rateId:'rt',rate:'13',lines:[],taxable:100,expected:13,filedAt:'2026-10-14',batchRef:'B-1',fileIds:[],note:'',state:'filed',receipts:[],createdAt:'2026-10-14T00:00:00Z',actor:'财务'}]};
 render('cus-signed-rebate');await click(getByRole(host,'button',{name:'登记税务核准',exact:true}));
 const dialog=getByRole(document.body,'dialog',{name:'登记税务核准',exact:true});
 typeInto(getByRole(dialog,'textbox',{name:'审核通知 / 批复文号'}) as HTMLInputElement,'模拟核准 RB-01');
 const pad=dialog.querySelector('.mist-signature-pad') as HTMLElement;expect(pad).toBeTruthy();
 pad.getBoundingClientRect=()=>({left:0,top:0,width:480,height:168,right:480,bottom:168,x:0,y:0,toJSON:()=>({})});
 const point=(type:string,x:number,y:number)=>Object.assign(new MouseEvent(type,{bubbles:true,clientX:x,clientY:y,button:0}),{pointerId:1});
 for(const [type,x,y] of [['pointerdown',12,60],['pointermove',120,21],['pointermove',180,72],['pointermove',270,52],['pointerup',270,52]] as const){
  await act(async()=>{pad.dispatchEvent(point(type,x,y));});
 }
 expect(getByRole(dialog,'img',{name:'登记签字：已签',exact:true})).toBeTruthy();
 await click(getByRole(dialog,'button',{name:'登记核准',exact:true}));
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({
  type:'rebate.claim.approve',payload:expect.objectContaining({id:'signed-claim',amount:13,ref:'模拟核准 RB-01'}),
 }),{expectedRevision:1,signature:{svg:expect.stringContaining('<svg')}});
});
it('keeps another declarant note and file when an earlier attachment upload finishes',async()=>{
 store.state!.fulfillment.shipments.push(shipment('file-source'));store.state!.fulfillment.customs.push(customs('file-source','draft',{note:'旧备注',fileIds:['old']}));let finish!:(value:unknown)=>void;store.uploadFile.mockImplementation(()=>new Promise(resolve=>{finish=resolve}));
 render('cus-file-source');const input=host.querySelector('[data-customs-detail="cus-file-source"] input[type="file"]')!;expect(input).toBeTruthy();Object.defineProperty(input,'files',{configurable:true,value:[new File(['new'],'new.txt',{type:'text/plain'})]});await act(async()=>{input.dispatchEvent(new Event('change',{bubbles:true}));});
 store.state=structuredClone(store.state);Object.assign(store.state!.fulfillment.customs[0],{note:'另一单证员已复核',fileIds:['old','peer']});store.workspace={id:'workspace',revision:2};render('cus-file-source');await act(async()=>{finish({id:'upload',name:'new.txt',mimeType:'text/plain',size:3,storageKey:'workspace/upload',createdAt:''});});
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.customs.save',payload:expect.objectContaining({id:'cus-file-source',note:'另一单证员已复核',fileIds:['old','peer','upload']})}),{expectedRevision:2});
});
it('includes all current credit originals when adding an uploaded amendment letter',async()=>{
 store.state!.orders[0].governance={status:'approved',contract:{paymentMethod:'LC'}} as any;store.state!.letterOfCredits=[{id:'lc-files',code:'LC-FILES',lcNo:'LC-FILES',customerId:'c',customer:'Cedar',orderIds:['o'],issuingBank:'Bank',advisingBank:'Bank',currency:'USD',amount:1000,latestShipmentDate:'2099-01-01',expiryDate:'2099-01-31',expiryPlace:'中国',availableBy:'sight',usanceDays:0,tolerancePct:0,allowPartial:true,allowTransshipment:true,presentationDays:21,requiredDocuments:[],presentations:[],amendments:[],fileIds:['old'],note:''} as any];let finish!:(value:unknown)=>void;store.uploadFile.mockImplementation(()=>new Promise(resolve=>{finish=resolve}));
 render();await click(getByRole(host,'tab',{name:/信用证/}));await click(getByRole(getByRole(host,'table',{name:'信用证台账'}),'row',{name:/LC-FILES/}));const input=host.querySelector('[data-lc-detail="lc-files"] input[type="file"]')!;expect(input).toBeTruthy();Object.defineProperty(input,'files',{configurable:true,value:[new File(['new'],'new.txt',{type:'text/plain'})]});await act(async()=>{input.dispatchEvent(new Event('change',{bubbles:true}));});
 store.state=structuredClone(store.state);store.state!.letterOfCredits![0].fileIds=['old','peer'];store.workspace={id:'workspace',revision:2};render();await act(async()=>{finish({id:'upload',name:'new.txt',mimeType:'text/plain',size:3,storageKey:'workspace/upload',createdAt:''});});
 expect(store.run).toHaveBeenCalledWith({type:'lc.files',payload:{id:'lc-files',fileIds:['old','peer','upload']}},{expectedRevision:2});
});

it('matches item-level rebate rate on the rebate checklist when no VAT invoice is registered yet (SHP-2026-00002)', async () => {
  const st = store.state!, f = st.fulfillment;
  f.shipments.push(shipment('live-p1', { code: 'SHP-2026-00002', state: 'departed', departedAt: '2026-12-02T02:00:00Z' } as any));
  f.customs.push(customs('live-p1', 'cleared', {
    declarationNo: '220120270001999002',
    hsCode: '6203310000',
    items: [{ no: 1, hsCode: '6203310000', lineKeys: ['l:1'] }],
  } as any));
  (st as any).exportRebate = {
    rates: [{ id: 'rt-620331', code: 'RT-1', hsCode: '6203310000', rate: '13', effectiveFrom: '2026-12-01', basis: '公告', createdAt: '2026-12-01T00:00:00Z', actor: '财务' }],
    claims: [],
  };
  render();
  await click(getByRole(host, 'tab', { name: /退税/ }));
  const table = getByRole(host, 'table', { name: '退税资料核对' });
  expect(table.textContent).toContain('220120270001999002');
  expect(table.textContent).toContain('未申报');
  expect(table.textContent).not.toContain('缺退税率');
});

it('displays split ratio, current taxable, already claimed, and remaining amounts when a VAT invoice is split across shipments', async () => {
  const st = store.state!, f = st.fulfillment;
  f.shipments.push(
    shipment('sp1', { code: 'SHP-SP-1', state: 'departed', departedAt: '2026-10-13T02:00:00Z', lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity: 250, factoryConfirmedAt: '2026-10-09' }] } as any),
    shipment('sp2', { code: 'SHP-SP-2', state: 'departed', departedAt: '2026-10-14T02:00:00Z', lines: [{ orderId: 'o', lineId: 'l', productionId: 'p', quantity: 150, factoryConfirmedAt: '2026-10-09' }] } as any),
  );
  f.customs.push(
    customs('sp1', 'cleared', { hsCode: '6202.1300' }),
    customs('sp2', 'cleared', { hsCode: '6202.1300' }),
  );
  f.purchases.push({ id: 'po-sp', code: 'PC-SP', orderId: 'o', lineId: 'l', quantity: 400, state: 'approved' } as any);
  st.files.push({ id: 'vat-sp', name: 'vat-sp.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'test/vat-sp', createdAt: '2026-10-10T00:00:00Z' });
  st.payables!.bills.push({
    invoiceType: 'vat-special', id: 'b-sp', code: 'AP-SP', supplierId: 'sup', supplier: '嘉兴制衣',
    invoiceNo: '0451999', invoiceDate: '2026-10-10', currency: 'CNY', amount: 113000, taxAmount: 13000, taxRate: '13%',
    lines: [{ purchaseId: 'po-sp', purchaseCode: 'PC-SP', kind: 'finished', amount: 113000 }],
    terms: [], due: '2026-11-10', dueBasis: '', fileIds: ['vat-sp'], note: '', state: 'open',
    registeredAt: '2026-10-10T00:00:00Z', registeredBy: '财务',
  } as any);
  (st as any).exportRebate = {
    rates: [{ id: 'rt-sp', code: 'RR-SP', hsCode: '6202.13', rate: '13', effectiveFrom: '2020-03-20', basis: '公告', createdAt: '2026-10-01T00:00:00Z', actor: '财务' }],
    claims: [{
      id: 'cl-sp1', code: 'RB-2026-001', customsId: 'cus-sp1', customsCode: 'CUS-SP1', declarationNo: 'D-sp1',
      shipmentId: 'sp1', shipmentCode: 'SHP-SP-1', orderIds: ['o'], hsCode: '6202.1300', exportDate: '2026-10-13',
      rateId: 'rt-sp', rate: '13', taxable: 62500, expected: 8125, filedAt: '2026-10-16', batchRef: 'B-1',
      fileIds: [], note: '', state: 'filed', receipts: [], createdAt: '2026-10-16T00:00:00Z', actor: '财务',
      lines: [{ billId: 'b-sp', billCode: 'AP-SP', invoiceNo: '0451999', supplier: '嘉兴制衣', invoiceDate: '2026-10-10', taxable: 62500, rebate: 8125, inputTaxCap: 8125, isSplit: true, splitRatio: 0.625, allocatedQuantity: 250, totalQuantity: 400, billTotalTaxable: 100000 }],
      billAllocations: [{ billId: 'b-sp', billCode: 'AP-SP', invoiceNo: '0451999', taxable: 62500, inputTaxCap: 8125, rebate: 8125, splitRatio: 0.625, allocatedQuantity: 250, totalQuantity: 400 }],
    }],
  };

  render('cus-sp2');
  const detail = host.querySelector('[data-customs-detail="cus-sp2"]') as HTMLElement;
  const billsTable = getByRole(detail, 'table', { name: 'CUS-SP2 可配专票' });
  expect(billsTable.textContent).toContain('150/400 · 37.5%');
  expect(billsTable.textContent).toContain('其他申报已用 62,500.00 CNY');
  expect(billsTable.textContent).toContain('专票剩余 37,500.00 CNY');
  expect(billsTable.textContent).toContain('37,500.00 CNY');
  expect(billsTable.textContent).toContain('4,875.00 CNY');

  await click(getByRole(detail, 'button', { name: '登记退税申报' }));
  const dialog = getByRole(document.body, 'dialog');
  expect(dialog.textContent).toContain('150/400 · 37.5%');
  expect(dialog.textContent).toContain('其他申报已用 62,500.00 CNY');
  expect(dialog.textContent).toContain('专票剩余 37,500.00 CNY');
});

it('excludes domestic trade shipments from pending customs, declaration list, and rebate tabs', async () => {
  const st = store.state!, f = st.fulfillment;
  st.orders.push({ id: 'o-dom', code: 'SO-DOM-1', type: 'garment', tradeScope: 'domestic', customerId: 'c', customer: '华东品牌', currency: 'CNY', due: '2026-11-08' } as any);
  f.shipments.push(
    shipment('dom-open', { code: 'SHP-DOM-OPEN', state: 'preparing', lines: [{ orderId: 'o-dom', lineId: 'l-dom', quantity: 10, factoryConfirmedAt: '2026-10-09' }] }),
    shipment('dom-dep', { code: 'SHP-DOM-DEP', state: 'departed', departedAt: '2026-10-13T02:00:00Z', lines: [{ orderId: 'o-dom', lineId: 'l-dom', quantity: 10, factoryConfirmedAt: '2026-10-09' }] } as any),
  );
  f.customs.push(customs('dom-dep', 'cleared', { declarationNo: 'D-DOM-HIDDEN' }));
  render();
  expect(host.textContent).not.toContain('SHP-DOM-OPEN');
  expect(host.textContent).not.toContain('D-DOM-HIDDEN');
  await click(getByRole(host, 'tab', { name: /退税/ }));
  expect(host.textContent).not.toContain('D-DOM-HIDDEN');
  expect(host.textContent).not.toContain('缺退税率');
});

it('keeps 18-digit declaration numbers unwrapped and hides secondary columns on mobile to avoid vertical breaks', () => {
  const st = store.state!, f = st.fulfillment;
  f.shipments.push(shipment('mob', { code: 'SHP-2612-002' }));
  f.customs.push(customs('mob', 'cleared', { declarationNo: '222920260000123456' }));
  render();
  const table = getByRole(host, 'table', { name: '报关列表' });
  const row = Array.from(table.querySelectorAll('[role="row"]')).find(r => r.textContent?.includes('222920260000123456')) as HTMLElement;
  expect(row).toBeTruthy();
  const cells = Array.from(row.querySelectorAll<HTMLElement>('[role="cell"]'));
  const mono = cells[0].querySelector<HTMLElement>('.mist-mono');
  expect(mono?.textContent).toBe('222920260000123456');
  expect(mono?.style.whiteSpace).toBe('nowrap');
  expect(cells[0].textContent).toContain('SHP-2612-002');
  // Mobile 2-column grid keeps only primary code + status visible; shipment / hs / date carry data-hide-sm
  const mobileVisible = cells.filter(cell => !cell.hasAttribute('data-hide-sm'));
  expect(mobileVisible).toHaveLength(2);
});

it('exposes Wave 11 AI guide anchors, danger actions, and eliminates dual primary on LC tab', async () => {
  const st = store.state!, f = st.fulfillment;
  st.orders[0].governance = { status: 'approved', contract: { paymentMethod: 'LC' } } as any;
  f.shipments.push(shipment('w11', { state: 'ready' }));
  f.customs.push(customs('w11', 'cleared'));
  st.letterOfCredits = [{
    id: 'lc-w11', code: 'LC-W11', lcNo: 'LC-NO-W11', customerId: 'c', customer: 'Cedar', orderIds: ['o'],
    issuingBank: 'Bank', advisingBank: '', confirmed: false, availableBy: 'sight', usanceDays: 0,
    currency: 'USD', amount: 1000, tolerancePct: 0, issueDate: '2026-09-01', latestShipmentDate: '2099-01-31',
    expiryDate: '2099-02-21', expiryPlace: '上海', presentationDays: 21, partialShipment: true, transhipment: false,
    documentsRequired: 'CI', note: '', fileIds: [], amendments: [], presentations: [], createdAt: '2026-09-02T01:00:00Z', actor: '单证',
  }];
  render('cus-w11');
  expect(host.querySelector('[data-ai-guide="customs.create"]')).toBeTruthy();
  expect(host.querySelector('[data-ai-guide="customs.tab.rebate"]')).toBeTruthy();
  expect(host.querySelector('[data-ai-guide="customs.tab.lc"]')).toBeTruthy();
  expect(host.querySelector('[data-ai-guide="customs.rebate-file"]')).toBeTruthy();
  expect(getByRole(host, 'button', { name: '登记退关' }).getAttribute('data-variant')).toBe('danger');
  // Switch to draft to verify customs.items-generate anchor (immutable state snapshot)
  store.state = {
    ...st,
    fulfillment: {
      ...f,
      customs: [...f.customs, customs('w11-draft', 'draft')],
      shipments: [...f.shipments, shipment('w11-draft', { state: 'preparing' })],
    },
  };
  render('cus-w11-draft');
  expect(host.querySelector('[data-ai-guide="customs.items-generate"]')).toBeTruthy();
  // Switch to LC tab: before pick, 登记信用证 is primary; after pick, 登记信用证 drops primary and 注销信用证 is danger
  await click(getByRole(host, 'tab', { name: /信用证/ }));
  const lcCreateBtn = host.querySelector<HTMLButtonElement>('[data-ai-guide="customs.lc-create"]')!;
  expect(lcCreateBtn).toBeTruthy();
  expect(lcCreateBtn.getAttribute('data-variant')).toBe('primary');
  const lcTable = getByRole(host, 'table', { name: '信用证台账' });
  await click(getByRole(lcTable, 'row', { name: /LC-NO-W11/ }));
  expect(lcCreateBtn.getAttribute('data-variant')).toBeNull();
  expect(getByRole(host, 'button', { name: '登记交单' }).getAttribute('data-variant')).toBe('primary');
  expect(getByRole(host, 'button', { name: '注销信用证' }).getAttribute('data-variant')).toBe('danger');
});

it('allows amend and attach after departure while hiding withdraw, blocks all three on cancelled shipments, and hides attach without customs:clear', async () => {
  const f = store.state!.fulfillment;
  f.shipments.push(
    shipment('dep', { state: 'departed', departedAt: '2026-10-13T02:00:00Z' } as any),
    shipment('can', { state: 'cancelled' }),
    shipment('rdy', { state: 'ready' }),
  );
  f.customs.push(
    customs('dep', 'cleared'),
    customs('can', 'cleared'),
    customs('rdy', 'cleared'),
  );

  // 1) 已离港 + 有 customs:clear：允许改单与补充附件，禁止退关
  render('cus-dep');
  let detail = host.querySelector('[data-customs-detail="cus-dep"]') as HTMLElement;
  expect(getByRole(detail, 'button', { name: '补充附件' })).toBeTruthy();
  expect(getByRole(detail, 'button', { name: '登记改单' })).toBeTruthy();
  expect(queryByRole(detail, 'button', { name: '登记退关' })).toBeNull();
  await click(getByRole(detail, 'button', { name: '登记改单' }));
  const dialog = getByRole(document.body, 'dialog', { name: '登记改单' });
  typeInto(getByRole(dialog, 'textbox', { name: '改单内容与海关回执' }) as HTMLTextAreaElement, '离港后更正毛重回执');
  await click(getByRole(dialog, 'button', { name: '保存' }));
  expect(store.run).toHaveBeenCalledWith(
    { type: 'fulfillment.customs.amend', payload: { id: 'cus-dep', kind: 'amend', reason: '离港后更正毛重回执', fileIds: [] } },
    { expectedRevision: 1 },
  );

  // 2) 已取消出运：三项皆禁
  render('cus-can');
  detail = host.querySelector('[data-customs-detail="cus-can"]') as HTMLElement;
  expect(queryByRole(detail, 'button', { name: '补充附件' })).toBeNull();
  expect(queryByRole(detail, 'button', { name: '登记改单' })).toBeNull();
  expect(queryByRole(detail, 'button', { name: '登记退关' })).toBeNull();

  // 3) 仅持 customs:write 无 customs:clear：不显示会撞 403 的「补充附件」等三项按钮
  session.denied.add('customs:clear');
  render('cus-dep');
  detail = host.querySelector('[data-customs-detail="cus-dep"]') as HTMLElement;
  expect(queryByRole(detail, 'button', { name: '补充附件' })).toBeNull();
  expect(queryByRole(detail, 'button', { name: '登记改单' })).toBeNull();
  expect(queryByRole(detail, 'button', { name: '登记退关' })).toBeNull();

  render('cus-rdy');
  detail = host.querySelector('[data-customs-detail="cus-rdy"]') as HTMLElement;
  expect(queryByRole(detail, 'button', { name: '补充附件' })).toBeNull();
  expect(queryByRole(detail, 'button', { name: '登记改单' })).toBeNull();
  expect(queryByRole(detail, 'button', { name: '登记退关' })).toBeNull();
});

it('exports rebate-specific safe CSV columns on the rebate tab with tax permission/masking enforcement, and preserves customs ledger export on declarations tab', async () => {
  const st = store.state!, f = st.fulfillment;
  f.shipments.push(shipment('exp', { code: 'SHP-EXP-1', customer: '=EvilCorp', state: 'departed', departedAt: '2026-10-13T02:00:00Z' } as any));
  f.customs.push(customs('exp', 'cleared', { declarationNo: '222920260000999', clearedAt: '2026-10-13', hsCode: '6202.1300' }));
  f.documents.push(ci('exp', 'inv-exp'));
  st.invoices.push({ id: 'inv-exp', code: 'CI-exp', orderId: 'o', order: 'SO-1', customer: '=EvilCorp', due: '2026-11-01', amount: 100, open: 0, currency: 'USD' });
  (st as any).exportRebate = {
    rates: [{ id: 'rt-exp', code: 'RR-EXP', hsCode: '6202.13', rate: '13', effectiveFrom: '2020-03-20', basis: '公告', createdAt: '2026-10-01T00:00:00Z', actor: '财务' }],
    claims: [{
      id: 'cl-exp', code: 'RB-EXP-1', customsId: 'cus-exp', customsCode: 'CUS-EXP', declarationNo: '222920260000999',
      shipmentId: 'exp', shipmentCode: 'SHP-EXP-1', orderIds: ['o'], hsCode: '6202.1300', exportDate: '2026-10-13',
      rateId: 'rt-exp', rate: '13', taxable: 100000, expected: 13000, filedAt: '2026-10-16', batchRef: 'B-EXP',
      fileIds: [], note: '', state: 'filed', receipts: [], createdAt: '2026-10-16T00:00:00Z', actor: '财务',
      lines: [{ billId: 'b-exp', billCode: 'AP-EXP', invoiceNo: '0451999', supplier: '嘉兴制衣', invoiceDate: '2026-10-10', taxable: 100000, rebate: 13000 }],
    }],
  };

  let capturedRequest: GeneratedExportRequest | null = null;
  let capturedBlob: Blob | null = null;
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  URL.createObjectURL = vi.fn((blob: Blob) => { capturedBlob = blob; return 'blob:export'; });
  URL.revokeObjectURL = vi.fn();
  const listener = (event: Event) => {
    event.preventDefault();
    capturedRequest = (event as CustomEvent<GeneratedExportRequest>).detail;
  };
  document.addEventListener(GENERATED_EXPORT_EVENT, listener);

  const readCsv = async () => {
    expect(capturedRequest).toBeTruthy();
    await capturedRequest!.run();
    expect(capturedBlob).toBeTruthy();
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).replace(/^\uFEFF/, ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(capturedBlob!);
    });
  };

  try {
    render();
    // 1) 报关页签保持原报关台账导出
    await click(getByRole(host, 'button', { name: '导出' }));
    expect(capturedRequest?.filename).toBe('报关台账.csv');
    const declCsv = await readCsv();
    expect(declCsv.split('\r\n')[0]).toBe('"记录","报关单号","出运","客户","HS编码","报关行","原产地","成交方式","状态","申报日","放行日"');

    // 2) 退税页签导出退税专属列且带公式注入防护
    capturedRequest = null; capturedBlob = null;
    await click(getByRole(host, 'tab', { name: /退税/ }));
    await click(getByRole(host, 'button', { name: '导出' }));
    expect(capturedRequest?.filename).toBe('退税台账.csv');
    const rebateCsv = await readCsv();
    const lines = rebateCsv.split('\r\n');
    expect(lines[0]).toBe('"报关记录","报关单号","出运","客户","放行状态","放行日","收汇状态","增值税专票","退税状态","应退金额","资料齐备"');
    expect(lines[1]).toContain('"\'=EvilCorp"');
    expect(lines[1]).toContain('"222920260000999"');
    expect(lines[1]).toContain('"SHP-EXP-1"');
    expect(lines[1]).toContain('"已全部收汇"');
    expect(lines[1]).toContain('"已配 1 张"');
    expect(lines[1]).toContain('"已申报 · 待审核"');
    expect(lines[1]).toContain('"13,000.00 CNY"');
    expect(lines[1]).toContain('"3 / 3"');
    expect(lines[1]).not.toContain('cl-exp');
    expect(lines[1]).not.toContain('cus-exp');

    // 3) 脱敏态（taxMasked）不泄露金额 (immutable state snapshot)
    const maskedState = structuredClone(st);
    (maskedState as any).exportRebate.claims[0].taxMasked = true;
    store.state = maskedState;
    capturedRequest = null; capturedBlob = null;
    render();
    await click(getByRole(host, 'button', { name: '导出' }));
    const maskedCsv = await readCsv();
    expect(maskedCsv).toContain('"已隐藏"');
    expect(maskedCsv).not.toContain('13,000.00');

    // 4) 无 tax:read 权限时不泄露退税状态与金额
    session.denied.add('tax:read');
    capturedRequest = null; capturedBlob = null;
    render();
    await click(getByRole(host, 'button', { name: '导出' }));
    const noTaxCsv = await readCsv();
    expect(noTaxCsv).toContain('"无权查看","无权查看"');
    expect(noTaxCsv).not.toContain('13,000.00');
    expect(noTaxCsv).not.toContain('"已申报 · 待审核"');
  } finally {
    document.removeEventListener(GENERATED_EXPORT_EVENT, listener);
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    clickSpy.mockRestore();
  }
});

it('W25: renders pre-indexed customs flags and rebate evidence with O(1) lookup and refreshes copy on language switch', async () => {
  const st = store.state!, f = st.fulfillment;
  f.shipments.push(
    shipment('s-ready', { code: 'SHP-RDY', state: 'departed', departedAt: '2026-10-13T02:00:00Z' } as any),
    shipment('s-pend', { code: 'SHP-PND', state: 'ready', documentsSentAt: '2026-10-12T02:00:00Z' } as any),
  );
  f.customs.push(
    customs('s-ready', 'cleared', { declarationNo: 'DEC-RDY', clearedAt: '2026-10-13', hsCode: '6202.1300' }),
    customs('s-pend', 'submitted', { declarationNo: 'DEC-PND', declaredAt: '2026-10-12', hsCode: '6202.1300' }),
  );
  f.documents.push(ci('s-ready', 'inv-rdy'));
  st.invoices.push({ id: 'inv-rdy', code: 'CI-rdy', orderId: 'o', order: 'SO-1', customer: 'Cedar', due: '2026-11-01', amount: 100, open: 0, currency: 'USD' });
  try {
    setInterfaceLanguage('zh-CN');
    render();
    expect(host.textContent).toContain('外贸与报关');
    expect(host.textContent).toContain('离港等待放行');
    await click(getByRole(host, 'tab', { name: /退税/ }));
    const rebateTable = getByRole(host, 'table', { name: '退税资料核对' });
    const rows = getAllByRole(rebateTable, 'row').slice(1);
    expect(rows[0].textContent).toContain('DEC-PND');
    expect(rows[0].textContent).toContain('0 / 3');
    expect(rows[1].textContent).toContain('DEC-RDY');
    expect(rows[1].textContent).toContain('2 / 3');

    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    expect(host.textContent).not.toContain('外贸与报关');

    await act(async () => {
      setInterfaceLanguage('zh-CN');
    });
    expect(host.textContent).toContain('外贸与报关');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W61-Fix-B P0-1: lets finance with invoices:reconcile and without customs:write open LC receipt link dialog and submit', async () => {
  const st = store.state!;
  st.orders[0].governance = { status: 'approved', contract: { paymentMethod: 'LC' } } as any;
  st.letterOfCredits = [{
    id: 'lc-fin', code: 'LC-FIN', lcNo: 'LC-FIN-01', customerId: 'c', customer: 'Cedar', orderIds: ['o'],
    issuingBank: 'Bank A', advisingBank: 'Bank B', confirmed: false, availableBy: 'sight', usanceDays: 0,
    currency: 'USD', amount: 100, tolerancePct: 0, issueDate: '2026-09-01', latestShipmentDate: '2099-01-31',
    expiryDate: '2099-02-21', expiryPlace: '上海', presentationDays: 21, partialShipment: true, transhipment: false,
    documentsRequired: 'CI', note: '', fileIds: [], amendments: [],
    presentations: [{
      id: 'p-honoured', no: 1, shipmentId: 's', shipmentCode: 'S-1', shipmentDate: '2026-10-10',
      presentedAt: '2026-10-12', deadline: '2026-10-31', amount: 100, honouredAmount: 100, documents: 'CI',
      autoDiscrepancies: [], discrepancies: '', result: 'honoured', history: [], createdAt: '2026-10-12T01:00:00Z', actor: '单证',
    }],
    createdAt: '2026-09-02T01:00:00Z', actor: '单证',
  }];
  st.receipts.push({
    id: 'rc-usd-1', code: 'RC-USD-1', date: '2026-10-15', payer: 'Cedar', currency: 'USD',
    amount: 100, remaining: 100, ref: 'REF-1', note: '',
  } as any);
  session.denied.add('customs:write');
  session.denied.delete('invoices:reconcile');
  render();
  await click(getByRole(host, 'tab', { name: /信用证/ }));
  const ledger = getByRole(host, 'table', { name: '信用证台账' });
  await click(getByRole(ledger, 'row', { name: /LC-FIN-01/ }));
  const detail = host.querySelector('[data-lc-detail="lc-fin"]') as HTMLElement;
  await click(getByRole(detail, 'button', { name: '关联到账' }));
  const dialog = getByRole(document.body, 'dialog', { name: /关联到账/ });
  choose(getByRole(dialog, 'combobox', { name: '到账流水' }) as HTMLSelectElement, 'rc-usd-1');
  await click(getByRole(dialog, 'button', { name: '关联' }));
  expect(store.run).toHaveBeenCalledWith({
    type: 'lc.receipt.link',
    payload: { id: 'lc-fin', presentationId: 'p-honoured', receiptId: 'rc-usd-1' },
  }, { expectedRevision: 1 });
});

it('W61-Fix-B P0-4: masks rebate preview and claim inputTax instead of displaying 0.00 CNY when taxMasked is true', async () => {
  const st = store.state!;
  st.fulfillment.shipments.push(shipment('mask', { state: 'departed', departedAt: '2026-10-14T08:00:00Z' }));
  st.fulfillment.customs.push(customs('mask', 'cleared', { declarationNo: 'DEC-MASK', hsCode: '6202130000' }));
  (st as any).exportRebate = {
    rates: [{ id: 'rate-1', hsCode: '6202130000', rate: 13, effectiveFrom: '2026-01-01', basis: '公告' }],
    claims: [{
      id: 'cl-mask', code: 'RB-MASK', customsId: 'cus-mask', declarationNo: 'DEC-MASK', exportDate: '2026-10-14',
      filedAt: '2026-10-15', batchRef: 'B1', state: 'filed', hsCode: '6202130000', rate: 13, rateId: 'rate-1',
      taxable: 0, expected: 0, taxMasked: true, receipts: [],
      lines: [{ billId: 'b1', invoiceNo: 'FP-1', supplier: 'Supplier', taxable: 0, inputTaxCap: 0, rebate: 0 }],
    }],
  };
  render('cus-mask');
  const detail = host.querySelector('[data-customs-detail="cus-mask"]') as HTMLElement;
  expect(detail.textContent).toContain('已隐藏');
  expect(detail.textContent).not.toContain('0.00 CNY');
  await click(getByRole(host, 'tab', { name: /退税/ }));
  const rebateTable = getByRole(host, 'table', { name: '退税资料核对' });
  expect(rebateTable.textContent).toContain('已隐藏');
  expect(rebateTable.textContent).not.toContain('0.00 CNY');
});

it('W68-Fix-C: disables header and empty-state create buttons while locked', () => {
  store.state!.fulfillment.shipments.push(shipment('lock-ship'));
  store.saving = true;
  try {
    render();
    const createButtons = getAllByRole(host, 'button', { name: '建立报关记录' }) as HTMLButtonElement[];
    expect(createButtons.length).toBe(2);
    for (const btn of createButtons) {
      expect(btn.disabled).toBe(true);
    }
  } finally {
    store.saving = false;
  }
});

it('W68-Fix-C: translates dynamic customs dates, pending toggle, and empty state via ui template keys in en-US', async () => {
  const f = store.state!.fulfillment;
  for (const id of ['p1', 'p2', 'p3', 'p4']) f.shipments.push(shipment(id));
  f.shipments.push(shipment('done-ship'));
  f.customs.push(customs('done-ship', 'cleared', { clearedAt: '2026-10-15' }));
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    render();
    expect(host.textContent).toContain('Clearance 2026-10-15');
    expect(host.textContent).toContain('Show All 4 Items');
    expect(host.textContent).not.toContain('放行 2026-10-15');
    expect(host.textContent).not.toContain('显示全部 4 票');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W78-Fix-B: shows invalidContext tooltip, external document archive status, and parses Chinese/English customs event logs', () => {
  const f = store.state!.fulfillment;
  f.shipments.push(shipment('s-doc'));
  f.customs.push(customs('s-doc', 'cleared'));
  f.documents.push({
    id: 'bl-ext', shipmentId: 's-doc', orderId: '', type: 'BL', number: 'BL-EXT-1', version: 1,
    title: '正本提单', dueDate: '', content: '', fileIds: ['f1'], status: 'issued',
    externalIssue: { issuer: 'COSCO', at: '2026-10-13T10:00:00Z', evidence: '正本扫描件', actor: '单证' },
    createdAt: '2026-10-13T09:00:00Z', actor: '单证',
  } as any);
  store.state!.events.push(
    { id: 'ev-en', entityType: 'customs', entityId: 'cus-s-doc', actor: '单证', at: '2026-10-13T10:00:00Z', text: '登记外部报关事实：cleared' },
    { id: 'ev-zh', entityType: 'customs', entityId: 'cus-s-doc', actor: '单证', at: '2026-10-13T11:00:00Z', text: '登记外部报关事实：已清关' },
  );
  render(undefined, 'missing-ship');
  expect((getByRole(host, 'button', { name: '建立报关记录' }) as HTMLButtonElement).title).toBe('来源出运不存在');

  render('cus-s-doc');
  const detail = host.querySelector('[data-customs-detail="cus-s-doc"]') as HTMLElement;
  expect(detail.textContent).toContain('外部原件已归档');
  expect(detail.textContent).not.toContain('登记外部报关事实：已清关');
  expect(detail.textContent).toContain('已登记放行');
});

it('W85-Fix-C: keeps mixed/empty untagged shipments export-scoped, handles missing rebate dates, resets filters on workspace switch, guards createSpec workspace, and titles locked create button', async () => {
  const st = store.state!;
  st.orders.push({ id: 'o-dom', code: 'SO-DOM', type: 'garment', tradeScope: 'domestic', customerId: 'c', customer: '内销甲', currency: 'CNY', due: '2026-11-08' } as any);
  st.fulfillment.shipments.push(
    shipment('mixed-untagged', {
      tradeScope: undefined,
      lines: [
        { orderId: 'o-dom', lineId: 'l1', quantity: 5 },
        { orderId: 'o', lineId: 'l', quantity: 5 },
      ],
    }),
    shipment('empty-untagged', { tradeScope: undefined, lines: [] }),
    shipment('dom-only-untagged', {
      tradeScope: undefined,
      lines: [{ orderId: 'o-dom', lineId: 'l1', quantity: 5 }],
    }),
  );
  st.fulfillment.customs.push(
    customs('mixed-untagged', 'submitted', { declaredAt: undefined as any, clearedAt: undefined as any }),
    customs('empty-untagged', 'submitted', { declaredAt: '2026-10-12', clearedAt: undefined as any }),
    customs('dom-only-untagged', 'submitted'),
  );
  store.workspace = { id: '', revision: 1 };
  render('cus-mixed-untagged', 'rebate');
  // Cold hydrate (' ' -> 'ws-1') preserves initial deep link
  store.workspace = { id: 'ws-1', revision: 1 };
  render('cus-mixed-untagged', 'rebate');
  const rebateTable = getByRole(host, 'table', { name: '退税资料核对' });
  expect(rebateTable.textContent).toContain('D-mixed-untagged');
  expect(rebateTable.textContent).toContain('D-empty-untagged');
  expect(rebateTable.textContent).not.toContain('D-dom-only-untagged');
  expect(host.querySelector('[data-customs-detail="cus-mixed-untagged"]')).toBeTruthy();

  // Switch workspace resets tab, selection, and filters
  store.workspace = { id: 'ws-2', revision: 1 };
  render('cus-mixed-untagged', 'rebate');
  expect(getByRole(host, 'table', { name: '报关列表' })).toBeTruthy();
  expect(host.querySelector('[data-customs-detail="cus-mixed-untagged"]')).toBeNull();

  // Locked pending-shipment button has title and createSpec blocks stale workspace
  store.state = {
    ...st,
    fulfillment: {
      ...st.fulfillment,
      shipments: [...st.fulfillment.shipments, shipment('pending-ws')],
    },
  };
  store.saving = true;
  render();
  const lockedBtn = getByRole(host, 'button', { name: '为 PENDING-WS 建立报关记录' }) as HTMLButtonElement;
  expect(lockedBtn.disabled).toBe(true);
  expect(lockedBtn.title).toBe('正在保存，请稍候');

  store.saving = false;
  render();
  await click(getByRole(host, 'button', { name: '为 PENDING-WS 建立报关记录' }));
  expect(getByRole(document.body, 'dialog', { name: '建立报关记录' })).toBeTruthy();
  store.workspace = { id: 'ws-3', revision: 1 };
  render();
  expect(queryByRole(document.body, 'dialog', { name: '建立报关记录' })).toBeNull();
  expect(store.run).not.toHaveBeenCalled();
  // createSpec locks the opened expectedRevision so concurrent shipment/customs updates cannot bypass optimistic locking.
  await click(getByRole(host, 'button', { name: '为 PENDING-WS 建立报关记录' }));
  const dialog2 = getByRole(document.body, 'dialog', { name: '建立报关记录' });
  store.workspace = { id: 'ws-3', revision: 4 };
  render();
  await click(getByRole(dialog2, 'button', { name: '建立记录' }));
  expect(store.run).toHaveBeenCalledWith(
    { type: 'fulfillment.customs.save', payload: expect.objectContaining({ shipmentId: 'pending-ws', status: 'draft' }) },
    { expectedRevision: 1 },
  );
});

it('W107: paginates customs declarations and rebate ledger at 20/page with filter reset and immutable clamp', async () => {
  const makeBatch = (count: number, prefix: string, status: FulfillmentCustoms['status'] = 'cleared') => {
    const shipments: FulfillmentShipment[] = [];
    const records: FulfillmentCustoms[] = [];
    for (let i = 0; i < count; i++) {
      const n = String(i + 1).padStart(2, '0');
      const sid = `pg-${prefix}-${n}`;
      shipments.push(shipment(sid, { plannedDate: `2099-02-${String((i % 28) + 1).padStart(2, '0')}` }));
      records.push(customs(sid, status, {
        code: `CUS-${prefix}-${n}`,
        declarationNo: `D-${prefix}-${n}`,
        clearedAt: status === 'cleared' ? `2026-10-${String((i % 28) + 1).padStart(2, '0')}` : '',
      }));
    }
    return { shipments, records };
  };
  const setBatch = (shipments: FulfillmentShipment[], records: FulfillmentCustoms[]) => {
    const prev = store.state!;
    store.state = { ...prev, fulfillment: { ...prev.fulfillment, shipments, customs: records } };
  };
  const keep22 = makeBatch(22, 'KEEP', 'cleared');
  const drop20 = makeBatch(20, 'DROP', 'cleared');
  setBatch([...keep22.shipments, ...drop20.shipments], [...keep22.records, ...drop20.records]);
  render();

  const declTable = () => getByRole(host, 'table', { name: '报关列表' });
  const rowsOf = (el: HTMLElement) => [...el.querySelectorAll('.mist-tr')];
  expect(rowsOf(declTable())).toHaveLength(20);
  expect(host.textContent).toContain('1 / 3');

  await click(getByRole(host, 'button', { name: '下一页' }));
  expect(host.textContent).toContain('2 / 3');
  await click(getByRole(host, 'button', { name: '下一页' }));
  expect(host.textContent).toContain('3 / 3');
  expect(rowsOf(declTable())).toHaveLength(2);

  // Filter 42 -> 22 => resets immediately to 1 / 2
  const search = host.querySelector('input[placeholder*="搜索报关单号"]') as HTMLInputElement;
  typeInto(search, 'D-KEEP-');
  expect(host.textContent).toContain('1 / 2');
  expect(rowsOf(declTable())).toHaveLength(20);

  // Move to 2/2 then immutably shrink 22 -> 20 -> 21 without changing filter
  await click(getByRole(host, 'button', { name: '下一页' }));
  expect(host.textContent).toContain('2 / 2');
  expect(rowsOf(declTable())).toHaveLength(2);

  const keep20 = makeBatch(20, 'KEEP', 'cleared');
  setBatch([...keep20.shipments, ...drop20.shipments], [...keep20.records, ...drop20.records]);
  render();
  expect(host.querySelector('.mist-tfoot-pg')).toBeNull();
  expect(rowsOf(declTable())).toHaveLength(20);

  const keep21 = makeBatch(21, 'KEEP', 'cleared');
  setBatch([...keep21.shipments, ...drop20.shipments], [...keep21.records, ...drop20.records]);
  render();
  expect(host.textContent).toContain('1 / 2');
  expect(rowsOf(declTable())).toHaveLength(20);

  // Clear filter and switch to rebate tab: 41 records => 1/3 -> 3/3 (1 row)
  typeInto(search, '');
  await click(getByRole(host, 'tab', { name: /退税/ }));
  const rebateTable = () => getByRole(host, 'table', { name: '退税资料核对' });
  expect(rowsOf(rebateTable())).toHaveLength(20);
  expect(host.textContent).toContain('1 / 3');
  await click(getByRole(host, 'button', { name: '下一页' }));
  await click(getByRole(host, 'button', { name: '下一页' }));
  expect(host.textContent).toContain('3 / 3');
  expect(rowsOf(rebateTable())).toHaveLength(1);
});

it('W116: paginates CustomsClassificationLedger at 20/page with filter, voided toggle, and domain reset',async()=>{
  const st=store.state!;
  (st.fulfillment as any).customsClassifications=Array.from({length:25},(_,i)=>({
    id:`cls-g-${i+1}`,
    code:`HSG-${String(i+1).padStart(2,'0')}`,
    family:'garment' as const,
    hsCode:`62034290${String(i+10).padStart(2,'0')}`,
    declaredName:i<22?`男款裤-${i+1}`:`夹克-${i+1}`,
    styles:[`ST-${i+1}`],
    brandType:'0',
    preference:'0',
    elements:['棉','针织'],
    legalUnit:'个',
    secondUnit:'件',
    note:'',
    actor:'ops',
    createdAt:'2026-10-01T00:00:00Z',
    updatedAt:'2026-10-01T00:00:00Z',
  }));
  (st.fulfillment as any).customsClassifications.push({
    id:'cls-g-void',
    code:'HSG-VOID',
    family:'garment',
    hsCode:'6203429099',
    declaredName:'作废条目',
    styles:['ST-V'],
    brandType:'0',
    preference:'0',
    elements:['棉','针织'],
    legalUnit:'个',
    secondUnit:'',
    note:'',
    actor:'ops',
    voided:{reason:'停用',actor:'ops',at:'2026-10-02T00:00:00Z'},
    createdAt:'2026-10-01T00:00:00Z',
    updatedAt:'2026-10-02T00:00:00Z',
  });
  (st.fulfillment as any).customsClassifications.push(...Array.from({length:21},(_,i)=>({
    id:`cls-f-${i+1}`,
    code:`HSF-${String(i+1).padStart(2,'0')}`,
    family:'fabric' as const,
    hsCode:`51121100${String(i+10).padStart(2,'0')}`,
    declaredName:`面料-${i+1}`,
    styles:[`FB-${i+1}`],
    colors:[],
    brandType:'0',
    preference:'0',
    elements:['羊毛','机织'],
    legalUnit:'米',
    secondUnit:'千克',
    note:'',
    actor:'ops',
    createdAt:'2026-10-01T00:00:00Z',
    updatedAt:'2026-10-01T00:00:00Z',
  })));
  render(undefined,'hs');
  const table=()=>getByRole(host,'table',{name:'商品归类库'});
  const rowsOf=(el:HTMLElement)=>[...el.querySelectorAll('.mist-tr')];
  expect(rowsOf(table())).toHaveLength(20);
  expect(host.textContent).toContain('1 / 2');

  await click(getByRole(host,'button',{name:'下一页'}));
  expect(host.textContent).toContain('2 / 2');
  expect(rowsOf(table())).toHaveLength(5);

  // Filter resets page back to 1
  const search=host.querySelector('input[placeholder="搜索报关单号、出运号、客户或 HS 编码"]') as HTMLInputElement;
  expect(search).toBeTruthy();
  typeInto(search,'男款裤');
  expect(host.textContent).toContain('1 / 2');
  expect(rowsOf(table())).toHaveLength(20);

  // Clear filter first, move directly to page 2, then toggle show voided -> resets back to page 1
  typeInto(search,'');
  expect(host.textContent).toContain('1 / 2');
  await click(getByRole(host,'button',{name:'下一页'}));
  expect(host.textContent).toContain('2 / 2');
  await click(getByRole(host,'button',{name:'显示已作废'}));
  expect(host.textContent).toContain('1 / 2');
  expect(rowsOf(table())).toHaveLength(20);

  // Move to page 2 then switch domain -> resets back to page 1
  await click(getByRole(host,'button',{name:'下一页'}));
  expect(host.textContent).toContain('2 / 2');
  await click(getByRole(host,'button',{name:/面料业务 · 21/}));
  expect(host.textContent).toContain('1 / 2');
  expect(rowsOf(table())).toHaveLength(20);

  // Shrink visible rows on page 2 -> clamps back to legal page 1 and hides pagination when <= 20
  await click(getByRole(host,'button',{name:'下一页'}));
  expect(host.textContent).toContain('2 / 2');
  expect(rowsOf(table())).toHaveLength(1);
  (st.fulfillment as any).customsClassifications=(st.fulfillment as any).customsClassifications.filter((c:any)=>c.id!=='cls-f-21');
  render(undefined,'hs');
  expect(host.querySelector('.mist-tfoot-pg')).toBeNull();
  expect(rowsOf(table())).toHaveLength(20);

  // Restore 21 fabric rows, move to page 2, then change scopeKey (workspace) -> resets to page 1
  (st.fulfillment as any).customsClassifications.push({
    id:'cls-f-21',code:'HSF-21',family:'fabric',hsCode:'5112110030',declaredName:'面料-21',styles:['FB-21'],colors:[],brandType:'0',preference:'0',elements:['羊毛','机织'],legalUnit:'米',secondUnit:'千克',note:'',actor:'ops',createdAt:'2026-10-01T00:00:00Z',updatedAt:'2026-10-01T00:00:00Z',
  });
  render(undefined,'hs');
  await click(getByRole(host,'button',{name:'下一页'}));
  expect(host.textContent).toContain('2 / 2');
  store.workspace={id:'ws-page-2',revision:2};
  render(undefined,'hs');
  await click(getByRole(host,'tab',{name:/商品归类/}));
  expect(host.textContent).toContain('1 / 2');
  expect(rowsOf(table())).toHaveLength(20);
});

it('W116: renders uiUnit and translated segmented labels in en-US without dangling spaces',async()=>{
  const st=store.state!,f=st.fulfillment;
  st.orderLines[0]={...st.orderLines[0],unit:'个'};
  st.orderLines.push({...st.orderLines[0],id:'line-empty-unit',unit:''});
  f.shipments=[shipment('en-s',{
    lines:[
      {orderId:'o',lineId:'l',productionId:'p',quantity:10,factoryConfirmedAt:'2026-10-09'},
      {orderId:'o',lineId:'line-empty-unit',productionId:'p',quantity:5,factoryConfirmedAt:'2026-10-09'},
    ],
  })];
  f.packing=[pack('en-s',10)];
  f.customs=[customs('en-s','draft',{
    code:'CUS-EN',
    packages:3,
    grossWeight:12,
    netWeight:10,
    items:[{
      no:1,
      hsCode:'6203429000',
      declaredName:'Cotton Pants',
      elements:'0|0|Cotton',
      quantity:10,
      unit:'个',
      legalQty:10,
      legalUnit:'个',
      secondQty:10,
      secondUnit:'件',
      unitPrice:10,
      amount:100,
      currency:'USD',
      origin:'CHN',
      destination:'GBR',
      auto:{declaredName:'Cotton Pants',elements:'0|0|Cotton',legalQty:10,secondQty:10},
    }],
  })];
  (st.fulfillment as any).customsClassifications=[{
    id:'cls-en',
    code:'HSG-EN',
    family:'garment',
    hsCode:'6203429000',
    declaredName:'Cotton Pants',
    styles:['ST-EN'],
    brandType:'0',
    preference:'0',
    elements:['棉'],
    legalUnit:'个',
    secondUnit:'米',
    note:'',
    actor:'ops',
    createdAt:'2026-10-01T00:00:00Z',
    updatedAt:'2026-10-01T00:00:00Z',
  }];
  try{
    await act(async()=>{await ensureEnglishCatalogue();setInterfaceLanguage('en-US');});
    render('cus-en-s','declarations');
    // Segmented labels use existing en-US catalogue template
    const seg=getByRole(host,'group',{name:'Business unit'});
    expect(seg.textContent).toContain('Garment Business · 1');
    expect(seg.textContent).toContain('Fabric Business · 0');
    // Detail displays translated units via uiUnit
    const detail=host.querySelector('[data-customs-detail="cus-en-s"]') as HTMLElement;
    expect(detail.textContent).toContain('10 pcs');
    expect(detail.textContent).toContain('Legal 10 pcs · 10 pcs');
    expect(detail.textContent).toContain('3 pcs');
    expect(detail.textContent).toContain('10 / 10 pcs');
    // Empty unit row does not leave dangling space
    const packingTable=getByRole(detail,'table',{name:'CUS-EN Packing Verification'});
    const rows=[...packingTable.querySelectorAll('.mist-tr')];
    expect(rows[1].textContent).toContain('5 / 0');
    expect(rows[1].textContent?.endsWith(' ')).toBe(false);

    // Classification ledger renders translated legal/second units
    render(undefined,'hs');
    const clsTable=getByRole(host,'table',{name:'Product classification database'});
    expect(clsTable.textContent).toContain('pcs / m');

    // translateCustomsBlocker only translates unit "..." context, preserving quoted product names
    const blocker='大米"米"（S1）：成交单位“打”无法换算为法定单位“个”，请核对归类档案的法定单位';
    const translatedBlocker=translateCustomsBlocker(blocker,'en-US');
    expect(translatedBlocker).toContain('大米"米"');
    expect(translatedBlocker).toContain('transaction unit "dz"');
    expect(translatedBlocker).toContain('statutory unit "pcs"');

    // adjustItemSpec translates field labels with uiUnit in en-US
    const spec=adjustItemSpec(f.customs[0],f.customs[0].items![0],store.run);
    expect(spec.fields.find(x=>x.key==='legalQty')?.label).toBe('Statutory quantity (pcs)');
    expect(spec.fields.find(x=>x.key==='secondQty')?.label).toBe('Secondary quantity (pcs)');
    const emptyUnitSpec=adjustItemSpec(f.customs[0],{...f.customs[0].items![0],legalUnit:'',secondUnit:''},store.run);
    expect(emptyUnitSpec.fields.find(x=>x.key==='legalQty')?.label).toBe('Statutory qty');
  }finally{
    act(()=>setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }

  // zh-CN empty unit does not leave a trailing space
  render('cus-en-s','declarations');
  const zhDetail=host.querySelector('[data-customs-detail="cus-en-s"]') as HTMLElement;
  const zhPackingTable=getByRole(zhDetail,'table',{name:'CUS-EN 装箱核对'});
  const zhRows=[...zhPackingTable.querySelectorAll('.mist-tr')];
  expect(zhRows[1].textContent).toContain('5 / 0');
  expect(zhRows[1].textContent?.endsWith(' ')).toBe(false);
});

it('W122 S1: scopes taxMasked preview hiding to each declaration rather than globally masking unrelated claims and CSV exports', async () => {
  const st = store.state!;
  st.orders.push(
    { id: 'ord-open', code: 'ORD-OPEN', customerId: 'c1', customer: 'Alpha', type: 'garment', currency: 'USD' } as any,
    { id: 'ord-mask', code: 'ORD-MASK', customerId: 'c2', customer: 'Beta', type: 'garment', currency: 'USD' } as any,
  );
  st.fulfillment.purchases.push(
    { id: 'po-open', code: 'PO-OPEN', orderId: 'ord-open', lineId: 'l-open', quantity: 100, supplier: 'Mill A', status: 'confirmed' } as any,
    { id: 'po-mask', code: 'PO-MASK', orderId: 'ord-mask', lineId: 'l-mask', quantity: 100, supplier: 'Mill B', status: 'confirmed' } as any,
  );
  st.files.push(
    { id: 'file-open', name: 'inv-open.pdf', mime: 'application/pdf', size: 100 } as any,
    { id: 'file-mask', name: 'inv-mask.pdf', mime: 'application/pdf', size: 100 } as any,
  );
  st.fulfillment.shipments.push(
    shipment('open', { state: 'departed', departedAt: '2026-10-14T08:00:00Z', lines: [{ orderId: 'ord-open', lineId: 'l-open', quantity: 100, factoryConfirmedAt: '2026-10-10' }] }),
    shipment('mask', { state: 'departed', departedAt: '2026-10-14T08:00:00Z', lines: [{ orderId: 'ord-mask', lineId: 'l-mask', quantity: 100, factoryConfirmedAt: '2026-10-10' }] }),
  );
  st.fulfillment.customs.push(
    customs('open', 'cleared', { declarationNo: 'DEC-OPEN', hsCode: '6202130000' }),
    customs('mask', 'cleared', { declarationNo: 'DEC-MASK', hsCode: '6202130000' }),
  );
  st.exportRebate = {
    rates: [{ id: 'rate-1', code: 'RR-1', hsCode: '6202.13', rate: '13', effectiveFrom: '2020-03-20', basis: '公告', createdAt: '2026-10-01T00:00:00Z', actor: '财务' } as any],
    claims: [],
  };
  (st as any).payables = {
    bills: [
      {
        id: 'bill-open', code: 'AP-OPEN', supplierId: 'sup-a', supplier: 'Mill A', state: 'open', invoiceType: 'vat-special', invoiceNo: 'FP-OPEN',
        invoiceDate: '2026-10-10', due: '2026-11-10', dueBasis: '', terms: [], currency: 'CNY', amount: 11300, taxAmount: 1300, taxRate: '13%',
        fileIds: ['file-open'], note: '', registeredAt: '2026-10-10T00:00:00Z', registeredBy: '财务',
        lines: [{ purchaseId: 'po-open', amount: 11300 }],
      },
      {
        id: 'bill-mask', code: 'AP-MASK', supplierId: 'sup-b', supplier: 'Mill B', state: 'open', invoiceType: 'vat-special', invoiceNo: 'FP-MASK',
        invoiceDate: '2026-10-10', due: '2026-11-10', dueBasis: '', terms: [], currency: 'CNY', amount: 11300, taxAmount: 0, taxRate: '', taxMasked: true,
        fileIds: ['file-mask'], note: '', registeredAt: '2026-10-10T00:00:00Z', registeredBy: '财务',
        lines: [{ purchaseId: 'po-mask', amount: 11300 }],
      },
    ],
  };

  render(undefined, 'rebate');
  const table = getByRole(host, 'table', { name: '退税资料核对' });
  const rows = [...table.querySelectorAll('.mist-tr')];
  const openRow = rows.find(r => r.textContent?.includes('DEC-OPEN'))!;
  const maskRow = rows.find(r => r.textContent?.includes('DEC-MASK'))!;
  expect(openRow.textContent).toContain('预计 1,300.00 CNY');
  expect(openRow.textContent).not.toContain('已隐藏');
  expect(maskRow.textContent).toContain('预计 已隐藏');

  let capturedBlob: Blob | null = null;
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  URL.createObjectURL = vi.fn((blob: Blob) => { capturedBlob = blob; return 'blob:test'; });
  URL.revokeObjectURL = vi.fn();
  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const listener = (e: Event) => { e.preventDefault(); (e as CustomEvent).detail.run(); };
  document.addEventListener(GENERATED_EXPORT_EVENT, listener);
  try {
    await click(getByRole(host, 'button', { name: '导出' }));
    const csv = await new Promise<string>((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => reject(fr.error);
      fr.readAsText(capturedBlob!);
    });
    const csvLines = csv.split('\r\n');
    const openCsv = csvLines.find(l => l.includes('DEC-OPEN'))!;
    const maskCsv = csvLines.find(l => l.includes('DEC-MASK'))!;
    expect(openCsv).toContain('"预计 1,300.00 CNY"');
    expect(openCsv).not.toContain('"已隐藏"');
    expect(maskCsv).toContain('"已隐藏"');
  } finally {
    document.removeEventListener(GENERATED_EXPORT_EVENT, listener);
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    clickSpy.mockRestore();
  }
});

it('W122 S6: closes detail drawer and clears open dialog when switching business domain', async () => {
  const f = store.state!.fulfillment;
  f.shipments.push(shipment('g1', { domain: 'garment' }), shipment('f1', { domain: 'fabric' }));
  f.customs.push(customs('g1', 'draft'), customs('f1', 'draft'));
  render('cus-g1', 'declarations');
  expect(host.querySelector('[data-customs-detail="cus-g1"]')).toBeTruthy();

  await click(getByRole(host, 'button', { name: '编辑报关资料' }));
  expect(getByRole(document.body, 'dialog', { name: '编辑报关资料' })).toBeTruthy();

  // Switch domain via Segmented control
  go.mockClear();
  await click(getByRole(host, 'button', { name: /面料业务/ }));
  expect(queryByRole(document.body, 'dialog', { name: '编辑报关资料' })).toBeNull();
  expect(host.querySelector('[data-customs-detail="cus-g1"]')).toBeNull();
  expect(document.body.querySelector('.mist-drawer[data-open="true"]')).toBeNull();
  expect(go).toHaveBeenCalledWith('customs', undefined, expect.anything(), { keepScroll: true });
});

it('W122 RT S1: excludes held, void, foreign-currency, missing-file, and fully-claimed non-split masked bills, while masking mixed same-declaration bills', async () => {
  const st = store.state!;
  st.orders.push(
    { id: 'ord-clean', code: 'ORD-CLEAN', customerId: 'c1', customer: 'Alpha', type: 'garment', currency: 'USD' } as any,
    { id: 'ord-mix', code: 'ORD-MIX', customerId: 'c2', customer: 'Beta', type: 'garment', currency: 'USD' } as any,
  );
  st.fulfillment.purchases.push(
    { id: 'po-clean', code: 'PO-CLEAN', orderId: 'ord-clean', lineId: 'l-clean', quantity: 100 } as any,
    { id: 'po-mix', code: 'PO-MIX', orderId: 'ord-mix', lineId: 'l-mix', quantity: 100 } as any,
  );
  st.files.push({ id: 'file-ok', name: 'ok.pdf', mime: 'application/pdf', size: 100 } as any);
  st.fulfillment.shipments.push(
    shipment('clean', { state: 'departed', departedAt: '2026-10-14T08:00:00Z', lines: [{ orderId: 'ord-clean', lineId: 'l-clean', quantity: 100, factoryConfirmedAt: '2026-10-10' }] }),
    shipment('mix', { state: 'departed', departedAt: '2026-10-14T08:00:00Z', lines: [{ orderId: 'ord-mix', lineId: 'l-mix', quantity: 100, factoryConfirmedAt: '2026-10-10' }] }),
  );
  st.fulfillment.customs.push(
    customs('clean', 'cleared', { declarationNo: 'DEC-CLEAN', hsCode: '6202130000' }),
    customs('mix', 'cleared', { declarationNo: 'DEC-MIX', hsCode: '6202130000' }),
  );
  const mk = (id: string, po: string, patch: Record<string, unknown> = {}) => ({
    id, code: id.toUpperCase(), supplierId: 'sup', supplier: 'Mill', state: 'open', invoiceType: 'vat-special',
    invoiceNo: `FP-${id}`, invoiceDate: '2026-10-10', due: '2026-11-10', dueBasis: '', terms: [],
    currency: 'CNY', amount: 11300, taxAmount: 0, taxRate: '', taxMasked: true, fileIds: ['file-ok'],
    note: '', registeredAt: '2026-10-10T00:00:00Z', registeredBy: '财务',
    lines: [{ purchaseId: po, amount: 11300 }], ...patch,
  }) as any;
  st.exportRebate = {
    rates: [{ id: 'rate-1', code: 'RR-1', hsCode: '6202.13', rate: '13', effectiveFrom: '2020-03-20', basis: '公告', createdAt: '2026-10-01T00:00:00Z', actor: '财务' } as any],
    claims: [{ id: 'cl-full', customsId: 'cus-other', state: 'filed', lines: [{ billId: 'b-full', isSplit: false }] } as any],
  };
  (st as any).payables = {
    bills: [
      mk('b-clean-ok', 'po-clean', { taxMasked: false, taxAmount: 1300, taxRate: '13%' }),
      mk('b-held', 'po-clean', { lines: [{ purchaseId: 'po-clean', amount: 11300, awaitingSettlement: true }] }),
      mk('b-void', 'po-clean', { state: 'void' }),
      mk('b-usd', 'po-clean', { currency: 'USD' }),
      mk('b-nofile', 'po-clean', { fileIds: ['missing'] }),
      mk('b-full', 'po-clean'),
      mk('b-mix-ok', 'po-mix', { taxMasked: false, taxAmount: 1300, taxRate: '13%' }),
      mk('b-mix-mask', 'po-mix'),
    ],
  };

  render(undefined, 'rebate');
  const table = getByRole(host, 'table', { name: '退税资料核对' });
  const rows = [...table.querySelectorAll('.mist-tr')];
  const cleanRow = rows.find(r => r.textContent?.includes('DEC-CLEAN'))!;
  const mixRow = rows.find(r => r.textContent?.includes('DEC-MIX'))!;
  expect(cleanRow.textContent).toContain('预计 1,300.00 CNY');
  expect(cleanRow.textContent).not.toContain('已隐藏');
  expect(mixRow.textContent).toContain('预计 已隐藏');
});

it('W122 S7: rejects classification edit and void when the source record changed concurrently', async () => {
  const st = store.state!;
  (st.fulfillment as any).customsClassifications = [
    {
      id: 'cls-1', code: 'HSC-001', family: 'garment', hsCode: '6203429000',
      declaredName: '长裤', styles: ['ST-1'], brandType: '0', preference: '0',
      elements: ['机织', '长裤', '男式', '棉100%', '无品牌', 'ST-1'],
      legalUnit: '件', secondUnit: '千克', note: '', actor: 'ops',
      createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
    },
    {
      id: 'cls-2', code: 'HSC-002', family: 'garment', hsCode: '6205200090',
      declaredName: '衬衫', styles: ['ST-2'], brandType: '0', preference: '0',
      elements: ['机织', '衬衫', '男式', '棉100%', '无品牌', 'ST-2'],
      legalUnit: '件', secondUnit: '千克', note: '', actor: 'ops',
      createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
    },
  ];
  render(undefined, 'hs');

  // 1) Concurrent edit blocks save
  await click(getByRole(host, 'button', { name: '修改 HSC-001' }));
  const editDialog = getByRole(document.body, 'dialog', { name: '修改商品归类 HSC-001' });
  const nextEditState = structuredClone(st);
  (nextEditState.fulfillment as any).customsClassifications[0].declaredName = '他人已改品名';
  (nextEditState.fulfillment as any).customsClassifications[0].updatedAt = '2026-10-02T00:00:00Z';
  store.state = nextEditState;
  render(undefined, 'hs');
  await click(getByRole(editDialog, 'button', { name: '保存修改' }));
  expect(store.run).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('商品归类已更新，请重新打开后核对');
  await click(getByRole(editDialog, 'button', { name: '取消' }));

  // 2) Concurrent void blocks void
  store.state = structuredClone(nextEditState);
  render(undefined, 'hs');
  await click(getByRole(host, 'button', { name: '作废此条 HSC-001' }));
  const voidDialog = getByRole(document.body, 'dialog', { name: '作废商品归类 HSC-001' });
  typeInto(getByRole(voidDialog, 'textbox', { name: '作废原因' }) as HTMLTextAreaElement, '重复归类');
  const voidedState = structuredClone(store.state);
  (voidedState.fulfillment as any).customsClassifications[0].voided = { at: '2026-10-02T01:00:00Z', actor: '他人', reason: '已作废' };
  store.state = voidedState;
  render(undefined, 'hs');
  await click(getByRole(voidDialog, 'button', { name: '作废此条' }));
  expect(store.run).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('商品归类已更新，请重新打开后核对');
  await click(getByRole(voidDialog, 'button', { name: '取消' }));

  // 3) Unrelated classification update still allows saving HSC-002
  store.run.mockResolvedValueOnce({ id: 'cls-2' });
  await click(getByRole(host, 'button', { name: '修改 HSC-002' }));
  const okDialog = getByRole(document.body, 'dialog', { name: '修改商品归类 HSC-002' });
  const unrelatedState = structuredClone(store.state);
  (unrelatedState.fulfillment as any).customsClassifications[0].note = '无关备注';
  store.state = unrelatedState;
  render(undefined, 'hs');
  await click(getByRole(okDialog, 'button', { name: '保存修改' }));
  expect(store.run).toHaveBeenCalledTimes(1);
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({
    type: 'fulfillment.customs.classify.save',
    payload: expect.objectContaining({ id: 'cls-2' }),
  }), expect.anything());
});

it('W124: localizes legal and secondary unit dropdowns dynamically in classification dialog while keeping raw values', async () => {
  await act(async () => { await ensureEnglishCatalogue(); setInterfaceLanguage('en-US'); });
  try {
    render(undefined, 'hs');
    await click(getAllByRole(host, 'button', { name: 'Create new classification' })[0]);
    const dialog = getByRole(document.body, 'dialog');
    for (const label of ['Primary statutory unit', 'Secondary statutory unit']) {
      const sel = getByRole(dialog, 'combobox', { name: label }) as HTMLSelectElement;
      const opts = [...sel.options].filter(o => o.value);
      expect(opts.find(o => o.value === '个')?.textContent, label).toBe('pcs');
      for (const opt of opts) {
        expect(opt.textContent?.trim().length, `${label}:${opt.value}`).toBeGreaterThan(0);
        expect(/[\u4e00-\u9fff]/.test(opt.textContent || ''), `${label}:${opt.value} -> ${opt.textContent}`).toBe(false);
      }
    }
    await act(async () => { setInterfaceLanguage('zh-CN'); });
    for (const label of ['法定第一单位', '法定第二单位']) {
      const sel = getByRole(dialog, 'combobox', { name: label }) as HTMLSelectElement;
      expect([...sel.options].find(o => o.value === '个')?.textContent, label).toBe('个');
    }
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W139: captures opened expectedRevision for rebate, lc, and hs dialogs, preserves on failure, supports 0 boundary, and resets state on user/session switch', async () => {
  const prevUser = session.userId;
  const prevSession = session.sessionKey;
  try {
    // 1) rebate rate save captures revision 0 across background bump, retains old revision on failure
    store.workspace = { id: 'workspace', revision: 0 };
    render(undefined, 'rebate');
    await click(getByRole(host, 'button', { name: '登记退税率' }));
    const rateDlg = getByRole(document.body, 'dialog', { name: '登记退税率版本' });
    typeInto(getByRole(rateDlg, 'textbox', { name: 'HS 编码' }) as HTMLInputElement, '62029300');
    typeInto(getByRole(rateDlg, 'textbox', { name: /依据/ }) as HTMLInputElement, '2026年第1号');
    store.workspace = { id: 'workspace', revision: 5 };
    render(undefined, 'rebate');
    store.run.mockRejectedValueOnce(new Error('版本冲突'));
    await click(getByRole(rateDlg, 'button', { name: '登记' }));
    expect(store.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'rebate.rate.save', payload: expect.objectContaining({ hsCode: '62029300' }) }),
      { expectedRevision: 0 },
    );
    expect(queryByRole(document.body, 'dialog', { name: '登记退税率版本' })).toBeTruthy();
    store.run.mockResolvedValueOnce({ result: {} });
    await click(getByRole(rateDlg, 'button', { name: '登记' }));
    expect(store.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'rebate.rate.save', payload: expect.objectContaining({ hsCode: '62029300' }) }),
      { expectedRevision: 0 },
    );
    expect(queryByRole(document.body, 'dialog', { name: '登记退税率版本' })).toBeNull();

    // 2) hs classification void captures opened revision across background bump (even though liveRef updates run)
    (store.state!.fulfillment as any).customsClassifications = [{
      id: 'cls-lock', code: 'HSC-LOCK', family: 'garment', hsCode: '6202930000', declaredName: '女大衣', styles: ['COAT-1'], brandType: '0', preference: '0', elements: ['机织', '大衣', '女式', '100%涤纶', '无品牌'], legalUnit: '件', secondUnit: '千克', note: '', createdAt: '2026-10-01T00:00:00Z', actor: '单证',
    }];
    store.workspace = { id: 'workspace', revision: 3 };
    render(undefined, 'hs');
    await click(getByRole(host, 'button', { name: '作废此条 HSC-LOCK' }));
    const hsDlg = getByRole(document.body, 'dialog', { name: '作废商品归类 HSC-LOCK' });
    typeInto(getByRole(hsDlg, 'textbox', { name: '作废原因' }) as HTMLTextAreaElement, '重复');
    store.workspace = { id: 'workspace', revision: 9 };
    render(undefined, 'hs');
    await click(getByRole(hsDlg, 'button', { name: '作废此条' }));
    expect(store.run).toHaveBeenLastCalledWith(
      { type: 'fulfillment.customs.classify.void', payload: { id: 'cls-lock', reason: '重复' } },
      { expectedRevision: 3 },
    );

    // 3) lc cancel captures opened revision across background bump
    store.state!.orders[0].governance = { status: 'approved', contract: { paymentMethod: 'LC' } } as any;
    store.state!.letterOfCredits = [{
      id: 'lc-lock', code: 'LC-LOCK', lcNo: 'LC-LOCK', customerId: 'c', customer: 'Cedar', orderIds: ['o'], issuingBank: 'HSBC', advisingBank: 'BOC', confirmed: false, availableBy: 'sight', usanceDays: 0, currency: 'USD', amount: 100, tolerancePct: 0, issueDate: '2026-09-01', latestShipmentDate: '2099-01-31', expiryDate: '2099-02-21', expiryPlace: '上海', presentationDays: 21, partialShipment: true, transhipment: false, documentsRequired: 'CI', note: '', fileIds: [], amendments: [], presentations: [], createdAt: '2026-09-02T01:00:00Z', actor: '单证',
    }];
    store.workspace = { id: 'workspace', revision: 4 };
    render(undefined, 'lc');
    const lcRow = getByRole(getByRole(host, 'table', { name: '信用证台账' }), 'row', { name: /LC-LOCK/ });
    await click(lcRow);
    await click(getByRole(host, 'button', { name: '注销信用证' }));
    const lcDlg = getByRole(document.body, 'dialog', { name: '注销信用证' });
    typeInto(getByRole(lcDlg, 'textbox', { name: '注销原因' }) as HTMLTextAreaElement, '取消订单');
    store.workspace = { id: 'workspace', revision: 11 };
    render(undefined, 'lc');
    await click(getByRole(lcDlg, 'button', { name: '注销' }));
    expect(store.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'lc.cancel', payload: expect.objectContaining({ id: 'lc-lock', reason: '取消订单' }) }),
      { expectedRevision: 4 },
    );

    // 4) switching userId / sessionKey with the SAME workspace.id resets dialog, filters and tab
    store.workspace = { id: 'workspace', revision: 6 };
    render(undefined, 'rebate');
    await click(getByRole(host, 'button', { name: '登记退税率' }));
    expect(queryByRole(document.body, 'dialog', { name: '登记退税率版本' })).toBeTruthy();
    session.userId = 'other-user';
    session.sessionKey = 's-2';
    render(undefined, undefined);
    expect(queryByRole(document.body, 'dialog', { name: '登记退税率版本' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '登记退税率' })).toBeNull();

    // 5) legacy mock without revision stays compatible for rebate rate dialog
    store.workspace = { id: 'workspace' } as any;
    render(undefined, 'rebate');
    await click(getByRole(host, 'button', { name: '登记退税率' }));
    const legRateDlg = getByRole(document.body, 'dialog', { name: '登记退税率版本' });
    typeInto(getByRole(legRateDlg, 'textbox', { name: 'HS 编码' }) as HTMLInputElement, '62029400');
    typeInto(getByRole(legRateDlg, 'textbox', { name: /依据/ }) as HTMLInputElement, '旧mock');
    await click(getByRole(legRateDlg, 'button', { name: '登记' }));
    expect(store.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'rebate.rate.save', payload: expect.objectContaining({ hsCode: '62029400' }) }),
    );

    // 6) openLcLinkDialog (lc.receipt.link) captures opened revision across background bump and keeps it on failure
    store.state!.letterOfCredits = [{
      id: 'lc-link-lock', code: 'LC-LINK-LOCK', lcNo: 'LC-LINK-LOCK', customerId: 'c', customer: 'Cedar', orderIds: ['o'],
      issuingBank: 'HSBC', advisingBank: 'BOC', confirmed: false, availableBy: 'sight', usanceDays: 0,
      currency: 'USD', amount: 100, tolerancePct: 0, issueDate: '2026-09-01', latestShipmentDate: '2099-01-31',
      expiryDate: '2099-02-21', expiryPlace: '上海', presentationDays: 21, partialShipment: true, transhipment: false,
      documentsRequired: 'CI', note: '', fileIds: [], amendments: [],
      presentations: [{
        id: 'p-link-1', no: 1, shipmentId: 's', shipmentCode: 'S-1', shipmentDate: '2026-10-10',
        presentedAt: '2026-10-12', deadline: '2026-10-31', amount: 100, honouredAmount: 100, documents: 'CI',
        autoDiscrepancies: [], discrepancies: '', result: 'honoured', history: [], createdAt: '2026-10-12T01:00:00Z', actor: '单证',
      }],
      createdAt: '2026-09-02T01:00:00Z', actor: '单证',
    }];
    store.state!.receipts.push({
      id: 'rc-link-lock', code: 'RC-LINK-LOCK', date: '2026-10-15', payer: 'Cedar', currency: 'USD',
      amount: 100, remaining: 100, ref: 'REF-LINK', note: '',
    } as any);
    store.workspace = { id: 'workspace', revision: 7 };
    render(undefined, 'lc');
    await click(getByRole(getByRole(host, 'table', { name: '信用证台账' }), 'row', { name: /LC-LINK-LOCK/ }));
    const lcDetail = host.querySelector('[data-lc-detail="lc-link-lock"]') as HTMLElement;
    await click(getByRole(lcDetail, 'button', { name: '关联到账' }));
    const lcLinkDlg = getByRole(document.body, 'dialog', { name: /关联到账/ });
    choose(getByRole(lcLinkDlg, 'combobox', { name: '到账流水' }) as HTMLSelectElement, 'rc-link-lock');
    store.workspace = { id: 'workspace', revision: 15 };
    render(undefined, 'lc');
    store.run.mockRejectedValueOnce(new Error('版本冲突'));
    await click(getByRole(lcLinkDlg, 'button', { name: '关联' }));
    expect(store.run).toHaveBeenLastCalledWith(
      { type: 'lc.receipt.link', payload: { id: 'lc-link-lock', presentationId: 'p-link-1', receiptId: 'rc-link-lock' } },
      { expectedRevision: 7 },
    );
    expect(queryByRole(document.body, 'dialog', { name: /关联到账/ })).toBeTruthy();
    store.run.mockResolvedValueOnce({ result: {} });
    await click(getByRole(lcLinkDlg, 'button', { name: '关联' }));
    expect(store.run).toHaveBeenLastCalledWith(
      { type: 'lc.receipt.link', payload: { id: 'lc-link-lock', presentationId: 'p-link-1', receiptId: 'rc-link-lock' } },
      { expectedRevision: 7 },
    );
    expect(queryByRole(document.body, 'dialog', { name: /关联到账/ })).toBeNull();
  } finally {
    session.userId = prevUser;
    session.sessionKey = prevSession;
  }
});

it('W159: shows concise rebate empty state with action to switch to declarations', async () => {
  render(undefined, 'rebate');
  const rebateTable = getByRole(host, 'table', { name: '退税资料核对' });
  expect(rebateTable.textContent).toContain('还没有可核对的退税资料');
  expect(rebateTable.textContent).toContain('报关单已申报或放行后，在此核对收汇、专票并登记退税。');
  await click(getByRole(rebateTable, 'button', { name: '查看报关单' }));
  expect(getByRole(host, 'table', { name: '报关列表' })).toBeTruthy();
});

it('W178: suppresses duplicate presentedError, guards async dialog submit across A->B->A, and preserves dynamic header text in en-US', async () => {
  // 1) error === presentedError suppresses FailureNotice
  const prevError = store.error;
  store.error = '重复错误';
  try {
    act(() => root.render(
      <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'customs' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
        <MistPresentedErrorContext.Provider value="重复错误"><CustomsPage /></MistPresentedErrorContext.Provider>
      </Nav.Provider></ToastProvider></MistRoot>,
    ));
    expect(host.textContent).not.toContain('重复错误');
    act(() => root.render(
      <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'customs' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
        <MistPresentedErrorContext.Provider value="其他错误"><CustomsPage /></MistPresentedErrorContext.Provider>
      </Nav.Provider></ToastProvider></MistRoot>,
    ));
    expect(host.textContent).toContain('重复错误');
  } finally {
    store.error = prevError;
  }

  // 2) activeDialogRevisionRef & scopeEpochRef reject stale dialog submit across A->B->A
  store.state!.fulfillment.shipments.push(shipment('w178-s', { customer: '确认关闭' }));
  store.state!.fulfillment.customs.push(customs('w178-s', 'draft'));
  store.workspace = { id: 'ws-a', revision: 4 };
  render(undefined, 'rebate');
  await click(getByRole(host, 'button', { name: '登记退税率' }));
  expect(queryByRole(document.body, 'dialog', { name: '登记退税率版本' })).toBeTruthy();
  store.workspace = { id: 'ws-b', revision: 1 };
  render(undefined, 'rebate');
  store.workspace = { id: 'ws-a', revision: 4 };
  render(undefined, 'rebate');
  expect(queryByRole(document.body, 'dialog', { name: '登记退税率版本' })).toBeNull();

  // 3) en-US: dynamic customer in PageHeader description stays verbatim
  await ensureEnglishCatalogue();
  setInterfaceLanguage('en-US');
  try {
    act(() => root.render(
      <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'customs', section: 'w178-s' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
        <CustomsPage />
      </Nav.Provider></ToastProvider></MistRoot>,
    ));
    const header = host.querySelector('.mist-page-head') as HTMLElement;
    expect(header.textContent).toContain('W178-S · 确认关闭');
    expect(header.textContent).not.toContain('Confirm close');
  } finally {
    setInterfaceLanguage('zh-CN');
  }
});

it('W178 RT: supports React.StrictMode mount+submit, out-of-order and same-revision overlapping revision stack, and stale A->B->A scopedRunner rejection', async () => {
  // 1) Token stack: different revisions finishing out of order + same revision overlapping + clear
  const stack = createDialogRevisionStack();
  expect(stack.top()).toBeUndefined();
  const t4 = stack.push(4);
  const t9 = stack.push(9);
  expect(stack.top()).toBe(9);
  stack.remove(t4);
  expect(stack.top()).toBe(9);
  stack.remove(t9);
  expect(stack.top()).toBeUndefined();

  const sameA = stack.push(7);
  const sameB = stack.push(7);
  expect(stack.top()).toBe(7);
  stack.remove(sameA);
  expect(stack.top()).toBe(7);
  stack.remove(sameB);
  expect(stack.top()).toBeUndefined();

  stack.push(12);
  stack.clear();
  expect(stack.top()).toBeUndefined();

  // 2) React.StrictMode real mount + submit (unmount/remount simulation must NOT break scopedRunner epoch)
  store.state!.fulfillment.shipments.push(shipment('w178-strict'));
  store.state!.fulfillment.packing.push(pack('w178-strict', 10));
  store.state!.fulfillment.customs.push(customs('w178-strict', 'draft'));
  store.workspace = { id: 'ws-strict', revision: 6 };
  store.run.mockReset();
  store.run.mockResolvedValueOnce({ result: {} });
  act(() => root.unmount());
  root = createRoot(host);
  act(() => root.render(
    <React.StrictMode>
      <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'customs', id: 'cus-w178-strict' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
        <CustomsPage />
      </Nav.Provider></ToastProvider></MistRoot>
    </React.StrictMode>,
  ));
  await click(getByRole(host, 'button', { name: '编辑报关资料' }));
  const dlg = getByRole(document.body, 'dialog');
  typeInto(getByRole(dlg, 'textbox', { name: '报关行' }) as HTMLInputElement, '新报关行');
  await click(getByRole(dlg, 'button', { name: '保存' }));
  expect(store.run).toHaveBeenCalledTimes(1);
  expect(store.run).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'fulfillment.customs.save' }),
    { expectedRevision: 6 },
  );

  // 3) Stale scopedRunner / dialog submit across A->B->A rejects without invoking store.run
  store.run.mockReset();
  store.workspace = { id: 'ws-stale-a', revision: 3 };
  act(() => root.unmount());
  root = createRoot(host);
  render(undefined, 'rebate');
  await click(getByRole(host, 'button', { name: '登记退税率' }));
  const staleDlg = getByRole(document.body, 'dialog', { name: '登记退税率版本' });
  typeInto(getByRole(staleDlg, 'textbox', { name: 'HS 编码' }) as HTMLInputElement, '62029400');
  typeInto(getByRole(staleDlg, 'textbox', { name: /依据/ }) as HTMLInputElement, '旧作用域');
  const staleSubmitBtn = getByRole(staleDlg, 'button', { name: '登记' });
  // Switch A -> B -> A while keeping a reference to the old submit button handler
  const reactPropsKey = Object.keys(staleSubmitBtn).find(k => k.startsWith('__reactProps$'));
  const staleClick = reactPropsKey ? (staleSubmitBtn as unknown as Record<string, { onClick?: () => unknown }>)[reactPropsKey]?.onClick : undefined;
  store.workspace = { id: 'ws-stale-b', revision: 1 };
  render(undefined, 'rebate');
  store.workspace = { id: 'ws-stale-a', revision: 3 };
  render(undefined, 'rebate');
  expect(queryByRole(document.body, 'dialog', { name: '登记退税率版本' })).toBeNull();
  if (staleClick) {
    await act(async () => { await staleClick(); });
  }
  expect(store.run).not.toHaveBeenCalled();
});

it('W5-C: prompts empty state jump to shipments when no shipments exist, and offers 前往出运办理离港 on cleared non-departed customs', async () => {
  const st = store.state!;
  st.fulfillment.shipments = [];
  st.fulfillment.customs = [];
  render();
  expect(host.textContent).toContain('需先有已建出运批次');
  go.mockClear();
  await click(getByRole(host, 'button', { name: '前往货运管理' }));
  expect(go).toHaveBeenCalledWith('shipments');

  // Cleared customs whose shipment is not departed yet -> primary 前往出运办理离港 button
  st.fulfillment.shipments.push(shipment('s-cleared-ready', { state: 'ready' }));
  st.fulfillment.customs.push(customs('s-cleared-ready', 'cleared'));
  store.state = { ...st };
  render('cus-s-cleared-ready');
  go.mockClear();
  const detail = host.querySelector('[data-customs-detail="cus-s-cleared-ready"]') as HTMLElement;
  const departBtn = getByRole(detail, 'button', { name: '前往出运办理离港' });
  await click(departBtn);
  expect(go).toHaveBeenCalledWith('shipments', 's-cleared-ready');

  // Once departed -> button disappears
  st.fulfillment.shipments[0].state = 'departed';
  store.state = { ...st };
  render('cus-s-cleared-ready');
  expect(queryByRole(host, 'button', { name: '前往出运办理离港' })).toBeNull();
});
