// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {getByRole,queryByRole} from '@testing-library/dom';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../../services/interfaceLanguage';
import {createMistState} from '../../../../../server/src/shared/mistWorkspace';
import type {FulfillmentShipment} from '../../../../../server/src/shared/mistFulfillment';
import {Nav} from '../../nav';
const store=vi.hoisted(()=>({workspace:{id:'company-a'},state:null as ReturnType<typeof createMistState>|null,saving:false,pending:null as any,run:vi.fn(),uploadFile:vi.fn(),downloadFile:vi.fn(),recover:vi.fn(),commandRecovery:null as any}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>store}));
vi.mock('../../runtime/auth',()=>({useMistSession:()=>({user:{id:'ops'},sessionKey:'ops',hasPermission:()=>true}),useOptionalMistSession:()=>({user:{id:'ops'},sessionKey:'ops',hasPermission:()=>true})}));
import {ShipmentDepartureDialog} from './ShipmentDepartureDialog';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLElement,root:Root,shipment:FulfillmentShipment;const close=vi.fn();
const render=()=>act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'shipments',id:'shipment'},go:vi.fn(),theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><ShipmentDepartureDialog shipment={shipment} onClose={close}/></Nav.Provider></ToastProvider></MistRoot>));
beforeEach(()=>{vi.clearAllMocks();store.workspace={id:'company-a'};store.pending=null;store.commandRecovery=null;store.state=createMistState({id:()=>crypto.randomUUID(),now:'2026-11-13T12:00:00Z',actorName:'后勤',actorId:'ops'} as any,'empty');shipment={id:'shipment',code:'SHP',customerId:'customer',customer:'Customer',domain:'garment',consignee:'Customer',mode:'sea',portOfLoading:'上海',portOfDischarge:'目的港',incoterm:'FOB',plannedDate:'2026-11-13',booking:'BOOK',lines:[],note:'',fileIds:[],state:'ready',requestedBy:'业务',requesterId:'sales',createdAt:'2026-11-13T10:00:00Z'};store.state.fulfillment.shipments=[structuredClone(shipment)];host=document.createElement('div');document.body.appendChild(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});
it('dismisses a stale departure form after the confirmed current record has departed, without submitting again',async()=>{
 store.run.mockImplementationOnce(async(command:any)=>{store.pending={workspaceId:'company-a',actorId:'ops',requestId:'original',kind:'command',command};throw new Error('服务器不可达或超时，请检查网络');});render();
 const input=getByRole(document.body,'textbox',{name:'实际离港 / 起飞依据'}) as HTMLTextAreaElement;
 act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(input,'已核对承运人离港通知');input.dispatchEvent(new Event('input',{bubbles:true}));});
 await act(async()=>getByRole(document.body,'button',{name:'登记离港'}).click());expect(document.body.textContent).toContain('离港结果待核对');expect(close).not.toHaveBeenCalled();
 store.pending=null;store.state!.fulfillment.shipments[0].state='departed';render();expect(close).toHaveBeenCalledTimes(1);expect(store.run).toHaveBeenCalledTimes(1);
});
it('keeps the form for a still-ready source when an unrelated record or acknowledgement changes',()=>{
 render();store.state!.fulfillment.shipments.push({...shipment,id:'another',state:'departed'});store.commandRecovery={workspaceId:'company-a',actorId:'ops',requestId:'unrelated',revision:2};render();expect(close).not.toHaveBeenCalled();expect(store.run).not.toHaveBeenCalled();
});
it('dismisses the old company form without writing when the company changes',()=>{render();store.workspace={id:'company-b'};render();expect(close).toHaveBeenCalledTimes(1);expect(store.run).not.toHaveBeenCalled();});
it('dismisses a source which is no longer visible without retaining an actionable stale form',()=>{render();store.state!.fulfillment.shipments=[];render();expect(close).toHaveBeenCalledTimes(1);expect(store.run).not.toHaveBeenCalled();});
it('dismisses previously complete source data when the current scope only exposes part of the shipment',()=>{render();store.state!.fulfillment.shipments[0].hiddenCount=1;render();expect(close).toHaveBeenCalledTimes(1);expect(store.run).not.toHaveBeenCalled();});
it('dismisses the stale departure form when the source has been cancelled',()=>{render();store.state!.fulfillment.shipments[0].state='cancelled';render();expect(close).toHaveBeenCalledTimes(1);expect(store.run).not.toHaveBeenCalled();});
it('W80-Fix-A B2: renders domestic dispatch wording when domestic prop is true',()=>{
 act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'shipments',id:'shipment'},go:vi.fn(),theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><ShipmentDepartureDialog shipment={{...shipment,tradeScope:'domestic'}} domestic onClose={close}/></Nav.Provider></ToastProvider></MistRoot>));
 expect(document.body.textContent).toContain('登记实际发货');
 expect(document.body.textContent).toContain('实际发货时间');
 expect(document.body.textContent).toContain('实际发货依据');
 expect(document.body.textContent).toContain('上传发货凭证或物流单据');
 expect(document.body.textContent).not.toContain('ATD');
 expect(document.body.textContent).not.toContain('离港');
 expect(document.body.textContent).not.toContain('起飞');
 expect(getByRole(document.body,'button',{name:'登记发货'})).toBeTruthy();
 expect(document.body.querySelector('[data-ai-guide="shipment-departure.time"]')).toBeTruthy();
 expect(document.body.querySelector('[data-ai-guide="shipment-departure.basis"]')).toBeTruthy();
 expect(document.body.querySelector('[data-ai-guide="shipment-departure.evidence"]')).toBeTruthy();
 expect(document.body.querySelector('[data-ai-guide="shipment-departure.submit"]')).toBeTruthy();
});
it('W116: guards unsaved changes on cancel/close/esc/scrim, supports upload and time dirty checks, and bypasses guard on submit success',async()=>{
 render();
 // Clean dialog closes directly without confirm dialog
 act(()=>getByRole(document.body,'button',{name:'取消'}).click());
 expect(queryByRole(document.body,'dialog',{name:'离开此页面？'})).toBeNull();
 expect(close).toHaveBeenCalledTimes(1);

 // Dirty evidence: cancel -> stay keeps input -> close -> discard calls onClose
 close.mockClear();
 act(()=>root.unmount());
 root=createRoot(host);
 render();
 const basis=getByRole(document.body,'textbox',{name:'实际离港 / 起飞依据'}) as HTMLTextAreaElement;
 act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(basis,'已核对承运人离港通知');basis.dispatchEvent(new Event('input',{bubbles:true}));});
 act(()=>getByRole(document.body,'button',{name:'取消'}).click());
 expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
 expect(close).not.toHaveBeenCalled();
 act(()=>getByRole(document.body,'button',{name:'继续编辑'}).click());
 expect(queryByRole(document.body,'dialog',{name:'离开此页面？'})).toBeNull();
 expect(basis.value).toBe('已核对承运人离港通知');

 // Close icon button also guarded
 act(()=>getByRole(document.body,'button',{name:'关闭'}).click());
 expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
 act(()=>getByRole(document.body,'button',{name:'继续编辑'}).click());

 // Esc key guarded
 act(()=>{document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));});
 expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
 act(()=>getByRole(document.body,'button',{name:'继续编辑'}).click());

 // Scrim click guarded, confirm discards
 const scrims=document.body.querySelectorAll('.mist-scrim');
 act(()=>{(scrims[scrims.length-1] as HTMLElement).click();});
 expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
 act(()=>getByRole(document.body,'button',{name:'放弃更改离开'}).click());
 expect(close).toHaveBeenCalledTimes(1);

 // Dirty attachment upload triggers unsaved guard
 close.mockClear();
 store.uploadFile.mockResolvedValueOnce({id:'file-new',name:'proof.pdf',size:128,mime:'application/pdf'});
 act(()=>root.unmount());
 root=createRoot(host);
 render();
 const fileInput=document.body.querySelector('input[type="file"]') as HTMLInputElement;
 const file=new File(['proof'],'proof.pdf',{type:'application/pdf'});
 await act(async()=>{Object.defineProperty(fileInput,'files',{value:[file],configurable:true});fileInput.dispatchEvent(new Event('change',{bubbles:true}));});
 act(()=>getByRole(document.body,'button',{name:'取消'}).click());
 expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
 act(()=>getByRole(document.body,'button',{name:'放弃更改离开'}).click());
 expect(close).toHaveBeenCalledTimes(1);

 // Dirty time triggers guard; reverting clears guard
 close.mockClear();
 act(()=>root.unmount());
 root=createRoot(host);
 render();
 const timeInput=document.body.querySelector('input[type="datetime-local"]') as HTMLInputElement;
 const initialAt=timeInput.value;
 act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(timeInput,'2026-11-14T08:30');timeInput.dispatchEvent(new Event('input',{bubbles:true}));});
 act(()=>getByRole(document.body,'button',{name:'取消'}).click());
 expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
 act(()=>getByRole(document.body,'button',{name:'继续编辑'}).click());
 act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(timeInput,initialAt);timeInput.dispatchEvent(new Event('input',{bubbles:true}));});
 act(()=>getByRole(document.body,'button',{name:'取消'}).click());
 expect(queryByRole(document.body,'dialog',{name:'离开此页面？'})).toBeNull();
 expect(close).toHaveBeenCalledTimes(1);

 // Submit success bypasses unsaved guard directly
 close.mockClear();
 store.run.mockResolvedValueOnce({});
 act(()=>root.unmount());
 root=createRoot(host);
 render();
 const basis2=getByRole(document.body,'textbox',{name:'实际离港 / 起飞依据'}) as HTMLTextAreaElement;
 act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(basis2,'承运人确认离港');basis2.dispatchEvent(new Event('input',{bubbles:true}));});
 await act(async()=>getByRole(document.body,'button',{name:'登记离港'}).click());
 expect(store.run).toHaveBeenCalledTimes(1);
 expect(queryByRole(document.body,'dialog',{name:'离开此页面？'})).toBeNull();
 expect(close).toHaveBeenCalledTimes(1);
});

