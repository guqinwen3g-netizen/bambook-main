// @vitest-environment jsdom
import React,{act} from 'react';
import {webcrypto} from 'node:crypto';
import {createRoot,type Root} from 'react-dom/client';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {getByRole,getByLabelText,getByText,queryByRole,fireEvent,waitFor} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../components/mist';
import type { Route } from '../nav';
const seam=vi.hoisted(()=>({api:vi.fn(),readAttachment:vi.fn(),downloadAttachment:vi.fn(),copy:vi.fn(),refresh:vi.fn(),go:vi.fn(),identity:'A',userId:'sales',routeId:'',automationId:'',sourcePosition:undefined as Route['sourcePosition']}));
vi.mock('../runtime/auth',()=>({useMistSession:()=>({sessionKey:seam.identity,user:{id:seam.userId}})}));
vi.mock('../runtime/workspace',()=>({useMistWorkspace:()=>({workspace:{id:'workspace'},refresh:seam.refresh,readTaskAttachment:seam.readAttachment,downloadTaskAttachment:seam.downloadAttachment}),mistApiRequest:(...args:any[])=>seam.api(...args)}));
vi.mock('../nav',async importOriginal=>({
 ...await importOriginal<typeof import('../nav')>(),
 useNav:()=>({go:seam.go,route:{view:'assistant',section:'tasks',id:seam.routeId||undefined,
  automationId:seam.automationId||undefined,sourcePosition:seam.sourcePosition}}),
}));
import {AgentTasks} from './AgentTasks';
import {AssistantConversationProvider} from '../runtime/assistantConversation';
import {readTaskControls} from '../runtime/xiaozhuControlRequests';
let host:HTMLDivElement,root:Root;
const row=()=>({id:'task',identityId:'identity',identityName:'邮件助理',name:'核对邮件',ownerId:'sales',ownerName:'顾言',mode:'operate',instructions:'核对本人来信，移动前交本人确认。',state:'queued',version:3,createdAt:'2026-11-01T00:00:00Z',updatedAt:'2026-11-01T00:00:00Z',expiresAt:'2026-11-02T00:00:00Z',stepsUsed:0,stepLimit:40,runtimeUsedMs:0,runtimeLimitMs:1800000,lastHeartbeatAt:null,checkpoint:'',result:'',waitingProposalIds:[],canControl:true});
const identity=()=>({id:'identity',name:'邮件助理',mode:'operate',state:'active'});
const paint=()=>root.render(<MistRoot><ToastProvider><AgentTasks onConnections={()=>{}}/></ToastProvider></MistRoot>);
const flush=async()=>{await act(async()=>{await Promise.resolve();await Promise.resolve();});};
const click=async(node:HTMLElement)=>{await act(async()=>node.click());await flush();};

it('opens an order from the original automatic task and hides the report and list on source access loss', async()=>{
 const current={...row(),name:'交期提醒',state:'succeeded',executor:'platform',automationId:'due-rule',dueOrderCount:21,result:'交期核对报告'};
 const updates=vi.fn();
 seam.api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/due-orders?offset=0'))return {items:[{id:'order-1',code:'SO-DUE',due:'2026-11-30',state:'生产中'}],total:21,revision:8,nextOffset:20};
  if(url.endsWith('/due-orders?offset=20&revision=8'))throw Object.assign(new Error('权限已变化'),{status:403});
  return url.endsWith('/task')?{item:current}:url.includes('agent-identities')?{items:[identity()]}
   :url.endsWith('/history')?{items:[],nextCursor:null}:{items:[current],nextCursor:null};
 });
 act(()=>root.render(<MistRoot><ToastProvider><AgentTasks onConnections={()=>{}} onTaskUpdate={updates}/></ToastProvider></MistRoot>));
 await flush();
 await click(getByText(host,'交期提醒'));
 const dialog=getByRole(document.body,'dialog',{name:'交期提醒'});
 expect(getByText(dialog,'交期核对报告')).toBeTruthy();
 await click(getByRole(dialog,'button',{name:'查看订单清单'}));
 await click(getByRole(dialog,'button',{name:'SO-DUE'}));
 expect(seam.go).toHaveBeenNthCalledWith(1,'assistant','task',{section:'tasks',automationId:'due-rule'});
 expect(seam.go).toHaveBeenNthCalledWith(2,'orders/detail','order-1');
 await click(getByRole(dialog,'button',{name:'下一页'}));
 expect(dialog.textContent).not.toContain('交期核对报告');
 expect(dialog.textContent).not.toContain('SO-DUE');
 expect(queryByRole(dialog,'button',{name:'查看订单清单'})).toBeNull();
 expect(updates).toHaveBeenLastCalledWith(expect.objectContaining({state:'access_changed',contentRestricted:true,dueOrderCount:undefined}));
});

it('refreshes the opened platform task as it switches models without reloading connection data', async () => {
 vi.useFakeTimers();
 vi.spyOn(document,'hidden','get').mockReturnValue(false);
 const executionStageSince=new Date(Date.now()-5_000).toISOString();
 let current={...row(),executor:'platform',state:'running',executionStage:'model',executionStageSince,
  modelFallbackSince:undefined as string|undefined,preparedImageCount:1,preparedPdfPageCount:2};
 const count=(suffix:string)=>seam.api.mock.calls.filter(([url])=>String(url).endsWith(suffix)).length;
 seam.api.mockImplementation((url:string)=>Promise.resolve(url.endsWith('/task')?{item:current}
  :url.includes('agent-identities')?{items:[identity()]}:url.endsWith('/history')?{items:[],nextCursor:null}:{items:[current],nextCursor:null}));
 try{
  act(paint);await flush();
  expect(getByText(host,'正在等待模型')).toBeTruthy();
  await click(getByText(host,'核对邮件'));
  const dialog=getByRole(document.body,'dialog',{name:'核对邮件'});
  expect(getByRole(dialog,'timer').textContent).toBe('· 5 秒');
 expect(getByRole(dialog,'status').textContent).toContain('本轮已准备 1 张图片 · 本轮已准备 2 页 PDF 图像');
  const connections=count('agent-identities?scope=mine');
  current={...current,modelFallbackSince:new Date(Date.now()+2_500).toISOString()};
  await act(async()=>vi.advanceTimersByTimeAsync(2_500));
  expect(getByText(dialog,'正在等待备用模型')).toBeTruthy();
  expect(getByText(getByRole(host,'table',{hidden:true}),'正在等待备用模型')).toBeTruthy();
  expect(getByRole(dialog,'timer').textContent).toBe('· 0 秒');
  expect(count('agent-identities?scope=mine')).toBe(connections);
  expect(count('/task')).toBe(2);

  const online=vi.spyOn(navigator,'onLine','get').mockReturnValue(false);
  await act(async()=>window.dispatchEvent(new Event('offline')));
  expect(getByText(dialog,'执行进度暂未更新')).toBeTruthy();
  expect(queryByRole(dialog,'timer')).toBeNull();
 expect(dialog.textContent).not.toContain('本轮已准备');
  await act(async()=>vi.advanceTimersByTimeAsync(2_500));
  expect(count('/task')).toBe(2);
  online.mockReturnValue(true);
  await act(async()=>window.dispatchEvent(new Event('online')));
  expect(count('/task')).toBe(3);
  expect(getByText(dialog,'正在等待备用模型')).toBeTruthy();
 }finally{vi.useRealTimers();vi.restoreAllMocks();}
});

it('does not return to preparation when a stale detail has the same control version and timestamp',async()=>{
 vi.useFakeTimers();
 vi.spyOn(document,'hidden','get').mockReturnValue(false);
 const preparing={...row(),executor:'platform',state:'running',executionStage:'model',preparingModel:true,
  snapshotVersion:5,executionStageSince:new Date(Date.now()-3000).toISOString()};
 const waiting={...preparing,preparingModel:undefined,snapshotVersion:6,executionStageSince:new Date().toISOString()};
 let current=preparing as typeof preparing|typeof waiting;
 seam.api.mockImplementation(async(url:string)=>url.endsWith('/task')?{item:current}
  :url.includes('agent-identities')?{items:[identity()]}:url.endsWith('/history')?{items:[],nextCursor:null}:{items:[current],nextCursor:null});
 try{
  act(paint);await flush();
  await click(getByText(host,'核对邮件'));
  const dialog=getByRole(document.body,'dialog',{name:'核对邮件'});
  expect(getByText(dialog,'正在准备资料')).toBeTruthy();
  current=waiting;
  await act(async()=>vi.advanceTimersByTimeAsync(2_500));
  expect(getByText(dialog,'正在等待模型')).toBeTruthy();
  current=preparing;
  await act(async()=>vi.advanceTimersByTimeAsync(2_500));
  expect(getByText(dialog,'正在等待模型')).toBeTruthy();
  expect(dialog.textContent).not.toContain('正在准备资料');
 }finally{vi.useRealTimers();vi.restoreAllMocks();}
});

it('keeps the latest progress per row and still applies a mask or removal from the list',async()=>{
 vi.useFakeTimers();
 vi.spyOn(document,'hidden','get').mockReturnValue(false);
 const preparing={...row(),executor:'platform',state:'running',executionStage:'model',preparingModel:true,snapshotVersion:5};
 const waiting={...preparing,preparingModel:undefined,snapshotVersion:6};
 const parallel={...preparing,id:'parallel',name:'核对订单'};
 let items:(typeof waiting|typeof preparing|(typeof preparing&{contentRestricted:true}))[]=[waiting,parallel];
 seam.api.mockImplementation(async(url:string)=>url.endsWith('/agent-tasks')?{items,nextCursor:null}
  :url.includes('agent-identities')?{items:[identity()]}:{platformAvailable:true});
 const taskRow=(name:string)=>getByText(host,name).closest('[role=row]')!;
 const refresh=()=>act(async()=>vi.advanceTimersByTimeAsync(10_000));
 try{
  act(paint);await flush();
  expect(getByText(taskRow(waiting.name),'正在等待模型')).toBeTruthy();
  items=[preparing,{...waiting,id:parallel.id,name:parallel.name}];
  await refresh();
  expect(getByText(taskRow(waiting.name),'正在等待模型')).toBeTruthy();
  expect(getByText(taskRow(parallel.name),'正在等待模型')).toBeTruthy();

  items=[{...preparing,name:'Agent任务',state:'access_changed',contentRestricted:true}];
  await refresh();
  expect(getByText(host,'Agent任务')).toBeTruthy();
  expect(host.textContent).not.toContain(waiting.name);
  expect(host.textContent).not.toContain(parallel.name);
  items=[waiting];
  await refresh();
  expect(getByText(taskRow(waiting.name),'正在等待模型')).toBeTruthy();
 }finally{vi.useRealTimers();vi.restoreAllMocks();}
});

it('shows the current tool and scheduled retry in task details only while progress is current',async()=>{
 vi.useFakeTimers();
 vi.spyOn(document,'hidden','get').mockReturnValue(false);
 const executionStageSince=new Date(Date.now()-3_000).toISOString();
 let current={...row(),executor:'platform',state:'running',executionStage:'tool' as string|undefined,executionStageSince,
  trail:[{at:executionStageSince,kind:'read',label:'读取附件 交期.pdf',completed:false}],
  executionIssue:undefined as {code:string;retryAt:string}|undefined,preparedImageCount:undefined as number|undefined,
  preparedPdfPageCount:undefined as number|undefined};
 seam.api.mockImplementation((url:string)=>Promise.resolve(url.endsWith('/task')?{item:current}
  :url.includes('agent-identities')?{items:[identity()]}:url.endsWith('/history')?{items:[],nextCursor:null}:{items:[current],nextCursor:null}));
 try{
  act(paint);await flush();
  await click(getByText(host,'核对邮件'));
  const dialog=getByRole(document.body,'dialog',{name:'核对邮件'});
  expect(getByRole(dialog,'status').textContent).toBe('读取附件 交期.pdf');
  expect(getByRole(dialog,'timer').textContent).toBe('· 3 秒');
  current={...current,version:4,state:'queued',executionStage:undefined,
   executionIssue:{code:'model_timeout',retryAt:new Date(Date.now()+10_000).toISOString()},
   preparedImageCount:1,preparedPdfPageCount:1};
  await act(async()=>vi.advanceTimersByTimeAsync(2500));
  expect(queryByRole(dialog,'status')).toBeNull();
  expect(dialog.textContent).not.toContain('本轮已准备');
  expect(getByText(dialog,'模型响应超时，等待重试')).toBeTruthy();
  expect(getByRole(dialog,'timer').textContent).toBe('· 最早 8 秒后重试');
  vi.spyOn(navigator,'onLine','get').mockReturnValue(false);
  await act(async()=>window.dispatchEvent(new Event('offline')));
  expect(queryByRole(dialog,'timer')).toBeNull();
 }finally{vi.useRealTimers();vi.restoreAllMocks();}
});

