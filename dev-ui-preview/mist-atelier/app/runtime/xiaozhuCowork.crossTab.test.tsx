// @vitest-environment jsdom
import React, {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {AgentTaskView} from '../../../../server/src/shared/mistAgentTasks';
import {useXiaozhuCowork} from './xiaozhuCowork';
import {savePendingSubmissions} from './xiaozhuSubmissions';

const api=vi.hoisted(()=>vi.fn());
vi.mock('./workspace',()=>({mistApiRequest:(...args:unknown[])=>api(...args)}));

const requestId='00000000-0000-4000-8000-000000000022';
const taskId='00000000-0000-4000-8000-000000000023';
const conversationId='c_current_order';
const owner='operator', company='company';
const address=(actor:string, workspace:string)=>'bambook:agent-task-created:'+JSON.stringify([actor,workspace]);
const task={id:taskId,identityId:'personal',ownerId:owner,executor:'platform',state:'succeeded',version:2,
  conversationId,instructions:'本页报告内容',result:'原订单报告',createdAt:'2026-11-29T00:00:00Z',updatedAt:'2026-11-29T00:01:00Z'};
const older={...task,id:'old-history',createdAt:'2026-11-20T00:00:00Z'};
const hint={requestId,taskId,conversationId};
const messages:unknown[]=[];

class TestChannel extends EventTarget {
  static readonly open=new Set<TestChannel>();
  constructor(readonly name:string) { super(); TestChannel.open.add(this); }
  postMessage(data:unknown) {
    messages.push(data);
    for(const peer of TestChannel.open)if(peer!==this&&peer.name===this.name)peer.dispatchEvent(new MessageEvent('message',{data}));
  }
  close() { TestChannel.open.delete(this); }
}

let host:HTMLDivElement,root:Root;
const channels=new Map<string,ReturnType<typeof useXiaozhuCowork>>();
function Tab({name,actor=owner,workspace=company,visibleConversation=conversationId}:{
  name:string;actor?:string;workspace?:string;visibleConversation?:string;
}) {
  const scope=name+':'+actor+':'+workspace;
  channels.set(name,useXiaozhuCowork(workspace,scope,true,visibleConversation,undefined,undefined,JSON.stringify([actor,workspace])));
  return null;
}
const channel=(name:string)=>channels.get(name)!;
const paint=async(node:React.ReactNode)=>act(async()=>root.render(node));
const listed=(url:string)=>{
  if(url.includes('/agent-identities?'))return {items:[{kind:'personal',state:'active',id:'personal'}]};
  if(url.endsWith('/agent-task-capabilities'))return {platformAvailable:true};
  if(url.endsWith('/agent-tasks'))return {items:[],nextCursor:'next-1'};
  if(url.endsWith('?cursor=next-1'))return {items:[],nextCursor:'next-2'};
  if(url.endsWith('?cursor=next-2'))return {items:[],nextCursor:'next-3'};
  if(url.endsWith('?cursor=next-3'))return {items:[older],nextCursor:'next-4'};
  throw Error('Unexpected request '+url);
};
const receiptReads=()=>api.mock.calls.filter(([url])=>url.includes('/personal-agent/tasks/receipt/'));
beforeEach(()=>{
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
  vi.stubGlobal('BroadcastChannel',TestChannel);
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
});
afterEach(()=>{
  act(()=>root.unmount());host.remove();TestChannel.open.clear();channels.clear();messages.length=0;
  api.mockReset();sessionStorage.clear();vi.unstubAllGlobals();
});

it('publishes only the exact confirmed creation pointer and reads it in the other tab without restarting history',async()=>{
  let posted='';
  api.mockImplementation(async(url:string,init?:RequestInit)=>{
    if(url.endsWith('/personal-agent/tasks')&&init?.method==='POST'){
      posted=JSON.parse(String(init.body)).requestId;
      return {item:task};
    }
    if(url.endsWith('/personal-agent/tasks/receipt/'+posted))return {item:task};
    return listed(url);
  });
  await paint(<><Tab name="sender"/><Tab name="receiver"/><Tab name="other-account" actor="another"/><Tab name="other-company" workspace="another"/></>);
  await act(async()=>channel('receiver').loadMore());
  expect(channel('receiver').tasks.map(item=>item.id)).toEqual([older.id]);
  api.mockClear();
  await act(async()=>{await channel('sender').send('敏感草稿内容不能被广播',[],conversationId);});
  expect(messages).toEqual([{...hint,requestId:posted}]);
  expect(receiptReads()).toHaveLength(1);
  expect(channel('receiver').tasks.map(item=>item.id)).toEqual([older.id,taskId]);
  expect(channel('receiver').hasMore).toBe(true);
  expect(channel('receiver').recoveredSubmissions).toEqual([]);
  expect(channel('other-account').tasks).toEqual([]);
  expect(channel('other-company').tasks).toEqual([]);
  expect(api.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);
  expect(api.mock.calls.some(([url])=>/\/agent-tasks(?:\?|$)/.test(url))).toBe(false);
});

it('verifies a voice creation via its exact receipt without broadcasting ordinary task snapshots',async()=>{
  const voiceRequestId='voice-'+'a'.repeat(56);
  api.mockImplementation(async(url:string)=>url.endsWith('/personal-agent/tasks/receipt/'+voiceRequestId)?{item:task}:listed(url));
  await paint(<><Tab name="sender"/><Tab name="receiver"/></>);
  await act(async()=>channel('sender').track(task));
  expect(messages).toEqual([]);
  await act(async()=>channel('sender').track(task,voiceRequestId));
  expect(messages).toEqual([{...hint,requestId:voiceRequestId}]);
  expect(receiptReads()).toHaveLength(1);
  expect(channel('receiver').tasks.map(item=>item.id)).toEqual([taskId]);
  expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
});

it('publishes an original creation recovered by this tab without posting it again',async()=>{
  savePendingSubmissions('sender:'+owner+':'+company,new Map([['fingerprint',{
    requestId,instructions:'不能广播正文',locale:'zh-CN',conversationId,draftKey:'draft',hasAttachments:true,
  }]]));
  api.mockImplementation(async(url:string)=>url.includes('/personal-agent/tasks/receipt/')?{item:task}:listed(url));
  await paint(<Tab name="receiver"/>);
  await paint(<><Tab key="receiver" name="receiver"/><Tab key="sender" name="sender"/></>);
  expect(messages).toEqual([hint]);
  expect(channel('receiver').tasks.map(item=>item.id)).toEqual([taskId]);
  expect(channel('receiver').recoveredSubmissions).toEqual([]);
  expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
});

it('reads a confirmed peer task after reconnect while keeping older pages',async()=>{
  api.mockImplementation(async(url:string)=>url.endsWith('/personal-agent/tasks/receipt/'+requestId)?{item:task}:listed(url));
  await paint(<Tab name="receiver"/>);
  await act(async()=>channel('receiver').loadMore());
  const peer=new TestChannel(address(owner,company));
  const online=vi.spyOn(navigator,'onLine','get').mockReturnValue(false);
  try{
    api.mockClear();
    await act(async()=>{peer.postMessage(hint);peer.postMessage(hint);});
    expect(receiptReads()).toHaveLength(0);
    online.mockReturnValue(true);
    await act(async()=>window.dispatchEvent(new Event('online')));
    expect(receiptReads()).toHaveLength(1);
    expect(channel('receiver').tasks.map(item=>item.id)).toEqual([older.id,taskId]);
    expect(channel('receiver').hasMore).toBe(true);
    expect(api.mock.calls.some(([url,init])=>/\/agent-tasks(?:\?|$)/.test(url)||init?.method==='POST')).toBe(false);
  }finally{online.mockRestore();peer.close();}
});

it('retries only the exact receipt interrupted by a disconnect and rejects the late response',async()=>{
  let oldReply!:(value:unknown)=>void;
  let reads=0;
  api.mockImplementation(async(url:string)=>{
    if(url.endsWith('/personal-agent/tasks/receipt/'+requestId)){
      if(++reads===1)return new Promise(resolve=>{oldReply=resolve;});
      return {item:task};
    }
    return listed(url);
  });
  await paint(<Tab name="receiver"/>);
  const online=vi.spyOn(navigator,'onLine','get').mockReturnValue(true),peer=new TestChannel(address(owner,company));
  try{
    await act(async()=>peer.postMessage(hint));
    const signal=receiptReads()[0][1]?.signal as AbortSignal;
    online.mockReturnValue(false);
    await act(async()=>window.dispatchEvent(new Event('offline')));
    expect(signal.aborted).toBe(true);
    online.mockReturnValue(true);
    await act(async()=>window.dispatchEvent(new Event('online')));
    expect(receiptReads()).toHaveLength(2);
    await act(async()=>oldReply({item:{...task,version:3,result:'不应接收的旧网络响应'}}));
    expect(channel('receiver').tasks.find(item=>item.id===taskId)?.result).toBe(task.result);
  }finally{online.mockRestore();peer.close();}
});

it('discards a peer receipt queued offline on an account switch',async()=>{
  api.mockImplementation(async(url:string)=>url.endsWith('/personal-agent/tasks/receipt/'+requestId)?{item:task}:listed(url));
  await paint(<Tab name="receiver"/>);
  const online=vi.spyOn(navigator,'onLine','get').mockReturnValue(false),peer=new TestChannel(address(owner,company));
  try{
    await act(async()=>peer.postMessage(hint));
    await paint(<Tab name="receiver" actor="another"/>);
    online.mockReturnValue(true);
    await act(async()=>window.dispatchEvent(new Event('online')));
    expect(receiptReads()).toHaveLength(0);
    expect(channel('receiver').tasks).toEqual([]);
  }finally{online.mockRestore();peer.close();}
});

it('retries one temporary peer receipt failure and deduplicates the same confirmed creation',async()=>{
  let reads=0;
  api.mockImplementation(async(url:string)=>{
    if(url.endsWith('/personal-agent/tasks/receipt/'+requestId)){
      if(++reads===1)throw Object.assign(Error('temporary failure'),{status:503});
      return {item:task};
    }
    return listed(url);
  });
  await paint(<Tab name="receiver"/>);
  const peer=new TestChannel(address(owner,company));
  vi.useFakeTimers();
  try{
    await act(async()=>peer.postMessage(hint));
    await act(async()=>peer.postMessage(hint));
    expect(receiptReads()).toHaveLength(1);
    await act(async()=>{await vi.advanceTimersByTimeAsync(1500);});
    expect(receiptReads()).toHaveLength(2);
    expect(channel('receiver').tasks.map(item=>item.id)).toEqual([taskId]);
    await act(async()=>peer.postMessage(hint));
    expect(receiptReads()).toHaveLength(2);
  }finally{vi.useRealTimers();peer.close();}
});

it('masks the exact cached report when a retried voice receipt confirms access changed, even with an older history response pending',async()=>{
  const voiceRequestId='voice-'+'a'.repeat(56);
  const previous={...task,name:'原订单',attachments:[{id:'private-file',name:'原件.pdf'}]};
  const unaffected={...older,result:'另一份报告保持'};
  let restored=false;
  let receipts=0, listReads=0, finishHistory:(value:unknown)=>void=()=>{};
  api.mockImplementation(async(url:string)=>{
    if(url.endsWith('/personal-agent/tasks/receipt/'+voiceRequestId)){
      if(++receipts===1)throw Object.assign(Error('temporary failure'),{status:503});
      return {item:{...previous,version:1,updatedAt:previous.createdAt,state:'access_changed',contentRestricted:true}};
    }
    if(url.endsWith('/agent-tasks')){
      if(++listReads===1)return {items:[previous,unaffected],nextCursor:null};
      return new Promise(resolve=>{finishHistory=resolve;});
    }
    if(url.includes('/personal-agent/task-access?'))return {restrictedIds:restored?[]:[taskId]};
    if(url.endsWith('/agent-tasks/'+taskId))return {item:previous};
    return listed(url);
  });
  await paint(<Tab name="receiver" visibleConversation="c_other_conversation"/>);
  const peer=new TestChannel(address(owner,company));
  vi.useFakeTimers();
  try{
    await act(async()=>{void channel('receiver').reload();});
    await act(async()=>peer.postMessage({...hint,requestId:voiceRequestId}));
    const cached=()=>channel('receiver').tasks.find(item=>item.id===taskId);
    expect(cached()?.result).toBe(previous.result);
    expect(receiptReads()).toHaveLength(1);
    await act(async()=>{await vi.advanceTimersByTimeAsync(1500);});
    expect(receiptReads()).toHaveLength(2);
    expect(cached()).toMatchObject({id:taskId,name:'Agent任务',contentRestricted:true,result:'',instructions:''});
    expect(cached()?.attachments).toBeUndefined();
    await act(async()=>finishHistory({items:[previous,unaffected],nextCursor:null}));
    expect(cached()).toMatchObject({contentRestricted:true,result:''});
    expect(channel('receiver').tasks.find(item=>item.id===unaffected.id)).toMatchObject(unaffected);
    restored=true;
    await paint(<Tab name="receiver"/>);
    expect(cached()).toMatchObject(previous);
    expect(api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
  }finally{vi.useRealTimers();peer.close();}
});

it.each([403,404])('does not mask cached data from an unverified peer receipt rejection (%i)',async status=>{
  api.mockImplementation(async(url:string)=>{
    if(url.includes('/personal-agent/tasks/receipt/'))throw Object.assign(Error('read rejected'),{status});
    if(url.endsWith('/agent-tasks'))return {items:[task],nextCursor:null};
    return listed(url);
  });
  await paint(<Tab name="receiver" visibleConversation="c_another_conversation"/>);
  const peer=new TestChannel(address(owner,company));
  try{
    await act(async()=>peer.postMessage(hint));
    expect(receiptReads()).toHaveLength(1);
    expect(channel('receiver').tasks[0]).toMatchObject(task);
  }finally{peer.close();}
});

it('does not insert a restricted task from a peer but guards history that was already in flight',async()=>{
  let finishHistory:(value:unknown)=>void=()=>{};
  api.mockImplementation(async(url:string)=>{
    if(url.includes('/personal-agent/tasks/receipt/'))return {item:{...task,contentRestricted:true}};
    if(url.endsWith('/agent-tasks'))return new Promise(resolve=>{finishHistory=resolve;});
    return listed(url);
  });
  await paint(<Tab name="receiver" visibleConversation="c_another_conversation"/>);
  const peer=new TestChannel(address(owner,company));
  try{
    await act(async()=>peer.postMessage(hint));
    expect(receiptReads()).toHaveLength(1);
    expect(channel('receiver').tasks).toEqual([]);
    await act(async()=>finishHistory({items:[task],nextCursor:null}));
    expect(channel('receiver').tasks[0]).toMatchObject({id:taskId,contentRestricted:true,result:''});
  }finally{peer.close();}
});

it.each([{id:older.id},{conversationId:'c_wrong_conversation'},{identityId:'wrong-identity'}])
('does not mask either cached task when the restricted receipt disagrees with the hint or current identity (%o)',async mismatch=>{
  api.mockImplementation(async(url:string)=>{
    if(url.includes('/personal-agent/tasks/receipt/'))return {item:{...task,...mismatch,contentRestricted:true}};
    if(url.endsWith('/agent-tasks'))return {items:[older,task],nextCursor:null};
    return listed(url);
  });
  await paint(<Tab name="receiver" visibleConversation="c_another_conversation"/>);
  const peer=new TestChannel(address(owner,company));
  try{
    await act(async()=>peer.postMessage(hint));
    expect(channel('receiver').tasks).toEqual([older,task]);
  }finally{peer.close();}
});

it('uses a fresh signal to retry a timed-out exact receipt once',async()=>{
  let reads=0;
  api.mockImplementation(async(url:string)=>{
    if(url.includes('/personal-agent/tasks/receipt/')){
      if(++reads===1)return new Promise(()=>{});
      return {item:task};
    }
    return listed(url);
  });
  await paint(<Tab name="receiver"/>);
  const peer=new TestChannel(address(owner,company));
  vi.useFakeTimers();
  try{
    await act(async()=>peer.postMessage(hint));
    const cancelled=receiptReads()[0][1]?.signal as AbortSignal;
    await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
    expect(cancelled.aborted).toBe(true);
    expect(receiptReads()).toHaveLength(1);
    await act(async()=>{await vi.advanceTimersByTimeAsync(1500);});
    expect(receiptReads()).toHaveLength(2);
    expect(receiptReads()[1][1]?.signal.aborted).toBe(false);
    expect(channel('receiver').tasks.map(item=>item.id)).toEqual([taskId]);
  }finally{vi.useRealTimers();peer.close();}
});

it.each([403,429,503])('does not keep retrying a denied, throttled, or persistently failing receipt (%i)',async status=>{
  api.mockImplementation(async(url:string)=>{
    if(url.includes('/personal-agent/tasks/receipt/'))throw Object.assign(Error('read rejected'),{status});
    return listed(url);
  });
  await paint(<Tab name="receiver"/>);
  const peer=new TestChannel(address(owner,company));
  vi.useFakeTimers();
  try{
    await act(async()=>peer.postMessage(hint));
    await act(async()=>{await vi.advanceTimersByTimeAsync(6000);});
    expect(receiptReads()).toHaveLength(status===503?2:1);
    expect(channel('receiver').tasks).toEqual([]);
  }finally{vi.useRealTimers();peer.close();}
});

it('abandons a scheduled temporary retry when the operator changes',async()=>{
  api.mockImplementation(async(url:string)=>{
    if(url.includes('/personal-agent/tasks/receipt/'))throw Object.assign(Error('temporary failure'),{status:503});
    return listed(url);
  });
  await paint(<Tab name="receiver"/>);
  const peer=new TestChannel(address(owner,company));
  vi.useFakeTimers();
  try{
    await act(async()=>peer.postMessage(hint));
    await paint(<Tab name="receiver" actor="another"/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(6000);});
    expect(receiptReads()).toHaveLength(1);
    expect(channel('receiver').tasks).toEqual([]);
  }finally{vi.useRealTimers();peer.close();}
});

it('drops denied or mismatched responses and cannot overwrite newer state or cross a scope change',async()=>{
  let response:()=>Promise<unknown>=async()=>{throw Object.assign(Error('Forbidden'),{status:403});};
  api.mockImplementation(async(url:string)=>url.includes('/personal-agent/tasks/receipt/')?response():listed(url));
  await paint(<Tab name="receiver"/>);
  const sender=new TestChannel(address(owner,company));
  const notify=()=>act(async()=>sender.postMessage(hint));
  await notify();
  expect(receiptReads()).toHaveLength(1);
  expect(channel('receiver').tasks).toEqual([]);
  response=async()=>({item:{...task,conversationId:'c_other_order'}});
  await notify();
  response=async()=>({item:{...task,id:'different-task'}});
  await notify();
  expect(channel('receiver').tasks).toEqual([]);
  let finish:(value:unknown)=>void=()=>{};
  response=()=>new Promise(resolve=>{finish=resolve;});
  await act(async()=>{
    sender.postMessage(hint);
    sender.postMessage(hint);
  });
  expect(receiptReads()).toHaveLength(4);
  const newest={...task,version:3,result:'最新报告'};
  await act(async()=>channel('receiver').track(newest as AgentTaskView));
  await act(async()=>finish({item:task}));
  expect(channel('receiver').tasks[0]).toMatchObject(newest);
  const lateHint={...hint,requestId:'00000000-0000-4000-8000-000000000025',taskId:'00000000-0000-4000-8000-000000000026'};
  await act(async()=>sender.postMessage(lateHint));
  expect(receiptReads()).toHaveLength(5);
  await paint(<Tab name="receiver" actor="another"/>);
  await act(async()=>finish({item:{...task,id:lateHint.taskId}}));
  expect(channel('receiver').tasks).toEqual([]);
  sender.close();
});
