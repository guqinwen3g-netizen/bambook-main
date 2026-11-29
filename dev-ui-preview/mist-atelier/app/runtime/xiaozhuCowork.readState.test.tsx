// @vitest-environment jsdom
import React,{act} from 'react';
import {webcrypto} from 'node:crypto';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,expect,it,vi} from 'vitest';
const api=vi.hoisted(()=>vi.fn());
vi.mock('./workspace',()=>({mistApiRequest:(...args:any[])=>api(...args)}));
import {conversationsOf,useXiaozhuCowork} from './xiaozhuCowork';
import {readTaskControls,saveTaskControls} from './xiaozhuControlRequests';
import {readPendingSubmissions,savePendingSubmissions} from './xiaozhuSubmissions';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let root:Root|undefined,host:HTMLElement,channel:ReturnType<typeof useXiaozhuCowork>;
const task={id:'task',identityId:'identity',executor:'platform',state:'succeeded',instructions:'原业务核对',result:'已完成',createdAt:'2026-11-17T04:00:00Z',updatedAt:'2026-11-17T04:01:00Z'};
const loaded=async(url:string)=>url.includes('/agent-identities')?{items:[{id:'identity',kind:'personal',state:'active'}]}:url.includes('/agent-task-capabilities')?{platformAvailable:true}:{items:[task],nextCursor:null};
function View({workspace='workspace',conversationId}:{workspace?:string;conversationId?:string}){channel=useXiaozhuCowork(workspace,'account:'+workspace,true,conversationId);return <div>{channel.tasks.length}</div>}
afterEach(async()=>{if(root)await act(async()=>root!.unmount());root=undefined;host?.remove();api.mockReset();});

it.each(['online','focus'])('refreshes task creation capability on %s without reloading existing history',async(eventName)=>{
 let reads=0,restore:(value:unknown)=>void=()=>{};
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/agent-task-capabilities')){
   if(++reads===1)return {platformAvailable:false};
   return new Promise(resolve=>{restore=resolve;});
  }
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View/>));
 expect(channel.available).toBe(false);
 await act(async()=>{
  window.dispatchEvent(new Event(eventName));
  window.dispatchEvent(new Event(eventName));
 });
 expect(reads).toBe(2);
 await act(async()=>restore({platformAvailable:true}));
 expect(channel.available).toBe(true);
 expect(channel.tasks.map(item=>item.id)).toEqual([task.id]);
 expect(api.mock.calls.filter(([url])=>url.endsWith('/agent-tasks'))).toHaveLength(1);
 expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
});

it('rechecks unavailable execution in a visible idle tab and stops once it is restored',async()=>{
 vi.useFakeTimers();
 let ready=false,visible:DocumentVisibilityState='visible',reads=0;
 let finishProbe:(value:unknown)=>void=()=>{};
 const visibility=vi.spyOn(document,'visibilityState','get').mockImplementation(()=>visible);
 try{
  api.mockImplementation(async(url:string)=>{
   if(url.endsWith('/agent-task-capabilities')){
    if(++reads===2)return new Promise(resolve=>{finishProbe=resolve;});
    return {platformAvailable:ready};
   }
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View/>));
  const identityReads=()=>api.mock.calls.filter(([url])=>url.includes('/agent-identities')).length;
  await act(async()=>vi.advanceTimersByTimeAsync(29_999));
  expect(reads).toBe(1);
  await act(async()=>vi.advanceTimersByTimeAsync(1));
  expect(reads).toBe(2);
  expect(channel.checkingAvailability).toBe(false);
  expect(identityReads()).toBe(1);
  await act(async()=>finishProbe({platformAvailable:false}));
  visible='hidden';
  await act(async()=>vi.advanceTimersByTimeAsync(30_000));
  expect(reads).toBe(2);
  ready=true;visible='visible';
  await act(async()=>vi.advanceTimersByTimeAsync(30_000));
  expect(reads).toBe(3);
  expect(identityReads()).toBe(2);
  expect(channel.available).toBe(true);
  await act(async()=>vi.advanceTimersByTimeAsync(60_000));
  expect(reads).toBe(3);
  expect(api.mock.calls.filter(([url])=>url.endsWith('/agent-tasks'))).toHaveLength(1);
  expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
 }finally{visibility.mockRestore();vi.useRealTimers();}
});

it('does not periodically recheck a deliberately disabled personal identity',async()=>{
 vi.useFakeTimers();
 try{
  api.mockImplementation(async(url:string)=>url.includes('/agent-identities')
   ?{items:[{id:'identity',kind:'personal',state:'disabled'}]}:loaded(url));
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View/>));
  await act(async()=>vi.advanceTimersByTimeAsync(60_000));
  expect(channel.available).toBe(false);
  expect(api.mock.calls.filter(([url])=>url.endsWith('/agent-task-capabilities'))).toHaveLength(1);
 }finally{vi.useRealTimers();}
});

it('replaces an interrupted capability check on reconnect and ignores its late result',async()=>{
 let connected=true,reads=0;
 const online=vi.spyOn(navigator,'onLine','get').mockImplementation(()=>connected);
 const probes:{signal:AbortSignal;resolve:(value:unknown)=>void}[]=[];
 try{
  api.mockImplementation(async(url:string,init?:RequestInit)=>{
   if(url.endsWith('/agent-task-capabilities')){
    if(++reads===1)return {platformAvailable:false};
    return new Promise(resolve=>probes.push({signal:init!.signal!,resolve}));
   }
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View/>));
  await act(async()=>window.dispatchEvent(new Event('focus')));
  await act(async()=>{
   connected=false;window.dispatchEvent(new Event('offline'));
   connected=true;window.dispatchEvent(new Event('online'));
  });
  expect(probes[0].signal.aborted).toBe(true);
  expect(probes).toHaveLength(2);
  await act(async()=>probes[1].resolve({platformAvailable:true}));
  await act(async()=>probes[0].resolve({platformAvailable:false}));
  expect(channel.available).toBe(true);
  expect(api.mock.calls.filter(([url])=>url.endsWith('/agent-tasks'))).toHaveLength(1);
 }finally{online.mockRestore();}
});

it('does not move receipt recovery from a superseded reconnect to a later focus',async()=>{
 const scope='account:workspace';
 savePendingSubmissions(scope,new Map([['receipt',{requestId:'01234567-0123-4567-89ab-0123456789ab',instructions:'待核对',locale:'zh-CN',draftKey:'draft',hasAttachments:false}]]));
 let reads=0,receipts=0;
 try{
  api.mockImplementation(async(url:string)=>{
   if(url.endsWith('/agent-task-capabilities')){
    if(++reads===2)return new Promise(()=>{});
    return {platformAvailable:false};
   }
   if(url.includes('/tasks/receipt/')){
    receipts++;throw Object.assign(new Error('暂未找回回执'),{status:404});
   }
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View/>));
  expect(receipts).toBe(1);
  await act(async()=>window.dispatchEvent(new Event('online')));
  expect(reads).toBe(2);
  await act(async()=>channel.reload());
  expect(receipts).toBe(2);
  await act(async()=>window.dispatchEvent(new Event('focus')));
  expect(reads).toBe(4);
  expect(receipts).toBe(2);
 }finally{savePendingSubmissions(scope,new Map());}
});

it('clears task history when the capability recheck returns a permission denial',async()=>{
 let reads=0;
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/agent-task-capabilities')){
   if(++reads===1)return {platformAvailable:false};
   throw Object.assign(new Error('权限不足'),{status:403});
  }
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View/>));
 await act(async()=>window.dispatchEvent(new Event('online')));
 expect(channel.available).toBe(false);
 expect(channel.error).toBe('权限不足');
 expect(channel.tasks).toEqual([]);
});

it('looks up the visible paused task on focus even when the model is unavailable',async()=>{
 const paused={...task,id:'visible-paused',state:'paused',conversationId:'c_focus',version:5,result:''};
 const offscreen={...paused,id:'offscreen-paused',conversationId:'c_other'};
 let complete:(value:unknown)=>void=()=>{};
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/agent-tasks'))return {items:[paused,offscreen],nextCursor:null};
  if(url.endsWith('/agent-task-capabilities'))return {platformAvailable:false};
  if(url.endsWith('/agent-tasks/visible-paused'))return new Promise(resolve=>{complete=resolve;});
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View conversationId="c_focus"/>));
 expect(api.mock.calls.filter(([url])=>url.endsWith('/agent-tasks/visible-paused'))).toHaveLength(0);
 await act(async()=>{
  window.dispatchEvent(new Event('focus'));
  window.dispatchEvent(new Event('focus'));
 });
 expect(api.mock.calls.filter(([url])=>url.endsWith('/agent-tasks/visible-paused'))).toHaveLength(1);
 expect(api.mock.calls.some(([url])=>url.endsWith('/agent-tasks/offscreen-paused'))).toBe(false);
 await act(async()=>complete({item:{...paused,state:'succeeded',version:6,result:'另一窗口续办后的报告'}}));
 expect(channel.tasks.find(item=>item.id===paused.id)).toMatchObject({state:'succeeded',result:'另一窗口续办后的报告'});
});

it('keeps the other progress read in flight when a concurrent task finishes',async()=>{
 const first={...task,id:'first',conversationId:'c_first',state:'running',version:2,executionStage:'model'};
 const second={...first,id:'second',conversationId:'c_second'};
 const reads=new Map<string,{resolve:(value:unknown)=>void;signal:AbortSignal}[]>();
 api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(url.endsWith('/agent-tasks'))return {items:[first,second],nextCursor:null};
  const id=url.split('/').at(-1)!;
  if(id==='first'||id==='second'){
   return new Promise(resolve=>{
    const calls=reads.get(id)??[];
    calls.push({resolve,signal:init!.signal!});
    reads.set(id,calls);
   });
  }
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View conversationId="c_first"/>));
 const waiting=reads.get('second')![0];
 await act(async()=>reads.get('first')![0].resolve({item:{...first,version:3,state:'succeeded',result:'第一份报告'}}));
 expect(channel.tasks.find(item=>item.id==='first')?.result).toBe('第一份报告');
 expect(waiting.signal.aborted).toBe(false);
 expect(reads.get('second')).toHaveLength(1);
 await act(async()=>waiting.resolve({item:{...second,version:3,state:'succeeded',result:'第二份报告'}}));
 expect(channel.tasks.find(item=>item.id==='second')?.result).toBe('第二份报告');
 expect(channel.staleProgressIds?.has('second')).toBeFalsy();
});

it('gives the visible task a read while background tasks fill a bounded, fair queue',async()=>{
 const first={...task,id:'visible',conversationId:'c_visible',state:'running',version:2,executionStage:'model'};
 const background=Array.from({length:6},(_,index)=>({...first,id:'background-'+index,conversationId:'c_background_'+index}));
 const all=[first,...background], reads=new Map<string,(result:unknown)=>void>(),order:string[]=[];
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/agent-tasks'))return {items:all,nextCursor:null};
  const id=url.split('/').at(-1)!;
  if(all.some(item=>item.id===id))return new Promise(resolve=>{order.push(id);reads.set(id,resolve);});
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View conversationId="c_visible"/>));
 expect(order).toEqual(['visible','background-0','background-1','background-2']);
 for(let index=0;index<3;index++){
  const current=background[index];
  await act(async()=>reads.get(current.id)!({item:{...current,version:3}}));
  expect(order.at(-1)).toBe(background[index+3].id);
 }
 expect(order.filter(id=>id==='visible')).toHaveLength(1);
 expect(order.slice(1)).toEqual(background.map(item=>item.id));
});

it('keeps older background progress on schedule after the device clock moves backward',async()=>{
 const all=Array.from({length:4},(_,index)=>({...task,id:'clock-background-'+index,
  conversationId:'c_clock_background_'+index,state:'running',version:2,executionStage:'model'}));
 const reads=new Map<string,number>();
 let olderFinished=false,elapsed=0;
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/agent-tasks'))return {items:all,nextCursor:null};
  const item=all.find(value=>url.endsWith('/agent-tasks/'+value.id));
  if(!item)return loaded(url);
  reads.set(item.id,(reads.get(item.id)??0)+1);
  return {item:olderFinished&&item.id===all[0].id?{...item,state:'succeeded',version:3,result:'旧任务原报告'}:item};
 });
 vi.useFakeTimers();
 const start=Date.now(),clock=vi.spyOn(performance,'now').mockImplementation(()=>elapsed);
 try{
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View conversationId="c_another_conversation"/>));
  expect([...reads.values()]).toEqual([1,1,1,1]);
  vi.setSystemTime(start-86_400_000);
  olderFinished=true;elapsed=3000;
  await act(async()=>{await vi.advanceTimersByTimeAsync(3000);});
  expect(reads.get(all[0].id)).toBe(2);
  expect(channel.tasks.find(item=>item.id===all[0].id)?.result).toBe('旧任务原报告');
 }finally{clock.mockRestore();vi.useRealTimers();}
});

it('honors the foreground retry interval after the device clock moves backward',async()=>{
 const waiting={...task,conversationId:'c_clock_foreground',state:'running',version:2,executionStage:'model'};
 let attempts=0,elapsed=0;
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/agent-tasks'))return {items:[waiting],nextCursor:null};
  if(url.endsWith('/agent-tasks/task')){
   if(++attempts===1)throw Object.assign(Error('暂时不可读'),{status:503});
   return {item:{...waiting,state:'succeeded',version:3,result:'已恢复原任务'}};
  }
  return loaded(url);
 });
 vi.useFakeTimers();
 const start=Date.now(),clock=vi.spyOn(performance,'now').mockImplementation(()=>elapsed);
 try{
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View conversationId={waiting.conversationId}/>));
  expect(attempts).toBe(1);
  expect(channel.staleProgressIds?.has(waiting.id)).toBe(true);
  vi.setSystemTime(start-86_400_000);
  elapsed=1000;
  await act(async()=>{await vi.advanceTimersByTimeAsync(1000);});
  expect(attempts).toBe(2);
  expect(channel.tasks[0].result).toBe('已恢复原任务');
 }finally{clock.mockRestore();vi.useRealTimers();}
});