it('shows the current quota pause in task details without displaying a superseded model error',async()=>{
 const current={...row(),executor:'platform',state:'paused',pausedByDailyModelQuota:true,
  executionIssue:{code:'model_timeout'}};
 seam.api.mockImplementation(async(url:string)=>url.endsWith('/task')?{item:current}
  :url.includes('agent-identities')?{items:[identity()]}:url.endsWith('/history')?{items:[],nextCursor:null}:{items:[current],nextCursor:null});
 act(paint);await flush();
 await click(getByText(host,current.name));
 const dialog=getByRole(document.body,'dialog',{name:current.name});
 expect(getByText(dialog,'今日模型额度已用完')).toBeTruthy();
 expect(getByText(dialog,'额度恢复后，可在任务到期前继续。')).toBeTruthy();
 expect(queryByRole(dialog,'button',{name:'继续任务'})).toBeTruthy();
 expect(dialog.textContent).not.toContain('模型响应超时');
});

it('refreshes the visible task list without requerying stable connection settings on every poll',async()=>{
 vi.useFakeTimers();
 const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(false);
 const online=vi.spyOn(navigator,'onLine','get').mockReturnValue(true);
 const count=(suffix:string)=>seam.api.mock.calls.filter(([url])=>String(url).endsWith(suffix)).length;
 const api=seam.api.getMockImplementation()!;
 seam.api.mockImplementation((url:string,init?:RequestInit)=>url.endsWith('/agent-task-capabilities')
  ? Promise.resolve({platformAvailable:true}) : api(url,init));
 try{
  act(paint);await flush();
  expect(count('/agent-tasks')).toBe(1);
  expect(count('/agent-identities?scope=mine')).toBe(1);
  expect(count('/agent-task-capabilities')).toBe(1);
  await act(async()=>vi.advanceTimersByTimeAsync(20_000));
  expect(count('/agent-tasks')).toBe(3);
  expect(count('/agent-identities?scope=mine')).toBe(1);
  expect(count('/agent-task-capabilities')).toBe(1);

  hidden.mockReturnValue(true);
  await act(async()=>vi.advanceTimersByTimeAsync(20_000));
  expect(count('/agent-tasks')).toBe(3);
  hidden.mockReturnValue(false);
  await act(async()=>document.dispatchEvent(new Event('visibilitychange')));
  expect(count('/agent-tasks')).toBe(4);
  expect(count('/agent-identities?scope=mine')).toBe(2);
  await click(getByRole(host,'button',{name:'刷新'}));
  expect(count('/agent-task-capabilities')).toBe(3);
  online.mockReturnValue(false);
  await act(async()=>vi.advanceTimersByTimeAsync(10_000));
  expect(count('/agent-tasks')).toBe(5);
  online.mockReturnValue(true);
  await act(async()=>window.dispatchEvent(new Event('online')));
  expect(count('/agent-tasks')).toBe(6);
  expect(count('/agent-identities?scope=mine')).toBe(4);
 }finally{vi.useRealTimers();vi.restoreAllMocks();}
});

it('keeps cached task states accurate while the task list is offline or its refresh fails',async()=>{
 vi.spyOn(document,'hidden','get').mockReturnValue(false);
 const online=vi.spyOn(navigator,'onLine','get').mockReturnValue(true);
 const running={...row(),executor:'platform',state:'running',executionStage:'model'};
 const finished={...running,id:'finished',name:'已核对邮件',state:'succeeded'};
 let current=running;
 let failRefresh=false;
 const api=seam.api.getMockImplementation()!;
 seam.api.mockImplementation((url:string,init?:RequestInit)=>url.endsWith('/agent-tasks')
  ? failRefresh?Promise.reject(new Error('临时读取失败')):Promise.resolve({items:[current,finished],nextCursor:null})
  : api(url,init));
 act(paint);await flush();
 expect(getByText(host,'正在等待模型')).toBeTruthy();
 const listReads=()=>seam.api.mock.calls.filter(([url])=>String(url).endsWith('/agent-tasks')).length;
 const beforeOffline=listReads();
 online.mockReturnValue(false);
 await act(async()=>window.dispatchEvent(new Event('offline')));
 expect(listReads()).toBe(beforeOffline);
 expect(getByText(host,'执行进度暂未更新')).toBeTruthy();
 expect(getByText(host,'执行结束')).toBeTruthy();
 failRefresh=true;
 online.mockReturnValue(true);
 await act(async()=>window.dispatchEvent(new Event('online')));
 expect(listReads()).toBe(beforeOffline+1);
 expect(getByText(host,'执行进度暂未更新')).toBeTruthy();
 expect(getByText(host,'任务读取失败')).toBeTruthy();
 failRefresh=false;
 current={...running,state:'succeeded'};
 await click(getByRole(host,'button',{name:'刷新'}));
 expect(host.textContent).not.toContain('执行进度暂未更新');
 expect(getByText(host,'核对邮件').closest('[role="row"]')?.textContent).toContain('执行结束');
 online.mockRestore();
});

it('hides the cached retry time in task details until its own read recovers',async()=>{
 vi.spyOn(document,'hidden','get').mockReturnValue(false);
 const online=vi.spyOn(navigator,'onLine','get').mockReturnValue(true);
 const queued={...row(),executor:'platform',executionIssue:{code:'model_timeout',retryAt:'2026-11-01T00:05:00Z'}};
 let detailFails=false;
 const api=seam.api.getMockImplementation()!;
 seam.api.mockImplementation((url:string,init?:RequestInit)=>url.endsWith('/task')
  ? detailFails?Promise.reject(new Error('临时详情读取失败')):Promise.resolve({item:queued})
  : url.endsWith('/agent-tasks')?Promise.resolve({items:[queued],nextCursor:null}):api(url,init));
 act(paint);await flush();
 await click(getByText(host,'核对邮件'));
 const dialog=getByRole(document.body,'dialog',{name:'核对邮件'});
 expect(getByText(dialog,/下次重试/)).toBeTruthy();
 online.mockReturnValue(false);
 await act(async()=>window.dispatchEvent(new Event('offline')));
 expect(getByText(dialog,'执行进度暂未更新')).toBeTruthy();
 expect(dialog.textContent).not.toContain('下次重试');
 detailFails=true;
 online.mockReturnValue(true);
 await act(async()=>window.dispatchEvent(new Event('online')));
 expect(getByText(dialog,'执行进度暂未更新')).toBeTruthy();
 expect(dialog.textContent).not.toContain('下次重试');
 detailFails=false;
 await act(async()=>window.dispatchEvent(new Event('focus')));
 expect(dialog.textContent).not.toContain('执行进度暂未更新');
 expect(getByText(dialog,/下次重试/)).toBeTruthy();
 online.mockRestore();
});

it('checks connection metadata on the next visible poll after a transient failure',async()=>{
 vi.useFakeTimers();
 vi.spyOn(document,'hidden','get').mockReturnValue(false);
 const api=seam.api.getMockImplementation()!;
 let attempts=0;
 seam.api.mockImplementation((url:string,init?:RequestInit)=>{
  if(url.endsWith('/agent-task-capabilities'))return Promise.resolve({platformAvailable:true});
  if(url.includes('agent-identities')&&++attempts===1)return Promise.reject(new Error('临时连接失败'));
  return api(url,init);
 });
 try{
  act(paint);await flush();
  expect(getByText(host,'Agent连接读取失败')).toBeTruthy();
  await act(async()=>vi.advanceTimersByTimeAsync(10_000));
  expect(attempts).toBe(2);
  expect(host.textContent).not.toContain('Agent连接读取失败');
  await act(async()=>vi.advanceTimersByTimeAsync(10_000));
  expect(attempts).toBe(2);
 }finally{vi.useRealTimers();vi.restoreAllMocks();}
});

it('keeps the loaded task pages through refresh and rechecks access to older rows',async()=>{
 vi.useFakeTimers();
 vi.spyOn(document,'hidden','get').mockReturnValue(false);
 const api=seam.api.getMockImplementation()!;
 const recent={...row(),name:'当前一页的任务'};
 const older={...row(),id:'second-task',name:'旧一页的报告'};
 let refreshed=false;
 const cursors:string[]=[];
 seam.api.mockImplementation((url:string,init?:RequestInit)=>{
  if(url.endsWith('/agent-tasks'))return Promise.resolve({items:[recent],nextCursor:refreshed?'fresh-cursor':'earlier-cursor'});
  const cursor=new URL(url,'http://local.test').searchParams.get('cursor');
  if(cursor){
   cursors.push(cursor);
   return Promise.resolve({items:[refreshed?{...older,name:'Agent任务',state:'access_changed',contentRestricted:true}:older],nextCursor:null});
  }
  return api(url,init);
 });
 try{
  act(paint);await flush();
  await click(getByRole(host,'button',{name:'加载更多'}));
  expect(getByText(host,older.name)).toBeTruthy();
  refreshed=true;
  await act(async()=>vi.advanceTimersByTimeAsync(10_000));
  expect(cursors).toEqual(['earlier-cursor','fresh-cursor']);
  expect(getByText(host,'当前一页的任务')).toBeTruthy();
  expect(getByText(host,'Agent任务')).toBeTruthy();
  expect(host.textContent).not.toContain(older.name);
  expect(queryByRole(host,'button',{name:'加载更多'})).toBeNull();
 }finally{vi.useRealTimers();vi.restoreAllMocks();}
});

it('lets a pending older page finish without the automatic refresh aborting it',async()=>{
 vi.useFakeTimers();
 vi.spyOn(document,'hidden','get').mockReturnValue(false);
 const api=seam.api.getMockImplementation()!;
 let reply:(value:unknown)=>void=()=>{};
 let signal:AbortSignal|undefined,firstPageReads=0;
 seam.api.mockImplementation((url:string,init?:RequestInit)=>{
  if(url.endsWith('/agent-tasks')){
   firstPageReads++;return Promise.resolve({items:[row()],nextCursor:'older'});
  }
  if(url.endsWith('?cursor=older')){
   signal=init?.signal??undefined;
   return new Promise(resolve=>{reply=resolve;});
  }
  return api(url,init);
 });
 try{
  act(paint);await flush();
  await act(async()=>vi.advanceTimersByTimeAsync(7_000));
  await click(getByRole(host,'button',{name:'加载更多'}));
  await act(async()=>vi.advanceTimersByTimeAsync(3_000));
  expect(signal?.aborted).toBe(false);
  expect(firstPageReads).toBe(1);
  await act(async()=>reply({items:[{...row(),id:'second',name:'已加载旧任务'}],nextCursor:null}));
  expect(getByText(host,'已加载旧任务')).toBeTruthy();
 }finally{vi.useRealTimers();vi.restoreAllMocks();}
});

