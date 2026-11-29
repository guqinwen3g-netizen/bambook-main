// @vitest-environment jsdom
import React,{act} from 'react';import {createRoot,type Root} from 'react-dom/client';import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {fireEvent,getByRole,queryByRole,getByLabelText} from '@testing-library/dom';
import {MistRoot} from '../../../../../components/mist';
import {platformTrail} from '../../../../../server/src/mist/agentTaskTrail';
import {XiaozhuThread,dayLabel,type ThreadActions} from './XiaozhuThread';
let host:HTMLDivElement,root:Root;
const task=(over:any={})=>({id:'t1',instructions:'核对订单',state:'running',version:1,result:'',checkpoint:'',questions:[],waitingProposalIds:[],canControl:true,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),...over}) as any;
const index=[{text:'SO-1001',view:'orders/detail',id:'o1'}];
const proposal=(over:any={})=>({id:'p1',state:'pending',command:{type:'email.move',payload:{}},summary:['归档邮件 PO 确认'],...over}) as any;
const fns=()=>({onAnswer:vi.fn(),onCancel:vi.fn(),onRetry:vi.fn(),onCopy:vi.fn(),onDraft:vi.fn(),onAutomate:vi.fn(),onOpenRecord:vi.fn(),onProposal:vi.fn()});
const paint=(tasks:any[],f:ReturnType<typeof fns>&Partial<ThreadActions>=fns(),proposals:any[]=[])=>act(async()=>root.render(<MistRoot><XiaozhuThread tasks={tasks} index={index} proposals={proposals} {...f}/></MistRoot>));
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});
it('sends a new original with its own question and shows the accepted original under the answer',async()=>{
 const f={...fns(),onPreviewAttachment:vi.fn()};
 const open={id:'q1',question:'请补交客户确认文件。',askedAt:'2026-11-26T01:00:00Z'};
 const waiting=task({state:'waiting_human',canSupplementAttachments:true,questions:[open]});
 await paint([waiting],f);
 const file=new File(['synthetic original'],'确认.txt',{type:'text/plain'});
 const picker=host.querySelector<HTMLInputElement>('input[type="file"]')!;
 await act(async()=>fireEvent.change(picker,{target:{files:[file]}}));
 expect(getByRole(host,'button',{name:'移除附件 确认.txt'})).toBeTruthy();
 await act(async()=>getByRole(host,'button',{name:'回答',exact:true}).click());
 expect(f.onAnswer).toHaveBeenCalledExactlyOnceWith(waiting,'q1','',[file]);
 const stored={id:'a1',name:file.name,mimeType:file.type,size:file.size};
 const answered=task({state:'succeeded',attachments:[stored],questions:[{...open,answer:'',answeredAt:'2026-11-26T01:01:00Z',attachmentIds:[stored.id]}]});
 await paint([answered],f);
 const preview=getByRole(host,'button',{name:'预览原附件 确认.txt'});
 expect(preview.closest('.mist-xz-card')?.textContent).toContain('资料已补充');
 expect(host.querySelector('.mist-xz-user')?.textContent).not.toContain(file.name);
 await act(async()=>preview.click());
 expect(f.onPreviewAttachment).toHaveBeenCalledExactlyOnceWith(answered,stored);
});
it('offers explicit voice continuation only on eligible tasks and passes the selected task', async () => {
 const onVoiceTask=vi.fn();
 const first=task({id:'first',name:'核对交期',executor:'platform',conversationId:'c_order_review',state:'waiting_human',
  questions:[{id:'delivery-question',question:'请给交期',askedAt:'2026-11-26T01:00:00Z'}]});
 const second=task({id:'second',name:'核对数量',executor:'platform',conversationId:'c_order_review',state:'paused'});
 const done=task({id:'done',name:'已办完',executor:'platform',conversationId:'c_order_review',state:'succeeded'});
 const legacy=task({id:'legacy',name:'旧任务',executor:'platform'});
 await paint([first,second,done,legacy],{...fns(),onVoiceTask});
 expect(queryByRole(host,'button',{name:'语音接续 已办完'})).toBeNull();
 expect(queryByRole(host,'button',{name:'语音接续 旧任务'})).toBeNull();
 await act(async()=>getByRole(host,'button',{name:'语音接续 核对数量'}).click());
 expect(onVoiceTask).toHaveBeenCalledExactlyOnceWith(second,undefined);
 await act(async()=>getByRole(host,'button',{name:'语音接续 核对交期'}).click());
 expect(onVoiceTask).toHaveBeenLastCalledWith(first,'delivery-question');
});
it('keeps an unreceived confirmation in its original task and offers a read-only refresh',async()=>{
 const refresh=vi.fn();
 const f={...fns(),onRefreshProposals:refresh};
 const waiting=task({state:'waiting_human',waitingProposalIds:['p1']});
 await paint([waiting],f);
 expect(getByRole(host,'status').textContent).toBe('待我确认');
 expect(host.querySelector('.mist-xz-shimmer')).toBeNull();
 expect(queryByRole(host,'button',{name:'确认执行'})).toBeNull();
 await act(async()=>getByRole(host,'button',{name:'刷新待确认事项'}).click());
 expect(refresh).toHaveBeenCalledTimes(1);
 await paint([waiting],{...f,refreshingProposals:true});
 expect((getByRole(host,'button',{name:'刷新待确认事项'}) as HTMLButtonElement).disabled).toBe(true);
 await paint([waiting],f,[proposal()]);
 expect(queryByRole(host,'button',{name:'刷新待确认事项'})).toBeNull();
 await act(async()=>getByRole(host,'button',{name:'查看并确认'}).click());
 expect(f.onProposal).toHaveBeenCalledExactlyOnceWith('p1');
 await paint([task({state:'cancelled',waitingProposalIds:[]})],f);
 expect(queryByRole(host,'button',{name:'刷新待确认事项'})).toBeNull();
 expect(host.textContent).toContain('已停止');
});

