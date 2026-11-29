// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentTaskView } from '../../../../server/src/shared/mistAgentTasks';
const seam = vi.hoisted(() => ({ api: vi.fn(), media: vi.fn(), close: vi.fn(), stopAudio: vi.fn(), onTask: vi.fn() }));
vi.mock('./workspace', () => ({ mistApiRequest: (...args: any[]) => seam.api(...args) }));
const context = { audioWorklet: { addModule: vi.fn(async () => undefined) }, createMediaStreamSource: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })), createGain: vi.fn(() => ({ gain: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() })), destination: {} };
vi.mock('./voiceAudio', () => ({ RealtimePcmPlayer: { create: () => ({ getAudioContext: () => context, isPlaying: () => false, stop: seam.stopAudio, close: seam.close, enqueue: vi.fn(async () => undefined) }) } }));
import { usePersonalAgentVoice } from './personalAgentVoice';
let root: Root, host: HTMLDivElement;
let latestVoice: ReturnType<typeof usePersonalAgentVoice>;
let tracks: Array<{ enabled: boolean; stop: ReturnType<typeof vi.fn>; addEventListener: (type: string, fn: () => void) => void; end: () => void }>;
let workletNodes: any[] = [];
class Socket {
  static OPEN = 1; static CLOSING = 2; static instances: Socket[] = [];
  readyState = 1; bufferedAmount = 0; binaryType = '';
  onmessage?: (e: any) => void; onerror?: () => void; onclose?: () => void;
  send = vi.fn(); close = vi.fn(() => { this.readyState = 3; this.onclose?.(); });
  constructor(public url: string, public protocols: string[]) { Socket.instances.push(this); }
  event(value: any) { this.onmessage?.({ data: JSON.stringify(value) }); }
}
function Harness({ scope = 'A', workspaceId = 'company-A', conversationId, storageScope }: {
  scope?: string; workspaceId?: string; conversationId?: string; storageScope?: string;
}) {
  const voice = usePersonalAgentVoice(scope, workspaceId, seam.onTask, conversationId, storageScope);
  latestVoice = voice;
  return <><span data-testid="state">{voice.state}</span><span>{voice.error}</span><button onClick={() => void voice.start()}>start</button><button onClick={() => void voice.startContinuous()}>start continuous</button><button onClick={() => void voice.start('task-with-question', 'question-1')}>start selected question</button><button onClick={voice.end}>end</button><button onClick={voice.toggleMute}>mute</button><button onClick={voice.interrupt}>interrupt</button></>;
}
const flush = async () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const click = async (text: string) => { act(() => [...host.querySelectorAll('button')].find(button => button.textContent === text)!.click()); await flush(); };
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; vi.clearAllMocks(); Socket.instances = [];
  workletNodes = [];
  const track: any = { enabled: true, stop: vi.fn(), listeners: [] as Array<() => void> };
  track.addEventListener = (type: string, fn: () => void) => { if (type === 'ended') track.listeners.push(fn); };
  track.end = () => track.listeners.forEach((fn: () => void) => fn());
  tracks = [track];
  seam.media.mockResolvedValue({ getTracks: () => tracks, getAudioTracks: () => tracks });
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: seam.media } });
  vi.stubGlobal('WebSocket', Socket); vi.stubGlobal('AudioContext', class {});
  vi.stubGlobal('AudioWorkletNode', class { port = { onmessage: null }; onprocessorerror: null | (() => void) = null; connect = vi.fn(); disconnect = vi.fn(); constructor() { workletNodes.push(this); } });
  seam.api.mockImplementation(async (url: string, init: any) => init?.method === 'POST' ? { id: 'call', ticket: 'private-one-use-ticket' } : { configured: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host); act(() => root.render(<Harness />));
});
afterEach(() => { act(() => root.unmount()); host.remove(); sessionStorage.clear(); vi.unstubAllGlobals(); });

it('releases microphone/playback on hangup and carries the ticket outside the URL', async () => {
  await click('start'); const socket = Socket.instances[0]; expect(socket).toBeTruthy();
  expect(socket.url).not.toContain('private-one-use-ticket'); expect(socket.protocols).toContain('bambook-ticket.private-one-use-ticket');
  act(() => socket.event({ type: 'ready' })); await click('mute');
  expect(tracks[0].enabled).toBe(false); expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'mute', muted: true }));
  await click('interrupt'); expect(seam.stopAudio).toHaveBeenCalled();
  await click('end'); expect(tracks[0].stop).toHaveBeenCalledOnce(); expect(seam.close).toHaveBeenCalledOnce(); expect(host.textContent).toContain('idle');
});