it.each(['denied','older restricted'] as const)('hides only the task with confirmed progress access loss (%s)',async kind=>{
 const privateTask={...task,id:'private-progress',conversationId:'c_private_progress',state:'running',version:4,canControl:true,
  result:'',checkpoint:'原订单的保密进度',attachments:[{id:'file',name:'原采购附件.pdf'}]};
 const sibling={...privateTask,id:'other-progress',conversationId:'c_other_progress',checkpoint:'另一项正常进度'};
 let blocked=false,privateReads=0,siblingReads=0;
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/agent-tasks'))return {items:[privateTask,sibling],nextCursor:null};
  if(url.includes('/personal-agent/task-access?'))return {restrictedIds:blocked?[privateTask.id]:[]};
  if(url.endsWith('/agent-tasks/'+privateTask.id)){
   privateReads++;
   if(blocked&&kind==='denied')throw Object.assign(Error('Denied'),{status:403});
   if(blocked)return {item:{...privateTask,version:3,state:'access_changed',contentRestricted:true,attachments:undefined,checkpoint:''}};
   return {item:privateTask};
  }
  if(url.endsWith('/agent-tasks/'+sibling.id)){siblingReads++;return {item:sibling};}
  return loaded(url);
 });
 vi.useFakeTimers();
 try{
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View conversationId="c_other_conversation"/>));
  expect(channel.tasks.find(item=>item.id===privateTask.id)?.checkpoint).toBe(privateTask.checkpoint);
  blocked=true;
  await act(async()=>{await vi.advanceTimersByTimeAsync(3000);});
  expect(channel.tasks.find(item=>item.id===privateTask.id)).toMatchObject({contentRestricted:true,checkpoint:'',canControl:false});
  expect(channel.tasks.find(item=>item.id===privateTask.id)?.attachments).toBeUndefined();
  expect(channel.staleProgressIds?.has(privateTask.id)).toBeFalsy();
  expect(conversationsOf(channel.tasks).find(item=>item.id===privateTask.conversationId)?.active).toBe(false);
  expect(channel.tasks.find(item=>item.id===sibling.id)?.checkpoint).toBe(sibling.checkpoint);
  const atDenial=privateReads,otherAtDenial=siblingReads;
  await act(async()=>{await vi.advanceTimersByTimeAsync(6500);});
  expect(privateReads).toBe(atDenial);
  expect(siblingReads).toBeGreaterThan(otherAtDenial);

  blocked=false;
  await act(async()=>root!.render(<View conversationId={privateTask.conversationId}/>));
  expect(channel.tasks.find(item=>item.id===privateTask.id)?.checkpoint).toBe(privateTask.checkpoint);
  expect(channel.tasks.find(item=>item.id===privateTask.id)?.contentRestricted).toBeFalsy();
 }finally{vi.useRealTimers();}
});

it('shares an active progress request with origin navigation and preserves it if navigation cancels',async()=>{
 const pending={...task,state:'running',version:2,conversationId:'c_origin'};
 const reads:{resolve:(result:unknown)=>void;signal:AbortSignal}[]=[];
 api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(url.endsWith('/agent-tasks'))return{items:[pending],nextCursor:null};
  if(url.endsWith('/agent-tasks/task'))return new Promise(resolve=>reads.push({resolve,signal:init!.signal!}));
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View/>));
 const original=reads[0],cancelled=new AbortController(),attached=new AbortController();
 const first=channel.refreshTask('task',cancelled.signal,{retainOrigin:true}).catch(error=>error);
 const remaining=channel.refreshTask('task',attached.signal,{retainOrigin:true});
 expect(reads).toHaveLength(1);
 cancelled.abort();
 expect((await first).name).toBe('AbortError');
 expect(original.signal.aborted).toBe(false);
 const done={...pending,state:'succeeded',version:3,result:'同一请求返回报告'};
 await act(async()=>{
  original.resolve({item:done});
  expect(await remaining).toMatchObject({id:task.id,result:done.result});
 });
 expect(channel.tasks[0]).toMatchObject({state:'succeeded',result:done.result});
 expect(reads).toHaveLength(1);
});

it('rechecks a stale task directly and coalesces concurrent progress reads',async()=>{
 const waiting={...task,state:'running',executionStage:'model',version:2,canControl:true};
 const finished={...waiting,state:'succeeded',version:3,result:'已恢复原报告'};
 let resolveRead:(item:unknown)=>void=()=>{};
 let available=false;
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/agent-tasks/task')){
   if(!available)throw Error('进度读取暂不可用');
   return new Promise(resolve=>{resolveRead=resolve;});
  }
  if(url.endsWith('/agent-tasks'))return {items:[waiting],nextCursor:null};
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View/>));
 expect(channel.staleProgressIds?.has('task')).toBe(true);
 api.mockClear();available=true;
 await act(async()=>{
  const first=channel.recheckProgress('task'),second=channel.recheckProgress('task');
  resolveRead({item:finished});
  await Promise.all([first,second]);
 });
 expect(channel.tasks[0]).toMatchObject({state:'succeeded',version:3,result:'已恢复原报告'});
 expect(channel.staleProgressIds?.has('task')).toBeFalsy();
 expect(api.mock.calls.map(([url])=>url)).toEqual(['/api/mist/workspaces/workspace/agent-tasks/task']);
});

it.each([{version:1},{updatedAt:'2026-11-17T04:00:30Z'}])('keeps progress stale when a retry returns an older task snapshot (%o)',async older=>{
 const current={...task,state:'running',executionStage:'model',version:2,canControl:true,conversationId:'c_progress'};
 const fresh={...current,state:'succeeded',version:3,updatedAt:'2026-11-17T04:02:00Z',result:'最新报告'};
 let reads=0;
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/agent-tasks/task')){
   if(++reads===1)throw Object.assign(new Error('进度暂不可用'),{status:503});
   return {item:reads===2?{...current,...older,executionStage:'tool'}:fresh};
  }
  if(url.endsWith('/agent-tasks'))return {items:[current],nextCursor:null};
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View conversationId="c_progress"/>));
 expect(channel.staleProgressIds?.has('task')).toBe(true);
 await act(async()=>channel.recheckProgress('task'));
 expect(channel.staleProgressIds?.has('task')).toBe(true);
 expect(channel.tasks[0]).toMatchObject({state:'running',executionStage:'model',version:2});
 await act(async()=>channel.recheckProgress('task'));
 expect(channel.staleProgressIds?.has('task')).toBeFalsy();
 expect(channel.tasks[0]).toMatchObject(fresh);
 expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
});

it('does not confirm a direct status read if the task advanced while the response was in flight',async()=>{
 const before={...task,conversationId:'c_direct_status',version:2};
 const latest={...before,version:3,updatedAt:'2026-11-17T04:02:00Z',result:'最新报告'};
 let finish:(value:unknown)=>void=()=>{};
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/agent-tasks/task'))return new Promise(resolve=>{finish=resolve;});
  if(url.endsWith('/agent-tasks'))return {items:[before],nextCursor:null};
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View conversationId={before.conversationId}/>));
 const lookup=channel.refreshTask(before.id,new AbortController().signal,{requireCurrent:true});
 const confirmation=expect(lookup).rejects.toThrow('任务暂时无法核对');
 await act(async()=>channel.applyTaskUpdate(latest as typeof channel.tasks[number]));
 await act(async()=>finish({item:before}));
 await confirmation;
 expect(channel.tasks[0]).toMatchObject(latest);
 expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
});

it('automatically reads a completed original task while model execution is unavailable',async()=>{
 const running={...task,state:'running',executionStage:'model',version:2,canControl:true};
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/agent-task-capabilities'))return {platformAvailable:false};
  if(url.endsWith('/agent-tasks/task'))return {item:{...running,state:'succeeded',version:3,result:'已读回原报告'}};
  if(url.endsWith('/agent-tasks'))return {items:[running],nextCursor:null};
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View/>));
 expect(channel.available).toBe(false);
 expect(api.mock.calls.filter(([url])=>url.endsWith('/agent-tasks/task'))).toHaveLength(1);
 expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
 expect(channel.tasks[0]).toMatchObject({state:'succeeded',result:'已读回原报告'});
});

it('does not repeat a fresh progress read when the availability check settles',async()=>{
 const running={...task,conversationId:'c_slow_capability',state:'running',version:2,result:''};
 let allow:(value:unknown)=>void=()=>{};
 const count=()=>api.mock.calls.filter(([url])=>url.endsWith('/agent-tasks/task')).length;
 api.mockImplementation(async(url:string)=>{
  if(url.includes('/personal-agent/task-access?'))return {restrictedIds:[]};
  if(url.endsWith('/agent-tasks'))return {items:[running],nextCursor:null};
  if(url.endsWith('/agent-task-capabilities'))return new Promise(resolve=>{allow=resolve;});
  if(url.endsWith('/agent-tasks/task'))return {item:running};
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View conversationId={running.conversationId}/>));
 expect(count()).toBe(1);
 await act(async()=>allow({platformAvailable:true}));
 expect(channel.available).toBe(true);
 expect(count()).toBe(1);
});

it('drops a hanging progress request on tab hide and checks the visible task on return',async()=>{
 const running={...task,conversationId:'c_tab_progress',state:'running',version:2,result:''};
 const requests:{signal:AbortSignal;resolve:(value:unknown)=>void}[]=[];
 let visibility:DocumentVisibilityState='visible';
 const state=vi.spyOn(document,'visibilityState','get').mockImplementation(()=>visibility);
 try {
  api.mockImplementation(async(url:string,init?:RequestInit)=>{
   if(url.includes('/personal-agent/task-access?'))return {restrictedIds:[]};
   if(url.endsWith('/agent-tasks'))return {items:[running],nextCursor:null};
   if(url.endsWith('/agent-tasks/task'))return new Promise(resolve=>requests.push({signal:init!.signal!,resolve}));
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View conversationId={running.conversationId}/>));
  expect(requests).toHaveLength(1);
  visibility='hidden';
  await act(async()=>document.dispatchEvent(new Event('visibilitychange')));
  expect(requests[0].signal.aborted).toBe(true);
  expect(requests).toHaveLength(1);
  visibility='visible';
  await act(async()=>document.dispatchEvent(new Event('visibilitychange')));
  expect(requests).toHaveLength(2);
  await act(async()=>requests[1].resolve({item:{...running,state:'succeeded',version:3,result:'后台已完成'}}));
  await act(async()=>requests[0].resolve({item:running}));
  expect(channel.tasks[0]).toMatchObject({state:'succeeded',result:'后台已完成'});
 } finally { state.mockRestore(); }
});

it('resumes the same paused task and recovers its lost receipt by reading that task',async()=>{
 const paused={...task,state:'paused',version:5,canControl:true};
 const resumed={...paused,state:'queued',version:6};
 let resumedOnServer=false;
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/task/resume')){resumedOnServer=true;throw Object.assign(new Error('回执未收到'),{status:0});}
  if(url.endsWith('/agent-tasks/task'))return {item:resumedOnServer?resumed:paused};
  if(url.endsWith('/agent-tasks'))return {items:[paused],nextCursor:null};
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View/>));
 await act(async()=>{await channel.resume(channel.tasks[0]);});
 expect(channel.tasks[0]).toMatchObject({id:'task',state:'queued',version:6});
 expect(channel.controls.task?.error).toBeFalsy();
 const writes=api.mock.calls.filter(([,init])=>init?.method==='POST');
 expect(writes).toHaveLength(1);
 expect(writes[0][0]).toMatch(/\/agent-tasks\/task\/resume$/);
 expect(JSON.parse(writes[0][1].body)).toMatchObject({version:5,requestId:expect.any(String)});
});

it('rechecks opened completed reports on focus and restores access from a fresh report',async()=>{
 const conversationId='conversation_current';
 const report={...task,conversationId,result:'已核对原件',attachments:[{id:'file',name:'原件.pdf'}]};
 const another={...task,id:'another',conversationId:'conversation_other'};
 let restricted=false;
 api.mockImplementation(async(url:string)=>{
  if(url.includes('/personal-agent/task-access?'))return {restrictedIds:restricted?['task']:[]};
  if(url.endsWith('/agent-tasks/task'))return {item:{...report,result:'已重新读取原件'}};
  if(url.endsWith('/agent-tasks'))return {items:[report,another],nextCursor:null};
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View conversationId={conversationId}/>));
 expect(channel.tasks.find(item=>item.id==='task')?.result).toBe('已核对原件');
 restricted=true;
 await act(async()=>window.dispatchEvent(new Event('focus')));
 const masked=channel.tasks.find(item=>item.id==='task');
 expect(masked).toMatchObject({state:'succeeded',contentRestricted:true,result:'',instructions:''});
 expect(masked?.attachments).toBeUndefined();
 expect(channel.tasks.find(item=>item.id==='another')).toEqual(another);
 expect(api.mock.calls.filter(([url])=>url.includes('/personal-agent/task-access?')).every(([url])=>url.endsWith('?taskIds=task'))).toBe(true);
 restricted=false;
 await act(async()=>window.dispatchEvent(new Event('focus')));
 expect(channel.tasks.find(item=>item.id==='task')?.result).toBe('已重新读取原件');
});