it.each(['model_timeout','model_unavailable','model_response_invalid'] as const)('distinguishes waiting to retry from a new model attempt after %s',async code=>{
 const issue={code,retryAt:new Date(Date.now()+5000).toISOString()};
 await paint([task({state:'queued',executionIssue:issue})]);
 expect(getByRole(host,'status').textContent).toBe(code==='model_timeout'?'模型响应超时，等待重试':'等待模型重试');
 await paint([task({state:'running',executionStage:'model',executionIssue:issue})]);
 expect(getByRole(host,'status').textContent).toBe('正在重试模型');
 expect(host.querySelector('[role="timer"]')?.textContent??'').not.toContain('后重试');
 await paint([task({state:'running',executionStage:'model'})]);
 expect(getByRole(host,'status').textContent).toBe('正在等待模型');
});

it.each([
 ['attachment','核对附件回执'],['text','核对原答复回执'],
] as const)('offers an exact %s receipt check on the original completed task',async(kind,label)=>{
 const onCheckAnswerReceipt=vi.fn(),actions={...fns(),onCheckAnswerReceipt,
  controls:{t1:{busy:false,answerReceiptPending:kind}}};
 const completed=task({state:'succeeded',result:'已完成'});
 await paint([completed],actions);
 await act(async()=>getByRole(host,'button',{name:label,exact:true}).click());
 expect(onCheckAnswerReceipt).toHaveBeenCalledExactlyOnceWith('t1');
 await paint([{...completed,contentRestricted:true}],actions);
 expect(queryByRole(host,'button',{name:label,exact:true})).toBeNull();
});

it('exposes a focused recheck while task progress is stale',async()=>{
 const waiting=task({state:'running',executionStage:'model'});
 const onRecheckProgress=vi.fn(async()=>{});
 await paint([waiting],{...fns(),onRecheckProgress,staleProgressIds:new Set(['t1'])});
 await act(async()=>getByRole(host,'button',{name:'重新读取进度',exact:true}).click());
 expect(onRecheckProgress).toHaveBeenCalledExactlyOnceWith('t1');
 await paint([waiting],{...fns(),onRecheckProgress});
 expect(queryByRole(host,'button',{name:'重新读取进度',exact:true})).toBeNull();
});

it('can check a running task when automatic progress polling is paused',async()=>{
 const onRecheckProgress=vi.fn(async()=>{});
 const actions={...fns(),onRecheckProgress,offerProgressRecheck:true};
 await paint([task({executionStage:'model'})],actions);
 await act(async()=>getByRole(host,'button',{name:'重新读取进度',exact:true}).click());
 expect(onRecheckProgress).toHaveBeenCalledExactlyOnceWith('t1');
 await paint([task({state:'succeeded',result:'已读回报告'})],actions);
 expect(queryByRole(host,'button',{name:'重新读取进度'})).toBeNull();
});

it('continues the original paused task directly from its turn',async()=>{
 const paused=task({state:'paused',executor:'platform'});
 const onResume=vi.fn(),f=fns();
 await paint([paused],{...f,onResume});
 await act(async()=>getByRole(host,'button',{name:'继续任务',exact:true}).click());
 expect(onResume).toHaveBeenCalledExactlyOnceWith(paused);
 expect(f.onRetry).not.toHaveBeenCalled();
 await paint([task({state:'queued',executor:'platform'})],{...f,onResume});
 expect(queryByRole(host,'button',{name:'继续任务',exact:true})).toBeNull();
});

it('shows the current read on a collapsed task and clears it after the phase changes',async()=>{
 const first={at:'',kind:'read',label:'读取附件 报价.pdf',completed:false};
 const f={...fns(),workLog:{expanded:new Map([['t1',false]]),setExpanded:vi.fn()}};
 await paint([task({executionStage:'tool',trail:[first]})],f);
 expect(getByRole(host,'status').textContent).toBe('读取附件 报价.pdf');
 expect(host.querySelector('.mist-xz-steps')).toBeNull();
 const next={...first,label:'续读附件 报价.pdf'};
 const model=task({executionStage:'tool',trail:[{...first,completed:true},next]});
 await paint([model],f);
 expect(getByRole(host,'status').textContent).toBe('续读附件 报价.pdf');
 await paint([model],{...f,staleProgressIds:new Set(['t1'])});
 expect(getByRole(host,'status').textContent).toBe('执行进度暂未更新');
 await paint([task({...model,executionStage:'model'})],f);
 expect(getByRole(host,'status').textContent).toBe('正在等待模型');
 await paint([task({executionStage:'tool',trail:[{...first,label:'读取 sk-do-not-show-credential'}]})],f);
 expect(getByRole(host,'status').textContent).toBe('正在办理');
 expect(host.textContent).not.toContain('sk-do-not-show-credential');
});