it('uses a separate continuous ticket and only counts durable task events once', async () => {
  const conversationId='c_voice_continuous';
  const receiptScope=JSON.stringify(['actor-a','company-A']);
  seam.api.mockImplementation(async (_url:string,init?:RequestInit)=>init?.method==='POST'
    ? {id:'be82d251-aa70-468a-8f12-4cc044b5ce37',ticket:'private-one-use-ticket'}
    : {configured:true,continuous:true,items:[]});
  act(()=>root.render(<Harness conversationId={conversationId} storageScope={receiptScope}/>));
  await click('start continuous');
  const sent=seam.api.mock.calls.find(([,init])=>init?.method==='POST');
  expect(JSON.parse(sent![1].body)).toMatchObject({mode:'continuous',conversationId});
  expect(JSON.parse(sent![1].body)).not.toHaveProperty('taskId');
  const socket=Socket.instances[0];
  const item={id:'task-first',conversationId};
  const requestId='voice-'+'b'.repeat(56);
  act(()=>{
    socket.event({type:'ready'});
    socket.event({type:'reply',final:true,text:'上游回复不能当成确认'});
    socket.event({type:'transcript',final:true,text:'新建任务，核对模拟订单'});
  });
  expect(latestVoice.continuousCount).toBe(0);
  expect(latestVoice.reply).toBe('');
  act(()=>{
    socket.event({type:'task',item,creationRequestId:requestId});
    socket.event({type:'task',item,creationRequestId:requestId});
    socket.event({type:'notice',message:'这句暂未交办'});
  });
  expect(latestVoice.continuousCount).toBe(1);
  expect(latestVoice.reply).toBe('这句暂未交办');
  expect(latestVoice.state).toBe('listening');
});

it('does not open the microphone for an unsupported continuous session', async () => {
  act(()=>root.render(<Harness conversationId="c_voice_continuous" storageScope="actor-a"/>));
  await click('start continuous');
  expect(latestVoice.error).toBe('连续语音交办暂不可用');
  expect(seam.media).not.toHaveBeenCalled();
  expect(Socket.instances).toHaveLength(0);
});

it('retains only the latest final words for the conversation after an ambiguous command', async () => {
  act(() => root.render(<Harness conversationId="c_first_voice" />));
  await click('start');
  const socket=Socket.instances[0];
  act(()=>{
    socket.event({type:'ready'});
    socket.event({type:'transcript',final:true,text:'上一句原话'});
    socket.event({type:'transcript',final:true,text:'末句原话'});
    socket.event({type:'transcript',final:false,text:'后来的一段识别片段'});
    socket.event({type:'error',code:'VOICE_TURN_AMBIGUOUS',message:'连续语音指令未能区分',taskId:null});
  });
  expect(latestVoice.state).toBe('error');
  expect(latestVoice.unconfirmedSpeech).toMatchObject({text:'末句原话',target:null});
  expect(seam.onTask).not.toHaveBeenCalled();
  expect(tracks[0].stop).toHaveBeenCalledOnce();
  act(() => root.render(<Harness conversationId="c_other_voice" />));
  expect(latestVoice.unconfirmedSpeech).toBeUndefined();
});

it('keeps an explicit question on the voice recovery target provided by the current call', async () => {
  await click('start selected question');
  const socket=Socket.instances[0];
  act(()=>{
    socket.event({type:'ready'});
    socket.event({type:'transcript',final:true,text:'保留本人答复'});
    socket.event({type:'error',code:'VOICE_TURN_AMBIGUOUS',message:'连续语音指令未能区分',taskId:'task-with-question'});
  });
  expect(latestVoice.unconfirmedSpeech).toMatchObject({text:'保留本人答复',
    target:{taskId:'task-with-question',questionId:'question-1'}});
});

it('keeps the other server-identified turn after using one transcript', async () => {
  await click('start');
  const socket=Socket.instances[0];
  act(()=>{
    socket.event({type:'ready'});
    socket.event({type:'error',code:'VOICE_TURN_AMBIGUOUS',turns:[
      {text:'上一个待核对原话',taskId:'origin-task'},
      {text:'最后一句原话',taskId:null},
    ]});
  });
  expect(latestVoice.unconfirmedSpeech).toMatchObject({text:'最后一句原话',target:null});
  act(()=>latestVoice.selectUnconfirmedSpeech(0));
  expect(latestVoice.unconfirmedSpeech).toMatchObject({text:'上一个待核对原话',target:{taskId:'origin-task'}});
  act(()=>latestVoice.clearUnconfirmedSpeech());
  expect(latestVoice.unconfirmedChoices).toHaveLength(1);
  expect(latestVoice.unconfirmedSpeech).toMatchObject({text:'最后一句原话',target:null});
  expect(seam.onTask).not.toHaveBeenCalled();
});