it.each(['restricted snapshot','HTTP denial'])('keeps a report masked when an earlier restoration returns after another %s',async(secondDenial)=>{
 const conversationId='c_repeated_revocation';
 const report={...task,conversationId,version:7,result:'第一次还权正文',attachments:[{id:'file',name:'原件.pdf'}]};
 const other={...task,id:'another',conversationId,result:'另一条报告'};
 const delayed=Promise.withResolvers<{item:typeof report}>();
 const fresh={...report,result:'最新授权正文'};
 let restricted=true,detailReads=0;
 api.mockImplementation(async(url:string)=>{
  if(url.includes('/personal-agent/task-access?'))return {restrictedIds:restricted?['task']:[]};
  if(url.endsWith('/agent-tasks/task')){
   detailReads++;
   if(detailReads===1)return delayed.promise;
   if(restricted&&secondDenial==='HTTP denial')throw Object.assign(new Error('访问受限'),{status:403});
   return {item:restricted?{...report,contentRestricted:true,result:'',attachments:undefined}:fresh};
  }
  if(url.endsWith('/agent-tasks'))return {items:[report,other],nextCursor:null};
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View conversationId={conversationId}/>));
 expect(channel.tasks.find(item=>item.id==='task')).toMatchObject({contentRestricted:true,result:''});
 restricted=false;
 await act(async()=>window.dispatchEvent(new Event('focus')));
 expect(detailReads).toBe(1);
 restricted=true;
 await act(async()=>{
  const review=channel.refreshTask('task',new AbortController().signal,{requireCurrent:true});
  if(secondDenial==='HTTP denial')await expect(review).rejects.toMatchObject({status:403});
  else await review;
 });
 await act(async()=>delayed.resolve({item:report}));
 expect(channel.tasks.find(item=>item.id==='task')).toMatchObject({contentRestricted:true,result:'',attachments:undefined});
 expect(channel.tasks.find(item=>item.id==='another')).toEqual(other);
 restricted=false;
 await act(async()=>window.dispatchEvent(new Event('focus')));
 expect(channel.tasks.find(item=>item.id==='task')).toEqual(fresh);
 expect(detailReads).toBe(3);
 expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
});

it('abandons a report permission check on disconnect and rechecks immediately after reconnect',async()=>{
 const conversationId='c_reconnected_access';
 const report={...task,conversationId,result:'原报告内容'};
 const pending=Promise.withResolvers<{restrictedIds:string[]}>();
 let online=true,checks=0;
 const signals:AbortSignal[]=[];
 const connectivity=vi.spyOn(navigator,'onLine','get').mockImplementation(()=>online);
 api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(url.includes('/personal-agent/task-access?')){
   signals.push(init!.signal!);
   return ++checks===1?pending.promise:{restrictedIds:[report.id]};
  }
  if(url.endsWith('/agent-tasks'))return {items:[report],nextCursor:null};
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 try{
  await act(async()=>root!.render(<View conversationId={conversationId}/>));
  expect(checks).toBe(1);
  online=false;
  await act(async()=>window.dispatchEvent(new Event('offline')));
  expect(signals[0].aborted).toBe(true);
  await act(async()=>window.dispatchEvent(new Event('focus')));
  expect(checks).toBe(1);
  online=true;
  await act(async()=>window.dispatchEvent(new Event('online')));
  expect(checks).toBe(2);
  expect(channel.tasks[0]).toMatchObject({contentRestricted:true,result:''});
  await act(async()=>pending.resolve({restrictedIds:[]}));
  expect(channel.tasks[0]).toMatchObject({contentRestricted:true,result:''});
 } finally { connectivity.mockRestore(); }
});

it('applies a completed permission batch while another batch is still pending',async()=>{
 const conversationId='c_long_access';
 const reports=Array.from({length:31},(_,index)=>({...task,id:'long-report-'+index,conversationId,result:'报告 '+index}));
 const denied=reports.at(-1)!;
 const slow=Promise.withResolvers<{restrictedIds:string[]}>();
 const requests:string[][]=[];
 api.mockImplementation(async(url:string)=>{
  if(url.includes('/personal-agent/task-access?')){
   const ids=new URL(url,'https://example.test').searchParams.get('taskIds')!.split(',');
   requests.push(ids);
   return ids.includes(denied.id)?{restrictedIds:[denied.id]}:slow.promise;
  }
  if(url.endsWith('/agent-tasks'))return {items:reports,nextCursor:null};
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View conversationId={conversationId}/>));
 expect(requests.map(ids=>ids.length)).toEqual([30,1]);
 expect(channel.tasks.find(item=>item.id===denied.id)).toMatchObject({contentRestricted:true,result:''});
 expect(channel.tasks.find(item=>item.id===reports[0].id)?.result).toBe(reports[0].result);
 await act(async()=>slow.resolve({restrictedIds:[]}));
 expect(channel.tasks.find(item=>item.id===denied.id)).toMatchObject({contentRestricted:true,result:''});
});

it('does not restore reports after another permission batch denies the workspace',async()=>{
 const conversationId='c_access_denied';
 const reports=Array.from({length:31},(_,index)=>({...task,id:'denied-'+index,conversationId}));
 const denied=Promise.withResolvers<{restrictedIds:string[]}>();
 let mask=true,fullReads=0;
 api.mockImplementation(async(url:string)=>{
  if(url.includes('/personal-agent/task-access?')){
   const ids=new URL(url,'https://example.test').searchParams.get('taskIds')!.split(',');
   if(mask)return {restrictedIds:ids};
   return ids.length===30?{restrictedIds:[]}:denied.promise;
  }
  if(url.endsWith('/agent-tasks'))return {items:reports,nextCursor:null};
  if(url.includes('/agent-tasks/'))fullReads++;
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View conversationId={conversationId}/>));
 expect(channel.tasks.every(item=>item.contentRestricted)).toBe(true);
 mask=false;
 await act(async()=>window.dispatchEvent(new Event('focus')));
 expect(fullReads).toBe(0);
 await act(async()=>denied.reject(Object.assign(new Error('Denied'),{status:403})));
 expect(channel.tasks.every(item=>item.contentRestricted&&!item.result)).toBe(true);
 expect(fullReads).toBe(0);
});

it('restores each authorized report immediately and rotates reports not yet rechecked',async()=>{
 const conversationId='c_restore_many';
 const reports=Array.from({length:6},(_,index)=>({...task,id:'report-'+index,conversationId,result:'原报告 '+index}));
 const requests=new Map<string,(value:unknown)=>void>(),order:string[]=[];
 let restricted=true;
 api.mockImplementation(async(url:string)=>{
  if(url.includes('/personal-agent/task-access?'))return {restrictedIds:restricted?reports.map(item=>item.id):[]};
  if(url.endsWith('/agent-tasks'))return {items:reports,nextCursor:null};
  const id=url.split('/').at(-1)!;
  if(reports.some(item=>item.id===id))return new Promise(resolve=>{order.push(id);requests.set(id,resolve);});
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View conversationId={conversationId}/>));
 expect(channel.tasks.every(item=>item.contentRestricted)).toBe(true);
 restricted=false;
 await act(async()=>window.dispatchEvent(new Event('focus')));
 expect(order).toEqual(reports.slice(0,4).map(item=>item.id));
 await act(async()=>requests.get(reports[0].id)!({item:reports[0]}));
 expect(channel.tasks.find(item=>item.id===reports[0].id)?.result).toBe(reports[0].result);
 expect(channel.tasks.find(item=>item.id===reports[1].id)?.contentRestricted).toBe(true);
 await act(async()=>{
  for(const item of reports.slice(1,4))requests.get(item.id)!({item:{...item,contentRestricted:true,result:''}});
 });
 await act(async()=>window.dispatchEvent(new Event('focus')));
 expect(order.slice(4,6)).toEqual(reports.slice(4).map(item=>item.id));
});

it('recovers a lost stop receipt from the one task without rereading history',async()=>{
 const waiting={...task,state:'waiting_time',version:2},stopped={...waiting,state:'cancelled',version:3};
 let committed=false;
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/task/cancel')){committed=true;throw Error('回执断开');}
  if(url.endsWith('/task'))return {item:committed?stopped:waiting};
  if(url.endsWith('/agent-tasks')){
   if(committed)throw Error('历史暂不可读');
   return {items:[waiting],nextCursor:null};
  }
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View/>));
 await act(async()=>{await channel.cancel(channel.tasks[0]);});
 expect(channel.tasks).toEqual([stopped]);
 expect(channel.error).toBe('');
 expect(api.mock.calls.filter(([url])=>url.endsWith('/agent-tasks'))).toHaveLength(1);
});

it('retains a lost stop request when the receipt read loses access and checks it after access returns',async()=>{
 const pending=new Map<string,import('./xiaozhuControlRequests').TaskControlRequest>();
 const storage='stop-access-regrant';sessionStorage.removeItem('mist.xiaozhu.controls:'+storage);
 const waiting={...task,state:'waiting_time',version:2,conversationId:'c_stop_regrant',canControl:true};
 const stopped={...waiting,state:'cancelled',version:3,canControl:false};
 let restricted=false,settled=false;
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/task/cancel')){restricted=true;throw Object.assign(new Error('停止回执未送达'),{status:0});}
  if(url.includes('/personal-agent/task-access?'))return {restrictedIds:restricted?['task']:[]};
  if(url.endsWith('/task'))return {item:restricted?{...waiting,state:'access_changed',contentRestricted:true,canControl:false,instructions:'',result:''}:settled?stopped:waiting};
  if(url.endsWith('/agent-tasks'))return {items:[waiting],nextCursor:null};
  return loaded(url);
 });
 function Scenario(){channel=useXiaozhuCowork('workspace','account:workspace',true,waiting.conversationId,undefined,pending,storage);return <div/>;}
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 try{
  await act(async()=>root!.render(<Scenario/>));
  await act(async()=>{await channel.cancel(channel.tasks[0]);});
  expect(channel.tasks[0]).toMatchObject({state:'access_changed',contentRestricted:true});
  expect(channel.controls.task?.canCheckStop).toBeFalsy();
  const [url,options]=api.mock.calls.find(([path])=>path.endsWith('/task/cancel'))!;
  expect(url).toContain('/agent-tasks/task/cancel');
  expect(readTaskControls(storage).get('task')).toMatchObject({action:'cancel',...JSON.parse(options.body)});
  restricted=false;
  await act(async()=>window.dispatchEvent(new Event('focus')));
  expect(channel.tasks[0]).toMatchObject({state:'waiting_time',version:2});
  expect(channel.controls.task).toMatchObject({canCheckStop:true,error:'停止结果未确认，可重试'});
  settled=true;
  await act(async()=>{await channel.checkStop(channel.tasks[0]);});
  expect(channel.tasks[0]).toMatchObject({state:'cancelled',version:3});
  expect(readTaskControls(storage).has('task')).toBe(false);
  expect(api.mock.calls.filter(([path])=>path.endsWith('/task/cancel'))).toHaveLength(1);
 }finally{sessionStorage.removeItem('mist.xiaozhu.controls:'+storage);}
});

it('checks an unconfirmed stop by reading the same task without sending another stop',async()=>{
 const waiting={...task,state:'waiting_time',version:2,canControl:true};
 const stopped={...waiting,state:'cancelled',version:3,canControl:false};
 let stopSent=false,readable=false,settled=false;
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/task/cancel')){
   stopSent=true;
   throw Object.assign(new Error('停止回执未送达'),{status:0});
  }
  if(url.endsWith('/task')){
   if(stopSent&&!readable)throw new Error('任务读取暂不可用');
   return {item:settled?stopped:waiting};
  }
  if(url.endsWith('/agent-tasks'))return {items:[waiting],nextCursor:null};
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View/>));
 await act(async()=>{await channel.cancel(channel.tasks[0]);});
 expect(channel.controls.task).toMatchObject({canCheckStop:true,error:'停止结果未确认，可重试'});
 readable=true;
 await act(async()=>{await channel.checkStop(channel.tasks[0]);});
 expect(channel.tasks[0]).toMatchObject({state:'waiting_time',version:2});
 expect(channel.controls.task).toMatchObject({canCheckStop:true,error:'停止结果未确认，可重试'});
 settled=true;
 await act(async()=>{await channel.checkStop(channel.tasks[0]);});
 expect(channel.tasks[0]).toMatchObject({state:'cancelled',version:3});
 expect(channel.controls.task?.canCheckStop).toBeFalsy();
 expect(channel.controls.task?.error).toBeFalsy();
 expect(api.mock.calls.filter(([url])=>url.endsWith('/task/cancel'))).toHaveLength(1);
 expect(api.mock.calls.filter(([url])=>url.endsWith('/agent-tasks'))).toHaveLength(1);
});

it.each(['older version','older update time'])('keeps an unconfirmed stop on an ended snapshot with an %s',async age=>{
 const storage='stop-stale-'+age;
 const waiting={...task,state:'waiting_time',version:3,canControl:true};
 const old={...waiting,state:'expired',canControl:false,
  version:age==='older version'?waiting.version-1:waiting.version,
  updatedAt:age==='older update time'?waiting.createdAt:waiting.updatedAt};
 const stopped={...waiting,state:'cancelled',version:waiting.version+1,canControl:false,updatedAt:'2026-11-17T04:02:00Z'};
 let stage:'initial'|'interrupted'|'old'|'current'='initial';
 const writes:string[]=[];
 api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(url.endsWith('/task/cancel')){
   writes.push(String(init?.body));stage='interrupted';
   throw Object.assign(new Error('停止回执未送达'),{status:0});
  }
  if(url.endsWith('/task')){
   if(stage==='interrupted')throw Object.assign(new Error('任务读取暂不可用'),{status:503});
   return {item:stage==='old'?old:stage==='current'?stopped:waiting};
  }
  return url.endsWith('/agent-tasks')?{items:[waiting],nextCursor:null}:loaded(url);
 });
 const controls=readTaskControls(storage);
 function Scenario(){channel=useXiaozhuCowork('workspace','account:workspace',true,undefined,undefined,controls,storage);return <div/>;}
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 try{
  await act(async()=>root!.render(<Scenario/>));
  await act(async()=>channel.cancel(channel.tasks[0]));
  expect(writes).toHaveLength(1);
  const original={action:'cancel',...JSON.parse(writes[0])};
  stage='old';await act(async()=>channel.checkStop(channel.tasks[0]));
  expect(channel.tasks[0]).toEqual(waiting);
  expect(channel.controls.task?.canCheckStop).toBe(true);
  expect(readTaskControls(storage).get('task')).toMatchObject(original);
  expect(writes).toHaveLength(1);
  stage='current';await act(async()=>channel.checkStop(channel.tasks[0]));
  expect(channel.tasks[0]).toEqual(stopped);
  expect(channel.controls.task?.canCheckStop).toBeFalsy();
  expect(readTaskControls(storage).has('task')).toBe(false);
  expect(writes).toHaveLength(1);
 }finally{sessionStorage.removeItem('mist.xiaozhu.controls:'+storage);}
});

