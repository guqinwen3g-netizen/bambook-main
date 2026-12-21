// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {fireEvent,getAllByRole,getByRole,queryByRole,getByLabelText,queryByLabelText} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../../services/interfaceLanguage';
import {createMistState,type MistState} from '../../../../../server/src/shared/mistWorkspace';
import type {FulfillmentShipment,FulfillmentDocument} from '../../../../../server/src/shared/mistFulfillment';
import {Nav} from '../../nav';
import {MistPresentedErrorContext} from '../../runtime/errorPresentation';
const store=vi.hoisted(()=>({state:null as MistState|null,workspace:{id:'workspace',revision:1},loading:false,error:'',saving:false,pending:null,run:vi.fn(),refresh:vi.fn(),uploadFile:vi.fn(),downloadFile:vi.fn(),readFile:vi.fn()}));
const session=vi.hoisted(()=>({denied:new Set<string>()}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>store}));
vi.mock('../../runtime/auth', () => { const useMistSession = ()=>({user:{id:'ops',displayName:'后勤'},sessionKey:'s',hasPermission:(p:string)=>!session.denied.has(p),canAccessView:(view:string)=>view!=='system-settings'||!session.denied.has('settings:system:read')}); return { useMistSession, useOptionalMistSession: useMistSession }; });
import {fixture as fulfillmentFixture} from '../../../../../server/src/mist/__tests__/professionalFulfillment';
import {prepareGeneratedSnapshot} from '../../../../../server/src/shared/mistDocumentGeneration';
import {generatedDocFingerprint} from '../../../../../server/src/shared/mistGeneratedDocument';
import {DocumentCenterPage,issueBlocker} from './DocumentCenterPage';
import {GENERATED_EXPORT_EVENT,type GeneratedExportRequest} from '../../runtime/exportRequests';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLElement,root:Root;let presentedError:string|undefined;const go=vi.fn();
function render(id?:string,section?:string){act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'document-center',id,section},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><MistPresentedErrorContext.Provider value={presentedError}><DocumentCenterPage/></MistPresentedErrorContext.Provider></Nav.Provider></ToastProvider></MistRoot>));}
async function click(node:HTMLElement){await act(async()=>node.click());}
function typeInto(input:HTMLInputElement|HTMLTextAreaElement,value:string){act(()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});}
const shipment=(id:string,patch:Partial<FulfillmentShipment>={}):FulfillmentShipment=>({id,code:id.toUpperCase(),customerId:'c',customer:'Cedar',domain:'garment',consignee:'Cedar DC',mode:'sea',portOfLoading:'上海',portOfDischarge:'Felixstowe',incoterm:'FOB',plannedDate:'2099-01-01',booking:'',lines:[{orderId:'o',lineId:'l',productionId:'p',quantity:10,factoryConfirmedAt:'2026-10-09'}],note:'',fileIds:[],state:'preparing',requestedBy:'业务',requesterId:'biz',createdAt:'2026-10-08T08:00:00Z',...patch});
const doc=(id:string,type:FulfillmentDocument['type'],patch:Partial<FulfillmentDocument>={}):FulfillmentDocument=>({id,shipmentId:'s',orderId:type==='CI'?'o':'',type,number:type+'-'+id,version:1,title:type+' 标题',dueDate:type==='CI'?'2026-11-01':'',content:'正文',fileIds:['file'],status:'draft',createdAt:'2026-10-10T08:00:00Z',actor:'后勤',...patch});
const pack=(quantity:number)=>({id:'pk'+quantity,shipmentId:'s',lineId:'l',productionId:'p',carton:'1',quantity,netWeight:9,grossWeight:10,volume:0.1,note:''});
beforeEach(()=>{store.workspace={id:'workspace',revision:1};presentedError=undefined;store.error='';session.denied=new Set();const s=createMistState({id:()=>crypto.randomUUID(),now:'2026-10-13T10:00:00Z',actorName:'后勤'},'empty');
  s.orders.push({id:'o',code:'SO-1',type:'garment',customerId:'c',customer:'Cedar',currency:'USD'} as any);s.orderLines.push({id:'l',orderId:'o',name:'大衣',style:'COAT-1',img:'coat',qty:10,unit:'件',price:10,made:10,qc:10} as any);
  s.fulfillment.shipments.push(shipment('s'));
  store.state=s;store.run.mockReset();store.run.mockResolvedValue({result:{}});go.mockReset();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});

it.each([true,false])('keeps unread documents and letterhead distinct from empty data (loading %s)',async loading=>{
 store.state=null;store.loading=loading;store.error=loading?'':'本次读取失败';
 try{
  render();
  expect(host.textContent).toContain(loading?'正在读取单据':'单据资料未读取');
  expect(host.textContent).not.toContain('还没有成衣出运单据');
  expect(queryByRole(host,'table',{name:'单据列表'})).toBeNull();
  expect(queryByRole(host,'button',{name:/当前单据/})).toBeNull();
  expect((getByRole(host,'button',{name:'生成单据',exact:true}) as HTMLButtonElement).disabled).toBe(true);
  await click(getByRole(host,'tab',{name:'公司抬头',exact:true}));
  expect(host.textContent).not.toContain('尚未填写公司抬头');
 }finally{store.loading=false;}
});

it('packages only distinct originals from effective documents in the current full shipment scope',async()=>{
 const state=store.state!;
 state.fulfillment.shipments.push(shipment('other'));
 state.fulfillment.documents.push(
  doc('a','CI',{status:'issued',fileIds:['a','shared']}),
  doc('b','PL',{status:'issued',fileIds:['b','shared']}),
  doc('old','CI',{status:'void',fileIds:['old']}),
  doc('draft','CD',{fileIds:['draft']}),
  doc('outside','CI',{shipmentId:'other',status:'issued',fileIds:['outside']}),
 );
 let request:GeneratedExportRequest|undefined;
 const listen=(event:Event)=>{event.preventDefault();request=(event as CustomEvent<GeneratedExportRequest>).detail;};
 document.addEventListener(GENERATED_EXPORT_EVENT,listen);
 try{
  render(undefined,'s');
  await click(getByRole(host,'button',{name:'打包本票正式单据',exact:true}));
  expect(request).toMatchObject({filename:'S-正式单据.zip',rowCount:3});
  state.fulfillment.shipments[0].hiddenCount=1;render(undefined,'s');
  expect(queryByRole(host,'button',{name:'打包本票正式单据',exact:true})).toBeNull();
  render();
  expect(queryByRole(host,'button',{name:'打包本票正式单据',exact:true})).toBeNull();
  expect(store.run).not.toHaveBeenCalled();
 }finally{document.removeEventListener(GENERATED_EXPORT_EVENT,listen);}
});

it('explains every issue precondition the backend enforces before a draft can be issued',()=>{
  const st=store.state!,f=st.fulfillment;
  const pl=doc('pl','PL',{fileIds:[]});
  expect(issueBlocker(st,pl)).toBe('请先生成或上传正式单据文件');
  pl.fileIds=['file'];expect(issueBlocker(st,pl)).toBe('装箱分配与计划数量不一致');
  f.packing.push(pack(10));expect(issueBlocker(st,pl)).toBe('');
  f.documents.push(doc('pl0','PL',{status:'issued'}));expect(issueBlocker(st,pl)).toBe('相同来源已有有效版本，请先作废');
  f.shipments[0].state='departed';expect(issueBlocker(st,doc('ci','CI'))).toBe('出运已离港或已取消');
  expect(issueBlocker(st,doc('bl','BL'))).toBe('');
  expect(issueBlocker(st,doc('bl2','BL',{fileIds:[]}))).toBe('请先上传外部机构签发的原件');
});

it('keeps voided versions out of the current list and lets the user walk the version history',async()=>{
  const f=store.state!.fulfillment;f.documents.push(doc('v1','PL',{status:'void',number:'PL-OLD'}),doc('v2','PL',{version:2,status:'issued',number:'PL-NEW',issuedAt:'2026-10-12T08:00:00Z'}));
  render();
  const table=getByRole(host,'table',{name:'单据列表'});
  expect(table.textContent).toContain('PL-NEW');expect(table.textContent).not.toContain('PL-OLD');expect(table.textContent).toContain('共 2 版');
  await click(getByRole(host,'button',{name:/已作废/}));
  expect(getByRole(host,'table',{name:'单据列表'}).textContent).toContain('PL-OLD');
  render('v2');
  const detail=host.querySelector('[data-document-detail="v2"]') as HTMLElement;
  const versions=getByRole(detail,'table',{name:'PL-NEW 版本'});
  expect(versions.textContent).toContain('V1');expect(versions.textContent).toContain('已作废');
  expect(getByRole(detail,'button',{name:'作废当前版本'})).toBeTruthy();
  expect(getByRole(detail,'button',{name:'建立新版本'})).toBeTruthy();
});