it('discards late permission grants after an account/company change without creating a session', async () => {
  let grant!: (value: unknown) => void; seam.media.mockImplementation(() => new Promise(resolve => { grant = resolve; }));
  await click('start'); expect(seam.media).toHaveBeenCalledOnce();
  act(() => root.render(<Harness scope="B" workspaceId="company-B" />));
  grant({ getTracks: () => tracks, getAudioTracks: () => tracks }); await flush();
  expect(tracks[0].stop).toHaveBeenCalledOnce(); expect(Socket.instances).toHaveLength(0);
  expect(seam.api.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});

it('reconnects to the existing persistent task without replaying old audio or submitting a new task', async () => {
  await click('start'); const old = Socket.instances[0];
  act(() => { old.event({ type: 'ready' }); old.event({ type: 'task', item: { id: 'existing-task' } }); old.onclose?.(); }); await flush();
  expect(host.textContent).toContain('error'); await click('start');
  const posts = seam.api.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(JSON.parse(posts[1][1].body)).toMatchObject({ taskId: 'existing-task' });
  expect(posts.every(([url]) => url.endsWith('/voice/sessions'))).toBe(true);
  expect(Socket.instances[1].send).not.toHaveBeenCalled();
  act(() => old.event({ type: 'task', item: { id: 'stale-task' } })); expect(seam.onTask).toHaveBeenCalledTimes(1);
});

it('clears queued playback, the old reply and the restricted selection before reconnecting', async () => {
  await click('start'); const socket = Socket.instances[0];
  act(() => {
    socket.event({ type: 'ready' });
    socket.event({ type: 'task', item: { id: 'restricted-task' } });
    socket.event({ type: 'reply', text: '原报告正文' });
  });
  expect(latestVoice.reply).toBe('原报告正文');
  act(() => {
    socket.event({ type: 'task', item: { id: 'restricted-task', contentRestricted: true } });
    socket.event({ type: 'speech_stopped' });
    socket.event({ type: 'error', code: 'VOICE_ACCESS_CHANGED', message: '语音授权已变化，请重新连接' });
    socket.event({ type: 'reply', text: '迟到的原报告正文' });
  });
  expect(latestVoice.reply).toBe('');
  expect(latestVoice.state).toBe('error');
  expect(seam.stopAudio).toHaveBeenCalledOnce();
  expect(seam.close).toHaveBeenCalledOnce();
  expect(tracks[0].stop).toHaveBeenCalledOnce();
  expect(seam.onTask).toHaveBeenLastCalledWith({ id: 'restricted-task', contentRestricted: true });
  await click('start');
  const posts = seam.api.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(JSON.parse(posts[1][1].body)).not.toHaveProperty('taskId');
});

it('passes the voice creation receipt only for the current conversation',async()=>{
  act(()=>root.render(<Harness conversationId="c_voice_room"/>));
  await click('start');
  const socket=Socket.instances[0], receipt='voice-'+'a'.repeat(56);
  const task={id:'new-voice-task',conversationId:'c_voice_room'} as AgentTaskView;
  const unrelated={id:'other-voice-task',conversationId:'c_other_room'} as AgentTaskView;
  act(()=>{
    socket.event({type:'ready'});
    socket.event({type:'task',item:task,creationRequestId:receipt});
    socket.event({type:'task',item:task});
    socket.event({type:'task',item:unrelated,creationRequestId:receipt});
  });
  expect(seam.onTask.mock.calls).toEqual([[task,receipt],[task],[unrelated]]);
});

const oldSessionId='00000000-0000-4000-8000-000000000042';
const originalConversation='c_original_voice';
const storageScope=JSON.stringify(['actor-a','company-A']);
const voiceReceipt='voice-'+'b'.repeat(56);
const recoveredTask={id:'00000000-0000-4000-8000-000000000043',executor:'platform',state:'succeeded',
  conversationId:originalConversation,result:'原语音任务报告',createdAt:'2026-11-29T00:00:00Z',updatedAt:'2026-11-29T00:01:00Z'};
const recoveryUrl='/api/mist/workspaces/company-A/voice/sessions/'+oldSessionId+'/task-receipts?conversationId='+originalConversation;

it('finds a committed voice task without a websocket acknowledgment and keeps the newly selected conversation',async()=>{
  let reads=0;
  seam.api.mockImplementation(async(url:string,init?:RequestInit)=>{
    if(init?.method==='POST')return {id:oldSessionId,ticket:'private-one-use-ticket'};
    if(url===recoveryUrl)return {items:++reads===1?[]:[{requestId:voiceReceipt,item:recoveredTask}]};
    return {configured:true};
  });
  vi.useFakeTimers();
  try{
    act(()=>root.render(<Harness conversationId={originalConversation} storageScope={storageScope}/>));
    await click('start');
    const saved=Object.values(sessionStorage).join('');
    expect(saved).toContain(oldSessionId);
    expect(saved).toContain(originalConversation);
    expect(saved).not.toContain('private-one-use-ticket');
    const socket=Socket.instances[0];
    act(()=>{socket.event({type:'ready'});socket.onclose?.();});
    await flush();
    expect(reads).toBe(1);
    expect(seam.onTask).not.toHaveBeenCalled();
    act(()=>root.render(<Harness conversationId="c_another_voice" storageScope={storageScope}/>));
    await act(async()=>{await vi.advanceTimersByTimeAsync(2000);});
    expect(seam.onTask.mock.calls).toEqual([[recoveredTask,voiceReceipt]]);
    expect(reads).toBe(2);
    expect(seam.media).toHaveBeenCalledTimes(1);
    expect(Socket.instances).toHaveLength(1);
    expect(seam.api.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);
  }finally{vi.useRealTimers();}
});

it.each([true,false])('only settles the exact selected question from a lost voice acknowledgment (%s)',async exact=>{
  const taskId=recoveredTask.id,questionId='00000000-0000-4000-8000-000000000045';
  const answerId=exact?questionId:'00000000-0000-4000-8000-000000000046';
  const detailUrl='/api/mist/workspaces/company-A/agent-tasks/'+taskId;
  const answered={...recoveredTask,state:'queued',questions:[{id:questionId,answeredAt:'2026-11-29T00:01:00Z'}]};
  seam.api.mockImplementation(async(url:string,init?:RequestInit)=>{
    if(init?.method==='POST')return {id:oldSessionId,ticket:'private-one-use-ticket'};
    if(url===recoveryUrl)return {items:[],answers:[{requestId:voiceReceipt,taskId,questionId:answerId}]};
    if(url===detailUrl)return {item:answered};
    return {configured:true};
  });
  act(()=>root.render(<Harness conversationId={originalConversation} storageScope={storageScope}/>));
  await act(async()=>latestVoice.start(taskId,questionId));
  act(()=>{const socket=Socket.instances[0];socket.event({type:'ready'});socket.onclose?.();});
  await flush();
  await flush();
  const reads=seam.api.mock.calls.filter(([url,init])=>url===detailUrl&&!init?.method);
  expect(reads).toHaveLength(exact?1:0);
  expect(seam.onTask.mock.calls).toEqual(exact?[[answered]]:[]);
  await click('start');
  const posts=seam.api.mock.calls.filter(([,init])=>init?.method==='POST').map(([,init])=>JSON.parse(String(init?.body)));
  expect(posts).toHaveLength(2);
  expect(posts[0]).toMatchObject({taskId,questionId});
  expect(posts[1]).toMatchObject({taskId});
  if(exact)expect(posts[1]).not.toHaveProperty('questionId');
  else expect(posts[1]).toMatchObject({questionId});
});

it('does not replay a voice creation already acknowledged before restoring the session on a reload',async()=>{
  const secondReceipt='voice-'+'c'.repeat(56);
  const second={...recoveredTask,id:'00000000-0000-4000-8000-000000000044'};
  seam.api.mockImplementation(async(url:string,init?:RequestInit)=>{
    if(init?.method==='POST')return {id:oldSessionId,ticket:'private-one-use-ticket'};
    if(url===recoveryUrl)return {items:[{requestId:voiceReceipt,item:recoveredTask},{requestId:secondReceipt,item:second}]};
    return {configured:true};
  });
  act(()=>root.render(<Harness conversationId={originalConversation} storageScope={storageScope}/>));
  await click('start');
  act(()=>{Socket.instances[0].event({type:'ready'});
    Socket.instances[0].event({type:'task',item:recoveredTask,creationRequestId:voiceReceipt});});
  expect(seam.onTask.mock.calls).toEqual([[recoveredTask,voiceReceipt]]);
  act(()=>root.unmount());
  root=createRoot(host);
  act(()=>root.render(<Harness conversationId="c_new_voice" storageScope={storageScope}/>));
  await flush();
  expect(seam.onTask.mock.calls).toEqual([[recoveredTask,voiceReceipt],[second,secondReceipt]]);
  expect(seam.media).toHaveBeenCalledTimes(1);
  expect(seam.api.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);
});

it('checks again when the first recovery only finds a previously acknowledged task',async()=>{
  const secondReceipt='voice-'+'d'.repeat(56);
  const second={...recoveredTask,id:'00000000-0000-4000-8000-000000000045'};
  let reads=0;
  seam.api.mockImplementation(async(url:string,init?:RequestInit)=>{
    if(init?.method==='POST')return {id:oldSessionId,ticket:'private-one-use-ticket'};
    if(url===recoveryUrl){
      const first={requestId:voiceReceipt,item:recoveredTask};
      return {items:++reads===1?[first]:[first,{requestId:secondReceipt,item:second}]};
    }
    return {configured:true};
  });
  vi.useFakeTimers();
  try{
    act(()=>root.render(<Harness conversationId={originalConversation} storageScope={storageScope}/>));
    await click('start');
    act(()=>{Socket.instances[0].event({type:'ready'});
      Socket.instances[0].event({type:'task',item:recoveredTask,creationRequestId:voiceReceipt});
      Socket.instances[0].onclose?.();
    });
    await flush();
    expect(reads).toBe(1);
    expect(seam.onTask.mock.calls).toEqual([[recoveredTask,voiceReceipt]]);
    await act(async()=>{await vi.advanceTimersByTimeAsync(1500);});
    expect(reads).toBe(2);
    expect(seam.onTask.mock.calls).toEqual([[recoveredTask,voiceReceipt],[second,secondReceipt]]);
    expect(seam.media).toHaveBeenCalledTimes(1);
    expect(seam.api.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);
  }finally{vi.useRealTimers();}
});

it('recovers a commit after both initial reads when the user returns to the tab',async()=>{
  const delayedReceipt='voice-'+'e'.repeat(56);
  const delayedTask={...recoveredTask,id:'00000000-0000-4000-8000-000000000046'};
  let reads=0, committed=false;
  seam.api.mockImplementation(async(url:string,init?:RequestInit)=>{
    if(init?.method==='POST')return {id:oldSessionId,ticket:'private-one-use-ticket'};
    if(url===recoveryUrl){
      reads++;
      const first={requestId:voiceReceipt,item:recoveredTask};
      return {items:committed?[first,{requestId:delayedReceipt,item:delayedTask}]:[first]};
    }
    return {configured:true};
  });
  vi.useFakeTimers();
  try{
    act(()=>root.render(<Harness conversationId={originalConversation} storageScope={storageScope}/>));
    await click('start');
    act(()=>{Socket.instances[0].event({type:'ready'});
      Socket.instances[0].event({type:'task',item:recoveredTask,creationRequestId:voiceReceipt});
      Socket.instances[0].onclose?.();
      root.render(<Harness conversationId="c_new_voice" storageScope={storageScope}/>);
    });
    await flush();
    await act(async()=>{await vi.advanceTimersByTimeAsync(1500);});
    expect(reads).toBe(2);
    expect(seam.onTask.mock.calls).toEqual([[recoveredTask,voiceReceipt]]);
    committed=true;
    await act(async()=>window.dispatchEvent(new Event('focus')));
    expect(reads).toBe(2);
    await act(async()=>{await vi.advanceTimersByTimeAsync(10_000); window.dispatchEvent(new Event('focus'));});
    expect(reads).toBe(3);
    expect(seam.onTask.mock.calls).toEqual([[recoveredTask,voiceReceipt],[delayedTask,delayedReceipt]]);
    await act(async()=>{await vi.advanceTimersByTimeAsync(300_000); window.dispatchEvent(new Event('focus'));});
    expect(reads).toBe(4);
    expect(Object.values(sessionStorage).join('')).not.toContain(oldSessionId);
    expect(seam.onTask).toHaveBeenCalledTimes(2);
    expect(seam.media).toHaveBeenCalledTimes(1);
    expect(seam.api.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);
  }finally{vi.useRealTimers();}
});

it('rejects an old voice receipt after switching accounts in the same workspace',async()=>{
  let finish:(value:unknown)=>void=()=>{};
  let signal:AbortSignal|undefined;
  seam.api.mockImplementation(async(url:string,init?:RequestInit)=>{
    if(init?.method==='POST')return {id:oldSessionId,ticket:'private-one-use-ticket'};
    if(url===recoveryUrl){
      signal=init?.signal??undefined;
      return new Promise(resolve=>{finish=resolve;});
    }
    return {configured:true};
  });
  act(()=>root.render(<Harness conversationId={originalConversation} storageScope={storageScope}/>));
  await click('start');
  act(()=>{Socket.instances[0].event({type:'ready'});Socket.instances[0].onclose?.();});
  await flush();
  expect(signal?.aborted).toBe(false);
  act(()=>root.render(<Harness scope="B" conversationId={originalConversation}
    storageScope={JSON.stringify(['actor-b','company-A'])}/>));
  expect(signal?.aborted).toBe(true);
  await act(async()=>finish({items:[{requestId:voiceReceipt,item:recoveredTask}]}));
  expect(seam.onTask).not.toHaveBeenCalled();
  expect(seam.api.mock.calls.filter(([url])=>url===recoveryUrl)).toHaveLength(1);
  expect(seam.media).toHaveBeenCalledTimes(1);
});

it('waits for connectivity before recovering a dropped voice call and retries one temporary receipt error',async()=>{
  let online=true,reads=0;
  const network=vi.spyOn(navigator,'onLine','get').mockImplementation(()=>online);
  seam.api.mockImplementation(async(url:string,init?:RequestInit)=>{
    if(init?.method==='POST')return {id:oldSessionId,ticket:'private-one-use-ticket'};
    if(url===recoveryUrl){
      if(++reads===1)throw Object.assign(Error('Temporary error'),{status:503});
      return {items:[{requestId:voiceReceipt,item:recoveredTask}]};
    }
    return {configured:true};
  });
  vi.useFakeTimers();
  try{
    act(()=>root.render(<Harness conversationId={originalConversation} storageScope={storageScope}/>));
    await click('start');
    act(()=>Socket.instances[0].event({type:'ready'}));
    online=false;
    await act(async()=>window.dispatchEvent(new Event('offline')));
    expect(reads).toBe(0);
    online=true;
    await act(async()=>window.dispatchEvent(new Event('online')));
    expect(reads).toBe(1);
    await act(async()=>{await vi.advanceTimersByTimeAsync(1500);});
    expect(reads).toBe(2);
    expect(seam.onTask.mock.calls).toEqual([[recoveredTask,voiceReceipt]]);
    expect(seam.media).toHaveBeenCalledTimes(1);
    expect(Socket.instances).toHaveLength(1);
  }finally{network.mockRestore();vi.useRealTimers();}
});

it('checks immediately on reconnect when an unfinished recovery was canceled offline',async()=>{
  let online=true,reads=0;
  const network=vi.spyOn(navigator,'onLine','get').mockImplementation(()=>online);
  seam.api.mockImplementation(async(url:string,init?:RequestInit)=>{
    if(init?.method==='POST')return {id:oldSessionId,ticket:'private-one-use-ticket'};
    if(url===recoveryUrl){
      if(++reads===1)return new Promise(()=>{});
      return {items:[{requestId:voiceReceipt,item:recoveredTask}]};
    }
    return {configured:true};
  });
  try{
    act(()=>root.render(<Harness conversationId={originalConversation} storageScope={storageScope}/>));
    await click('start');
    act(()=>{Socket.instances[0].event({type:'ready'});Socket.instances[0].onclose?.();});
    await flush();
    expect(reads).toBe(1);
    await act(async()=>{
      online=false;
      window.dispatchEvent(new Event('offline'));
      online=true;
      window.dispatchEvent(new Event('online'));
    });
    expect(reads).toBe(2);
    expect(seam.onTask.mock.calls).toEqual([[recoveredTask,voiceReceipt]]);
  }finally{network.mockRestore();}
});

it('ignores mismatched and restricted task snapshots during voice recovery',async()=>{
  const receipts=[
    {requestId:'text-request-not-voice',item:recoveredTask},
    {requestId:voiceReceipt,item:{...recoveredTask,conversationId:'c_wrong_voice'}},
    {requestId:voiceReceipt,item:{...recoveredTask,contentRestricted:true}},
    {requestId:voiceReceipt,item:{...recoveredTask,state:'access_changed'}},
    {requestId:voiceReceipt,item:recoveredTask},
    {requestId:voiceReceipt,item:recoveredTask},
  ];
  seam.api.mockImplementation(async(url:string,init?:RequestInit)=>{
    if(init?.method==='POST')return {id:oldSessionId,ticket:'private-one-use-ticket'};
    if(url===recoveryUrl)return {items:receipts};
    return {configured:true};
  });
  act(()=>root.render(<Harness conversationId={originalConversation} storageScope={storageScope}/>));
  await click('start');
  act(()=>{Socket.instances[0].event({type:'ready'});Socket.instances[0].onclose?.();});
  await flush();
  expect(seam.onTask.mock.calls).toEqual([[recoveredTask,voiceReceipt]]);
});

it('keeps the task on same-conversation reconnect and drops late bindings after switching conversations', async () => {
  act(() => root.render(<Harness conversationId="c_original_room" />));
  await click('start');
  const original = Socket.instances[0];
  const oldFollow = latestVoice.followTask;
  const task = { id:'task-a', conversationId:'c_original_room' } as AgentTaskView;
  act(() => { original.event({ type:'ready' }); original.event({ type:'task', item:task }); });
  await click('end');
  await click('start');
  const restarted = Socket.instances[1];
  act(() => root.render(<Harness conversationId="c_next_room" />));
  expect(restarted.close).toHaveBeenCalledOnce();
  await click('start');
  const newRoom = Socket.instances[2];
  act(() => {
    newRoom.event({ type:'ready' });
    oldFollow(task);
    original.event({ type:'task', item:task });
  });
  expect(newRoom.send).not.toHaveBeenCalled();
  expect(seam.onTask).toHaveBeenCalledExactlyOnceWith(task);
  const posts = seam.api.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(init.body));
  expect(posts).toEqual([
    expect.objectContaining({conversationId:'c_original_room'}),
    expect.objectContaining({conversationId:'c_original_room',taskId:'task-a'}),
    expect.objectContaining({conversationId:'c_next_room'}),
  ]);
  expect(posts[2]).not.toHaveProperty('taskId');
});