it('summarizes confirmed sources while the model waits without counting repeated or failed reads',async()=>{
 const record={type:'order',id:'o1',label:'SO-1'};
 const completed={at:'',kind:'read' as const,label:'读取订单 SO-1',completed:true,ref:record};
 const file={...completed,label:'读取附件 报价.pdf',ref:undefined,taskAttachmentId:'pdf'};
 const waiting=task({executionStage:'model',preparedImageCount:1,preparedPdfPageCount:2,trail:[
  completed,{...completed,ref:undefined,refs:[record,{type:'order',id:'o2',label:'SO-2'}]},
  file,{...file,detail:'读取第 21 至 23 页'},{...file,taskAttachmentId:'unavailable',failed:true},
  {...file,taskAttachmentId:'pending',completed:false},
 ]});
 await paint([waiting],{...fns(),workLog:{expanded:new Map([['t1',false]]),setExpanded:vi.fn()}});
 expect(getByRole(host,'status').textContent).toBe('正在等待模型');
 expect(host.textContent).toContain('已读取 2 条业务记录 · 已摘录 1 份附件');
 expect(host.textContent).toContain('本轮已准备 1 张图片');
 expect(host.textContent).toContain('本轮已准备 2 页 PDF 图像');
 expect(host.querySelector('.mist-xz-steps')).toBeNull();
 const queued=task({...waiting,state:'queued',executionStage:undefined});
 const retry=task({...queued,executionIssue:{code:'model_timeout',retryAt:new Date(Date.now()-1000).toISOString()}});
 const collapsed={...fns(),workLog:{expanded:new Map([['t1',false]]),setExpanded:vi.fn()}};
 await paint([retry],collapsed);
 expect(getByRole(host,'status').textContent).toBe('模型响应超时，等待重试');
 expect(host.textContent).not.toContain('本轮已准备 1 张图片');
 expect(host.textContent).not.toContain('本轮已准备 2 页 PDF 图像');
 expect(host.textContent).toContain('已读取 2 条业务记录 · 已摘录 1 份附件');
 expect(queryByRole(host,'timer')).toBeNull();
 await paint([retry],{...collapsed,staleProgressIds:new Set(['t1'])});
 expect(host.textContent).not.toContain('已读取 2 条业务记录');
 await paint([task({...queued,waitingForModelQuota:true})],collapsed);
 expect(getByRole(host,'status').textContent).toBe('等待模型额度');
 expect(host.textContent).toContain('已读取 2 条业务记录 · 已摘录 1 份附件');
 await paint([queued],collapsed);
 expect(host.textContent).not.toContain('已读取 2 条业务记录');
 await paint([waiting],{...fns(),staleProgressIds:new Set(['t1'])});
 expect(host.textContent).not.toContain('已读取 2 条业务记录');
 await paint([task({...waiting,state:'succeeded'})]);
 expect(host.textContent).not.toContain('已摘录 1 份附件');
});

it('shows the newest authorized PDF read receipt while reading or waiting with a collapsed work log',async()=>{
 const pdf={id:'pdf',name:'长附件.pdf',mimeType:'application/pdf',size:400};
 const initial={kind:'read' as const,at:'',label:'读取附件 长附件.pdf',completed:true,
  taskAttachmentId:pdf.id,taskAttachmentPageRange:{from:1,to:20},detail:'提取范围第 1 至 20 页；第 3 页无可提取文字；本次未读第 21 至 26 页'};
 const tail={...initial,taskAttachmentPageRange:{from:21,to:26},detail:'提取范围第 21 至 26 页'};
 const waiting=task({executionStage:'model',attachments:[pdf],trail:[initial]});
 const f={...fns(),workLog:{expanded:new Map([['t1',false]]),setExpanded:vi.fn()}};
 await paint([waiting],f);
 expect(host.querySelector('.mist-xz-steps')).toBeNull();
 expect(host.textContent).toContain('长附件.pdf：'+initial.detail);
 await paint([task({...waiting,executionStage:'tool',trail:[initial,{...tail,completed:false,label:'续读附件 长附件.pdf'}]})],f);
 expect(host.textContent).toContain('长附件.pdf：'+initial.detail);
 await paint([task({...waiting,trail:[initial,tail,{...tail,taskAttachmentId:'foreign',detail:'其他任务的读取范围'},
  {...tail,failed:true,detail:'读取失败的页不进入摘要'}]})],f);
 expect(host.textContent).toContain('长附件.pdf：'+tail.detail);
 expect(host.textContent).not.toContain(initial.detail);
 expect(host.textContent).not.toContain('其他任务的读取范围');
 expect(host.textContent).not.toContain('读取失败的页不进入摘要');
 await paint([waiting],{...f,workLog:{...f.workLog,expanded:new Map([['t1',true]])}});
 expect(host.querySelector('.mist-xz-steps')?.textContent).toContain(initial.detail);
 expect(host.textContent).not.toContain('长附件.pdf：'+initial.detail);
 await paint([waiting],{...f,staleProgressIds:new Set(['t1'])});
 expect(host.textContent).not.toContain(initial.detail);
});

it('offers a stop status check on the same task without invoking stop again',async()=>{
 const waiting=task({name:'原任务',state:'waiting_time'});
 const onCheckStop=vi.fn(),f=fns();
 await paint([waiting],{...f,onCheckStop,controls:{t1:{busy:false,canCheckStop:true,error:'停止结果未确认，可重试'}}});
 await act(async()=>getByRole(host,'button',{name:'核对停止结果',exact:true}).click());
 expect(onCheckStop).toHaveBeenCalledExactlyOnceWith(waiting);
 expect(f.onCancel).not.toHaveBeenCalled();
 await paint([task({name:'原任务',state:'cancelled'})],{...f,onCheckStop});
 expect(queryByRole(host,'button',{name:'核对停止结果'})).toBeNull();
});

it('offers a pending resume check independently of whether a resume write is available',async()=>{
 const paused=task({state:'paused',executor:'platform',canControl:true});
 const onCheckResume=vi.fn(),onResume=vi.fn(),f=fns();
 const controls={t1:{busy:false,canCheckResume:true,error:'继续结果待核对'}};
 await paint([paused],{...f,onCheckResume,controls});
 await act(async()=>getByRole(host,'button',{name:'核对继续结果',exact:true}).click());
 expect(onCheckResume).toHaveBeenCalledExactlyOnceWith(paused);
 await paint([paused],{...f,onCheckResume,onResume,controls});
 expect(queryByRole(host,'button',{name:'继续任务',exact:true})).toBeNull();
 await paint([paused],{...f,onCheckResume,onResume});
 expect(queryByRole(host,'button',{name:'核对继续结果',exact:true})).toBeNull();
 expect(getByRole(host,'button',{name:'继续任务',exact:true})).toBeTruthy();
 expect(onResume).not.toHaveBeenCalled();
});