it.each([
 ['personal', {executor:'platform',conversationId:'c_original_report'}, '打开原对话', ['assistant','task',{section:'task-origin'}]],
 ['automation', {executor:'platform',automationId:'rule-original'}, '打开原规则', ['assistant','task',{section:'automations',automationId:'rule-original'}]],
 ['external', {executor:'external',conversationId:'c_external_report'}, undefined, []],
 ['restricted', {executor:'platform',conversationId:'c_restricted_report',contentRestricted:true}, undefined, []],
] as const)('offers an exact origin only for a readable task with an origin (%s)',async(_kind,metadata,label,route)=>{
 const report={...row(),...metadata,state:'succeeded',result:'模拟订单已核对',canControl:false};
 const api=seam.api.getMockImplementation()!;
 seam.api.mockImplementation((url:string,init?:RequestInit)=>url.endsWith('/agent-tasks')
  ? Promise.resolve({items:[report],nextCursor:null}) : url.endsWith('/task') ? Promise.resolve({item:report}) : api(url,init));
 act(paint);await flush();await click(getByText(host,report.name));
 const dialog=getByRole(document.body,'dialog',{name:report.name});
 if(label){
  await click(getByRole(dialog,'button',{name:label}));
  expect(seam.go).toHaveBeenCalledExactlyOnceWith(...route);
 }else{
  expect(queryByRole(dialog,'button',{name:'打开原对话'})).toBeNull();
  expect(queryByRole(dialog,'button',{name:'打开原规则'})).toBeNull();
 }
 expect(seam.api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
});

it('returns the task detail to its original automation rule when closed',async()=>{
 seam.routeId='task';seam.automationId='rule-a';
 seam.api.mockImplementation((url:string)=>Promise.resolve(url.endsWith('/task')?{item:{...row(),automationId:'rule-a'}}:url.includes('agent-identities')?{items:[identity()]}:{items:[],nextCursor:null}));
 act(paint);await flush();
 await click(getByRole(getByRole(document.body,'dialog',{name:'核对邮件'}),'button',{name:'关闭'}));
 expect(seam.go).toHaveBeenCalledExactlyOnceWith('assistant','task',{section:'automations',automationId:'rule-a'});
});
it('opens the exact notification task even when it is absent from the first list page',async()=>{
 seam.routeId='older-task';seam.api.mockImplementation((url:string)=>Promise.resolve(url.endsWith('/older-task')?{item:{...row(),id:'older-task',name:'核对旧交接',state:'waiting_human',questions:[{id:'q',question:'请提供书面交期。',askedAt:'2026-11-01T00:00:00Z'}]}}:url.includes('/history')?{items:[],nextCursor:null}:url.includes('agent-identities')?{items:[identity()]}:{items:[],nextCursor:null}));
 act(paint);await flush();const dialog=getByRole(document.body,'dialog',{name:'核对旧交接'});expect(dialog.textContent).toContain('请提供书面交期。');expect(getByRole(dialog,'button',{name:'补充资料'})).toBeTruthy();expect(seam.api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
});
it('does not show list-cached instructions while checking fresh detail access',async()=>{
 let receive!: (value:unknown)=>void;
 const fresh=new Promise(resolve=>{receive=resolve;});
 seam.api.mockImplementation((url:string)=>url.endsWith('/task')?fresh:Promise.resolve(url.includes('agent-identities')?{items:[identity()]}:url.includes('/history')?{items:[]}:{items:[row()],nextCursor:null}));
 act(paint);await flush();await click(getByText(host,'核对邮件'));
 expect(getByRole(document.body,'dialog').textContent).not.toContain(row().instructions);
 await act(async()=>receive({item:{...row(),name:'Agent任务',state:'access_changed',instructions:''}}));await flush();
 expect(getByRole(document.body,'dialog',{name:'Agent任务'}).textContent).toContain('权限已变化');
});
it('opens the exact notified task while its history has yet to respond',async()=>{
 seam.routeId='task';
 seam.api.mockImplementation((url:string)=>url.includes('/history')?new Promise(()=>{}):Promise.resolve(url.endsWith('/task')?{item:row()}:url.includes('agent-identities')?{items:[identity()]}:{items:[],nextCursor:null}));
 act(paint);await flush();
 expect(getByRole(document.body,'dialog',{name:'核对邮件'}).textContent).toContain(row().instructions);
});
it('makes the task list usable before connections or capabilities respond',async()=>{
 seam.api.mockImplementation((url:string)=>{
  if(url.includes('agent-identities')||url.endsWith('/agent-task-capabilities'))return new Promise(()=>{});
  return Promise.resolve(url.endsWith('/task')?{item:row()}:url.includes('/history')?{items:[]}:{items:[row()],nextCursor:null});
 });
 act(paint);await flush();
 expect((getByRole(host,'button',{name:'刷新'}) as HTMLButtonElement).disabled).toBe(false);
 expect((getByRole(host,'button',{name:'新建任务'}) as HTMLButtonElement).disabled).toBe(true);
 await click(getByText(host,'核对邮件'));
 expect(getByRole(document.body,'dialog',{name:'核对邮件'}).textContent).toContain(row().instructions);
});
it('releases a stalled list at its deadline and retries it from the same page',async()=>{
 vi.useFakeTimers();
 try{
  let reads=0,signal:AbortSignal|undefined;
  seam.api.mockImplementation((url:string,init:any)=>{
   if(url.endsWith('/agent-tasks')&&++reads===1){signal=init.signal;return new Promise(()=>{});}
   return Promise.resolve(url.includes('agent-identities')?{items:[identity()]}:{items:[row()],nextCursor:null});
  });
  act(paint);await flush();await act(async()=>vi.advanceTimersByTimeAsync(8_000));
  expect(signal?.aborted).toBe(true);
  expect(host.textContent).toContain('任务列表读取超时');
  await click(getByRole(host,'button',{name:'刷新'}));
  expect(reads).toBe(2);expect(getByText(host,'核对邮件')).toBeTruthy();
 }finally{vi.useRealTimers();}
});
it('retries the exact task after a detail timeout without showing list-cached content',async()=>{
 vi.useFakeTimers();
 try {
  seam.routeId='task';
  let attempts=0,firstSignal:AbortSignal|undefined;
  seam.api.mockImplementation((url:string,init:any)=>{
   if(url.endsWith('/task')&&++attempts===1){firstSignal=init.signal;return new Promise(()=>{});}
   return Promise.resolve(url.endsWith('/task')?{item:row()}:url.includes('agent-identities')?{items:[identity()]}:url.includes('/history')?{items:[]}:{items:[row()],nextCursor:null});
  });
  act(paint);await flush();
  await act(async()=>vi.advanceTimersByTimeAsync(8_000));
  const timeout=getByRole(document.body,'dialog',{name:'任务'});
  expect(timeout.textContent).toContain('任务详情读取超时');
  expect(firstSignal?.aborted).toBe(true);
  expect(timeout.textContent).not.toContain(row().instructions);
  await click(getByRole(timeout,'button',{name:'重试'}));
  expect(attempts).toBe(2);
  expect(getByRole(document.body,'dialog',{name:'核对邮件'}).textContent).toContain(row().instructions);
 } finally {vi.useRealTimers();}
});
it('shows a scheduled continuation with pause and stop controls without presenting a waiting task as running',async()=>{
 const waiting={...row(),state:'waiting_time',resumeAt:'2026-11-01T08:00:00Z'};seam.api.mockImplementation((url:string)=>Promise.resolve(url.endsWith('/task')?{item:waiting}:url.includes('/history')?{items:[],nextCursor:null}:url.includes('agent-identities')?{items:[identity()]}:{items:[waiting],nextCursor:null}));act(paint);await flush();await click(getByText(host,'核对邮件'));const dialog=getByRole(document.body,'dialog',{name:'核对邮件'});expect(dialog.textContent).toContain('计划继续');expect(dialog.textContent).toContain('等待继续');expect(dialog.textContent).not.toContain('执行中');expect(getByRole(dialog,'button',{name:'暂停任务'})).toBeTruthy();expect(getByRole(dialog,'button',{name:'停止任务'})).toBeTruthy();expect(queryByRole(dialog,'button',{name:'继续任务'})).toBeNull();
});
it('shows the watched original and maximum deadline, keeps stop controls and opens the exact source',async()=>{
 const waiting={...row(),state:'waiting_condition',resumeAt:'2026-11-01T08:00:00Z',waitingFor:{type:'email',id:'original',label:'PO-1042',link:'bambook://open?view=emails&id=original'},nextCheckAt:'2026-11-01T00:00:30Z'};
 seam.api.mockImplementation((url:string)=>Promise.resolve(url.endsWith('/task')?{item:waiting}:url.includes('/history')?{items:[],nextCursor:null}:url.includes('agent-identities')?{items:[identity()]}:{items:[waiting],nextCursor:null}));act(paint);await flush();await click(getByText(host,'核对邮件'));const dialog=getByRole(document.body,'dialog',{name:'核对邮件'});
 expect(dialog.textContent).toContain('等待资料变化');expect(dialog.textContent).toContain('PO-1042');expect(dialog.textContent).toContain('等待截止');expect(dialog.textContent).not.toContain('计划继续');expect(queryByRole(dialog,'button',{name:'继续任务'})).toBeNull();expect(getByRole(dialog,'button',{name:'暂停任务'})).toBeTruthy();expect(getByRole(dialog,'button',{name:'停止任务'})).toBeTruthy();await click(getByRole(dialog,'button',{name:'查看原资料'}));expect(seam.go).toHaveBeenCalledWith('emails','original',undefined);
});
it('labels a condition timeout without claiming that the business condition has been satisfied',async()=>{
 const ready={...row(),wakeReason:'deadline',requiredRead:{type:'email',id:'original'}};
 seam.api.mockImplementation((url:string)=>Promise.resolve(url.endsWith('/task')?{item:ready}:url.includes('/history')?{items:[],nextCursor:null}:url.includes('agent-identities')?{items:[identity()]}:{items:[ready],nextCursor:null}));act(paint);await flush();await click(getByText(host,'核对邮件'));const dialog=getByRole(document.body,'dialog',{name:'核对邮件'});
 expect(dialog.textContent).toContain('继续原因');expect(dialog.textContent).toContain('到达最晚时间');expect(dialog.textContent).not.toContain('条件已满足');expect(queryByRole(dialog,'button',{name:'查看原资料'})).toBeNull();
});
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;vi.clearAllMocks();seam.identity='A';seam.userId='sales';seam.routeId='';seam.automationId='';Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:seam.copy.mockResolvedValue(undefined)}});host=document.createElement('div');document.body.append(host);root=createRoot(host);seam.api.mockImplementation((url:string,init:any)=>Promise.resolve(init?.method==='POST'?{item:row()}:url.includes('agent-identities')?{items:[identity()],nextCursor:null}:url.includes('/history')?{items:[],nextCursor:null}:url.endsWith('/task')?{item:row()}:{items:[row()],nextCursor:null}));});
afterEach(()=>{act(()=>root.unmount());host.remove();});
it('shows idle tasks honestly and creates only a queued task without claiming or issuing a connection',async()=>{
 act(paint);await flush();expect(getByText(host,'待领取')).toBeTruthy();expect(host.textContent).not.toContain('执行中');
 await click(getByRole(host,'button',{name:'新建任务'}));
 await act(async()=>{fireEvent.change(getByLabelText(document.body,/Agent连接/,{selector:'select'}),{target:{value:'identity'}});fireEvent.input(getByLabelText(document.body,/任务名称/,{selector:'input'}),{target:{value:'核对新来信'}});fireEvent.input(getByLabelText(document.body,/任务内容/,{selector:'textarea'}),{target:{value:'核对当前授权来信，并保留原文依据。'}});});
 await click(getByRole(document.body,'button',{name:'安排任务',exact:true}));
 const writes=seam.api.mock.calls.filter(([,init])=>init?.method==='POST');expect(writes).toHaveLength(1);expect(writes[0][0]).toMatch(/\/agent-tasks$/);expect(JSON.parse(writes[0][1].body)).toMatchObject({identityId:'identity',name:'核对新来信'});expect(JSON.stringify(writes)).not.toContain('/claim');
});
it('copies only a task-specific credential, conceals it in the page, and discards it after an account switch',async()=>{
 seam.api.mockImplementation((url:string,init:any)=>Promise.resolve(init?.method==='POST'?{item:row(),token:'private-task-control'}:url.includes('agent-identities')?{items:[identity()]}:url.includes('/history')?{items:[],nextCursor:null}:url.endsWith('/task')?{item:row()}:{items:[row()],nextCursor:null}));
 act(paint);await flush();await click(getByText(host,'核对邮件'));await click(getByRole(document.body,'button',{name:'连接Agent',exact:true}));await click(getByRole(document.body,'button',{name:'生成任务连接'}));
 const token=getByLabelText(document.body,'连接凭据',{selector:'input'}) as HTMLInputElement;expect(token.type).toBe('password');expect(document.body.textContent).not.toContain('private-task-control');
 await click(getByRole(document.body,'button',{name:'复制配置'}));const config=JSON.parse(seam.copy.mock.calls[0][0]);expect(config.mcpServers['bambook-task'].headers).toEqual({'x-bambook-task-control':'private-task-control'});expect(JSON.stringify(config)).not.toContain('x-bambook-agent-key');
 seam.identity='B';seam.userId='other';act(paint);await flush();expect(document.body.innerHTML).not.toContain('private-task-control');
});
it.each(['found','missing'])('reads an uncertain creation receipt before explicitly resending when it is %s',async receipt=>{
 const posts:any[]=[],receiptReads:string[]=[];
 seam.api.mockImplementation(async(url:string,init:any)=>{
  if(init?.method==='POST'){posts.push(JSON.parse(init.body));if(posts.length===1)throw Error('网络中断');return {item:row()};}
  if(url.includes('/agent-tasks/receipt/')){
   receiptReads.push(url);
   if(receipt==='missing')throw Object.assign(Error('未找到原回执'),{status:404});
   return {item:row()};
  }
  return url.includes('agent-identities')?{items:[identity()]}:{items:[row()],nextCursor:null};
 });
 act(paint);await flush();await click(getByRole(host,'button',{name:'新建任务'}));
 await act(async()=>{fireEvent.change(getByLabelText(document.body,/Agent连接/,{selector:'select'}),{target:{value:'identity'}});fireEvent.input(getByLabelText(document.body,/任务名称/,{selector:'input'}),{target:{value:'核对新来信'}});fireEvent.input(getByLabelText(document.body,/任务内容/,{selector:'textarea'}),{target:{value:'核对授权来信'}});});
 await click(getByRole(document.body,'button',{name:'安排任务',exact:true}));expect((getByLabelText(document.body,/任务名称/,{selector:'input'}) as HTMLInputElement).disabled).toBe(true);
 await click(getByRole(document.body,'button',{name:'核对原操作'}));
 expect(posts).toHaveLength(1);
 expect(receiptReads).toEqual([expect.stringMatching(new RegExp('/agent-tasks/receipt/'+posts[0].requestId+'$'))]);
 if(receipt==='missing'){
  expect(getByText(document.body,'暂未查到原提交回执')).toBeTruthy();
  expect((getByLabelText(document.body,/任务名称/,{selector:'input'}) as HTMLInputElement).disabled).toBe(true);
  await click(getByRole(document.body,'button',{name:'重发原任务'}));
  expect(posts).toEqual([posts[0],posts[0]]);
 }
 expect(queryByRole(document.body,'dialog',{name:'新建任务'})).toBeNull();
});

