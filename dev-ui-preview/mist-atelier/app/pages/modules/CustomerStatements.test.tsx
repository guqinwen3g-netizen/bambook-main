// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {getByRole,getAllByRole,within} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {createMistState} from '../../../../../server/src/shared/mistWorkspace';
import {customerStatementBlocker} from '../../../../../server/src/shared/mistCustomerStatement';
const bridge=vi.hoisted(()=>({value:null as any,userId:'reader',canWrite:false,sessionKey:'s1'}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>bridge.value}));
vi.mock('../../runtime/auth',()=>{const useMistSession=()=>({sessionKey:bridge.sessionKey,user:{id:bridge.userId},hasPermission:(p:string)=>p==='relations:read'||(bridge.canWrite&&p==='invoices:write')});return{useMistSession,useOptionalMistSession:useMistSession};});
import {CustomerStatementCard} from './CustomerStatements';
let host:HTMLElement,root:Root;
const number=(i:number)=>'SOA-2026-'+String(i).padStart(4,'0');
function history(count=9,sameTime=false,customerId='customer'){
 const state=createMistState({id:()=>'',now:'2026-11-13T12:00:00Z',actorName:'Finance'},'empty');state.customers=[{id:customerId,name:'Customer'}] as any;
 state.customerStatements=Array.from({length:count},(_,index)=>{const i=index+1;return{id:'statement-'+i,customerId,statementNo:number(i),seq:i,fileId:'file-'+i,fileName:number(i)+'.pdf',asOf:'2026-11-13',generatedAt:sameTime?'2026-11-13T12:00:00Z':new Date(Date.UTC(2026,10,13,12,i)).toISOString(),generatedBy:'Finance',totals:[{currency:'USD',net:'10.00'}]} as any;});
 state.files=state.customerStatements.map(row=>({id:row.fileId,name:row.fileName,mimeType:'application/pdf',size:20,storageKey:'workspace/'+row.fileId,createdAt:row.generatedAt}));return state;
}
const render=(customerId='customer')=>act(()=>root.render(<MistRoot><ToastProvider><CustomerStatementCard customerId={customerId}/></ToastProvider></MistRoot>));
const rows=()=>getAllByRole(getByRole(host,'list',{name:'已生成的客户对账单',exact:true}),'listitem');
const more=()=>act(()=>getByRole(host,'button',{name:'更多记录',exact:true}).click());
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;bridge.userId='reader';bridge.canWrite=false;bridge.sessionKey='s1';bridge.value={workspace:{id:'workspace'},state:history(),saving:false,pending:null,run:vi.fn(),downloadFile:vi.fn().mockResolvedValue(undefined)};host=document.createElement('div');document.body.appendChild(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});
it('keeps an archive older than eight records reachable and downloads its existing file without generating a replacement',async()=>{
 const before=structuredClone(bridge.value.state.customerStatements);render();expect(rows()).toHaveLength(8);expect(host.textContent).not.toContain(number(1));more();expect(rows()).toHaveLength(9);expect(()=>getByRole(host,'button',{name:'更多记录',exact:true})).toThrow();
 const old=rows().find(row=>row.textContent?.includes(number(1)))!;await act(async()=>within(old).getByRole('button',{name:'下载',exact:true}).click());expect(bridge.value.downloadFile).toHaveBeenCalledWith(bridge.value.state.files[0]);expect(bridge.value.run).not.toHaveBeenCalled();expect(bridge.value.state.customerStatements).toEqual(before);act(()=>getByRole(host,'button',{name:'收起记录',exact:true}).click());expect(rows()).toHaveLength(8);
});
it('orders same-clock archives by their sequence so a newly generated statement appears first',()=>{
 bridge.value.state=history(9,true);render();expect(rows()[0].textContent).toContain(number(9));expect(host.textContent).not.toContain(number(1));const button=getByRole(host,'button',{name:'更多记录',exact:true});button.focus();more();expect(rows().at(-1)!.textContent).toContain(number(1));expect(document.activeElement).toBe(button);expect(button.textContent).toBe('收起记录');
});
it.each(['company','customer','account'])('resets expanded history when the current %s changes',change=>{
 render();more();expect(rows()).toHaveLength(9);let customerId='customer';
 if(change==='company')bridge.value.workspace={id:'new-workspace'};
 if(change==='customer'){customerId='new-customer';bridge.value.state=history(9,false,customerId);}
 if(change==='account')bridge.userId='new-reader';
 render(customerId);expect(rows()).toHaveLength(8);expect(getByRole(host,'button',{name:'更多记录',exact:true})).toBeTruthy();expect(bridge.value.run).not.toHaveBeenCalled();
});
it('expands authorized partial summaries without exposing a full-document download',()=>{
 const state=history(10);state.partialStatements=state.customerStatements!.map(row=>({id:row.id,customerId:row.customerId,statementNo:row.statementNo,asOf:row.asOf,hiddenCount:1,sections:[{currency:'USD',lines:[{invoiceId:'visible-invoice',code:'VISIBLE',open:'5.00'}],hiddenCount:1}]})) as any;state.customerStatements=[];state.files=[];bridge.value.state=state;
 render();expect(rows()).toHaveLength(8);more();expect(rows()).toHaveLength(10);expect(host.textContent).toContain('部分可见');expect(()=>getByRole(host,'button',{name:'下载',exact:true})).toThrow();expect(bridge.value.run).not.toHaveBeenCalled();expect(bridge.value.downloadFile).not.toHaveBeenCalled();
});
it('closes the pre-opened blank popup window when opening a statement fails with a network error',async()=>{
 const fakeWin={close:vi.fn(),location:{href:''}} as unknown as Window;
 const openSpy=vi.spyOn(window,'open').mockReturnValue(fakeWin);
 const fetchSpy=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('网络中断'));
 bridge.value.fileUrl=(file:{id:string})=>`/api/files/${file.id}`;
 try{
  render();
  await act(async()=>{within(rows()[0]).getByRole('button',{name:'打开',exact:true}).click();await Promise.resolve();await Promise.resolve();});
  expect(openSpy).toHaveBeenCalledWith('','_blank');
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  expect(fakeWin.close).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain('网络中断');
 }finally{
  openSpy.mockRestore();
  fetchSpy.mockRestore();
 }
});
it('W92-B2: catches funding projection errors in UI blocker without crashing while keeping server blocker strict',()=>{
 const state=createMistState({id:()=>'',now:'2026-11-13T12:00:00Z',actorName:'Finance'},'empty') as any;
 state.settings.companyProfile={legalName:'雾织贸易'};
 state.customers=[{id:'c-bad',name:'异常归属客户'}];
 state.orders=[{id:'o-bad',code:'SO-BAD',customerId:'c-bad',customer:'异常归属客户',currency:'USD',state:'生产中',governance:{status:'approved'}}];
 state.invoices=[{id:'i-bad',code:'CI-BAD',orderId:'o-bad',customerId:'c-bad',currency:'USD',amount:100,open:100,issuedAt:'2026-11-01',due:'2026-12-01'}];
 state.receipts=[{id:'r-bad',code:'RC-BAD',date:'2026-11-02',payer:'异常归属客户',currency:'USD',amount:50,remaining:50,ref:'OV',state:'unmatched'}];
 state.orderFunding={assignments:[{id:'fa-over',receiptId:'r-bad',customerId:'c-bad',orderId:null,amount:80,currency:'USD',note:'异常超额归属',state:'active',createdAt:'2026-11-02T00:00:00Z',updatedAt:'2026-11-02T00:00:00Z',actor:'Finance',history:[]}]};
 expect(()=>customerStatementBlocker(state,'c-bad','2026-11-13')).toThrow('到账资金归属与核销不一致');
 bridge.canWrite=true;
 bridge.value={...bridge.value,state};
 expect(()=>render('c-bad')).not.toThrow();
 expect(host.textContent).toContain('到账资金归属与核销不一致');
 expect((getByRole(host,'button',{name:'生成对账单',exact:true}) as HTMLButtonElement).disabled).toBe(true);
});
it('W92-S7: guards generate against double-clicks and workspace saving/pending, and formats finite/non-finite amounts safely',async()=>{
 const state=createMistState({id:()=>'',now:'2026-11-13T12:00:00Z',actorName:'Finance'},'empty') as any;
 state.settings.companyProfile={legalName:'雾织贸易'};
 state.customers=[{id:'c-ok',name:'正常客户'}];
 state.orders=[{id:'o-ok',code:'SO-OK',customerId:'c-ok',customer:'正常客户',currency:'USD',state:'生产中',governance:{status:'approved'}}];
 state.invoices=[{id:'i-ok',code:'CI-OK',orderId:'o-ok',customerId:'c-ok',currency:'USD',amount:100,open:100,issuedAt:'2026-11-01',due:'2026-12-01'}];
 state.customerStatements=[{id:'s-nan',customerId:'c-ok',statementNo:'SOA-2026-0001',seq:1,fileId:'f-nan',fileName:'s.pdf',asOf:'2026-11-13',generatedAt:'2026-11-13T04:05:00Z',generatedBy:'Finance',totals:[{currency:'USD',net:'not-a-num'},{currency:'EUR',net:'   '},{currency:'GBP',net:'-0.00'}]}];
 state.partialStatements=[{id:'p-1',customerId:'c-ok',statementNo:'SOA-2026-0002',asOf:'2026-11-13',hiddenCount:1,sections:[{currency:'USD',lines:[{invoiceId:'i-ok',code:'CI-OK',open:'1234.5'}],hiddenCount:1}]}];
 state.files=[{id:'f-nan',name:'s.pdf',mimeType:'application/pdf',size:10,storageKey:'k',createdAt:'2026-11-13T04:05:00Z'}];
 bridge.canWrite=true;
 let finish!:()=>void;
 const run=vi.fn(()=>new Promise<void>(r=>{finish=r;}));
 bridge.value={...bridge.value,state,run,saving:false,pending:null};
 render('c-ok');
 expect(host.textContent).toContain('净欠 — USD');
 expect(host.textContent).toContain('净欠 — EUR');
 expect(host.textContent).toContain('净欠 0.00 GBP');
 expect(host.textContent).not.toContain('-0.00 GBP');
 expect(host.textContent).toContain('1,234.50 USD');
 const gen=getByRole(host,'button',{name:'生成对账单',exact:true}) as HTMLButtonElement;
 await act(async()=>{gen.click();gen.click();});
 expect(run).toHaveBeenCalledTimes(1);
 await act(async()=>{finish();});
 bridge.value={...bridge.value,state,run,saving:true,pending:null};
 render('c-ok');
 expect((getByRole(host,'button',{name:'生成对账单',exact:true}) as HTMLButtonElement).disabled).toBe(true);
});