it('checks the unanswered question without sending or clearing the current draft',async()=>{
 const waiting=task({state:'waiting_human',questions:[{id:'q1',question:'请给交期'}]});
 const onCheckAnswer=vi.fn(),f=fns(),write=vi.fn();
 await paint([waiting],{...f,onCheckAnswer,answerDraft:{read:()=> '尚未提交的编辑',write},
  controls:{t1:{busy:false,error:'回答未确认，可重试',answerQuestionToCheck:'q1'}}});
 await act(async()=>getByRole(host,'button',{name:'核对回答结果',exact:true}).click());
 expect(onCheckAnswer).toHaveBeenCalledExactlyOnceWith(waiting,'q1');
 expect(f.onAnswer).not.toHaveBeenCalled();
 expect(write).not.toHaveBeenCalled();
 expect((getByLabelText(host,'回答小竹') as HTMLInputElement).value).toBe('尚未提交的编辑');
});

it('requires detailed review for medium risk and routes a pending receipt to its original proposal',async()=>{
 const onDecide=vi.fn(async()=>{}),onRecoverProposal=vi.fn(async()=>{});
 const f={...fns(),onDecide,onRecoverProposal};
 const medium=proposal();
 const low=proposal({id:'p2',command:{type:'task.complete',payload:{id:'a'}}});
 const pendingTask=task({state:'waiting_human',waitingProposalIds:['p1','p2']});
 await paint([pendingTask],f,[medium,{...low,taskBlocked:'原任务已停止'}]);
 expect(queryByRole(host,'button',{name:'确认执行'})).toBeNull();
 expect(host.textContent).toContain('原任务已停止');
 await act(async()=>getByRole(host,'button',{name:'查看并确认'}).click());
 expect(f.onProposal).toHaveBeenCalledWith('p1');

 await paint([pendingTask],{...f,proposalsBlocked:true,pendingProposalId:'p1'},[medium,low]);
 expect((getByRole(host,'button',{name:'确认执行'}) as HTMLButtonElement).disabled).toBe(true);
 await act(async()=>getByRole(host,'button',{name:'核对原请求'}).click());
 expect(onRecoverProposal).toHaveBeenCalledExactlyOnceWith('p1');
 expect(onDecide).not.toHaveBeenCalled();
});
it('downloads the original from its own task and disables repeat requests while pending',async()=>{
 const file={id:'attachment',name:'delivery.pdf',size:43,mimeType:'application/pdf'};
 let finish!:()=>void;
 const onDownloadAttachment=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;}));
 const original=task({state:'succeeded',attachments:[file]});
 await paint([original],{...fns(),onDownloadAttachment});
 await act(async()=>getByRole(host,'button',{name:'下载原附件 delivery.pdf'}).click());
 const waiting=getByRole(host,'button',{name:'正在下载附件 delivery.pdf'}) as HTMLButtonElement;
 expect(waiting.disabled).toBe(true);
 expect(onDownloadAttachment).toHaveBeenCalledExactlyOnceWith(original,file);
 await act(async()=>finish());
 expect(getByRole(host,'button',{name:'下载原附件 delivery.pdf'})).toBeTruthy();
});
it('opens the exact PDF and Excel originals from the completed report work trail',async()=>{
 const files=[{id:'pdf-file',name:'交期.pdf',size:43,mimeType:'application/pdf'},{id:'sheet-file',name:'核对表.xlsx',size:71,mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}];
 const trail=platformTrail(files.map((file,i)=>({id:'read-'+i,at:new Date().toISOString(),plan:{name:'bambook_file_text',arguments:{fileId:file.id}},result:{kind:i?'sheet':'pdf',file,text:'仅用于测试',...(i?{}:{range:{pageFrom:21,pageTo:23},pagesWithoutText:[22]})}})),files);
 trail.push({...trail[0],label:'已经撤回的原件',taskAttachmentId:'missing'});
 const complete=task({state:'succeeded',attachments:files,trail,result:'已完成附件核对。'});
 const onPreviewAttachment=vi.fn();
 await paint([complete],{...fns(),onPreviewAttachment});
 await act(async()=>getByRole(host,'button',{name:'办理过程'}).click());
 const steps=host.querySelector<HTMLOListElement>('.mist-xz-steps')!;
 for(const file of files)await act(async()=>getByRole(steps,'button',{name:'读取附件 '+file.name}).click());
 expect(onPreviewAttachment.mock.calls).toEqual([[complete,files[0],22],[complete,files[1]]]);
 expect(queryByRole(steps,'button',{name:'已经撤回的原件'})).toBeNull();
});
it('shows the latest step while it works, leaving stop to the composer; a waiting request can be stopped in place',async()=>{const f=fns();await paint([task({trail:[{at:'',kind:'read',label:'查询订单 · 8 条'}]})],{...f,composerStopTaskId:'t1'});expect(host.textContent).toContain('核对订单');expect(host.textContent).toContain('查询订单 · 8 条');expect(queryByRole(host,'button',{name:/^停止/})).toBeNull();
  await paint([task({state:'waiting_time'})],f);await act(async()=>getByRole(host,'button',{name:/^停止/}).click());expect(f.onCancel).toHaveBeenCalledOnce();});