it.each(['succeeded','cancelled','denied'])('checks a saved resume after reload while new tasks are unavailable (%s)',async outcome=>{
 const storage='resume-reload-'+outcome;
 const requestId='fc83baf7-a25b-44fa-92bb-640109e06223';
 const paused={...task,state:'paused',version:3,canControl:true};
 const current={...paused,state:outcome,version:4,canControl:false,result:outcome==='succeeded'?'已完成':''};
 saveTaskControls(storage,new Map([['task',{action:'resume',requestId,version:paused.version}]]));
 const restored=readTaskControls(storage);
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/agent-task-capabilities'))return {platformAvailable:false};
  if(url.endsWith('/task')){
   if(outcome==='denied')throw Object.assign(new Error('当前不可读取'),{status:403});
   return {item:current};
  }
  return url.endsWith('/agent-tasks')?{items:[paused],nextCursor:null}:loaded(url);
 });
 function Scenario(){channel=useXiaozhuCowork('workspace','account:workspace',true,undefined,undefined,restored,storage);return <div/>;}
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 try{
  await act(async()=>root!.render(<Scenario/>));
  expect(channel.available).toBe(false);
  expect(channel.controls.task?.canCheckResume).toBe(true);
  await act(async()=>channel.checkResume({...channel.tasks[0],version:2}));
  expect(api.mock.calls.some(([url])=>url.endsWith('/task'))).toBe(false);
  await act(async()=>channel.checkResume(channel.tasks[0]));
  expect(api.mock.calls.filter(([url])=>url.endsWith('/task'))).toHaveLength(1);
  expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
  expect(channel.controls.task?.canCheckResume).toBeFalsy();
  if(outcome!=='denied'){
   expect(channel.tasks[0]).toMatchObject({state:outcome,version:4,result:current.result});
   expect(readTaskControls(storage).has('task')).toBe(false);
   expect(channel.controls.task?.error).toBeFalsy();
  }else{
   expect(channel.tasks[0]).toMatchObject({contentRestricted:true,result:'',instructions:''});
   expect(readTaskControls(storage).get('task')).toMatchObject({requestId});
  }
 }finally{sessionStorage.removeItem('mist.xiaozhu.controls:'+storage);}
});

it('checks an unconfirmed resume without writing and only resends explicitly after an unchanged read',async()=>{
 const paused={...task,state:'paused',version:3,canControl:true},resumed={...paused,state:'queued',version:4};
 const posts:string[]=[];let readable=false,older=false;
 api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(url.endsWith('/task/resume')){
   posts.push(String(init?.body));
   if(posts.length===1)throw Object.assign(new Error('继续回执丢失'),{status:0});
   return {item:resumed};
  }
  if(url.endsWith('/task')){
   if(!readable)throw Object.assign(new Error('任务读取暂不可用'),{status:503});
   return {item:older?{...paused,updatedAt:'2026-11-17T04:00:30Z'}:paused};
  }
  return url.endsWith('/agent-tasks')?{items:[paused],nextCursor:null}:loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View/>));
 await act(async()=>channel.resume(channel.tasks[0]));
 expect(posts).toHaveLength(1);
 expect(channel.controls.task?.canCheckResume).toBe(true);
 readable=true;older=true;
 await act(async()=>channel.checkResume(channel.tasks[0]));
 expect(posts).toHaveLength(1);
 expect(channel.controls.task?.canCheckResume).toBe(true);
 older=false;
 await act(async()=>channel.checkResume(channel.tasks[0]));
 expect(posts).toHaveLength(1);
 expect(channel.controls.task?.canCheckResume).toBeFalsy();
 expect(channel.controls.task?.error).toBe('任务尚未继续');
 await act(async()=>channel.resume(channel.tasks[0]));
 expect(posts).toHaveLength(2);
 expect(posts[1]).toBe(posts[0]);
 expect(channel.tasks[0]).toMatchObject({state:'queued',version:4});
});

it('discards a resume check and its late result after switching companies',async()=>{
 const storage='resume-company-original';
 const paused={...task,state:'paused',version:3,canControl:true},other={...task,instructions:'另一个公司的任务'};
 const pending={action:'resume' as const,requestId:'fc83baf7-a25b-44fa-92bb-640109e06223',version:paused.version};
 saveTaskControls(storage,new Map([['task',pending]]));
 const restored=readTaskControls(storage);
 const read=Promise.withResolvers<{item:unknown}>();let signal:AbortSignal|undefined;
 api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(url.endsWith('/task')){signal=init?.signal??undefined;return read.promise;}
  if(url.endsWith('/agent-tasks'))return {items:[url.includes('/workspaces/workspace/')?paused:other],nextCursor:null};
  return loaded(url);
 });
 function Scenario({workspace}:{workspace:string}){
  const original=workspace==='workspace';
  channel=useXiaozhuCowork(workspace,'account:'+workspace,true,undefined,undefined,original?restored:undefined,original?storage:undefined);
  return <div/>;
 }
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 try{
  await act(async()=>root!.render(<Scenario workspace="workspace"/>));
  const oldCheck=channel.checkResume,oldTask=channel.tasks[0];
  await act(async()=>{void oldCheck(oldTask);});
  expect(signal?.aborted).toBe(false);
  await act(async()=>root!.render(<Scenario workspace="another"/>));
  expect(signal?.aborted).toBe(true);
  await act(async()=>read.resolve({item:{...paused,state:'queued',version:4}}));
  await act(async()=>oldCheck(oldTask));
  expect(channel.tasks).toEqual([other]);
  expect(api.mock.calls.filter(([url])=>url.endsWith('/task'))).toHaveLength(1);
  expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
  expect(readTaskControls(storage).get('task')).toMatchObject(pending);
 }finally{sessionStorage.removeItem('mist.xiaozhu.controls:'+storage);}
});

it.each(['drawer update','answer readback'] as const)('keeps a report hidden after a restricted %s and delayed history',async entry=>{
 const asking={...task,conversationId:'c_answer_denial',state:'waiting_human',version:3,canControl:true,
  instructions:'原业务材料',result:'原报告正文',questions:[{id:'q1',question:'原问题请补交日期'}]};
 const restricted={...asking,version:2,contentRestricted:true,instructions:'',result:'',questions:[],canControl:false};
 const history=Promise.withResolvers<{items:typeof asking[];nextCursor:null}>();
 const entered=Promise.withResolvers<void>();
 let reload=false,posts=0;
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/task/answer')){posts++;throw Object.assign(new Error('答复回执断开'),{status:0});}
  if(url.includes('/task/answer/receipt/'))throw Object.assign(new Error('原回执当前不可见'),{status:404});
  if(url.endsWith('/task'))return {item:posts?restricted:asking};
  if(url.endsWith('/agent-tasks')){
   if(reload){entered.resolve();return history.promise;}
   return {items:[asking],nextCursor:null};
  }
  return loaded(url);
 });
 const pending=new Map<string,import('./xiaozhuControlRequests').TaskControlRequest>();
 function Scenario(){channel=useXiaozhuCowork('workspace','account:workspace',true,undefined,undefined,pending);return <div/>;}
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<Scenario/>));
 reload=true;
 await act(async()=>{void channel.reload();await entered.promise;});
 if(entry==='drawer update')await act(async()=>channel.applyTaskUpdate(restricted));
 else await act(async()=>{await channel.answer(channel.tasks[0],'q1','1 月 18 日');});
 expect(channel.tasks[0]).toMatchObject({contentRestricted:true,result:'',questions:[]});
 await act(async()=>history.resolve({items:[asking],nextCursor:null}));
 expect(channel.tasks[0]).toMatchObject({contentRestricted:true,result:'',instructions:'',questions:[]});
 expect(posts).toBe(entry==='drawer update'?0:1);
 if(entry==='answer readback')expect(pending.get('task')).toMatchObject({action:'answer',questionId:'q1',answer:'1 月 18 日'});
});

it('reads the original submitted answer after a lost receipt without sending a new answer',async()=>{
 const asking={...task,state:'waiting_human',version:2,canControl:true,questions:[{id:'q1',question:'请给出交期'}]};
 const answered={...asking,state:'queued',version:3,questions:[{...asking.questions[0],answer:'1 月 18 日',answeredAt:task.updatedAt}]};
 let sent=false,readable=false;
 let requestId='';
 api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(url.endsWith('/task/answer')){sent=true;requestId=JSON.parse(String(init?.body)).requestId;throw Object.assign(new Error('回执断开'),{status:0});}
  if(url.includes('/task/answer/receipt/')){
   expect(url).toContain('/receipt/'+requestId+'?kind=text&questionId=q1&version=2');
   if(!readable)throw Object.assign(new Error('任务暂不可读'),{status:503});
   return {item:answered,questionId:'q1'};
  }
  if(url.endsWith('/task')){
   if(sent&&!readable)throw new Error('任务暂不可读');
   return {item:sent?answered:asking};
  }
  if(url.endsWith('/agent-tasks'))return {items:[asking],nextCursor:null};
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View/>));
 await act(async()=>{await channel.answer(channel.tasks[0],'q1','1 月 18 日');});
 expect(channel.controls.task).toMatchObject({answerQuestionToCheck:'q1',error:'回答未确认，可重试'});
 const before=api.mock.calls.length;
 await act(async()=>{await channel.checkAnswer(channel.tasks[0],'q-other');});
 expect(api.mock.calls).toHaveLength(before);
 readable=true;
 await act(async()=>{await channel.checkAnswer(channel.tasks[0],'q1');});
 expect(channel.tasks[0].questions).toEqual(answered.questions);
 expect(channel.controls.task?.answerQuestionToCheck).toBeUndefined();
 expect(channel.controls.task?.error).toBeFalsy();
 expect(api.mock.calls.filter(([url])=>url.endsWith('/task/answer'))).toHaveLength(1);
});

it.each(['original','another tab'] as const)('reconnects a saved text receipt without resending the reply (%s)',async receipt=>{
 const store='reconnect-text-receipt',requestId='00000000-0000-4000-8000-000000000079';
 const answered={...task,version:3,state:'succeeded',questions:[{id:'q1',question:'请给交期',answer:'1 月 18 日',answeredAt:task.updatedAt}]};
 saveTaskControls(store,new Map([['task',{action:'answer',requestId,version:2,questionId:'q1',fingerprint:'a'.repeat(64)}]]));
 const saved=readTaskControls(store);
 let online=true,reads=0,initial:AbortSignal|undefined;
 const connectivity=vi.spyOn(navigator,'onLine','get').mockImplementation(()=>online);
 api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(url.includes('/task/answer/receipt/')){
   expect(url).toContain('/receipt/'+requestId+'?kind=text&questionId=q1&version=2');
   if(++reads===1){initial=init?.signal??undefined;return new Promise(()=>{});}
   if(receipt==='another tab')throw Object.assign(new Error('没有这次的回执'),{status:404,code:'ANSWER_RECEIPT_ABSENT'});
   return {item:answered,questionId:'q1'};
  }
  if(url.endsWith('/agent-tasks'))return {items:[answered],nextCursor:null};
  return loaded(url);
 });
 function Scenario(){channel=useXiaozhuCowork('workspace','account:workspace',true,undefined,undefined,saved,store);return <div/>;}
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 try{
  await act(async()=>root!.render(<Scenario/>));
  expect(reads).toBe(1);
  online=false;
  await act(async()=>window.dispatchEvent(new Event('offline')));
  expect(initial?.aborted).toBe(true);
  expect(readTaskControls(store).get('task')?.requestId).toBe(requestId);
  online=true;
  await act(async()=>window.dispatchEvent(new Event('online')));
  expect(reads).toBe(2);
  expect(readTaskControls(store).has('task')).toBe(false);
  expect(channel.controls.task?.answerReceiptRecovered).toBe(receipt==='original'?'text':undefined);
  expect(channel.tasks[0].questions).toEqual(answered.questions);
  expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
 }finally{connectivity.mockRestore();saveTaskControls(store,new Map());}
});

it('keeps the original text receipt when a cached answer loses access, then verifies it after access returns',async()=>{
 const store='receipt-denial-then-return',requestId='00000000-0000-4000-8000-000000000080';
 const answered={...task,conversationId:'c_receipt_return',version:3,state:'succeeded',
  questions:[{id:'q1',question:'原问题',answer:'原答复',answeredAt:task.updatedAt}]};
 const restricted={...answered,version:2,contentRestricted:true,instructions:'',result:'',questions:[]};
 saveTaskControls(store,new Map([['task',{action:'answer',requestId,version:2,questionId:'q1',fingerprint:'b'.repeat(64)}]]));
 const saved=readTaskControls(store);
 let revoked=true,reads=0,detailReads=0;
 api.mockImplementation(async(url:string)=>{
  if(url.includes('/task/answer/receipt/')){
   reads++;
   if(revoked)throw Object.assign(new Error('无法取得原回执'),{status:404,code:'RECEIPT_NOT_FOUND'});
   return {item:answered,questionId:'q1'};
  }
  if(url.endsWith('/agent-tasks/task')){detailReads++;return {item:revoked?restricted:answered};}
  if(url.includes('/personal-agent/task-access?'))return {restrictedIds:[]};
  if(url.endsWith('/agent-tasks'))return {items:[answered],nextCursor:null};
  return loaded(url);
 });
 function Scenario(){channel=useXiaozhuCowork('workspace','account:workspace',true,answered.conversationId,undefined,saved,store);return <div/>;}
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 try {
  await act(async()=>root!.render(<Scenario/>));
  expect(reads).toBe(1);
  expect(detailReads).toBe(1);
  expect(readTaskControls(store).get('task')?.requestId).toBe(requestId);
  expect(channel.tasks[0]).toMatchObject({contentRestricted:true,result:'',questions:[]});
  expect(channel.controls.task?.answerReceiptPending).toBeFalsy();
  revoked=false;
  await act(async()=>window.dispatchEvent(new Event('focus')));
  expect(reads).toBe(2);
  expect(channel.tasks[0].questions).toEqual(answered.questions);
  expect(channel.controls.task?.answerReceiptRecovered).toBe('text');
  expect(readTaskControls(store).has('task')).toBe(false);
  expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
 } finally {saveTaskControls(store,new Map());}
});

