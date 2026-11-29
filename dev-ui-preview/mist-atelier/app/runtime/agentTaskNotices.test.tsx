// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {AgentTaskNotice} from '../../../../server/src/shared/mistAgentTasks';
const sounds=vi.hoisted(()=>({play:vi.fn(),mark:vi.fn((_scope:string,_ids:string[])=>true)}));
vi.mock('../../../../services/uiSoundService',()=>({canPlayNotificationSound:()=>true,playNotificationSound:sounds.play}));
vi.mock('./notificationSound',()=>({markNoticeSounds:sounds.mark}));
import {agentTaskNoticeScope,mistNoticeTarget,openMistNotice,readAllMistNotices,readMistNotice,useAgentTaskNotices,type AgentTaskNotices} from './agentTaskNotices';
import type { MistWorkspaceContext } from './workspace';
let host:HTMLDivElement,root:Root,current:AgentTaskNotices;
const notice=(id='one'):AgentTaskNotice=>({id:'agent-task:'+id+':key',taskId:id,key:'a'.repeat(64),title:'Agent待补充资料',detail:'核对交期',at:'2026-11-01T00:00:00Z',readAt:null,category:'general',target:{view:'assistant',id,section:'tasks'}});
it('opens the original task before waiting for the optional read mark',async()=>{
 const item=notice();
 let fail!:(reason:Error)=>void;
 const read=vi.fn(()=>new Promise<void>((_,reject)=>{fail=reject;}));
 const workspace={agentTaskNotices:{items:[item],read}} as unknown as MistWorkspaceContext;
 const open=vi.fn();
 const action=openMistNotice(workspace,item,open);
 expect(open).toHaveBeenCalledExactlyOnceWith({view:'assistant',id:'one',section:'task-origin'});
 expect(read).toHaveBeenCalledExactlyOnceWith([item]);
 fail(new Error('网络中断'));
 await expect(action).rejects.toThrow('提醒未标为已读');
 expect(open).toHaveBeenCalledTimes(1);
});
it('routes only personal task reminders through the original task lookup',()=>{
 const item=notice();
 expect(mistNoticeTarget(item)).toEqual({view:'assistant',id:'one',section:'task-origin'});
 expect(mistNoticeTarget({...item,id:'ordinary'})).toEqual(item.target);
});
function Probe({scope,request,soundScope}:{scope:string;request:any;soundScope?:string}){current=useAgentTaskNotices(scope,scope?'workspace':undefined,request,soundScope);return <div>{current.items.map(n=><span key={n.id}>{n.detail}</span>)}{current.error}</div>;}
const paint=async(scope:string,request:any,soundScope?:string)=>act(async()=>{root.render(<Probe scope={scope} request={request} soundScope={soundScope}/>);await Promise.resolve();await Promise.resolve();});
const flush=()=>act(async()=>{await Promise.resolve();await Promise.resolve();});
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;vi.clearAllMocks();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();vi.useRealTimers();});
it('enables ordinary company users whose platform role is none and excludes platform company support',()=>{
 expect(agentTaskNoticeScope('session','workspace',{id:'sales',platformRole:'none'})).not.toBe('');expect(agentTaskNoticeScope('session','workspace',{id:'sales',platformRole:null})).not.toBe('');expect(agentTaskNoticeScope('session','workspace',{id:'platform',platformRole:'platform_admin'})).toBe('');expect(agentTaskNoticeScope('session','workspace',{id:'platform',platformCompany:{id:'company'}})).toBe('');
});
it('loads silently, sounds only for new unread work and does not replay on heartbeat-like refreshes',async()=>{
 let rows=[notice()];const request=vi.fn(async()=>({items:rows}));await paint('sales:workspace',request);expect(current.items).toHaveLength(1);expect(sounds.play).not.toHaveBeenCalled();
 rows=[notice(),notice('two')];await act(async()=>current.refresh());expect(sounds.play).toHaveBeenCalledTimes(1);expect(sounds.mark).toHaveBeenLastCalledWith('sales:workspace',['agent-task:two:key']);await act(async()=>current.refresh());expect(sounds.play).toHaveBeenCalledTimes(1);
 rows=[...rows,{...notice('read'),readAt:'2026-11-01T00:00:00Z'}];await act(async()=>current.refresh());expect(sounds.play).toHaveBeenCalledTimes(1);
});
it('drops old account content and late responses immediately on a scope switch',async()=>{
 let resolve!:(value:any)=>void;const request=vi.fn(()=>new Promise(done=>{resolve=done;}));await paint('sales:workspace',request);await paint('',request);expect(current.items).toEqual([]);
 await act(async()=>resolve({items:[notice()]}));expect(current.items).toEqual([]);expect(host.textContent).not.toContain('核对交期');
});