it('preserves the selected question across a disconnect and releases it only after the server rejects the stale ticket', async () => {
  let stale = false;
  seam.api.mockImplementation(async (_url: string, init: any) => {
    if (init?.method !== 'POST') return {configured:true};
    if (stale && JSON.parse(init.body).questionId) throw Object.assign(Error('问题已更新，请在原事项核对'),{code:'AGENT_TASK_CHANGED'});
    return {id:'call',ticket:'private-one-use-ticket'};
  });
  await click('start selected question');
  const socket=Socket.instances[0];
  act(() => {
    socket.event({type:'ready'});
    socket.event({type:'task',item:{id:'task-with-question',questions:[{id:'question-1',answer:'另一页回答',answeredAt:'2026-11-26T01:00:00Z'}]}});
    socket.onclose?.();
  });
  stale=true;
  await click('start');
  expect(host.textContent).toContain('问题已更新，请在原事项核对');
  expect(Socket.instances).toHaveLength(1);
  await click('start');
  expect(Socket.instances).toHaveLength(2);
  const posts=seam.api.mock.calls.filter(([,init])=>init?.method==='POST').map(([,init])=>JSON.parse(init.body));
  expect(posts[1]).toMatchObject({taskId:'task-with-question',questionId:'question-1'});
  expect(posts[2]).not.toHaveProperty('taskId');
  expect(posts[2]).not.toHaveProperty('questionId');
});