it.each([false,true])('refreshes task progress without confirming an uncertain original receipt (newer update=%s)',async newerUpdate=>{
 const store='receipt-task-progress',requestId='00000000-0000-4000-8000-000000000081';
 const answered={...task,version:3,state:'paused' as const,
  questions:[{id:'q1',question:'原问题',answer:'原答复',answeredAt:task.updatedAt}]};
 const completed={...answered,version:4,state:'succeeded' as const,result:'刚完成的报告'};
 const newer={...completed,version:5,result:'最新报告'};
 saveTaskControls(store,new Map([['task',{action:'answer',requestId,version:2,questionId:'q1',fingerprint:'c'.repeat(64)}]]));
 const saved=readTaskControls(store);
 let finishDetail:(response:unknown)=>void=()=>{};
 api.mockImplementation(async(url:string)=>{
  if(url.includes('/task/answer/receipt/'))throw Object.assign(new Error('无法取得原回执'),{status:404,code:'RECEIPT_NOT_FOUND'});
  if(url.endsWith('/agent-tasks/task'))return new Promise(resolve=>{finishDetail=resolve;});
  if(url.endsWith('/agent-tasks'))return {items:[answered],nextCursor:null};
  return loaded(url);
 });
 function Scenario(){channel=useXiaozhuCowork('workspace','account:workspace',true,undefined,undefined,saved,store);return <div/>;}
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 try{
  await act(async()=>root!.render(<Scenario/>));
  expect(api.mock.calls.filter(([url])=>url.endsWith('/agent-tasks/task'))).toHaveLength(1);
  await act(async()=>{
   if(newerUpdate)channel.applyTaskUpdate(newer);
   finishDetail({item:completed});
  });
  const expected=newerUpdate?newer:completed;
  expect(channel.tasks[0]).toMatchObject({version:expected.version,state:'succeeded',result:expected.result});
  expect(channel.controls.task?.answerReceiptRecovered).toBeUndefined();
  expect(readTaskControls(store).get('task')?.requestId).toBe(requestId);
  expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
 }finally{saveTaskControls(store,new Map());}
});

it.each([false,true])('does not confirm another tab’s identical answer as the original receipt (attachment=%s)',async attached=>{
 const asking={...task,state:'waiting_human',version:2,canControl:true,questions:[{id:'q1',question:'请给出交期'}]};
 const answered={...asking,state:'queued',version:3,questions:[{...asking.questions[0],answer:'1 月 18 日',answeredAt:task.updatedAt,
  ...(attached?{attachmentIds:['different-file']}:{} )}]};
 let posts=0;
 const update=vi.fn();window.addEventListener('bambook:agent-task-update',update);
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/task/answer')){posts++;throw Object.assign(new Error('无响应'),{status:0});}
  if(url.includes('/task/answer/receipt/'))throw Object.assign(new Error('未找到原回执'),{status:404,code:'ANSWER_RECEIPT_ABSENT'});
  if(url.endsWith('/task'))return {item:posts?answered:asking};
  if(url.endsWith('/agent-tasks'))return {items:[asking],nextCursor:null};
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 try{
  await act(async()=>root!.render(<View/>));
  await act(async()=>{await channel.answer(channel.tasks[0],'q1','1 月 18 日');});
  expect(channel.tasks[0].questions).toEqual(answered.questions);
  expect(update).not.toHaveBeenCalled();
  expect(posts).toBe(1);
 }finally{window.removeEventListener('bambook:agent-task-update',update);}
});

it.each([true,false])('checks the exact uploaded answer receipt after a lost response (%s)',async committed=>{
 const original={...task,id:'task',conversationId:'c_attachment_answer',state:'waiting_human',version:2,canControl:true,
  questions:[{id:'q1',question:'请补充原件。'}]};
 const supplied={id:'file-supplement',name:'quote.txt',mimeType:'text/plain',size:3};
 const other={...supplied,id:'file-other'};
 const answered={...original,state:'succeeded',version:3,attachments:[committed?supplied:other],
  questions:[{id:'q1',question:'请补充原件。',answer:'附件见本轮。',answeredAt:'2026-11-17T04:02:00Z'}]};
 let submitted='';
 const file=new File(['abc'],'quote.txt',{type:'text/plain'});
 Object.defineProperty(file,'arrayBuffer',{value:async()=>new TextEncoder().encode('abc').buffer});
 const notified=vi.fn();
 window.addEventListener('bambook:agent-task-update',notified);
 vi.stubGlobal('crypto',webcrypto);
 try{
  api.mockImplementation(async(url:string,init?:RequestInit)=>{
   if(url.endsWith('/agent-tasks'))return {items:[original],nextCursor:null};
   if(url.endsWith('/answer')&&init?.method==='POST'){
    expect(init.body).toBeInstanceOf(FormData);
    const form=init.body as FormData;
    expect((form.get('attachments') as File).name).toBe(supplied.name);
    const payload=JSON.parse(String(form.get('answer')));
    expect(payload).toMatchObject({questionId:'q1',answer:'附件见本轮。'});
    submitted=payload.requestId;
    throw Object.assign(new Error('连接中断'),{status:0});
   }
   if(url.includes('/answer/receipt/')){
    expect(url.endsWith(submitted+'?kind=attachment')).toBe(true);
    if(!committed)throw Object.assign(new Error('无原始回执'),{status:404,code:'ANSWER_RECEIPT_ABSENT'});
    return {item:answered,attachmentIds:[supplied.id]};
   }
   if(url.endsWith('/agent-tasks/task'))return {item:submitted?answered:original};
   if(url.includes('/personal-agent/task-access?'))return {restrictedIds:[]};
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View conversationId={original.conversationId}/>));
  await act(async()=>{await channel.answer(channel.tasks[0], 'q1','附件见本轮。',[file]);});
  expect(api.mock.calls.filter(([url])=>url.includes('/answer/receipt/'))).toHaveLength(committed?1:2);
  expect(api.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);
  expect(channel.tasks[0].attachments).toEqual([committed?supplied:other]);
  expect(notified).toHaveBeenCalledTimes(committed?1:0);
 }finally{
  window.removeEventListener('bambook:agent-task-update',notified);
  vi.unstubAllGlobals();
 }
});

it('keeps a first attachment validation error visible without saving or checking an answer receipt',async()=>{
 const waiting={...task,state:'waiting_human',version:2,canControl:true,questions:[{id:'q1',question:'请补交文件。'}]};
 const storage='attachment-validation',message='图片「broken.png」无法读取或尺寸过大';
 const file=new File(['bad'],'broken.png',{type:'image/png'});
 Object.defineProperty(file,'arrayBuffer',{value:async()=>new TextEncoder().encode('bad').buffer});
 const requests:string[]=[];
 function Answer(){channel=useXiaozhuCowork('workspace','answer-scope',true,undefined,undefined,undefined,storage);return null;}
 vi.stubGlobal('crypto',webcrypto);
 try{
  api.mockImplementation(async(url:string,init?:RequestInit)=>{
   if(url.endsWith('/agent-tasks'))return {items:[waiting],nextCursor:null};
   if(url.endsWith('/answer')&&init?.method==='POST'){
    const {requestId}=JSON.parse(String((init.body as FormData).get('answer')));
    requests.push(requestId);
    throw Object.assign(new Error(message),{status:400,code:'INVALID_UPLOAD'});
   }
   if(url.includes('/answer/receipt/'))throw Object.assign(new Error('没有回执'),{status:404});
   if(url.endsWith('/agent-tasks/task'))return {item:waiting};
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<Answer/>));
  api.mockClear();
  for(let retry=0;retry<2;retry++){
   await act(async()=>{await channel.answer(channel.tasks[0],'q1','附件见本轮。',[file]);});
   expect(channel.controls.task).toMatchObject({busy:false,error:message});
   expect(channel.controls.task.answerQuestionToCheck).toBeUndefined();
   expect(readTaskControls(storage).has('task')).toBe(false);
  }
  expect(requests).toHaveLength(2);
  expect(requests[0]).not.toBe(requests[1]);
  expect(api.mock.calls.filter(([url])=>url.includes('/answer/receipt/'))).toHaveLength(0);
  expect(api.mock.calls.filter(([url])=>url.endsWith('/agent-tasks/task'))).toHaveLength(0);
 }finally{vi.unstubAllGlobals();}
});

it.each([0,400,409])('keeps an uncertain upload request for a byte-identical retry that returns %i',async status=>{
 const waiting={...task,state:'waiting_human',version:2,canControl:true,questions:[{id:'q1',question:'请补交文件。'}]};
 const requests:string[]=[], receiptReads:string[]=[];
 const attachment=(bytes:string)=>{
  const file=new File([bytes],'quote.txt',{type:'text/plain'});
  Object.defineProperty(file,'arrayBuffer',{value:async()=>new TextEncoder().encode(bytes).buffer});
  return file;
 };
 vi.stubGlobal('crypto',webcrypto);
 try{
  api.mockImplementation(async(url:string,init?:RequestInit)=>{
   if(url.endsWith('/agent-tasks'))return {items:[waiting],nextCursor:null};
   if(url.endsWith('/answer')&&init?.method==='POST'){
    requests.push(JSON.parse(String((init.body as FormData).get('answer'))).requestId);
    if(requests.length===2&&status||requests.length===3&&status===400)
     throw Object.assign(new Error('本次请求被拒绝'),{status,code:status===400?'INVALID_UPLOAD':'CONFLICT'});
    throw Object.assign(new Error('连接中断'),{status:0});
   }
   if(url.includes('/answer/receipt/')){
    receiptReads.push(url.split('?')[0].split('/').at(-1)!);
    throw Object.assign(new Error('没有回执'),{status:404});
   }
   if(url.endsWith('/agent-tasks/task'))return {item:waiting};
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View/>));
  for(const content of ['abc','abc','abd'])
   await act(async()=>{await channel.answer(channel.tasks[0],'q1','',[attachment(content)]);});
  expect(requests).toHaveLength(3);
  expect(requests[0]).toBe(requests[1]);
  expect(requests[2]).not.toBe(requests[0]);
  if(status===400){
   expect(receiptReads).toEqual(requests.slice(0,2));
   await act(async()=>{await channel.answer(channel.tasks[0],'q1','',[attachment('abc')]);});
   expect(requests[3]).toBe(requests[0]);
   expect(receiptReads.at(-1)).toBe(requests[0]);
  }else expect(receiptReads).toEqual(requests);
 }finally{vi.unstubAllGlobals();}
});

it.each([[false,503],[true,503],[false,404]] as const)(
 'finds the same uploaded answer when status comes first %s and the first receipt returns %s',async(statusFirst,firstStatus)=>{
 const original={...task,state:'waiting_human',version:2,canControl:true,questions:[{id:'q1',question:'请补交原件。'}]};
 const file=new File(['abc'],'quote.txt',{type:'text/plain'});
 Object.defineProperty(file,'arrayBuffer',{value:async()=>new TextEncoder().encode('abc').buffer});
 const attachment={id:'original-answer-file',name:file.name,mimeType:file.type,size:file.size};
 const completed={...original,state:'succeeded',version:3,canControl:false,attachments:[attachment],questions:[
  {...original.questions[0],answer:'补充原件',answeredAt:task.updatedAt,attachmentIds:[attachment.id]},
 ]};
 let postId='',receiptReads=0,rejectPost:(error:unknown)=>void=()=>{};
 vi.stubGlobal('crypto',webcrypto);
 try{
  api.mockImplementation(async(url:string,init?:RequestInit)=>{
   if(url.endsWith('/agent-tasks'))return {items:[original],nextCursor:null};
   if(url.endsWith('/answer')&&init?.method==='POST'){
    postId=JSON.parse(String((init.body as FormData).get('answer'))).requestId;
    return new Promise((_,reject)=>{rejectPost=reject;});
   }
   if(url.includes('/answer/receipt/')){
    expect(url.endsWith(postId+'?kind=attachment')).toBe(true);
    if(++receiptReads===1)throw Object.assign(new Error('暂时无法核对'),{status:firstStatus});
    return {item:completed,attachmentIds:[attachment.id]};
   }
   if(url.endsWith('/agent-tasks/task'))return {item:firstStatus===404&&receiptReads>0?completed:original};
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View/>));
  let submitted:Promise<void>|undefined;
  await act(async()=>{submitted=channel.answer(channel.tasks[0],'q1','补充原件',[file]);});
  await vi.waitFor(()=>expect(postId).not.toBe(''));
  if(statusFirst)await act(async()=>channel.applyTaskUpdate(completed as any));
  expect(receiptReads).toBe(0);
  await act(async()=>{rejectPost(new Error('连接中断'));await submitted;});
  if(!statusFirst&&firstStatus!==404)await act(async()=>channel.applyTaskUpdate(completed as any));
  expect(receiptReads).toBe(2);
  expect(channel.controls.task?.answerReceiptRecovered).toBe('attachment');
  expect(channel.tasks[0].attachments).toEqual([attachment]);
  expect(api.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);
 }finally{vi.unstubAllGlobals();}
});

it.each([true,false])('recovers a settled uploaded answer by its saved request after reload (%s)',async committed=>{
 const store='restored-attached-answer',requestId='00000000-0000-4000-8000-000000000052';
 saveTaskControls(store,new Map([['task',{action:'answer',questionId:'q1',version:2,requestId,
  fingerprint:'abc123'.padEnd(64,'0'),hasAttachments:true}]]));
 const saved=readTaskControls(store);
 const attachment={id:committed?'mine':'theirs',name:'quote.txt',mimeType:'text/plain',size:3};
 const latest={...task,version:3,canControl:false,attachments:[attachment],questions:[
  {id:'q1',question:'请补交原件。',answer:'附件见本轮。',answeredAt:'2026-11-17T04:02:00Z',attachmentIds:[attachment.id]},
 ]};
 function Restored(){
  channel=useXiaozhuCowork('workspace','account:workspace',true,undefined,undefined,saved,store);
  return <div/>;
 }
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/agent-tasks'))return {items:[latest],nextCursor:null};
  if(url.includes('/answer/receipt/')){
   expect(url.endsWith(requestId+'?kind=attachment')).toBe(true);
   if(!committed)throw Object.assign(new Error('没有原始回执'),{status:404,code:'ANSWER_RECEIPT_ABSENT'});
   return {item:latest,attachmentIds:[attachment.id]};
  }
  return loaded(url);
 });
 try{
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<Restored/>));
  expect(api.mock.calls.filter(([url])=>url.includes('/answer/receipt/'))).toHaveLength(1);
  expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
  expect(readTaskControls(store).size).toBe(0);
  expect(!!channel.controls.task?.answerReceiptRecovered).toBe(committed);
  expect(channel.tasks[0].attachments).toEqual([attachment]);
 }finally{saveTaskControls(store,new Map());}
});