it('W116-RT: keeps unsaved guard active after ordinary submit failure, cleanly dismisses on invalidSource while confirm is open, and blocks close while uploading',async()=>{
 // 1. Ordinary submit failure (no workspace.pending) keeps unsaved guard active
 store.run.mockRejectedValueOnce(new Error('网络错误'));
 render();
 const basis=getByRole(document.body,'textbox',{name:'实际离港 / 起飞依据'}) as HTMLTextAreaElement;
 act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(basis,'已核对离港单');basis.dispatchEvent(new Event('input',{bubbles:true}));});
 await act(async()=>getByRole(document.body,'button',{name:'登记离港'}).click());
 expect(document.body.textContent).toContain('离港记录未保存');
 expect(close).not.toHaveBeenCalled();
 act(()=>getByRole(document.body,'button',{name:'取消'}).click());
 expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
 act(()=>getByRole(document.body,'button',{name:'继续编辑'}).click());
 act(()=>getByRole(document.body,'button',{name:'关闭'}).click());
 expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
 act(()=>getByRole(document.body,'button',{name:'继续编辑'}).click());
 act(()=>{document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));});
 expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();

 // 2. While dirty AND confirm dialog is open, invalidSource auto-closes and unmounts confirm dialog
 store.state!.fulfillment.shipments[0].state='departed';
 render();
 expect(close).toHaveBeenCalledTimes(1);
 expect(queryByRole(document.body,'dialog',{name:'离开此页面？'})).toBeNull();

 // 3. Attachment upload in progress blocks cancel/Esc/scrim without opening confirm dialog
 close.mockClear();
 store.state!.fulfillment.shipments[0].state='ready';
 let resolveUpload!: (v:any)=>void;
 store.uploadFile.mockImplementationOnce(()=>new Promise(resolve=>{resolveUpload=resolve;}));
 act(()=>root.unmount());
 root=createRoot(host);
 render();
 const fileInput=document.body.querySelector('input[type="file"]') as HTMLInputElement;
 const file=new File(['proof'],'proof.pdf',{type:'application/pdf'});
 act(()=>{Object.defineProperty(fileInput,'files',{value:[file],configurable:true});fileInput.dispatchEvent(new Event('change',{bubbles:true}));});
 expect((getByRole(document.body,'button',{name:'取消'}) as HTMLButtonElement).disabled).toBe(true);
 act(()=>{getByRole(document.body,'button',{name:'取消'}).click();});
 act(()=>{document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));});
 const scrims=document.body.querySelectorAll('.mist-scrim');
 act(()=>{(scrims[scrims.length-1] as HTMLElement).click();});
 expect(queryByRole(document.body,'dialog',{name:'离开此页面？'})).toBeNull();
 expect(close).not.toHaveBeenCalled();
 await act(async()=>{resolveUpload({id:'file-done',name:'proof.pdf',size:128,mime:'application/pdf'});});
});
it('W96 #21: translates failure message via uiText when rendering Banner',async()=>{
 const {ensureEnglishCatalogue,setInterfaceLanguage}=await import('../../../../../services/interfaceLanguage');
 try{
  await act(async()=>{await ensureEnglishCatalogue();setInterfaceLanguage('en-US');});
  store.run.mockRejectedValueOnce(new Error('离港记录未保存'));
  render();
  const input=getByRole(document.body,'textbox',{name:/Actual departure/i}) as HTMLTextAreaElement;
  act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(input,'Carrier confirmed');input.dispatchEvent(new Event('input',{bubbles:true}));});
  await act(async()=>getByRole(document.body,'button',{name:/Record departure/i}).click());
  expect(document.body.textContent).toContain('Departure was not saved');
  expect(document.body.textContent).not.toContain('离港记录未保存');
 }finally{
  act(()=>setInterfaceLanguage('zh-CN'));
  localStorage.removeItem('bambook.device.locale');
 }
});