it('keeps a slow reminder request alive and coalesces a burst of task updates into one follow-up',async()=>{
 let settleFirst!:(value:unknown)=>void,settleFollowUp!:(value:unknown)=>void;
 const first=notice(),completed=notice('completed');
 const request=vi.fn((_path:string,_init?:RequestInit)=>Promise.resolve({items:[completed]}) as Promise<unknown>)
  .mockImplementationOnce(()=>new Promise(resolve=>{settleFirst=resolve;}))
  .mockImplementationOnce(()=>new Promise(resolve=>{settleFollowUp=resolve;}));
 await paint('sales:workspace',request);
 await act(async()=>{
  for(let i=0;i<8;i++)window.dispatchEvent(new Event('bambook:agent-task-update'));
 });
 expect(request).toHaveBeenCalledTimes(1);
 expect(request.mock.calls[0][1]?.signal?.aborted).toBe(false);
 await act(async()=>settleFirst({items:[first]}));
 expect(request).toHaveBeenCalledTimes(2);
 expect(current.loading).toBe(true);
 await act(async()=>settleFollowUp({items:[completed]}));
 expect(current.items).toEqual([completed]);
 expect(current.loading).toBe(false);
 expect(sounds.play).toHaveBeenCalledTimes(1);
});

it('waits for a post-acknowledgment refresh after an existing request',async()=>{
 let settleOld!:(value:unknown)=>void,settleConfirmed!:(value:unknown)=>void;
 const unread=notice(),read={...unread,readAt:'2026-11-01T00:02:00Z'};
 let reads=0;
 const request=vi.fn(async(_path:string,init?:RequestInit)=>{
  if(init?.method==='POST')return {read:true};
  if(++reads===1)return {items:[unread]};
  return new Promise(resolve=>{if(reads===2)settleOld=resolve;else settleConfirmed=resolve;});
 });
 await paint('sales:workspace',request);
 await act(async()=>{void current.refresh();void current.read([unread]);});
 expect(reads).toBe(2);
 expect(current.reading).toBe(true);
 await act(async()=>settleOld({items:[unread]}));
 expect(reads).toBe(3);
 expect(current.reading).toBe(true);
 await act(async()=>settleConfirmed({items:[read]}));
 expect(current.reading).toBe(false);
 expect(current.items).toEqual([read]);
});

it('drops a queued refresh when the company changes before the old request settles',async()=>{
 let settleOld!:(value:unknown)=>void;
 const request=vi.fn((_path:string,_init?:RequestInit)=>Promise.resolve({items:[notice('new-company')]}) as Promise<unknown>)
  .mockImplementationOnce(()=>new Promise(resolve=>{settleOld=resolve;}));
 await paint('sales:old-company',request);
 await act(async()=>{window.dispatchEvent(new Event('bambook:agent-task-update'));});
 await paint('sales:new-company',request);
 await act(async()=>settleOld({items:[notice('old-company')]}));
 expect(request).toHaveBeenCalledTimes(2);
 expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
 expect(current.items).toEqual([notice('new-company')]);
});

