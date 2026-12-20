// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {getByRole,queryByRole} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {createMistState} from '../../../../../server/src/shared/mistWorkspace';
import {writeDevice} from '../../runtime/devicePreferences';
import {ClaimReplacementWork} from './ClaimReplacementWork';
import {ReplacementExportReviewBlock,parseReplacementUnitPrice} from './ReplacementExportReviewBlock';
const bridge=vi.hoisted(()=>({value:null as any}));
vi.mock('../../nav',()=>({useNav:()=>({route:{view:'claims',id:'case'}})}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>bridge.value,useOptionalMistWorkspace:()=>bridge.value??undefined}));
let host:HTMLDivElement,root:Root;
beforeEach(()=>{localStorage.clear();(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const state=createMistState({id:()=>'',now:'2026-10-13T08:00:00Z',actorName:'Test'},'empty');state.files.push({id:'proof',name:'补发确认.pdf'} as any);state.orders.push({id:'old',code:'SO-OLD',governance:{contract:{incoterm:'CPT',deliveryPlace:'柏林'}}} as any);state.platform.claims.push({id:'case',code:'CLM',orderId:'old',state:'Processing',fileIds:['proof'],dispositions:[{id:'approved-replace',kind:'Replace',state:'Executed',quantity:1,unit:'件',fileIds:['proof'],goodsSource:{name:'羊毛大衣'}}]} as any);bridge.value={state,workspace:{id:'space'},saving:false,pending:null,downloadFile:vi.fn()};host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();localStorage.clear();});
function render(kind:'claim'|'export',can=true){const open=vi.fn(),command=vi.fn(async()=>({})),onOrder=vi.fn(),state=bridge.value.state;act(()=>root.render(<MistRoot><ToastProvider>{kind==='claim'?<ClaimReplacementWork state={state} claim={state.platform.claims[0]} canCreate={can} busy={false} open={open} command={command} onOrder={onOrder}/>:<ReplacementExportReviewBlock state={state} customs={state.fulfillment.customs[0]} can={can} busy={false} open={open} run={command}/>}</ToastProvider></MistRoot>));return{open,command,onOrder};}
function exportState(){const s=bridge.value.state;s.orders.push({id:'new',code:'SO-NEW',currency:'USD',replacementSource:{dispositionId:'approved-replace'}});s.orderLines.push({id:'new-line',orderId:'new',unit:'件'});s.fulfillment.shipments.push({id:'shipment',state:'draft',lines:[{orderId:'new',lineId:'new-line'}]});s.fulfillment.customs.push({id:'customs',shipmentId:'shipment',status:'draft'});}
it('offers no creation control to a reader',()=>{render('claim',false);expect(queryByRole(host,'button',{name:'生成补发订单'})).toBeNull();expect(host.textContent).toContain('无需收款');});
it('submits the approved disposition with explicit new terms and only selected confirmation material',async()=>{const a=render('claim');await act(async()=>getByRole(host,'button',{name:'生成补发订单'}).click());const spec=a.open.mock.calls[0][0];expect(spec.fields.map((f:any)=>f.key)).toEqual(['due','incoterm','deliveryPlace','fileId']);await spec.submit({due:'2026-11-01',incoterm:'CPT',deliveryPlace:'柏林',fileId:'proof'});expect(a.command).toHaveBeenCalledWith({type:'platform.claim.replacement.createOrder',payload:{id:'approved-replace',due:'2026-11-01',incoterm:'CPT',deliveryPlace:'柏林',confirmationFileIds:['proof']}});});
it('returns to the exact generated order without offering duplicate creation',async()=>{exportState();const a=render('claim');expect(queryByRole(host,'button',{name:'生成补发订单'})).toBeNull();await act(async()=>getByRole(host,'button',{name:'SO-NEW'}).click());expect(a.onOrder).toHaveBeenCalledWith('new');});
it('does not permit creating a replacement after closure',()=>{bridge.value.state.platform.claims[0].state='Closed';render('claim');expect(queryByRole(host,'button',{name:'生成补发订单'})).toBeNull();});
it('shows missing declaration valuation and no editing control to a customs reader',()=>{exportState();render('export',false);expect(host.textContent).toContain('待核定');expect(host.textContent).toContain('无需收款');expect(queryByRole(host,'button',{name:'核对出口'})).toBeNull();});
it('offers the precise export review action to the authorized customs operator',async()=>{exportState();const a=render('export');await act(async()=>getByRole(host,'button',{name:'核对出口'}).click());const spec=a.open.mock.calls[0][0];await spec.submit({unitPrice:'90',originalDeclarationNo:'OLD',returnReference:'RT1',taxHandling:'原出口税务核对',basis:'同款价格',fileId:'proof'});expect(a.command).toHaveBeenCalledWith({type:'fulfillment.customs.reviewReplacement',payload:{id:'customs',orderId:'new',unitPrice:90,originalDeclarationNo:'OLD',returnReference:'RT1',taxHandling:'原出口税务核对',basis:'同款价格',fileIds:['proof']}});expect(spec.description).toBeUndefined();});
it('disables changed valuation after the actual replacement CI has been issued',()=>{exportState();const s=bridge.value.state;s.fulfillment.customs[0].replacementReviews=[{orderId:'new',unitPrice:90,fileIds:[],actor:'单证'}];s.fulfillment.documents.push({shipmentId:'shipment',orderId:'new',type:'CI',status:'issued'});render('export');expect((getByRole(host,'button',{name:'修改核对'}) as HTMLButtonElement).disabled).toBe(true);expect(host.textContent).toContain('90 USD/件');});

it('adapts replacement statuses and export fields to local English without translating business content',async()=>{
 writeDevice('locale','en-US');const state=bridge.value.state;render('claim',false);expect(host.textContent).toContain('No payment required');expect(host.textContent).toContain('羊毛大衣');expect(host.textContent).not.toContain('无需收款');exportState();const a=render('export');expect(host.textContent).toContain('Awaiting review');await act(async()=>getByRole(host,'button',{name:'Review export'}).click());const spec=a.open.mock.calls[0][0];expect(spec.fields[0].label).toContain('Declared unit value');expect(spec.fields[0].label).not.toMatch(/[\u4e00-\u9fff]/);
});

it('blocks empty-dropdown replacement creation when no claim/disposition files exist and provides in-place upload to complete the flow',async()=>{
 const state=bridge.value.state;
 state.platform.claims[0].fileIds=[];
 state.platform.claims[0].dispositions[0].fileIds=[];
 const a=render('claim');
 const createBtn=getByRole(host,'button',{name:'生成补发订单'}) as HTMLButtonElement;
 expect(createBtn.disabled).toBe(true);
 expect(host.textContent).toContain('请选择案件中的补发确认附件');
 await act(async()=>getByRole(host,'button',{name:'上传案件事实附件'}).click());
 expect(a.open).toHaveBeenCalledTimes(1);
 const attachSpec=a.open.mock.calls[0][0];
 expect(attachSpec.fields).toEqual([{key:'fileIds',label:'补发确认',type:'files',required:true}]);
 await attachSpec.submit({fileIds:'proof'});
 expect(a.command).toHaveBeenCalledWith({type:'platform.claim.attachFiles',payload:{id:'case',fileIds:['proof']}});

 // Once attached, creation unlocks and submits with the uploaded confirmation file
 state.platform.claims[0].fileIds=['proof'];
 const b=render('claim');
 const unlockedBtn=getByRole(host,'button',{name:'生成补发订单'}) as HTMLButtonElement;
 expect(unlockedBtn.disabled).toBe(false);
 await act(async()=>unlockedBtn.click());
 const createSpec=b.open.mock.calls[0][0];
 expect(createSpec.initialValues.fileId).toBe('proof');
 await createSpec.submit({due:'2026-11-01',incoterm:'CPT',deliveryPlace:'柏林',fileId:'proof'});
 expect(b.command).toHaveBeenCalledWith({type:'platform.claim.replacement.createOrder',payload:{id:'approved-replace',due:'2026-11-01',incoterm:'CPT',deliveryPlace:'柏林',confirmationFileIds:['proof']}});
});

it('W87-Fix-C: ignores missing shipment and undefined shipment.id without matching undefined shipmentId documents',()=>{
 const s=bridge.value.state;
 s.orders.push({id:'new',code:'SO-NEW',currency:'USD',replacementSource:{dispositionId:'approved-replace'}});
 s.orderLines.push({id:'new-line',orderId:'new',unit:'件'});
 s.fulfillment.shipments.push({id:undefined,state:'draft',lines:[{orderId:'new',lineId:'new-line'}]});
 s.fulfillment.documents.push({shipmentId:undefined,orderId:'new',type:'CI',status:'issued'});
 s.fulfillment.customs.push({id:'customs-orphan',shipmentId:undefined,status:'draft'});
 render('export',true);
 expect(host.textContent).toBe('');
});

it('W87-Fix-C: aligns unitPrice validation with backend 4-decimal contract and includes emptyOption in required fileId select',async()=>{
 for(const bad of ['', '0', 0, '-5', -1, '1.23456', 1.23456, Number.NaN, Number.POSITIVE_INFINITY, 1e9+0.01, '1000000000.01']){
  expect(parseReplacementUnitPrice(bad)).toBeNull();
 }
 expect(parseReplacementUnitPrice('90')).toBe(90);
 expect(parseReplacementUnitPrice('1.234')).toBe(1.234);
 expect(parseReplacementUnitPrice(0.0001)).toBe(0.0001);
 expect(parseReplacementUnitPrice('1000000000')).toBe(1e9);

 exportState();
 const a=render('export',true);
 await act(async()=>getByRole(host,'button',{name:'核对出口'}).click());
 const spec=a.open.mock.calls[0][0];
 const priceField=spec.fields.find((f:any)=>f.key==='unitPrice');
 expect(priceField.min).toBe(0.0001);
 expect(priceField.step).toBe('0.0001');
 expect(priceField.validate('0')).toBe('申报单价须为正数，最多四位小数');
 expect(priceField.validate('-1')).toBe('申报单价须为正数，最多四位小数');
 expect(priceField.validate('1.23456')).toBe('申报单价须为正数，最多四位小数');
 expect(priceField.validate('1000000000.01')).toBe('申报单价不能超过 1000000000');
 expect(priceField.validate('1.234')).toBe('');
 expect(priceField.validate('0.0001')).toBe('');

 const fileField=spec.fields.find((f:any)=>f.key==='fileId');
 expect(fileField.required).toBe(true);
 expect(fileField.options[0]).toEqual({value:'',label:'请选择'});

 await expect(spec.submit({unitPrice:'1.23456',originalDeclarationNo:'OLD',returnReference:'RT1',taxHandling:'t',basis:'b',fileId:'proof'})).rejects.toThrow('申报单价须为正数，最多四位小数');
 await expect(spec.submit({unitPrice:1e9+0.01,originalDeclarationNo:'OLD',returnReference:'RT1',taxHandling:'t',basis:'b',fileId:'proof'})).rejects.toThrow('申报单价不能超过 1000000000');
 expect(a.command).not.toHaveBeenCalled();
});

it('W144: locks expectedRevision on attach and create, preserves on retry, handles 0, advances monotonically and consumes missing receipt revision',async()=>{
 const state=bridge.value.state;
 state.platform.claims[0].fileIds=[];
 state.platform.claims[0].dispositions[0].fileIds=[];
 bridge.value={...bridge.value,workspace:{id:'space',revision:0}};
 const open=vi.fn(),onOrder=vi.fn();
 const command=vi.fn()
  .mockRejectedValueOnce(new Error('409'))
  .mockResolvedValueOnce({revision:2})
  .mockResolvedValueOnce({})
  .mockResolvedValueOnce({});
 const mountComp=()=>act(()=>root.render(<MistRoot><ToastProvider><ClaimReplacementWork state={state} claim={state.platform.claims[0]} canCreate={true} busy={false} open={open} command={command} onOrder={onOrder}/></ToastProvider></MistRoot>));
 mountComp();
 await act(async()=>getByRole(host,'button',{name:'上传案件事实附件'}).click());
 const attachSpec=open.mock.calls[0][0];
 // Background advances workspace revision to 5 before submit
 bridge.value={...bridge.value,workspace:{id:'space',revision:5}};
 mountComp();
 await expect(attachSpec.submit({fileIds:'proof'})).rejects.toThrow('409');
 expect(command).toHaveBeenLastCalledWith({type:'platform.claim.attachFiles',payload:{id:'case',fileIds:['proof']}},{expectedRevision:0});
 await attachSpec.submit({fileIds:'proof'});
 expect(command).toHaveBeenLastCalledWith({type:'platform.claim.attachFiles',payload:{id:'case',fileIds:['proof']}},{expectedRevision:0});

 // Unlock create with stale workspace revision 1; receipt revision 2 must win (no regression)
 state.platform.claims[0].fileIds=['proof'];
 bridge.value={...bridge.value,workspace:{id:'space',revision:1}};
 mountComp();
 await act(async()=>getByRole(host,'button',{name:'生成补发订单'}).click());
 const createSpec=open.mock.calls[1][0];
 await createSpec.submit({due:'2026-11-01',incoterm:'CPT',deliveryPlace:'柏林',fileId:'proof'});
 expect(command).toHaveBeenLastCalledWith({type:'platform.claim.replacement.createOrder',payload:{id:'approved-replace',due:'2026-11-01',incoterm:'CPT',deliveryPlace:'柏林',confirmationFileIds:['proof']}},{expectedRevision:2});

 // Last call returned {} without revision -> consumed revision 2 prevents re-capturing stale 2
 bridge.value={...bridge.value,workspace:{id:'space',revision:2}};
 mountComp();
 await act(async()=>getByRole(host,'button',{name:'生成补发订单'}).click());
 const afterConsumed=open.mock.calls[2][0];
 await afterConsumed.submit({due:'2026-11-01',incoterm:'CPT',deliveryPlace:'柏林',fileId:'proof'});
 expect(command.mock.calls.at(-1)).toHaveLength(1);
});

it('W92 S1: makes incoterm optional for domestic orders and required for export orders',async()=>{
 const exp=render('claim');
 await act(async()=>getByRole(host,'button',{name:'生成补发订单'}).click());
 expect(exp.open.mock.calls[0][0].fields.find((f:any)=>f.key==='incoterm').required).toBe(true);

 bridge.value.state.orders[0].tradeScope='domestic';
 const dom=render('claim');
 await act(async()=>getByRole(host,'button',{name:'生成补发订单'}).click());
 expect(dom.open.mock.calls[0][0].fields.find((f:any)=>f.key==='incoterm').required).toBe(false);
});

it('W147: ReplacementExportReviewBlock falls back to useOptionalMistWorkspace revision, locks at open time (incl. 0), retries original, enforces monotonic/consumed, and blocks stale scope submit',async()=>{
 exportState();
 const state=bridge.value.state;
 bridge.value={...bridge.value,workspace:{id:'space-exp',revision:0}};
 const open=vi.fn();
 const run=vi.fn()
  .mockRejectedValueOnce(new Error('409'))
  .mockResolvedValueOnce({revision:3})
  .mockResolvedValueOnce({})
  .mockResolvedValueOnce({});
 const mountExport=(props?:{scopeKey?:string;workspaceRevision?:number})=>act(()=>root.render(<MistRoot><ToastProvider><ReplacementExportReviewBlock state={state} customs={state.fulfillment.customs[0]} can={true} busy={false} open={open} run={run} {...props}/></ToastProvider></MistRoot>));
 const payload={unitPrice:'90',originalDeclarationNo:'OLD',returnReference:'RT1',taxHandling:'原出口税务核对',basis:'同款价格',fileId:'proof'};
 const expectedCmd={type:'fulfillment.customs.reviewReplacement',payload:{id:'customs',orderId:'new',unitPrice:90,originalDeclarationNo:'OLD',returnReference:'RT1',taxHandling:'原出口税务核对',basis:'同款价格',fileIds:['proof']}};

 // Omit workspaceRevision prop: falls back to context revision 0
 mountExport();
 await act(async()=>getByRole(host,'button',{name:'核对出口'}).click());
 const spec0=open.mock.calls[0][0];
 // Background advances revision to 5 before submit -> still sends 0
 bridge.value={...bridge.value,workspace:{id:'space-exp',revision:5}};
 mountExport();
 await expect(spec0.submit(payload)).rejects.toThrow('409');
 expect(run).toHaveBeenLastCalledWith(expectedCmd,{expectedRevision:0});
 // Retry keeps 0
 await spec0.submit(payload);
 expect(run).toHaveBeenLastCalledWith(expectedCmd,{expectedRevision:0});

 // Monotonic ack: receipt returned 3 while context regresses to 1 -> next open locks 3
 bridge.value={...bridge.value,workspace:{id:'space-exp',revision:1}};
 mountExport();
 await act(async()=>getByRole(host,'button',{name:'核对出口'}).click());
 const spec1=open.mock.calls[1][0];
 await spec1.submit(payload);
 expect(run).toHaveBeenLastCalledWith(expectedCmd,{expectedRevision:3});

 // Last call returned {} -> consumed 3 suppresses stale <= 3 (single-arg)
 bridge.value={...bridge.value,workspace:{id:'space-exp',revision:3}};
 mountExport();
 await act(async()=>getByRole(host,'button',{name:'核对出口'}).click());
 const spec2=open.mock.calls[2][0];
 await spec2.submit(payload);
 expect(run.mock.calls.at(-1)).toHaveLength(1);

 // Advance strictly to 4 -> clears consumed and sends 4
 bridge.value={...bridge.value,workspace:{id:'space-exp',revision:4}};
 mountExport();
 await act(async()=>getByRole(host,'button',{name:'核对出口'}).click());
 const spec3=open.mock.calls[3][0];
 await spec3.submit(payload);
 expect(run).toHaveBeenLastCalledWith(expectedCmd,{expectedRevision:4});

 // Scope switch rejects stale modal submit
 bridge.value={...bridge.value,workspace:{id:'space-exp-other',revision:1}};
 mountExport();
 await expect(spec3.submit(payload)).rejects.toThrow('当前账号或公司已变化');
});

it('W147-R2: ReplacementExportReviewBlock isolates late receipts across A->B->A and works under React.StrictMode',async()=>{
 exportState();
 const state=bridge.value.state;
 const open=vi.fn();
 let resolveLate!:(v:unknown)=>void;
 const run=vi.fn()
  .mockImplementationOnce(()=>new Promise(res=>{resolveLate=res;}))
  .mockResolvedValueOnce({revision:2});
 const mountStrict=()=>act(()=>root.render(<React.StrictMode><MistRoot><ToastProvider><ReplacementExportReviewBlock state={state} customs={state.fulfillment.customs[0]} can={true} busy={false} open={open} run={run}/></ToastProvider></MistRoot></React.StrictMode>));
 const payload={unitPrice:'90',originalDeclarationNo:'OLD',returnReference:'RT1',taxHandling:'原出口税务核对',basis:'同款价格',fileId:'proof'};
 const expectedCmd={type:'fulfillment.customs.reviewReplacement',payload:{id:'customs',orderId:'new',unitPrice:90,originalDeclarationNo:'OLD',returnReference:'RT1',taxHandling:'原出口税务核对',basis:'同款价格',fileIds:['proof']}};

 bridge.value={...bridge.value,workspace:{id:'space-race-a',revision:1}};
 mountStrict();
 await act(async()=>getByRole(host,'button',{name:'核对出口'}).click());
 const specA=open.mock.calls[0][0];
 const pendingA=specA.submit(payload);

 // Switch A -> B -> A before late receipt arrives
 bridge.value={...bridge.value,workspace:{id:'space-race-b',revision:8}};
 mountStrict();
 bridge.value={...bridge.value,workspace:{id:'space-race-a',revision:1}};
 mountStrict();
 await act(async()=>{resolveLate({revision:99});await pendingA;});

 // Late receipt (99) from old epoch must NOT poison returned A (still sends 1)
 await act(async()=>getByRole(host,'button',{name:'核对出口'}).click());
 const specReturnedA=open.mock.calls[1][0];
 await specReturnedA.submit(payload);
 expect(run).toHaveBeenLastCalledWith(expectedCmd,{expectedRevision:1});
});

it('W181-C: ClaimReplacementWork under React.StrictMode isolates late receipts across workspace/scope switches and keeps same-scope epoch valid',async()=>{
 const state=bridge.value.state;
 const claimA=state.platform.claims[0];
 const claimB={...structuredClone(claimA),id:'case-b',code:'CLM-B',dispositions:[{...structuredClone(claimA.dispositions[0]),id:'approved-replace-b'}]};
 const open=vi.fn();
 let resolveLate!:(v:unknown)=>void;
 const command=vi.fn()
  .mockImplementationOnce(()=>new Promise(res=>{resolveLate=res;}))
  .mockResolvedValueOnce({revision:8})
  .mockResolvedValueOnce({revision:4})
  .mockResolvedValueOnce({revision:5});
 const mountStrict=(claim:any)=>act(()=>root.render(<React.StrictMode><MistRoot><ToastProvider><ClaimReplacementWork state={state} claim={claim} canCreate={true} busy={false} open={open} command={command} onOrder={vi.fn()}/></ToastProvider></MistRoot></React.StrictMode>));
 const payload={due:'2026-11-01',incoterm:'CPT',deliveryPlace:'柏林',fileId:'proof'};
 const cmdFor=(dispId:string)=>({type:'platform.claim.replacement.createOrder',payload:{id:dispId,due:'2026-11-01',incoterm:'CPT',deliveryPlace:'柏林',confirmationFileIds:['proof']}});

 bridge.value={...bridge.value,workspace:{id:'ws-rep-a',revision:1}};
 mountStrict(claimA);
 await act(async()=>getByRole(host,'button',{name:'生成补发订单'}).click());
 const specA=open.mock.calls[0][0];
 const pendingA=specA.submit(payload);

 // Workspace switch A -> B -> A must use B's revision (8) and drop A's late receipt (99).
 bridge.value={...bridge.value,workspace:{id:'ws-rep-b',revision:8}};
 mountStrict(claimA);
 await act(async()=>getByRole(host,'button',{name:'生成补发订单'}).click());
 const specB=open.mock.calls[1][0];
 await specB.submit(payload);
 expect(command).toHaveBeenLastCalledWith(cmdFor('approved-replace'),{expectedRevision:8});

 bridge.value={...bridge.value,workspace:{id:'ws-rep-a',revision:1}};
 mountStrict(claimA);
 await act(async()=>{resolveLate({revision:99});await pendingA;});

 // Returned A must send 1 (not poisoned by 99).
 await act(async()=>getByRole(host,'button',{name:'生成补发订单'}).click());
 const specReturnedA=open.mock.calls[2][0];
 await specReturnedA.submit(payload);
 expect(command).toHaveBeenLastCalledWith(cmdFor('approved-replace'),{expectedRevision:1});

 // Same-scope receipt 4 advances liveRevision under StrictMode.
 await act(async()=>getByRole(host,'button',{name:'生成补发订单'}).click());
 const specAdvanced=open.mock.calls[3][0];
 await specAdvanced.submit(payload);
 expect(command).toHaveBeenLastCalledWith(cmdFor('approved-replace'),{expectedRevision:4});

 // Scope switch within same workspace also switches claim cleanly without leaking stale epoch.
 mountStrict(claimB);
 expect(open).toHaveBeenCalledTimes(4);
});