it.each(['reconnect','denied'])('fences an in-flight restored attachment receipt on %s',async(mode)=>{
 const store='interrupted-attachment-answer',requestId='00000000-0000-4000-8000-000000000053';
 saveTaskControls(store,new Map([['task',{action:'answer',questionId:'q1',version:2,requestId,fingerprint:'abc123'.padEnd(64,'0'),hasAttachments:true}]]));
 const saved=readTaskControls(store);
 const attachment={id:'own-attachment',name:'quote.txt',mimeType:'text/plain',size:3};
 const latest={...task,version:3,canControl:false,attachments:[attachment],questions:[
  {id:'q1',question:'请补交原件。',answer:'已附原件。',answeredAt:task.updatedAt,attachmentIds:[attachment.id]},
 ]};
 const reads:{signal:AbortSignal;resolve:(value:unknown)=>void}[]=[];
 let online=true,denied=false;
 const network=vi.spyOn(navigator,'onLine','get').mockImplementation(()=>online);
 function Restored(){channel=useXiaozhuCowork('workspace','account:workspace',true,undefined,undefined,saved,store);return <div/>;}
 try{
  api.mockImplementation(async(url:string,init?:RequestInit)=>{
   if(url.endsWith('/agent-tasks')){
    if(denied)throw Object.assign(new Error('权限不足'),{status:403});
    return {items:[latest],nextCursor:null};
   }
   if(url.includes('/answer/receipt/')){
    expect(url.endsWith(requestId+'?kind=attachment')).toBe(true);
    return new Promise(resolve=>reads.push({signal:init!.signal!,resolve}));
   }
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<Restored/>));
  expect(reads).toHaveLength(1);
  if(mode==='reconnect'){
   await act(async()=>{
    online=false;window.dispatchEvent(new Event('offline'));
    online=true;window.dispatchEvent(new Event('online'));window.dispatchEvent(new Event('online'));
   });
   expect(reads[0].signal.aborted).toBe(true);
   expect(reads).toHaveLength(2);
   await act(async()=>reads[1].resolve({item:latest,attachmentIds:[attachment.id]}));
   expect(channel.controls.task?.answerReceiptRecovered).toBe('attachment');
   expect(readTaskControls(store).size).toBe(0);
  }else{
   denied=true;
   await act(async()=>channel.reload());
   expect(reads[0].signal.aborted).toBe(true);
   expect(reads).toHaveLength(1);
   expect(channel.tasks).toEqual([]);
   expect(readTaskControls(store).size).toBe(1);
  }
  await act(async()=>reads[0].resolve({item:{...latest,version:4,result:'迟到的回执'},attachmentIds:[attachment.id]}));
  expect(channel.tasks.some(item=>item.result==='迟到的回执')).toBe(false);
  expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
 }finally{network.mockRestore();saveTaskControls(store,new Map());}
});

it.each([true,false])('bounds retries for a transient attachment receipt (%s)',async(restores)=>{
 const store='transient-upload',requestId='00000000-0000-4000-8000-000000000072';
 saveTaskControls(store,new Map([['task',{action:'answer',questionId:'q1',version:2,requestId,fingerprint:'a'.repeat(64),hasAttachments:true}]]));
 const saved=readTaskControls(store),attachment={id:'file',name:'scan.pdf',mimeType:'application/pdf',size:3};
 const latest={...task,version:3,attachments:[attachment],questions:[{id:'q1',answer:'原件',answeredAt:task.updatedAt,attachmentIds:[attachment.id]}]};
 let calls=0,manualAvailable=false;
 vi.useFakeTimers();
 function Page(){channel=useXiaozhuCowork('workspace','account:workspace',true,undefined,undefined,saved,store);return <div/>;}
 try{
  api.mockImplementation(async(url:string)=>{
   if(url.endsWith('/agent-tasks'))return {items:[latest],nextCursor:null};
   if(url.includes('/answer/receipt/')){
    expect(url.endsWith(requestId+'?kind=attachment')).toBe(true);
    if(++calls<2||!restores&&!manualAvailable)throw Object.assign(new Error('回执暂时不可用'),{status:503});
    return {item:latest,attachmentIds:[attachment.id]};
   }
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<Page/>));
  expect(calls).toBe(1);
  await act(async()=>vi.advanceTimersByTimeAsync(1999));
  expect(calls).toBe(1);
  await act(async()=>vi.advanceTimersByTimeAsync(1));
  expect(calls).toBe(2);
  await act(async()=>vi.advanceTimersByTimeAsync(30_000));
  expect(calls).toBe(restores?2:3);
  expect(!!channel.controls.task?.answerReceiptRecovered).toBe(restores);
  expect(readTaskControls(store).size).toBe(restores?0:1);
  if(!restores){
   expect(channel.controls.task?.answerReceiptPending).toBe('attachment');
   manualAvailable=true;
   await act(async()=>{channel.checkAnswerReceipt(task.id);channel.checkAnswerReceipt(task.id);});
   expect(calls).toBe(4);
   expect(channel.controls.task?.answerReceiptRecovered).toBe('attachment');
   expect(readTaskControls(store).size).toBe(0);
  }
  expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
 }finally{vi.useRealTimers();saveTaskControls(store,new Map());}
});

it('hides a previous receipt action once task access changes while retaining its pending request',async()=>{
 const store='old-receipt-action',requestId='00000000-0000-4000-8000-000000000074';
 saveTaskControls(store,new Map([['task',{action:'answer',questionId:'q1',version:2,requestId,fingerprint:'a'.repeat(64),hasAttachments:true}]]));
 const saved=readTaskControls(store);
 const latest={...task,version:3,questions:[{id:'q1',answer:'原件',answeredAt:task.updatedAt}]};
 let reads=0;
 vi.useFakeTimers();
 function Page(){channel=useXiaozhuCowork('workspace','account:workspace',true,undefined,undefined,saved,store);return <div/>;}
 try{
  api.mockImplementation(async(url:string)=>{
   if(url.endsWith('/agent-tasks'))return {items:[latest],nextCursor:null};
   if(url.includes('/answer/receipt/')){reads++;throw Object.assign(new Error('暂不可用'),{status:503});}
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<Page/>));
  await act(async()=>vi.advanceTimersByTimeAsync(8000));
  expect(channel.controls.task?.answerReceiptPending).toBe('attachment');
  await act(async()=>channel.applyTaskUpdate({...latest,version:4,contentRestricted:true} as any));
  expect(readTaskControls(store).get('task')?.requestId).toBe(requestId);
  await act(async()=>channel.applyTaskUpdate({...latest,version:5} as any));
  expect(channel.controls.task?.answerReceiptPending).toBeFalsy();
  expect(reads).toBe(3);
 }finally{vi.useRealTimers();saveTaskControls(store,new Map());}
});

it('cancels a scheduled receipt retry after a permission denial',async()=>{
 const store='denied-receipt-timer',requestId='00000000-0000-4000-8000-000000000073';
 saveTaskControls(store,new Map([['task',{action:'answer',questionId:'q1',version:2,requestId,fingerprint:'a'.repeat(64),hasAttachments:true}]]));
 const saved=readTaskControls(store);
 const latest={...task,version:3,questions:[{id:'q1',answer:'原件',answeredAt:task.updatedAt}]};
 let denied=false,reads=0;
 vi.useFakeTimers();
 function Page(){channel=useXiaozhuCowork('workspace','account:workspace',true,undefined,undefined,saved,store);return <div/>;}
 try{
  api.mockImplementation(async(url:string)=>{
   if(url.endsWith('/agent-tasks')){
    if(denied)throw Object.assign(new Error('权限不足'),{status:403});
    return {items:[latest],nextCursor:null};
   }
   if(url.includes('/answer/receipt/')){reads++;throw Object.assign(new Error('回执暂时不可用'),{status:503});}
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<Page/>));
  expect(reads).toBe(1);
  denied=true;
  await act(async()=>channel.reload());
  await act(async()=>vi.advanceTimersByTimeAsync(30_000));
  expect(reads).toBe(1);
  expect(channel.tasks).toEqual([]);
  expect(readTaskControls(store).size).toBe(1);
 }finally{vi.useRealTimers();saveTaskControls(store,new Map());}
});

it('keeps the exact answer request after a fresh page without storing the answer',async()=>{
 const storageScope='["test-operator","workspace"]';
 const asking={...task,state:'waiting_human',version:2,canControl:true,questions:[{id:'q1',question:'请给交期'}]};
 const answer='只在本轮提交的模拟答复';
 const resolved={...asking,state:'queued',version:3,questions:[{...asking.questions[0],answer,answeredAt:task.updatedAt}]};
 const posted:unknown[]=[];
 function DurableView({session}:{session:string}){
  const saved=React.useMemo(()=>readTaskControls(storageScope),[session]);
  channel=useXiaozhuCowork('workspace',session,true,undefined,undefined,saved,storageScope);
  return <div/>;
 }
 vi.stubGlobal('crypto',webcrypto);
 try{
  api.mockImplementation(async(url:string,init?:RequestInit)=>{
   if(url.endsWith('/task/answer')){
    posted.push(JSON.parse(String(init?.body)));
    if(posted.length===1)throw Object.assign(new Error('回执断开'),{status:0});
    return {item:resolved};
   }
   if(url.endsWith('/task'))return {item:asking};
   if(url.endsWith('/agent-tasks'))return {items:[asking],nextCursor:null};
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<DurableView key="first" session="first"/>));
  await act(async()=>{await channel.answer(channel.tasks[0],'q1',answer);});
  expect(readTaskControls(storageScope).get('task')).toMatchObject({action:'answer',questionId:'q1',fingerprint:expect.stringMatching(/^[a-f0-9]{64}$/)});
  expect(sessionStorage.getItem('mist.xiaozhu.controls:'+storageScope)).not.toContain(answer);
  expect(readTaskControls('["another-operator","workspace"]').size).toBe(0);
  await act(async()=>root!.render(<DurableView key="second" session="second"/>));
  expect(channel.controls.task?.answerQuestionToCheck).toBe('q1');
  await act(async()=>{await channel.answer(channel.tasks[0],'q1',answer);});
  expect(posted).toHaveLength(2);
  expect(posted[1]).toEqual(posted[0]);
  expect(readTaskControls(storageScope).size).toBe(0);
 }finally{
  sessionStorage.removeItem('mist.xiaozhu.controls:'+storageScope);
  vi.unstubAllGlobals();
 }
});

it('does not keep an unconfirmed answer warning on a newer task question',async()=>{
 const asking={...task,state:'waiting_human',version:2,canControl:true,questions:[{id:'q1',question:'请给出交期'}]};
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/task/answer'))throw Object.assign(new Error('连接断开'),{status:0});
  if(url.endsWith('/task'))return {item:asking};
  if(url.endsWith('/agent-tasks'))return {items:[asking],nextCursor:null};
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View/>));
 await act(async()=>{await channel.answer(channel.tasks[0],'q1','1 月 18 日');});
 expect(channel.controls.task.error).toBe('回答未确认，可重试');
 await act(async()=>channel.track({...asking,version:3,questions:[{id:'q2',question:'请给出出运港'}]} as any));
 expect(channel.controls.task?.error).toBeFalsy();
});

it('retries an unconfirmed answer with the same operation ID and keeps the rest of the channel usable',async()=>{
 const asking={...task,state:'waiting_human',version:2,questions:[{id:'q1',question:'请给出交期'}]};
 const resumed={...asking,state:'queued',version:3,questions:[{...asking.questions[0],answer:'1 月 18 日',answeredAt:task.updatedAt}]};
 const sent:unknown[]=[];
 api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(url.endsWith('/task/answer')){
   sent.push(JSON.parse(String(init?.body)));
   if(sent.length===1)throw Object.assign(new Error('连接断开'),{status:0});
   return {item:resumed};
  }
  if(url.endsWith('/task'))return {item:sent.length>1?resumed:asking};
  if(url.endsWith('/agent-tasks'))return {items:[asking],nextCursor:null};
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View/>));
 await act(async()=>{await channel.answer(channel.tasks[0],'q1','1 月 18 日');});
 expect(channel.tasks[0].state).toBe('waiting_human');
 expect(channel.controls.task.error).toBe('回答未确认，可重试');
 expect(channel.error).toBe('');
 await act(async()=>{await channel.answer(channel.tasks[0],'q1','1 月 18 日');});
 expect(sent).toHaveLength(2);
 expect(sent[1]).toEqual(sent[0]);
 expect(channel.tasks[0].questions?.[0]?.answer).toBe('1 月 18 日');
 expect(channel.controls.task.error).toBe('');
});
it.each([200,503,404,403])('checks a reference-only retry before another submission after a %i receipt response',async status=>{
 const conversationId='c_referenced_original',scope='account:referenced-receipt:'+status;
 const references=[{taskId:'a223e138-6f39-4408-b66d-a80995c4eda5',fileId:'1ec24fad-9dbc-40d6-8b87-4ff29627c50a',preserveScope:true as const}];
 const recovered={...task,id:'recovered',conversationId,version:2,result:'原报告已找回'};
 const posts:string[]=[],receipts:string[]=[];
 api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(init?.method==='POST'&&url.endsWith('/personal-agent/tasks')){
   posts.push(String(init.body));
   if(posts.length===1)throw Object.assign(new Error('回执未送达'),{status:0});
   return {item:recovered};
  }
  if(url.includes('/personal-agent/tasks/receipt/')){
   receipts.push(url.split('/').at(-1)!);
   expect(init?.cache).toBe('no-store');
   if(status!==200)throw Object.assign(new Error('暂时无法核对'),{status});
   return {item:recovered};
  }
  return loaded(url);
 });
 function Scenario(){channel=useXiaozhuCowork('workspace',scope,true,conversationId);return <div/>;}
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 const send=()=>channel.send('续读原 PDF 指定页。',[],conversationId,[],[],references);
 try{
  await act(async()=>root!.render(<Scenario/>));
  await act(async()=>{expect(await send()).toBeNull();});
  expect(posts).toHaveLength(1);
  expect(receipts).toHaveLength(0);
  expect(channel.hasPendingSubmission).toBe(true);
  const original=JSON.parse(posts[0]);
  expect(original).toMatchObject({attachmentRefs:references,conversationId});
  await act(async()=>{await send();});
  expect(receipts).toEqual([original.requestId]);
  expect(posts).toHaveLength(status===404?2:1);
  if(status===404)expect(posts[1]).toBe(posts[0]);
  expect(channel.hasPendingSubmission).toBe(status===503||status===403);
  expect(channel.tasks.filter(item=>item.id==='recovered')).toHaveLength(status===200||status===404?1:0);
 }finally{sessionStorage.removeItem('mist.xiaozhu.submissions:'+scope);}
});