it('W147 Pack A: CustomerStatementCard 携带 expectedRevision、0 边界、consumedRevision 防重放、单调推进与 A->B->C 无死锁',async()=>{
 const state=createMistState({id:()=>'',now:'2026-11-13T12:00:00Z',actorName:'Finance'},'empty') as any;
 state.settings.companyProfile={legalName:'雾织贸易'};
 state.customers=[{id:'c-ok',name:'正常客户'}];
 state.orders=[{id:'o-ok',code:'SO-OK',customerId:'c-ok',customer:'正常客户',currency:'USD',state:'生产中',governance:{status:'approved'}}];
 state.invoices=[{id:'i-ok',code:'CI-OK',orderId:'o-ok',customerId:'c-ok',currency:'USD',amount:100,open:100,issuedAt:'2026-11-01',due:'2026-12-01'}];
 bridge.canWrite=true;
 const run=vi.fn();
 // 1) revision === 0 -> expectedRevision: 0，失败后重试仍发 0
 bridge.value={...bridge.value,workspace:{id:'ws-s-1',revision:0},state,run,saving:false,pending:null};
 render('c-ok');
 run.mockRejectedValueOnce(new Error('生成失败'));
 await act(async()=>getByRole(host,'button',{name:'生成对账单',exact:true}).click());
 expect(run).toHaveBeenLastCalledWith({type:'finance.statement.generate',payload:{customerId:'c-ok'}},{expectedRevision:0});
 // 成功后回执无 revision -> consumedRevision=0
 run.mockResolvedValueOnce({result:{id:'st-1'}});
 await act(async()=>getByRole(host,'button',{name:'生成对账单',exact:true}).click());
 expect(run).toHaveBeenLastCalledWith({type:'finance.statement.generate',payload:{customerId:'c-ok'}},{expectedRevision:0});
 // prop 仍停留在 0 -> 省略 expectedRevision（单参调用）
 run.mockResolvedValueOnce({revision:5,result:{id:'st-2'}});
 await act(async()=>getByRole(host,'button',{name:'生成对账单',exact:true}).click());
 expect(run.mock.calls.at(-1)).toEqual([{type:'finance.statement.generate',payload:{customerId:'c-ok'}}]);
 // prop 滞后于 ack 5（仍为 2） -> 单调发 5
 bridge.value={...bridge.value,workspace:{id:'ws-s-1',revision:2},state,run,saving:false,pending:null};
 render('c-ok');
 run.mockResolvedValueOnce({revision:6,result:{id:'st-3'}});
 await act(async()=>getByRole(host,'button',{name:'生成对账单',exact:true}).click());
 expect(run).toHaveBeenLastCalledWith({type:'finance.statement.generate',payload:{customerId:'c-ok'}},{expectedRevision:5});
 // 2) A -> B -> C 切作用域期间旧请求未决，不得死锁 C
 let finishStale!:(v:unknown)=>void;
 run.mockImplementationOnce(()=>new Promise(r=>{finishStale=r;}));
 await act(async()=>getByRole(host,'button',{name:'生成对账单',exact:true}).click());
 bridge.value={...bridge.value,workspace:{id:'ws-s-2',revision:1},state,run,saving:false,pending:null};
 render('c-ok');
 expect((getByRole(host,'button',{name:'生成对账单',exact:true}) as HTMLButtonElement).disabled).toBe(false);
 await act(async()=>finishStale({revision:99,result:{id:'stale'}}));
 bridge.value={...bridge.value,workspace:{id:'ws-s-3',revision:3},state,run,saving:false,pending:null};
 render('c-ok');
 run.mockResolvedValueOnce({revision:4,result:{id:'st-c'}});
 await act(async()=>getByRole(host,'button',{name:'生成对账单',exact:true}).click());
 expect(run).toHaveBeenLastCalledWith({type:'finance.statement.generate',payload:{customerId:'c-ok'}},{expectedRevision:3});
 // 3) 无 revision 旧 mock -> 单参调用
 bridge.value={...bridge.value,workspace:{id:'ws-s-legacy'},state,run,saving:false,pending:null};
 render('c-ok');
 run.mockResolvedValueOnce({result:{id:'st-leg'}});
 await act(async()=>getByRole(host,'button',{name:'生成对账单',exact:true}).click());
 expect(run.mock.calls.at(-1)).toEqual([{type:'finance.statement.generate',payload:{customerId:'c-ok'}}]);
});