it('renders a finished answer as formatted content with openable record numbers',async()=>{const f=fns();await paint([task({state:'succeeded',trail:[{kind:'read',label:'读取订单',ref:{type:'order',id:'o1',label:'SO-1001',view:'orders/detail'}}],result:'## 结论\n\n- 先跟进 SO-1001\n\n| 订单 | 交期 |\n| --- | --- |\n| SO-1001 | 11-08 |'})],f);expect(host.querySelector('h2')?.textContent).toBe('结论');expect(host.querySelector('table')).toBeTruthy();const chips=[...host.querySelectorAll('button.mist-xz-ref')];expect(chips.length).toBe(2);await act(async()=>(chips[0] as HTMLButtonElement).click());expect(f.onOpenRecord).toHaveBeenCalledWith('orders/detail','o1');});
it('never renders raw html from a model answer',async()=>{await paint([task({state:'succeeded',result:'<img src=x onerror="window.__xss=1"> 正文 <script>window.__xss=2</script>'})]);expect(host.querySelector('img')).toBeNull();expect(host.querySelector('script')).toBeNull();expect((window as any).__xss).toBeUndefined();});
it('offers copy, draft, retry and make-rule only once the request is finished',async()=>{const f=fns();await paint([task({state:'succeeded',result:'答复正文'})],f);for(const name of ['复制','保存草稿','重新提问','设为自动规则'])await act(async()=>getByRole(host,'button',{name}).click());expect(f.onCopy).toHaveBeenCalledWith('答复正文');expect(f.onDraft).toHaveBeenCalledWith(expect.objectContaining({id:'t1',result:'答复正文'}));expect(f.onRetry).toHaveBeenCalledWith(expect.objectContaining({id:'t1',instructions:'核对订单'}));expect(f.onAutomate).toHaveBeenCalledWith('核对订单');});
it('opens a trail record on the page and section the server linked, including types without a fixed page',async()=>{const f=fns();await paint([task({state:'succeeded',result:'好了',trail:[{at:'',kind:'read',label:'读取应付票据 AP-1',ref:{type:'payable_bill',id:'b1',label:'AP-1',view:'payment-vouchers',section:'payables'}},{at:'',kind:'read',label:'读取样品 SP-1',ref:{type:'sample',id:'s1',label:'SP-1'}}]})],f);await act(async()=>(host.querySelector('.mist-xz-trail-h') as HTMLButtonElement).click());const links=[...host.querySelectorAll('.mist-xz-steps button.mist-xz-ref')];expect(links.length).toBe(1);await act(async()=>(links[0] as HTMLButtonElement).click());expect(f.onOpenRecord).toHaveBeenCalledWith('payment-vouchers','b1',{section:'payables'});});
it('shows the file a confirmed proposal produced under its own turn and opens it',async()=>{const f={...fns(),onOpenFile:vi.fn()};const made={id:'p1',ownerId:'u',owner:'',command:{type:'order.document.generate',payload:{}},summary:[],createdAt:'',state:'confirmed',taskId:'t1',produced:{fileId:'f1',fileName:'PI-SO-1001.pdf'}} as any;const other={...made,id:'p2',taskId:'elsewhere',produced:{fileId:'f2',fileName:'别的.pdf'}};await paint([task({id:'t1',state:'succeeded',result:'已生成 PI'})],f,[made,other]);const files=[...host.querySelectorAll('.mist-xz-file')];expect(files.map(b=>b.textContent)).toEqual(['PI-SO-1001.pdf']);await act(async()=>(files[0] as HTMLButtonElement).click());expect(f.onOpenFile).toHaveBeenCalledWith('f1');});
it('keeps the work trail collapsed after the request is done, and expands it on demand',async()=>{await paint([task({state:'succeeded',result:'好了',trail:[{at:'',kind:'read',label:'读取订单 SO-1001',ref:{type:'order',id:'o1',label:'SO-1001'}},{at:'',kind:'write',label:'预演 email.move'}]})]);expect(getByRole(host,'button',{name:'办理过程'}).getAttribute('aria-expanded')).toBe('false');expect(host.querySelector('.mist-xz-steps')).toBeNull();await act(async()=>(host.querySelector('.mist-xz-trail-h') as HTMLButtonElement).click());expect(host.querySelector('.mist-xz-steps')!.textContent).toContain('预演 email.move');});
it('answers the workbook question with the exact numbered attachment from the task', async () => {
 const f = fns();
 const waiting = task({state:'waiting_human', questions:[{
  id:'q1', question:'请回复要核对的工作簿完整文件名，包括名称后显示的编号。',
 }], attachments:[
  {id:'pdf', name:'原报价.pdf', mimeType:'application/pdf'},
  {id:'first', name:'报价比对.xlsx', mimeType:'application/octet-stream'},
  {id:'second', name:'报价比对.xlsx', mimeType:'application/octet-stream'},
 ]});
 await paint([waiting], f);
 expect(queryByRole(host,'textbox',{name:'回答小竹'})).toBeNull();
 expect(getByRole(host,'button',{name:'报价比对.xlsx（2）',exact:true})).toBeTruthy();
 expect(queryByRole(host,'button',{name:'原报价.pdf',exact:true})).toBeNull();
 await act(async()=>getByRole(host,'button',{name:'报价比对.xlsx（3）',exact:true}).click());
 expect(f.onAnswer).toHaveBeenCalledExactlyOnceWith(waiting,'q1','报价比对.xlsx（3）');

 await paint([waiting], {...f, controls:{t1:{busy:true}}});
 expect((getByRole(host,'button',{name:'报价比对.xlsx（3）',exact:true}) as HTMLButtonElement).disabled).toBe(true);
 await paint([{...waiting,canControl:false}], f);
 expect(queryByRole(host,'button',{name:'报价比对.xlsx（3）',exact:true})).toBeNull();
});