it('clears the selected question on the receipt for its own spoken answer',async()=>{
  await click('start selected question');
  const socket=Socket.instances[0];
  act(() => {
    socket.event({type:'ready'});
    socket.event({type:'task',item:{id:'task-with-question'},answeredQuestionId:'question-1'});
    socket.onclose?.();
  });
  await click('start');
  const posts=seam.api.mock.calls.filter(([,init])=>init?.method==='POST').map(([,init])=>JSON.parse(init.body));
  expect(posts[1].taskId).toBe('task-with-question');
  expect(posts[1]).not.toHaveProperty('questionId');
});

it('does not request the microphone when the platform has no voice connection', async () => {
  seam.api.mockResolvedValue({ configured: false }); await click('start');
  expect(seam.media).not.toHaveBeenCalled(); expect(seam.close).toHaveBeenCalledOnce(); expect(host.textContent).toContain('平台尚未配置实时语音');
});

it.each(['status', 'worklet', 'ticket', 'socket'] as const)('ends a call if the %s stage stalls and ignores its late result', async stage => {
  vi.useFakeTimers();
  let signal: AbortSignal | undefined, resolveLate: ((value: any) => void) | undefined;
  const pending = () => new Promise<any>(resolve => { resolveLate = resolve; });
  const loadWorklet = stage === 'worklet' ? context.audioWorklet.addModule.mockImplementationOnce(pending) : undefined;
  seam.api.mockImplementation(async (url: string, init?: RequestInit) => {
    if (stage === 'status' && url.endsWith('/status') || stage === 'ticket' && init?.method === 'POST') {
      signal = init?.signal ?? undefined;
      return pending();
    }
    return init?.method === 'POST' ? { id: 'call', ticket: 'fake-ticket' } : { configured: true };
  });
  try {
    await click('start');
    await flush();
    expect(latestVoice.state).toBe('connecting');
    await act(async () => vi.advanceTimersByTimeAsync(stage === 'socket' ? 18_001 : 10_001));
    expect(latestVoice.state).toBe('error');
    expect(latestVoice.error).toBe('语音连接超时，请重试');
    expect(tracks[0].stop).toHaveBeenCalledTimes(stage === 'status' ? 0 : 1);
    expect(seam.close).toHaveBeenCalledOnce();
    if (stage === 'status' || stage === 'ticket') expect(signal?.aborted).toBe(true);
    if (stage === 'socket') {
      expect(Socket.instances[0].close).toHaveBeenCalledOnce();
      act(() => Socket.instances[0].event({ type: 'ready' }));
    } else {
      await act(async () => resolveLate?.(stage === 'status' ? { configured: true } : stage === 'ticket' ? { id: 'late', ticket: 'late' } : undefined));
      expect(Socket.instances).toHaveLength(0);
    }
    expect(workletNodes).toHaveLength(0);
    expect(seam.api.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(stage === 'status' || stage === 'worklet' ? 0 : 1);
  } finally {
    loadWorklet?.mockReset();
    if (loadWorklet) loadWorklet.mockResolvedValue(undefined);
    vi.useRealTimers();
  }
});

it('cancels the deadline once the voice connection is ready', async () => {
  vi.useFakeTimers();
  try {
    await click('start');
    await flush();
    const socket = Socket.instances[0];
    act(() => socket.event({ type: 'ready' }));
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(latestVoice.state).toBe('listening');
    expect(socket.close).not.toHaveBeenCalled();
    expect(tracks[0].stop).not.toHaveBeenCalled();
    await click('end');
  } finally { vi.useRealTimers(); }
});

it('ends a silent voice connection that stops returning heartbeats', async () => {
  vi.useFakeTimers();
  try {
    await click('start');
    const socket = Socket.instances[0];
    act(() => socket.event({ type: 'ready', heartbeat: true }));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(socket.send.mock.calls.map(([message]) => JSON.parse(message))).toEqual([{ type: 'ping' }]);
    act(() => socket.event({ type: 'pong' }));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(socket.send).toHaveBeenCalledTimes(2);
    expect(latestVoice.state).toBe('listening');
    await act(async () => vi.advanceTimersByTimeAsync(12_000));
    expect(latestVoice.error).toBe('语音已断开，已交办事项继续执行');
    expect(tracks[0].stop).toHaveBeenCalledOnce();
    expect(socket.close).toHaveBeenCalledOnce();
    expect(seam.close).toHaveBeenCalledOnce();
    act(() => socket.event({ type: 'pong' }));
    expect(latestVoice.state).toBe('error');
  } finally { vi.useRealTimers(); }
});

it('leaves the native microphone permission prompt pending until the user decides', async () => {
  vi.useFakeTimers();
  let grant: ((value: unknown) => void) | undefined;
  seam.media.mockImplementationOnce(() => new Promise(resolve => { grant = resolve; }));
  try {
    await click('start');
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(latestVoice.state).toBe('connecting');
    expect(seam.api.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
    await click('end');
    await act(async () => grant?.({ getTracks: () => tracks, getAudioTracks: () => tracks }));
    expect(tracks[0].stop).toHaveBeenCalledOnce();
    expect(Socket.instances).toHaveLength(0);
  } finally { vi.useRealTimers(); }
});

it('ends live voice as soon as the browser goes offline and retries only when asked', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  const posts = () => seam.api.mock.calls.filter(([, init]) => init?.method === 'POST');
  try {
    await click('start');
    const socket = Socket.instances[0];
    act(() => {
      socket.event({ type: 'ready' });
      socket.event({ type: 'task', item: { id: 'existing-task' } });
    });
    online.mockReturnValue(false);
    act(() => window.dispatchEvent(new Event('offline')));
    expect(latestVoice.state).toBe('error');
    expect(latestVoice.error).toBe('语音已断开，已交办事项继续执行');
    expect(tracks[0].stop).toHaveBeenCalledOnce();
    expect(socket.close).toHaveBeenCalledOnce();
    expect(seam.close).toHaveBeenCalledOnce();
    act(() => socket.event({ type: 'task', item: { id: 'late-task' } }));
    expect(seam.onTask).toHaveBeenCalledExactlyOnceWith({ id: 'existing-task' });
    online.mockReturnValue(true);
    act(() => window.dispatchEvent(new Event('online')));
    expect(posts()).toHaveLength(1);
    await click('start');
    expect(JSON.parse(posts()[1][1].body)).toMatchObject({ taskId: 'existing-task' });
  } finally { online.mockRestore(); }
});

it('does not open voice resources if the browser is already offline', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  try {
    await click('start');
    expect(latestVoice.state).toBe('error');
    expect(latestVoice.error).toBe('请联网后重试语音');
    expect(seam.api).not.toHaveBeenCalled();
    expect(seam.media).not.toHaveBeenCalled();
    expect(Socket.instances).toHaveLength(0);
  } finally { online.mockRestore(); }
});