it('W122 S8: blocks departure submit when another operator adds or removes shipment attachments after dialog open',async()=>{
 shipment={...shipment,fileIds:['f1']};
 store.state!.fulfillment.shipments=[structuredClone(shipment)];
 render();
 const basis=getByRole(document.body,'textbox',{name:'实际离港 / 起飞依据'}) as HTMLTextAreaElement;
 act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(basis,'已核对承运人离港通知');basis.dispatchEvent(new Event('input',{bubbles:true}));});

 // Another operator adds f2
 store.state={...store.state!,fulfillment:{...store.state!.fulfillment,shipments:[{...shipment,fileIds:['f1','f2']}]}};
 render();
 await act(async()=>getByRole(document.body,'button',{name:'登记离港'}).click());
 expect(store.run).not.toHaveBeenCalled();
 expect(document.body.textContent).toContain('出运附件已更新，请重新打开后核对');
 expect(close).not.toHaveBeenCalled();

 // Another operator removes f1
 store.state={...store.state!,fulfillment:{...store.state!.fulfillment,shipments:[{...shipment,fileIds:[]}]}};
 render();
 await act(async()=>getByRole(document.body,'button',{name:'登记离港'}).click());
 expect(store.run).not.toHaveBeenCalled();
 expect(document.body.textContent).toContain('出运附件已更新，请重新打开后核对');

 // Same attachment set (even reordered) proceeds normally
 store.run.mockResolvedValueOnce({});
 store.state={...store.state!,fulfillment:{...store.state!.fulfillment,shipments:[{...shipment,fileIds:['f1']}]}};
 render();
 await act(async()=>getByRole(document.body,'button',{name:'登记离港'}).click());
 expect(store.run).toHaveBeenCalledTimes(1);
 expect(close).toHaveBeenCalledTimes(1);
});