it('refreshes on reconnect without polling while the connection is offline',async()=>{
 vi.useFakeTimers();
 const online=vi.spyOn(navigator,'onLine','get').mockReturnValue(true);
 const first=notice(),recovered=notice('after-reconnect');
 const request=vi.fn().mockResolvedValueOnce({items:[first]}).mockResolvedValue({items:[first,recovered]});
 try{
  await paint('sales:workspace',request);
  online.mockReturnValue(false);
  await act(async()=>{
   window.dispatchEvent(new Event('offline'));
   window.dispatchEvent(new Event('focus'));
   window.dispatchEvent(new Event('bambook:agent-task-update'));
   await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(current.items).toEqual([first]);
  online.mockReturnValue(true);
  await act(async()=>{window.dispatchEvent(new Event('online'));});
  expect(request).toHaveBeenCalledTimes(2);
  expect(current.items).toEqual([first,recovered]);
  expect(sounds.play).toHaveBeenCalledTimes(1);
 }finally{online.mockRestore();}
});

it('waits until the tab is visible, then immediately reads notices once',async()=>{
 vi.useFakeTimers();
 const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(true);
 const request=vi.fn().mockResolvedValue({items:[notice()]});
 try{
  await paint('sales:workspace',request);
  await act(async()=>{
   window.dispatchEvent(new Event('online'));
   window.dispatchEvent(new Event('bambook:agent-task-update'));
   await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(request).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  await act(async()=>{
   document.dispatchEvent(new Event('visibilitychange'));
   window.dispatchEvent(new Event('focus'));
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(current.items).toEqual([notice()]);
 }finally{hidden.mockRestore();}
});

it('releases a hung reminder read without erasing the last authorized list',async()=>{
 vi.useFakeTimers();
 let late!:(result:unknown)=>void;
 const first=notice();
 const request=vi.fn().mockResolvedValueOnce({items:[first]}).mockImplementationOnce(()=>new Promise(resolve=>{late=resolve;}))
  .mockResolvedValue({items:[first,notice('new')]});
 await paint('sales:workspace',request);
 await act(async()=>{void current.refresh();await vi.advanceTimersByTimeAsync(8_000);});
 expect(current.loading).toBe(false);
 expect(current.items).toEqual([first]);
 expect(current.error).toBe('任务提醒读取超时');
 await act(async()=>current.refresh());
 await act(async()=>late({items:[]}));
 expect(current.items).toEqual([first,notice('new')]);
 expect(current.error).toBe('');
 expect(sounds.play).toHaveBeenCalledTimes(1);
});

it('releases a hung read mark, reconciles with the list, and allows a user retry',async()=>{
 vi.useFakeTimers();
 let committed=false,writes=0;
 const request=vi.fn(async(_path:string,init?:RequestInit)=>{
  if(init?.method==='POST'){
   if(++writes===1)return new Promise(()=>{});
   committed=true;return {read:true};
  }
  return {items:[{...notice(),readAt:committed?'2026-11-01T00:01:00Z':null}]};
 });
 await paint('sales:workspace',request);
 let marking!:Promise<void|Error>;
 act(()=>{marking=current.read(current.items).catch(error=>error);});
 await act(async()=>{await vi.advanceTimersByTimeAsync(8_000);});
 expect(current.reading).toBe(false);
 expect(await marking).toEqual(expect.objectContaining({message:'标记已读超时'}));
 expect(writes).toBe(1);
 expect(current.items[0].readAt).toBeNull();
 await act(async()=>current.read(current.items));
 expect(current.items[0].readAt).toBe('2026-11-01T00:01:00Z');
});
it('deduplicates sounds by stable owner and workspace rather than the changing request session',async()=>{
 let rows:AgentTaskNotice[]=[];const request=vi.fn(async()=>({items:rows}));await paint('request-1',request,'sales:company');rows=[notice()];await act(async()=>current.refresh());await paint('request-2',request,'sales:company');expect(sounds.play).toHaveBeenCalledTimes(1);rows=[notice(),notice('two')];await act(async()=>current.refresh());expect(sounds.mark.mock.calls.map(args=>args[0])).toEqual(['sales:company','sales:company']);
});
it('reads task reminders through personal metadata and keeps ordinary notification commands separate',async()=>{
 const item=notice(),read=vi.fn(async()=>{}),run=vi.fn(async()=>({})),workspace:any={agentTaskNotices:{items:[item],read},run};
 await readMistNotice(workspace,item);expect(read).toHaveBeenCalledWith([item]);expect(run).not.toHaveBeenCalled();
 const business={...item,id:'business'};await readAllMistNotices(workspace,[item,business]);expect(run).toHaveBeenCalledWith({type:'notification.readAll',payload:{}});expect(read).toHaveBeenCalledTimes(2);
 await expect(readMistNotice(workspace,{...item,id:'agent-task:missing:key'})).rejects.toThrow('请刷新');
});
it('does not clear a changed reminder on a stale acknowledgment, and rejects an unconfirmed success response',async()=>{
 let result:any={read:true};const request=vi.fn(async(_path:string,init?:RequestInit)=>{if(init?.method==='POST'){if(result instanceof Error)throw result;return result;}return{items:[notice()]};});await paint('sales:workspace',request);
 result=Object.assign(Error('任务已更新'),{status:409});await act(async()=>{await expect(current.read(current.items)).rejects.toThrow('任务已更新');});await flush();expect(current.items[0].readAt).toBeNull();
 result={read:false};await act(async()=>{await expect(current.read(current.items)).rejects.toThrow('任务提醒响应无效');});expect(current.items[0].readAt).toBeNull();
});
it('clears stale content on a permission failure and does not expose a second account to a late read result',async()=>{
 let fail=false,resolve!:(value:any)=>void;const request=vi.fn(async(_path:string,init?:RequestInit)=>{if(init?.method==='POST')return new Promise(done=>{resolve=done;});if(fail)throw Object.assign(Error('无权查看'),{status:403});return{items:[notice()]};});await paint('sales:workspace',request);fail=true;await act(async()=>current.refresh());expect(current.items).toEqual([]);expect(current.error).toBe('无权查看');fail=false;await act(async()=>current.refresh());
 const source=current;let pending!:Promise<void|Error>;
 act(()=>{pending=source.read(source.items).catch(error=>error);});
 await paint('',request);
 await act(async()=>resolve({read:true}));
 expect(await pending).toEqual(expect.objectContaining({message:'账号或公司已切换'}));
 expect(current.items).toEqual([]);
});