it.each(['found','missing'])('keeps the original task submission through reload for the same account (%s)',async receipt=>{
 const scope=JSON.stringify(['reload-owner','workspace']);
 const renders=()=>root.render(<MistRoot><ToastProvider><AssistantConversationProvider scope={seam.identity+':workspace'} controlStorageScope={JSON.stringify([seam.userId,'workspace'])}><AgentTasks onConnections={()=>{}}/></AssistantConversationProvider></ToastProvider></MistRoot>);
 const posts:any[]=[],reads:string[]=[];
 seam.userId='reload-owner';sessionStorage.removeItem('mist.xiaozhu.manual-task:'+scope);
 seam.api.mockImplementation(async(url:string,init:any)=>{
  if(init?.method==='POST'){posts.push(JSON.parse(init.body));if(posts.length===1)throw Error('网络中断');return {item:row()};}
  if(url.includes('/agent-tasks/receipt/')){
   reads.push(url);
   if(receipt==='missing')throw Object.assign(Error('未找到原回执'),{status:404});
   return {item:row()};
  }
  return url.includes('agent-identities')?{items:[identity()]}:{items:[row()],nextCursor:null};
 });
 try{
  act(renders);await flush();await click(getByRole(host,'button',{name:'新建任务'}));
  await act(async()=>{
   fireEvent.change(getByLabelText(document.body,/Agent连接/,{selector:'select'}),{target:{value:'identity'}});
   fireEvent.input(getByLabelText(document.body,/任务名称/,{selector:'input'}),{target:{value:'核对原交办'}});
   fireEvent.input(getByLabelText(document.body,/任务内容/,{selector:'textarea'}),{target:{value:'保留这一次交办的原表单。'}});
  });
  await click(getByRole(document.body,'button',{name:'安排任务',exact:true}));
  expect(posts).toHaveLength(1);
  act(()=>root.unmount());root=createRoot(host);
  seam.userId='different-account';seam.identity='new-session';act(renders);await flush();
  expect(queryByRole(host,'button',{name:'核对原交办'})).toBeNull();
  seam.userId='reload-owner';seam.identity='fresh-session';act(renders);await flush();
  await click(getByRole(host,'button',{name:'核对原交办'}));
  const instructions=getByLabelText(document.body,/任务内容/,{selector:'textarea'}) as HTMLTextAreaElement;
  expect(instructions.value).toBe(posts[0].instructions);expect(instructions.disabled).toBe(true);
  await click(getByRole(document.body,'button',{name:'核对原操作'}));
  expect(posts).toHaveLength(1);expect(reads[0]).toMatch(new RegExp('/agent-tasks/receipt/'+posts[0].requestId+'$'));
  if(receipt==='missing'){
   await click(getByRole(document.body,'button',{name:'重发原任务'}));
   expect(posts).toEqual([posts[0],posts[0]]);
  }
  expect(queryByRole(host,'button',{name:'核对原交办'})).toBeNull();
 }finally{sessionStorage.removeItem('mist.xiaozhu.manual-task:'+scope);}
});

it('refreshes the open task and its history even after it leaves the first page',async()=>{
 let advanced=false;
 seam.api.mockImplementation((url:string)=>Promise.resolve(url.includes('agent-identities')?{items:[identity()],nextCursor:null}:url.includes('/history')?{items:advanced?[{action:'checkpoint',version:5,at:'2026-11-01T00:01:00Z',actorName:'邮件助理',actorId:'sales',state:'running'}]:[],nextCursor:null}:url.endsWith('/task')?{item:{...row(),state:advanced?'running':'queued',checkpoint:advanced?'当前检查点':''}}:{items:advanced?[]:[row()],nextCursor:null}));
 act(paint);await flush();await click(getByText(host,'核对邮件'));advanced=true;await click(getByRole(host,'button',{name:'刷新'}));
 expect(getByText(document.body,'当前检查点')).toBeTruthy();expect(getByText(document.body,'保存检查点')).toBeTruthy();expect(getByText(document.body,'执行中')).toBeTruthy();
});
it('refreshes the open history even when the selected detail request hangs',async()=>{
 const paused={...row(),state:'paused'};
 let refreshing=false;
 seam.api.mockImplementation((url:string)=>{
  if(url.endsWith('/task'))return refreshing?new Promise(()=>{}):Promise.resolve({item:paused});
  if(url.endsWith('/history'))return Promise.resolve({items:refreshing?[{action:'resume',version:4,at:'2026-11-01T00:01:00Z',actorName:'顾言'}]:[],nextCursor:null});
  return Promise.resolve(url.includes('agent-identities')?{items:[identity()]}:{items:[paused],nextCursor:null});
 });
 act(paint);await flush();await click(getByText(host,'核对邮件'));
 refreshing=true;
 await click(getByRole(host,'button',{name:'刷新'}));
 const dialog=getByRole(document.body,'dialog',{name:'核对邮件'});
 expect(dialog.querySelector('.mist-drawer-body')?.textContent).toContain('继续任务');
 expect(getByText(dialog,'已暂停')).toBeTruthy();
});

it('rechecks history if the current read started before a task state transition',async()=>{
 let update=false,releaseHistory:((value:unknown)=>void)|undefined;
 const running={...row(),executor:'platform',state:'running'};
 const finished={action:'finished',version:4,at:'2026-11-01T00:01:00Z',actorName:'顾言'};
 seam.api.mockImplementation((url:string)=>{
  if(url.endsWith('/task'))return Promise.resolve({item:update?{...running,state:'succeeded',version:4,result:'核对报告'}:running});
  if(url.endsWith('/history')){
   if(!update)return Promise.resolve({items:[],nextCursor:null});
   if(!releaseHistory)return new Promise(resolve=>{releaseHistory=resolve;});
   return Promise.resolve({items:[finished],nextCursor:null});
  }
  return Promise.resolve(url.includes('agent-identities')?{items:[identity()]}:{items:[running],nextCursor:null});
 });
 act(paint);await flush();await click(getByText(host,'核对邮件'));
 update=true;
 await click(getByRole(host,'button',{name:'刷新'}));
 const dialog=getByRole(document.body,'dialog',{name:'核对邮件'});
 expect(getByText(dialog,'核对报告')).toBeTruthy();
 expect(releaseHistory).toBeTypeOf('function');
 await act(async()=>releaseHistory?.({items:[],nextCursor:null}));
 await flush();
 expect(dialog.textContent?.match(/执行结束/g)).toHaveLength(2);
});

it('loads the finish event as the active task reaches its report, before the list poll',async()=>{
 vi.useFakeTimers();
 vi.spyOn(document,'hidden','get').mockReturnValue(false);
 const running={...row(),executor:'platform',state:'running'};
 let selected=running;
 const events=[{action:'claimed',version:3,at:'2026-11-01T00:01:00Z',actorName:'邮件助理'}];
 seam.api.mockImplementation((url:string)=>Promise.resolve(url.endsWith('/task')?{item:selected}
  :url.endsWith('/history')?{items:[...events],nextCursor:null}
  :url.includes('agent-identities')?{items:[identity()]}:{items:[running],nextCursor:null}));
 try{
  act(paint);await flush();await click(getByText(host,'核对邮件'));
  const dialog=getByRole(document.body,'dialog',{name:'核对邮件'});
  expect(getByText(dialog,'执行器领取')).toBeTruthy();
  selected={...running,state:'succeeded',version:4,result:'核对报告'};
  events.unshift({action:'finished',version:4,at:'2026-11-01T00:02:00Z',actorName:'邮件助理'});
  await act(async()=>vi.advanceTimersByTimeAsync(2_500));
  expect(getByText(dialog,'核对报告')).toBeTruthy();
  expect(getByText(dialog,'执行器领取')).toBeTruthy();
  expect(dialog.textContent?.match(/执行结束/g)).toHaveLength(2);
  expect(seam.api.mock.calls.filter(([url])=>String(url).endsWith('/agent-tasks'))).toHaveLength(1);
 }finally{vi.useRealTimers();vi.restoreAllMocks();}
});
it('retries the failed newest history page without jumping to the older cursor',async()=>{
 vi.useFakeTimers();
 vi.spyOn(document,'hidden','get').mockReturnValue(false);
 const running={...row(),executor:'platform',state:'running'};
 let selected=running,historyFails=false;
 seam.api.mockImplementation((url:string)=>{
  if(url.endsWith('/history')&&historyFails)return Promise.reject(new Error('记录刷新失败'));
  return Promise.resolve(url.endsWith('/task')?{item:selected}
   :url.endsWith('/history')?{items:[],nextCursor:'older-history'}
   :url.includes('agent-identities')?{items:[identity()]}:{items:[running],nextCursor:null});
 });
 try{
  act(paint);await flush();await click(getByText(host,'核对邮件'));
  const dialog=getByRole(document.body,'dialog',{name:'核对邮件'});
  expect(getByRole(dialog,'button',{name:'更多记录'})).toBeTruthy();
  selected={...running,state:'succeeded',version:4};
  historyFails=true;
  await act(async()=>vi.advanceTimersByTimeAsync(2_500));
  expect(getByText(dialog,'任务记录读取失败')).toBeTruthy();
  historyFails=false;
  await click(getByRole(dialog,'button',{name:'重试'}));
  expect(String(seam.api.mock.lastCall?.[0])).toMatch(/\/task\/history$/);
  expect(dialog.textContent).not.toContain('任务记录读取失败');
 }finally{vi.useRealTimers();vi.restoreAllMocks();}
});
it('includes active owner connections beyond the first page',async()=>{
 seam.api.mockImplementation((url:string)=>Promise.resolve(url.includes('agent-identities')?url.includes('cursor=next')?{items:[identity()],nextCursor:null}:{items:[],nextCursor:'next'}:{items:[],nextCursor:null}));
 act(paint);await flush();await click(getByRole(host,'button',{name:'新建任务'}));expect(getByRole(document.body,'option',{name:'邮件助理 · 可办理'})).toBeTruthy();
});
it('keeps the owner stop action reachable for a masked task without offering new execution',async()=>{
 const masked={...row(),name:'Agent任务',state:'access_changed',instructions:'',canControl:true};
 let current=masked;
 seam.api.mockImplementation((url:string,init:any)=>{
  if(init?.method==='POST')current={...masked,state:'cancelled',canControl:false};
  return Promise.resolve(init?.method==='POST'||url.endsWith('/task')?{item:current}:url.includes('agent-identities')?{items:[{...identity(),state:'invalid',canIssue:false,canRevoke:true}],nextCursor:null}:url.includes('/history')?{items:[],nextCursor:null}:{items:[current],nextCursor:null});
 });
 act(paint);await flush();expect((getByRole(host,'button',{name:'新建任务'}) as HTMLButtonElement).disabled).toBe(true);expect(getByRole(host,'button',{name:'新建任务'}).title).toBe('当前无AI使用权限');await click(getByText(host,'Agent任务'));expect(queryByRole(document.body,'button',{name:'连接Agent',exact:true})).toBeNull();expect(queryByRole(document.body,'button',{name:'继续任务'})).toBeNull();
 const dialog=getByRole(document.body,'dialog',{name:'Agent任务'});
 expect(dialog.textContent).toContain('权限已变化');
 expect(dialog.textContent).not.toContain('可办理');
 expect(queryByRole(dialog,'button',{name:'暂停任务'})).toBeNull();
 await click(getByRole(document.body,'button',{name:'停止任务',exact:true}));await click(getByRole(document.body,'button',{name:'确认',exact:true}));const writes=seam.api.mock.calls.filter(([,init])=>init?.method==='POST');expect(writes).toHaveLength(1);expect(writes[0][0]).toMatch(/\/task\/cancel$/);expect(JSON.parse(writes[0][1].body).version).toBe(masked.version);
 expect(dialog.textContent).toContain('已停止');
 expect(dialog.textContent).not.toContain('可办理');
});
it('cancels the task details report download after a source permission change',async()=>{
 const file={id:'file',name:'原装箱单.xlsx',size:42,mimeType:'application/octet-stream'};
 let current={...row(),executor:'platform',state:'succeeded',result:'原装箱单.xlsx',attachments:[file],contentRestricted:false};
 let signal:AbortSignal|undefined, complete!:()=>void;
 seam.readAttachment.mockImplementationOnce(()=>new Promise<Blob>(()=>{}));
 seam.downloadAttachment.mockImplementationOnce((_taskId:string,_file:typeof file,active:AbortSignal)=>{
  signal=active;return new Promise<void>(resolve=>{complete=resolve;});
 });
 seam.api.mockImplementation((url:string)=>Promise.resolve(url.includes('agent-identities')?{items:[identity()],nextCursor:null}
  :url.includes('/history')?{items:[],nextCursor:null}:url.endsWith('/task')?{item:current}:{items:[current],nextCursor:null}));
 act(paint);await flush();await click(getByText(host,'核对邮件'));
 await click(getByRole(document.body,'button',{name:file.name}));
 const preview=getByRole(document.body,'dialog',{name:file.name});
 await click(getByRole(preview,'button',{name:'下载'}));
 expect(signal?.aborted).toBe(false);
 current={...current,contentRestricted:true,result:'',attachments:[]};
 await act(async()=>window.dispatchEvent(new Event('focus')));
 await flush();
 expect(signal?.aborted).toBe(true);
 expect(queryByRole(document.body,'dialog',{name:file.name})).toBeNull();
 await act(async()=>complete());
 expect(seam.downloadAttachment).toHaveBeenCalledOnce();
});

