import { AssistantConversationProvider, useAssistantConversation } from '../../runtime/assistantConversation';
// @vitest-environment jsdom
import React, {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {createMistState} from '../../../../../server/src/shared/mistWorkspace';
import {AssistantPage} from './PlatformPages';
import {appendExtraSourceContext, partitionTaskIntentSources, xiaozhuSuggestions} from './AssistantPage';
import {Nav} from '../../nav';
import {linkRecords, type RecordRef} from '../../runtime/xiaozhuRecords';
import {useXiaozhuCowork} from '../../runtime/xiaozhuCowork';
import {PersonalAgentVoiceProvider} from '../../runtime/personalAgentVoice';
import {resolveCurrentAiSource} from '../../WorkspaceApp';
import {ensureEnglishCatalogue, setInterfaceLanguage} from '../../../../../services/interfaceLanguage';
const mock=vi.hoisted(()=>({api:vi.fn(),workspace:null as any,fetch:vi.fn(),sessionKey:'session-a',userId:'actor',readOrders:true,roles:[] as string[],roleLabels:[] as Array<{id?:string;name:string}>}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>mock.workspace,useOptionalMistWorkspace:()=>mock.workspace??undefined,mistApiRequest:(...a:any[])=>mock.api(...a)}));
vi.mock('../../runtime/auth', () => { const useMistSession = ()=>({sessionKey:mock.sessionKey,user:{id:mock.userId,roles:mock.roles,roleLabels:mock.roleLabels},hasPermission:(scope:string)=>scope!=='orders:read'||mock.readOrders}); return { useMistSession, useOptionalMistSession: useMistSession }; });
vi.mock('../../../../../services/authHeaders',()=>({getAuthHeaders:()=>({'X-Test-Auth':'authenticated'})}));
let root:Root|undefined,host:HTMLDivElement;const go=vi.fn();
const view=(active=true, taskId?:string,section='tasks')=> <Nav.Provider value={{route:{view:'assistant',...(taskId?{section,id:taskId}:{})},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><AssistantConversationProvider scope={mock.sessionKey+':'+(mock.workspace.workspace?.id??'')} storageScope={mock.userId&&mock.workspace.workspace?.id?mock.userId+':'+mock.workspace.workspace.id:''}>{active?<AssistantPage/>:<div>Source record</div>}</AssistantConversationProvider></Nav.Provider>;
const response=(body:unknown,ok=true)=>({ok,json:async()=>body});

it('shows why a voice call ended and keeps the composer available', async () => {
  mock.fetch.mockResolvedValue(response({configured:true}));
  mock.api.mockImplementation(async(url:string)=>url.endsWith('/agent-task-capabilities')
    ? {platformAvailable:true} : {items:[],nextCursor:null});
  await mount();
  await click('语音通话');
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('当前设备不支持实时语音');
  expect(host.querySelector('textarea[aria-label="向助手提问"]')).toBeTruthy();
  expect(button('语音通话')).toBeTruthy();
});

it('sends the current question and a history reference without copying the displayed prior report', async () => {
  const conversationId='c_history_auth_case';
  const id='11111111-1111-4111-8111-111111111111';
  const marker='旧报告中的模拟来源标记';
  const original={id,identityId:'personal',executor:'platform',conversationId,
    name:'原资料核对',instructions:'核对原资料',result:marker,state:'succeeded',canControl:false,waitingProposalIds:[],
    createdAt:'2026-11-26T06:00:00Z',updatedAt:'2026-11-26T06:01:00Z'};
  sessionStorage.setItem('mist.xiaozhu.conversation:actor:workspace',conversationId);
  mock.fetch.mockResolvedValue(response({configured:true}));
  const submitted:any[]=[];
  mock.api.mockImplementation(async(url:string,init?:RequestInit)=>{
    if(url.includes('/agent-identities'))return {items:[{id:'personal',kind:'personal',state:'active'}]};
    if(url.endsWith('/agent-task-capabilities'))return {platformAvailable:true};
    if(init?.method==='POST'&&url.endsWith('/personal-agent/tasks')){
      const body=JSON.parse(String(init.body));submitted.push(body);
      return {item:{...original,id:'22222222-2222-4222-8222-222222222222',instructions:body.instructions,result:'已收到追问'}};
    }
    return {items:url.endsWith('/agent-tasks')?[original]:[],nextCursor:null};
  });
  await mount();
  expect(host.textContent).toContain(marker);
  await question('请重新核对。');
  await click('发送');
  expect(submitted).toHaveLength(1);
  expect(submitted[0]).toMatchObject({instructions:'请重新核对。',historyTaskIds:[id]});
  expect(JSON.stringify(submitted[0])).not.toContain(marker);
});

it('opens the exact task from a reminder even when it was absent from the loaded conversation pages', async () => {
  const archived={
    id:'older-task',conversationId:'c_archived_origin',executor:'platform',identityId:'personal',
    name:'核对旧订单',instructions:'核对旧订单',state:'waiting_human',canControl:true,waitingProposalIds:[],
    questions:[{id:'question',question:'客户书面确认的交期是哪天？'}],
    createdAt:'2026-11-20T01:00:00Z',updatedAt:'2026-11-20T01:00:00Z',
  };
  mock.fetch.mockResolvedValue(response({configured:true}));
  mock.api.mockImplementation(async (url:string)=>{
    if(url.includes('/agent-identities'))return {items:[{id:'personal',kind:'personal',state:'active'}]};
    if(url.endsWith('/agent-task-capabilities'))return {platformAvailable:true};
    if(url.endsWith('/agent-tasks/older-task'))return {item:archived};
    if(url.endsWith('/agent-conversations'))return {items:[{id:archived.conversationId,hidden:true}]};
    return {items:[],nextCursor:null};
  });
  await mount();
  await act(async()=>root!.render(view(true,'older-task','task-origin')));
  expect(host.querySelector('[data-task-id="older-task"]')?.textContent).toContain('客户书面确认的交期是哪天？');
  expect(host.querySelector('[aria-label="回答小竹"]')).toBeTruthy();
  expect(mock.api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
  expect(go).not.toHaveBeenCalled();
  await click('新对话');
  expect(go).toHaveBeenCalledExactlyOnceWith('assistant');
  await act(async()=>root!.render(view()));
  await act(async()=>root!.render(view(true,'older-task','task-origin')));
  expect(host.querySelector('[data-task-id="older-task"]')?.textContent).toContain('客户书面确认的交期是哪天？');
});

it('asks which running task to check before issuing a read-only status request', async () => {
  const conversationId='c_status_choices';
  const a={
    id:'check-a',identityId:'personal',executor:'platform',conversationId,name:'核对订单 A',instructions:'核对订单 A',
    state:'running',version:1,canControl:true,questions:[],waitingProposalIds:[],
    createdAt:'2026-11-24T01:00:00Z',updatedAt:'2026-11-24T01:00:00Z',
  };
  const b={...a,id:'check-b',name:'核对订单 B',instructions:'核对订单 B',createdAt:'2026-11-24T01:01:00Z'};
  let picked=false;
  sessionStorage.setItem('mist.xiaozhu.conversation:actor:workspace',conversationId);
  mock.fetch.mockResolvedValue(response({configured:true}));
  mock.api.mockImplementation(async (url:string)=>{
    if(url.includes('/agent-identities'))return {items:[{id:'personal',kind:'personal',state:'active'}]};
    if(url.endsWith('/agent-task-capabilities'))return {platformAvailable:true};
    if(url.endsWith('/check-a'))return {item:a};
    if(url.endsWith('/check-b'))return {item:picked?{...b,state:'succeeded',version:2,result:'已核对 B'}:b};
    return {items:url.endsWith('/agent-tasks')?[a,b]:[],nextCursor:null};
  });
  await mount();
  await question('完成了吗？');
  await click('发送');
  expect(document.body.textContent).toContain('选择要核对的任务');
  expect(host.querySelector('textarea')?.value).toBe('完成了吗？');
  await click('关闭');
  expect(host.querySelector('textarea')?.value).toBe('完成了吗？');
  await click('发送');
  const before=mock.api.mock.calls.length;
  picked=true;
  await click('核对状态 核对订单 B');
  expect(mock.api.mock.calls.slice(before).some(([url])=>url.endsWith('/check-b'))).toBe(true);
  expect(mock.api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
  expect(host.textContent).toContain('核对订单 B · 已完成');
  expect(host.querySelector('textarea')?.value).toBe('');
});

it('lets a user stop one of two running tasks without losing the unsent question', async () => {
  const conversationId='c_parallel_stop';
  const first={
    id:'task-a',identityId:'personal',executor:'platform',conversationId,name:'任务 A',instructions:'任务 A',
    state:'running',version:1,canControl:true,questions:[],waitingProposalIds:[],
    createdAt:'2026-11-24T01:00:00Z',updatedAt:'2026-11-24T01:00:00Z',
  };
  const second={...first,id:'task-b',name:'任务 B',instructions:'任务 B',createdAt:'2026-11-24T01:01:00Z'};
  let taskA=first;
  sessionStorage.setItem('mist.xiaozhu.conversation:actor:workspace',conversationId);
  mock.fetch.mockResolvedValue(response({configured:true}));
  mock.api.mockImplementation(async (url:string,init?:RequestInit)=>{
    if(url.includes('/agent-identities'))return {items:[{id:'personal',kind:'personal',state:'active'}]};
    if(url.endsWith('/agent-task-capabilities'))return {platformAvailable:true};
    if(url.endsWith('/task-a/cancel')&&init?.method==='POST'){
      taskA={...taskA,state:'cancelled',version:2};
      return {item:taskA};
    }
    if(url.endsWith('/task-a'))return {item:taskA};
    if(url.endsWith('/task-b'))return {item:second};
    return {items:url.endsWith('/agent-tasks')?[taskA,second]:[],nextCursor:null};
  });
  await mount();
  expect(button('停止生成')).toBeUndefined();
  expect(button('停止任务 任务 A')).toBeTruthy();
  expect(button('停止任务 任务 B')).toBeTruthy();
  await question('保留这份未提交的草稿');
  await click('停止任务 任务 A');
  expect(host.querySelector('[data-task-state="cancelled"]')?.textContent).toContain('任务 A');
  expect(host.querySelector('[data-task-state="running"]')?.textContent).toContain('任务 B');
  expect(host.querySelector('textarea')?.value).toBe('保留这份未提交的草稿');
  expect(mock.api.mock.calls.filter(([,init])=>init?.method==='POST').map(([url])=>url)).toEqual([
    '/api/mist/workspaces/workspace/agent-tasks/task-a/cancel',
  ]);
  await question('');
  expect(button('停止生成')).toBeTruthy();
  expect(button('停止任务 任务 B')).toBeUndefined();
});

it.each([
  {case:'clears the matching draft for a recovered task',question:'核对原 PDF',found:true,after:''},
  {case:'preserves a different draft when recovering a task',question:'正在写另一条问题',found:true,after:'正在写另一条问题'},
  {case:'blocks a fileless resend while the attachment receipt is unknown',question:'核对原 PDF',found:false,after:'核对原 PDF'},
])('$case', async ({question,found,after}) => {
  const conversationId='c_reload_task';
  const task = {
    id:'recovered-task', identityId:'personal', executor:'platform', conversationId, instructions:'核对原 PDF',
    state:'succeeded', result:'原 PDF 已核对', questions:[], waitingProposalIds:[], canControl:false,
    createdAt:'2026-11-24T00:00:00Z', updatedAt:'2026-11-24T00:01:00Z',
  };
  const requestId='00000000-0000-4000-8000-000000000051';
  sessionStorage.setItem('mist.xiaozhu.conversation:actor:workspace',conversationId);
  sessionStorage.setItem('mist.assistant.conversation:actor:workspace',JSON.stringify({question,selected:[],messages:[]}));
  sessionStorage.setItem('mist.xiaozhu.submissions:actor:workspace',JSON.stringify([['fingerprint',{
    requestId,instructions:task.instructions,locale:'zh-CN',draftKey:JSON.stringify([task.instructions,[]]),
    conversationId,sourceConversationId:conversationId,hasAttachments:true,
  }]]));
  mock.fetch.mockResolvedValue(response({configured:true}));
  mock.api.mockImplementation(async (url: string) => {
    if (url.includes('/agent-identities')) return {items:[{id:'personal',kind:'personal',state:'active'}]};
    if (url.endsWith('/agent-task-capabilities')) return {platformAvailable:true};
    if (url.endsWith('/personal-agent/tasks/receipt/'+requestId)) {
      if (!found) throw Object.assign(new Error('没有原回执'),{status:404});
      return {item:task};
    }
    return {items:[],nextCursor:null};
  });
  await mount();
  if(found){
    expect(host.textContent).toContain('已找回提交的任务');
    expect(host.textContent).toContain('原 PDF 已核对');
    expect(sessionStorage.getItem('mist.xiaozhu.submissions:actor:workspace')).toBeNull();
  }else{
    expect(host.textContent).toContain('提交结果待核对');
    await click('发送');
    expect(host.textContent).toContain('请恢复原附件后重试');
    expect(sessionStorage.getItem('mist.xiaozhu.submissions:actor:workspace')).toContain(requestId);
  }
  expect(host.querySelector('textarea')?.value).toBe(after);
  expect(mock.api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
});

it('recovers an available receipt while another receipt in the same conversation stalls', async()=>{
 vi.useFakeTimers();
 try {
  const conversationId='c_multiple_receipts';
  const first='00000000-0000-4000-8000-000000000061', second='00000000-0000-4000-8000-000000000062';
  const pending=(requestId:string,instructions:string)=>({requestId,instructions,locale:'zh-CN',draftKey:JSON.stringify([instructions,[]]),conversationId,sourceConversationId:conversationId,hasAttachments:false});
  sessionStorage.setItem('mist.xiaozhu.conversation:actor:workspace',conversationId);
  sessionStorage.setItem('mist.assistant.conversation:actor:workspace',JSON.stringify({question:'另外编辑的草稿',selected:[],messages:[]}));
  const key='mist.xiaozhu.submissions:actor:workspace';
  sessionStorage.setItem(key,JSON.stringify([['first',pending(first,'第一笔问题')],['second',pending(second,'第二笔问题')]]));
  mock.fetch.mockResolvedValue(response({configured:true}));
  mock.api.mockImplementation(async(url:string)=>{
   if(url.includes('/agent-identities'))return {items:[{id:'personal',kind:'personal',state:'active'}]};
   if(url.endsWith('/agent-task-capabilities'))return {platformAvailable:true};
   if(url.endsWith('/receipt/'+first))return {item:{id:'first-recovered',identityId:'personal',executor:'platform',conversationId,name:'第一笔问题',instructions:'第一笔问题',state:'succeeded',result:'第一笔已经找回',questions:[],waitingProposalIds:[],createdAt:'2026-11-24T00:00:00Z',updatedAt:'2026-11-24T00:01:00Z'}};
   if(url.endsWith('/receipt/'+second))return new Promise(()=>{});
   return {items:[],nextCursor:null};
  });
  await mount();
  expect(host.textContent).toContain('第一笔已经找回');
  expect(sessionStorage.getItem(key)).not.toContain(first);
  expect(sessionStorage.getItem(key)).toContain(second);
  await act(async()=>vi.advanceTimersByTimeAsync(10_000));
  expect(host.textContent).toContain('第一笔已经找回');
  expect(host.textContent).toContain('提交结果待核对');
  expect(button('核对提交结果')!.disabled).toBe(false);
  expect(host.querySelector('textarea')?.value).toBe('另外编辑的草稿');
  expect(mock.api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
 } finally{vi.useRealTimers();}
});

it.each([false,true])('looks up a lost receipt in place and preserves an edited draft (%s)', async changed=>{
 let posted:any;
 mock.fetch.mockResolvedValue(response({configured:true}));
 mock.api.mockImplementation(async(url:string,init:any)=>{
  if(url.includes('/agent-identities'))return {items:[{id:'personal',kind:'personal',state:'active'}]};
  if(url.endsWith('/agent-task-capabilities'))return {platformAvailable:true};
  if(init?.method==='POST'&&url.endsWith('/personal-agent/tasks')){posted=JSON.parse(init.body);throw new Error('响应连接断开');}
  if(url.includes('/personal-agent/tasks/receipt/')){
   expect(url.endsWith(posted.requestId)).toBe(true);
   return {item:{id:'recovered-inline',identityId:'personal',executor:'platform',conversationId:posted.conversationId,name:'原任务',instructions:posted.instructions,state:'succeeded',result:'核对原报告',createdAt:'2026-11-24T00:00:00Z',updatedAt:'2026-11-24T00:01:00Z',questions:[],waitingProposalIds:[]}};
  }
  return {items:[],nextCursor:null};
 });
 await mount();await question('原问题');await click('发送');
 expect(host.textContent).toContain('提交结果待核对');
 if(changed)await question('修改后的草稿');
 await click('核对提交结果');
 expect(host.textContent).toContain('已找回提交的任务');
 expect(host.textContent).toContain('核对原报告');
 expect((host.querySelector('textarea')as HTMLTextAreaElement).value).toBe(changed?'修改后的草稿':'');
 expect(mock.api.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);
});

it('restores the request, order and original attachment of a failed task for review before resending', async () => {
  const failure = {
    id: '00000000-0000-4000-8000-000000000047',
    identityId: 'personal', executor: 'platform', conversationId: 'c_retry_file',
    instructions: '核对原件\n（引用业务记录：SO-SELECTED · Fixture）',
    state: 'failed', result: '读取暂时失败', questions: [], waitingProposalIds: [], canControl: false,
    createdAt: '2026-11-24T00:00:00Z', updatedAt: '2026-11-24T00:01:00Z',
    intentRefs: [{ kind: 'orders', id: 'order' }],
    attachments: [{ id: '00000000-0000-4000-8000-000000000048', name: 'delivery.pdf', size: 42 }],
  };
  mock.fetch.mockResolvedValue(response({ configured: true }));
  mock.api.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
    if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
    if (init?.method === 'POST') return { item: { ...failure, id: 'retried', state: 'succeeded', result: '原件已读回' } };
    return { items: url.endsWith('/agent-tasks') ? [failure] : [], nextCursor: null };
  });
  try {
    await mount();
    await click('核对原件');
    await question('另一条尚未提交的问题');
    expect(button('重新提问')?.disabled).toBe(true);
    await question('');
    await click('重新提问');
    expect(host.querySelector('textarea')?.value).toBe('核对原件');
    expect(button('移除 SO-SELECTED · Fixture')).toBeTruthy();
    expect(button('移除附件 delivery.pdf')).toBeTruthy();
    expect(mock.api.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    await click('发送');
    const [, init] = mock.api.mock.calls.find(([, opts]) => opts?.method === 'POST')!;
    expect(JSON.parse(init.body)).toMatchObject({
      conversationId: failure.conversationId,
      instructions: failure.instructions,
      intentRefs: failure.intentRefs,
      attachmentRefs: [{ taskId: failure.id, fileId: failure.attachments[0].id }],
    });
  } finally {
    localStorage.removeItem('mist.xiaozhu.conversation:actor:workspace');
  }
});

it('retains the original submission key when checking finds no receipt and the user resends',async()=>{
 const posts:any[]=[];
 mock.fetch.mockResolvedValue(response({configured:true}));
 mock.api.mockImplementation(async(url:string, init:any)=>{
  if(url.includes('/agent-identities'))return {items:[{id:'personal',kind:'personal',state:'active'}]};
  if(url.endsWith('/agent-task-capabilities'))return {platformAvailable:true};
  if(url.includes('/personal-agent/tasks/receipt/')){
   expect(url.endsWith(posts[0].requestId)).toBe(true);
   throw Object.assign(new Error('原回执不存在'),{status:404});
  }
  if(init?.method==='POST'&&url.endsWith('/personal-agent/tasks')){
   posts.push(JSON.parse(init.body));
   if(posts.length===1)throw new Error('请求在落库前断开');
   return {item:{id:'retried-original',identityId:'personal',executor:'platform',conversationId:posts[0].conversationId,name:'原问题',instructions:posts[0].instructions,state:'succeeded',result:'原问题已处理',createdAt:'2026-11-24T00:00:00Z',updatedAt:'2026-11-24T00:01:00Z',questions:[],waitingProposalIds:[]}};
  }
  return {items:[],nextCursor:null};
 });
 await mount();await question('原问题');await click('发送');await click('核对提交结果');
 expect(host.textContent).toContain('暂未查到原提交回执');
 expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('原问题');
 expect(posts).toHaveLength(1);
 await click('发送');
 expect(posts).toHaveLength(2);expect(posts[1]).toEqual(posts[0]);
 expect(host.textContent).toContain('原问题已处理');
 expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
});

it.each([true,false])('finds and downloads an attached original with model availability %s', async available => {
  const original = {
    id: '00000000-0000-4000-8000-000000000041',
    identityId: 'personal', executor: 'platform', conversationId: 'c_attachment',
    instructions: '核对最初的附件', state: 'succeeded', result: '资料已读取',
    questions: [], waitingProposalIds: [], canControl: false,
    createdAt: '2026-11-24T00:00:00Z', updatedAt: '2026-11-24T00:01:00Z',
    attachments: [{ id: '00000000-0000-4000-8000-000000000042', name: 'quantity.xlsx', size: 42 }],
  };
  mock.fetch.mockResolvedValue(response({ configured: true }));
  mock.api.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
    if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: available };
    if (init?.method === 'POST') return { item: { ...original, id: 'follow-up', instructions: '核对第一行表头' } };
    return { items: url.endsWith('/agent-tasks') ? [original] : [], nextCursor: null };
  });
  try {
    mock.workspace.downloadTaskAttachment=vi.fn(async()=>{});
    mock.workspace.readTaskAttachment=vi.fn(()=>new Promise<Blob>(()=>{}));
    await mount();
    await click('核对最初的附件');
    if(available){
      await click('引用附件 quantity.xlsx');
      await click('引用附件 quantity.xlsx');
      expect(Array.from(host.querySelectorAll('button')).filter(button =>
        button.getAttribute('aria-label') === '移除附件 quantity.xlsx')).toHaveLength(1);
      await click('移除附件 quantity.xlsx');
    }
    await click('引用业务记录');
    const menu = document.querySelector('select[aria-label="检索对象"]') as HTMLSelectElement;
    await act(async () => {
      menu.value = 'attachments';
      menu.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const search = document.querySelector('input[aria-label="附件文件名"]') as HTMLInputElement;
    const enterSearch = async (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value);
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await enterSearch('missing');
    expect(document.body.textContent).toContain('没有匹配的附件');
    await enterSearch('QUANTITY');
    const picker=search.closest('[role="dialog"]');
    const preview=picker?.querySelector<HTMLButtonElement>('button[aria-label="预览原附件 quantity.xlsx"]');
    expect(preview).toBeTruthy();
    await act(async()=>preview!.click());
    const viewer=document.querySelector('[data-file-preview="'+original.attachments[0].id+'"]');
    expect(viewer).toBeTruthy();
    expect(mock.workspace.readTaskAttachment).toHaveBeenCalledExactlyOnceWith(original.id,original.attachments[0],expect.objectContaining({signal:expect.any(AbortSignal)}));
    expect(mock.workspace.downloadTaskAttachment).not.toHaveBeenCalled();
    await act(async()=>viewer!.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.click());
    expect(document.querySelector('[data-file-preview]')).toBeNull();
    expect(search.value).toBe('QUANTITY');
    const download=picker?.querySelector<HTMLButtonElement>('button[aria-label="下载原附件 quantity.xlsx"]');
    expect(download).toBeTruthy();
    await act(async()=>download!.click());
    expect(mock.workspace.downloadTaskAttachment).toHaveBeenCalledExactlyOnceWith(original.id,original.attachments[0]);
    const add = picker?.querySelector<HTMLButtonElement>('button[aria-label="引用附件 quantity.xlsx"]');
    expect(add).toBeTruthy();
    if(!available){
      expect(add!.disabled).toBe(true);
      expect(mock.api.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
      return;
    }
    await act(async () => add!.click());
    await click('关闭');
    await question('核对第一行表头');
    await click('发送');
    const [path, init] = mock.api.mock.calls.find(([, opts]) => opts?.method === 'POST')!;
    expect(path).toMatch(/\/personal-agent\/tasks$/);
    expect(typeof init.body).toBe('string');
    expect(JSON.parse(init.body)).toMatchObject({
      conversationId: original.conversationId,
      attachmentRefs: [{ taskId: original.id, fileId: original.attachments[0].id }],
    });
    expect(button('移除附件 quantity.xlsx')).toBeUndefined();
  } finally {
    localStorage.removeItem('mist.xiaozhu.conversation:actor:workspace');
  }
});

it('keeps an unsent question, references and files with their own conversation', async () => {
  const first = {
    id: 'first', identityId: 'personal', executor: 'platform', conversationId: 'c_first',
    instructions: '核对第一单', state: 'succeeded', result: '第一单已读取',
    questions: [], waitingProposalIds: [], canControl: false,
    createdAt: '2026-11-24T00:00:00Z', updatedAt: '2026-11-24T00:01:00Z',
  };
  const second = { ...first, id: 'second', conversationId: 'c_second', instructions: '核对第二单', result: '第二单已读取' };
  mock.fetch.mockResolvedValue(response({ configured: true }));
  mock.api.mockImplementation(async (url: string) => {
    if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
    if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
    return { items: url.endsWith('/agent-tasks') ? [first, second] : [], nextCursor: null };
  });
  try {
    await mount();
    await click('核对第一单');
    await question('第一单的未发送文字');
    await click('引用业务记录');
    await click('加入问题');
    const input = host.querySelector('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: [new File(['first'], 'first.pdf', { type: 'application/pdf' })] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    expect(button('移除附件 first.pdf')).toBeTruthy();
    await click('核对第二单');
    expect(host.querySelector('textarea')!.value).toBe('');
    expect(button('移除附件 first.pdf')).toBeUndefined();
    expect(button('移除 SO-SELECTED · Fixture')).toBeUndefined();
    await question('第二单的未发送文字');
    await click('核对第一单');
    expect(host.querySelector('textarea')!.value).toBe('第一单的未发送文字');
    expect(button('移除附件 first.pdf')).toBeTruthy();
    expect(host.textContent).toContain('已引用 1 / 12 个来源');
    localStorage.setItem('mist.xiaozhu.conversation:actor:workspace', second.conversationId);
    await act(async () => root!.render(view(false)));
    await act(async () => root!.render(view()));
    expect(host.querySelector('textarea')!.value).toBe('第一单的未发送文字');
    expect(button('移除附件 first.pdf')).toBeTruthy();
    await click('核对第二单');
    expect(host.querySelector('textarea')!.value).toBe('第二单的未发送文字');
    expect(mock.api.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);

    const read = mock.api.getMockImplementation()!;
    let finish!: (value: { item: typeof second }) => void;
    const acknowledgement = new Promise<{ item: typeof second }>(resolve => { finish = resolve; });
    mock.api.mockImplementation((url: string, init?: RequestInit) =>
      url.endsWith('/personal-agent/tasks') && init?.method === 'POST' ? acknowledgement : read(url, init));
    await click('发送');
    await click('核对第一单');
    await act(async () => finish({ item: { ...second, id: 'submitted', instructions: '第二单的未发送文字' } }));
    expect(host.querySelector('textarea')!.value).toBe('第一单的未发送文字');
    expect(button('移除附件 first.pdf')).toBeTruthy();
    await click('核对第二单');
    expect(host.querySelector('textarea')!.value).toBe('');
  } finally {
    localStorage.removeItem('mist.xiaozhu.conversation:actor:workspace');
  }
});

it('keeps the same conversation in sync when a paused task is resumed from its drawer', async () => {
  vi.useFakeTimers();
  let acknowledged = false;
  let completed = false;
  let statusReads = 0;
  const paused = {
    id: 'paused-task', name: '核对模拟订单', instructions: '核对模拟订单', conversationId: 'c_resume',
    identityId: 'personal', identityName: '小竹', executor: 'platform', state: 'paused',
    canControl: true, version: 4, questions: [], waitingProposalIds: [], runtimeUsedMs: 0,
    createdAt: '2026-11-24T00:00:00Z', updatedAt: '2026-11-24T00:01:00Z',
  };
  const resumed = { ...paused, state: 'queued', version: 5 };
  const finished = { ...resumed, state: 'succeeded', version: 6, result: '同一订单已核对' };
  try {
    mock.fetch.mockResolvedValue(response({ configured: true }));
    mock.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      if (url.endsWith('/paused-task/resume')) {
        expect(init?.method).toBe('POST');
        acknowledged = true;
        return { item: resumed };
      }
      if (url.endsWith('/paused-task')) {
        statusReads++;
        return { item: completed ? finished : acknowledged ? resumed : paused };
      }
      if (url.includes('/personal-agent/task-access?')) return { restrictedIds: [] };
      return { items: url.endsWith('/agent-tasks') ? [acknowledged ? resumed : paused] : [], nextCursor: null };
    });
    await mount();
    await click('核对模拟订单');
    expect(host.textContent).toContain('已暂停');
    await act(async () => root!.render(view(true, paused.id)));
    await click('继续任务');
    await click('确认');
    expect(acknowledged).toBe(true);
    await act(async () => root!.render(view()));
    expect(host.textContent).not.toContain('已暂停');
    const readsBeforeCompletion = statusReads;
    completed = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(statusReads).toBeGreaterThan(readsBeforeCompletion);
    expect(host.textContent).toContain('同一订单已核对');
    expect(mock.api.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  } finally {
    localStorage.removeItem('mist.xiaozhu.conversation:actor:workspace');
    vi.useRealTimers();
  }
});

it('is the single AI page with no sub-page tabs, and without the task channel offers no task entry',async()=>{
  mock.fetch.mockResolvedValue(response({configured:true,models:['test-model']}));
  await mount();
  expect(host.textContent).not.toContain('我的 Agent');expect(host.textContent).not.toContain('工作助手');
  expect(button('任务')).toBeUndefined();
});
it('retains completed task conversations while the worker is offline and requires a new thread for text-only chat', async () => {
  mock.api.mockImplementation(async (url: string) => {
    if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
    if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: false };
    if (url.endsWith('/agent-tasks')) return { items: [{ id: 'retained', identityId: 'personal', executor: 'platform',
      name: '原业务任务', instructions: '核对历史业务任务', conversationId: 'old-conversation', state: 'succeeded',
      result: '原任务真实读回', checkpoint: '', questions: [], waitingProposalIds: [], version: 4, canControl: false,
      createdAt: '2026-11-07T00:00:00Z', updatedAt: '2026-11-07T01:00:00Z' }], nextCursor: null };
    return { items: [] };
  });
  mock.fetch.mockImplementation(async (url: string) => response(url.endsWith('/status')
    ? { configured: true, models: ['test-model'] }
    : { text: '新的问答结果', mode: 'read_only', revision: 1, sources: [] }));
  await mount();
  expect(button('对话列表')).toBeTruthy();
  await click('核对历史业务任务');
  expect(host.textContent).toContain('原任务真实读回');
  expect(host.textContent).toContain('任务服务暂不可用');
  expect(button('重新提问')).toBeUndefined();
  await question('留到任务服务恢复再问');
  expect(button('发送')!.disabled).toBe(true);
  await click('发送');
  expect(mock.fetch.mock.calls.some(([url])=>String(url).endsWith('/assistant'))).toBe(false);
  await click('新对话');
  await question('新独立问答');
  expect(button('发送')!.disabled).toBe(false);
  await click('发送');
  expect(host.textContent).toContain('新的问答结果');
  expect(mock.workspace.run).not.toHaveBeenCalled();
});

it('shows a task-read failure and preserves the unsent question instead of silently switching to direct model requests',async()=>{
 mock.fetch.mockResolvedValue(response({configured:true,models:['test-model']}));mock.api.mockRejectedValue(new Error('任务列表暂时不可读取'));await mount();await question('保留未发送的问题');expect(host.textContent).toContain('任务列表暂时不可读取');expect(button('重新读取任务')).toBeTruthy();expect(button('发送')!.disabled).toBe(true);await click('发送');expect(mock.fetch.mock.calls.filter(([url])=>!String(url).endsWith('/status'))).toHaveLength(0);expect((host.querySelector('textarea')as HTMLTextAreaElement).value).toBe('保留未发送的问题');
});

it('opens task history while capabilities are pending and retries sending availability independently', async () => {
  vi.useFakeTimers();
  try {
    let capabilityReads = 0;
    mock.fetch.mockResolvedValue(response({ configured: true, models: ['test-model'] }));
    mock.api.mockImplementation(async (url: string) => {
      if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) {
        if (++capabilityReads === 1) return new Promise(() => {});
        return { platformAvailable: true };
      }
      if (url.endsWith('/agent-tasks')) return { items: [{
        id: 'original', identityId: 'personal', executor: 'platform', conversationId: 'history-recovery',
        instructions: '核对原订单记录', state: 'succeeded', result: '原订单结果已恢复',
        questions: [], waitingProposalIds: [], canControl: false,
        createdAt: '2026-11-07T00:00:00Z', updatedAt: '2026-11-07T01:00:00Z',
      }] };
      return { items: [] };
    });
    await mount();
    expect(host.querySelector('[aria-label="正在读取对话"]')).toBeNull();
    await click('核对原订单记录');
    expect(host.textContent).toContain('原订单结果已恢复');
    await question('不能提前发送');
    expect(button('发送')!.disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(host.textContent).toContain('任务服务检查超时');
    expect(host.textContent).toContain('原订单结果已恢复');
    expect(button('发送')!.disabled).toBe(true);
    await click('重新读取任务');
    expect(button('发送')!.disabled).toBe(false);
    expect(host.textContent).not.toContain('任务服务检查超时');
    expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('不能提前发送');
    expect(mock.api.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  } finally {
    localStorage.removeItem('mist.xiaozhu.conversation:actor:workspace');
    vi.useRealTimers();
  }
});

it('retains the answer, references and an unfinished question when returning from a source page',async()=>{
  mock.fetch.mockImplementation(async(url:string)=>response(url.endsWith('/status')?{configured:true,models:['test-model']}:{text:'Answer to retain',mode:'read_only',revision:1,sources:[{id:'orders:order',label:'SO-SELECTED',view:'orders/detail',entityId:'order'}]}));
  await mount(); await click('引用业务记录'); await click('加入问题'); await question('First question'); await click('发送');
  await question('Unfinished follow-up');
  await act(async()=>root!.render(view(false)));
  await act(async()=>root!.render(view(true)));
  expect(host.textContent).toContain('Answer to retain');
  expect(host.textContent).toContain('SO-SELECTED');
  expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Unfinished follow-up');
});

it('clears retained conversation when the authenticated session changes outside the assistant page',async()=>{
  mock.fetch.mockResolvedValue(response({configured:true,models:['test-model']}));
  await mount(); await question('Private account-A question');
  await act(async()=>root!.render(view(false))); mock.sessionKey='session-b'; mock.userId='actor-b';
  await act(async()=>root!.render(view(false))); await act(async()=>root!.render(view(true)));
  expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
  expect(host.textContent).not.toContain('Private account-A question');
});
beforeEach(()=>{mock.api.mockReset();mock.api.mockImplementation(async(url:string)=>{if(url.includes('/agent-identities'))return{items:[]};if(url.includes('/agent-task-capabilities'))return{platformAvailable:false};if(url.endsWith('/agent-tasks'))return{items:[],nextCursor:null};throw new Error('unexpected task API');});(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;sessionStorage.clear();let i=0;const state=createMistState({id:()=>`assistant-ui-${++i}`,now:'2026-10-13T00:00:00Z',actorName:'Test'},'empty');state.orders.push({id:'order',code:'SO-SELECTED',customer:'Fixture',state:'Open',amount:10,currency:'USD'} as any);mock.workspace={state,workspace:{id:'workspace',name:'Test workspace',revision:1},error:'',loading:false,saving:false,pending:null,refresh:vi.fn(),run:vi.fn()};mock.sessionKey='session-a';mock.userId='actor';mock.readOrders=true;mock.roles=[];mock.roleLabels=[];go.mockReset();mock.fetch.mockReset();vi.stubGlobal('fetch',mock.fetch);});
afterEach(async()=>{if(root)await act(async()=>root!.unmount());root=undefined;host?.remove();vi.unstubAllGlobals();});
async function mount(){host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(view()));}
const button=(name:string)=>[...document.querySelectorAll('button')].find(b=>b.textContent?.trim()===name||b.getAttribute('aria-label')===name) as HTMLButtonElement|undefined;
async function click(name:string){const target=button(name);expect(target).toBeTruthy();await act(async()=>target!.click());}
async function question(text:string){const field=host.querySelector('textarea') as HTMLTextAreaElement;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(field,text);field.dispatchEvent(new Event('input',{bubbles:true}));});return field;}
it('submits selected facts to the configured server model without executing a business command',async()=>{mock.fetch.mockImplementation(async(url:string)=>response(url.endsWith('/status')?{configured:true,models:['test-model']}:{text:'Review this suggested next step.',mode:'read_only',revision:2,sources:[{id:'orders:order',entityId:'order',label:'SO-SELECTED',view:'orders/detail'}],modelConfigured:true}));await mount();await click('引用业务记录');await click('加入问题');await question('What is next?');await click('发送');expect(host.textContent).toContain('Review this suggested next step.');const call=mock.fetch.mock.calls.find(([url])=>!String(url).endsWith('/status'));expect(JSON.parse(call![1].body)).toEqual({message:'What is next?',history:[],sourceIds:['orders:order']});expect(call![1].headers['X-Test-Auth']).toBe('authenticated');expect(mock.workspace.run).not.toHaveBeenCalled();await click('SO-SELECTED');expect(go).toHaveBeenCalledWith('orders/detail','order');});
it('retains a question on provider failure and displays a recoverable error',async()=>{mock.fetch.mockImplementation(async(url:string)=>url.endsWith('/status')?response({configured:true,models:['test-model']}):response({error:{message:'Model unavailable'}},false));await mount();const field=await question('Keep this question.');await click('发送');expect(field.value).toBe('Keep this question.');expect(host.textContent).toContain('Model unavailable');expect(mock.workspace.run).not.toHaveBeenCalled();});
it('discards a late answer after the workspace changes',async()=>{let finish!:(value:any)=>void;mock.fetch.mockImplementation((url:string)=>url.endsWith('/status')?Promise.resolve(response({configured:true,models:['test-model']})):new Promise(resolve=>{finish=resolve;}));await mount();await question('Old workspace question');await click('发送');mock.workspace.workspace={id:'new-workspace',name:'New workspace',revision:0};await act(async()=>root!.render(view()));await act(async()=>finish(response({text:'Old private answer',mode:'read_only',revision:1,sources:[],modelConfigured:true})));expect(host.textContent).not.toContain('Old private answer');expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');});
it('shows unconfigured status without sending a model request',async()=>{mock.fetch.mockResolvedValue(response({configured:false,models:[]}));await mount();await question('Local question');expect(button('发送')!.disabled).toBe(true);expect(host.textContent).toContain('生成模型尚未连接');expect(mock.fetch).toHaveBeenCalledTimes(1);});
it('does not expose order records without the order read permission',async()=>{mock.readOrders=false;mock.fetch.mockResolvedValue(response({configured:true,models:['test-model']}));await mount();await click('引用业务记录');expect(document.body.textContent).not.toContain('SO-SELECTED');expect(button('加入问题')).toBeUndefined();expect(document.body.textContent).toContain('无权查看此类记录');});
it('starts only one model request when Send is clicked twice in the same turn',async()=>{let finish!:(result:any)=>void;mock.fetch.mockImplementation((url:string)=>url.endsWith('/status')?Promise.resolve(response({configured:true,models:['test-model']})):new Promise(resolve=>{finish=resolve;}));await mount();await question('One request');const send=button('发送')!;await act(async()=>{send.click();send.click();});expect(mock.fetch.mock.calls.filter(([url])=>!String(url).endsWith('/status'))).toHaveLength(1);await act(async()=>finish(response({text:'One answer',mode:'read_only',revision:1,sources:[]})));expect(host.textContent).toContain('One answer');});
it('rejects model responses with mismatched source identities',async()=>{mock.fetch.mockImplementation(async(url:string)=>response(url.endsWith('/status')?{configured:true,models:['test-model']}:{text:'Untrusted source answer',mode:'read_only',revision:1,sources:[{id:'orders:order',entityId:'another-order',view:'orders/detail',label:'Wrong source'}]}));await mount();await click('引用业务记录');await click('加入问题');await question('Check source');await click('发送');expect(host.textContent).toContain('助手响应格式无效');expect(host.textContent).not.toContain('Untrusted source answer');});
it('saves a reviewed model response only after the user submits the draft form',async()=>{mock.workspace.run.mockResolvedValue({result:{id:'draft'}});mock.fetch.mockImplementation(async(url:string)=>response(url.endsWith('/status')?{configured:true,models:['test-model']}:{text:'Reviewable model draft',mode:'read_only',revision:1,sources:[]}));await mount();await question('Draft a follow up');await click('发送');expect(mock.workspace.run).not.toHaveBeenCalled();await click('保存草稿');const title=document.querySelector('input[aria-label="标题"]') as HTMLInputElement;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(title,'审核后的跟进草稿');title.dispatchEvent(new Event('input',{bubbles:true}));});const save=[...document.querySelectorAll('button')].find(b=>b.textContent==='保存')!;await act(async()=>save.click());expect(mock.workspace.run).toHaveBeenCalledWith({type:'platform.assistant.saveDraft',payload:{title:'审核后的跟进草稿',content:'Reviewable model draft',orderId:''}},{expectedRevision:1});});
it('cancels a pending model call while retaining the original question',async()=>{let signal:AbortSignal|undefined;mock.fetch.mockImplementation((url:string,options:any)=>url.endsWith('/status')?Promise.resolve(response({configured:true,models:['test-model']})):new Promise((_,reject)=>{signal=options.signal;signal!.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'})));}));await mount();const field=await question('Keep after cancellation');await click('发送');await click('停止生成');expect(signal?.aborted).toBe(true);expect(field.value).toBe('Keep after cancellation');expect(mock.workspace.run).not.toHaveBeenCalled();});
it('shows the shared platform model without offering personal connection on the business Q&A page',async()=>{mock.fetch.mockImplementation(async()=>response({configured:true,models:['平台 ChatGPT 订阅 · gpt-6-luna'],mode:'read_only',subscription:{provider:'chatgpt',connected:true}}));await mount();expect(host.textContent).toContain('平台模型已连接');expect(host.textContent).not.toContain('gpt-6-luna');expect(host.textContent).not.toContain('连接我的 ChatGPT 账号');expect(mock.fetch).toHaveBeenCalledTimes(1);});
it('sends with Enter, keeps Shift+Enter for a new line, and fills a suggested prompt',async()=>{mock.fetch.mockImplementation(async(url:string)=>response(url.endsWith('/status')?{configured:true,models:['test-model']}:{text:'Enter answer',mode:'read_only',revision:1,sources:[]}));await mount();await click('哪些订单交期临近，需要优先跟进？');const field=host.querySelector('textarea') as HTMLTextAreaElement;expect(field.value).toBe('哪些订单交期临近，需要优先跟进？');await act(async()=>{field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true}));});expect(mock.fetch.mock.calls.filter(([url])=>!String(url).endsWith('/status'))).toHaveLength(0);await act(async()=>{field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));});expect(host.textContent).toContain('Enter answer');expect(mock.fetch.mock.calls.filter(([url])=>!String(url).endsWith('/status'))).toHaveLength(1);});
it('removes a referenced record from the next question',async()=>{mock.fetch.mockImplementation(async(url:string)=>response(url.endsWith('/status')?{configured:true,models:['test-model']}:{text:'No sources used',mode:'read_only',revision:1,sources:[]}));await mount();await click('引用业务记录');await click('加入问题');expect(host.textContent).toContain('SO-SELECTED · Fixture');await click('移除 SO-SELECTED · Fixture');expect(host.textContent).not.toContain('SO-SELECTED · Fixture');await question('Without sources');await click('发送');const call=mock.fetch.mock.calls.find(([url])=>!String(url).endsWith('/status'));expect(JSON.parse(call![1].body).sourceIds).toEqual([]);});

it('carries the device language in a full-page assistant request without persisting settings',async()=>{localStorage.setItem('bambook.device.locale','"en-US"');mock.fetch.mockImplementation(async(url:string)=>response(url.endsWith('/status')?{configured:true,models:['test-model']}:{text:'English answer',mode:'read_only',revision:1,sources:[]}));try{await mount();await question('Question');await click('Send');const call=mock.fetch.mock.calls.find(([url])=>!String(url).endsWith('/status'));expect(call![1].headers['X-Bambook-Locale']).toBe('en-US');expect(JSON.parse(call![1].body)).not.toHaveProperty('locale');expect(mock.workspace.run).not.toHaveBeenCalled();}finally{localStorage.removeItem('bambook.device.locale');}});

it('works with Xiaozhu as a coworker: a request becomes a platform task whose progress and result stay in the conversation',async()=>{
  let created:any=null,polls=0;
  const idn={id:'pa',kind:'personal',state:'active'};
  mock.fetch.mockResolvedValue(response({configured:false,models:[]}));
  mock.api.mockImplementation(async(url:string,init:any)=>{
    if(init?.method==='POST'){created={id:'t1',identityId:'pa',executor:'platform',name:'q',instructions:JSON.parse(init.body).instructions,conversationId:JSON.parse(init.body).conversationId,state:'queued',version:1,result:'',checkpoint:'',questions:[],waitingProposalIds:[],canControl:true,createdAt:'2026-11-07T00:00:00Z',updatedAt:'2026-11-07T00:00:00Z'};return {item:created};}
    if(url.includes('/agent-identities'))return {items:[idn]};
    if(url.includes('/agent-task-capabilities'))return {platformAvailable:true};
    if(url.endsWith('/agent-tasks'))return {items:created?[created]:[],nextCursor:null};
    if(url.includes('/agent-tasks/t1')){
      polls++;
      if(polls===1)return {item:{...created,state:'running',executionStage:'model',updatedAt:'2026-11-07T00:00:01Z'}};
      return {item:{...created,state:'succeeded',result:'本周有 2 张订单交期临近',version:2,updatedAt:'2026-11-07T00:00:05Z'}};
    }
    throw new Error('unexpected '+url);
  });
  await mount();
  expect(host.textContent).not.toContain('生成模型尚未连接');
  await question('哪些订单交期临近？');await click('发送');
  const post=mock.api.mock.calls.find(([,i])=>i?.method==='POST')!;expect(post[0]).toBe('/api/mist/workspaces/'+mock.workspace.workspace.id+'/personal-agent/tasks');
  expect(JSON.parse(post[1].body).instructions).toBe('哪些订单交期临近？');
  expect(JSON.parse(post[1].body).conversationId).toMatch(/^c_[0-9a-f]{32}$/);
  expect(mock.fetch.mock.calls.some(([u])=>String(u).endsWith('/assistant'))).toBe(false);
  expect(host.textContent).toContain('哪些订单交期临近？');
  expect(host.querySelector('[aria-label="停止生成"]')).not.toBeNull();
  expect(host.textContent).toContain('正在等待模型');
  await act(async()=>{await new Promise(r=>setTimeout(r,3300));});
  expect(host.querySelector('[aria-label="停止生成"]')).toBeNull();
  expect(polls).toBeGreaterThan(0);expect(host.textContent).toContain('本周有 2 张订单交期临近');
  expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
});
function mockTaskStatus(read: (task: Record<string, unknown>) => Promise<unknown>, available=true, terminal=false, activeState = 'paused') {
  const task={id:'existing-task',identityId:'personal',executor:'platform',name:'修改付款条件',instructions:'修改付款条件',
    conversationId:'current-task-conversation',state:terminal?'budget_exhausted':activeState,result:'',checkpoint:'',questions:[],waitingProposalIds:[],
    version:1,canControl:true,createdAt:'2026-11-24T00:00:00Z',updatedAt:'2026-11-24T00:00:00Z'};
  mock.fetch.mockResolvedValue(response({configured:false,models:[]}));
  mock.api.mockImplementation(async(url:string,opts:any)=>{
    if(opts?.method==='POST')throw new Error('task submission captured');
    if(url.includes('/agent-identities'))return {items:[{id:'personal',kind:'personal',state:'active'}]};
    if(url.endsWith('/agent-task-capabilities'))return {platformAvailable:available};
    if(url.endsWith('/agent-tasks'))return {items:terminal?[task,{...task,id:'old-status-echo',name:'完成了没有？',
      instructions:'完成了没有？',state:'succeeded',createdAt:'2026-11-24T00:01:00Z',updatedAt:'2026-11-24T00:01:00Z'}]:[task],nextCursor:null};
    if(url.endsWith('/agent-tasks/existing-task'))return read(task);
    return {items:[]};
  });
}

it('answers a direct status inquiry from the existing task without submitting a new one',async()=>{
  mockTaskStatus(async task=>({item:{...task,state:'waiting_human',waitingProposalIds:['proposal-1'],updatedAt:'2026-11-24T00:00:03Z'}}),false);
  await mount();await click('修改付款条件');
  const field=await question('完成了没有？');await click('发送');
  expect(mock.api.mock.calls.filter(([,opts])=>opts?.method==='POST')).toHaveLength(0);
  expect(mock.api.mock.calls.some(([url])=>url.endsWith('/agent-tasks/existing-task'))).toBe(true);
  expect(host.textContent).toContain('当前任务 · 待我确认');
  expect(field.value).toBe('');
});

it('reads the original task after it reaches the limit, skipping a prior status-only turn',async()=>{
  mockTaskStatus(async task=>({item:task}),true,true);
  await mount();await click('修改付款条件');
  await question('完成了没有？');await click('发送');
  expect(mock.api.mock.calls.filter(([,opts])=>opts?.method==='POST')).toHaveLength(0);
  expect(mock.api.mock.calls.some(([url])=>url.endsWith('/agent-tasks/existing-task'))).toBe(true);
  expect(mock.api.mock.calls.some(([url])=>url.endsWith('/agent-tasks/old-status-echo'))).toBe(false);
  expect(host.textContent).toContain('当前任务 · 达到限额');
});

it('keeps the status question as a draft when the task cannot be read',async()=>{
  mockTaskStatus(async()=>{throw new Error('unavailable');});
  await mount();await click('修改付款条件');
  const field=await question('完成了没有？');await click('发送');
  expect(mock.api.mock.calls.filter(([,opts])=>opts?.method==='POST')).toHaveLength(0);
  expect(host.textContent).toContain('任务暂时无法核对');
  expect(field.value).toBe('完成了没有？');
});

it('leaves a timed out status question ready to retry without creating a task', async () => {
  vi.useFakeTimers();
  let available = false;
  try {
    mockTaskStatus(async task => available ? { item: task } : new Promise(() => {}), false, true);
    await mount();
    await click('修改付款条件');
    const field = await question('完成了没有？');
    await click('发送');

    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(host.textContent).toContain('任务暂时无法核对');
    expect(field.value).toBe('完成了没有？');
    expect(button('发送')?.disabled).toBe(false);

    available = true;
    await click('发送');
    expect(field.value).toBe('');
    expect(host.textContent).toContain('当前任务 · 达到限额');
    expect(mock.api.mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

it('announces a delayed progress read without blocking the composer and shows the recovered result', async () => {
  vi.useFakeTimers();
  let recovered = false;
  try {
    mockTaskStatus(async task => recovered
      ? { item: { ...task, state: 'succeeded', result: '订单核对完成', updatedAt: '2026-11-24T00:00:06Z' } }
      : new Promise(() => {}), true, false, 'running');
    await mount();
    await click('修改付款条件');

    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect([...host.querySelectorAll('[role="status"]')].some(status => status.textContent === '进度暂未更新，正在重试')).toBe(true);
    expect(host.textContent).not.toContain('小竹操作未完成');
    const field = await question('另一件独立的业务');
    expect(button('发送')?.disabled).toBe(false);

    recovered = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(host.textContent).toContain('订单核对完成');
    expect(host.textContent).not.toContain('进度暂未更新，正在重试');
    expect(field.value).toBe('另一件独立的业务');
    expect(mock.api.mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

it('sends a business status question with a source as a new task',async()=>{
  mockTaskStatus(async()=>{throw new Error('unexpected status lookup');});
  await mount();await click('修改付款条件');
  await click('引用业务记录');await click('加入问题');await question('完成了没有？');await click('发送');
  const post=mock.api.mock.calls.find(([,opts])=>opts?.method==='POST');
  expect(post?.[0]).toMatch(/personal-agent\/tasks$/);
  expect(JSON.parse(post?.[1].body).intentRefs).toEqual([{kind:'orders',id:'order'}]);
  expect(mock.api.mock.calls.some(([url])=>url.endsWith('/agent-tasks/existing-task'))).toBe(false);
});

it('sends exact selected identities on the platform path even when two source labels are identical',async()=>{
 mock.fetch.mockResolvedValue(response({configured:true,models:['test-model']}));let posted:any;
 mock.api.mockImplementation(async(url:string,init:any)=>{if(init?.method==='POST'){posted=JSON.parse(init.body);throw new Error('local task capture');}if(url.includes('/agent-identities'))return{items:[{id:'personal',kind:'personal',state:'active'}]};if(url.endsWith('/agent-task-capabilities'))return{platformAvailable:true};return{items:[],nextCursor:null};});
 mock.workspace.state.invoices.push({id:'invoice',code:'SO-SELECTED',customer:'Fixture',amount:10,open:10,currency:'USD'});await mount();await click('引用业务记录');await click('加入问题');const type=document.querySelector<HTMLSelectElement>('select[aria-label="检索对象"]')!;await act(async()=>{type.value='invoices';type.dispatchEvent(new Event('change',{bubbles:true}));});await click('加入问题');await question('核对所选两条资料');await click('发送');expect(posted.intentRefs).toEqual([{kind:'orders',id:'order'},{kind:'invoices',id:'invoice'}]);expect(mock.fetch.mock.calls.some(([url])=>String(url).endsWith('/assistant'))).toBe(false);
});

it('retries a failed automation read and only shows an empty list after success', async () => {
  let unavailable = true;
  mock.api.mockImplementation(async (url: string) => {
    if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
    if (url.endsWith('/agent-automations') && unavailable) throw new Error('规则暂时无法读取');
    return { items: [], nextCursor: null };
  });
  mock.fetch.mockResolvedValue(response({ configured: true, models: ['test-model'] }));
  await mount();
  await click('自动规则');
  expect(document.body.textContent).toContain('规则暂时无法读取');
  expect(document.body.textContent).not.toContain('还没有规则');
  unavailable = false;
  await click('重新读取');
  expect(document.body.textContent).toContain('还没有规则');
  expect(document.body.textContent).not.toContain('规则暂时无法读取');
});

it('preserves carried-over drawer messages instead of showing the empty welcome state when cowork is available', async () => {
  sessionStorage.setItem('mist.assistant.conversation:actor:workspace', JSON.stringify({
    question: '',
    selected: [],
    messages: [
      { role: 'user', content: '抽屉里的提问：本周哪些订单快到期？' },
      { role: 'assistant', content: '目前有 1 张订单将在 3 天内到期。' },
    ],
  }));
  mock.api.mockImplementation(async (url: string) => {
    if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
    return { items: [], nextCursor: null };
  });
  mock.fetch.mockResolvedValue(response({ configured: true, models: ['test-model'] }));
  await mount();
  expect(host.textContent).toContain('抽屉里的提问：本周哪些订单快到期？');
  expect(host.textContent).toContain('目前有 1 张订单将在 3 天内到期。');
  expect(host.querySelector('.mist-xz-empty')).toBeNull();
});

it('switches away from a remembered historical task thread when expanded from the quick drawer', async () => {
  const oldConv = 'c_old_historical_thread';
  sessionStorage.setItem('mist.xiaozhu.conversation:actor:workspace', oldConv);
  sessionStorage.setItem('mist.assistant.conversation:actor:workspace', JSON.stringify({
    question: '',
    selected: [],
    messages: [
      { role: 'user', content: '抽屉刚问的 SO-G-26-002 状态' },
      { role: 'assistant', content: 'SO-G-26-002 已开具国内发票 DVI-26-001。' },
    ],
  }));
  const oldTask = {
    id: 'task-old-1', identityId: 'personal', executor: 'platform', conversationId: oldConv,
    name: '历史旧对话', instructions: '历史旧对话', result: '这是之前的历史旧线程内容', state: 'succeeded',
    canControl: false, waitingProposalIds: [],
    createdAt: '2026-12-01T06:00:00Z', updatedAt: '2026-12-01T06:01:00Z',
  };
  mock.api.mockImplementation(async (url: string) => {
    if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
    return { items: url.endsWith('/agent-tasks') ? [oldTask] : [], nextCursor: null };
  });
  mock.fetch.mockResolvedValue(response({ configured: true, models: ['test-model'] }));
  await act(async () => {
    root = createRoot(host);
    root.render(
      <Nav.Provider value={{ route: { view: 'assistant', section: 'drawer' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
        <AssistantConversationProvider scope={mock.sessionKey + ':' + (mock.workspace.workspace?.id ?? '')} storageScope={mock.userId + ':' + (mock.workspace.workspace?.id ?? '')}>
          <AssistantPage />
        </AssistantConversationProvider>
      </Nav.Provider>
    );
  });
  expect(host.textContent).toContain('抽屉刚问的 SO-G-26-002 状态');
  expect(host.textContent).toContain('SO-G-26-002 已开具国内发票 DVI-26-001。');
  expect(host.textContent).not.toContain('这是之前的历史旧线程内容');
  expect(go).toHaveBeenCalledWith('assistant');
});

it('preserves streamed partial text with stopped status and retry action when the user stops mid-stream', async () => {
  const encoder = new TextEncoder();
  let step = 0;
  mock.fetch.mockImplementation((url: string, init?: RequestInit) => {
    if (url.endsWith('/status')) return Promise.resolve(response({ configured: true, models: ['test-model'] }));
    if (step === 0) {
      return Promise.resolve({
        ok: true,
        headers: { get: (k: string) => k.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null },
        body: {
          getReader: () => ({
            cancel: vi.fn().mockResolvedValue(undefined),
            read: () => {
              if (step === 0) {
                step = 1;
                return Promise.resolve({ done: false, value: encoder.encode('event: delta\ndata: {"chunk":"全屏流式已生成的半截内容"}\n\n') });
              }
              return new Promise((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
              });
            },
          }),
        },
      });
    }
    return Promise.resolve(response({ text: '重试后的完整回答', mode: 'read_only', revision: 1, sources: [] }));
  });

  await mount();
  await question('整理本月交期预警');
  await click('发送');
  expect(host.textContent).toContain('全屏流式已生成的半截内容');
  await click('停止生成');
  expect(host.textContent).toContain('全屏流式已生成的半截内容');
  expect(host.textContent).toContain('已停止生成');
  expect(button('重试此问题')).toBeTruthy();

  await click('重试此问题');
  expect(host.textContent).toContain('重试后的完整回答');
});

it('preserves streamed partial text with disconnect notice and retry button when SSE disconnects before done', async () => {
  const encoder = new TextEncoder();
  let readIndex = 0;
  mock.fetch.mockImplementation((url: string) => {
    if (url.endsWith('/status')) return Promise.resolve(response({ configured: true, models: ['test-model'] }));
    return Promise.resolve({
      ok: true,
      headers: { get: (k: string) => k.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null },
      body: {
        getReader: () => ({
          cancel: vi.fn().mockResolvedValue(undefined),
          read: async () => {
            if (readIndex === 0) {
              readIndex = 1;
              return { done: false, value: encoder.encode('event: delta\ndata: {"chunk":"断连前保留的流式正文"}\n\n') };
            }
            return { done: true, value: undefined };
          },
        }),
      },
    });
  });

  await mount();
  await question('汇总应收账款');
  await click('发送');
  expect(host.textContent).toContain('断连前保留的流式正文');
  expect(host.textContent).toContain('连接中断');
  expect(button('重试此问题')).toBeTruthy();
});

describe('Wave 37 Track 2: on-demand /assistant/status, WeakMap linkRecords cache, rAF delta coalescing & source permission alignment', () => {
  it('skips /assistant/status when cowork.available is true and fetches it on demand when cowork.available is false', async () => {
    mock.fetch.mockResolvedValue(response({ configured: true, models: ['test-model'] }));
    mock.api.mockImplementation(async (url: string) => {
      if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      return { items: [], nextCursor: null };
    });
    await mount();
    expect(mock.fetch.mock.calls.some(([url]) => String(url).endsWith('/assistant/status'))).toBe(false);

    // 卸载并模拟平台任务不可用：按需发起 1 次 /assistant/status 请求
    await act(async () => root!.unmount());
    root = undefined;
    host.remove();
    mock.fetch.mockClear();
    mock.api.mockImplementation(async (url: string) => {
      if (url.includes('/agent-identities')) return { items: [] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: false };
      return { items: [], nextCursor: null };
    });
    await mount();
    expect(mock.fetch.mock.calls.filter(([url]) => String(url).endsWith('/assistant/status'))).toHaveLength(1);
  });

  it('caches compiled RegExp and lookup Map per RecordRef[] identity via WeakMap without recompiling on repeated streaming frames', () => {
    const OriginalRegExp = globalThis.RegExp;
    let compiledRecordPatterns = 0;
    const SpyRegExp = new Proxy(OriginalRegExp, {
      construct(target, args, newTarget) {
        if (typeof args[0] === 'string' && args[0].startsWith('(?<![\\w-])(')) compiledRecordPatterns++;
        return Reflect.construct(target, args, newTarget);
      },
    });
    vi.stubGlobal('RegExp', SpyRegExp);
    try {
      const index: RecordRef[] = [
        { text: 'SO-2026-001', view: 'orders/detail', id: 'o1' },
        { text: 'INV-2026-009', view: 'invoices', id: 'i9' },
      ];
      const r1 = linkRecords('核对 SO-2026-001 与 `SO-2026-001` 链接', index);
      const r2 = linkRecords('再看 INV-2026-009 和 SO-2026-001', index);
      const r3 = linkRecords('```\nSO-2026-001\n```\n外部 SO-2026-001', index);
      expect(r1).toBe('核对 [SO-2026-001](bambook://r/0) 与 `SO-2026-001` 链接');
      expect(r2).toBe('再看 [INV-2026-009](bambook://r/1) 和 [SO-2026-001](bambook://r/0)');
      expect(r3).toBe('```\nSO-2026-001\n```\n外部 [SO-2026-001](bambook://r/0)');
      // 同一不可变 index 引用连续调用 3 次，仅编译 1 次大正则
      expect(compiledRecordPatterns).toBe(1);

      // 相同附件列表变体同样命中缓存，且附件名不被改写为记录链接
      const a1 = linkRecords('文件 SO-2026-001 与 INV-2026-009', index, ['SO-2026-001']);
      const a2 = linkRecords('再次引用 SO-2026-001', index, ['SO-2026-001']);
      expect(a1).toBe('文件 SO-2026-001 与 [INV-2026-009](bambook://r/1)');
      expect(a2).toBe('再次引用 SO-2026-001');
      expect(compiledRecordPatterns).toBe(2);

      // 传入新 index 数组引用后正确重编并命中新编号
      const nextIndex: RecordRef[] = [...index, { text: 'PO-2026-088', view: 'procurement', id: 'p88' }];
      expect(linkRecords('核对 PO-2026-088', nextIndex)).toBe('核对 [PO-2026-088](bambook://r/2)');
      expect(compiledRecordPatterns).toBe(3);
    } finally {
      vi.stubGlobal('RegExp', OriginalRegExp);
    }
  });

  it('coalesces rapid SSE delta chunks per requestAnimationFrame in AssistantPage, cancels pending frame on done/stop, and falls back when rAF is unavailable', async () => {
    const encoder = new TextEncoder();
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    const rafSpy = vi.fn((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    const cancelRafSpy = vi.fn((id: number) => {
      rafQueue.delete(id);
    });
    vi.stubGlobal('requestAnimationFrame', rafSpy);
    vi.stubGlobal('cancelAnimationFrame', cancelRafSpy);

    const flushRaf = async () => {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      await act(async () => {
        for (const [, cb] of entries) cb(performance.now());
      });
    };

    let pushChunk!: (text: string) => void;
    let finishStream!: () => void;
    const queued: Array<{ done: boolean; value?: Uint8Array }> = [];
    let waiter: ((v: { done: boolean; value?: Uint8Array }) => void) | undefined;
    const enqueue = (frame: { done: boolean; value?: Uint8Array }) => {
      if (waiter) { const w = waiter; waiter = undefined; w(frame); }
      else queued.push(frame);
    };
    pushChunk = text => enqueue({ done: false, value: encoder.encode(text) });
    finishStream = () => enqueue({ done: true, value: undefined });

    mock.fetch.mockImplementation((url: string) => {
      if (url.endsWith('/status')) return Promise.resolve(response({ configured: true, models: ['test-model'] }));
      return Promise.resolve({
        ok: true,
        headers: { get: (k: string) => k.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null },
        body: {
          getReader: () => ({
            cancel: vi.fn().mockResolvedValue(undefined),
            read: () => queued.length ? Promise.resolve(queued.shift()!) : new Promise(resolve => { waiter = resolve; }),
          }),
        },
      });
    });

    await mount();
    await question('测试流式合帧');
    await click('发送');

    // 同一帧内连续到达 5 个 delta：首包立即上屏，其余 4 包在 rAF 触发前合并缓冲
    await act(async () => {
      pushChunk(
        'event: delta\ndata: {"chunk":"甲"}\n\n'
        + 'event: delta\ndata: {"chunk":"乙"}\n\n'
        + 'event: delta\ndata: {"chunk":"丙"}\n\n'
        + 'event: delta\ndata: {"chunk":"丁"}\n\n'
        + 'event: delta\ndata: {"chunk":"戊"}\n\n',
      );
    });
    expect(host.textContent).toContain('甲');
    expect(host.textContent).not.toContain('甲乙丙丁戊');
    expect(rafQueue.size).toBeGreaterThan(0);

    // 触发 1 帧 rAF 后，其余 4 包一次性完整渲染
    await flushRaf();
    expect(host.textContent).toContain('甲乙丙丁戊');

    // 再推入一包挂起在帧内，随即 done 到达：必须立刻 cancelAnimationFrame 并同步渲染最终正文
    const cancelsBeforeDone = cancelRafSpy.mock.calls.length;
    await act(async () => {
      pushChunk('event: delta\ndata: {"chunk":"尾包"}\n\nevent: done\ndata: {"mode":"read_only","text":"最终完整正文","revision":2,"sources":[]}\n\n');
      finishStream();
    });
    expect(cancelRafSpy.mock.calls.length).toBeGreaterThan(cancelsBeforeDone);
    expect(host.textContent).toContain('最终完整正文');
    // 即使随后触发任何残留 rAF 也不会覆盖终态正文
    await flushRaf();
    expect(host.textContent).toContain('最终完整正文');

    // 无 requestAnimationFrame 环境下干净回退同步刷新不报错（保留 cancelAnimationFrame 供无关图标组件清理）
    try {
      vi.stubGlobal('requestAnimationFrame', undefined);
      mock.fetch.mockImplementation((url: string) => {
        if (url.endsWith('/status')) return Promise.resolve(response({ configured: true, models: ['test-model'] }));
        let sent = false;
        return Promise.resolve({
          ok: true,
          headers: { get: (k: string) => k.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null },
          body: {
            getReader: () => ({
              cancel: vi.fn().mockResolvedValue(undefined),
              read: async () => {
                if (!sent) {
                  sent = true;
                  return { done: false, value: encoder.encode('event: delta\ndata: {"chunk":"无rAF回退"}\n\nevent: done\ndata: {"mode":"read_only","text":"无rAF完成","revision":2,"sources":[]}\n\n') };
                }
                return { done: true, value: undefined };
              },
            }),
          },
        });
      });
      await question('测试无rAF环境');
      await click('发送');
      expect(host.textContent).toContain('无rAF完成');
    } finally {
      vi.stubGlobal('requestAnimationFrame', rafSpy);
    }
  });

  it('coalesces SSE deltas per rAF in useXiaozhuCowork and cancels pending frames on reset, done, and unmount without reviving stale text', async () => {
    const encoder = new TextEncoder();
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    const rafSpy = vi.fn((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    const cancelRafSpy = vi.fn((id: number) => {
      rafQueue.delete(id);
    });
    vi.stubGlobal('requestAnimationFrame', rafSpy);
    vi.stubGlobal('cancelAnimationFrame', cancelRafSpy);

    const queued: Array<{ done: boolean; value?: Uint8Array }> = [];
    let waiter: ((v: { done: boolean; value?: Uint8Array }) => void) | undefined;
    const pushSse = (text: string) => {
      const frame = { done: false, value: encoder.encode(text) };
      if (waiter) { const w = waiter; waiter = undefined; w(frame); }
      else queued.push(frame);
    };

    const running = {
      id: 'cowork-raf', identityId: 'personal', executor: 'platform', conversationId: 'conv-raf', state: 'running',
      instructions: '合帧测试', result: '', version: 1, createdAt: '2026-12-13T00:00:00Z', updatedAt: '2026-12-13T00:00:00Z',
    };
    mock.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: (k: string) => k.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null },
      body: {
        getReader: () => ({
          cancel: vi.fn().mockResolvedValue(undefined),
          read: () => queued.length ? Promise.resolve(queued.shift()!) : new Promise(resolve => { waiter = resolve; }),
        }),
      },
    });
    mock.api.mockImplementation(async (url: string) => {
      if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      if (url.endsWith('/agent-tasks')) return { items: [running], nextCursor: null };
      if (url.includes('/personal-agent/task-access')) return { restrictedIds: [] };
      return { item: { ...running, state: 'succeeded', result: '已落库终态', version: 2, updatedAt: '2026-12-13T00:00:05Z' } };
    });

    let latest!: ReturnType<typeof useXiaozhuCowork>;
    function Probe() {
      latest = useXiaozhuCowork('workspace', 'session-a:workspace', true, 'conv-raf');
      return null;
    }
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<Probe />));

    // 首包立即上屏，帧内后续多包合并
    await act(async () => {
      pushSse('event: delta\ndata: {"chunk":"一"}\n\nevent: delta\ndata: {"chunk":"二"}\n\nevent: delta\ndata: {"chunk":"三"}\n\n');
    });
    expect(latest.tasks[0]?.streamingResult).toBe('一');

    // 在 rAF 触发前收到 reset：必须立即取消挂起帧且清空，绝不能把「二三」复活到界面！
    const cancelsBeforeReset = cancelRafSpy.mock.calls.length;
    await act(async () => {
      pushSse('event: reset\ndata: {}\n\n');
    });
    expect(cancelRafSpy.mock.calls.length).toBeGreaterThan(cancelsBeforeReset);
    expect(latest.tasks[0]?.streamingResult).toBeUndefined();
    await act(async () => {
      for (const [, cb] of [...rafQueue.entries()]) cb(performance.now());
      rafQueue.clear();
    });
    expect(latest.tasks[0]?.streamingResult).toBeUndefined();

    // 重新流式输出并验证正常合帧 + done 立即清理
    await act(async () => {
      pushSse('event: delta\ndata: {"chunk":"新首"}\n\nevent: delta\ndata: {"chunk":"新尾"}\n\n');
    });
    expect(latest.tasks[0]?.streamingResult).toBe('新首');
    await act(async () => {
      const cbs = [...rafQueue.values()];
      rafQueue.clear();
      for (const cb of cbs) cb(performance.now());
    });
    expect(latest.tasks[0]?.streamingResult).toBe('新首新尾');

    await act(async () => {
      pushSse('event: done\ndata: {"state":"succeeded"}\n\n');
    });
    expect(latest.tasks[0]?.streamingResult).toBeUndefined();
    expect(latest.tasks[0]?.state).toBe('succeeded');

    // 验证无 rAF/cAF 环境下 useXiaozhuCowork 同步回退同样无异常
    await act(async () => root!.unmount());
    vi.stubGlobal('requestAnimationFrame', undefined);
    vi.stubGlobal('cancelAnimationFrame', undefined);
    const noRafQueued: Array<{ done: boolean; value?: Uint8Array }> = [];
    let noRafWaiter: ((v: { done: boolean; value?: Uint8Array }) => void) | undefined;
    const pushNoRaf = (text: string) => {
      const frame = { done: false, value: encoder.encode(text) };
      if (noRafWaiter) { const w = noRafWaiter; noRafWaiter = undefined; w(frame); }
      else noRafQueued.push(frame);
    };
    mock.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: (k: string) => k.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null },
      body: {
        getReader: () => ({
          cancel: vi.fn().mockResolvedValue(undefined),
          read: () => noRafQueued.length ? Promise.resolve(noRafQueued.shift()!) : new Promise(resolve => { noRafWaiter = resolve; }),
        }),
      },
    });
    root = createRoot(host);
    await act(async () => root!.render(<Probe />));
    await act(async () => {
      pushNoRaf('event: delta\ndata: {"chunk":"同步甲"}\n\nevent: delta\ndata: {"chunk":"同步乙"}\n\n');
    });
    expect(latest.tasks[0]?.streamingResult).toBe('同步甲同步乙');
  });

  it('aligns WorkspaceApp resolveCurrentAiSource permissions for samples (products:read) and payment-vouchers (invoices:read + vouchers:read)', () => {
    const state = createMistState({ id: () => 'src-1', now: '2026-12-13T00:00:00Z', actorName: 'Tester' } as any, 'empty');
    state.fulfillment.samples.push({ id: 'smp-1', code: 'SMP-001', name: '头样' } as any);
    state.payables.bills.push({ id: 'ap-1', code: 'AP-001', state: 'open' } as any);
    state.payables.requests.push({ id: 'req-1', code: 'PRQ-001', state: 'pending' } as any);
    state.receipts.push({ id: 'rc-1', code: 'RC-001' } as any);

    const sessionWith = (perms: string[]) => ({
      canAccessView: () => true,
      hasPermission: (scope: string) => perms.includes(scope),
    });

    // 样品页：不再误校验角色矩阵中不存在的 samples:read，对齐后端真实 products:read
    expect(resolveCurrentAiSource({ view: 'samples', id: 'smp-1' }, state, sessionWith(['samples:read']))).toBeNull();
    expect(resolveCurrentAiSource({ view: 'samples', id: 'smp-1' }, state, sessionWith(['products:read']))).toEqual({
      id: 'samples:smp-1',
      label: 'SMP-001 头样',
      view: 'samples',
      entityId: 'smp-1',
    });

    // 收付款页：不再误校验不存在的 finance:read；严格对齐后端 invoices:read + vouchers:read 双权限，缺一不可
    for (const entry of [
      { id: 'ap-1', expectedId: 'payableBills:ap-1', label: 'AP-001' },
      { id: 'req-1', expectedId: 'paymentRequests:req-1', label: 'PRQ-001' },
      { id: 'rc-1', expectedId: 'receipts:rc-1', label: 'RC-001' },
    ]) {
      expect(resolveCurrentAiSource({ view: 'payment-vouchers', id: entry.id }, state, sessionWith(['finance:read']))).toBeNull();
      expect(resolveCurrentAiSource({ view: 'payment-vouchers', id: entry.id }, state, sessionWith(['invoices:read']))).toBeNull();
      expect(resolveCurrentAiSource({ view: 'payment-vouchers', id: entry.id }, state, sessionWith(['vouchers:read']))).toBeNull();
      expect(resolveCurrentAiSource({ view: 'payment-vouchers', id: entry.id }, state, sessionWith(['invoices:read', 'vouchers:read']))).toEqual({
        id: entry.expectedId,
        label: entry.label,
        view: 'payment-vouchers',
        entityId: entry.id,
      });
    }
  });
});

describe('W58 Track B: drawer attachment handoff, offline status banner, expanded citations & role suggestions', () => {
  it('P0-4: preserves carried files and draft text when mounting AssistantPage from floating drawer handoff (section=drawer)', async () => {
    mock.fetch.mockResolvedValue(response({ configured: true, models: ['test-model'] }));
    mock.api.mockImplementation(async (url: string) => {
      if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      return { items: [], nextCursor: null };
    });

    const carriedFile = new File(['hello-pdf'], 'po-draft.pdf', { type: 'application/pdf' });
    const convScope = mock.sessionKey + ':' + (mock.workspace.workspace?.id ?? '');
    let phase: 'seed' | 'drawer' = 'seed';

    function HandoffHarness({ mode }: { mode: 'seed' | 'drawer' }) {
      const conv = useAssistantConversation(convScope);
      React.useEffect(() => {
        if (mode === 'seed') {
          conv.setFiles([carriedFile]);
          conv.setQuestion('帮我核对这份采购合同明细');
        }
      }, [mode]);
      return mode === 'drawer' ? <AssistantPage /> : <div>Workspace</div>;
    }

    const renderHarness = (mode: 'seed' | 'drawer') => (
      <Nav.Provider value={{ route: { view: 'assistant', section: mode === 'drawer' ? 'drawer' : undefined }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
        <AssistantConversationProvider scope={convScope} storageScope={mock.userId + ':' + (mock.workspace.workspace?.id ?? '')}>
          <HandoffHarness mode={mode} />
        </AssistantConversationProvider>
      </Nav.Provider>
    );

    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(renderHarness(phase)));
    phase = 'drawer';
    await act(async () => root!.render(renderHarness(phase)));

    // Carried file and draft question MUST remain intact (not evicted into a ghost inactiveDrafts slot)
    expect(button('移除附件 po-draft.pdf')).toBeTruthy();
    expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('帮我核对这份采购合同明细');
    // Route cleanup replaces section=drawer back to clean assistant route
    expect(go).toHaveBeenCalledWith('assistant');
  });

  it('P0-4: shows explicit Chinese status banner when cowork task service is offline', async () => {
    mock.fetch.mockResolvedValue(response({ configured: true, models: ['test-model'] }));
    mock.api.mockImplementation(async (url: string) => {
      if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: false };
      return { items: [], nextCursor: null };
    });
    await mount();
    expect(host.textContent).toContain('任务服务暂不可用');
  });

  it('P1-4 & P2: exposes expanded citation kinds without breaking task intent refs and tailors starter prompts per role', async () => {
    mock.workspace.state.market.suppliers.push({ id: 'sup-1', code: 'SUP-1', name: '模拟印染厂', type: '面料厂', country: 'CN' } as any);
    mock.workspace.state.platform.fabricCostStandards.push({ id: 'fcs-1', supplierName: '模拟织造厂', version: '2', effectiveFrom: '2026-10-01', active: true } as any);
    mock.roles = ['finance'];
    mock.roleLabels = [{ name: '财务' }];
    mock.fetch.mockResolvedValue(response({ configured: true, models: ['test-model'] }));
    const submittedBodies: any[] = [];
    mock.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      if (init?.method === 'POST' && url.endsWith('/personal-agent/tasks')) {
        const body = JSON.parse(String(init.body));
        submittedBodies.push(body);
        return {
          item: {
            id: 'task-cite-1', identityId: 'personal', executor: 'platform', conversationId: body.conversationId,
            instructions: body.instructions, state: 'queued', version: 1, canControl: true, questions: [], waitingProposalIds: [],
            createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z',
          },
        };
      }
      return { items: [], nextCursor: null };
    });

    await mount();
    // Finance role starter prompt shown on empty page
    expect(host.textContent).toContain('列出未收款发票，按逾期和金额从高到低');

    // Open citation picker -> select expanded "供应商" kind -> add supplier record -> send task without intent-ref validation error
    await click('引用业务记录');
    const kindSelect = document.querySelector<HTMLSelectElement>('[role="dialog"] select')!;
    expect(Array.from(kindSelect.options).map(o => o.value)).toEqual(
      expect.arrayContaining(['suppliers', 'products', 'quotations', 'qcTasks', 'stock', 'shippingPlans', 'fabricCostStandards']),
    );
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(kindSelect, 'suppliers');
      kindSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(document.body.textContent).toContain('模拟印染厂');
    await click('加入问题');
    await click('关闭');

    await question('请核对这家供应商近期待结账款');
    await click('发送');
    expect(submittedBodies).toHaveLength(1);
    expect(submittedBodies[0].instructions).toContain('模拟印染厂');
    expect(submittedBodies[0].intent?.references ?? []).toEqual([]);
  });

  it('catches short-resume rejections, isolates seen state across companies, guards remove/decide locks, and renders — for non-finite quotation total', async () => {
    const convA = 'c_resume_fail';
    const pausedTask = {
      id: 'task-paused-1', identityId: 'personal', executor: 'platform', conversationId: convA,
      name: '核对进度', instructions: '核对进度', state: 'paused', version: 1, canControl: true,
      questions: [], waitingProposalIds: [], createdAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z',
    };
    sessionStorage.setItem('mist.xiaozhu.conversation:actor:workspace', convA);
    mock.workspace.state.market.quotations.push({ id: 'qt-bad', code: 'QT-BAD', status: 'draft', total: undefined, currency: 'USD' } as any);
    mock.fetch.mockResolvedValue(response({ configured: true, models: ['test-model'] }));
    mock.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      if (init?.method === 'POST' && url.endsWith('/task-paused-1/resume')) throw new Error('恢复服务暂不可用');
      if (init?.method === 'POST' && url.endsWith('/agent-conversations')) throw new Error('移除失败请重试');
      return { items: url.endsWith('/agent-tasks') ? [pausedTask] : [], nextCursor: null };
    });

    await mount();
    // 1. 短指令恢复失败应展示错误而非未捕获异常
    await question('继续');
    await click('发送');
    expect(host.textContent).toContain('恢复服务暂不可用');

    // 2. 报价 total 非有限数值显示 — 而非静默 0
    await click('引用业务记录');
    const kindSelect = document.querySelector<HTMLSelectElement>('[role="dialog"] select')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(kindSelect, 'quotations');
      kindSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(document.body.textContent).toContain('QT-BAD');
    expect(document.body.textContent).toContain('草稿 · —');
    expect(document.body.textContent).not.toContain('draft · —');
    expect(document.body.textContent).not.toContain('0.00 USD');
    await click('关闭');

    // 3. 切换公司时不得将旧公司的 seen 写入新公司 localStorage 键
    localStorage.setItem('mist.xiaozhu.seen:actor:workspace', JSON.stringify({ 'c_only_company_a': '2026-12-18T00:00:00Z', [convA]: '2026-12-18T00:00:00Z' }));
    const oldWs = mock.workspace;
    mock.workspace = { ...oldWs, workspace: { ...oldWs.workspace, id: 'workspace-b' } };
    mock.api.mockImplementation(async (url: string) => {
      if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      return { items: url.includes('workspace-b') && url.endsWith('/agent-tasks') ? [{ ...pausedTask, id: 'task-b-1', conversationId: 'c_only_company_b' }] : [], nextCursor: null };
    });
    await act(async () => root!.render(view()));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const rawB = localStorage.getItem('mist.xiaozhu.seen:actor:workspace-b');
    expect(rawB ?? '{}').not.toContain('c_only_company_a');
    expect(rawB ?? '{}').not.toContain(convA);

    // 4. 移除对话失败时确认框保持打开并提示错误，且同步锁防止重复请求
    mock.workspace = oldWs;
    mock.api.mockImplementation(async (url: string) => {
      if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      return { items: url.endsWith('/agent-tasks') ? [pausedTask] : [], nextCursor: null };
    });
    await act(async () => root!.render(view()));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    await click('对话操作');
    await click('从列表移除');
    let rejectMeta!: (err: Error) => void;
    let metaCalls = 0;
    mock.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/agent-conversations') && (init?.method === 'PUT' || init?.method === 'POST' || init?.method === 'PATCH')) {
        metaCalls++;
        return new Promise((_res, rej) => { rejectMeta = rej; });
      }
      if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      return { items: url.endsWith('/agent-tasks') ? [pausedTask] : [], nextCursor: null };
    });
    const removeBtn = Array.from(document.querySelectorAll('[role="dialog"] button')).find(b => b.textContent?.trim() === '移除')!;
    await act(async () => {
      (removeBtn as HTMLButtonElement).click();
      (removeBtn as HTMLButtonElement).click();
    });
    expect(metaCalls).toBe(1);
    await act(async () => { rejectMeta(new Error('移除失败请重试')); });
    const removeDialog = Array.from(document.querySelectorAll('[role="dialog"]')).find(d => d.textContent?.includes('从列表移除这段对话？'));
    expect(removeDialog).toBeTruthy();
    expect(removeDialog?.textContent).toContain('移除失败请重试');
  });

  it('keeps interrupted reply status attached to the right bubble when history exceeds 39 messages', async () => {
    const encoder = new TextEncoder();
    const convKey = 'mist.assistant.conversation:actor:workspace';
    const history = Array.from({ length: 40 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `历史消息-${i}`,
    }));
    sessionStorage.setItem(convKey, JSON.stringify({ question: '', selected: [], messages: history }));
    let readCount = 0;
    let sendCount = 0;
    mock.api.mockResolvedValue({ items: [], nextCursor: null });
    mock.fetch.mockImplementation((url: string) => {
      if (url.endsWith('/status')) return Promise.resolve(response({ configured: true, models: ['test-model'] }));
      sendCount++;
      if (sendCount === 1) {
        readCount = 0;
        return Promise.resolve({
          ok: true,
          headers: { get: (k: string) => k.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null },
          body: {
            getReader: () => ({
              cancel: vi.fn().mockResolvedValue(undefined),
              read: async () => {
                if (readCount++ === 0) return { done: false, value: encoder.encode('event: delta\ndata: {"chunk":"中断气泡正文"}\n\n') };
                return { done: true, value: undefined };
              },
            }),
          },
        });
      }
      return Promise.resolve(response({ text: '后续正常回复', mode: 'read_only', revision: 1, sources: [] }));
    });
    await mount();
    await question('第41轮提问');
    await click('发送');
    // 中断标识必须挂在包含「中断气泡正文」的那个 turn 上
    const turns1 = Array.from(host.querySelectorAll('.mist-xz-turn'));
    const interruptedTurn1 = turns1.find(t => t.textContent?.includes('中断气泡正文'));
    expect(interruptedTurn1?.textContent).toContain('连接中断');

    // 再发一轮（触发 40 条切片前移），中断标识仍须跟着「中断气泡正文」而非错位到「后续正常回复」
    await question('第42轮提问');
    await click('发送');
    const turns2 = Array.from(host.querySelectorAll('.mist-xz-turn'));
    const interruptedTurn2 = turns2.find(t => t.textContent?.includes('中断气泡正文'));
    const normalTurn2 = turns2.find(t => t.textContent?.includes('后续正常回复'));
    expect(interruptedTurn2?.textContent).toContain('连接中断');
    expect(normalTurn2?.textContent).not.toContain('连接中断');
  });

  it('prevents User B from reading User A persisted assistant state even when sessionKey collides', async () => {
    const convA = 'c_user_a_private';
    const requestIdA = '00000000-0000-4000-8000-000000000088';
    mock.userId = 'user-a';
    mock.sessionKey = 'colliding-session';
    sessionStorage.setItem('mist.assistant.conversation:user-a:workspace', JSON.stringify({
      question: '甲的未发送草稿',
      selected: [],
      messages: [{ role: 'user', content: '甲的私密对话内容' }],
    }));
    localStorage.setItem('mist.xiaozhu.conversation:user-a:workspace', convA);
    localStorage.setItem('mist.xiaozhu.seen:user-a:workspace', JSON.stringify({ [convA]: '2026-12-18T00:00:00Z' }));
    sessionStorage.setItem('mist.xiaozhu.submissions:user-a:workspace', JSON.stringify([['fp-a', {
      requestId: requestIdA, instructions: '甲的待核对任务', locale: 'zh-CN',
      draftKey: JSON.stringify(['甲的待核对任务', []]), conversationId: convA,
      sourceConversationId: convA, hasAttachments: false,
    }]]));

    // User B signs in with the exact same sessionKey on a shared device
    mock.userId = 'user-b';
    mock.sessionKey = 'colliding-session';
    mock.fetch.mockResolvedValue(response({ configured: true, models: ['test-model'] }));
    mock.api.mockImplementation(async (url: string) => {
      if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      return { items: [], nextCursor: null };
    });

    try {
      await mount();
      expect(host.textContent).not.toContain('甲的私密对话内容');
      expect(host.textContent).not.toContain('提交结果待核对');
      expect(host.querySelector('textarea')?.value).toBe('');
      expect(sessionStorage.getItem('mist.xiaozhu.conversation:user-b:workspace')).not.toBe(convA);
      expect(localStorage.getItem('mist.xiaozhu.conversation:user-b:workspace')).not.toBe(convA);
      expect(mock.api.mock.calls.some(([url]) => String(url).includes(requestIdA))).toBe(false);
    } finally {
      localStorage.removeItem('mist.xiaozhu.conversation:user-a:workspace');
      localStorage.removeItem('mist.xiaozhu.conversation:user-b:workspace');
      localStorage.removeItem('mist.xiaozhu.seen:user-a:workspace');
      localStorage.removeItem('mist.xiaozhu.seen:user-b:workspace');
      mock.userId = 'actor';
      mock.sessionKey = 'session-a';
    }
  });

  it('restores user input on invalidDonePayload SSE response', async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('event: delta\ndata: {"chunk":"半截内容"}\n\n'));
        controller.enqueue(encoder.encode('event: done\ndata: {"invalid":true}\n\n'));
        controller.close();
      },
    });
    mock.fetch.mockImplementation(async (url: string) => {
      if (String(url).includes('/assistant/status')) return response({ configured: true, models: ['test-model'] });
      return { ok: true, headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'text/event-stream' : null) }, body };
    });
    mock.api.mockImplementation(async (url: string) => {
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: false };
      return { items: [], nextCursor: null };
    });
    await mount();
    const textarea = host.querySelector('textarea') as HTMLTextAreaElement;
    await question('核对这笔无效回包的提问');
    await click('发送');
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(textarea.value).toBe('核对这笔无效回包的提问');
    expect(host.textContent).toContain('助手响应格式无效');
  });

  it('aborts direct /assistant SSE after 45s idle timeout and restores input', async () => {
    vi.useFakeTimers();
    try {
      const body = new ReadableStream<Uint8Array>({
        start() { /* intentionally stalls with no chunks */ },
      });
      mock.fetch.mockImplementation(async (url: string) => {
        if (String(url).includes('/assistant/status')) return response({ configured: true, models: ['test-model'] });
        return { ok: true, headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'text/event-stream' : null) }, body };
      });
      mock.api.mockImplementation(async (url: string) => {
        if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: false };
        return { items: [], nextCursor: null };
      });
      await mount();
      const textarea = host.querySelector('textarea') as HTMLTextAreaElement;
      await question('等待超时的提问');
      await click('发送');
      await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(textarea.value).toBe('等待超时的提问');
      expect(host.textContent).toContain('连接中断，回复未完成');
    } finally {
      vi.useRealTimers();
    }
  });

  it('formats assistant error notices cleanly across empty, punctuated, zh-CN, and en-US fallback cases', async () => {
    const i18n = await import('../../../../../services/interfaceLanguage');
    const { formatAssistantErrorNotice } = await import('./AssistantPage');
    const localeSpy = vi.spyOn(i18n, 'interfaceLocale');
    const textSpy = vi.spyOn(i18n, 'uiText');
    try {
      localeSpy.mockReturnValue('zh-CN');
      textSpy.mockImplementation((s: any) => s);
      expect(formatAssistantErrorNotice('模型调用失败')).toBe('模型调用失败。问题已保留，可直接重试。');
      expect(formatAssistantErrorNotice('请重试。')).toBe('请重试。问题已保留，可直接重试。');
      expect(formatAssistantErrorNotice('   ')).toBe('问题已保留，可直接重试。');

      localeSpy.mockReturnValue('en-US');
      // Only legacy leading-period key loaded
      textSpy.mockImplementation((s: any) => {
        if (s === '模型调用失败') return 'Model request failed.';
        if (s === '。问题已保留，可直接重试。') return 'The question has been saved, you can retry directly.';
        return s;
      });
      expect(formatAssistantErrorNotice('模型调用失败')).toBe('Model request failed. The question has been saved, you can retry directly.');
      expect(formatAssistantErrorNotice('')).toBe('The question has been saved, you can retry directly.');

      // Neither EN key loaded yet -> never inject leading Chinese period
      textSpy.mockImplementation((s: any) => (s === '模型调用失败' ? 'Model request failed.' : s));
      expect(formatAssistantErrorNotice('模型调用失败')).toBe('Model request failed. 问题已保留，可直接重试。');
      expect(formatAssistantErrorNotice('  ')).toBe('问题已保留，可直接重试。');
    } finally {
      localeSpy.mockRestore();
      textSpy.mockRestore();
    }
  });

  it('W109: aborts in-flight SSE on openConversation, blocks true same-ID A->B->A stale rAF/done writes', async () => {
    const encoder = new TextEncoder();
    const convA = 'c_w109_sse_a';
    const convB = 'c_w109_sse_b';
    const storageKey = 'mist.xiaozhu.conversation:actor:workspace';
    sessionStorage.setItem(storageKey, convA);
    const taskB = {
      id: 'task-w109-b', identityId: 'personal', executor: 'platform', conversationId: convB,
      name: '会话B', instructions: '会话B内容', result: '会话B历史结果', state: 'succeeded',
      canControl: false, waitingProposalIds: [],
      createdAt: '2026-12-01T02:00:00Z', updatedAt: '2026-12-01T02:01:00Z',
    };
    const originTaskA = {
      id: 'task-origin-a', identityId: 'personal', executor: 'platform', conversationId: convA,
      name: '原会话A', instructions: '原会话A内容', result: '原会话A历史结果', state: 'succeeded',
      canControl: false, waitingProposalIds: [],
      createdAt: '2026-12-01T01:00:00Z', updatedAt: '2026-12-01T01:01:00Z',
    };

    const abortedSignals: boolean[] = [];
    let pushDone!: () => void;
    let finishStream!: () => void;
    let streamCount = 0;

    mock.api.mockImplementation(async (url: string) => {
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: false };
      if (url.endsWith('/agent-tasks/task-origin-a')) return { item: originTaskA };
      if (url.endsWith('/agent-tasks')) return { items: [taskB], nextCursor: null };
      return { items: [], nextCursor: null };
    });

    mock.fetch.mockImplementation((url: string, init?: RequestInit) => {
      if (String(url).includes('/assistant/status')) return Promise.resolve(response({ configured: true, models: ['test-model'] }));
      const idx = streamCount++;
      const signal = init?.signal;
      abortedSignals[idx] = false;
      signal?.addEventListener('abort', () => { abortedSignals[idx] = true; }, { once: true });
      let step = 0;
      return Promise.resolve({
        ok: true,
        headers: { get: (k: string) => k.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null },
        body: {
          getReader: () => ({
            cancel: vi.fn().mockResolvedValue(undefined),
            read: () => {
              if (step === 0) {
                step = 1;
                return Promise.resolve({ done: false, value: encoder.encode('event: delta\ndata: {"chunk":"旧会话流式片段"}\n\n') });
              }
              if (step === 1) {
                step = 2;
                return new Promise<ReadableStreamReadResult<Uint8Array>>(resolve => {
                  pushDone = () => resolve({
                    done: false,
                    value: encoder.encode('event: done\ndata: {"text":"旧流迟到的最终回复","mode":"read_only","revision":1,"sources":[]}\n\n'),
                  });
                });
              }
              return new Promise<ReadableStreamReadResult<Uint8Array>>(resolve => {
                finishStream = () => resolve({ done: true, value: undefined });
              });
            },
          }),
        },
      });
    });

    const rafCallbacks: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = (cb: FrameRequestCallback) => { rafCallbacks.push(cb); return rafCallbacks.length; };
    window.cancelAnimationFrame = () => {};

    try {
      await mount();
      // Start SSE in exact convA (no tasks in convA -> direct SSE path)
      expect(sessionStorage.getItem(storageKey)).toBe(convA);
      await question('触发ABA旧流');
      await click('发送');
      expect(host.textContent).toContain('旧会话流式片段');
      const capturedRafs = [...rafCallbacks];

      // A -> B: aborts stream and clears active controller
      const convBButton = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('会话B'));
      expect(convBButton).toBeTruthy();
      await act(async () => { convBButton!.click(); });
      expect(abortedSignals[0]).toBe(true);
      expect(sessionStorage.getItem(storageKey)).toBe(convB);

      // B -> A (TRUE same conversation ID via task-origin)
      await act(async () => root!.render(view(true, 'task-origin-a', 'task-origin')));
      expect(sessionStorage.getItem(storageKey)).toBe(convA);
      expect(host.textContent).toContain('原会话A历史结果');

      // Fire stale rAF frames + stale done + close while back on convA
      await act(async () => {
        for (const cb of capturedRafs) cb(performance.now());
        pushDone?.();
        await Promise.resolve();
        await Promise.resolve();
      });
      await act(async () => {
        finishStream?.();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(host.textContent).not.toContain('旧流迟到的最终回复');
      expect(host.querySelector('textarea')?.disabled).toBe(false);
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
    }
  });

  it('W109: handles already-mounted drawerExpand by clearing old messages/draft and preserving incoming drawer draft/files', async () => {
    const convOld = 'c_w109_drawer_old';
    sessionStorage.setItem('mist.xiaozhu.conversation:actor:workspace', convOld);
    sessionStorage.setItem('mist.assistant.conversation:actor:workspace', JSON.stringify({
      question: '旧会话草稿',
      selected: [],
      messages: [{ role: 'user', content: '旧会话消息内容' }, { role: 'assistant', content: '旧会话回复内容' }],
    }));
    mock.fetch.mockResolvedValue(response({ configured: true, models: ['test-model'] }));
    mock.api.mockImplementation(async (url: string) => {
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: false };
      return { items: [], nextCursor: null };
    });

    let captured!: ReturnType<typeof useAssistantConversation>;
    const Probe = () => {
      captured = useAssistantConversation(mock.sessionKey + ':' + (mock.workspace.workspace?.id ?? ''), mock.userId + ':' + (mock.workspace.workspace?.id ?? ''));
      return null;
    };
    const renderRoute = (section?: string) => (
      <Nav.Provider value={{ route: { view: 'assistant', ...(section ? { section } : {}) }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
        <AssistantConversationProvider scope={mock.sessionKey + ':' + (mock.workspace.workspace?.id ?? '')} storageScope={mock.userId + ':' + (mock.workspace.workspace?.id ?? '')}>
          <Probe />
          <AssistantPage />
        </AssistantConversationProvider>
      </Nav.Provider>
    );

    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(renderRoute()));
    expect(host.textContent).toContain('旧会话消息内容');
    expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('旧会话草稿');

    // Subcase A: drawerExpand without new draft -> clears old messages and moves old draft away
    await act(async () => root!.render(renderRoute('drawer')));
    expect(host.textContent).not.toContain('旧会话消息内容');
    expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
    expect(go).toHaveBeenCalledWith('assistant');

    // Reset back to non-drawer with old message + old draft
    await act(async () => {
      captured.setMessages([{ role: 'user', content: '上一轮旧消息' }]);
      captured.setQuestion('上一轮旧草稿');
      root!.render(renderRoute());
    });
    expect(host.textContent).toContain('上一轮旧消息');

    // Subcase B: drawerExpand with newly attached file & draft text in the same commit -> clears old messages, preserves incoming file + draft
    const incomingFile = new File(['pdf-bytes'], '浮窗刚附带.pdf', { type: 'application/pdf' });
    await act(async () => {
      captured.setFiles([incomingFile]);
      captured.setQuestion('浮窗刚输入的问题');
      root!.render(renderRoute('drawer'));
    });
    expect(host.textContent).not.toContain('上一轮旧消息');
    expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('浮窗刚输入的问题');
    expect(host.textContent).toContain('浮窗刚附带.pdf');

    // Subcase C: drawerExpand appends drawer message onto existing prefix -> strips old prefix and keeps drawer message
    await act(async () => {
      captured.setMessages([{ role: 'user', content: '更早旧消息' }]);
      root!.render(renderRoute());
    });
    await act(async () => {
      captured.setMessages(old => [...old, { role: 'user', content: '悬浮窗新追问' }]);
      root!.render(renderRoute('drawer'));
    });
    expect(host.textContent).not.toContain('更早旧消息');
    expect(host.textContent).toContain('悬浮窗新追问');

    // Subcase D: 40-message .slice(-40) truncation on drawerExpand -> strips all 38 remaining old messages, keeps only drawer messages
    const fortyOld = Array.from({ length: 40 }, (_, i) => ({ role: 'user' as const, content: `截断前旧消息-${i}` }));
    await act(async () => {
      captured.setMessages(fortyOld);
      captured.setSelected([{ id: 'orders:stale-1', label: '旧引用订单' }]);
      captured.setAttachmentRefs([{ taskId: 't-old', fileId: 'f-old', name: '旧附件引用.pdf', size: 1234 }]);
      root!.render(renderRoute());
    });
    expect(host.textContent).toContain('截断前旧消息-39');
    expect(host.textContent).toContain('旧引用订单');
    const drawerPdf = new File(['new-pdf'], '新浮窗附件.pdf', { type: 'application/pdf' });
    await act(async () => {
      captured.setFiles([drawerPdf]);
      captured.setMessages(old => [...old, { role: 'user', content: '截断后新消息-A' }, { role: 'assistant', content: '截断后新回复-B' }]);
      root!.render(renderRoute('drawer'));
    });
    expect(host.textContent).not.toContain('截断前旧消息-2');
    expect(host.textContent).not.toContain('截断前旧消息-39');
    expect(host.textContent).toContain('截断后新消息-A');
    expect(host.textContent).toContain('截断后新回复-B');
    // Unchanged stale selected / attachmentRefs cleared while new drawer file is kept
    expect(host.textContent).toContain('新浮窗附件.pdf');
    expect(host.textContent).not.toContain('旧引用订单');
    expect(host.textContent).not.toContain('旧附件引用.pdf');
  });

  it('W109: resets atBottom when switching conversations after scrolling up', async () => {
    const convA = 'c_w109_scroll_a';
    const convB = 'c_w109_scroll_b';
    sessionStorage.setItem('mist.xiaozhu.conversation:actor:workspace', convA);
    const taskA = {
      id: 'task-scroll-a', identityId: 'personal', executor: 'platform', conversationId: convA,
      name: '滚动会话A', instructions: '滚动会话A', result: '内容A', state: 'succeeded',
      canControl: false, waitingProposalIds: [],
      createdAt: '2026-12-01T01:00:00Z', updatedAt: '2026-12-01T01:01:00Z',
    };
    const taskB = {
      id: 'task-scroll-b', identityId: 'personal', executor: 'platform', conversationId: convB,
      name: '滚动会话B', instructions: '滚动会话B', result: '内容B', state: 'succeeded',
      canControl: false, waitingProposalIds: [],
      createdAt: '2026-12-01T02:00:00Z', updatedAt: '2026-12-01T02:01:00Z',
    };
    mock.fetch.mockResolvedValue(response({ configured: true, models: ['test-model'] }));
    mock.api.mockImplementation(async (url: string) => {
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      if (url.endsWith('/agent-tasks')) return { items: [taskA, taskB], nextCursor: null };
      return { items: [], nextCursor: null };
    });

    await mount();
    const scrollEl = host.querySelector('.mist-xz-scroll') as HTMLDivElement;
    Object.defineProperty(scrollEl, 'scrollHeight', { configurable: true, value: 1200 });
    Object.defineProperty(scrollEl, 'clientHeight', { configurable: true, value: 400 });
    Object.defineProperty(scrollEl, 'scrollTop', { configurable: true, writable: true, value: 100 });
    await act(async () => { scrollEl.dispatchEvent(new Event('scroll')); });
    expect(button('回到最新')).toBeTruthy();

    const convBButton = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('滚动会话B'));
    expect(convBButton).toBeTruthy();
    await act(async () => { convBButton!.click(); });
    expect(button('回到最新')).toBeFalsy();
  });

  it('W109: shows attachment validation errors separately without appending the retry suffix', async () => {
    mock.fetch.mockResolvedValue(response({ configured: true, models: ['test-model'] }));
    mock.api.mockImplementation(async (url: string) => {
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      return { items: [], nextCursor: null };
    });
    await mount();
    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement;

    // Unsupported extension
    const badFile = new File(['exe'], 'virus.exe', { type: 'application/octet-stream' });
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [badFile] });
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(host.textContent).toContain('请选择图片、PDF、Excel 或其他受支持的文档');
    expect(host.textContent).not.toContain('问题已保留，可直接重试。');

    // Too many files clears previous type error and shows limit message cleanly
    const sevenFiles = Array.from({ length: 7 }, (_, i) => new File(['ok'], `doc-${i}.pdf`, { type: 'application/pdf' }));
    Object.defineProperty(fileInput, 'files', { configurable: true, value: sevenFiles });
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(host.textContent).toContain('最多 6 个附件，单个不超过 8 MiB，总计不超过 24 MiB');
    expect(host.textContent).not.toContain('问题已保留，可直接重试。');

    // Valid file clears attachment error
    const goodFile = new File(['ok'], 'valid.pdf', { type: 'application/pdf' });
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [goodFile] });
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(host.textContent).not.toContain('最多 6 个附件，单个不超过 8 MiB，总计不超过 24 MiB');
    expect(host.textContent).toContain('valid.pdf');
  });

  it('W122 S13: allows concurrent cowork.send across conversations without silent drops or stale cross-writes', async () => {
    const convA = 'c_w122_s13_a';
    const convB = 'c_w122_s13_b';
    sessionStorage.setItem('mist.xiaozhu.conversation:actor:workspace', convA);
    const taskA = {
      id: 'task-s13-a', identityId: 'personal', executor: 'platform', conversationId: convA,
      name: '会话A', instructions: '会话A问题', result: '会话A结果', state: 'succeeded',
      canControl: false, waitingProposalIds: [],
      createdAt: '2026-12-01T01:00:00Z', updatedAt: '2026-12-01T01:01:00Z',
    };
    const taskB = {
      id: 'task-s13-b', identityId: 'personal', executor: 'platform', conversationId: convB,
      name: '会话B', instructions: '会话B问题', result: '会话B结果', state: 'succeeded',
      canControl: false, waitingProposalIds: [],
      createdAt: '2026-12-01T02:00:00Z', updatedAt: '2026-12-01T02:01:00Z',
    };
    const pendingPosts: Array<{ resolve: (val: unknown) => void; reject: (err: Error) => void; body: any; signal?: AbortSignal | null }> = [];
    mock.fetch.mockResolvedValue(response({ configured: true, models: ['test-model'] }));
    mock.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      if (init?.method === 'POST' && url.endsWith('/personal-agent/tasks')) {
        const body = JSON.parse(String(init.body));
        return new Promise((resolve, reject) => {
          pendingPosts.push({ resolve, reject, body, signal: init.signal });
        });
      }
      return { items: url.endsWith('/agent-tasks') ? [taskA, taskB] : [], nextCursor: null };
    });

    await mount();
    await question('来自会话A的在途提问');
    await click('发送');
    expect(pendingPosts).toHaveLength(1);
    expect(pendingPosts[0].body.conversationId).toBe(convA);
    expect((host.querySelector('textarea') as HTMLTextAreaElement).disabled).toBe(true);

    // Switch A -> B while A's POST is STILL pending (must NOT abort A!)
    const convBButton = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('会话B'));
    expect(convBButton).toBeTruthy();
    await act(async () => { convBButton!.click(); });
    expect(pendingPosts[0].signal?.aborted).toBe(false);

    // B must be unlocked immediately and accept a concurrent POST
    const fieldB = host.querySelector('textarea') as HTMLTextAreaElement;
    expect(fieldB.disabled).toBe(false);
    await question('会话B并发提问');
    await click('发送');
    expect(pendingPosts).toHaveLength(2);
    expect(pendingPosts[1].body.conversationId).toBe(convB);
    expect((host.querySelector('textarea') as HTMLTextAreaElement).disabled).toBe(true);

    // While both are in-flight, switching back to A reflects A's own busy state
    const convAButton = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('会话A'));
    await act(async () => { convAButton!.click(); });
    expect((host.querySelector('textarea') as HTMLTextAreaElement).disabled).toBe(true);

    // Switch back to B, resolve A late: B stays intact and A's task lands in A
    await act(async () => { convBButton!.click(); });
    await act(async () => {
      pendingPosts[0].resolve({
        item: {
          ...taskA,
          id: 'task-s13-late-a',
          conversationId: convA,
          instructions: '来自会话A的在途提问',
          result: 'A迟到回复',
        },
      });
    });
    expect(host.textContent).toContain('会话B结果');
    expect(host.textContent).not.toContain('A迟到回复');

    // Now test newConversation() unlocking when B's POST rejects later
    await click('新对话');
    expect((host.querySelector('textarea') as HTMLTextAreaElement).disabled).toBe(false);
    await question('新会话草稿');
    await act(async () => {
      pendingPosts[1].reject(new Error('旧会话迟到报错'));
    });
    expect(host.textContent).not.toContain('旧会话迟到报错');
    expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('新会话草稿');
  });

  it('W122 BLOCKER-2: late cowork.send success does not wipe a newer draft edited after returning to A', async () => {
    const convA = 'c_w122_draft_a';
    const convB = 'c_w122_draft_b';
    sessionStorage.setItem('mist.xiaozhu.conversation:actor:workspace', convA);
    const taskA = {
      id: 'task-draft-a', identityId: 'personal', executor: 'platform', conversationId: convA,
      name: '草稿会话A', instructions: 'A历史', result: 'A回复', state: 'succeeded',
      canControl: false, waitingProposalIds: [],
      createdAt: '2026-12-01T01:00:00Z', updatedAt: '2026-12-01T01:01:00Z',
    };
    const taskB = {
      id: 'task-draft-b', identityId: 'personal', executor: 'platform', conversationId: convB,
      name: '草稿会话B', instructions: 'B历史', result: 'B回复', state: 'succeeded',
      canControl: false, waitingProposalIds: [],
      createdAt: '2026-12-01T02:00:00Z', updatedAt: '2026-12-01T02:01:00Z',
    };
    let resolveA!: (val: unknown) => void;
    mock.fetch.mockResolvedValue(response({ configured: true, models: ['test-model'] }));
    mock.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      if (init?.method === 'POST' && url.endsWith('/personal-agent/tasks')) {
        return new Promise(resolve => { resolveA = resolve; });
      }
      return { items: url.endsWith('/agent-tasks') ? [taskA, taskB] : [], nextCursor: null };
    });

    await mount();
    await question('问题1');
    await click('发送');
    // A -> B
    const convBButton = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('B历史'))!;
    await act(async () => { convBButton.click(); });
    // B -> A, overwrite draft with 问题2
    const convAButton = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('A历史'))!;
    await act(async () => { convAButton.click(); });
    await question('问题2');
    // A -> B
    await act(async () => { convBButton.click(); });
    // Late success for 问题1
    await act(async () => {
      resolveA({
        item: {
          ...taskA,
          id: 'task-draft-a1',
          conversationId: convA,
          instructions: '问题1',
          result: '问题1回复',
        },
      });
    });
    // B -> A: 问题2 must still be preserved!
    await act(async () => { convAButton.click(); });
    expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('问题2');
  });

  it('W122 S14: localizes stock unit via uiUnit, maps raw enums to labels, and re-translates errors live on locale switch', async () => {
    await ensureEnglishCatalogue();
    await act(async () => { setInterfaceLanguage('en-US'); });
    try {
      mock.workspace.state.market = {
        ...mock.workspace.state.market,
        quotations: [{ id: 'qt-en', code: 'QT-EN', status: 'Draft', total: 100, currency: 'USD' } as any],
        suppliers: [{ id: 'sup-en', code: 'SUP-1', name: 'Test Mill', type: '面料厂', country: 'CN' } as any],
      };
      mock.workspace.state.fulfillment = {
        ...mock.workspace.state.fulfillment,
        stock: [
          { id: 'stk-1', name: 'Test Button', batchNumber: 'B-001', available: 10, quantity: 20, unit: '个', location: 'A1' },
        ],
        qcTasks: [
          { id: 'qc-1', code: 'QC-1', factory: 'Factory A', state: 'pending', due: '2026-12-25' } as any,
        ],
        shipments: [
          { id: 'sh-1', code: 'SH-1', customer: 'Cust A', state: 'preparing' } as any,
        ],
        shippingPlans: [
          { id: 'sp-1', code: 'SP-1', customer: 'Cust A', targetDate: '2026-12-30', state: 'planned' } as any,
        ],
      };
      mock.fetch.mockResolvedValue(response({ configured: true, models: ['test-model'] }));
      mock.api.mockImplementation(async (url: string) => {
        if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
        return { items: [], nextCursor: null };
      });
      await mount();

      // Attachment error localized in EN, then dynamically switches back to ZH on locale change
      const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement;
      const badFile = new File(['exe'], 'virus.exe', { type: 'application/octet-stream' });
      Object.defineProperty(fileInput, 'files', { configurable: true, value: [badFile] });
      await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })); });
      expect(host.textContent).toContain('Choose an image, PDF, Excel workbook, or another supported document');

      const attachBtn = host.querySelector('button[aria-label="Reference business records"]') as HTMLButtonElement;
      expect(attachBtn).toBeTruthy();
      await act(async () => { attachBtn.click(); });
      const select = Array.from(document.querySelectorAll('select')).find(s => Array.from(s.options).some(o => o.value === 'stock'))!;
      const pickKind = async (kind: string) => {
        await act(async () => {
          select.value = kind;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        });
      };

      // Stock unit 个 -> pcs
      await pickKind('stock');
      expect(document.body.textContent).toContain('10/20 pcs · A1');

      // No raw enum leaks in EN mode (values mapped to Chinese labels before uiText)
      await pickKind('qcTasks');
      expect(document.body.textContent).toContain('QC-1');
      expect(document.body.textContent).not.toContain(' · pending · ');
      await pickKind('shipments');
      expect(document.body.textContent).toContain('SH-1');
      expect(document.body.textContent).not.toContain('preparing');
      await pickKind('shippingPlans');
      expect(document.body.textContent).toContain('SP-1');
      expect(document.body.textContent).not.toContain('planned');
      await pickKind('quotations');
      expect(document.body.textContent).toContain('QT-EN');
      expect(document.body.textContent).toContain('Draft · 100.00 USD');

      // Switch EN -> ZH: error banner and Chinese labels update live
      await act(async () => { setInterfaceLanguage('zh-CN'); });
      expect(host.textContent).toContain('请选择图片、PDF、Excel 或其他受支持的文档');
      expect(document.body.textContent).toContain('草稿 · 100.00 USD');
      await pickKind('qcTasks');
      expect(document.body.textContent).toContain('待认领');
      await pickKind('shipments');
      expect(document.body.textContent).toContain('单证处理中');
      await pickKind('shippingPlans');
      expect(document.body.textContent).toContain('计划中');
      await pickKind('suppliers');
      expect(document.body.textContent).toContain('面料厂');

      // Attachment limit error also switches live EN -> ZH
      await act(async () => { setInterfaceLanguage('en-US'); });
      const sevenFiles = Array.from({ length: 7 }, (_, i) => new File(['ok'], `doc-${i}.pdf`, { type: 'application/pdf' }));
      Object.defineProperty(fileInput, 'files', { configurable: true, value: sevenFiles });
      await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })); });
      expect(host.textContent).toContain('Up to 6 attachments, 8 MiB each and 24 MiB total');
      await act(async () => { setInterfaceLanguage('zh-CN'); });
      expect(host.textContent).toContain('最多 6 个附件，单个不超过 8 MiB，总计不超过 24 MiB');
    } finally {
      await act(async () => { setInterfaceLanguage('zh-CN'); });
    }
  });
});