it('offers the server-selected PDF originals and answers with the task-wide label',async()=>{
 const f=fns(), question='请回复要核对的 PDF 完整文件名，包括名称后显示的编号。';
 const waiting=task({state:'waiting_human',questions:[{id:'pdf-question',question,attachmentChoiceIds:['first','second']}],
  attachments:[{id:'other',name:'其他.pdf',mimeType:'application/pdf'},
   {id:'first',name:'报价.pdf',mimeType:'application/pdf'},{id:'second',name:'报价.pdf',mimeType:'application/pdf'}]});
 await paint([waiting],f);
 expect(queryByRole(host,'button',{name:'其他.pdf',exact:true})).toBeNull();
 expect(queryByRole(host,'textbox',{name:'回答小竹'})).toBeNull();
 await act(async()=>getByRole(host,'button',{name:'报价.pdf（3）',exact:true}).click());
 expect(f.onAnswer).toHaveBeenCalledExactlyOnceWith(waiting,'pdf-question','报价.pdf（3）');
});

it('selects a verified Excel worksheet in the existing question',async()=>{
 const f=fns();
 const question={id:'q1',question:'请回复要核对的工作表名称。\n报价\n进度',askedAt:'',worksheetChoiceNames:['报价','进度']};
 await paint([task({state:'waiting_human',questions:[question]})],f);
 expect(queryByRole(host,'textbox',{name:'回答小竹'})).not.toBeNull();
 await act(async()=>getByRole(host,'button',{name:'报价',exact:true}).click());
 expect(f.onAnswer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({id:'t1'}),'q1','报价');
});

it('selects up to three authorized PDF pages and submits the answer for the existing question',async()=>{
 const f=fns();
 const file={id:'scan',name:'scan.pdf',mimeType:'application/pdf',size:123};
 const question={id:'q1',question:'请选页',askedAt:'',pdfVisualCandidates:[{fileId:'scan',from:2,to:5}]};
 await paint([task({state:'waiting_human',attachments:[file],questions:[question]})],f);
 const checkbox=(number:number)=>getByRole(host,'checkbox',{name:'第 '+number+' 页',exact:true}) as HTMLInputElement;
 for(const number of [2,3,5])await act(async()=>checkbox(number).click());
 expect(checkbox(4).disabled).toBe(true);
 expect(f.onAnswer).not.toHaveBeenCalled();
 await act(async()=>checkbox(2).click());
 expect(checkbox(4).disabled).toBe(false);
 await act(async()=>getByRole(host,'button',{name:'回答',exact:true}).click());
 expect(f.onAnswer).toHaveBeenCalledWith(expect.objectContaining({id:'t1'}),'q1','scan.pdf 第 3 页\nscan.pdf 第 5 页');
});

it('shows numbered options on distinct lines both before and after the reply',async()=>{
 const question='请确认要移除哪一条： 1. 模拟面料外套，10 件，12.00 USD 2. 模拟量产外套，24 件，14.00 USD';
 const expected='请确认要移除哪一条：\n1. 模拟面料外套，10 件，12.00 USD\n2. 模拟量产外套，24 件，14.00 USD';
 const pending={id:'q1',question,askedAt:''};
 await paint([task({state:'waiting_human',questions:[pending]})]);
 expect(host.querySelector('.mist-xz-question-copy')?.textContent).toBe(expected);
 expect(queryByRole(host,'textbox',{name:'回答小竹'})).not.toBeNull();
 await paint([task({state:'queued',questions:[{...pending,answer:'移除 24 件。\n保留 10 件。',answeredAt:'2026-11-28T06:00:00Z'}]})]);
 expect([...host.querySelectorAll('.mist-xz-question-copy')].map(node=>node.textContent)).toEqual([expected,'移除 24 件。\n保留 10 件。']);
});

it('asks the open question inline and sends the answer for that question',async()=>{const f=fns();await paint([task({state:'waiting_human',questions:[{id:'q1',question:'核对哪个客户？',askedAt:''}]})],f);expect(host.textContent).toContain('核对哪个客户？');const box=getByLabelText(host,'回答小竹') as HTMLInputElement;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(box,'客户A');box.dispatchEvent(new Event('input',{bubbles:true}));});await act(async()=>getByRole(host,'button',{name:'回答'}).click());expect(f.onAnswer).toHaveBeenCalledWith(expect.objectContaining({id:'t1'}),'q1','客户A');expect(box.value).toBe('客户A');});
it('shows what will change and opens the confirmation without leaving the conversation',async()=>{const f=fns();await paint([task({state:'waiting_human',waitingProposalIds:['p1']})],f,[proposal()]);expect(host.textContent).toContain('需要你确认');expect(host.textContent).toContain('归档邮件 PO 确认');expect(host.textContent).toContain('中风险');await act(async()=>getByRole(host,'button',{name:'查看并确认'}).click());expect(f.onProposal).toHaveBeenCalledWith('p1');});
it('labels a stopped request instead of leaving it blank',async()=>{await paint([task({state:'budget_exhausted',checkpoint:'已读 20 条'})]);expect(host.textContent).toContain('达到限额');});
it('shows the confirmed answer beside its original question, without reopening it',async()=>{
  const f=fns();
  const questions=[{id:'q1',question:'客人确认了哪天交货？',askedAt:'2026-11-27T02:00:00Z',answeredAt:'2026-11-27T02:03:00Z',answer:'模拟交期 1 月 22 日'},
    {id:'q2',question:'请提供模拟出运港。',askedAt:'2026-11-27T02:04:00Z'}];
  const asking=task({state:'waiting_human',questions});
  await paint([asking],f);
  expect(host.textContent).toContain('客人确认了哪天交货？');
  expect(host.textContent).toContain('模拟交期 1 月 22 日');
  expect(host.textContent).toContain('请提供模拟出运港。');
  expect(host.querySelectorAll('[aria-label="回答小竹"]')).toHaveLength(1);
  await paint([{...asking,contentRestricted:true}],f);
  expect(host.textContent).not.toContain('模拟交期 1 月 22 日');
  expect(f.onAnswer).not.toHaveBeenCalled();
});
it('groups requests by day',()=>{const now=new Date('2026-11-09T10:00:00+08:00');expect(dayLabel('2026-11-09T01:00:00+08:00',now)).toBe('今天');expect(dayLabel('2026-11-08T17:30:00Z',now)).toBe('今天');expect(dayLabel('2026-11-08T23:00:00+08:00',now)).toBe('昨天');});