it.each(['restricted','missing file','temporary failure'] as const)('rechecks detail access after an attachment read fails (%s)',async kind=>{
 const file={id:'file',name:'交期说明.pdf',size:42,mimeType:'application/pdf'};
 const original={...row(),executor:'platform',state:'succeeded',result:'交期说明.pdf 已核对。',attachments:[file]};
 let current=original;
 let stale:Promise<{item:typeof original}>|undefined, releaseStale:(value:{item:typeof original})=>void=()=>{};
 let staleSignal:AbortSignal|undefined;
 seam.api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(url.endsWith('/task')&&stale){const pending=stale;stale=undefined;staleSignal=init?.signal??undefined;return pending;}
  return url.includes('agent-identities')?{items:[identity()],nextCursor:null}
   :url.endsWith('/history')?{items:[],nextCursor:null}:url.endsWith('/task')?{item:current}:{items:[current],nextCursor:null};
 });
 act(paint);await flush();await click(getByText(host,original.name));
 const reads=()=>seam.api.mock.calls.filter(([url])=>String(url).endsWith('/agent-tasks/task')).length;
 if(kind==='restricted'){
  stale=new Promise(resolve=>{releaseStale=resolve;});
  await act(async()=>window.dispatchEvent(new Event('focus')));
  expect(staleSignal?.aborted).toBe(false);
 }
 const before=reads();
 if(kind==='restricted')current={...original,name:'Agent任务',state:'access_changed',result:'',attachments:[],contentRestricted:true} as typeof original;
 seam.readAttachment.mockRejectedValueOnce(Object.assign(new Error('附件读取失败'),{status:kind==='temporary failure'?503:404}));
 await click(getByRole(document.body,'button',{name:file.name}));
 expect(reads()-before).toBe(kind==='temporary failure'?0:1);
 if(kind==='restricted'){
  expect(staleSignal?.aborted).toBe(true);
  await act(async()=>releaseStale({item:original}));
  expect(queryByRole(document.body,'dialog',{name:file.name})).toBeNull();
  expect(document.body.textContent).not.toContain('已核对');
  expect(getByRole(document.body,'dialog',{name:'Agent任务'}).textContent).toContain('权限已变化');
 }else{
  expect(getByRole(document.body,'dialog',{name:file.name}).textContent).toContain('附件读取失败');
  expect(document.body.textContent).toContain('已核对');
 }
});

it('applies the detail permission change even when refreshing connections fails',async()=>{
 let current={...row(),executor:'platform'},connectionsUnavailable=false;
 seam.api.mockImplementation((url:string)=>{
  if(url.includes('agent-identities'))return connectionsUnavailable?Promise.reject(new Error('连接暂不可用')):Promise.resolve({items:[identity()]});
  return Promise.resolve(url.includes('/history')?{items:[],nextCursor:null}:url.endsWith('/task')?{item:current}:{items:[current],nextCursor:null});
 });
 act(paint);await flush();await click(getByText(host,'核对邮件'));
 expect(getByRole(document.body,'dialog',{name:'核对邮件'}).textContent).toContain('可办理');
 current={...current,state:'access_changed',name:'Agent任务',instructions:''};
 connectionsUnavailable=true;
 await click(getByRole(host,'button',{name:'刷新'}));
 const dialog=getByRole(document.body,'dialog',{name:'Agent任务'});
 expect(dialog.textContent).toContain('权限已变化');
 expect(dialog.textContent).not.toContain('可办理');
 expect(dialog.textContent).not.toContain(row().instructions);
 expect(host.textContent).not.toContain(row().name);
 expect(getByRole(dialog,'button',{name:'停止任务'})).toBeTruthy();
});
it('rechecks an open report on focus and visibility, withholds it after confirmed restriction, and restores it after access returns',async()=>{
 const report={...row(),executor:'platform',state:'succeeded',result:'原件中的经营事实',canControl:false};
 const masked={...report,contentRestricted:true,name:'Agent任务',instructions:'',result:''};
 let current=report,fail=false,detailRequests=0;
 seam.api.mockImplementation((url:string,init:any)=>{
  if(url.endsWith('/task')){
   detailRequests++;
   if(fail)return Promise.reject(new Error('网络中断'));
   if(detailRequests>1)expect(init.cache).toBe('no-store');
   return Promise.resolve({item:current});
  }
  return Promise.resolve(url.includes('agent-identities')?{items:[identity()]}:url.includes('/history')?{items:[],nextCursor:null}:{items:[current],nextCursor:null});
 });
 act(paint);await flush();await click(getByText(host,'核对邮件'));
 expect(getByText(document.body,report.result)).toBeTruthy();
 fail=true;
 await act(async()=>window.dispatchEvent(new Event('focus')));await flush();
 expect(detailRequests).toBe(2);
 expect(getByText(document.body,report.result)).toBeTruthy();
 expect(getByText(document.body,'任务详情读取失败')).toBeTruthy();
 fail=false;current=masked;
 await act(async()=>{
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
 });await flush();
 expect(detailRequests).toBe(3);
 const restricted=getByRole(document.body,'dialog',{name:'Agent任务'});
 expect(restricted.textContent).toContain('权限已变化');
 expect(restricted.textContent).toContain('执行结束');
 expect(restricted.textContent).not.toContain(report.instructions);
 expect(document.body.textContent).not.toContain(report.result);
 expect(host.textContent).not.toContain(report.name);
 current=report;
 await act(async()=>window.dispatchEvent(new Event('focus')));await flush();
 expect(detailRequests).toBe(4);
 expect(getByRole(document.body,'dialog',{name:'核对邮件'}).textContent).toContain(report.result);
});
it.each(['queued','running'] as const)('shows the model timeout in task details during %s',async state=>{
 const detail={...row(),state,executor:'platform',executionStage:state==='running'?'model':undefined,
  executionIssue:{code:'model_timeout',retryAt:new Date(Date.now()+5000).toISOString()}};
 seam.api.mockImplementation((url:string)=>Promise.resolve(url.endsWith('/task')?{item:detail}
  :url.includes('agent-identities')?{items:[identity()]}:url.endsWith('/history')?{items:[],nextCursor:null}:{items:[detail],nextCursor:null}));
 act(paint);
 await flush();
 await click(getByText(host,detail.name));
 const dialog=getByRole(document.body,'dialog',{name:detail.name});
 expect(dialog.textContent).toContain('模型响应超时');
 expect(dialog.textContent).toContain(state==='queued'?'模型响应超时，等待重试':'正在重试模型');
 expect(dialog.textContent?.includes('下次重试')).toBe(state==='queued');
});

it('shows quota waiting in the task list and drawer without the previous model error',async()=>{
 const detail={...row(),executor:'platform',waitingForModelQuota:true,checkpoint:'已核对原订单',
  executionIssue:{code:'model_timeout',retryAt:new Date(Date.now()+5000).toISOString()}};
 seam.api.mockImplementation((url:string)=>Promise.resolve(url.endsWith('/task')?{item:detail}
  :url.includes('agent-identities')?{items:[identity()]}:url.endsWith('/history')?{items:[],nextCursor:null}:{items:[detail],nextCursor:null}));
 act(paint);
 await flush();
 expect(getByText(host,'等待模型额度')).toBeTruthy();
 await click(getByText(host,detail.name));
 const dialog=getByRole(document.body,'dialog',{name:detail.name});
 expect(getByText(dialog,'等待模型额度')).toBeTruthy();
 expect(dialog.textContent).toContain('已核对原订单');
 expect(dialog.textContent).not.toContain('模型响应超时');
 expect(dialog.textContent).not.toContain('下次重试');
});

it('opens a report attachment from the task drawer and removes its preview on restriction', async () => {
 const pdf={id:'pdf-a',name:'发票.pdf',mimeType:'application/pdf',size:30};
 const sibling={...pdf,id:'pdf-b'};
 const label='发票.pdf（2）';
 const report={...row(),state:'succeeded',executor:'platform',result:'请核对 '+label+' 第 23 页。',canControl:false,contentRestricted:false,
  attachments:[sibling,pdf],trail:[{at:'',kind:'read',label:'已读',taskAttachmentId:pdf.id,taskAttachmentObservedPages:[23]}]};
 let current=report;
 seam.readAttachment.mockRejectedValue(new Error('暂时无法读取'));
 seam.api.mockImplementation((url:string)=>Promise.resolve(url.endsWith('/task')?{item:current}
  :url.includes('agent-identities')?{items:[identity()]}:url.endsWith('/history')?{items:[],nextCursor:null}:{items:[current],nextCursor:null}));
 act(paint);await flush();await click(getByText(host,report.name));
 expect(seam.readAttachment).not.toHaveBeenCalled();
 const dialog=getByRole(document.body,'dialog',{name:report.name});
 const citation=getByRole(dialog,'button',{name:label});
 expect(citation.title).toBe('第 23 页');
 citation.focus();await click(citation);
 expect(getByRole(document.body,'dialog',{name:label})).toBeTruthy();
 expect(seam.readAttachment).toHaveBeenLastCalledWith(report.id,pdf,expect.any(AbortSignal));
 await act(async()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));await flush();
 expect(document.activeElement).toBe(citation);
 await click(citation);
 current={...report,name:'Agent任务',result:'',attachments:[],trail:[],contentRestricted:true};
 await act(async()=>window.dispatchEvent(new Event('focus')));await flush();
 expect(queryByRole(document.body,'dialog',{name:label})).toBeNull();
 expect(getByRole(document.body,'dialog',{name:'Agent任务'})).toBeTruthy();
 expect(queryByRole(document.body,'button',{name:label})).toBeNull();
 current=report;
 await act(async()=>window.dispatchEvent(new Event('focus')));await flush();
 expect(getByRole(document.body,'button',{name:label})).toBeTruthy();
 expect(queryByRole(document.body,'dialog',{name:label})).toBeNull();
 expect(seam.readAttachment).toHaveBeenCalledTimes(2);
 expect(seam.api.mock.calls.every(([,init])=>!init?.method||init.method==='GET')).toBe(true);
});

it('checks an uncertain stop from task details without posting again, including after closing the dialog',async()=>{
 const active={...row(),executor:'platform',state:'running'};
 const stopped={...active,state:'cancelled',version:active.version+1,canControl:false};
 let current=active;
 seam.api.mockImplementation(async(url:string,init:any)=>{
  if(init?.method==='POST')throw Error('停止回执未送达');
  return url.endsWith('/task')?{item:current}:url.includes('agent-identities')?{items:[identity()]}:
    url.includes('/history')?{items:[],nextCursor:null}:{items:[current],nextCursor:null};
 });
 act(paint);await flush();await click(getByText(host,active.name));
 const open=()=>click(getByRole(getByRole(document.body,'dialog',{name:active.name}),'button',{name:'停止任务'}));
 const stopDialog=()=>getByRole(document.body,'dialog',{name:'停止任务'});
 const requests=()=>seam.api.mock.calls.filter(([url,init])=>url.endsWith('/task/cancel')&&init?.method==='POST');
 await open();await click(getByRole(stopDialog(),'button',{name:'确认',exact:true}));
 expect(requests()).toHaveLength(1);
 await click(getByRole(stopDialog(),'button',{name:'核对原操作'}));
 expect(requests()).toHaveLength(1);
 expect(stopDialog().textContent).toContain('任务尚未停止');
 await click(getByRole(stopDialog(),'button',{name:'取消',exact:true}));
 await open();
 current=stopped;
 await click(getByRole(stopDialog(),'button',{name:'核对原操作'}));
 expect(requests()).toHaveLength(1);
 expect(queryByRole(document.body,'dialog',{name:'停止任务'})).toBeNull();
 expect(getByRole(document.body,'dialog',{name:active.name}).textContent).toContain('已停止');
});

it.each([
 {kind:'pause',button:'暂停任务',before:'waiting_time',after:'paused',unchanged:'任务尚未暂停',done:'已暂停'},
 {kind:'resume',button:'继续任务',before:'paused',after:'queued',unchanged:'任务尚未继续',done:'待执行'},
])('reads back a lost $kind response without resending after the dialog is closed',async scenario=>{
 const active={...row(),executor:'platform',state:scenario.before,canControl:true};
 const confirmed={...active,state:scenario.after,version:active.version+1};
 let current=active;
 seam.api.mockImplementation(async(url:string,init:any)=>{
  if(init?.method==='POST')throw Error('任务操作回执未送达');
  return url.endsWith('/task')?{item:current}:url.includes('agent-identities')?{items:[identity()]}:
    url.includes('/history')?{items:[],nextCursor:null}:{items:[current],nextCursor:null};
 });
 act(paint);await flush();await click(getByText(host,active.name));
 const taskDialog=()=>getByRole(document.body,'dialog',{name:active.name});
 const open=()=>click(getByRole(taskDialog(),'button',{name:scenario.button,exact:true}));
 const operationDialog=()=>getByRole(document.body,'dialog',{name:scenario.button});
 const requests=()=>seam.api.mock.calls.filter(([url,init])=>url.endsWith('/task/'+scenario.kind)&&init?.method==='POST');
 await open();await click(getByRole(operationDialog(),'button',{name:'确认',exact:true}));
 expect(requests()).toHaveLength(1);
 await click(getByRole(operationDialog(),'button',{name:'核对原操作'}));
 expect(requests()).toHaveLength(1);
 expect(operationDialog().textContent).toContain(scenario.unchanged);
 await click(getByRole(operationDialog(),'button',{name:'取消',exact:true}));
 await open();current=confirmed;
 await click(getByRole(operationDialog(),'button',{name:'核对原操作'}));
 expect(requests()).toHaveLength(1);
 expect(queryByRole(document.body,'dialog',{name:scenario.button})).toBeNull();
 expect(taskDialog().textContent).toContain(scenario.done);
});