it('W122 RT S8: allows multi-element reorder, duplicate dedupe, user own attachment draft edits, and uses domestic wording',async()=>{
 // 1. Multi-element reorder & duplicate dedupe do not false-block
 close.mockClear();store.run.mockReset();store.run.mockResolvedValueOnce({});
 shipment={...shipment,fileIds:['f1','f2','f1']};
 store.state={...store.state!,fulfillment:{...store.state!.fulfillment,shipments:[structuredClone(shipment)]}};
 act(()=>root.unmount());root=createRoot(host);render();
 const basis=getByRole(document.body,'textbox',{name:'实际离港 / 起飞依据'}) as HTMLTextAreaElement;
 act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(basis,'已核对承运人离港通知');basis.dispatchEvent(new Event('input',{bubbles:true}));});
 store.state={...store.state!,fulfillment:{...store.state!.fulfillment,shipments:[{...shipment,fileIds:['f2','f1']}]}};
 render();
 await act(async()=>getByRole(document.body,'button',{name:'登记离港'}).click());
 expect(store.run).toHaveBeenCalledTimes(1);
 expect(close).toHaveBeenCalledTimes(1);

 // 2. User uploading own draft attachment while server baseline is unchanged proceeds normally
 close.mockClear();store.run.mockReset();store.run.mockResolvedValueOnce({});
 store.uploadFile.mockResolvedValueOnce({id:'f-user',name:'user.pdf',size:64,mime:'application/pdf'});
 shipment={...shipment,fileIds:['f1']};
 store.state={...store.state!,fulfillment:{...store.state!.fulfillment,shipments:[structuredClone(shipment)]}};
 act(()=>root.unmount());root=createRoot(host);render();
 const basis2=getByRole(document.body,'textbox',{name:'实际离港 / 起飞依据'}) as HTMLTextAreaElement;
 act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(basis2,'上传新凭据后离港');basis2.dispatchEvent(new Event('input',{bubbles:true}));});
 const fileInput=document.body.querySelector('input[type="file"]') as HTMLInputElement;
 const file=new File(['proof'],'user.pdf',{type:'application/pdf'});
 await act(async()=>{Object.defineProperty(fileInput,'files',{value:[file],configurable:true});fileInput.dispatchEvent(new Event('change',{bubbles:true}));});
 await act(async()=>getByRole(document.body,'button',{name:'登记离港'}).click());
 expect(store.run).toHaveBeenCalledTimes(1);
 expect(close).toHaveBeenCalledTimes(1);

 // 3. Domestic shipment shows domestic conflict wording
 close.mockClear();store.run.mockReset();
 shipment={...shipment,tradeScope:'domestic',fileIds:['f1']};
 store.state={...store.state!,fulfillment:{...store.state!.fulfillment,shipments:[structuredClone(shipment)]}};
 act(()=>root.unmount());root=createRoot(host);
 act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'shipments',id:'shipment'},go:vi.fn(),theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><ShipmentDepartureDialog shipment={shipment} domestic onClose={close}/></Nav.Provider></ToastProvider></MistRoot>));
 const basis3=getByRole(document.body,'textbox',{name:'实际发货依据'}) as HTMLTextAreaElement;
 act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(basis3,'内销发货依据');basis3.dispatchEvent(new Event('input',{bubbles:true}));});
 store.state={...store.state!,fulfillment:{...store.state!.fulfillment,shipments:[{...shipment,fileIds:['f1','f-other']}]}};
 act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'shipments',id:'shipment'},go:vi.fn(),theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><ShipmentDepartureDialog shipment={shipment} domestic onClose={close}/></Nav.Provider></ToastProvider></MistRoot>));
 await act(async()=>getByRole(document.body,'button',{name:'登记发货'}).click());
 expect(store.run).not.toHaveBeenCalled();
 expect(document.body.textContent).toContain('发货附件已更新，请重新打开后核对');
 expect(document.body.textContent).not.toContain('出运附件已更新');
});