it('shows the active model and retry phases instead of the last completed read', async () => {
  const trail = [{ at: '', kind: 'read', label: '读取订单 SO-1001' }];
  await paint([task({ trail, executionStage: 'tool' })]);
  expect(host.querySelector('.mist-xz-steps')?.textContent).toContain('读取订单 SO-1001');
  await paint([task({ trail, executionStage: 'model' })]);
  expect(host.querySelector('.mist-xz-shimmer')?.textContent).toBe('正在等待模型');
  await paint([task({ trail, state: 'queued', executionIssue: { code: 'model_unavailable', retryAt: new Date().toISOString() } })]);
  expect(host.querySelector('.mist-xz-shimmer')?.textContent).toBe('等待模型重试');
});

it('shows quota waiting without either timer and preserves stale progress handling',async()=>{
  const waiting = task({state:'queued',waitingForModelQuota:true,
    executionIssue:{code:'model_timeout',retryAt:new Date(Date.now()+5000).toISOString()},
    executionStageSince:new Date().toISOString()});
  await paint([waiting]);
  expect(getByRole(host,'status').textContent).toBe('等待模型额度');
  expect(queryByRole(host,'timer')).toBeNull();
  await paint([waiting],{...fns(),staleProgressIds:new Set([waiting.id])});
  expect(getByRole(host,'status').textContent).toBe('执行进度暂未更新');
  expect(queryByRole(host,'timer')).toBeNull();
  await paint([task({state:'running',executionStage:'model',executionStageSince:new Date().toISOString()})]);
  expect(getByRole(host,'status').textContent).toBe('正在等待模型');
  expect(getByRole(host,'timer')).toBeTruthy();
});

it('shows the scheduled retry delay until it elapses without implying a model is running',async()=>{
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-11-27T04:00:00Z'));
    const retryAt = new Date(Date.now()+5_000).toISOString();
    await paint([task({state:'queued',executionIssue:{code:'model_unavailable',retryAt},executionStageSince:new Date(Date.now()-40_000).toISOString()})]);
    expect(host.textContent).toContain('等待模型重试');
    expect(host.querySelector('[role="timer"]')?.textContent).toContain('最早 5 秒后重试');
    await act(async()=>vi.advanceTimersByTimeAsync(3_000));
    expect(host.querySelector('[role="timer"]')?.textContent).toContain('最早 2 秒后重试');
    await act(async()=>vi.advanceTimersByTimeAsync(2_000));
    expect(host.querySelector('[role="timer"]')).toBeNull();
    expect(host.textContent).toContain('等待模型重试');
    await paint([task({state:'running',executionStage:'model',executionStageSince:new Date().toISOString()})]);
    expect(host.textContent).toContain('正在等待模型');
    expect(host.querySelector('[role="timer"]')?.textContent).toContain('0 秒');
  } finally {vi.useRealTimers();}
});


it('starts the backup model timer at failover and gives recovery states priority', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-11-27T04:00:00Z'));
    const model = task({
      executionStage:'model',
      executionStageSince:new Date(Date.now()-47_000).toISOString(),
      modelFallbackSince:new Date(Date.now()-2_000).toISOString(),
    });
    await paint([model]);
    expect(getByRole(host,'status').textContent).toBe('正在等待备用模型');
    expect(getByRole(host,'timer').textContent).toBe('· 2 秒');
    await act(async()=>vi.advanceTimersByTimeAsync(1000));
    expect(getByRole(host,'timer').textContent).toBe('· 3 秒');

    await paint([model], {...fns(),staleProgressIds:new Set([model.id])});
    expect(getByRole(host,'status').textContent).toBe('执行进度暂未更新');
    expect(queryByRole(host,'timer')).toBeNull();

    await paint([{...model,runnerStatus:'heartbeat_stale',lastHeartbeatAt:new Date(Date.now()-20_000).toISOString()}]);
    expect(getByRole(host,'status').textContent).toBe('执行进度暂未更新');
    expect(getByRole(host,'timer').textContent).toBe('· 20 秒');

    const retryAt = new Date(Date.now()+5000).toISOString();
    await paint([{...model,state:'queued',executionIssue:{code:'model_unavailable',retryAt}}]);
    expect(getByRole(host,'status').textContent).toBe('等待模型重试');
    expect(getByRole(host,'timer').textContent).toBe('· 最早 5 秒后重试');

    await paint([{...model,modelFallbackSince:'unparseable'}]);
    expect(getByRole(host,'status').textContent).toBe('正在等待模型');
    expect(getByRole(host,'timer').textContent).toBe('· 48 秒');

    await paint([{...model,executionStage:'tool',executionStageSince:new Date().toISOString()}]);
    expect(getByRole(host,'status').textContent).toBe('正在办理');
    expect(getByRole(host,'timer').textContent).toBe('· 0 秒');
  } finally { vi.useRealTimers(); }
});

it('separates preparation from a live model attempt',async()=>{
 const model=task({executionStage:'model',executionStageSince:new Date(Date.now()-5000).toISOString()});
 await paint([{...model,preparingModel:true}]);
 expect(getByRole(host,'status').textContent).toBe('正在准备资料');
 await paint([{...model,executionStageSince:new Date().toISOString()}]);
 expect(getByRole(host,'status').textContent).toBe('正在等待模型');
 expect(getByRole(host,'timer').textContent).toBe('· 0 秒');
});