it('ends the call and releases the microphone when the device disconnects mid-call', async () => {
  await click('start'); const socket = Socket.instances[0];
  act(() => socket.event({ type: 'ready' })); await flush();
  act(() => tracks[0].end()); await flush();
  expect(host.textContent).toContain('error'); expect(host.textContent).toContain('麦克风已断开，已交办事项继续执行');
  expect(tracks[0].stop).toHaveBeenCalledOnce(); expect(socket.close).toHaveBeenCalled(); expect(seam.close).toHaveBeenCalledOnce();
});

it.each(['microphone','capture','network'] as const)('keeps final words copy-only after %s interruption before an answer receipt',async kind=>{
  act(()=>root.render(<Harness conversationId="c_voice_copy"/>));
  await click('start selected question');
  const socket=Socket.instances[0];
  act(()=>{
    socket.event({type:'ready'});
    socket.event({type:'transcript',final:true,text:'最后确认交期为十二月十日'});
    socket.event({type:'transcript',final:false,text:'另一个临时识别片段'});
    if(kind==='microphone')tracks[0].end();
    else if(kind==='capture')workletNodes[0].onprocessorerror();
    else socket.onclose?.();
  });
  await flush();
  expect(latestVoice.state).toBe('error');
  expect(latestVoice.unconfirmedSpeech).toMatchObject({text:'最后确认交期为十二月十日'});
  expect(latestVoice.unconfirmedSpeech?.target).toBeUndefined();
  expect(seam.onTask).not.toHaveBeenCalled();
  expect(seam.api.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);
  act(()=>root.render(<Harness conversationId="c_other_voice_copy"/>));
  expect(latestVoice.unconfirmedSpeech).toBeUndefined();
});