it('keeps an original task recovered while an older task-list request is pending',async()=>{
 const conversationId='c_recovered_during_list';
 const recovered={...task,id:'recovered',conversationId,version:2,result:'原报告已找回'};
 let requestId='',holdList=false,omitOld=false,releaseList:((value:unknown)=>void)|undefined;
 api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(init?.method==='POST'&&url.endsWith('/personal-agent/tasks')){
   requestId=JSON.parse(String(init.body)).requestId;
   throw new Error('回执连接断开');
  }
  if(url.includes('/personal-agent/tasks/receipt/')){
   expect(url.endsWith(requestId)).toBe(true);
   return {item:recovered};
  }
  if(url.endsWith('/agent-tasks')){
   if(holdList)return new Promise(resolve=>{releaseList=resolve;});
   return {items:omitOld?[]:[task],nextCursor:null};
  }
  if(url.includes('/personal-agent/task-access?'))return {restrictedIds:[]};
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View conversationId={conversationId}/>));
 await act(async()=>{await channel.send('核对原问题',[],conversationId);});
 expect(channel.hasPendingSubmission).toBe(true);
 holdList=true;
 let loading:Promise<void>|undefined;
 await act(async()=>{loading=channel.reload();});
 expect(releaseList).toBeTypeOf('function');
 await act(async()=>window.dispatchEvent(new Event('online')));
 expect(channel.tasks.map(item=>item.id)).toContain(recovered.id);
 await act(async()=>{releaseList?.({items:[],nextCursor:null});await loading;});
 expect(channel.tasks.map(item=>item.id)).toEqual([recovered.id]);
 expect(channel.hasPendingSubmission).toBe(false);
 expect(api.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);
 holdList=false;omitOld=true;
 await act(async()=>channel.reload());
 expect(channel.tasks).toEqual([]);
});

it('retains the known task channel and history after a failed refresh, blocks a new task, and recovers on a read retry',async()=>{
 api.mockImplementation(loaded);host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(<View/>));expect(channel.available).toBe(true);expect(channel.tasks.map(t=>t.id)).toEqual(['task']);
 api.mockRejectedValue(new Error('任务读取失败'));await act(async()=>channel.reload());expect(channel.available).toBe(true);expect(channel.tasks.map(t=>t.id)).toEqual(['task']);expect(channel.error).toBe('任务读取失败');await act(async()=>{expect(await channel.send('不应创建任务')).toBeNull()});expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
 api.mockImplementation(loaded);await act(async()=>channel.reload());expect(channel.error).toBe('');expect(channel.loading).toBe(false);expect(channel.tasks.map(t=>t.id)).toEqual(['task']);expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
});

it('waits for connectivity before requesting the first task list when opened offline',async()=>{
 let connected=false;
 const online=vi.spyOn(navigator,'onLine','get').mockImplementation(()=>connected);
 try{
  api.mockImplementation(loaded);
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View/>));
  expect(channel.error).toBe('网络连接已断开');
  expect(api).not.toHaveBeenCalled();
  connected=true;
  await act(async()=>window.dispatchEvent(new Event('online')));
  expect(api.mock.calls.filter(([url])=>url.endsWith('/agent-tasks'))).toHaveLength(1);
  expect(channel.tasks.map(item=>item.id)).toEqual([task.id]);
  expect(channel.error).toBe('');
 }finally{online.mockRestore();}
});

it.each([503,403])('retries a failed initial history read on reconnect only for a transient status (%s)',async(status)=>{
 let restored=false;
 const reads=()=>api.mock.calls.filter(([url])=>url.endsWith('/agent-tasks')).length;
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/agent-tasks')&&!restored)throw Object.assign(new Error('对话读取失败'),{status});
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View/>));
 expect(channel.error).toBe('对话读取失败');
 expect(reads()).toBe(1);
 restored=true;
 await act(async()=>{
  window.dispatchEvent(new Event('online'));
  window.dispatchEvent(new Event('online'));
 });
 expect(reads()).toBe(status===503?2:1);
 expect(channel.tasks.map(item=>item.id)).toEqual(status===503?[task.id]:[]);
 expect(channel.error).toBe(status===503?'':'对话读取失败');
 expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
});

it('checks a stored receipt once even when duplicate online events arrive during history recovery',async()=>{
 const scope='account:workspace';
 savePendingSubmissions(scope,new Map([['receipt',{requestId:'01234567-0123-4567-89ab-0123456789ab',instructions:'待核对',locale:'zh-CN',draftKey:'draft',hasAttachments:false}]]));
 let restore=false,listDone:(value:unknown)=>void=()=>{};
 const receiptReads=()=>api.mock.calls.filter(([url])=>url.includes('/tasks/receipt/')).length;
 try{
  api.mockImplementation(async(url:string)=>{
   if(url.includes('/tasks/receipt/'))throw Object.assign(new Error('暂未找回回执'),{status:404});
   if(url.endsWith('/agent-tasks')){
    if(!restore)throw Object.assign(new Error('暂时读取失败'),{status:503});
    return new Promise(resolve=>{listDone=resolve;});
   }
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View/>));
  restore=true;
  await act(async()=>{
   window.dispatchEvent(new Event('online'));
   window.dispatchEvent(new Event('online'));
  });
  expect(receiptReads()).toBe(0);
  await act(async()=>listDone({items:[task],nextCursor:null}));
  expect(receiptReads()).toBe(1);
  expect(channel.hasPendingSubmission).toBe(true);
 } finally{savePendingSubmissions(scope,new Map());}
});

it('does not consume a restored receipt when the capability read denies access on reconnect',async()=>{
 const scope='account:workspace',conversationId='c_denied_capability';
 savePendingSubmissions(scope,new Map([['receipt',{requestId:'01234567-0123-4567-89ab-0123456789ab',instructions:'待核对',locale:'zh-CN',draftKey:'draft',conversationId,hasAttachments:false}]]));
 let restored=false;
 try{
  api.mockImplementation(async(url:string)=>{
   if(url.endsWith('/agent-tasks')&&!restored)throw Object.assign(new Error('暂时读取失败'),{status:503});
   if(url.endsWith('/agent-task-capabilities')&&restored)throw Object.assign(new Error('权限不足'),{status:403});
   if(url.includes('/tasks/receipt/'))return {item:{...task,id:'receipt-task',conversationId}};
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View conversationId={conversationId}/>));
  restored=true;
  await act(async()=>window.dispatchEvent(new Event('online')));
  expect(channel.error).toBe('权限不足');
  expect(channel.hasPendingSubmission).toBe(true);
  expect(channel.recoveredSubmissions).toEqual([]);
  expect(api.mock.calls.some(([url])=>url.includes('/tasks/receipt/'))).toBe(false);
 }finally{savePendingSubmissions(scope,new Map());}
});

it.each(['create','answer'])('aborts pending %s responses when history authorization is denied',async(action)=>{
 const scope='account:workspace',store='denied-control';
 const controls=new Map();
 const waiting={...task,state:'waiting_human',version:2,canControl:true,questions:[{id:'q1',question:'请补交原件。'}]};
 const settled={...waiting,version:3,state:'succeeded',result:'旧提交结果'};
 let denied=false,requestSignal:AbortSignal|undefined,finish:(value:unknown)=>void=()=>{};
 const notified=vi.fn();
 window.addEventListener('bambook:agent-task-update',notified);
 function Page(){channel=useXiaozhuCowork('workspace',scope,true,undefined,undefined,controls,store);return <div/>;}
 const file=new File(['abc'],'quote.txt',{type:'text/plain'});
 Object.defineProperty(file,'arrayBuffer',{value:async()=>new TextEncoder().encode('abc').buffer});
 vi.stubGlobal('crypto',webcrypto);
 try{
  api.mockImplementation(async(url:string,init?:RequestInit)=>{
   if(url.endsWith('/agent-tasks')){
    if(denied)throw Object.assign(new Error('权限不足'),{status:403});
    return {items:[waiting],nextCursor:null};
   }
   if(init?.method==='POST'){
    requestSignal=init.signal??undefined;
    return new Promise(resolve=>{finish=resolve;});
   }
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<Page/>));
  let submitted:Promise<unknown>|undefined;
  await act(async()=>{
   submitted=action==='create'?channel.send('先前的任务'):channel.answer(channel.tasks[0],'q1','补充原件',[file]);
  });
  await vi.waitFor(()=>expect(requestSignal).toBeDefined());
  denied=true;
  await act(async()=>channel.reload());
  expect(requestSignal?.aborted).toBe(true);
  await act(async()=>{finish({item:settled});await submitted;});
  expect(channel.error).toBe('权限不足');
  expect(channel.tasks).toEqual([]);
  expect(channel.busy).toBe(false);
  expect(channel.controls).toEqual({});
  expect(notified).not.toHaveBeenCalled();
  if(action==='answer')expect(readTaskControls(store).size).toBe(1);
  else expect(sessionStorage.getItem('mist.xiaozhu.submissions:'+scope)).toContain('先前的任务');
  expect(api.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);
 }finally{
  window.removeEventListener('bambook:agent-task-update',notified);
  savePendingSubmissions(scope,new Map());saveTaskControls(store,new Map());vi.unstubAllGlobals();
 }
});

it('keeps an old receipt from restoring a report after history returns a permission denial',async()=>{
 const scope='account:workspace',conversationId='c_old_receipt';
 const recovered={...task,id:'old-receipt',conversationId};
 savePendingSubmissions(scope,new Map([['receipt',{requestId:'01234567-0123-4567-89ab-0123456789ab',instructions:'待核对',locale:'zh-CN',draftKey:'draft',conversationId,hasAttachments:false}]]));
 let denied=false,holdReceipt=false,resumeReceipt:(value:unknown)=>void=()=>{};
 try{
  api.mockImplementation(async(url:string)=>{
   if(url.includes('/tasks/receipt/')){
    if(!holdReceipt)throw Object.assign(new Error('未找到回执'),{status:404});
    return new Promise(resolve=>{resumeReceipt=resolve;});
   }
   if(url.endsWith('/agent-tasks')&&denied)throw Object.assign(new Error('权限不足'),{status:403});
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View conversationId={conversationId}/>));
  holdReceipt=true;
  await act(async()=>window.dispatchEvent(new Event('online')));
  expect(channel.checkingReceipt).toBe(true);
  denied=true;
  await act(async()=>channel.reload());
  expect(channel.tasks).toEqual([]);
  await act(async()=>resumeReceipt({item:recovered}));
  expect(channel.tasks).toEqual([]);
  expect(channel.hasPendingSubmission).toBe(true);
  expect(channel.checkingReceipt).toBe(false);
 } finally{savePendingSubmissions(scope,new Map());}
});

it.each([
 ['manual',2],['manual',3],['same submission',2],['same submission',3],
] as const)('keeps a source masked after a restricted local %s receipt at version %i and a delayed history response',async(mode,receiptVersion)=>{
 const scope='account:workspace',conversationId='c_local_receipt';
 const cached={...task,id:'created-task',name:'原报告名称',conversationId,version:3,result:'原订单报告'};
 const other={...task,id:'some-other-report',version:3,result:'另一份报告仍可读'};
 const otherRequestId='01234567-0123-4567-89ab-0123456789ab';
 savePendingSubmissions(scope,new Map([['another-draft',{
  requestId:otherRequestId,instructions:'另一草稿',locale:'zh-CN',draftKey:'another-draft',
  conversationId:'c_unrelated_draft',hasAttachments:false,
 }]]));
 let requestId='',listReads=0;
 let finishReceipt:(value:unknown)=>void=()=>{},finishHistory:(value:unknown)=>void=()=>{};
 const refs=[{taskId:'00000000-0000-4000-8000-000000000041',fileId:'00000000-0000-4000-8000-000000000042'}];
 const send=()=>channel.send(cached.instructions,[],conversationId,[],[],refs);
 api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(url.endsWith('/personal-agent/tasks')&&init?.method==='POST'){
   requestId=JSON.parse(String(init.body)).requestId;
   throw Object.assign(Error('创建响应丢失'),{status:0});
  }
  if(requestId&&url.endsWith('/personal-agent/tasks/receipt/'+requestId))
   return new Promise(resolve=>{finishReceipt=resolve;});
  if(url.endsWith('/personal-agent/tasks/receipt/'+otherRequestId))throw Object.assign(Error('暂未查到回执'),{status:404});
  if(url.includes('/personal-agent/task-access?'))return {restrictedIds:[]};
  if(url.endsWith('/agent-tasks'))return ++listReads===1 ? {items:[cached,other],nextCursor:null}
   : new Promise(resolve=>{finishHistory=resolve;});
  return loaded(url);
 });
 try{
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View conversationId={conversationId}/>));
  await act(async()=>{await send();});
  expect(channel.hasPendingSubmission).toBe(true);
  await act(async()=>{void (mode==='manual'?channel.checkSubmission():send());});
  await act(async()=>{void channel.reload();});
  expect(channel.tasks.find(item=>item.id===cached.id)?.result).toBe(cached.result);

  await act(async()=>finishReceipt({item:{...cached,version:receiptVersion,contentRestricted:true,
   instructions:'',result:'',name:'Agent任务',canControl:false}}));
  const masked=()=>channel.tasks.find(item=>item.id===cached.id);
  expect(masked()).toMatchObject({contentRestricted:true,instructions:'',result:'',name:'Agent任务'});
  expect(channel.hasPendingSubmission).toBe(false);
  await act(async()=>finishHistory({items:[cached,other],nextCursor:null}));
  expect(masked()).toMatchObject({contentRestricted:true,instructions:'',result:''});
  expect(channel.tasks.find(item=>item.id===other.id)).toMatchObject(other);
  expect([...readPendingSubmissions(scope).values()].map(entry=>entry.requestId)).toEqual([otherRequestId]);
  expect(channel.recoveredSubmissions.some(entry=>entry.requestId===otherRequestId)).toBe(false);
  expect(api.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);
 }finally{savePendingSubmissions(scope,new Map());}
});