it('shows actual step details as they arrive while the model wait counts up', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-11-23T06:00:00Z'));
    const executionStageSince = new Date(Date.now() - 2000).toISOString();
    const trail = [{ at: '', kind: 'read', label: '读取订单 SO-1001', completed: true }];
    await paint([task({ executionStage:'model', executionStageSince, trail })]);
    expect(getByRole(host,'status').textContent).toBe('正在等待模型');
    expect(getByRole(host,'timer').textContent).toBe('· 2 秒');
    expect(host.querySelector('.mist-xz-steps')?.textContent).toContain('读取订单 SO-1001');
    expect(host.querySelector('.mist-xz-steps')?.textContent).not.toContain('交期相差三天');
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    expect(getByRole(host,'timer').textContent).toBe('· 9 秒');
    await paint([task({ executionStage:'model', executionStageSince, trail: [...trail, {
      at:'',kind:'read',label:'读取附件 交期.pdf',completed:true,
      detail:'已提取可读取正文',progress:'订单与附件的交期相差三天，下一步核对最新版本。',
    }] })]);
    expect(host.querySelector('.mist-xz-steps')?.textContent).toContain('已提取可读取正文');
    expect(host.querySelector('.mist-xz-steps')?.textContent).toContain('交期相差三天');
    expect(getByRole(host,'timer').textContent).toBe('· 9 秒');
  } finally { vi.useRealTimers(); }
});

it('opens source records from the work log while the model is running', async () => {
  const actions=fns();
  await paint([task({executionStage:'model',trail:[{
    at:'', kind:'read', label:'读取订单 SO-1001', completed:true, ref:{type:'order',id:'o1',label:'SO-1001',view:'orders/detail'},
  },{at:'',kind:'read',label:'未验证跳转',completed:true,ref:{type:'order',id:'unverified',label:'未验证跳转'}}]})],actions);
  const toggle=getByRole(host,'button',{name:'办理过程'});
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  await act(async()=>toggle.click());
  expect(queryByRole(host,'button',{name:'读取订单 SO-1001'})).toBeNull();
  await act(async()=>toggle.click());
  await act(async()=>getByRole(host,'button',{name:'读取订单 SO-1001'}).click());
  expect(actions.onOpenRecord).toHaveBeenCalledWith('orders/detail','o1',undefined);
  expect(queryByRole(host,'button',{name:'未验证跳转'})).toBeNull();
  expect(getByRole(host,'status').textContent).toContain('正在等待模型');
});

it('opens every order source from a single batch step even when the report does not repeat the order numbers', async () => {
  const actions = fns();
  await paint([task({ state:'succeeded', result:'已核对交期。', trail:[
    { at:'',kind:'read',label:'读取报价 Q-01',ref:{type:'quotation',id:'q1',label:'Q-01',view:'quotations'} },
    { at:'',kind:'read',label:'读取 2 张订单',completed:true,refs:[
      {type:'order',id:'o1',label:'SO-1001',view:'orders/detail'},
      {type:'order',id:'o2',label:'SO-1002',view:'orders/detail'},
    ] },
    { at:'',kind:'read',label:'读取订单详情',completed:true,failed:true },
  ] })], actions);
  await act(async()=>getByRole(host,'button',{name:'办理过程'}).click());
  const trail = host.querySelector<HTMLOListElement>('.mist-xz-steps')!;
  expect(trail.querySelectorAll('li')).toHaveLength(3);
  for (const label of ['读取报价 Q-01','SO-1001','SO-1002']) {
    await act(async()=>getByRole(trail,'button',{name:label,exact:true}).click());
  }
  expect(actions.onOpenRecord.mock.calls).toEqual([
    ['quotations','q1',undefined],['orders/detail','o1',undefined],['orders/detail','o2',undefined],
  ]);
  expect(queryByRole(trail,'button',{name:'读取订单详情'})).toBeNull();
});


it('shows recovery independently of the model stage and returns to live model waiting',async()=>{
 await paint([task({runnerStatus:'heartbeat_stale',executionStage:'model',lastHeartbeatAt:new Date(Date.now()-20_000).toISOString()})]);
 expect(getByRole(host,'status').textContent).toBe('执行进度暂未更新');
 await paint([task({state:'queued',runnerStatus:'awaiting_reclaim'})]);
 expect(getByRole(host,'status').textContent).toBe('待重新领取');
 await paint([task({executionStage:'model'})]);
 expect(getByRole(host,'status').textContent).toBe('正在等待模型');
});

it('replaces unverified live phases per task while keeping previously read sources', async () => {
  const executionStageSince = new Date(Date.now()-3000).toISOString();
  const trail = [{ at:'', kind:'read', label:'读取订单 SO-1001', completed:true }];
  const running = task({ id:'model', executionStage:'model', executionStageSince, trail });
  const queued = task({ id:'retry', state:'queued', executionIssue:{code:'model_unavailable',retryAt:new Date(Date.now()+60_000).toISOString()} });
  const renderedTask = (id: string) => host.querySelector<HTMLElement>('[data-task-id="'+id+'"]')!;
  const staleProgressIds = new Set(['model']);
  await paint([running, queued], { ...fns(), staleProgressIds });
  const model = renderedTask('model'), retry = renderedTask('retry');
  expect(getByRole(model,'status').textContent).toBe('执行进度暂未更新');
  expect(queryByRole(model,'timer')).toBeNull();
  expect(model.querySelector('.mist-xz-shimmer')).toBeNull();
  expect(model.querySelector('.mist-xz-steps')?.textContent).toContain('读取订单 SO-1001');
  expect(getByRole(retry,'timer').textContent).toContain('秒后重试');

  await paint([running, queued], { ...fns(), staleProgressIds:new Set(['retry']) });
  expect(getByRole(model,'status').textContent).toBe('正在等待模型');
  expect(getByRole(model,'timer')).toBeTruthy();
  expect(getByRole(retry,'status').textContent).toBe('执行进度暂未更新');
  expect(queryByRole(retry,'timer')).toBeNull();
});