it('W144: locks opened expectedRevision against background advance, keeps it on retry, supports 0, and omits invalid/missing revision',async()=>{
 // 1. Captures opened revision (5), stays 5 after background advance (9), preserves on failure retry
 store.workspace={id:'company-a',revision:5} as any;
 store.run.mockRejectedValueOnce(new Error('409 conflict'));
 store.run.mockResolvedValueOnce({});
 render();
 const basis=getByRole(document.body,'textbox',{name:'实际离港 / 起飞依据'}) as HTMLTextAreaElement;
 act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(basis,'开航通知');basis.dispatchEvent(new Event('input',{bubbles:true}));});
 store.workspace={id:'company-a',revision:9} as any;
 render();
 await act(async()=>getByRole(document.body,'button',{name:'登记离港'}).click());
 expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({type:'fulfillment.shipments.depart'}),{expectedRevision:5});
 expect(close).not.toHaveBeenCalled();
 await act(async()=>getByRole(document.body,'button',{name:'登记离港'}).click());
 expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({type:'fulfillment.shipments.depart'}),{expectedRevision:5});
 expect(close).toHaveBeenCalledTimes(1);

 // 2. Supports revision 0 boundary explicitly
 close.mockClear();store.run.mockReset();store.run.mockResolvedValueOnce({});
 store.workspace={id:'company-a',revision:0} as any;
 act(()=>root.unmount());root=createRoot(host);render();
 const basisZero=getByRole(document.body,'textbox',{name:'实际离港 / 起飞依据'}) as HTMLTextAreaElement;
 act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(basisZero,'零版本离港');basisZero.dispatchEvent(new Event('input',{bubbles:true}));});
 await act(async()=>getByRole(document.body,'button',{name:'登记离港'}).click());
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.shipments.depart'}),{expectedRevision:0});

 // 3. Missing or invalid revision omits second arg (legacy mock compatibility)
 for (const badRev of [undefined,-1,Number.NaN,1.5]) {
  close.mockClear();store.run.mockReset();store.run.mockResolvedValueOnce({});
  store.workspace=(badRev===undefined?{id:'company-a'}:{id:'company-a',revision:badRev}) as any;
  act(()=>root.unmount());root=createRoot(host);render();
  const input=getByRole(document.body,'textbox',{name:'实际离港 / 起飞依据'}) as HTMLTextAreaElement;
  act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(input,'兼容旧版');input.dispatchEvent(new Event('input',{bubbles:true}));});
  await act(async()=>getByRole(document.body,'button',{name:'登记离港'}).click());
  expect(store.run).toHaveBeenCalledTimes(1);
  expect(store.run.mock.calls[0]).toHaveLength(1);
 }
});