it('issues a CI after confirmation and offers a new version only from the latest one',async()=>{
  const f=store.state!.fulfillment;f.documents.push(doc('ci','CI'));
  render('ci');
  let detail=host.querySelector('[data-document-detail="ci"]') as HTMLElement;
  expect(detail.textContent).toContain('待签发');
  await click(getByRole(detail,'button',{name:'签发'}));
  const dialog=getByRole(document.body,'dialog');expect(getByRole(host,'table',{name:'单据列表'})).toBeTruthy();
  await click(getByRole(dialog,'button',{name:'确认签发'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.documents.issue',payload:{id:'ci'}},{expectedRevision:1});
  Object.assign(f.documents[0],{status:'issued',issuedAt:'2026-10-13T08:00:00Z',invoiceId:'inv'});store.state!.invoices.push({id:'inv',code:'CI-ci',orderId:'o',order:'SO-1',customer:'Cedar',due:'2026-11-01',amount:100,open:60,currency:'USD'});
  store.state={...store.state!};render('ci');
  detail=host.querySelector('[data-document-detail="ci"]') as HTMLElement;
  expect(detail.textContent).toContain('USD 100.00');
  expect((getByRole(detail,'button',{name:'作废当前版本'}) as HTMLButtonElement).disabled).toBe(true);
  expect(detail.textContent).toContain('CI 已有收款，请先走财务更正');
  await click(getByRole(detail,'button',{name:'建立新版本'}));
  const versionDialog=getByRole(document.body,'dialog');
  typeInto(getByRole(versionDialog,'textbox',{name:'实际单据编号'}) as HTMLInputElement,'CI-ci-2');
  await click(getByRole(versionDialog,'button',{name:'保存为草稿'}));
  expect(store.run).toHaveBeenLastCalledWith({type:'fulfillment.documents.save',payload:expect.objectContaining({shipmentId:'s',orderId:'o',type:'CI',number:'CI-ci-2',fileIds:[],baseDocumentId:'ci'})});
  expect(store.run.mock.calls.at(-1)![0].payload.id).toBeUndefined();
});

it('archives an external BL original instead of offering company issue',async()=>{
  store.state!.fulfillment.documents.push(doc('bl','BL',{number:'EXT-BL'}));
  render('bl');
  const detail=host.querySelector('[data-document-detail="bl"]') as HTMLElement;
  expect(queryByRole(detail,'button',{name:'签发'})).toBeNull();
  await click(getByRole(detail,'button',{name:'归档外部签发原件'}));
  const dialog=getByRole(document.body,'dialog',{name:'归档外部机构原件'});
  act(()=>fireEvent.change(getByRole(dialog,'combobox',{name:'外部签发机构'}),{target:{value:'__custom__'}}));
  typeInto(getByRole(dialog,'textbox',{name:'外部签发机构（手动填写）'}) as HTMLInputElement,'COSCO');
  typeInto(getByRole(dialog,'textbox',{name:'原件来源依据'}) as HTMLTextAreaElement,'船公司电放');
  await click(getByRole(dialog,'button',{name:'归档原件'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.documents.archiveExternal',payload:expect.objectContaining({id:'bl',issuer:'COSCO',evidence:'船公司电放'})},{expectedRevision:1});
});

it('keeps users without document permission read-only and shows the letterhead source',async()=>{
  session.denied.add('customs:write');store.state!.fulfillment.documents.push(doc('pl','PL'));
  store.state!.settings.companyProfile={legalName:'竹衍服饰',englishName:'Bambook Apparel',address:'上海',englishAddress:'',phone:'',email:'',taxId:'TAX1',customsCode:'',bankName:'',bankAccount:'',swift:'',defaultCurrency:'USD'};
  render('pl');
  expect(host.textContent).not.toContain('只读查看');
  expect(queryByRole(host,'button',{name:'登记单据'})).toBeNull();
  expect(queryByRole(host.querySelector('[data-document-detail="pl"]') as HTMLElement,'button',{name:'签发'})).toBeNull();
  await click(getByRole(host,'tab',{name:/公司抬头/}));
  expect(host.textContent).toContain('竹衍服饰');expect(host.textContent).not.toContain('印章图样、编号规则预览与打印打包尚未接入');
});

it('shows a pending CI as awaiting finance rather than paid and permits correction before any receipts',()=>{
  store.state!.fulfillment.documents.push(doc('pending-ci','CI',{status:'issued',invoiceId:'pending-invoice'}));
  store.state!.invoices.push({id:'pending-invoice',code:'CI-pending',orderId:'o',order:'SO-1',customer:'Cedar',amount:100,open:0,currency:'USD',due:'2026-11-01',financeStatus:'pending'});
  render('pending-ci');
  const detail=host.querySelector('[data-document-detail="pending-ci"]') as HTMLElement;
  expect(detail.textContent).toContain('待财务确认');
  expect(detail.textContent).not.toContain('CI 已有收款');
  expect((getByRole(detail,'button',{name:'作废当前版本'}) as HTMLButtonElement).disabled).toBe(false);
});

it('shows a replacement CI customs amount without claiming a customer receivable or payment',()=>{
 const s=store.state!;s.orders[0].replacementSource={schemaVersion:1,claimId:'case'} as any;s.fulfillment.documents.push(doc('replacement','CI',{status:'issued',replacementDeclaredAmount:90}));render('replacement');const detail=host.querySelector('[data-document-detail="replacement"]') as HTMLElement;expect(detail.textContent).toContain('无需收款');expect(detail.textContent).toContain('USD 90.00');expect(detail.textContent).not.toContain('已生成财务应收');expect(detail.textContent).not.toContain('未找到对应应收');expect(detail.textContent).not.toContain('CI 合同应收日');
});

it('asks for a collection date only on a billable CI and never submits hidden collection fields',async()=>{
 store.state!.orders.push({...store.state!.orders[0],id:'free',code:'SO-FREE',replacementSource:{schemaVersion:1,claimId:'claim'}} as any);store.state!.fulfillment.shipments[0].lines.push({orderId:'free',lineId:'free-line',quantity:1} as any);render(undefined,'s');await click(getAllByRole(host,'button',{name:'登记单据'})[0]);const dialog=getByRole(document.body,'dialog');
 const choose=(label:string,value:string)=>act(()=>fireEvent.change(getByRole(dialog,'combobox',{name:label}),{target:{value}}));
 expect(queryByRole(dialog,'combobox',{name:'对应订单'})).toBeNull();expect(queryByLabelText(dialog,'应收到期日')).toBeNull();choose('单据类型','CI');choose('对应订单','o');expect(getByLabelText(dialog,'应收到期日')).toBeTruthy();fireEvent.change(getByLabelText(dialog,'应收到期日'),{target:{value:'2026-11-01'}});choose('单据类型','PL');expect(queryByLabelText(dialog,'应收到期日')).toBeNull();choose('单据类型','CI');choose('对应订单','free');expect(queryByLabelText(dialog,'应收到期日')).toBeNull();
 typeInto(getByRole(dialog,'textbox',{name:'实际单据编号'}) as HTMLInputElement,'CI-FREE');typeInto(getByRole(dialog,'textbox',{name:'标题'}) as HTMLInputElement,'商业发票');typeInto(getByRole(dialog,'textbox',{name:'单据正文'}) as HTMLTextAreaElement,'Replacement, no charge.');await click(getByRole(dialog,'button',{name:'保存为草稿'}));expect(store.run).toHaveBeenLastCalledWith({type:'fulfillment.documents.save',payload:expect.objectContaining({type:'CI',orderId:'free',dueDate:''})},{expectedRevision:1});
});

it('shows company maintenance only to accounts that can read company settings',async()=>{
 session.denied.add('settings:system:read');render();await click(getByRole(host,'tab',{name:'公司抬头'}));expect(queryByRole(host,'button',{name:'公司资料'})).toBeNull();session.denied.clear();render();await click(getByRole(host,'button',{name:'公司资料'}));expect(go).toHaveBeenLastCalledWith('system-settings',undefined,{section:'company'});
});

it('keeps unrelated factory and booking originals visible as separate current documents',()=>{
 const f=store.state!.fulfillment;f.documents.push(doc('factory','OTHER',{number:'PK-1',title:'工厂装箱单',status:'issued'}),doc('booking','OTHER',{number:'BOOK-1',title:'订舱确认',status:'issued'}));render();const table=getByRole(host,'table',{name:'单据列表'});expect(table.textContent).toContain('PK-1');expect(table.textContent).toContain('BOOK-1');expect(getAllByRole(table,'row')).toHaveLength(3);expect(table.textContent).not.toContain('共 2 版');
});
it('shows only the explicit external document family in its version history',()=>{
 const f=store.state!.fulfillment;f.documents.push(doc('factory-v1','OTHER',{number:'PK-1',status:'void',familyId:'factory-v1'}),doc('factory-v2','OTHER',{number:'PK-2',status:'issued',version:2,familyId:'factory-v1'}),doc('booking','OTHER',{number:'BOOK-1',status:'issued',familyId:'booking'}));render('factory-v2');const list=getByRole(host,'table',{name:'单据列表'});expect(list.textContent).toContain('BOOK-1');expect(list.textContent).toContain('PK-2');const history=getByRole(host,'table',{name:'PK-2 版本'});expect(history.textContent).toContain('PK-1');expect(history.textContent).toContain('PK-2');expect(history.textContent).not.toContain('BOOK-1');
});

it('keeps workspace conflicts in their existing presentation without reporting a failed read',()=>{
 store.error='公司已被他人更新，请刷新后重新确认';presentedError=store.error;render();
 expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);
 presentedError=undefined;render();expect(host.textContent).toContain('单据操作未完成');
 expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
});
it('generates a CI from the shipment with its due date and shows the receivable consequence before issuing',async()=>{
  store.run.mockResolvedValue({result:{id:'gen',fileId:'gf'}});store.state!.settings.companyProfile={legalName:'竹语'} as any;
  render(undefined,'s');
  await click(getAllByRole(host,'button',{name:'生成单据'})[0]);
  const dialog=getByRole(document.body,'dialog',{name:'生成单据'});
  typeInto(getByLabelText(dialog,'应收到期日') as HTMLInputElement,'2026-12-01');
  await click(getByRole(dialog,'button',{name:'生成'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.documents.generate',payload:{shipmentId:'s',type:'CI',orderId:'o',dueDate:'2026-12-01'}},{expectedRevision:1});
  store.state!.fulfillment.documents.push(doc('ci','CI',{dueDate:'2026-12-01'}));render('ci','s');
  await click(getByRole(host.querySelector('[data-document-detail="ci"]') as HTMLElement,'button',{name:'签发'}));
  expect(getByRole(document.body,'dialog',{name:/签发/}).textContent).toContain('将生成应收 USD 100.00，到期 2026-12-01');
});
it('prefills an English OA credit term from the shipment ETD without changing the contract',async()=>{
 const s=store.state!;s.orders[0].governance={contract:{kind:'external',paymentNote:'O/A30 days from actual air dispatch; final quantity95yards'}} as any;
 s.fulfillment.shipments[0].plannedDate='2026-11-14';s.fulfillment.shipments[0].transport={etd:'2026-11-15'} as any;
 render(undefined,'s');await click(getAllByRole(host,'button',{name:'生成单据'})[0]);
 expect((getByLabelText(getByRole(document.body,'dialog',{name:'生成单据'}),'应收到期日') as HTMLInputElement).value).toBe('2026-12-15');
 expect(store.run).not.toHaveBeenCalled();expect(s.orders[0].governance?.contract.paymentNote).toContain('O/A30 days');
});
it('preserves a revised draft document body and its current originals while associating a late upload',async()=>{
 store.state!.fulfillment.documents.push(doc('file-doc','PL',{content:'旧正文',fileIds:['old']}));let finish!:(value:unknown)=>void;store.uploadFile.mockImplementation(()=>new Promise(resolve=>{finish=resolve}));render('file-doc');const input=host.querySelector('input[type="file"]')!;expect(input).toBeTruthy();Object.defineProperty(input,'files',{configurable:true,value:[new File(['new'],'new.txt',{type:'text/plain'})]});await act(async()=>{input.dispatchEvent(new Event('change',{bubbles:true}));});
 store.state=structuredClone(store.state);Object.assign(store.state!.fulfillment.documents[0],{content:'另一岗位已复核的正文',fileIds:['old','peer']});store.workspace={id:'workspace',revision:2};render('file-doc');await act(async()=>{finish({id:'upload',name:'new.txt',mimeType:'text/plain',size:3,storageKey:'workspace/upload',createdAt:''});});
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.documents.save',payload:expect.objectContaining({id:'file-doc',content:'另一岗位已复核的正文',fileIds:['old','peer','upload']})}),{expectedRevision:2});
});

it('uses the LC payment condition without turning the presentation period into an invoice due date',async()=>{
 const s=store.state!;s.settings.companyProfile={legalName:'竹语'} as any;
 s.orders[0].governance={contract:{kind:'external',paymentMethod:'LC',paymentNote:'即期信用证（L/C at sight），提单日后21天内交单'}} as any;
 s.fulfillment.shipments[0].plannedDate='2026-11-30';
 store.run.mockResolvedValue({result:{id:'gen'}});render(undefined,'s');await click(getAllByRole(host,'button',{name:'生成单据'})[0]);
 const dialog=getByRole(document.body,'dialog',{name:'生成单据'});
 expect(queryByLabelText(dialog,'应收到期日')).toBeNull();
 expect(getByRole(dialog,'textbox',{name:'合同账期'})).toHaveProperty('value','按信用证条款付款，具体日期待银行确认');
 await click(getByRole(dialog,'button',{name:'生成'}));
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.documents.generate',payload:{shipmentId:'s',type:'CI',orderId:'o'}},{expectedRevision:1});
});

it('keeps a CI on acceptance terms without inventing a fixed due date before acceptance',async()=>{
 const s=store.state!;s.settings.companyProfile={legalName:'竹语'} as any;
 s.orders[0].governance={contract:{kind:'external',paymentMethod:'OA',paymentNote:'交付验收后30天付款'}} as any;
 s.fulfillment.shipments[0].plannedDate='2026-11-19';s.fulfillment.shipments[0].transport={etd:'2026-11-19'};
 store.run.mockResolvedValue({result:{id:'gen'}});render(undefined,'s');await click(getAllByRole(host,'button',{name:'生成单据'})[0]);
 const d=getByRole(document.body,'dialog',{name:'生成单据'});
 expect(queryByLabelText(d,'应收到期日')).toBeNull();
 expect((getByRole(d,'textbox',{name:'合同账期'}) as HTMLInputElement).value).toBe('交付验收后30天付款');
 await click(getByRole(d,'button',{name:'生成'}));
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.documents.generate',payload:{shipmentId:'s',type:'CI',orderId:'o'}},{expectedRevision:1});
});

it('states amount confirmation rather than delivery acceptance on an LC invoice issue',async()=>{
 store.state!.fulfillment.documents.push(doc('lc-ci','CI',{dueDate:'',receivableDueCondition:{kind:'letterOfCredit',terms:'按信用证条款付款，具体日期待银行确认'}}));
 render('lc-ci','s');
 await click(getByRole(host.querySelector('[data-document-detail="lc-ci"]') as HTMLElement,'button',{name:'签发'}));
 const issue=getByRole(document.body,'dialog',{name:/签发/});
 expect(issue.textContent).toContain('具体日期待银行确认');
 expect(issue.textContent).toContain('待财务确认金额');
 expect(issue.textContent).not.toContain('验收资料');
});

 it('shows frozen acceptance terms on the CI detail and unresolved receivable date without a false missing-input warning',()=>{
  const terms={kind:'deliveryAcceptance' as const,days:30,terms:'交付验收后30天付款'};
  store.state!.fulfillment.documents.push(doc('ci-terms','CI',{dueDate:'',receivableDueCondition:terms,status:'issued',invoiceId:'invoice-terms'}));
  store.state!.invoices.push({id:'invoice-terms',code:'AR-TERMS',orderId:'o',order:'SO-1',customer:'Cedar',due:'',amount:100,open:100,currency:'USD',financeStatus:'confirmed',receivableDueCondition:terms});
  render('ci-terms');const detail=host.querySelector('[data-document-detail="ci-terms"]') as HTMLElement;
  expect(detail.textContent).toContain('合同账期交付验收后30天付款');expect(detail.textContent).toContain('待核对账期');expect(detail.textContent).not.toContain('CI 合同应收日未填写');
 });

function generatedCdFixture(){
 const f=fulfillmentFixture(),{productionId,purchaseId}=f.released();f.receiveAndComplete(productionId,purchaseId);const shipmentId=f.shipment(productionId),line=f.state.orderLines[0],source=f.state.fulfillment.shipments.find(s=>s.id===shipmentId)!.lines[0];
 f.state.settings.companyProfile={legalName:'竹语服饰',englishName:'Bamboo Apparel',address:'杭州',englishAddress:'Hangzhou',phone:'0571-1',email:'doc@example.invalid',taxId:'TAX-1',customsCode:'CUS-1',bankName:'Bank',bankAccount:'123',swift:'SWIFT',defaultCurrency:'USD'};
 f.run({type:'fulfillment.shipments.pack',payload:{id:shipmentId,lines:[{lineId:line.id,productionId:source.productionId,carton:'C1',quantity:10,netWeight:5,grossWeight:6,volume:.5,note:''}]}});
 const customsId=f.run({type:'fulfillment.customs.save',payload:{shipmentId,status:'draft',declarationNo:'',broker:'报关行',hsCode:'',origin:'中国',tradeMode:'一般贸易',declaredAt:'',clearedAt:'',evidence:'',fileIds:[],note:''}}).id!;
 f.run({type:'fulfillment.customs.classify.save',payload:{family:'garment',hsCode:'6203310000',declaredName:'男式羊毛西服上衣',brandType:'0',preference:'0',elements:['机织','西服上衣','男式','100%羊毛','无品牌'],styles:[line.style],legalUnit:'件',secondUnit:'千克'}});
 f.run({type:'fulfillment.customs.items',payload:{id:customsId}});
 const snapshot=prepareGeneratedSnapshot(f.state,{type:'fulfillment.documents.generate',payload:{shipmentId,type:'CD'}},f.context),file={id:'cd-pdf',name:'CD.pdf',mimeType:'application/pdf',size:10,storageKey:'cd-pdf',createdAt:f.context.now};
 const cd={id:'generated-cd',shipmentId,orderId:'',type:'CD' as const,number:snapshot.number,version:1,title:'报关单草稿',dueDate:'',content:'原已核稿',fileIds:[file.id],status:'draft' as const,createdAt:f.context.now,actor:'后勤',generated:[{id:'cd-generation',kind:'CD',number:snapshot.number,fileId:file.id,fileName:file.name,sha256:'x',bytes:10,templateVersion:1,snapshotFingerprint:generatedDocFingerprint(snapshot),snapshot,generatedAt:f.context.now,generatedBy:'后勤'}]};
 f.state.files.push(file);f.state.fulfillment.documents.push(cd as any);store.state=f.state;return{f,shipmentId,customsId,cd};
}
it('stops the old CD issue window before a request after current review data changes and retains the seal reason',async()=>{
 const{f,shipmentId,customsId,cd}=generatedCdFixture();store.state!.seals=[{id:'cd-seal',name:'本票章',kind:'other',status:'active',userIds:['ops'],fileId:'stamp',createdAt:'',createdBy:'',updatedAt:''}];
 render(cd.id,shipmentId);let detail=host.querySelector('[data-document-detail="'+cd.id+'"]')as HTMLElement;await click(getByRole(detail,'button',{name:'签发',exact:true}));const dialog=getByRole(document.body,'dialog');act(()=>fireEvent.change(getByRole(dialog,'combobox',{name:'加盖印章',exact:true}),{target:{value:'cd-seal'}}));typeInto(getByRole(dialog,'textbox',{name:'用印事由',exact:true})as HTMLInputElement,'已核本票委托资料，输入应保留');
 const item=f.state.fulfillment.customs.find(c=>c.id===customsId)!.items![0];f.run({type:'fulfillment.customs.item.adjust',payload:{id:customsId,no:1,declaredName:'男式机织羊毛西服上衣',elements:item.elements,legalQty:item.legalQty,secondQty:item.secondQty,reason:'据供方及审单资料补充品名'}});
 store.state=f.state;store.workspace={...store.workspace,revision:2};render(cd.id,shipmentId);await click(getByRole(dialog,'button',{name:'确认签发',exact:true}));expect(store.run).not.toHaveBeenCalled();expect(dialog.textContent).toContain('报关资料已更新');expect((getByRole(dialog,'textbox',{name:'用印事由',exact:true})as HTMLInputElement).value).toBe('已核本票委托资料，输入应保留');
});
it('issues a current generated CD using the checked revision after an unrelated workspace update',async()=>{
 const{shipmentId,cd}=generatedCdFixture();render(cd.id,shipmentId);const detail=host.querySelector('[data-document-detail="'+cd.id+'"]')as HTMLElement;await click(getByRole(detail,'button',{name:'签发',exact:true}));const dialog=getByRole(document.body,'dialog');store.state={...store.state!,tasks:[...store.state!.tasks,{id:'unrelated-task',title:'个人资料核对',kind:'personal',assigneeId:'ops',assignedBy:'ops',done:false,due:'',target:{view:'cockpit'}} as any]};store.workspace={...store.workspace,revision:2};render(cd.id,shipmentId);await click(getByRole(dialog,'button',{name:'确认签发',exact:true}));expect(store.run).toHaveBeenCalledWith({type:'fulfillment.documents.issue',payload:{id:cd.id}},{expectedRevision:2});
});
it('requires a new CD review after the customs review note changes even when its printed fields do not',async()=>{
 const{shipmentId,customsId,cd}=generatedCdFixture();render(cd.id,shipmentId);const detail=host.querySelector('[data-document-detail="'+cd.id+'"]')as HTMLElement;await click(getByRole(detail,'button',{name:'签发',exact:true}));const dialog=getByRole(document.body,'dialog');
 store.state=structuredClone(store.state);store.state!.fulfillment.customs.find(c=>c.id===customsId)!.note='审单依据已补充';store.workspace={...store.workspace,revision:2};render(cd.id,shipmentId);await click(getByRole(dialog,'button',{name:'确认签发',exact:true}));expect(store.run).not.toHaveBeenCalled();expect(dialog.textContent).toContain('报关资料或原件已更新');
});
it('refuses a CD issue when reading the current workspace fails',async()=>{
 const{shipmentId,cd}=generatedCdFixture();render(cd.id,shipmentId);const detail=host.querySelector('[data-document-detail="'+cd.id+'"]')as HTMLElement;await click(getByRole(detail,'button',{name:'签发',exact:true}));const dialog=getByRole(document.body,'dialog');store.error='读取失败';render(cd.id,shipmentId);await click(getByRole(dialog,'button',{name:'确认签发',exact:true}));expect(store.run).not.toHaveBeenCalled();expect(dialog.textContent).toContain('单据资料未读取');
});
it('does not claim that voiding CD resets the shipment preparation',async()=>{
 const{shipmentId,cd}=generatedCdFixture();store.state!.fulfillment.documents.find(d=>d.id===cd.id)!.status='issued';render(cd.id,shipmentId);const detail=host.querySelector('[data-document-detail="'+cd.id+'"]')as HTMLElement;await click(getByRole(detail,'button',{name:'作废当前版本',exact:true}));expect(getByRole(document.body,'dialog').textContent).not.toContain('出运回到单证处理中');
});
it('keeps the CD issue window above the detail drawer when the viewport narrows',async()=>{
 const previous=window.matchMedia,listeners=new Set<()=>void>(),media={matches:false,addEventListener:(_type:string,fn:()=>void)=>listeners.add(fn),removeEventListener:(_type:string,fn:()=>void)=>listeners.delete(fn)};Object.defineProperty(window,'matchMedia',{configurable:true,writable:true,value:()=>media});
 try{const{shipmentId,cd}=generatedCdFixture();render(cd.id,shipmentId);const detail=host.querySelector('[data-document-detail="'+cd.id+'"]')as HTMLElement;await click(getByRole(detail,'button',{name:'签发',exact:true}));const d=getByRole(document.body,'dialog',{name:'签发 '+cd.number+' · V1',exact:true});act(()=>{media.matches=true;listeners.forEach(fn=>fn());});expect(getAllByRole(document.body,'dialog')).toHaveLength(1);expect(getByRole(document.body,'dialog',{name:'签发 '+cd.number+' · V1',exact:true})).toBe(d);expect(store.run).not.toHaveBeenCalled();}finally{Object.defineProperty(window,'matchMedia',{configurable:true,writable:true,value:previous});}
});

it('blocks issuing a stale system-generated CI draft before submitting a request', async () => {
 const f = fulfillmentFixture(), { productionId, purchaseId } = f.released();
 f.receiveAndComplete(productionId, purchaseId);
 const shipmentId = f.shipment(productionId), order = f.state.orders[0];
 f.state.settings.companyProfile = { legalName: '竹语服饰', englishName: 'Bamboo Apparel', address: '杭州', englishAddress: 'Hangzhou', phone: '0571-1', email: 'doc@example.invalid', taxId: 'TAX-1', customsCode: 'CUS-1', bankName: 'Bank', bankAccount: '123', swift: 'SWIFT', defaultCurrency: 'USD' };
 const snapshot = prepareGeneratedSnapshot(f.state, { type: 'fulfillment.documents.generate', payload: { shipmentId, type: 'CI', orderId: order.id, dueDate: '2026-12-01' } }, f.context);
 const file = { id: 'ci-pdf', name: 'CI.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'ci-pdf', createdAt: f.context.now };
 const ci = { id: 'generated-ci', shipmentId, orderId: order.id, type: 'CI' as const, number: snapshot.number, version: 1, title: '商业发票', dueDate: '2026-12-01', content: '原正文', fileIds: [file.id], status: 'draft' as const, createdAt: f.context.now, actor: '后勤', generated: [{ id: 'ci-gen', kind: 'CI', number: snapshot.number, fileId: file.id, fileName: file.name, sha256: 'x', bytes: 10, templateVersion: 1, snapshotFingerprint: generatedDocFingerprint(snapshot), snapshot, generatedAt: f.context.now, generatedBy: '后勤' }] };
 f.state.files.push(file);
 f.state.fulfillment.documents.push(ci as any);
 store.state = f.state;
 render(ci.id, shipmentId);
 const detail = host.querySelector(`[data-document-detail="${ci.id}"]`) as HTMLElement;
 await click(getByRole(detail, 'button', { name: '签发', exact: true }));
 const dialog = getByRole(document.body, 'dialog');
 // Mutate source shipment port after dialog opened -> generated CI snapshot is now stale
 store.state = structuredClone(store.state);
 store.state!.fulfillment.shipments.find(s => s.id === shipmentId)!.portOfDischarge = 'Rotterdam';
 store.workspace = { ...store.workspace, revision: 2 };
 render(ci.id, shipmentId);
 await click(getByRole(dialog, 'button', { name: '确认签发', exact: true }));
 expect(store.run).not.toHaveBeenCalled();
 expect(dialog.textContent).toContain('业务资料已更新，请重新生成CI草稿');
});

it('sends trimmed externalRef atomically in fulfillment.documents.generate on initial CI creation without a second save', async () => {
 store.run.mockResolvedValue({ result: { id: 'gen-ci', fileId: 'new-ci-pdf' } });
 store.state!.settings.companyProfile = { legalName: '竹语' } as any;
 render(undefined, 's');
 await click(getAllByRole(host, 'button', { name: '生成单据' })[0]);
 const dialog = getByRole(document.body, 'dialog', { name: '生成单据' });
 typeInto(getByLabelText(dialog, '应收到期日') as HTMLInputElement, '2026-12-01');
 typeInto(getByRole(dialog, 'textbox', { name: '外部/自编发票号' }) as HTMLInputElement, '  PRLS2612005  ');
 await click(getByRole(dialog, 'button', { name: '生成' }));
 expect(store.run).toHaveBeenCalledTimes(1);
 expect(store.run).toHaveBeenCalledWith({
  type: 'fulfillment.documents.generate',
  payload: { shipmentId: 's', type: 'CI', orderId: 'o', dueDate: '2026-12-01', externalRef: 'PRLS2612005' },
 }, { expectedRevision: 1 });
});

it('regenerates an existing CI draft with updated or cleared externalRef in a single generate call without clobbering new PDF fileIds', async () => {
 store.state!.settings.companyProfile = { legalName: '竹语' } as any;
 store.state!.fulfillment.documents.push(
  doc('draft-ci', 'CI', {
   dueDate: '2026-12-01',
   externalRef: 'PRLS-OLD',
   fileIds: ['old-ci-pdf'],
   generated: [{ id: 'g1', kind: 'CI', number: 'CI-draft-ci', fileId: 'old-ci-pdf', fileName: 'old.pdf', sha256: 'x', bytes: 10, templateVersion: 1, snapshotFingerprint: 'fp', snapshot: {} as any, generatedAt: '2026-10-10T08:00:00Z', generatedBy: '后勤' }],
  }),
 );
 store.run.mockResolvedValue({ result: { id: 'draft-ci', fileId: 'fresh-ci-pdf' } });
 render('draft-ci', 's');
 const detail = host.querySelector('[data-document-detail="draft-ci"]') as HTMLElement;

 // Update externalRef during regeneration: single generate call only, never a stale documents.save with old-ci-pdf
 await click(getByRole(detail, 'button', { name: '重新生成', exact: true }));
 let dialog = getByRole(document.body, 'dialog', { name: '生成单据' });
 const refInput = getByRole(dialog, 'textbox', { name: '外部/自编发票号' }) as HTMLInputElement;
 expect(refInput.value).toBe('PRLS-OLD');
 typeInto(refInput, 'PRLS-NEW');
 await click(getByRole(dialog, 'button', { name: '生成' }));
 expect(store.run).toHaveBeenCalledTimes(1);
 expect(store.run).toHaveBeenCalledWith({
  type: 'fulfillment.documents.generate',
  payload: { shipmentId: 's', type: 'CI', orderId: 'o', dueDate: '2026-12-01', externalRef: 'PRLS-NEW' },
 }, { expectedRevision: 1 });

 // Clear externalRef during regeneration: sends empty string so server clears it cleanly without a second save
 store.run.mockClear();
 await click(getByRole(detail, 'button', { name: '重新生成', exact: true }));
 dialog = getByRole(document.body, 'dialog', { name: '生成单据' });
 typeInto(getByRole(dialog, 'textbox', { name: '外部/自编发票号' }) as HTMLInputElement, '   ');
 await click(getByRole(dialog, 'button', { name: '生成' }));
 expect(store.run).toHaveBeenCalledTimes(1);
 expect(store.run).toHaveBeenCalledWith({
  type: 'fulfillment.documents.generate',
  payload: { shipmentId: 's', type: 'CI', orderId: 'o', dueDate: '2026-12-01', externalRef: '' },
 });
});

it('omits externalRef when generating non-CI documents such as PL', async () => {
 store.state!.settings.companyProfile = { legalName: '竹语' } as any;
 store.state!.fulfillment.packing.push(pack(10));
 store.run.mockResolvedValue({ result: { id: 'gen-pl', fileId: 'pl-pdf' } });
 render(undefined, 's');
 await click(getAllByRole(host, 'button', { name: '生成单据' })[0]);
 const dialog = getByRole(document.body, 'dialog', { name: '生成单据' });
 act(() => fireEvent.change(getByRole(dialog, 'combobox', { name: '单据类型' }), { target: { value: 'PL' } }));
 await click(getByRole(dialog, 'button', { name: '生成' }));
 expect(store.run).toHaveBeenCalledTimes(1);
 expect(store.run).toHaveBeenCalledWith({
  type: 'fulfillment.documents.generate',
  payload: { shipmentId: 's', type: 'PL' },
 }, { expectedRevision: 1 });
});

it('prefills externalRef from the latest issued or voided CI when reopening without a draft, without resurrecting it on an already-cleared draft', async () => {
 store.state!.settings.companyProfile = { legalName: '竹语' } as any;
 store.state!.fulfillment.documents.push(
  doc('ci-v1', 'CI', { version: 1, status: 'void', dueDate: '2026-12-01', externalRef: 'PRLS-V1' }),
  doc('ci-v2', 'CI', { version: 2, status: 'issued', dueDate: '2026-12-01', externalRef: 'PRLS-V2' }),
 );
 store.run.mockResolvedValue({ result: { id: 'ci-v3', fileId: 'v3-pdf' } });
 render(undefined, 's');

 // With an issued CI and no draft, opening Generate prefills the latest non-void version's externalRef.
 await click(getAllByRole(host, 'button', { name: '生成单据' })[0]);
 let dialog = getByRole(document.body, 'dialog', { name: '生成单据' });
 expect((getByRole(dialog, 'textbox', { name: '外部/自编发票号' }) as HTMLInputElement).value).toBe('PRLS-V2');
 await click(getByRole(dialog, 'button', { name: '取消' }));

 // After voiding V2 to reopen V3, opening Generate still prefills PRLS-V2 and submits it in a single generate call.
 store.state!.fulfillment.documents.find(d => d.id === 'ci-v2')!.status = 'void';
 render(undefined, 's');
 await click(getAllByRole(host, 'button', { name: '生成单据' })[0]);
 dialog = getByRole(document.body, 'dialog', { name: '生成单据' });
 expect((getByRole(dialog, 'textbox', { name: '外部/自编发票号' }) as HTMLInputElement).value).toBe('PRLS-V2');
 await click(getByRole(dialog, 'button', { name: '生成' }));
 expect(store.run).toHaveBeenCalledTimes(1);
 expect(store.run).toHaveBeenCalledWith({
  type: 'fulfillment.documents.generate',
  payload: { shipmentId: 's', type: 'CI', orderId: 'o', dueDate: '2026-12-01', externalRef: 'PRLS-V2' },
 }, { expectedRevision: 1 });

 // Once a draft exists with externalRef explicitly cleared, regenerating must NOT resurrect the voided version's externalRef.
 store.state!.fulfillment.documents.push(doc('ci-v3', 'CI', { version: 3, status: 'draft', dueDate: '2026-12-01' }));
 render('ci-v3', 's');
 const detail = host.querySelector('[data-document-detail="ci-v3"]') as HTMLElement;
 await click(getByRole(detail, 'button', { name: '生成文件', exact: true }));
 dialog = getByRole(document.body, 'dialog', { name: '生成单据' });
 expect((getByRole(dialog, 'textbox', { name: '外部/自编发票号' }) as HTMLInputElement).value).toBe('');
});

it('uses pre-indexed familyCountByKey, shipmentById and orderCodeById and refreshes memoized columns on zh-CN <-> en-US language switch', async () => {
 const st = store.state!;
 st.fulfillment.documents.push(
  doc('ci-f1', 'CI', { version: 1, status: 'void', number: 'CI-F1' }),
  doc('ci-f2', 'CI', { version: 2, status: 'issued', number: 'CI-F2', issuedAt: '2026-10-12T08:00:00Z' }),
  doc('bl-f1', 'BL', { version: 1, status: 'draft', number: 'BL-F1', orderId: '' }),
 );
 try {
  setInterfaceLanguage('zh-CN');
  render();
  const table = getByRole(host, 'table', { name: '单据列表' });
  expect(table.textContent).toContain('CI-F2');
  expect(table.textContent).toContain('共 2 版');
  expect(table.textContent).toContain('SO-1');
  expect(table.textContent).toContain('我方出具');
  expect(table.textContent).toContain('外部机构');

  // Search by order code via orderCodeById pre-index
  const search = host.querySelector<HTMLInputElement>('input[aria-label="搜索单据编号、外部发票号、标题、出运号、客户、订单或签发机构"]')!;
  typeInto(search, 'SO-1');
  expect(getByRole(host, 'table', { name: '单据列表' }).textContent).toContain('CI-F2');
  expect(getByRole(host, 'table', { name: '单据列表' }).textContent).not.toContain('BL-F1');
  typeInto(search, '');

  // Switch locale to en-US and back to zh-CN -> memoized columns must not stay stale
  await act(async () => {
   setInterfaceLanguage('en-US');
   await ensureEnglishCatalogue();
  });
  expect(host.textContent).not.toContain('单据中心');
  expect(getByRole(host, 'table').textContent).not.toContain('我方出具');

  await act(async () => {
   setInterfaceLanguage('zh-CN');
  });
  expect(host.textContent).toContain('单据中心');
  expect(getByRole(host, 'table', { name: '单据列表' }).textContent).toContain('我方出具');
 } finally {
  act(() => { setInterfaceLanguage('zh-CN'); });
  localStorage.removeItem('bambook.device.locale');
 }
});

it('W72: resolves generated shipment code without bogus size-0 MistFile, waits for real file, and locks actions/bundling', async () => {
 const st = store.state!;
 st.settings.companyProfile = { legalName: '竹语' } as any;
 store.run.mockResolvedValueOnce({ result: { id: 'gen-real', fileId: 'real-ci-file' } });
 render();
 await click(getAllByRole(host, 'button', { name: '生成单据' })[0]);
 const dialog = getByRole(document.body, 'dialog', { name: '生成单据' });
 act(() => fireEvent.change(getByRole(dialog, 'combobox', { name: '准确出运' }), { target: { value: 's' } }));
 typeInto(getByLabelText(dialog, '应收到期日') as HTMLInputElement, '2026-12-01');
 await click(getByRole(dialog, 'button', { name: '生成' }));
 // Real file metadata isn't in state.files yet: must NOT pass bogus size:0 / storageKey:''
 expect(store.downloadFile).not.toHaveBeenCalled();

 // Once state.files contains the real MistFile, it downloads the real file object
 const realFile = { id: 'real-ci-file', name: '', mimeType: 'application/pdf', size: 1234, storageKey: 'ws/real-ci-file', createdAt: '2026-10-13T10:00:00Z' };
 st.files.push(realFile);
 store.state = { ...st };
 render();
 expect(store.downloadFile).toHaveBeenCalledWith({ ...realFile, name: '商业发票 CI-S.pdf' });

 // Empty dueDate does not emit trailing space "到期 "
 st.fulfillment.documents.push(doc('ci-empty-due', 'CI', { dueDate: '' }));
 store.state = { ...st };
 render('ci-empty-due', 's');
 const detail = host.querySelector('[data-document-detail="ci-empty-due"]') as HTMLElement;
 await click(getByRole(detail, 'button', { name: '签发', exact: true }));
 const issueDialog = getByRole(document.body, 'dialog');
 expect(issueDialog.textContent).not.toContain('到期 ，');
 expect(issueDialog.textContent).toContain('到期日未填写');
 await click(getByRole(issueDialog, 'button', { name: '取消' }));

 // Disable register/generate when locked
 store.saving = true;
 try {
  render(undefined, 's');
  expect((getByRole(host, 'button', { name: '登记单据' }) as HTMLButtonElement).disabled).toBe(true);
  expect((getByRole(host, 'button', { name: '生成单据' }) as HTMLButtonElement).disabled).toBe(true);
 } finally {
  store.saving = false;
 }

 // Bundling disables button while zipping and guards against double run
 st.fulfillment.documents.push(doc('issued-ci', 'CI', { status: 'issued', fileIds: ['real-ci-file'] }));
 let bundleReq: GeneratedExportRequest | undefined;
 const onExport = (e: Event) => { e.preventDefault(); bundleReq = (e as CustomEvent<GeneratedExportRequest>).detail; };
 document.addEventListener(GENERATED_EXPORT_EVENT, onExport);
 try {
  render(undefined, 's');
  await click(getByRole(host, 'button', { name: '打包本票正式单据' }));
  expect(bundleReq).toBeTruthy();
  let runPromise!: Promise<void>;
  await act(async () => {
   runPromise = bundleReq!.run();
   await bundleReq!.run();
  });
  await act(async () => { await runPromise; });
  expect((getByRole(host, 'button', { name: '打包本票正式单据' }) as HTMLButtonElement).disabled).toBe(false);
 } finally {
  document.removeEventListener(GENERATED_EXPORT_EVENT, onExport);
 }
});

it('W78-Fix-B: shows invalidContext tooltips, non-doc owner hint, and clickable order link gated by orders:read', async () => {
 const st = store.state!;
 st.fulfillment.documents.push(doc('ci-link', 'CI', { status: 'draft' }));
 store.state = { ...st };

 // invalidContext tooltip on both register & generate buttons
 render(undefined, 'missing-ship');
 expect((getByRole(host, 'button', { name: '登记单据' }) as HTMLButtonElement).title).toBe('来源出运不存在');
 expect((getByRole(host, 'button', { name: '生成单据' }) as HTMLButtonElement).title).toBe('来源出运不存在');

 // With orders:read -> clickable order link
 render('ci-link', 's');
 let detail = host.querySelector('[data-document-detail="ci-link"]') as HTMLElement;
 await click(getByRole(detail, 'button', { name: 'SO-1' }));
 expect(go).toHaveBeenCalledWith('orders/detail', 'o', { customerId: 'c', section: 'garment' });

 // Without customs:write and orders:read -> owner hint shown and order code is plain text
 session.denied = new Set(['customs:write', 'orders:read']);
 render('ci-link', 's');
 detail = host.querySelector('[data-document-detail="ci-link"]') as HTMLElement;
 expect(detail.querySelector('[data-document-owner-hint]')?.textContent).toBe('由单证人员签发或归档');
 expect(queryByRole(detail, 'button', { name: 'SO-1' })).toBeNull();
 expect(detail.textContent).toContain('SO-1');
});

it('W80-Fix-A B1: excludes domestic shipments from export document generation and registration dropdowns', async () => {
 const st = store.state!;
 st.orders.push({ id: 'o-dom', code: 'SO-DOM-1', type: 'garment', tradeScope: 'domestic', customerId: 'c-dom', customer: '华东品牌', currency: 'CNY' } as any);
 st.fulfillment.shipments.push(shipment('s-dom', { code: 'SHP-DOM-1', customerId: 'c-dom', customer: '华东品牌', tradeScope: 'domestic', lines: [{ orderId: 'o-dom', lineId: 'l-dom', quantity: 10, factoryConfirmedAt: '2026-10-09' }] }));
 store.state = { ...st };

 // From list view: domestic shipment is excluded from generate & register dropdowns
 render();
 await click(getAllByRole(host, 'button', { name: '生成单据' })[0]);
 let dialog = getByRole(document.body, 'dialog', { name: '生成单据' });
 const genOptions = [...(getByRole(dialog, 'combobox', { name: '准确出运' }) as HTMLSelectElement).options].map(o => o.value);
 expect(genOptions).toContain('s');
 expect(genOptions).not.toContain('s-dom');
 await click(getByRole(dialog, 'button', { name: '取消' }));

 await click(getByRole(host, 'button', { name: '登记单据', exact: true }));
 dialog = getByRole(document.body, 'dialog', { name: '新建单据' });
 const regOptions = [...(getByRole(dialog, 'combobox', { name: '准确出运' }) as HTMLSelectElement).options].map(o => o.value);
 expect(regOptions).toContain('s');
 expect(regOptions).not.toContain('s-dom');
 await click(getByRole(dialog, 'button', { name: '取消' }));

 // Navigating directly to a domestic shipment context disables both export buttons
 render(undefined, 's-dom');
 expect((getByRole(host, 'button', { name: '生成单据', exact: true }) as HTMLButtonElement).disabled).toBe(true);
 expect((getByRole(host, 'button', { name: '登记单据', exact: true }) as HTMLButtonElement).disabled).toBe(true);
});

it('W82-Fix-C: ignores late generateSpec result after workspace switch and deduplicates rapid downloadBundle clicks', async () => {
 const st = store.state!;
 st.fulfillment.documents.push(doc('issued-co', 'CO', { status: 'issued', fileIds: ['f1'] }));
 store.state = { ...st };
 store.workspace = { id: 'ws-a', revision: 1 };

 // 1) Rapid double-click on downloadBundle dispatches export request only once, and remains usable after next tick
 let dispatches = 0;
 const listen = (ev: Event) => { ev.preventDefault(); dispatches += 1; };
 document.addEventListener(GENERATED_EXPORT_EVENT, listen);
 try {
  render(undefined, 's');
  const btn = getByRole(host, 'button', { name: '打包本票正式单据', exact: true });
  await act(async () => {
   btn.click();
   btn.click();
  });
  expect(dispatches).toBe(1);
  await act(async () => { await new Promise(r => setTimeout(r, 10)); });
  await act(async () => { btn.click(); });
  expect(dispatches).toBe(2);
 } finally {
  document.removeEventListener(GENERATED_EXPORT_EVENT, listen);
 }

 // 2) Late generateSpec response after switching workspace must not select/download into the new workspace
 st.settings.companyProfile = { legalName: '示例贸易' } as any;
 let resolveRun!: (v: any) => void;
 store.run.mockImplementationOnce(() => new Promise(resolve => { resolveRun = resolve; }));
 render(undefined, 's');
 await click(getAllByRole(host, 'button', { name: '生成单据' })[0]);
 const dialog = getByRole(document.body, 'dialog', { name: '生成单据' });
 typeInto(getByLabelText(dialog, '应收到期日') as HTMLInputElement, '2026-12-01');
 await act(async () => { getByRole(dialog, 'button', { name: '生成' }).click(); });
 expect(store.run).toHaveBeenCalledTimes(1);
 store.workspace = { id: 'ws-b', revision: 1 };
 render(undefined, 's');
 const dlCallsBefore = store.downloadFile.mock.calls.length;
 await act(async () => {
  resolveRun({ result: { id: 'new-doc', fileId: 'new-file' } });
  await new Promise(r => setTimeout(r, 0));
 });
 expect(store.downloadFile.mock.calls.length).toBe(dlCallsBefore);
 expect(host.querySelector('[data-document-detail="new-doc"]')).toBeNull();
});

it('W82-Fix-C redteam: does not crash or apply purchase precision when opening issue dialog for abnormal CI sales line', async () => {
 const st = store.state!;
 st.orderLines[0].price = 12.345; // 3-decimal sales price is rejected by lineAmountMinor
 st.fulfillment.documents.push(doc('ci-bad-price', 'CI', { status: 'draft', fileIds: ['f1'] }));
 store.state = { ...st };
 render('ci-bad-price', 's');
 const detail = host.querySelector('[data-document-detail="ci-bad-price"]') as HTMLElement;
 await click(getByRole(detail, 'button', { name: '签发', exact: true }));
 const dialog = getByRole(document.body, 'dialog');
 expect(dialog.textContent).toContain('待核对（行金额异常）');
 expect(dialog.textContent).not.toContain('123.45');
});

it('W93 S9 & NICE: prefills blNo from document number, locks issued/released BL fields, and resets local filters on workspace switch', async () => {
 const st = store.state!;
 st.fulfillment.documents.push(
  doc('bl-draft-no-details', 'BL', { number: 'COSU-9001', status: 'draft' }),
  doc('bl-issued-no-details', 'BL', { number: 'COSU-9004', status: 'issued', issuedAt: '2026-10-12T08:00:00Z' }),
  doc('bl-issued', 'BL', { number: 'COSU-9002', status: 'issued', issuedAt: '2026-10-12T08:00:00Z', bl: { blNo: 'COSU-9002', kind: 'original', originals: 3, updatedAt: '2026-10-12T08:00:00Z', updatedBy: '后勤' } }),
  doc('bl-released', 'BL', { number: 'COSU-9003', status: 'draft', bl: { blNo: 'COSU-9003', kind: 'telex', originals: 0, released: { at: '2026-10-12T08:00:00Z', actor: '后勤', evidence: '已电放' }, updatedAt: '2026-10-12T08:00:00Z', updatedBy: '后勤' } }),
 );
 store.state = { ...st };

 // 1) Draft BL without bl details prefills blNo from d.number and keeps fields editable
 render('bl-draft-no-details', 's');
 await click(getByRole(host.querySelector('[data-document-detail="bl-draft-no-details"]') as HTMLElement, 'button', { name: '提单信息' }));
 let dialog = getByRole(document.body, 'dialog');
 expect((getByRole(dialog, 'textbox', { name: '提单号' }) as HTMLInputElement).value).toBe('COSU-9001');
 expect((getByRole(dialog, 'textbox', { name: '提单号' }) as HTMLInputElement).disabled).toBe(false);
 expect((getByRole(dialog, 'combobox', { name: '放货方式' }) as HTMLSelectElement).disabled).toBe(false);
 const originalsInput = getByRole(dialog, 'spinbutton', { name: '正本份数' }) as HTMLInputElement;
 expect(originalsInput.disabled).toBe(false);
 expect(originalsInput.min).toBe('1');
 expect(originalsInput.max).toBe('6');
 expect(originalsInput.step).toBe('1');
 await click(getByRole(dialog, 'button', { name: '取消' }));

 // 1b) Issued BL without bl details locks blNo only, allowing first-time kind and originals selection
 render('bl-issued-no-details', 's');
 await click(getByRole(host.querySelector('[data-document-detail="bl-issued-no-details"]') as HTMLElement, 'button', { name: '提单信息' }));
 dialog = getByRole(document.body, 'dialog');
 expect((getByRole(dialog, 'textbox', { name: '提单号' }) as HTMLInputElement).disabled).toBe(true);
 expect((getByRole(dialog, 'combobox', { name: '放货方式' }) as HTMLSelectElement).disabled).toBe(false);
 const issuedOriginalsInput = getByRole(dialog, 'spinbutton', { name: '正本份数' }) as HTMLInputElement;
 expect(issuedOriginalsInput.disabled).toBe(false);
 expect(issuedOriginalsInput.min).toBe('1');
 expect(issuedOriginalsInput.max).toBe('6');
 expect(issuedOriginalsInput.step).toBe('1');
 await click(getByRole(dialog, 'button', { name: '取消' }));

 // 2) Issued BL locks blNo, kind, and originals
 render('bl-issued', 's');
 await click(getByRole(host.querySelector('[data-document-detail="bl-issued"]') as HTMLElement, 'button', { name: '提单信息' }));
 dialog = getByRole(document.body, 'dialog');
 expect((getByRole(dialog, 'textbox', { name: '提单号' }) as HTMLInputElement).disabled).toBe(true);
 expect((getByRole(dialog, 'combobox', { name: '放货方式' }) as HTMLSelectElement).disabled).toBe(true);
 expect((getByRole(dialog, 'spinbutton', { name: '正本份数' }) as HTMLInputElement).disabled).toBe(true);
 await click(getByRole(dialog, 'button', { name: '取消' }));

 // 3) Released draft BL locks kind while keeping blNo editable
 render('bl-released', 's');
 await click(getByRole(host.querySelector('[data-document-detail="bl-released"]') as HTMLElement, 'button', { name: '提单信息' }));
 dialog = getByRole(document.body, 'dialog');
 expect((getByRole(dialog, 'combobox', { name: '放货方式' }) as HTMLSelectElement).disabled).toBe(true);
 expect((getByRole(dialog, 'textbox', { name: '提单号' }) as HTMLInputElement).disabled).toBe(false);
 await click(getByRole(dialog, 'button', { name: '取消' }));

 // 4) Switching workspace resets tab, filters, open dialog, and file failure notice
 store.workspace = { id: 'ws-one', revision: 1 };
 render(undefined, 's');
 store.state!.fulfillment.documents.push(doc('issued-fail', 'CO', { status: 'issued', fileIds: [] }));
 store.state = { ...store.state! };
 render(undefined, 's');
 await click(getByRole(host, 'button', { name: '打包本票正式单据', exact: true }));
 expect(host.textContent).toContain('原件操作未完成');
 render();
 const search = host.querySelector<HTMLInputElement>('input[aria-label="搜索单据编号、外部发票号、标题、出运号、客户、订单或签发机构"]')!;
 typeInto(search, 'COSU');
 await click(getByRole(host, 'button', { name: /已作废/ }));
 await click(getByRole(host, 'tab', { name: /公司抬头/ }));
 await click(getByRole(host, 'tab', { name: /出运单据/ }));
 await click(getAllByRole(host, 'button', { name: '登记单据' })[0]);
 expect(getByRole(document.body, 'dialog', { name: '新建单据' })).toBeTruthy();
 store.workspace = { id: 'ws-two', revision: 1 };
 render();
 expect(document.querySelector('[role="dialog"]')).toBeNull();
 expect(host.textContent).not.toContain('原件操作未完成');
 expect(host.querySelector<HTMLInputElement>('input[aria-label="搜索单据编号、外部发票号、标题、出运号、客户、订单或签发机构"]')!.value).toBe('');
 expect(getByRole(host, 'tab', { name: /出运单据/ }).getAttribute('aria-selected')).toBe('true');
});

it('W104: paginates document center list at 20 rows per page, keeps page across detail open (including fabric), resets on >=21 match, and clamps stale page', async () => {
 const st = store.state!;
 const garmentDocs = Array.from({ length: 22 }, (_, i) => {
  const n = String(i + 1).padStart(2, '0');
  return doc(`d-${n}`, 'OTHER', { number: `DOC-${n}`, version: 22 - i });
 });
 const fabricDocs = Array.from({ length: 22 }, (_, i) => {
  const n = String(i + 1).padStart(2, '0');
  return doc(`fd-${n}`, 'OTHER', { shipmentId: 'sf', number: `FDOC-${n}`, version: 22 - i });
 });
 st.fulfillment.shipments.push(shipment('sf', { domain: 'fabric' }));
 st.fulfillment.documents.push(...garmentDocs, ...fabricDocs);
 store.state = { ...st };
 render();
 const table = () => getByRole(host, 'table', { name: '单据列表' });
 expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
 expect(table().textContent).toContain('1 / 2');

 await click(getByRole(table(), 'button', { name: '下一页' }));
 expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(2);
 expect(table().textContent).toContain('2 / 2');
 expect(table().textContent).toContain('DOC-22');

 const row22 = [...table().querySelectorAll<HTMLElement>('.mist-tr[role="row"]')].find(r => r.textContent?.includes('DOC-22'))!;
 await click(row22);
 expect(go).toHaveBeenCalledWith('document-center', 'd-22', {}, { keepScroll: true });
 render('d-22');
 expect(table().textContent).toContain('2 / 2');
 expect(host.querySelector('[data-document-detail="d-22"]')).not.toBeNull();

 // Scenario 1: page=2 -> search matching all 22 rows (pages stays 2) must reset to 1 / 2.
 const search = host.querySelector<HTMLInputElement>('input[aria-label="搜索单据编号、外部发票号、标题、出运号、客户、订单或签发机构"]')!;
 typeInto(search, 'DOC-');
 expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
 expect(table().textContent).toContain('1 / 2');

 // Scenario 3 (clamp): on page=2, shrink garment docs 22 -> 20 (pages=1), then regrow -> 21 (pages=2) -> stays 1 / 2.
 typeInto(search, '');
 await click(getByRole(table(), 'button', { name: '下一页' }));
 expect(table().textContent).toContain('2 / 2');
 store.state = { ...store.state!, fulfillment: { ...store.state!.fulfillment, documents: [...garmentDocs.slice(0, 20), ...fabricDocs] } };
 render();
 expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
 expect(queryByRole(table(), 'button', { name: '下一页' })).toBeNull();
 store.state = { ...store.state!, fulfillment: { ...store.state!.fulfillment, documents: [...garmentDocs.slice(0, 21), ...fabricDocs] } };
 render();
 expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
 expect(table().textContent).toContain('1 / 2');

 // SHOULD_FIX: non-default domain (fabric) keeps page 2 when opening row detail.
 await click(getByRole(host, 'button', { name: /面料业务/ }));
 expect(table().textContent).toContain('1 / 2');
 await click(getByRole(table(), 'button', { name: '下一页' }));
 expect(table().textContent).toContain('2 / 2');
 const fdRow = [...table().querySelectorAll<HTMLElement>('.mist-tr[role="row"]')].find(r => r.textContent?.includes('FDOC-22'))!;
 await click(fdRow);
 expect(go).toHaveBeenCalledWith('document-center', 'fd-22', {}, { keepScroll: true });
 render('fd-22');
 expect(table().textContent).toContain('2 / 2');
 expect(host.querySelector('[data-document-detail="fd-22"]')).not.toBeNull();
});

it('W118: converges list column tracks for 1280px dual-pane and paginates version history only when >20 versions', async () => {
 const st = store.state!;
 const shortVersions = Array.from({ length: 3 }, (_, i) => doc(`sv-${i + 1}`, 'OTHER', { familyId: 'fam-short', number: 'DOC-SHORT', version: i + 1, status: i === 2 ? 'draft' : 'void' }));
 const manyVersions = Array.from({ length: 23 }, (_, i) => doc(`mv-${i + 1}`, 'OTHER', { familyId: 'fam-many', number: 'DOC-MANY', version: i + 1, status: i === 22 ? 'draft' : 'void' }));
 st.fulfillment.documents.push(...shortVersions, ...manyVersions);
 store.state = { ...st };

 // Short family (3 versions): no pagination footer noise
 render('sv-3');
 const listTable = getByRole(host, 'table', { name: '单据列表' });
 const cols = listTable.style.getPropertyValue('--mist-cols');
 expect(cols).toBe('minmax(120px,1.5fr) minmax(80px,0.9fr) minmax(108px,1.2fr) minmax(88px,0.85fr) minmax(80px,0.8fr)');
 const listCells = [...listTable.querySelector('.mist-tr')!.querySelectorAll('[role="cell"]')];
 expect(listCells[2].hasAttribute('data-hide-sm')).toBe(true);
 expect(listCells[3].hasAttribute('data-hide-sm')).toBe(true);
 // When date (index 3) is hidden in 1280px dual-pane, remaining 4 cols + 3*14 gap + 2*18 padding must fit <= 468px
 const trackMins = [...cols.matchAll(/minmax\((\d+)px|(\d+)px/g)].map(m => Number(m[1] || m[2]));
 const visible4Mins = trackMins.filter((_, i) => i !== 3);
 const visible4WithChrome = visible4Mins.reduce((sum, n) => sum + n, 0) + 3 * 14 + 2 * 18;
 expect(visible4WithChrome).toBeLessThanOrEqual(468);

 const shortVerTable = getByRole(host, 'table', { name: 'DOC-SHORT 版本' });
 expect(shortVerTable.querySelectorAll('.mist-tr[role="row"]').length).toBe(3);
 expect(queryByRole(shortVerTable, 'button', { name: '下一页' })).toBeNull();

 // Many versions (23): sorted descending (first row V23, last row on page 1 is V4), paginates at 20/page
 render('mv-23');
 const manyVerTable = () => getByRole(host, 'table', { name: 'DOC-MANY 版本' });
 const verRows = () => [...manyVerTable().querySelectorAll('.mist-tr[role="row"]')];
 expect(verRows().length).toBe(20);
 expect(verRows()[0].textContent).toContain('V23');
 expect(verRows()[19].textContent).toContain('V4');
 expect(manyVerTable().textContent).toContain('1 / 2');

 // Page 2 shows V3..V1; selecting V2 within the SAME family keeps page 2
 await click(getByRole(manyVerTable(), 'button', { name: '下一页' }));
 expect(verRows().length).toBe(3);
 expect(manyVerTable().textContent).toContain('2 / 2');
 expect(verRows()[0].textContent).toContain('V3');
 expect(verRows()[2].textContent).toContain('V1');
 render('mv-2');
 expect(manyVerTable().textContent).toContain('2 / 2');
 expect(verRows().length).toBe(3);

 // Switching to another family and back resets to page 1
 render('sv-3');
 render('mv-23');
 expect(manyVerTable().textContent).toContain('1 / 2');
 expect(verRows().length).toBe(20);

 // Switching workspaceKey resets pagination back to page 1 even on the same family
 await click(getByRole(manyVerTable(), 'button', { name: '下一页' }));
 expect(manyVerTable().textContent).toContain('2 / 2');
 store.workspace = { ...store.workspace, id: 'workspace-b' };
 render('mv-23');
 expect(manyVerTable().textContent).toContain('1 / 2');
 expect(verRows().length).toBe(20);
});

it('W139: archiveExternal and void capture opened expectedRevision, retain old revision on failure, support 0 boundary, and stay compatible without revision', async () => {
  // 1) archiveExternal with revision 0, background bump to 5, failure retains dialog & old revision
  store.workspace = { id: 'workspace', revision: 0 };
  store.state!.fulfillment.documents.push(doc('bl-lock', 'BL', { number: 'EXT-LOCK' }));
  render('bl-lock');
  await click(getByRole(host.querySelector('[data-document-detail="bl-lock"]') as HTMLElement, 'button', { name: '归档外部签发原件' }));
  const archDlg = getByRole(document.body, 'dialog', { name: '归档外部机构原件' });
  act(() => fireEvent.change(getByRole(archDlg, 'combobox', { name: '外部签发机构' }), { target: { value: '__custom__' } }));
  typeInto(getByRole(archDlg, 'textbox', { name: '外部签发机构（手动填写）' }) as HTMLInputElement, 'COSCO');
  typeInto(getByRole(archDlg, 'textbox', { name: '原件来源依据' }) as HTMLTextAreaElement, '正本扫描');
  store.workspace = { id: 'workspace', revision: 5 };
  render('bl-lock');
  store.run.mockRejectedValueOnce(new Error('版本冲突'));
  await click(getByRole(archDlg, 'button', { name: '归档原件' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.documents.archiveExternal', payload: expect.objectContaining({ id: 'bl-lock', issuer: 'COSCO', evidence: '正本扫描' }) },
    { expectedRevision: 0 },
  );
  expect(queryByRole(document.body, 'dialog', { name: '归档外部机构原件' })).toBeTruthy();
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(archDlg, 'button', { name: '归档原件' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.documents.archiveExternal', payload: expect.objectContaining({ id: 'bl-lock', issuer: 'COSCO', evidence: '正本扫描' }) },
    { expectedRevision: 0 },
  );
  expect(queryByRole(document.body, 'dialog', { name: '归档外部机构原件' })).toBeNull();

  // 2) void captures opened revision across background bump
  store.workspace = { id: 'workspace', revision: 2 };
  store.state!.fulfillment.documents.push(doc('ci-void', 'CI', { number: 'CI-VOID' }));
  render('ci-void');
  await click(getByRole(host.querySelector('[data-document-detail="ci-void"]') as HTMLElement, 'button', { name: '作废草稿' }));
  const voidDlg = getByRole(document.body, 'dialog', { name: '作废 CI-VOID · V1' });
  typeInto(getByRole(voidDlg, 'textbox', { name: '作废原因' }) as HTMLTextAreaElement, '重开草稿');
  store.workspace = { id: 'workspace', revision: 9 };
  render('ci-void');
  await click(getByRole(voidDlg, 'button', { name: '确认作废' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.documents.void', payload: { id: 'ci-void', reason: '重开草稿' } },
    { expectedRevision: 2 },
  );

  // 3) legacy mock without revision still invokes run without expectedRevision
  store.workspace = { id: 'workspace' } as any;
  store.state!.fulfillment.documents.push(doc('ci-legacy', 'CI', { number: 'CI-LEG' }));
  render('ci-legacy');
  await click(getByRole(host.querySelector('[data-document-detail="ci-legacy"]') as HTMLElement, 'button', { name: '作废草稿' }));
  const legDlg = getByRole(document.body, 'dialog', { name: '作废 CI-LEG · V1' });
  typeInto(getByRole(legDlg, 'textbox', { name: '作废原因' }) as HTMLTextAreaElement, '旧mock兼容');
  await click(getByRole(legDlg, 'button', { name: '确认作废' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.documents.void', payload: { id: 'ci-legacy', reason: '旧mock兼容' } },
  );
});

it('W149: documents.save, documents.bl, and documents.generate capture opened expectedRevision (incl. 0), retry with original revision, and handle consumed revisions without receipt revision', async () => {
  // 1) documents.save (edit draft) captures opened revision 0 across bump 0 -> 5, retains on failure, retries with 0
  store.workspace = { id: 'ws-w149', revision: 0 };
  store.state!.fulfillment.documents.push(doc('pl-w149', 'PL', { number: 'PL-149' }));
  render('pl-w149');
  await click(getByRole(host.querySelector('[data-document-detail="pl-w149"]') as HTMLElement, 'button', { name: '编辑草稿' }));
  const saveDlg = getByRole(document.body, 'dialog', { name: '编辑单据草稿' });
  store.workspace = { id: 'ws-w149', revision: 5 };
  render('pl-w149');
  store.run.mockRejectedValueOnce(new Error('版本冲突'));
  await click(getByRole(saveDlg, 'button', { name: '保存草稿' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.documents.save', payload: expect.objectContaining({ id: 'pl-w149' }) }),
    { expectedRevision: 0 },
  );
  expect(queryByRole(document.body, 'dialog', { name: '编辑单据草稿' })).toBeTruthy();
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(saveDlg, 'button', { name: '保存草稿' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.documents.save', payload: expect.objectContaining({ id: 'pl-w149' }) }),
    { expectedRevision: 0 },
  );
  expect(queryByRole(document.body, 'dialog', { name: '编辑单据草稿' })).toBeNull();

  // 2) consumed revision: receipt above omitted revision, so re-opening at 5 (<= 5) omits expectedRevision; advancing to 6 clears consumed
  store.workspace = { id: 'ws-w149', revision: 5 };
  store.state!.fulfillment.documents.push(doc('bl-w149', 'BL', { number: 'BL-149' }));
  render('bl-w149');
  await click(getByRole(host.querySelector('[data-document-detail="bl-w149"]') as HTMLElement, 'button', { name: '提单信息' }));
  const blDlg1 = getByRole(document.body, 'dialog', { name: '提单 BL-149' });
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(blDlg1, 'button', { name: '保存' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.documents.bl', payload: expect.objectContaining({ id: 'bl-w149' }) }),
    { expectedRevision: 5 },
  );
  // Same revision 5 still consumed -> single-arg call
  await click(getByRole(host.querySelector('[data-document-detail="bl-w149"]') as HTMLElement, 'button', { name: '提单信息' }));
  const blDlg2 = getByRole(document.body, 'dialog', { name: '提单 BL-149' });
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(blDlg2, 'button', { name: '保存' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.documents.bl', payload: expect.objectContaining({ id: 'bl-w149' }) }),
  );
  // Advance to 6 (> 5) -> clears consumed, sends expectedRevision: 6 even after bump to 9
  store.workspace = { id: 'ws-w149', revision: 6 };
  render('bl-w149');
  await click(getByRole(host.querySelector('[data-document-detail="bl-w149"]') as HTMLElement, 'button', { name: '提单信息' }));
  const blDlg3 = getByRole(document.body, 'dialog', { name: '提单 BL-149' });
  store.workspace = { id: 'ws-w149', revision: 9 };
  render('bl-w149');
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(blDlg3, 'button', { name: '保存' }));
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.documents.bl', payload: expect.objectContaining({ id: 'bl-w149' }) }),
    { expectedRevision: 6 },
  );

  // 3) documents.generate captures opened revision across bump and legacy mock without revision omits expectedRevision
  store.workspace = { id: 'ws-w149', revision: 9 };
  store.state!.settings.companyProfile = { legalName: '竹语' } as any;
  store.state!.fulfillment.packing = [pack(10)];
  render(undefined, 's');
  await click(getAllByRole(host, 'button', { name: '生成单据' })[0]);
  const genDlg = getByRole(document.body, 'dialog', { name: '生成单据' });
  act(() => fireEvent.change(getByRole(genDlg, 'combobox', { name: '单据类型' }), { target: { value: 'PL' } }));
  store.workspace = { id: 'ws-w149', revision: 12 };
  render(undefined, 's');
  store.run.mockResolvedValueOnce({ result: { id: 'gen-149' } });
  await click(getByRole(genDlg, 'button', { name: '生成' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.documents.generate', payload: { shipmentId: 's', type: 'PL' } },
    { expectedRevision: 9 },
  );

  // 4) workspace switch closes open dialog
  await click(getAllByRole(host, 'button', { name: '生成单据' })[0]);
  expect(queryByRole(document.body, 'dialog', { name: '生成单据' })).toBeTruthy();
  store.workspace = { id: 'ws-other', revision: 1 };
  render(undefined, 's');
  expect(queryByRole(document.body, 'dialog', { name: '生成单据' })).toBeNull();
});

it('W149-R2 B4: issueSpec uses revLock.resolveRevision (uses ack 6 over stale 5; blocks consumed 5)', async () => {
  // Scenario A: previous write returns receipt.revision = 6 while workspace.revision lags at 5
  store.workspace = { id: 'ws-b4a', revision: 5 };
  store.state!.fulfillment.documents.push(
    doc('pl-b4a', 'PL', { number: 'PL-B4A' }),
    doc('ci-b4a', 'CI', { number: 'CI-B4A' }),
  );
  render('pl-b4a');
  await click(getByRole(host.querySelector('[data-document-detail="pl-b4a"]') as HTMLElement, 'button', { name: '编辑草稿' }));
  const editDlgA = getByRole(document.body, 'dialog', { name: '编辑单据草稿' });
  store.run.mockResolvedValueOnce({ result: {}, revision: 6 });
  await click(getByRole(editDlgA, 'button', { name: '保存草稿' }));
  // workspace.revision still lags at 5, issueSpec must send ack 6
  render('ci-b4a');
  await click(getByRole(host.querySelector('[data-document-detail="ci-b4a"]') as HTMLElement, 'button', { name: '签发' }));
  const issueDlgA = getByRole(document.body, 'dialog');
  store.run.mockResolvedValueOnce({ result: {}, revision: 7 });
  await click(getByRole(issueDlgA, 'button', { name: '确认签发' }));
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'fulfillment.documents.issue', payload: { id: 'ci-b4a' } },
    { expectedRevision: 6 },
  );

  // Scenario B: previous write at revision 5 returns NO receipt.revision (5 consumed), workspace.revision still lags at 5
  store.workspace = { id: 'ws-b4b', revision: 5 };
  store.state!.fulfillment.documents.push(
    doc('pl-b4b', 'PL', { number: 'PL-B4B' }),
    doc('ci-b4b', 'CI', { number: 'CI-B4B' }),
  );
  render('pl-b4b');
  await click(getByRole(host.querySelector('[data-document-detail="pl-b4b"]') as HTMLElement, 'button', { name: '编辑草稿' }));
  const editDlgB = getByRole(document.body, 'dialog', { name: '编辑单据草稿' });
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(editDlgB, 'button', { name: '保存草稿' }));
  const callsBeforeIssue = store.run.mock.calls.length;
  render('ci-b4b');
  await click(getByRole(host.querySelector('[data-document-detail="ci-b4b"]') as HTMLElement, 'button', { name: '签发' }));
  const issueDlgB = getByRole(document.body, 'dialog');
  await click(getByRole(issueDlgB, 'button', { name: '确认签发' }));
  expect(store.run).toHaveBeenCalledTimes(callsBeforeIssue);
  expect(issueDlgB.textContent).toContain('单据资料未读取，请重新打开后核对');
});

it('W178: guards downloadBundle and printOriginal across A->B->A workspace switches and preserves dynamic text in en-US', async () => {
  // 1) downloadBundle A->B->A: stale readFile resolution/rejection must not trigger stale download or clear new failure
  const state = store.state!;
  state.files.push({ id: 'f-bundle', name: 'bundle.pdf', size: 4, mimeType: 'application/pdf', createdAt: '2026-10-10T08:00:00Z', storageKey: 'k1' });
  state.fulfillment.documents.push(doc('doc-bundle', 'CI', { status: 'issued', fileIds: ['f-bundle'], issuedAt: '2026-10-11T08:00:00Z' }));
  let rejectOldBundle!: (reason?: unknown) => void;
  let callIndex = 0;
  store.readFile.mockReset();
  store.readFile.mockImplementation(() => {
    callIndex += 1;
    if (callIndex === 1) return new Promise((_res, rej) => { rejectOldBundle = rej; });
    return new Promise(() => {});
  });
  const captured: GeneratedExportRequest[] = [];
  const listen = (event: Event) => {
    event.preventDefault();
    captured.push((event as CustomEvent<GeneratedExportRequest>).detail);
  };
  document.addEventListener(GENERATED_EXPORT_EVENT, listen);
  try {
    store.workspace = { id: 'ws-a', revision: 1 };
    render(undefined, 's');
    await click(getByRole(host, 'button', { name: '打包本票正式单据' }));
    expect(captured).toHaveLength(1);
    let firstRunPromise!: Promise<void> | void;
    act(() => { firstRunPromise = captured[0].run(); });
    await vi.waitFor(() => expect(store.readFile).toHaveBeenCalledTimes(1));
    // Switch A -> B -> A while first bundle read is still pending
    store.workspace = { id: 'ws-b', revision: 1 };
    render(undefined, 's');
    store.workspace = { id: 'ws-a', revision: 2 };
    render(undefined, 's');
    // Second bundle button must be unlocked (reset on scope change)
    const bundleBtn = getByRole(host, 'button', { name: '打包本票正式单据' }) as HTMLButtonElement;
    expect(bundleBtn.disabled).toBe(false);
    // Reject first stale bundle read: must NOT show failure notice or clear second run's busy lock
    await click(bundleBtn);
    expect(captured).toHaveLength(2);
    act(() => { void captured[1].run(); });
    await vi.waitFor(() => expect(store.readFile).toHaveBeenCalledTimes(2));
    await act(async () => { rejectOldBundle(new Error('旧工作区打包错误')); await firstRunPromise; });
    expect(host.textContent).not.toContain('旧工作区打包错误');
    expect((getByRole(host, 'button', { name: '打包本票正式单据' }) as HTMLButtonElement).disabled).toBe(true);
  } finally {
    document.removeEventListener(GENERATED_EXPORT_EVENT, listen);
  }

  // 2) printOriginal A->B->A: stale readFile rejection must NOT display failure banner after return to A
  let rejectOldPrint!: (reason?: unknown) => void;
  store.readFile.mockReset();
  store.readFile.mockImplementationOnce(() => new Promise((_res, rej) => { rejectOldPrint = rej; }));
  store.workspace = { id: 'ws-p-a', revision: 1 };
  render('doc-bundle', 's');
  await click(getByRole(host, 'button', { name: '打印 bundle.pdf' }));
  store.workspace = { id: 'ws-p-b', revision: 1 };
  render('doc-bundle', 's');
  store.workspace = { id: 'ws-p-a', revision: 2 };
  render('doc-bundle', 's');
  await act(async () => { rejectOldPrint(new Error('旧预览错误')); });
  expect(host.textContent).not.toContain('旧预览错误');

  // 3) en-US: dynamic customer in PageHeader description stays verbatim
  await ensureEnglishCatalogue();
  setInterfaceLanguage('en-US');
  try {
    state.fulfillment.shipments[0].customer = '确认关闭';
    store.workspace = { id: 'ws-en', revision: 1 };
    render('doc-bundle', 's');
    const header = host.querySelector('.mist-page-head') as HTMLElement;
    expect(header.textContent).toContain('S · 确认关闭');
    expect(header.textContent).not.toContain('Confirm close');
  } finally {
    setInterfaceLanguage('zh-CN');
  }
});

it('W178 RT: bundleRunIdRef isolates section-switch stale finish and unlocks button when route.id changes mid-bundle', async () => {
  const state = store.state!;
  state.files.push({ id: 'f-rt-bundle', name: 'rt.pdf', size: 4, mimeType: 'application/pdf', createdAt: '2026-10-10T08:00:00Z', storageKey: 'k-rt' });
  state.fulfillment.shipments.push(shipment('s2'));
  state.fulfillment.documents.push(
    doc('doc-rt-1', 'CI', { shipmentId: 's', status: 'issued', fileIds: ['f-rt-bundle'], issuedAt: '2026-10-11T08:00:00Z' }),
    doc('doc-rt-2', 'PL', { shipmentId: 's', status: 'issued', fileIds: ['f-rt-bundle'], issuedAt: '2026-10-11T08:00:00Z' }),
    doc('doc-rt-s2', 'CI', { shipmentId: 's2', status: 'issued', fileIds: ['f-rt-bundle'], issuedAt: '2026-10-11T08:00:00Z' }),
  );
  const captured: GeneratedExportRequest[] = [];
  const listen = (event: Event) => {
    event.preventDefault();
    captured.push((event as CustomEvent<GeneratedExportRequest>).detail);
  };
  document.addEventListener(GENERATED_EXPORT_EVENT, listen);
  try {
    // (a) Switch section mid-bundle -> start new bundle -> old finish cannot unlock new lock
    let rejectFirst!: (reason?: unknown) => void;
    let callNum = 0;
    store.readFile.mockReset();
    store.readFile.mockImplementation(() => {
      callNum += 1;
      if (callNum === 1) return new Promise((_res, rej) => { rejectFirst = rej; });
      return new Promise(() => {});
    });
    store.workspace = { id: 'ws-rt-sec', revision: 1 };
    render('doc-rt-1', 's');
    await click(getByRole(host, 'button', { name: '打包本票正式单据' }));
    let p1!: Promise<void> | void;
    act(() => { p1 = captured[0].run(); });
    await vi.waitFor(() => expect(store.readFile).toHaveBeenCalledTimes(1));
    // Switch section s -> s2 (same workspace.id, revLock epoch unchanged!)
    render('doc-rt-s2', 's2');
    const s2Btn = getByRole(host, 'button', { name: '打包本票正式单据' }) as HTMLButtonElement;
    expect(s2Btn.disabled).toBe(false);
    await click(s2Btn);
    act(() => { void captured[1].run(); });
    await vi.waitFor(() => expect(store.readFile).toHaveBeenCalledTimes(2));
    expect((getByRole(host, 'button', { name: '打包本票正式单据' }) as HTMLButtonElement).disabled).toBe(true);
    // Reject first stale bundle from section 's': must NOT clear s2's lock or show error
    await act(async () => { rejectFirst(new Error('旧section错误')); await p1; });
    expect(host.textContent).not.toContain('旧section错误');
    expect((getByRole(host, 'button', { name: '打包本票正式单据' }) as HTMLButtonElement).disabled).toBe(true);

    // (b) Switch route.id mid-bundle (same workspace.id and same route.section) -> button cleanly unlocks when bundle finishes
    let rejectRouteIdRun!: (reason?: unknown) => void;
    store.readFile.mockReset();
    store.readFile.mockImplementationOnce(() => new Promise((_res, rej) => { rejectRouteIdRun = rej; }));
    store.workspace = { id: 'ws-rt-id', revision: 1 };
    render('doc-rt-1', 's');
    await click(getByRole(host, 'button', { name: '打包本票正式单据' }));
    const idx = captured.length - 1;
    let p2!: Promise<void> | void;
    act(() => { p2 = captured[idx].run(); });
    await vi.waitFor(() => expect(store.readFile).toHaveBeenCalledTimes(1));
    expect((getByRole(host, 'button', { name: '打包本票正式单据' }) as HTMLButtonElement).disabled).toBe(true);
    // Change route.id from doc-rt-1 to doc-rt-2 while keeping section 's'
    render('doc-rt-2', 's');
    await act(async () => { rejectRouteIdRun(new Error('忽略错误')); await p2; });
    expect((getByRole(host, 'button', { name: '打包本票正式单据' }) as HTMLButtonElement).disabled).toBe(false);
    expect(host.textContent).not.toContain('忽略错误');
  } finally {
    document.removeEventListener(GENERATED_EXPORT_EVENT, listen);
  }
});

it('W5-C: shows prerequisite description and 前往货运管理 button when no shipments exist', async () => {
  store.state!.fulfillment.shipments = [];
  store.state!.fulfillment.documents = [];
  render();
  expect(host.textContent).toContain('需先建立出运批次再生成单据');
  go.mockClear();
  await click(getByRole(host, 'button', { name: '前往货运管理' }));
  expect(go).toHaveBeenCalledWith('shipments');
});