it.each(['masked','older mask','denied'])('hides the old detail during a %s control check and restores the request after regrant',async access=>{
 const active={...row(),executor:'platform',state:'waiting_time',canControl:true,result:'原始报告需要重新授权。'};
 const paused={...active,state:'paused',version:active.version+1};
 let restricted=false,final=false;
 seam.api.mockImplementation(async(url:string,init:any)=>{
  if(init?.method==='POST')throw Error('回执未送达');
  if(url.endsWith('/task')){
   if(restricted&&access==='denied')throw Object.assign(Error('任务无权访问'),{status:403});
   if(restricted)return {item:{...active,name:'Agent任务',state:'access_changed',contentRestricted:true,instructions:'',result:'',
    ...(access==='older mask'?{version:active.version-1,updatedAt:'2026-11-01T00:00:00Z'}:{})}};
   return {item:final?paused:active};
  }
  return url.includes('agent-identities')?{items:[identity()]}:url.includes('/history')?{items:[],nextCursor:null}:{items:[active],nextCursor:null};
 });
 act(paint);await flush();await click(getByText(host,active.name));
 const detail=()=>getByRole(document.body,'dialog',{name:active.name});
 const open=()=>click(getByRole(detail(),'button',{name:'暂停任务',exact:true}));
 const operation=()=>getByRole(document.body,'dialog',{name:'暂停任务',exact:true});
 await open();await click(getByRole(operation(),'button',{name:'确认',exact:true}));
 restricted=true;
 await click(getByRole(operation(),'button',{name:'核对原操作'}));
 expect(queryByRole(document.body,'dialog',{name:'暂停任务',exact:true})).toBeNull();
 expect(document.body.textContent).not.toContain(active.result);
 restricted=false;
 await act(async()=>window.dispatchEvent(new Event('focus')));await flush();
 await open();final=true;
 await click(getByRole(operation(),'button',{name:'核对原操作'}));
 expect(detail().textContent).toContain('已暂停');
 expect(seam.api.mock.calls.filter(([url,init])=>url.endsWith('/task/pause')&&init?.method==='POST')).toHaveLength(1);
});

it.each(['older version','older heartbeat','delayed between versions'])('keeps a pending drawer stop when its snapshot is %s',async scenario=>{
 const scope='drawer-stop-stale-'+scenario;
 const active={...row(),executor:'platform',state:'running',updatedAt:'2026-11-01T00:01:00Z',checkpoint:'核对中的任务。'};
 const stale={...active,state:scenario==='older heartbeat'?'running':'paused',checkpoint:'旧的任务快照。',
  version:scenario==='older version'?active.version-1:scenario==='older heartbeat'?active.version:active.version+1,
  updatedAt:scenario==='delayed between versions'?'2026-11-01T00:02:00Z':'2026-11-01T00:00:00Z'};
 const recent={...active,version:active.version+2,updatedAt:'2026-11-01T00:03:00Z',checkpoint:'新读取的任务进展。'};
 const stopped={...recent,state:'cancelled',version:recent.version+1,updatedAt:'2026-11-01T00:04:00Z',canControl:false};
 let current=active,holdRead=false,resolve:(value:unknown)=>void=()=>{};
 const posts:string[]=[];
 seam.api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(init?.method==='POST'){
   posts.push(String(init.body));
   throw Error('停止回执未送达');
  }
  if(url.endsWith('/task')){
   if(holdRead){holdRead=false;return new Promise(done=>{resolve=done;});}
   return {item:current};
  }
  if(url.includes('agent-identities'))return {items:[identity()]};
  if(url.includes('/history'))return {items:[],nextCursor:null};
  return {items:[current],nextCursor:null};
 });
 const mount=()=>root.render(<MistRoot><ToastProvider><AssistantConversationProvider scope="A:workspace" controlStorageScope={scope}><AgentTasks onConnections={()=>{}}/></AssistantConversationProvider></ToastProvider></MistRoot>);
 const detail=()=>getByRole(document.body,'dialog',{name:active.name});
 const operation=()=>getByRole(document.body,'dialog',{name:'停止任务',exact:true});
 const check=()=>getByRole(operation(),'button',{name:'核对原操作',exact:true});
 try{
  act(mount);await flush();await click(getByText(host,active.name));
  await click(getByRole(detail(),'button',{name:'停止任务',exact:true}));
  await click(getByRole(operation(),'button',{name:'确认',exact:true}));
  expect(posts).toHaveLength(1);
  const submitted=JSON.parse(posts[0]);
  expect(readTaskControls(scope).get('task')).toMatchObject({action:'cancel',...submitted});
  if(scenario==='delayed between versions'){
   holdRead=true;await click(check());
   current=recent;
   await act(async()=>window.dispatchEvent(new Event('focus')));await flush();
   expect(detail().textContent).toContain(recent.checkpoint);
   await act(async()=>resolve({item:stale}));await flush();
  }else{
   current=stale;await click(check());
  }
  expect(check()).toBeTruthy();
  expect(operation().textContent).toContain('任务暂时无法核对');
  expect(detail().textContent).not.toContain(stale.checkpoint);
  expect(readTaskControls(scope).get('task')).toMatchObject({action:'cancel',...submitted});
  expect(posts).toHaveLength(1);
  current=stopped;await click(check());
  expect(queryByRole(document.body,'dialog',{name:'停止任务',exact:true})).toBeNull();
  expect(detail().textContent).toContain('已停止');
  expect(readTaskControls(scope).has('task')).toBe(false);
  expect(posts).toHaveLength(1);
 }finally{sessionStorage.removeItem('mist.xiaozhu.controls:'+scope);}
});

it('does not replace a committed task control receipt with an older focus read',async()=>{
 const active={...row(),executor:'platform',state:'running'};
 const stopped={...active,state:'cancelled',version:active.version+1,canControl:false};
 let current=active,delayNext=false,focusSignal:AbortSignal|undefined,deliver:((value:unknown)=>void)|undefined;
 seam.api.mockImplementation((url:string,init:any)=>{
  if(init?.method==='POST'){current=stopped;return Promise.resolve({item:current});}
  if(url.endsWith('/task')&&delayNext){
   delayNext=false;focusSignal=init.signal;return new Promise(resolve=>{deliver=resolve;});
  }
  return Promise.resolve(url.endsWith('/task')?{item:current}:url.includes('agent-identities')?{items:[identity()]}:url.includes('/history')?{items:[],nextCursor:null}:{items:[current],nextCursor:null});
 });
 act(paint);await flush();await click(getByText(host,active.name));
 delayNext=true;
 await act(async()=>window.dispatchEvent(new Event('focus')));await flush();
 expect(focusSignal?.aborted).toBe(false);
 const dialog=getByRole(document.body,'dialog',{name:active.name});
 await click(getByRole(dialog,'button',{name:'停止任务'}));
 await click(getByRole(document.body,'button',{name:'确认',exact:true}));
 expect(focusSignal?.aborted).toBe(true);
 await act(async()=>deliver?.({item:active}));await flush();
 expect(dialog.textContent).toContain('已停止');
 expect(dialog.textContent).not.toContain('执行中');
});
it('keeps a newer drawer state and its next read when an older accepted control response arrives',async()=>{
 const active={...row(),executor:'platform',state:'running'};
 const paused={...active,state:'paused',version:active.version+1};
 const newer={...active,state:'queued',version:active.version+2};
 const delayed=Promise.withResolvers<{item:typeof paused}>();
 const refreshing=Promise.withResolvers<{item:typeof newer}>();
 let current=active,pausedPost=0,hold=false,signal:AbortSignal|undefined;
 seam.api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(init?.method==='POST'&&url.endsWith('/pause')){pausedPost++;return delayed.promise;}
  if(url.endsWith('/task')&&hold&&!signal){signal=init?.signal??undefined;return refreshing.promise;}
  return url.endsWith('/task')?{item:current}:url.includes('agent-identities')?{items:[identity()]}
   :url.includes('/history')?{items:[],nextCursor:null}:{items:[current],nextCursor:null};
 });
 act(paint);await flush();await click(getByText(host,active.name));
 const detail=getByRole(document.body,'dialog',{name:active.name});
 await click(getByRole(detail,'button',{name:'暂停任务'}));
 await click(getByRole(document.body,'button',{name:'确认',exact:true}));
 expect(pausedPost).toBe(1);
 current=newer;
 await act(async()=>window.dispatchEvent(new Event('focus')));await flush();
 expect(detail.textContent).toContain('待执行');
 hold=true;await act(async()=>window.dispatchEvent(new Event('focus')));
 expect(signal?.aborted).toBe(false);
 await act(async()=>delayed.resolve({item:paused}));await flush();
 expect(signal?.aborted).toBe(false);
 expect(detail.textContent).toContain('待执行');
 expect(detail.textContent).not.toContain('已暂停');
 await act(async()=>refreshing.resolve({item:newer}));
});