it.each([
 ['manual','403'],['manual','404'],['same submission','403'],['same submission','mismatched conversation'],
] as const)('does not mask a local %s on an unverified %s receipt',async(mode,rejected)=>{
 const scope='account:workspace',conversationId='c_refused_local_receipt';
 const cached={...task,id:'created-task',conversationId,version:3,result:'目前能读取的报告'};
 const refs=[{taskId:'00000000-0000-4000-8000-000000000041',fileId:'00000000-0000-4000-8000-000000000042'}];
 const send=()=>channel.send(cached.instructions,[],conversationId,[],[],refs);
 api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(url.endsWith('/personal-agent/tasks')&&init?.method==='POST')throw Object.assign(Error('创建响应丢失'),{status:0});
  if(url.includes('/personal-agent/tasks/receipt/')){
   if(rejected==='mismatched conversation')return {item:{...cached,conversationId:'c_other_conversation',contentRestricted:true}};
   throw Object.assign(Error('回执未核对'),{status:Number(rejected)});
  }
  if(url.includes('/personal-agent/task-access?'))return {restrictedIds:[]};
  if(url.endsWith('/agent-tasks'))return {items:[cached],nextCursor:null};
  return loaded(url);
 });
 try{
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View conversationId={conversationId}/>));
  await act(async()=>{await send();});
  await act(async()=>{await (mode==='manual'?channel.checkSubmission():send());});
  expect(channel.tasks[0]).toMatchObject(cached);
  expect(channel.tasks[0].contentRestricted).toBeUndefined();
  expect(channel.hasPendingSubmission).toBe(true);
  expect(channel.recoveredSubmissions).toEqual([]);
  expect(api.mock.calls.filter(([url])=>url.includes('/personal-agent/tasks/receipt/'))).toHaveLength(1);
  expect(api.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);
 }finally{savePendingSubmissions(scope,new Map());}
});

it('aborts a hanging first history request on disconnect and ignores its reply after recovery',async()=>{
 const old={...task,id:'old',result:'失效的旧列表'};
 const reads:{signal:AbortSignal;resolve:(value:unknown)=>void}[]=[];
 let connected=true;
 const status=vi.spyOn(navigator,'onLine','get').mockImplementation(()=>connected);
 try {
  api.mockImplementation(async(url:string,init?:RequestInit)=>{
   if(url.endsWith('/agent-tasks'))return new Promise(resolve=>reads.push({signal:init!.signal!,resolve}));
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View/>));
  expect(reads).toHaveLength(1);
  await act(async()=>{
   connected=false;
   window.dispatchEvent(new Event('offline'));
   connected=true;
   window.dispatchEvent(new Event('online'));
  });
  expect(reads[0].signal.aborted).toBe(true);
  expect(reads).toHaveLength(2);
  await act(async()=>reads[1].resolve({items:[task],nextCursor:null}));
  await act(async()=>reads[0].resolve({items:[old],nextCursor:null}));
  expect(channel.tasks.map(item=>item.id)).toEqual([task.id]);
  expect(channel.error).toBe('');
 } finally { status.mockRestore(); }
});

it('retries the same older-page cursor once after an in-flight disconnect',async()=>{
 const older={...task,id:'recovered-older'};
 const reads:{signal:AbortSignal;resolve:(value:unknown)=>void}[]=[];
 let connected=true;
 const online=vi.spyOn(navigator,'onLine','get').mockImplementation(()=>connected);
 try{
  api.mockImplementation(async(url:string,init?:RequestInit)=>{
   if(url.endsWith('/agent-tasks'))return {items:[task],nextCursor:'2'};
   if(url.endsWith('cursor=2'))return {items:[],nextCursor:'3'};
   if(url.endsWith('cursor=3'))return {items:[],nextCursor:'4'};
   if(url.endsWith('cursor=4'))return new Promise(resolve=>reads.push({signal:init!.signal!,resolve}));
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View/>));
  await act(async()=>{void channel.loadMore();});
  expect(reads).toHaveLength(1);
  await act(async()=>{
   connected=false;window.dispatchEvent(new Event('offline'));
   connected=true;window.dispatchEvent(new Event('online'));window.dispatchEvent(new Event('online'));
  });
  expect(reads[0].signal.aborted).toBe(true);
  expect(reads).toHaveLength(2);
  await act(async()=>reads[1].resolve({items:[older],nextCursor:null}));
  await act(async()=>reads[0].resolve({items:[{...older,id:'late'}],nextCursor:'stale'}));
  expect(channel.tasks.map(item=>item.id)).toEqual([older.id,task.id]);
  expect(channel.hasMore).toBe(false);
  expect(channel.moreError).toBe('');
  expect(api.mock.calls.filter(([url])=>url.endsWith('/agent-tasks'))).toHaveLength(1);
 }finally{online.mockRestore();}
});

it.each([503,403])('only reopens a failed older page automatically for a transient response (%s)',async(status)=>{
 const older={...task,id:'older-page'};
 let available=false,reads=0;
 api.mockImplementation(async(url:string)=>{
  if(url.endsWith('/agent-tasks'))return {items:[task],nextCursor:'2'};
  if(url.endsWith('cursor=2'))return {items:[],nextCursor:'3'};
  if(url.endsWith('cursor=3'))return {items:[],nextCursor:'4'};
  if(url.endsWith('cursor=4')){
   reads++;
   if(!available)throw Object.assign(new Error('旧对话读取失败'),{status});
   return {items:[older],nextCursor:null};
  }
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View/>));
 await act(async()=>channel.loadMore());
 expect(channel.moreError).toBe('旧对话读取失败');
 available=true;
 await act(async()=>window.dispatchEvent(new Event('online')));
 expect(reads).toBe(status===503?2:1);
 expect(channel.tasks.map(item=>item.id)).toEqual(status===503?[older.id,task.id]:[task.id]);
 expect(channel.error).toBe('');
});

it('keeps the pagination cursor while the first history load also recovers after disconnect',async()=>{
 const older={...task,id:'older-page'},alreadyLoaded={...task,id:'already-loaded'};
 const pages:{signal:AbortSignal;resolve:(value:unknown)=>void}[]=[];
 let connected=true,capabilities=0;
 const online=vi.spyOn(navigator,'onLine','get').mockImplementation(()=>connected);
 try{
  api.mockImplementation(async(url:string,init?:RequestInit)=>{
   if(url.endsWith('/agent-task-capabilities')&&++capabilities===1)return new Promise(()=>{});
   if(url.endsWith('/agent-tasks'))return {items:[task],nextCursor:'2'};
   if(url.endsWith('cursor=2'))return {items:[],nextCursor:'3'};
   if(url.endsWith('cursor=3'))return {items:[],nextCursor:'4'};
   if(url.endsWith('cursor=4'))return {items:[alreadyLoaded],nextCursor:'5'};
   if(url.endsWith('cursor=5'))return new Promise(resolve=>pages.push({signal:init!.signal!,resolve}));
   return loaded(url);
  });
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<View/>));
  expect(channel.checkingAvailability).toBe(true);
  await act(async()=>channel.loadMore());
  expect(channel.tasks.map(item=>item.id)).toEqual([alreadyLoaded.id,task.id]);
  await act(async()=>{void channel.loadMore();});
  await act(async()=>{
   connected=false;window.dispatchEvent(new Event('offline'));
   connected=true;window.dispatchEvent(new Event('online'));
  });
  expect(pages[0].signal.aborted).toBe(true);
  expect(pages).toHaveLength(2);
  await act(async()=>pages[1].resolve({items:[older],nextCursor:null}));
  expect(channel.tasks.map(item=>item.id)).toEqual([older.id,task.id,alreadyLoaded.id]);
 }finally{online.mockRestore();}
});

it('ignores an older page that comes back after the initial permission check is denied',async()=>{
 let deny:(error:unknown)=>void=()=>{},deliver:(value:unknown)=>void=()=>{};
 let signal:AbortSignal|undefined;
 api.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(url.endsWith('/agent-task-capabilities'))return new Promise((_,reject)=>{deny=reject;});
  if(url.endsWith('/agent-tasks'))return {items:[task],nextCursor:'2'};
  if(url.endsWith('cursor=2'))return {items:[],nextCursor:'3'};
  if(url.endsWith('cursor=3'))return {items:[],nextCursor:'4'};
  if(url.endsWith('cursor=4')){
   signal=init?.signal??undefined;
   return new Promise(resolve=>{deliver=resolve;});
  }
  return loaded(url);
 });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<View/>));
 await act(async()=>{void channel.loadMore();});
 await act(async()=>deny(Object.assign(new Error('权限不足'),{status:403})));
 expect(channel.tasks).toEqual([]);
 expect(signal?.aborted).toBe(true);
 await act(async()=>deliver({items:[{...task,id:'late-report'}],nextCursor:'5'}));
 expect(channel.tasks).toEqual([]);
 expect(channel.hasMore).toBe(false);
 expect(channel.loadingMore).toBe(false);
});

it('times out an older page without blocking composition and ignores a page from the previous workspace', async () => {
  vi.useFakeTimers();
  let sendLate: (value: unknown) => void = () => {};
  const requests: AbortSignal[] = [];
  const other = { ...task, id: 'new-workspace' };
  try {
    api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/other/') && url.endsWith('/agent-tasks')) return { items: [other], nextCursor: null };
      if (url.endsWith('/agent-tasks')) return { items: [task], nextCursor: '2' };
      if (url.endsWith('cursor=2')) return { items: [], nextCursor: '3' };
      if (url.endsWith('cursor=3')) return { items: [], nextCursor: '4' };
      if (url.endsWith('cursor=4')) {
        requests.push(init?.signal!);
        return new Promise(resolve => { sendLate = resolve; });
      }
      return loaded(url);
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<View/>));
    await act(async () => { void channel.loadMore(); void channel.loadMore(); });
    expect(requests).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(requests[0].aborted).toBe(true);
    expect(channel.loadingMore).toBe(false);
    expect(channel.hasMore).toBe(true);
    expect(channel.moreError).toBe('对话读取超时');
    expect(channel.error).toBe('');
    await act(async () => { void channel.loadMore(); });
    await act(async () => root!.render(<View workspace="other"/>));
    expect(requests[1].aborted).toBe(true);
    await act(async () => sendLate({ items: [task], nextCursor: '5' }));
    expect(channel.tasks).toEqual([other]);
    expect(channel.hasMore).toBe(false);
    expect(channel.moreError).toBe('');
  } finally {
    vi.useRealTimers();
  }
});

it('releases a stalled paginated history read and ignores its late response after retry', async () => {
  vi.useFakeTimers();
  let finishStalePage: (value: unknown) => void = () => {};
  const historySignals: AbortSignal[] = [];
  try {
    api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/agent-tasks')) return { items: [], nextCursor: 'older' };
      if (url.endsWith('?cursor=older')) {
        historySignals.push(init?.signal!);
        return new Promise(resolve => { finishStalePage = resolve; });
      }
      return loaded(url);
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<View/>));
    expect(channel.loading).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(channel.loading).toBe(false);
    expect(channel.error).toBeTruthy();
    expect(historySignals[0]?.aborted).toBe(true);

    api.mockImplementation(loaded);
    await act(async () => channel.reload());
    expect(channel.available).toBe(true);
    expect(channel.error).toBe('');
    expect(channel.tasks).toEqual([task]);
    const callCount = api.mock.calls.length;
    await act(async () => finishStalePage({ items: [{ ...task, id: 'stale' }], nextCursor: 'even-older' }));
    expect(api.mock.calls).toHaveLength(callCount);
    expect(channel.tasks).toEqual([task]);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['online','focus'])('checks the original foreground task on %s during progress backoff', async eventName => {
  vi.useFakeTimers();
  const conversationId = 'conversation_reconnect';
  const running = { ...task, conversationId, state: 'running', version: 2, result: '' };
  const recovered = { ...running, version: 3, executionStage: 'model' };
  let connected = false;
  const attempted = () => api.mock.calls.filter(([url]) => url.endsWith('/agent-tasks/task')).length;
  try {
    api.mockImplementation(async (url: string) => {
      if (url.includes('/personal-agent/task-access?')) return { restrictedIds: [] };
      if (url.endsWith('/agent-tasks')) return { items: [running], nextCursor: null };
      if (url.endsWith('/agent-tasks/task')) {
        if (!connected) throw new TypeError('Failed to fetch');
        return { item: recovered };
      }
      return loaded(url);
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<View conversationId={conversationId} />));
    await act(async () => vi.advanceTimersByTimeAsync(7000));
    expect(attempted()).toBe(4);
    expect(channel.staleProgressIds?.has('task')).toBe(true);

    connected = true;
    await act(async () => {
      window.dispatchEvent(new Event(eventName));
      window.dispatchEvent(new Event(eventName));
    });
    expect(attempted()).toBe(5);
    expect(channel.tasks[0]).toEqual(recovered);
    expect(channel.staleProgressIds?.has('task') ?? false).toBe(false);
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(attempted()).toBe(5);
    expect(api.mock.calls.filter(([url]) => url.endsWith('/agent-tasks'))).toHaveLength(1);
    expect(api.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