it('W144 R2: does not recapture openedRevisionRef and drops in-flight receipt when workspace.id changes with identical shipment.id',async()=>{
 let resolveRun!:(value:unknown)=>void;
 store.workspace={id:'company-a',revision:5} as any;
 store.run.mockImplementationOnce(()=>new Promise(resolve=>{resolveRun=resolve;}));
 render();
 const basis=getByRole(document.body,'textbox',{name:'实际离港 / 起飞依据'}) as HTMLTextAreaElement;
 act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(basis,'飞行中切换公司');basis.dispatchEvent(new Event('input',{bubbles:true}));});
 const submitButton=getByRole(document.body,'button',{name:'登记离港'});
 await act(async()=>{submitButton.click();});
 expect(store.run).toHaveBeenCalledTimes(1);
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.shipments.depart'}),{expectedRevision:5});

 // Switch workspace while shipment.id is unchanged: invalidSource closes dialog once
 store.workspace={id:'company-b',revision:12} as any;
 render();
 expect(close).toHaveBeenCalledTimes(1);

 // Resolve old in-flight receipt after workspace switch: must NOT call onClose again
 await act(async()=>{resolveRun({revision:6,result:{}});});
 expect(close).toHaveBeenCalledTimes(1);
});

it('W178: renders unmatched dynamic departure error verbatim in en-US without double uiText wrapping',async()=>{
 await ensureEnglishCatalogue();
 setInterfaceLanguage('en-US');
 try{
  store.run.mockRejectedValueOnce(new Error('未登记特殊原因-178'));
  render();
  const basis=getByRole(document.body,'textbox',{name:/Actual departure/i}) as HTMLTextAreaElement;
  act(()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(basis,'carrier notice');basis.dispatchEvent(new Event('input',{bubbles:true}));});
  await act(async()=>getByRole(document.body,'button',{name:/Record departure/i}).click());
  const alert=getByRole(document.body,'alert');
  expect(alert.textContent).toContain('未登记特殊原因-178');
  expect(alert.textContent).toContain('Departure was not saved');
 }finally{
  act(()=>setInterfaceLanguage('zh-CN'));
  localStorage.removeItem('bambook.device.locale');
 }
});