it('shows missing facts distinctly and submits an owner answer without confirming business',async()=>{
 const question={id:'question',question:'请提供准确工厂交期及书面依据。',askedAt:'2026-11-01T00:10:00Z'},waiting={...row(),state:'waiting_human',questions:[question]};
 let answered=false;const current=()=>answered?{...waiting,state:'queued',questions:[{...question,answer:'请按11月25日核对原件。',answeredAt:'2026-11-01T00:20:00Z'}]}:waiting;
 seam.api.mockImplementation((url:string,init:any)=>{if(init?.method==='POST')answered=true;return Promise.resolve(init?.method==='POST'?{item:current()}:url.includes('agent-identities')?{items:[identity()],nextCursor:null}:url.includes('/history')?{items:[],nextCursor:null}:url.endsWith('/task')?{item:current()}:{items:[current()],nextCursor:null});});
 act(paint);await flush();expect(getByText(host,'待补充资料')).toBeTruthy();await click(getByText(host,'核对邮件'));expect(queryByRole(document.body,'button',{name:'查看待确认事项'})).toBeNull();await click(getByRole(document.body,'button',{name:'补充资料',exact:true}));
 await act(async()=>fireEvent.input(getByLabelText(document.body,/答复/,{selector:'textarea'}),{target:{value:'请按11月25日核对原件。'}}));await click(getByRole(document.body,'button',{name:'提交答复'}));
 const writes=seam.api.mock.calls.filter(([,init])=>init?.method==='POST');expect(writes).toHaveLength(1);expect(writes[0][0]).toMatch(/\/task\/answer$/);expect(JSON.parse(writes[0][1].body)).toMatchObject({version:3,questionId:'question',answer:'请按11月25日核对原件。'});expect(queryByRole(document.body,'dialog',{name:'补充资料'})).toBeNull();expect(getByText(document.body,'请按11月25日核对原件。')).toBeTruthy();
});
it.each(['xlsx','pdf'])('submits the numbered %s selected in task details', async extension => {
 const filename='报价.'+extension;
 const choice=filename+'（2）';
 const question = {id:'question',question:extension==='pdf'?'请回复要核对的 PDF 完整文件名，包括名称后显示的编号。':'请回复要核对的工作簿完整文件名，包括名称后显示的编号。',attachmentChoiceIds:['a1','a2'],askedAt:'2026-11-01T00:10:00Z'};
 const waiting = {...row(),state:'waiting_human',questions:[question],attachments:[
  {id:'a1',name:filename,mimeType:'application/octet-stream',size:10},
  {id:'a2',name:filename,mimeType:'application/octet-stream',size:10},
 ]};
 seam.api.mockImplementation((url:string,init:any)=>Promise.resolve(init?.method==='POST'?{item:{...waiting,state:'queued',questions:[]}}:
  url.includes('agent-identities')?{items:[identity()],nextCursor:null}:url.includes('/history')?{items:[],nextCursor:null}:url.endsWith('/task')?{item:waiting}:{items:[waiting],nextCursor:null}));
 act(paint);
 await flush();
 await click(getByText(host,'核对邮件'));
 await click(getByRole(document.body,'button',{name:'补充资料',exact:true}));
 const dialog=getByRole(document.body,'dialog',{name:'补充资料'});
 expect(queryByRole(dialog,'textbox')).toBeNull();
 const submit=getByRole(dialog,'button',{name:'提交答复'}) as HTMLButtonElement;
 expect(submit.disabled).toBe(true);
 await click(getByRole(dialog,'button',{name:choice,exact:true}));
 expect(seam.api.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(0);
 await click(submit);
 const writes=seam.api.mock.calls.filter(([,init])=>init?.method==='POST');
 expect(writes).toHaveLength(1);
 expect(JSON.parse(writes[0][1].body)).toMatchObject({version:3,questionId:'question',answer:choice});
});

it.each(['committed','missing','different','same words','denied','read-only'])('checks the original answer receipt before any retry (%s)',async outcome=>{
 const answer='保留原值，等待书面依据。';
 const question={id:'question',question:'请补充书面确认依据。',askedAt:'2026-11-01T00:10:00Z'};
 const waiting={...row(),state:'waiting_human',questions:[question]};
 const answered={...waiting,state:'queued',version:4,questions:[{...question,answer:outcome==='different'?'同事已确认新交期。':answer,answeredAt:'2026-11-01T00:20:00Z'}]};
 const writes:string[]=[];let current=waiting,checking=false,reads=0;
 seam.api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(init?.method==='POST'){
   writes.push(String(init.body));
   if(writes.length===1)throw new Error('网络中断');
   current=answered;
   return {item:current};
  }
  if(url.includes('agent-identities'))return {items:[identity()],nextCursor:null};
  if(url.includes('/history'))return {items:[],nextCursor:null};
  if(url.includes('/task/answer/receipt/')){
   reads++;
   expect(url).toContain('/receipt/'+JSON.parse(writes[0]).requestId+'?kind=text&questionId=question&version=3');
   if(outcome==='committed')return {item:answered,questionId:question.id};
   throw Object.assign(new Error('未找到原答复'),{status:404});
  }
  if(url.endsWith('/task')){
   if(checking){reads++;if(outcome==='denied')throw Object.assign(new Error('权限变化'),{status:403});}
   return {item:current};
  }
  return {items:[current],nextCursor:null};
 });
 act(paint);await flush();await click(getByText(host,'核对邮件'));
 const openAnswer=()=>click(getByRole(document.body,'button',{name:'补充资料',exact:true}));
 const answerDialog=()=>getByRole(document.body,'dialog',{name:'补充资料'});
 await openAnswer();
 await act(async()=>fireEvent.input(getByLabelText(answerDialog(),/答复/,{selector:'textarea'}),{target:{value:' '+answer+' '}}));
 await click(getByRole(answerDialog(),'button',{name:'提交答复'}));
 await click(getByText(answerDialog(),'关闭',{exact:true}));await openAnswer();
 const input=()=>getByLabelText(answerDialog(),/答复/,{selector:'textarea'}) as HTMLTextAreaElement;
 expect(input().value).toBe(' '+answer+' ');expect(input().disabled).toBe(true);
 if(outcome==='committed'||outcome==='different'||outcome==='same words')current=answered;
 if(outcome==='read-only')current={...waiting,canControl:false};
 checking=true;await click(getByRole(answerDialog(),'button',{name:'核对原操作'}));
 expect(writes).toHaveLength(1);expect(reads).toBeGreaterThanOrEqual(1);
 if(outcome==='missing'){
  expect(input().disabled).toBe(true);
  await click(getByRole(answerDialog(),'button',{name:'重发原答复'}));
  expect(writes).toHaveLength(2);expect(writes[1]).toBe(writes[0]);
 }
 expect(queryByRole(document.body,'dialog',{name:'补充资料'})).toBeNull();
 if(outcome==='denied')expect(document.body.textContent).not.toContain(question.question);
 else if(outcome==='read-only')expect(queryByRole(document.body,'button',{name:'补充资料',exact:true})).toBeNull();
 else expect(getByText(document.body,answered.questions[0].answer)).toBeTruthy();
 if(outcome==='same words')expect(document.body.textContent).toContain('任务已更新，请核对当前答复');
});
it.each(['committed','retry','replace'])('restores a text answer by digest after reload (%s)',async outcome=>{
 const scope='plain-answer-reload',answer='模拟交期已书面核对。',other='改用新的交期确认。';
 const question={id:'question',question:'请提供书面交期。',askedAt:'2026-11-01T00:10:00Z'};
 const waiting={...row(),state:'waiting_human',questions:[question],canSupplementAttachments:true};
 const completed=(answer:string)=>({...waiting,state:'queued',version:4,questions:[{...question,answer,answeredAt:'2026-11-01T00:20:00Z'}]});
 const mount=()=>root.render(<MistRoot><ToastProvider><AssistantConversationProvider scope="A:workspace" controlStorageScope={scope}><AgentTasks onConnections={()=>{}}/></AssistantConversationProvider></ToastProvider></MistRoot>);
 const openAnswer=()=>click(getByRole(document.body,'button',{name:'补充资料',exact:true}));
 const dialog=()=>getByRole(document.body,'dialog',{name:'补充资料'});
 const input=()=>getByLabelText(dialog(),/答复/,{selector:'textarea'}) as HTMLTextAreaElement;
 const fill=(value:string)=>act(async()=>fireEvent.input(input(),{target:{value}}));
 const writes:Array<{requestId:string;answer:string}>=[];
 let current=waiting;
 seam.api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(init?.method==='POST'){
   writes.push(JSON.parse(String(init.body)));
   if(writes.length===1){if(outcome==='committed')current=completed(answer);throw new Error('网络中断');}
   current=completed(writes.at(-1)!.answer);return {item:current};
  }
  if(url.includes('agent-identities'))return {items:[identity()],nextCursor:null};
  if(url.includes('/history'))return {items:[],nextCursor:null};
  if(url.includes('/task/answer/receipt/'))throw Object.assign(new Error('未找到原答复'),{status:404});
  return url.endsWith('/task')?{item:current}:{items:[current],nextCursor:null};
 });
 vi.stubGlobal('crypto',webcrypto);
 try{
  act(mount);await flush();await click(getByText(host,'核对邮件'));await openAnswer();await fill(answer);
  await click(getByRole(dialog(),'button',{name:'提交答复'}));
  await act(async()=>waitFor(()=>expect(writes).toHaveLength(1)));
  expect(readTaskControls(scope).get('task')).toMatchObject({action:'answer',requestId:writes[0].requestId,questionId:question.id,fingerprint:expect.stringMatching(/^[a-f0-9]{64}$/)});
  expect(sessionStorage.getItem('mist.xiaozhu.controls:'+scope)).not.toContain(answer);
  act(()=>root.render(null));act(mount);await flush();await click(getByText(host,'核对邮件'));
  if(outcome==='committed'){
   expect(getByText(document.body,answer)).toBeTruthy();expect(writes).toHaveLength(1);
  }else{
   await openAnswer();expect(input().value).toBe('');expect(input().disabled).toBe(true);
   await click(getByRole(dialog(),'button',{name:'核对原操作'}));expect(writes).toHaveLength(1);
   expect(input().disabled).toBe(false);await fill(other);
   await click(getByRole(dialog(),'button',{name:'重发原答复'}));
   await act(async()=>waitFor(()=>expect(getByText(dialog(),'输入与原答复不一致')).toBeTruthy()));
   expect(writes).toHaveLength(1);
   if(outcome==='replace'){
    await click(getByRole(dialog(),'button',{name:'填写新答复'}));
    await fill(other);await click(getByRole(dialog(),'button',{name:'提交答复'}));
   }else{
    await fill(answer);await click(getByRole(dialog(),'button',{name:'重发原答复'}));
   }
   await act(async()=>waitFor(()=>expect(writes).toHaveLength(2)));
   if(outcome==='retry')expect(writes[1]).toEqual(writes[0]);
   else expect(writes[1]).toMatchObject({requestId:expect.not.stringMatching(writes[0].requestId),answer:other});
  }
  expect(readTaskControls(scope).has('task')).toBe(false);
 }finally{vi.unstubAllGlobals();sessionStorage.removeItem('mist.xiaozhu.controls:'+scope);}
});
it.each([false,true])('checks the exact receipt for an attachment answer and retries only an absent receipt (%s)',async missing=>{
 const question={id:'question',question:'请补交书面确认依据。',askedAt:'2026-11-01T00:10:00Z'};
 const stored={id:'attachment',name:'确认.txt',mimeType:'text/plain',size:9};
 const waiting={...row(),state:'waiting_human',questions:[question],canSupplementAttachments:true};
 const answered={...waiting,state:'queued',version:4,attachments:[stored],questions:[{...question,answeredAt:'2026-11-01T00:20:00Z',attachmentIds:[stored.id]}]};
 let current=waiting,requestId='',posts=0;
 seam.api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(url.includes('/answer/receipt/')){
   expect(url).toMatch(new RegExp('/task/answer/receipt/'+requestId+'$'));
   if(missing)throw Object.assign(new Error('Not found'),{status:404});
   current=answered;
   return {item:answered,attachmentIds:[stored.id]};
  }
  if(init?.method==='POST'){
   expect(url).toMatch(/\/task\/answer$/);
   expect(init.body).toBeInstanceOf(FormData);
   const body=init.body as FormData;
   const answer=JSON.parse(String(body.get('answer')));
   expect(answer).toMatchObject({version:3,questionId:'question',answer:''});
   expect((body.get('attachments') as File).name).toBe(stored.name);
   if(++posts===1){requestId=answer.requestId;throw new Error('网络中断');}
   expect(answer.requestId).toBe(requestId);
   current=answered;
   return {item:answered};
  }
  if(url.includes('agent-identities'))return {items:[identity()],nextCursor:null};
  if(url.includes('/history'))return {items:[],nextCursor:null};
  if(url.endsWith('/task'))return {item:current};
  return {items:[current],nextCursor:null};
 });
 act(paint);await flush();
 await click(getByText(host,'核对邮件'));
 await click(getByRole(document.body,'button',{name:'补充资料',exact:true}));
 const dialog=getByRole(document.body,'dialog',{name:'补充资料'});
 expect(getByRole(dialog,'button',{name:'添加附件'})).toBeTruthy();
 await act(async()=>fireEvent.change(dialog.querySelector('input[type="file"]')!,{target:{files:[new File([],'空白确认.pdf')]}}));
 expect(getByRole(dialog,'alert').textContent).toBe('本次附件未添加，空白确认.pdf 是空文件。');
 expect(posts).toBe(0);
 await act(async()=>fireEvent.change(dialog.querySelector('input[type="file"]')!,{target:{files:[new File(['synthetic'],stored.name,{type:stored.mimeType})]}}));
 expect(queryByRole(dialog,'alert')).toBeNull();
 await click(getByRole(dialog,'button',{name:'提交答复'}));
 expect((getByRole(dialog,'button',{name:'添加附件'}) as HTMLButtonElement).disabled).toBe(true);
 await click(getByRole(dialog,'button',{name:'核对原操作'}));
 expect(posts).toBe(1);
 if(missing){
  expect(getByRole(dialog,'button',{name:'移除附件 确认.txt'})).toBeTruthy();
  await click(getByRole(dialog,'button',{name:'提交答复'}));
  expect(posts).toBe(2);
 }
 expect(queryByRole(document.body,'dialog',{name:'补充资料'})).toBeNull();
 expect(getByRole(document.body,'button',{name:'确认.txt'})).toBeTruthy();
});
it.each([false,true])('opens an editable supplement after an explicit upload rejection (remount: %s)',async remount=>{
 const scope='drawer-invalid-upload';
 const question={id:'question',question:'请补交书面确认依据。',askedAt:'2026-11-01T00:10:00Z'};
 const stored={id:'attachment',name:'确认.txt',mimeType:'text/plain',size:9};
 const waiting={...row(),state:'waiting_human',questions:[question],canSupplementAttachments:true};
 const answered={...waiting,state:'queued',version:4,attachments:[stored],questions:[{
  ...question,answer:'原件见附件。',answeredAt:'2026-11-01T00:20:00Z',attachmentIds:[stored.id],
 }]};
 const mount=()=>root.render(<MistRoot><ToastProvider><AssistantConversationProvider scope="A:workspace" controlStorageScope={scope}><AgentTasks onConnections={()=>{}}/></AssistantConversationProvider></ToastProvider></MistRoot>);
 const openAnswer=async()=>{
  await click(getByRole(document.body,'button',{name:'补充资料',exact:true}));
  return getByRole(document.body,'dialog',{name:'补充资料'});
 };
 const select=async(dialog:HTMLElement,name:string)=>{
  const file=new File(['synthetic'],name);
  Object.defineProperty(file,'arrayBuffer',{value:async()=>new TextEncoder().encode('synthetic').buffer});
  await act(async()=>fireEvent.change(dialog.querySelector('input[type="file"]')!,{target:{files:[file]}}));
 };
 const setText=async(dialog:HTMLElement)=>act(async()=>fireEvent.input(getByLabelText(dialog,'答复'),{target:{value:'原件见附件。'}}));
 const message='图片「打不开.png」无法读取或尺寸过大。';
 let current=waiting,checks=0;
 const submitted:string[]=[];
 vi.stubGlobal('crypto',webcrypto);
 try{
  seam.api.mockImplementation(async(url:string,init?:RequestInit)=>{
   if(url.includes('/answer/receipt/')){checks++;throw Object.assign(new Error('没有回执'),{status:404});}
   if(init?.method==='POST'){
    const body=init.body as FormData;
    const answer=JSON.parse(String(body.get('answer')));
    submitted.push(answer.requestId);
    expect(answer).toMatchObject({version:3,questionId:question.id,answer:'原件见附件。'});
    if(submitted.length===1)throw Object.assign(new Error(message),{status:400,code:'INVALID_UPLOAD'});
    expect((body.get('attachments') as File).name).toBe(stored.name);
    current=answered;
    return {item:answered};
   }
   if(url.includes('agent-identities'))return {items:[identity()],nextCursor:null};
   if(url.includes('/history'))return {items:[],nextCursor:null};
   if(url.endsWith('/task'))return {item:current};
   return {items:[current],nextCursor:null};
  });
  act(mount);await flush();await click(getByText(host,'核对邮件'));
  const first=await openAnswer();
  await setText(first);await select(first,'打不开.png');
  await click(getByRole(first,'button',{name:'提交答复'}));
  await act(async()=>waitFor(()=>expect(submitted).toHaveLength(1)));
  expect(getByText(first,message)).toBeTruthy();
  expect(readTaskControls(scope).has('task')).toBe(false);
  if(remount){
   act(()=>root.render(null));act(mount);await flush();await click(getByText(host,'核对邮件'));
  }else await click(getByRole(first,'button',{name:'取消',exact:true}));
  const reopened=await openAnswer();
  expect((getByRole(reopened,'button',{name:'添加附件'}) as HTMLButtonElement).disabled).toBe(false);
  expect(queryByRole(reopened,'button',{name:'核对原操作'})).toBeNull();
  if(remount)await setText(reopened);
  else{
   expect((getByLabelText(reopened,'答复') as HTMLTextAreaElement).value).toBe('原件见附件。');
   await click(getByRole(reopened,'button',{name:'移除附件 打不开.png'}));
  }
  await select(reopened,stored.name);
  await click(getByRole(reopened,'button',{name:'提交答复'}));
  await act(async()=>waitFor(()=>expect(submitted).toHaveLength(2)));
  expect(submitted[1]).not.toBe(submitted[0]);
  expect(checks).toBe(0);
  expect(readTaskControls(scope).has('task')).toBe(false);
 }finally{
  vi.unstubAllGlobals();
  sessionStorage.removeItem('mist.xiaozhu.controls:'+scope);
 }
});