it.each(['creation receipt','answer receipt','restricted task','partial only'] as const)('does not retain a copy-only fallback after %s',async kind=>{
  const conversationId='c_voice_copy';
  act(()=>root.render(<Harness conversationId={conversationId}/>));
  await click(kind==='answer receipt'?'start selected question':'start');
  const socket=Socket.instances[0];
  act(()=>{
    socket.event({type:'ready'});
    socket.event({type:'transcript',final:kind!=='partial only',text:'核对上一票货的交期'});
    if(kind==='creation receipt')socket.event({type:'task',item:{id:'new-task',conversationId},creationRequestId:'voice-'+'e'.repeat(56)});
    if(kind==='answer receipt')socket.event({type:'task',item:{id:'task-with-question',conversationId},answeredQuestionId:'question-1'});
    if(kind==='restricted task')socket.event({type:'task',item:{id:'old-task',conversationId,contentRestricted:true}});
    socket.onclose?.();
  });
  await flush();
  expect(latestVoice.state).toBe('error');
  expect(latestVoice.unconfirmedSpeech).toBeUndefined();
  if(kind==='restricted task')expect(latestVoice.transcript).toBe('');
});

it('keeps the later final words when an earlier continuous task receipt arrives twice before network loss',async()=>{
  const conversationId='c_voice_copy';
  seam.api.mockImplementation(async(_url:string,init?:RequestInit)=>init?.method==='POST'
    ? {id:'be82d251-aa70-468a-8f12-4cc044b5ce37',ticket:'private-one-use-ticket'}
    : {configured:true,continuous:true,items:[]});
  act(()=>root.render(<Harness conversationId={conversationId} storageScope="actor-a"/>));
  await click('start continuous');
  const socket=Socket.instances[0];
  const item={id:'first-task',conversationId};
  const receipt={type:'task',item,creationRequestId:'voice-'+'f'.repeat(56)};
  act(()=>{
    socket.event({type:'ready'});
    socket.event({type:'transcript',final:true,text:'新建任务，核对原报价'});
    socket.event({type:'transcript',final:true,text:'新建任务，核对本次成本'});
    socket.event(receipt);
    socket.event(receipt);
    socket.event({type:'task',item});
    socket.onclose?.();
  });
  await flush();
  expect(latestVoice.continuousCount).toBe(1);
  expect(latestVoice.unconfirmedSpeech).toMatchObject({text:'新建任务，核对本次成本'});
  expect(latestVoice.unconfirmedSpeech?.target).toBeUndefined();
});

it('ends the call when the capture processor fails', async () => {
  await click('start'); const socket = Socket.instances[0];
  act(() => socket.event({ type: 'ready' })); await flush();
  act(() => workletNodes[0].onprocessorerror()); await flush();
  expect(host.textContent).toContain('麦克风采集中断，已交办事项继续执行');
  expect(tracks[0].stop).toHaveBeenCalledOnce(); expect(socket.close).toHaveBeenCalled();
});