describe('W149 AssistantPage saveDraft expectedRevision locking', () => {
  it('captures open-time revision (including 0), retains on failure retry, consumes stale revision, clears on workspace switch, and omits invalid revisions', async () => {
    mock.workspace.workspace = { id: 'workspace', name: 'Test workspace', revision: 0 };
    mock.workspace.isCurrent = () => true;
    mock.fetch.mockImplementation(async (url: string) =>
      response(url.endsWith('/status') ? { configured: true, models: ['test-model'] } : { text: 'Draft body', mode: 'read_only', revision: 0, sources: [] }),
    );
    await mount();
    await question('Draft question');
    await click('发送');
    await click('保存草稿');
    // Background bump to 4 while draft dialog stays open must keep open-time revision 0
    mock.workspace.workspace = { id: 'workspace', name: 'Test workspace', revision: 4 };
    await act(async () => root!.render(view()));
    const setTitle = async (value: string) => {
      const title = document.querySelector('input[aria-label="标题"]') as HTMLInputElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, value);
        title.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    await setTitle('草稿一');
    mock.workspace.run.mockRejectedValueOnce(new Error('保存冲突'));
    await click('保存');
    expect(mock.workspace.run).toHaveBeenLastCalledWith(
      { type: 'platform.assistant.saveDraft', payload: { title: '草稿一', content: 'Draft body', orderId: '' } },
      { expectedRevision: 0 },
    );

    // Retry reuses original 0; success without receipt revision consumes 0
    mock.workspace.run.mockResolvedValueOnce({ result: { id: 'draft-1' } });
    await click('保存');
    expect(mock.workspace.run).toHaveBeenLastCalledWith(
      { type: 'platform.assistant.saveDraft', payload: { title: '草稿一', content: 'Draft body', orderId: '' } },
      { expectedRevision: 0 },
    );

    // Workspace switch clears monotonic/consumed refs; invalid revision (-2) stays single-arg
    mock.workspace.workspace = { id: 'workspace-b', name: 'Other workspace', revision: -2 };
    await act(async () => root!.render(view()));
    mock.fetch.mockImplementation(async (url: string) =>
      response(url.endsWith('/status') ? { configured: true, models: ['test-model'] } : { text: 'Other draft', mode: 'read_only', revision: 0, sources: [] }),
    );
    await question('Other question');
    await click('发送');
    await click('保存草稿');
    await setTitle('无锁草稿');
    mock.workspace.run.mockResolvedValueOnce({ result: { id: 'draft-2' } });
    await click('保存');
    expect(mock.workspace.run).toHaveBeenLastCalledWith(
      { type: 'platform.assistant.saveDraft', payload: { title: '无锁草稿', content: 'Other draft', orderId: '' } },
    );
    expect(mock.workspace.run.mock.calls.at(-1)?.length).toBe(1);
  });

  it('W149-R3: hard-asserts shortcut decide, AgentProposalDialog receipt sync & consumed drop, A->B->A isolation, and user.id switch under fixed sessionKey', async () => {
    const convId = 'c_w149_r3';
    const mkLowProposal = (id: string) => ({
      id,
      state: 'pending',
      owner: 'Test',
      ownerId: 'actor',
      createdAt: '2026-10-16T08:00:00Z',
      summary: [`低风险提议 ${id}`],
      command: { type: 'platform.assistant.saveDraft', payload: { title: id, content: 'c', orderId: '' } },
    });
    const prop1 = mkLowProposal('prop-r3-1');
    const prop2 = mkLowProposal('prop-r3-2');
    const prop3 = mkLowProposal('prop-r3-3');
    const prop4 = mkLowProposal('prop-r3-4');
    const task = {
      id: 'task-w149-r3',
      identityId: 'pa',
      executor: 'platform',
      conversationId: convId,
      name: '待确认任务',
      instructions: '执行草稿',
      state: 'waiting_human',
      version: 1,
      questions: [],
      waitingProposalIds: [prop1.id, prop2.id, prop3.id, prop4.id],
      canControl: true,
      createdAt: '2026-10-16T08:00:00Z',
      updatedAt: '2026-10-16T08:00:00Z',
    };
    sessionStorage.setItem('mist.xiaozhu.conversation:actor:workspace', convId);
    mock.workspace.state.agentProposals = [prop1, prop2, prop3, prop4];
    mock.workspace.workspace = { id: 'workspace', name: 'Test workspace', revision: 0 };
    mock.workspace.isCurrent = () => true;
    mock.fetch.mockImplementation(async (url: string) =>
      response(url.endsWith('/status') ? { configured: true, models: ['test-model'] } : { text: 'Draft body', mode: 'read_only', revision: 0, sources: [] }),
    );
    mock.api.mockImplementation(async (url: string) => {
      if (url.includes('/agent-identities')) return { items: [{ id: 'pa', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      if (url.endsWith('/agent-tasks')) return { items: [task], nextCursor: null };
      return { items: [], nextCursor: null };
    });
    await mount();

    // 1) Shortcut inline decide on LOW_RISK prop1 sends { expectedRevision: 0 } and advances monotonic receipt to 5
    const cards = () => [...host.querySelectorAll('.mist-xz-card')];
    const cardBtn = (card: Element, label: string) => {
      const btn = [...card.querySelectorAll('button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
      expect(btn, label).toBeTruthy();
      return btn!;
    };
    const dialogBtn = (label: string) => {
      const dlg = document.body.querySelector('[data-agent-proposal-dialog]')?.closest('[role="dialog"]');
      expect(dlg).toBeTruthy();
      const btn = [...dlg!.querySelectorAll('button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
      expect(btn, label).toBeTruthy();
      return btn!;
    };

    mock.workspace.run.mockResolvedValueOnce({ revision: 5, result: {} });
    await act(async () => cardBtn(cards()[0], '确认执行').click());
    expect(mock.workspace.run).toHaveBeenLastCalledWith(
      { type: 'agent.proposal.confirm', payload: { id: prop1.id } },
      { expectedRevision: 0 },
    );

    // 2) Open AgentProposalDialog for prop2 -> sends monotonic 5; resolve undefined (consumed 5) -> parent drops controlled revision to undefined
    await act(async () => cardBtn(cards()[1], '查看并确认').click());
    mock.workspace.run.mockResolvedValueOnce(undefined);
    await act(async () => dialogBtn('确认执行').click());
    expect(mock.workspace.run).toHaveBeenLastCalledWith(
      { type: 'agent.proposal.confirm', payload: { id: prop2.id } },
      { expectedRevision: 5 },
    );

    // 3) Open AgentProposalDialog for prop3 while workspace.revision is still stale 5 -> MUST NOT send stale 5!
    await act(async () => cardBtn(cards()[2], '查看并确认').click());
    mock.workspace.run.mockResolvedValueOnce(undefined);
    await act(async () => dialogBtn('确认执行').click());
    expect(mock.workspace.run).toHaveBeenLastCalledWith(
      { type: 'agent.proposal.confirm', payload: { id: prop3.id } },
      undefined,
    );

    // 4) A -> B -> A in-flight shortcut decide does not leak revision 99 back into A
    mock.workspace.workspace = { id: 'workspace', name: 'Test workspace', revision: 6 };
    await act(async () => root!.render(view()));
    let resolveStale!: (v: unknown) => void;
    mock.workspace.run.mockImplementationOnce(() => new Promise(r => { resolveStale = r; }));
    await act(async () => cardBtn(cards()[3], '确认执行').click());
    expect(mock.workspace.run).toHaveBeenLastCalledWith(
      { type: 'agent.proposal.confirm', payload: { id: prop4.id } },
      { expectedRevision: 6 },
    );
    mock.workspace.workspace = { id: 'workspace-b', name: 'B', revision: 1 };
    await act(async () => root!.render(view()));
    mock.workspace.workspace = { id: 'workspace', name: 'Test workspace', revision: 6 };
    await act(async () => root!.render(view()));
    await act(async () => { resolveStale({ revision: 99, result: {} }); });

    // Open draft editor -> submit uses 6 (NOT leaked 99 from discarded A->B->A request)
    const openDraftBtn = [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === '草稿' || b.getAttribute('aria-label') === '草稿') as HTMLButtonElement | undefined;
    expect(openDraftBtn).toBeTruthy();
    await act(async () => openDraftBtn!.click());
    const newDraftBtn = [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === '新建草稿') as HTMLButtonElement | undefined;
    expect(newDraftBtn).toBeTruthy();
    await act(async () => newDraftBtn!.click());
    const titleInput = document.body.querySelector('input[aria-label="标题"]') as HTMLInputElement;
    const contentInput = document.body.querySelector('textarea[aria-label="草稿内容"]') as HTMLTextAreaElement;
    expect(titleInput).toBeTruthy();
    expect(contentInput).toBeTruthy();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(titleInput, 'A草稿');
      titleInput.dispatchEvent(new Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(contentInput, 'A正文');
      contentInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    mock.workspace.run.mockResolvedValueOnce({ result: { id: 'd-ok' } });
    await click('保存');
    expect(mock.workspace.run).toHaveBeenLastCalledWith(
      { type: 'platform.assistant.saveDraft', payload: { title: 'A草稿', content: 'A正文', orderId: '' } },
      { expectedRevision: 6 },
    );

    // 5) Fixed sessionKey + switching session.user?.id closes open draft dialog immediately
    const openDraftBtn2 = [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === '草稿' || b.getAttribute('aria-label') === '草稿') as HTMLButtonElement | undefined;
    expect(openDraftBtn2).toBeTruthy();
    await act(async () => openDraftBtn2!.click());
    const newDraftBtn2 = [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === '新建草稿') as HTMLButtonElement | undefined;
    expect(newDraftBtn2).toBeTruthy();
    await act(async () => newDraftBtn2!.click());
    expect(document.body.querySelector('input[aria-label="标题"]')).toBeTruthy();
    mock.userId = 'actor-switched';
    await act(async () => root!.render(view()));
    expect(document.body.querySelector('input[aria-label="标题"]')).toBeNull();
  });

  it('Track C P2-2: avoids double thinking bubble and hides 保存草稿 while fallback SSE assistant reply is empty', async () => {
    const encoder = new TextEncoder();
    let resolveRead!: (v: ReadableStreamReadResult<Uint8Array>) => void;
    let readCount = 0;
    mock.fetch.mockImplementation((url: string) => {
      if (url.endsWith('/status')) return Promise.resolve(response({ configured: true, models: ['test-model'] }));
      return Promise.resolve({
        ok: true,
        headers: { get: (k: string) => k.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null },
        body: {
          getReader: () => ({
            cancel: vi.fn().mockResolvedValue(undefined),
            read: () => {
              readCount++;
              if (readCount === 1) return new Promise<ReadableStreamReadResult<Uint8Array>>(r => { resolveRead = r; });
              return Promise.resolve({ done: true, value: undefined });
            },
          }),
        },
      });
    });
    await mount();
    await question('查看本月交期');
    await click('发送');
    expect(host.querySelectorAll('.mist-xz-shimmer')).toHaveLength(1);
    expect(button('保存草稿')).toBeUndefined();
    await act(async () => {
      resolveRead({ done: false, value: encoder.encode('event: done\ndata: {"text":"本月交期正常","mode":"read_only","revision":1,"sources":[]}\n\n') });
    });
    expect(host.textContent).toContain('本月交期正常');
    expect(button('保存草稿')).toBeTruthy();
  });

  it('Track C P0-1 & P2-3: dismisses cowork sendError Banner and carries floating drawer context into first cowork task', async () => {
    sessionStorage.setItem('mist.assistant.conversation:actor:workspace', JSON.stringify({
      question: '',
      selected: [],
      messages: [
        { role: 'user', content: '悬浮抽屉问：哪张订单快到期？' },
        { role: 'assistant', content: 'SO-SELECTED 将在明天到期。' },
      ],
    }));
    const postedBodies: any[] = [];
    let failNextPost = true;
    mock.fetch.mockResolvedValue(response({ configured: true, models: ['test-model'] }));
    mock.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/agent-identities')) return { items: [{ id: 'pa', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      if (url.endsWith('/agent-tasks')) return { items: [], nextCursor: null };
      if (init?.method === 'POST' && url.endsWith('/personal-agent/tasks')) {
        if (failNextPost) {
          failNextPost = false;
          throw Object.assign(new Error('当前提交受限，请稍后重试'), { status: 429 });
        }
        const body = JSON.parse(String(init.body));
        postedBodies.push(body);
        return {
          item: {
            id: 't-carry', identityId: 'pa', executor: 'platform', conversationId: body.conversationId,
            name: body.name, instructions: body.instructions, state: 'succeeded', result: '已承接并排序',
            version: 2, questions: [], waitingProposalIds: [], canControl: false,
            createdAt: '2026-12-20T00:00:00Z', updatedAt: '2026-12-20T00:01:00Z',
          },
        };
      }
      return { items: [], nextCursor: null };
    });
    await mount();
    await question('帮我按交期排优先级');
    await click('发送');
    expect(host.textContent).toContain('当前提交受限，请稍后重试');
    expect(button('知道了')).toBeTruthy();
    await click('知道了');
    expect(host.textContent).not.toContain('当前提交受限，请稍后重试');

    await click('发送');
    expect(postedBodies).toHaveLength(1);
    expect(postedBodies[0].instructions).toContain('【此前悬浮对话】');
    expect(postedBodies[0].instructions).toContain('我：悬浮抽屉问：哪张订单快到期？');
    expect(postedBodies[0].instructions).toContain('小竹：SO-SELECTED 将在明天到期。');
    expect(postedBodies[0].instructions).toContain('【本次继续要求】\n帮我按交期排优先级');
  });

  it('Track C P1-1 & P1-5: strips retry footer unconditionally and wires inline thread batch confirm dialog', async () => {
    const convId = 'c_trackc_cowork';
    const dp1: any = {
      id: 'dp-1', ownerId: 'actor', owner: 'Test', state: 'pending', createdAt: '2026-12-20T00:00:00Z',
      command: { type: 'development.saveDraft', payload: { values: { name: '开发草稿1' }, fileIds: [] } },
      summary: ['保存开发草稿1'],
    };
    const dp2: any = {
      id: 'dp-2', ownerId: 'actor', owner: 'Test', state: 'pending', createdAt: '2026-12-20T00:00:00Z',
      command: { type: 'development.saveDraft', payload: { values: { name: '开发草稿2' }, fileIds: [] } },
      summary: ['保存开发草稿2'],
    };
    const retryableTask = {
      id: 't-strip', identityId: 'pa', executor: 'platform', conversationId: convId,
      name: '核对原交期', instructions: '核对原交期\n（引用业务记录：SO-SELECTED）',
      state: 'succeeded', result: '已完成', version: 2, questions: [], waitingProposalIds: [],
      canControl: false, createdAt: '2026-12-20T00:00:00Z', updatedAt: '2026-12-20T00:01:00Z',
    };
    const waitingBatchTask = {
      id: 't-batch-ui', identityId: 'pa', executor: 'platform', conversationId: convId,
      name: '批量起草', instructions: '批量起草两款开发',
      state: 'waiting_human', result: '', version: 1, questions: [], waitingProposalIds: ['dp-1', 'dp-2'],
      canControl: true, createdAt: '2026-12-20T00:02:00Z', updatedAt: '2026-12-20T00:02:00Z',
    };
    sessionStorage.setItem('mist.xiaozhu.conversation:actor:workspace', convId);
    mock.workspace.state.agentProposals = [dp1, dp2];
    mock.workspace.isCurrent = () => true;
    mock.workspace.run.mockResolvedValue({ revision: 2 });
    let reloads = 0;
    mock.api.mockImplementation(async (url: string) => {
      if (url.includes('/agent-identities')) return { items: [{ id: 'pa', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      if (url.endsWith('/agent-tasks')) { reloads++; return { items: [retryableTask, waitingBatchTask], nextCursor: null }; }
      if (url.includes('/personal-agent/task-access')) return { restrictedIds: [] };
      return { items: [], nextCursor: null };
    });
    await mount();

    const batchBarBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '批量确认草稿')!;
    expect(batchBarBtn).toBeTruthy();
    await act(async () => { batchBarBtn.click(); });
    expect(document.body.querySelector('[data-ai-guide="agent-proposal.batch-dialog"]')).not.toBeNull();
    const reloadsBefore = reloads;
    const confirmAllBtn = document.body.querySelector<HTMLButtonElement>('[data-ai-guide="agent-proposal.batch-confirm"]')!;
    await act(async () => { confirmAllBtn.click(); });
    expect(mock.workspace.run).toHaveBeenCalledTimes(2);
    expect(reloads).toBeGreaterThan(reloadsBefore);

    await click('重新提问');
    expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('核对原交期');
  });

  it('W3-A P0-1/P0-3/P0-4/P1-4: isolates AssistantPage from voice live text re-renders, offers Safari unlock button, refreshes single task on proposal confirm, and intercepts full-area .mist-xz-main drag-and-drop', async () => {
    const convId = 'c_w3a_full';
    const propWithTask: any = {
      id: 'prop-targeted-1',
      taskId: 'task-targeted-1',
      ownerId: 'actor',
      owner: 'Test',
      state: 'pending',
      createdAt: '2026-12-21T00:00:00Z',
      summary: ['保存定向刷新草稿'],
      command: { type: 'platform.assistant.saveDraft', payload: { title: '草稿', content: '内容', orderId: '' } },
    };
    const waitingTask = {
      id: 'task-targeted-1',
      identityId: 'pa',
      executor: 'platform',
      conversationId: convId,
      name: '定向刷新任务',
      instructions: '准备草稿',
      state: 'waiting_human',
      version: 1,
      questions: [],
      waitingProposalIds: [propWithTask.id],
      canControl: true,
      createdAt: '2026-12-21T00:00:00Z',
      updatedAt: '2026-12-21T00:00:00Z',
    };
    const refreshedTask = { ...waitingTask, state: 'succeeded', result: '定向刷新完成', version: 2, waitingProposalIds: [], updatedAt: '2026-12-21T00:01:00Z' };

    sessionStorage.setItem('mist.xiaozhu.conversation:actor:workspace', convId);
    mock.workspace.state.agentProposals = [propWithTask];
    mock.workspace.workspace = { id: 'workspace', name: 'Test workspace', revision: 1 };
    mock.workspace.isCurrent = () => true;
    mock.workspace.run.mockResolvedValue({ revision: 2, result: {} });

    let listCalls = 0;
    let targetedTaskCalls = 0;
    mock.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/voice/status')) return { configured: true };
      if (url.includes('/voice/sessions') && init?.method === 'POST') return { id: 'v-call', ticket: 'v-ticket' };
      if (url.includes('/agent-identities')) return { items: [{ id: 'pa', kind: 'personal', state: 'active' }] };
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
      if (url.endsWith('/agent-tasks')) { listCalls++; return { items: [waitingTask], nextCursor: null }; }
      if (url.endsWith('/agent-tasks/task-targeted-1')) { targetedTaskCalls++; return { item: refreshedTask }; }
      if (url.includes('/personal-agent/task-access')) return { restrictedIds: [] };
      return { items: [], nextCursor: null };
    });

    // Stub browser audio & WebSocket for real PersonalAgentVoiceProvider + AssistantPage integration
    let audioState: AudioContextState = 'suspended';
    let allowResume = false;
    const sockets: any[] = [];
    class FakeVoiceSocket {
      static OPEN = 1; static CLOSING = 2;
      readyState = 1; bufferedAmount = 0; binaryType = '';
      onmessage?: (e: any) => void; onerror?: () => void; onclose?: () => void;
      send = vi.fn(); close = vi.fn(() => { this.readyState = 3; });
      constructor() { sockets.push(this); }
      emit(payload: unknown) { this.onmessage?.({ data: JSON.stringify(payload) }); }
    }
    class FakeAudioContext {
      sampleRate = 24000; currentTime = 0; destination = {};
      get state() { return audioState; }
      audioWorklet = { addModule: vi.fn(async () => undefined) };
      createAnalyser() { return { fftSize: 256, frequencyBinCount: 128, connect() {}, disconnect() {}, getByteFrequencyData() {} }; }
      createBuffer(_ch: number, len: number, rate: number) { return { duration: len / rate, copyToChannel() {} }; }
      createBufferSource() { return { buffer: null, connect() {}, disconnect() {}, start() {}, stop() {}, addEventListener() {} }; }
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
      createGain() { return { gain: { value: 0 }, connect() {}, disconnect() {} }; }
      async resume() { if (allowResume) audioState = 'running'; }
      async close() { audioState = 'closed'; }
      addEventListener() {}
      removeEventListener() {}
    }
    const micTrack = { enabled: true, stop: vi.fn(), addEventListener() {} };
    const origMediaDevices = navigator.mediaDevices;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [micTrack], getAudioTracks: () => [micTrack] })) },
    });
    vi.stubGlobal('WebSocket', FakeVoiceSocket);
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('AudioWorkletNode', class { port = { onmessage: null }; onprocessorerror = null; connect() {} disconnect() {} });

    let assistantWorkspaceReads = 0;
    const rawWorkspace = mock.workspace;
    mock.workspace = new Proxy(rawWorkspace, {
      get(target, prop, receiver) {
        if (prop === 'workspace') assistantWorkspaceReads++;
        return Reflect.get(target, prop, receiver);
      },
    });
    const voiceScope = `${mock.sessionKey}:workspace:true`;
    try {
      host = document.createElement('div');
      document.body.append(host);
      root = createRoot(host);
      await act(async () => {
        root!.render(
          <Nav.Provider value={{ route: { view: 'assistant' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <AssistantConversationProvider scope={`${mock.sessionKey}:workspace`} storageScope={`${mock.userId}:workspace`}>
              <PersonalAgentVoiceProvider scope={voiceScope} workspaceId="workspace">
                <AssistantPage />
              </PersonalAgentVoiceProvider>
            </AssistantConversationProvider>
          </Nav.Provider>,
        );
      });

      // 1) Proposal confirm with proposal.taskId -> calls targeted GET /agent-tasks/:taskId (NO full list reload!)
      const listsBefore = listCalls;
      const confirmBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '确认执行')!;
      expect(confirmBtn).toBeTruthy();
      await act(async () => { confirmBtn.click(); });
      expect(targetedTaskCalls).toBe(1);
      expect(listCalls).toBe(listsBefore);

      // 2) Full-area .mist-xz-main drag-and-drop: overlay shows on dragenter, stays when leaving into child, hides on true exit, and adds file once without duplication
      const mainArea = host.querySelector('.mist-xz-main') as HTMLElement;
      const scrollChild = host.querySelector('.mist-xz-scroll') as HTMLElement;
      const composerArea = host.querySelector('.mist-xz-composer') as HTMLElement;
      expect(mainArea).toBeTruthy();
      const pdfFile = new File(['%PDF-1.4'], 'spec-sheet.pdf', { type: 'application/pdf' });
      const mkDragEvent = (type: string, extra: Record<string, unknown> = {}) => {
        const ev = new Event(type, { bubbles: true, cancelable: true }) as any;
        ev.dataTransfer = { types: ['Files'], files: [pdfFile], dropEffect: '' };
        Object.assign(ev, extra);
        return ev;
      };

      await act(async () => { mainArea.dispatchEvent(mkDragEvent('dragenter')); });
      expect(host.querySelector('[data-file-drop-overlay]')?.textContent).toContain('松手添加附件');

      // Moving to child element inside .mist-xz-main must NOT hide overlay
      await act(async () => { mainArea.dispatchEvent(mkDragEvent('dragleave', { relatedTarget: scrollChild })); });
      expect(host.querySelector('[data-file-drop-overlay]')).not.toBeNull();

      // Leaving .mist-xz-main completely (relatedTarget: null) hides overlay
      await act(async () => { mainArea.dispatchEvent(mkDragEvent('dragleave', { relatedTarget: null })); });
      expect(host.querySelector('[data-file-drop-overlay]')).toBeNull();

      // Drop directly on .mist-xz-main adds the file once and prevents browser navigation
      const mainDrop = mkDragEvent('drop');
      await act(async () => { mainArea.dispatchEvent(mainDrop); });
      expect(mainDrop.defaultPrevented).toBe(true);
      expect(host.querySelectorAll('.mist-xz-composer [data-attachment]')).toHaveLength(1);

      // Drop directly on .mist-xz-composer adds only once (NOT duplicated by .mist-xz-main bubble)
      const secondFile = new File(['%PDF-1.4'], 'packing.pdf', { type: 'application/pdf' });
      const composerDrop = new Event('drop', { bubbles: true, cancelable: true }) as any;
      composerDrop.dataTransfer = { types: ['Files'], files: [secondFile], dropEffect: '' };
      await act(async () => { composerArea.dispatchEvent(composerDrop); });
      expect(host.querySelectorAll('.mist-xz-composer [data-attachment]')).toHaveLength(2);

      // Clear attachments so the voice button appears in the composer
      for (const removeBtn of [...host.querySelectorAll<HTMLButtonElement>('button[aria-label^="移除附件"]')]) {
        await act(async () => { removeBtn.click(); });
      }

      // 3) Voice call live text renders in XiaozhuVoiceLiveText WITHOUT triggering AssistantPage re-renders,
      //    and Safari autoplay block shows "点击开启声音" without ending the call!
      const voiceBtn = host.querySelector('button[aria-label="语音通话"]') as HTMLButtonElement;
      expect(voiceBtn).toBeTruthy();
      await act(async () => { voiceBtn.click(); });
      const ws = sockets[0];
      expect(ws).toBeDefined();
      await act(async () => { ws.emit({ type: 'ready' }); });

      const readsBeforeDeltas = assistantWorkspaceReads;
      for (let i = 1; i <= 8; i++) {
        await act(async () => {
          ws.emit({ type: 'transcript', final: false, text: `实时口述${i}` });
          ws.emit({ type: 'reply', final: false, text: `回执${i}` });
        });
      }
      // AssistantPage MUST have 0 extra renders during voice transcript/reply deltas!
      expect(assistantWorkspaceReads).toBe(readsBeforeDeltas);
      expect(host.querySelector('.mist-xz-call-text')?.textContent).toContain('实时口述8');
      expect(host.querySelector('.mist-xz-call-text')?.textContent).toContain('回执1回执2');

      // Safari autoplay blocked on incoming audio -> call stays alive + renders "点击开启声音" button
      await act(async () => { ws.emit({ type: 'audio', audio: btoa('\0\0') }); });
      const unlockBtn = host.querySelector<HTMLButtonElement>('[data-voice-unlock]');
      expect(unlockBtn).not.toBeNull();
      expect(unlockBtn!.textContent).toContain('点击开启声音');
      expect(host.querySelector('.mist-xz-call')).not.toBeNull();

      allowResume = true;
      await act(async () => { unlockBtn!.click(); });
      expect(host.querySelector('[data-voice-unlock]')).toBeNull();
      expect(host.querySelector('.mist-xz-call')).not.toBeNull();
    } finally {
      mock.workspace = rawWorkspace;
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: origMediaDevices });
      vi.unstubAllGlobals();
    }
  });

  it('W5-B: surfaces role-aware dynamic counts for finance pending invoices, logistics pending-accept shipments, and sales accepted unconverted quotes', () => {
    const s = createMistState({ id: () => 'w5b', now: '2026-12-22T00:00:00Z', actorName: 'Tester' }, 'empty');
    s.invoices = [
      { id: 'inv-1', code: 'INV-1', customer: 'Client A', currency: 'USD', open: 1000, financeStatus: 'pending' } as any,
      { id: 'inv-2', code: 'INV-2', customer: 'Client B', currency: 'USD', open: 500, financeStatus: 'pending', voidedAt: '2026-12-01' } as any,
      { id: 'inv-3', code: 'INV-3', customer: 'Client C', currency: 'USD', open: 800, financeStatus: 'confirmed' } as any,
    ];
    s.fulfillment.shipments = [
      { id: 'shp-1', code: 'SHP-1', state: 'preparing', handoff: { at: '2026-12-20' }, accepted: undefined, lines: [] } as any,
      { id: 'shp-2', code: 'SHP-2', state: 'preparing', handoff: { at: '2026-12-20' }, accepted: { at: '2026-12-21' }, lines: [] } as any,
    ];
    s.market.quotations = [
      { id: 'q-1', status: 'Accepted', convertedOrderId: null } as any,
      { id: 'q-2', status: 'Accepted', convertedOrderId: 'ord-1' } as any,
      { id: 'q-3', status: 'Accepted', convertedOrderId: null } as any,
    ];

    const financeSuggs = xiaozhuSuggestions(s, 'finance');
    expect(financeSuggs[0]).toContain('1 张待财务确认的商业发票');

    const logisticsSuggs = xiaozhuSuggestions(s, 'logistics');
    expect(logisticsSuggs[0]).toContain('1 票待物流确认的出运单');

    const salesSuggs = xiaozhuSuggestions(s, 'sales');
    expect(salesSuggs.some(item => item.includes('2 份客户已接受待转单的报价'))).toBe(true);
  });

  it('W6-B P1-5 & P1-6: preserves non-whitelist drawer sources in request body while keeping intentRefs clean, localizes degraded errors with retry action, and localizes picker aria-labels', async () => {
    // 1) P1-5: partitionTaskIntentSources + appendExtraSourceContext
    const mixed = [
      { id: 'orders:ord-1', label: 'SO-2026-001' },
      { id: 'payableBills:pb-1', label: 'AP-2026-001' },
      { id: 'receipts:rc-1', label: 'RC-2026-001' },
      { id: 'customs:cus-1', label: 'CUS-2026-001' },
    ];
    const { intentSources, extraContextSources } = partitionTaskIntentSources(mixed);
    expect(intentSources.map(s => s.id)).toEqual(['orders:ord-1']);
    expect(extraContextSources.map(s => s.id)).toEqual(['payableBills:pb-1', 'receipts:rc-1', 'customs:cus-1']);
    const mergedText = appendExtraSourceContext('核对当前财务单据', extraContextSources);
    expect(mergedText).toContain('【关联参考记录】');
    expect(mergedText).toContain('[应付账单] AP-2026-001');
    expect(mergedText).toContain('[银行到账] RC-2026-001');
    expect(mergedText).toContain('[报关单] CUS-2026-001');

    // 2) P1-6: Degraded mode raw "Failed to fetch" becomes Chinese and renders working 「重新发送」 button
    let attempts = 0;
    mock.api.mockImplementation(async (url: string) => {
      if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: false };
      return { items: [], nextCursor: null };
    });
    mock.fetch.mockImplementation(async (url: string) => {
      if (url.includes('/assistant/status')) return response({ configured: true });
      if (url.endsWith('/assistant')) {
        attempts += 1;
        if (attempts === 1) throw new TypeError('Failed to fetch');
        return response({ mode: 'read_only', text: '重试成功答复', revision: 1, sources: [] });
      }
      return response({});
    });
    await mount();
    await question('检查应收状态');
    await click('发送');
    expect(host.textContent).toContain('网络连接异常，请稍后重试');
    expect(host.textContent).not.toContain('Failed to fetch');
    const resendBtn = button('重新发送');
    expect(resendBtn).toBeTruthy();
    expect(resendBtn!.disabled).toBe(false);
    await click('重新发送');
    expect(attempts).toBe(2);
    expect(host.textContent).toContain('重试成功答复');
  });
});