it.each([false,true])('reopens an unconfirmed attachment receipt without file bytes (%s)',async missing=>{
 const scope='supplement-reload';
 const question={id:'question',question:'请补交书面确认依据。',askedAt:'2026-11-01T00:10:00Z'};
 const stored={id:'attachment',name:'确认.txt',mimeType:'text/plain',size:9};
 const waiting={...row(),state:'waiting_human',questions:[question],canSupplementAttachments:true};
 const answered={...waiting,state:'queued',version:4,attachments:[stored],questions:[{...question,answeredAt:'2026-11-01T00:20:00Z',attachmentIds:[stored.id]}]};
 const mount=()=>root.render(<MistRoot><ToastProvider><AssistantConversationProvider scope="A:workspace" controlStorageScope={scope}><AgentTasks onConnections={()=>{}}/></AssistantConversationProvider></ToastProvider></MistRoot>);
 const openAnswer=async()=>{
  await click(getByText(host,'核对邮件'));
  await click(getByRole(document.body,'button',{name:'补充资料',exact:true}));
  return getByRole(document.body,'dialog',{name:'补充资料'});
 };
 const select=async(dialog:HTMLElement)=>{
  const file=Object.assign(new File(['synthetic'],stored.name,{type:stored.mimeType}),{
   arrayBuffer:async()=>new TextEncoder().encode('synthetic').buffer,
  });
  await act(async()=>fireEvent.change(dialog.querySelector('input[type="file"]')!,{target:{files:[file]}}));
 };
 let current=waiting,requestId='',posts=0,checks=0;
 vi.stubGlobal('crypto',webcrypto);
 try{
  seam.api.mockImplementation(async(url:string,init?:RequestInit)=>{
   if(url.includes('/answer/receipt/')){
    checks++;
    expect(url).toBe('/api/mist/workspaces/workspace/agent-tasks/task/answer/receipt/'+requestId);
    if(missing)throw Object.assign(new Error('Not found'),{status:404});
    current=answered;
    return {item:answered,attachmentIds:[stored.id]};
   }
   if(init?.method==='POST'){
    const answer=JSON.parse(String((init.body as FormData).get('answer')));
    expect(readTaskControls(scope).get('task')).toEqual(expect.objectContaining({
     action:'answer',requestId:answer.requestId,version:3,questionId:question.id,hasAttachments:true,fingerprint:expect.stringMatching(/^[a-f0-9]{64}$/),
    }));
    expect(sessionStorage.getItem('mist.xiaozhu.controls:'+scope)).not.toMatch(/synthetic|确认.txt|"answer":/);
    if(++posts===1){requestId=answer.requestId;throw new Error('网络中断');}
    expect(answer.requestId).toBe(requestId);
    current=answered;
    return {item:answered};
   }
   if(url.includes('agent-identities'))return {items:[identity()],nextCursor:null};
   if(url.includes('/history'))return {items:[],nextCursor:null};
   if(url.endsWith('/task'))return {item:current};
   return {items:[current],nextCursor:null};
  });
  act(mount);await flush();
  const first=await openAnswer();
  await select(first);
  await click(getByRole(first,'button',{name:'提交答复'}));
  await act(async()=>waitFor(()=>expect(posts).toBe(1)));
  act(()=>root.render(null));act(mount);await flush();
  const reopened=await openAnswer();
  expect((getByRole(reopened,'button',{name:'添加附件'}) as HTMLButtonElement).disabled).toBe(true);
  await click(getByRole(reopened,'button',{name:'核对原操作'}));
  expect(posts).toBe(1);
  expect(checks).toBe(1);
  if(missing){
   expect(readTaskControls(scope).get('task')?.requestId).toBe(requestId);
   expect((getByRole(reopened,'button',{name:'提交答复'}) as HTMLButtonElement).disabled).toBe(true);
   await select(reopened);
   await click(getByRole(reopened,'button',{name:'提交答复'}));
   await act(async()=>waitFor(()=>expect(posts).toBe(2)));
  }
  expect(readTaskControls(scope).has('task')).toBe(false);
  expect(queryByRole(document.body,'dialog',{name:'补充资料'})).toBeNull();
  expect(getByRole(document.body,'button',{name:'确认.txt'})).toBeTruthy();
 }finally{
  vi.unstubAllGlobals();
  sessionStorage.removeItem('mist.xiaozhu.controls:'+scope);
 }
});
it('creates an explicit platform task without issuing any external credential',async()=>{
 seam.api.mockImplementation((url:string,init:any)=>Promise.resolve(url.endsWith('/agent-task-capabilities')?{platformAvailable:true}:init?.method==='POST'?{item:{...row(),executor:'platform'}}:url.includes('agent-identities')?{items:[identity()],nextCursor:null}:{items:[],nextCursor:null}));
 act(paint);await flush();await click(getByRole(host,'button',{name:'新建任务'}));await act(async()=>{fireEvent.change(getByLabelText(document.body,/执行方式/,{selector:'select'}),{target:{value:'platform'}});fireEvent.change(getByLabelText(document.body,/Agent连接/,{selector:'select'}),{target:{value:'identity'}});fireEvent.input(getByLabelText(document.body,/任务名称/,{selector:'input'}),{target:{value:'核对来信'}});fireEvent.input(getByLabelText(document.body,/任务内容/,{selector:'textarea'}),{target:{value:'核对原来信，缺资料先问本人。'}});});
 await click(getByRole(document.body,'button',{name:'安排任务',exact:true}));const writes=seam.api.mock.calls.filter(([,init])=>init?.method==='POST');expect(writes).toHaveLength(1);expect(JSON.parse(writes[0][1].body)).toMatchObject({executor:'platform',locale:'zh-CN'});expect(writes[0][0]).toMatch(/\/agent-tasks$/);
});
it('does not offer a platform task as ready when the runtime is unavailable, while retaining external creation',async()=>{
 act(paint);await flush();await click(getByRole(host,'button',{name:'新建任务'}));await act(async()=>fireEvent.change(getByLabelText(document.body,/执行方式/,{selector:'select'}),{target:{value:'platform'}}));expect(getByText(document.body,'平台执行暂不可用')).toBeTruthy();expect((getByRole(document.body,'button',{name:'安排任务',exact:true}) as HTMLButtonElement).disabled).toBe(true);
});
it('links verified report references and records the drawer route before leaving a task opened from the list', async () => {
 const report={...row(),state:'succeeded',result:'核对 SO-1200、PO-1200、SO-8888、重复编号。',canControl:false,
  trail:[
   {kind:'read',ref:{type:'order',id:'order-id',label:'SO-1200',view:'orders/detail'}},
   {kind:'read',refs:[
    {type:'purchase',id:'purchase-id',label:'PO-1200',view:'procurement',section:'supplies'},
    {type:'order',id:'a',label:'重复编号',view:'orders/detail'},
    {type:'order',id:'b',label:'重复编号',view:'orders/detail'},
   ]},
   {kind:'read',failed:true,ref:{type:'order',id:'failed',label:'SO-8888',view:'orders/detail'}},
  ]};
 seam.api.mockImplementation((url:string)=>Promise.resolve(url.endsWith('/task')?{item:report}
  :url.includes('agent-identities')?{items:[identity()]}:url.includes('/history')?{items:[],nextCursor:null}:{items:[report],nextCursor:null}));
 act(paint);await flush();await click(getByText(host,report.name));
 const dialog=getByRole(document.body,'dialog',{name:report.name});
 expect(queryByRole(dialog,'button',{name:'重复编号'})).toBeNull();
 expect(queryByRole(dialog,'button',{name:'SO-8888'})).toBeNull();
 expect(getByRole(dialog,'button',{name:'SO-1200'})).toBeTruthy();
 await click(getByRole(dialog,'button',{name:'PO-1200'}));
 expect(seam.go.mock.calls).toEqual([
  ['assistant','task',{section:'tasks'}],
  ['procurement','purchase-id',{section:'supplies'}],
 ]);
});

it('closes a routed report when browser history returns to the task list', async () => {
 const report={...row(),state:'succeeded',result:'已核对',canControl:false};
 seam.routeId=report.id;
 seam.api.mockImplementation((url:string)=>Promise.resolve(url.endsWith('/task')?{item:report}
  :url.includes('agent-identities')?{items:[identity()]}:url.endsWith('/history')?{items:[],nextCursor:null}:{items:[report],nextCursor:null}));
 act(paint);await flush();
 expect(getByRole(document.body,'dialog',{name:report.name})).toBeTruthy();
 seam.routeId='';
 act(paint);await flush();
 expect(queryByRole(document.body,'dialog',{name:report.name})).toBeNull();
 expect(seam.go).not.toHaveBeenCalled();
});

it('restores the exact repeated report citation only for the same session and report version', async () => {
 const report={...row(),state:'succeeded',result:'起始 SO-1200。末段 SO-1200。',canControl:false,
  trail:[{kind:'read',ref:{type:'order',id:'order-id',label:'SO-1200',view:'orders/detail'}}]};
 const saved={view:'assistant' as const,scope:seam.identity+':workspace',taskId:report.id,
  version:report.version,updatedAt:report.updatedAt,citation:1,offset:30};
 seam.routeId=report.id;
 seam.sourcePosition={...saved,scope:'other-session:workspace'};
 seam.api.mockImplementation((url:string)=>Promise.resolve(url.endsWith('/task')?{item:report}
  :url.includes('agent-identities')?{items:[identity()]}:url.endsWith('/history')?{items:[],nextCursor:null}:{items:[report],nextCursor:null}));
 const nextFrame=()=>act(async()=>{await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));});
 try {
  act(paint);await flush();await nextFrame();
  const dialog=getByRole(document.body,'dialog',{name:report.name});
  const citations=[...dialog.querySelectorAll('button.mist-xz-ref')];
  expect(citations).toHaveLength(2);
  expect(citations).not.toContain(document.activeElement);
  seam.sourcePosition={...saved,version:report.version-1};
  act(paint);await nextFrame();
  expect(citations).not.toContain(document.activeElement);
  seam.sourcePosition=saved;
  act(paint);await nextFrame();
  expect(document.activeElement).toBe(citations[1]);
 } finally {
  seam.sourcePosition=undefined;
 }
});

it('opens the exact source version from a formatted task report',async()=>{
 const finished={...row(),state:'succeeded',result:'[来源版本](bambook://open?view=development/detail&id=dev&versionId=old) [未读版本](bambook://open?view=development/detail&id=dev&versionId=other)\n\n| 规格 | 数量 |\n| --- | --- |\n| A | 1200 |',canControl:false,
  trail:[{kind:'read',completed:true,ref:{type:'dev_version',id:'dev',label:'来源版本',view:'development/detail',versionId:'old'}}]};
 seam.routeId='task';seam.api.mockImplementation((url:string)=>Promise.resolve(url.endsWith('/task')?{item:finished}:url.includes('/history')?{items:[],nextCursor:null}:url.includes('agent-identities')?{items:[identity()]}:{items:[finished],nextCursor:null}));
 act(paint);await flush();expect(document.querySelector('p table')).toBeNull();expect(queryByRole(document.body,'button',{name:'未读版本'})).toBeNull();await click(getByRole(document.body,'button',{name:'来源版本'}));expect(seam.go).toHaveBeenCalledWith('development/detail','dev',{versionId:'old'});
});

it('reports an unread task list and shows an empty state only after a successful refresh', async () => {
  let inaccessible = true;
  seam.api.mockImplementation(async (url: string) => {
    if (url.endsWith('/agent-tasks') && inaccessible) throw new Error('暂时无法读取');
    return { items: [], nextCursor: null };
  });
  act(paint);
  await flush();
  expect(getByText(host, '任务读取失败')).toBeTruthy();
  expect(host.textContent).not.toContain('暂无可用的Agent连接');
  inaccessible = false;
  await click(getByRole(host, 'button', { name: '刷新' }));
  expect(getByText(host, '暂无可用的Agent连接')).toBeTruthy();
  expect(host.textContent).not.toContain('任务读取失败');
});
