// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentTaskView } from '../../../../server/src/shared/mistAgentTasks';
const seam = vi.hoisted(() => ({ api: vi.fn(), media: vi.fn(), close: vi.fn(), stopAudio: vi.fn(), onTask: vi.fn(), enqueue: vi.fn(async () => undefined), unlock: vi.fn(async () => true), playbackListener: null as null | ((playing: boolean) => void) }));
vi.mock('./workspace', () => ({ mistApiRequest: (...args: any[]) => seam.api(...args) }));
const context = { audioWorklet: { addModule: vi.fn(async () => undefined) }, createMediaStreamSource: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })), createGain: vi.fn(() => ({ gain: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() })), destination: {} };
vi.mock('./voiceAudio', () => ({
  VOICE_AUTOPLAY_BLOCKED_CODE: 'VOICE_AUTOPLAY_BLOCKED',
  RealtimePcmPlayer: {
    create: () => ({
      getAudioContext: () => context,
      isPlaying: () => false,
      stop: seam.stopAudio,
      close: seam.close,
      enqueue: (...args: any[]) => seam.enqueue(...args),
      unlock: (...args: any[]) => seam.unlock(...args),
      setPlaybackListener: (fn: ((playing: boolean) => void) | null) => { seam.playbackListener = fn; },
    }),
  },
}));
import { formatVoiceErrorMessage as sharedFormatVoiceErrorMessage, isPermissionDeniedVoiceError } from '../../../../components/mist/ai';
import { formatVoiceErrorMessage, PersonalAgentVoiceProvider, useOptionalSharedPersonalAgentVoiceLiveText, usePersonalAgentVoice, useSharedPersonalAgentVoice, VOICE_BURST_MAX_FRAMES, VOICE_BURST_WINDOW_MS, VOICE_CONGESTION_FAIL_MS, VOICE_HEALTH_CHECK_MS, VOICE_SEND_BUFFER_LIMIT, VOICE_UI_DEMO_DELAY_MS } from './personalAgentVoice';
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
function Harness({ scope = 'A', workspaceId = 'company-A', conversationId, hasUnsavedChanges }: { scope?: string; workspaceId?: string; conversationId?: string; hasUnsavedChanges?: () => boolean }) {
  const voice = usePersonalAgentVoice(scope, workspaceId, seam.onTask, conversationId, hasUnsavedChanges);
  latestVoice = voice;
  return <><span data-testid="state">{voice.state}</span><span>{voice.error}</span><button onClick={() => void voice.start()}>start</button><button onClick={() => void voice.start('task-with-question', 'question-1')}>start selected question</button><button onClick={voice.end}>end</button><button onClick={voice.toggleMute}>mute</button><button onClick={voice.interrupt}>interrupt</button></>;
}
const flush = async () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const click = async (text: string) => { act(() => [...host.querySelectorAll('button')].find(button => button.textContent === text)!.click()); await flush(); };
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; vi.clearAllMocks(); Socket.instances = [];
  seam.enqueue.mockReset(); seam.enqueue.mockResolvedValue(undefined);
  seam.unlock.mockReset(); seam.unlock.mockResolvedValue(true);
  seam.close.mockReset();
  seam.playbackListener = null;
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
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it('releases microphone/playback on hangup and carries the ticket outside the URL', async () => {
  await click('start'); const socket = Socket.instances[0]; expect(socket).toBeTruthy();
  expect(socket.url).not.toContain('private-one-use-ticket'); expect(socket.protocols).toContain('bambook-ticket.private-one-use-ticket');
  act(() => socket.event({ type: 'ready' })); await click('mute');
  expect(tracks[0].enabled).toBe(false); expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'mute', muted: true }));
  await click('interrupt'); expect(seam.stopAudio).toHaveBeenCalled();
  await click('end'); expect(tracks[0].stop).toHaveBeenCalledOnce(); expect(seam.close).toHaveBeenCalledOnce(); expect(host.textContent).toContain('idle');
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
  seam.api.mockResolvedValue({ configured: false });
  await act(async () => { root.render(<Harness workspaceId="ws-unconfigured" />); });
  await click('start');
  expect(seam.media).not.toHaveBeenCalled(); expect(seam.close).toHaveBeenCalledOnce(); expect(host.textContent).toContain('平台尚未配置实时语音');
});

it('ends the call and releases the microphone when the device disconnects mid-call', async () => {
  await click('start'); const socket = Socket.instances[0];
  act(() => socket.event({ type: 'ready' })); await flush();
  act(() => tracks[0].end()); await flush();
  expect(host.textContent).toContain('error'); expect(host.textContent).toContain('麦克风已断开，已交办事项继续执行');
  expect(tracks[0].stop).toHaveBeenCalledOnce(); expect(socket.close).toHaveBeenCalled(); expect(seam.close).toHaveBeenCalledOnce();
});

it('ends the call when the capture processor fails', async () => {
  await click('start'); const socket = Socket.instances[0];
  act(() => socket.event({ type: 'ready' })); await flush();
  act(() => workletNodes[0].onprocessorerror()); await flush();
  expect(host.textContent).toContain('麦克风采集中断，已交办事项继续执行');
  expect(tracks[0].stop).toHaveBeenCalledOnce(); expect(socket.close).toHaveBeenCalled();
});

it('W58 P0-5 & Dim-3 P1: maps device/network voice errors to clear Chinese and keeps shared voice alive across page unmounts', async () => {
  expect(formatVoiceErrorMessage(new DOMException('Requested device not found', 'NotFoundError'))).toContain('未检测到可用麦克风设备');
  expect(formatVoiceErrorMessage(new DOMException('Could not start audio source', 'NotReadableError'))).toContain('其他应用占用');
  expect(formatVoiceErrorMessage(new DOMException('The operation was aborted', 'AbortError'))).toContain('麦克风启动已中断');
  expect(formatVoiceErrorMessage(new TypeError('Failed to fetch'))).toBe('网络连接异常，请稍后重试');

  // 子页面卸载（模拟语音演示切页离开 AssistantPage）时，顶层 PersonalAgentVoiceProvider 保持 WebSocket 与麦克风不断线
  let toggleChild!: (show: boolean) => void;
  function AssistantChild() {
    const voice = useSharedPersonalAgentVoice('u1:ws1:true', 'ws1', () => {}, 'conv-stay-alive');
    return <button type="button" onClick={() => void voice.start()}>start shared</button>;
  }
  function Shell() {
    const [showAssistant, setShowAssistant] = React.useState(true);
    toggleChild = setShowAssistant;
    return (
      <PersonalAgentVoiceProvider scope="u1:ws1:true" workspaceId="ws1">
        {showAssistant ? <AssistantChild /> : <div data-testid="business-page">业务演示页</div>}
      </PersonalAgentVoiceProvider>
    );
  }
  await act(async () => { root.render(<Shell />); });
  await click('start shared');
  const socket = Socket.instances[0];
  expect(socket).toBeDefined();
  act(() => socket.event({ type: 'ready' }));
  await flush();

  // 切去业务页卸载 AssistantChild
  await act(async () => { toggleChild(false); });
  expect(host.querySelector('[data-testid="business-page"]')).not.toBeNull();
  expect(socket.close).not.toHaveBeenCalled();
  expect(tracks[0].stop).not.toHaveBeenCalled();
});

it('W75-Fix-A: clears provider conversationId when explicitly set to undefined without bleeding the prior conversation', async () => {
  let setConv!: (id: string | undefined) => void;
  function AssistantChild({ conversationId }: { conversationId?: string }) {
    const voice = useSharedPersonalAgentVoice('u1:ws1:true', 'ws1', () => {}, conversationId);
    return <button type="button" onClick={() => void voice.start()}>start shared</button>;
  }
  function Shell() {
    const [conversationId, setConversationId] = React.useState<string | undefined>('conv-1');
    setConv = setConversationId;
    return (
      <PersonalAgentVoiceProvider scope="u1:ws1:true" workspaceId="ws1">
        <AssistantChild conversationId={conversationId} />
      </PersonalAgentVoiceProvider>
    );
  }
  await act(async () => { root.render(<Shell />); });
  await click('start shared');
  const firstSocket = Socket.instances[0];
  act(() => firstSocket.event({ type: 'ready' }));
  await flush();

  // Transition mounted consumer to undefined -> clears provider conversationId and closes previous socket
  await act(async () => { setConv(undefined); });
  await flush();
  expect(firstSocket.close).toHaveBeenCalled();
  expect(tracks[0].stop).toHaveBeenCalledTimes(1);

  await click('start shared');
  const posts = seam.api.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(init.body));
  expect(posts).toHaveLength(2);
  expect(posts[0]).toMatchObject({ conversationId: 'conv-1' });
  expect(posts[1]).not.toHaveProperty('conversationId');
});

it('W151 P2-12/13: re-checks voice status after initial false, guards setTaskListener cleanup by identity, and shares formatVoiceErrorMessage', async () => {
  expect(formatVoiceErrorMessage).toBe(sharedFormatVoiceErrorMessage);
  expect(isPermissionDeniedVoiceError('not-allowed')).toBe(true);
  expect(isPermissionDeniedVoiceError('service-not-allowed')).toBe(true);
  expect(isPermissionDeniedVoiceError(new DOMException('denied', 'NotAllowedError'))).toBe(true);
  expect(isPermissionDeniedVoiceError('no-speech')).toBe(false);
  expect(formatVoiceErrorMessage('not-allowed', 'speech')).toBe('请允许麦克风权限后重试');
  expect(formatVoiceErrorMessage('not-allowed', 'realtime')).toContain('网站设置中将麦克风改为允许');

  // 1) 初始预检返回 configured: false，随后后台新开启语音 -> 点击 start 仍发起实查并成功建连
  let configured = false;
  seam.api.mockImplementation(async (url: string, init: any) => {
    if (init?.method === 'POST') return { id: 'call-recheck', ticket: 'ticket-recheck' };
    return { configured };
  });
  await act(async () => { root.render(<Harness workspaceId="ws-toggle" />); });
  await flush();
  configured = true;
  await click('start');
  expect(Socket.instances).toHaveLength(1);
  expect(seam.media).toHaveBeenCalledTimes(1);

  // 2) 双挂载切换时，旧消费者 unmount 调用 setTaskListener(null, listener) 不误清新消费者的 listener
  const taskFromOld = vi.fn();
  const taskFromNew = vi.fn();
  function ConsumerA() {
    useSharedPersonalAgentVoice('u1:ws-dual', 'ws-dual', taskFromOld, 'conv-dual');
    return <span>consumer-a</span>;
  }
  function ConsumerB() {
    const voice = useSharedPersonalAgentVoice('u1:ws-dual', 'ws-dual', taskFromNew, 'conv-dual');
    return <button type="button" onClick={() => void voice.start()}>start dual</button>;
  }
  let setMode!: (m: 'a' | 'both' | 'b') => void;
  function DualShell() {
    const [mode, updateMode] = React.useState<'a' | 'both' | 'b'>('a');
    setMode = updateMode;
    return (
      <PersonalAgentVoiceProvider scope="u1:ws-dual" workspaceId="ws-dual">
        {(mode === 'a' || mode === 'both') && <ConsumerA />}
        {(mode === 'both' || mode === 'b') && <ConsumerB />}
      </PersonalAgentVoiceProvider>
    );
  }
  Socket.instances = [];
  await act(async () => { root.render(<DualShell />); });
  await act(async () => { setMode('both'); });
  await act(async () => { setMode('b'); });
  await click('start dual');
  const dualSocket = Socket.instances[0];
  act(() => dualSocket.event({ type: 'ready' }));
  act(() => dualSocket.event({ type: 'task', item: { id: 'task-dual', conversationId: 'conv-dual' } }));
  await flush();
  expect(taskFromOld).not.toHaveBeenCalled();
  expect(taskFromNew).toHaveBeenCalledWith(expect.objectContaining({ id: 'task-dual' }));
});

it('W156 ui_demo guard: delays auto-execute with cancel/confirm controls, clears timers on cancel/replace/close/scope-switch/unmount, and downgrades on dirty forms', async () => {
  vi.useFakeTimers();
  const dispatched: Array<Record<string, unknown>> = [];
  const onPrompt = (event: Event) => dispatched.push((event as CustomEvent<Record<string, unknown>>).detail);
  window.addEventListener('mist:xiaozhu-prompt', onPrompt);
  try {
    let dirty = false;
    await act(async () => { root.render(<Harness scope="demo-1" workspaceId="ws-demo" hasUnsavedChanges={() => dirty} />); });
    await click('start');
    const socket = Socket.instances[0];
    act(() => socket.event({ type: 'ready' }));

    // 1) Clean form: does not dispatch synchronously; executes once after grace window
    act(() => socket.event({ type: 'ui_demo', prompt: '演示创建订单' }));
    expect(dispatched).toHaveLength(0);
    expect(latestVoice.pendingUiDemo).toMatchObject({ prompt: '演示创建订单', autoExecute: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(VOICE_UI_DEMO_DELAY_MS - 50); });
    expect(dispatched).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(60); });
    expect(latestVoice.pendingUiDemo).toBeNull();
    expect(dispatched).toEqual([{ prompt: '演示创建订单', autoExecute: true, source: 'voice' }]);

    // 2) Explicit cancel -> zero side effects
    dispatched.length = 0;
    act(() => socket.event({ type: 'ui_demo', prompt: '误触演示' }));
    expect(latestVoice.pendingUiDemo?.prompt).toBe('误触演示');
    act(() => latestVoice.cancelUiDemo());
    expect(latestVoice.pendingUiDemo).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(VOICE_UI_DEMO_DELAY_MS + 200); });
    expect(dispatched).toHaveLength(0);

    // 3) Explicit confirm -> dispatches immediately once, no double execution
    act(() => socket.event({ type: 'ui_demo', prompt: '立即演示订单' }));
    act(() => latestVoice.confirmUiDemo());
    expect(latestVoice.pendingUiDemo).toBeNull();
    expect(dispatched).toEqual([{ prompt: '立即演示订单', autoExecute: true, source: 'voice' }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(VOICE_UI_DEMO_DELAY_MS + 200); });
    expect(dispatched).toHaveLength(1);

    // 4) Newer ui_demo replaces pending timer
    dispatched.length = 0;
    act(() => socket.event({ type: 'ui_demo', prompt: '旧指令' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(VOICE_UI_DEMO_DELAY_MS / 2); });
    act(() => socket.event({ type: 'ui_demo', prompt: '新指令' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(VOICE_UI_DEMO_DELAY_MS + 50); });
    expect(dispatched).toEqual([{ prompt: '新指令', autoExecute: true, source: 'voice' }]);

    // 5) Dirty form when ui_demo arrives -> immediate downgrade to autoExecute: false
    dispatched.length = 0;
    dirty = true;
    act(() => socket.event({ type: 'ui_demo', prompt: '填表时误触发' }));
    expect(latestVoice.pendingUiDemo).toBeNull();
    expect(dispatched).toEqual([{ prompt: '填表时误触发', autoExecute: false, source: 'voice', reason: 'unsaved' }]);

    // 6) Form becomes dirty DURING grace window -> re-check downgrades at dispatch time
    dispatched.length = 0;
    dirty = false;
    act(() => socket.event({ type: 'ui_demo', prompt: '中途开始编辑' }));
    expect(latestVoice.pendingUiDemo?.prompt).toBe('中途开始编辑');
    dirty = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(VOICE_UI_DEMO_DELAY_MS + 50); });
    expect(dispatched).toEqual([{ prompt: '中途开始编辑', autoExecute: false, source: 'voice', reason: 'unsaved' }]);

    // 7) Cleanup on hangup (end)
    dispatched.length = 0;
    dirty = false;
    act(() => socket.event({ type: 'ui_demo', prompt: '挂断前指令' }));
    await click('end');
    expect(latestVoice.pendingUiDemo).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(VOICE_UI_DEMO_DELAY_MS + 200); });
    expect(dispatched).toHaveLength(0);

    // 8) Cleanup on scope switch
    await click('start');
    const socket2 = Socket.instances[1];
    act(() => socket2.event({ type: 'ready' }));
    act(() => socket2.event({ type: 'ui_demo', prompt: '切账号前指令' }));
    act(() => root.render(<Harness scope="demo-2" workspaceId="ws-demo-2" hasUnsavedChanges={() => dirty} />));
    expect(latestVoice.pendingUiDemo).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(VOICE_UI_DEMO_DELAY_MS + 200); });
    expect(dispatched).toHaveLength(0);
  } finally {
    window.removeEventListener('mist:xiaozhu-prompt', onPrompt);
    vi.useRealTimers();
  }
});

it('W156 red-team fixes: fails safe to autoExecute:false when hasUnsavedChanges throws and cancels pending ui_demo on speech_started or interrupt', async () => {
  vi.useFakeTimers();
  const dispatched: Array<Record<string, unknown>> = [];
  const onPrompt = (event: Event) => dispatched.push((event as CustomEvent<Record<string, unknown>>).detail);
  window.addEventListener('mist:xiaozhu-prompt', onPrompt);
  try {
    let shouldThrow = true;
    await act(async () => {
      root.render(
        <Harness
          scope="demo-rt"
          workspaceId="ws-demo-rt"
          hasUnsavedChanges={() => {
            if (shouldThrow) throw new Error('guard exploded');
            return false;
          }}
        />,
      );
    });
    await click('start');
    const socket = Socket.instances[0];
    act(() => socket.event({ type: 'ready' }));

    // 1) Throw on arrival -> no uncaught exception, immediately downgraded
    expect(() => act(() => socket.event({ type: 'ui_demo', prompt: '异常降级演示' }))).not.toThrow();
    expect(latestVoice.pendingUiDemo).toBeNull();
    expect(dispatched).toEqual([{ prompt: '异常降级演示', autoExecute: false, source: 'voice', reason: 'unsaved' }]);

    // 2) Throw when timer fires -> downgraded safely
    dispatched.length = 0;
    shouldThrow = false;
    act(() => socket.event({ type: 'ui_demo', prompt: '定时器时异常' }));
    expect(latestVoice.pendingUiDemo?.prompt).toBe('定时器时异常');
    shouldThrow = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(VOICE_UI_DEMO_DELAY_MS + 50); });
    expect(dispatched).toEqual([{ prompt: '定时器时异常', autoExecute: false, source: 'voice', reason: 'unsaved' }]);

    // 3) Throw on explicit confirm -> downgraded safely
    dispatched.length = 0;
    shouldThrow = false;
    act(() => socket.event({ type: 'ui_demo', prompt: '确认时异常' }));
    shouldThrow = true;
    expect(() => act(() => latestVoice.confirmUiDemo())).not.toThrow();
    expect(dispatched).toEqual([{ prompt: '确认时异常', autoExecute: false, source: 'voice', reason: 'unsaved' }]);

    // 4) speech_started clears pending timer
    dispatched.length = 0;
    shouldThrow = false;
    act(() => socket.event({ type: 'ui_demo', prompt: '口头打断前指令' }));
    expect(latestVoice.pendingUiDemo?.prompt).toBe('口头打断前指令');
    act(() => socket.event({ type: 'speech_started' }));
    expect(latestVoice.pendingUiDemo).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(VOICE_UI_DEMO_DELAY_MS + 200); });
    expect(dispatched).toHaveLength(0);

    // 5) interrupt() clears pending timer
    act(() => socket.event({ type: 'ui_demo', prompt: '手动打断前指令' }));
    expect(latestVoice.pendingUiDemo?.prompt).toBe('手动打断前指令');
    await click('interrupt');
    expect(latestVoice.pendingUiDemo).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(VOICE_UI_DEMO_DELAY_MS + 200); });
    expect(dispatched).toHaveLength(0);
  } finally {
    window.removeEventListener('mist:xiaozhu-prompt', onPrompt);
    vi.useRealTimers();
  }
});

it('stops late-resolving MediaStream tracks when statusPromise rejects while getUserMedia is pending', async () => {
  await flush(); // let preflight voice/status set voiceConfiguredRef = true
  let rejectStatus!: (err: unknown) => void;
  let resolveMedia!: (stream: unknown) => void;
  seam.api.mockImplementation((url: string, init: any) => {
    if (init?.method !== 'POST' && url.includes('/voice/status')) {
      return new Promise((_res, rej) => { rejectStatus = rej; });
    }
    return Promise.resolve({ id: 'call', ticket: 't' });
  });
  seam.media.mockImplementation(() => new Promise(resolve => { resolveMedia = resolve; }));

  await click('start');
  expect(seam.media).toHaveBeenCalledOnce();
  rejectStatus(new Error('语音状态检查失败'));
  await flush();
  expect(latestVoice.state).toBe('error');
  expect(tracks[0].stop).not.toHaveBeenCalled();

  resolveMedia({ getTracks: () => tracks, getAudioTracks: () => tracks });
  await flush();
  expect(tracks[0].stop).toHaveBeenCalledOnce();
  expect(Socket.instances).toHaveLength(0);
  expect(seam.api.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});

it('stops already-resolved MediaStream tracks when statusPromise rejects afterwards', async () => {
  await flush(); // let preflight voice/status set voiceConfiguredRef = true
  let rejectStatus!: (err: unknown) => void;
  let resolveMedia!: (stream: unknown) => void;
  seam.api.mockImplementation((url: string, init: any) => {
    if (init?.method !== 'POST' && url.includes('/voice/status')) {
      return new Promise((_res, rej) => { rejectStatus = rej; });
    }
    return Promise.resolve({ id: 'call', ticket: 't' });
  });
  seam.media.mockImplementation(() => new Promise(resolve => { resolveMedia = resolve; }));

  await click('start');
  resolveMedia({ getTracks: () => tracks, getAudioTracks: () => tracks });
  await flush();
  expect(tracks[0].stop).not.toHaveBeenCalled();

  rejectStatus(new Error('语音状态检查失败'));
  await flush();
  expect(latestVoice.state).toBe('error');
  expect(tracks[0].stop).toHaveBeenCalledOnce();
  expect(Socket.instances).toHaveLength(0);
});

it('does not produce an unhandled rejection when statusPromise rejects before mediaPromise rejects', async () => {
  await flush(); // let preflight voice/status set voiceConfiguredRef = true
  let rejectStatus!: (err: unknown) => void;
  let rejectMedia!: (err: unknown) => void;
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    seam.api.mockImplementation((url: string, init: any) => {
      if (init?.method !== 'POST' && url.includes('/voice/status')) {
        return new Promise((_res, rej) => { rejectStatus = rej; });
      }
      return Promise.resolve({ id: 'call', ticket: 't' });
    });
    seam.media.mockImplementation(() => new Promise((_res, rej) => { rejectMedia = rej; }));

    await click('start');
    rejectStatus(new Error('语音状态检查失败'));
    await flush();
    expect(latestVoice.state).toBe('error');

    rejectMedia(new Error('麦克风权限被拒绝'));
    await flush();
    expect(unhandled).toHaveLength(0);
    expect(Socket.instances).toHaveLength(0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

it('Track C P1-3: clears selection on terminal tasks & stale binding errors, keeps toggleMute StrictMode-safe, and resumes suspended/interrupted AudioContext', async () => {
  // 1. AudioContext suspended/interrupted triggers proactive resume()
  const ctxAny = context as any;
  const listeners = new Map<string, Set<() => void>>();
  ctxAny.state = 'suspended';
  ctxAny.resume = vi.fn(async () => { ctxAny.state = 'running'; });
  ctxAny.addEventListener = vi.fn((ev: string, fn: () => void) => {
    if (!listeners.has(ev)) listeners.set(ev, new Set());
    listeners.get(ev)!.add(fn);
  });
  ctxAny.removeEventListener = vi.fn((ev: string, fn: () => void) => { listeners.get(ev)?.delete(fn); });

  try {
    // Mount inside React.StrictMode to verify toggleMute side effects are NOT doubled
    await act(async () => { root.render(<React.StrictMode><Harness /></React.StrictMode>); });
    await click('start');
    expect(ctxAny.resume).toHaveBeenCalled();

    const socket = Socket.instances[0];
    act(() => socket.event({ type: 'ready' }));
    await flush();

    // Simulate OS interruption (e.g. iOS Safari) -> statechange triggers resume()
    ctxAny.resume.mockClear();
    ctxAny.state = 'interrupted';
    act(() => { listeners.get('statechange')?.forEach(fn => fn()); });
    expect(ctxAny.resume).toHaveBeenCalledTimes(1);

    // toggleMute under StrictMode sends mute message exactly ONCE
    socket.send.mockClear();
    await click('mute');
    expect(tracks[0].enabled).toBe(false);
    expect(socket.send).toHaveBeenCalledTimes(1);
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'mute', muted: true }));

    // 2. Terminal task via WS task event clears selection so next parameterless start() does NOT rebind completed task
    act(() => {
      socket.event({ type: 'task', item: { id: 'done-task', state: 'running' } });
      socket.event({ type: 'task', item: { id: 'done-task', state: 'succeeded' } });
      socket.onclose?.();
    });
    await flush();
    await click('start');
    let posts = seam.api.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(init.body));
    expect(posts.at(-1)).not.toHaveProperty('taskId');

    // 3. followTask with terminal state also clears selection
    const socket2 = Socket.instances[1];
    act(() => {
      socket2.event({ type: 'ready' });
      socket2.event({ type: 'task', item: { id: 'follow-done', state: 'running' } });
      latestVoice.followTask({ id: 'follow-done', state: 'cancelled' } as any);
      socket2.onclose?.();
    });
    await flush();
    await click('start');
    posts = seam.api.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(init.body));
    expect(posts.at(-1)).not.toHaveProperty('taskId');

    // 4. Stale binding error code without questionId clears selection on POST failure
    const socket3 = Socket.instances[2];
    act(() => {
      socket3.event({ type: 'ready' });
      socket3.event({ type: 'task', item: { id: 'stale-no-q', state: 'running' } });
      socket3.onclose?.();
    });
    await flush();
    seam.api.mockImplementationOnce(async () => ({ configured: true }))
      .mockImplementationOnce(async () => { throw Object.assign(new Error('任务已结束'), { code: 'AGENT_TASK_NOT_READY' }); });
    await click('start');
    expect(latestVoice.state).toBe('error');
    await click('start');
    posts = seam.api.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(init.body));
    expect(posts.at(-1)).not.toHaveProperty('taskId');
  } finally {
    delete ctxAny.state;
    delete ctxAny.resume;
    delete ctxAny.addEventListener;
    delete ctxAny.removeEventListener;
  }
});

it('W3-A P0-1: survives Safari VOICE_AUTOPLAY_BLOCKED without ending the call, exposes unlockAudio(), supports webkitAudioContext, catches close(), and uses 1000ms health check + playback listener', async () => {
  vi.useFakeTimers();
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
  try {
    // 1) webkitAudioContext fallback when window.AudioContext is absent
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('webkitAudioContext', class {});
    seam.close.mockRejectedValueOnce(new Error('already closed'));

    await click('start');
    const socket = Socket.instances[0];
    expect(socket).toBeDefined();
    act(() => socket.event({ type: 'ready' }));
    await flush();

    // Health check timer must use 1000ms (not 150ms)
    expect(VOICE_HEALTH_CHECK_MS).toBe(1000);
    expect(setIntervalSpy.mock.calls.some(([, ms]) => ms === 1000)).toBe(true);
    expect(setIntervalSpy.mock.calls.some(([, ms]) => ms === 150)).toBe(false);

    // 2) Playback listener drives speaking <-> listening immediately without waiting for timer
    act(() => seam.playbackListener?.(true));
    expect(latestVoice.state).toBe('speaking');
    act(() => seam.playbackListener?.(false));
    expect(latestVoice.state).toBe('listening');

    // 3) VOICE_AUTOPLAY_BLOCKED sets audioBlocked=true and MUST NOT kill the call or stop mic/captions
    seam.enqueue.mockRejectedValueOnce(Object.assign(new Error('浏览器阻止了语音自动播放'), { code: 'VOICE_AUTOPLAY_BLOCKED' }));
    act(() => {
      socket.event({ type: 'audio', audio: 'AAAA' });
      socket.event({ type: 'transcript', final: false, text: '查看订单' });
      socket.event({ type: 'reply', final: false, text: '好的，我来核对' });
    });
    await flush();
    expect(latestVoice.audioBlocked).toBe(true);
    expect(latestVoice.state).toBe('listening');
    expect(latestVoice.transcript).toBe('查看订单');
    expect(latestVoice.reply).toBe('好的，我来核对');
    expect(socket.close).not.toHaveBeenCalled();
    expect(tracks[0].stop).not.toHaveBeenCalled();

    // 4) User gesture unlockAudio() clears audioBlocked
    await act(async () => { await latestVoice.unlockAudio(); });
    expect(seam.unlock).toHaveBeenCalledOnce();
    expect(latestVoice.audioBlocked).toBe(false);

    // 5) dispose() swallows rejected player.close() with zero unhandledRejection
    await click('end');
    await flush();
    expect(unhandled).toHaveLength(0);
  } finally {
    setIntervalSpy.mockRestore();
    process.off('unhandledRejection', onUnhandled);
    vi.useRealTimers();
  }
});

it('W3-A P0-3: sheds audio frames on >64KB congestion (fails only after >5s), throttles main-thread bursts to 2 frames/80ms, and isolates useSharedPersonalAgentVoice from transcript/reply re-renders', async () => {
  vi.useFakeTimers();
  try {
    // Part A: Client audio frame shedding + burst throttling
    await click('start');
    const socket = Socket.instances[0];
    act(() => socket.event({ type: 'ready' }));
    await flush();
    const portHandler = workletNodes[0].port.onmessage as (ev: MessageEvent<ArrayBuffer>) => void;
    const frame = new ArrayBuffer(640);

    // Burst of 5 frames within same 80ms window -> only VOICE_BURST_MAX_FRAMES (2) sent
    for (let i = 0; i < 5; i++) portHandler({ data: frame } as MessageEvent<ArrayBuffer>);
    expect(socket.send).toHaveBeenCalledTimes(VOICE_BURST_MAX_FRAMES);

    // After 80ms window elapses -> next 2 frames accepted
    vi.advanceTimersByTime(VOICE_BURST_WINDOW_MS);
    for (let i = 0; i < 4; i++) portHandler({ data: frame } as MessageEvent<ArrayBuffer>);
    expect(socket.send).toHaveBeenCalledTimes(VOICE_BURST_MAX_FRAMES * 2);

    // Congestion > 64KB drops frames silently for <= 5s, recovers cleanly if buffer drains
    socket.send.mockClear();
    socket.bufferedAmount = VOICE_SEND_BUFFER_LIMIT + 1;
    portHandler({ data: frame } as MessageEvent<ArrayBuffer>);
    vi.advanceTimersByTime(3000);
    portHandler({ data: frame } as MessageEvent<ArrayBuffer>);
    expect(socket.send).not.toHaveBeenCalled();
    expect(latestVoice.state).toBe('listening');

    // Recover before 5s -> resets congestion window and resumes sending
    socket.bufferedAmount = 0;
    vi.advanceTimersByTime(VOICE_BURST_WINDOW_MS);
    portHandler({ data: frame } as MessageEvent<ArrayBuffer>);
    expect(socket.send).toHaveBeenCalledTimes(1);

    // Continuous congestion > 5s -> fails the call
    socket.bufferedAmount = VOICE_SEND_BUFFER_LIMIT + 1;
    portHandler({ data: frame } as MessageEvent<ArrayBuffer>);
    vi.advanceTimersByTime(VOICE_CONGESTION_FAIL_MS + 10);
    act(() => { portHandler({ data: frame } as MessageEvent<ArrayBuffer>); });
    expect(latestVoice.state).toBe('error');
    expect(latestVoice.error).toContain('语音网络拥堵');

    // Part B: PersonalAgentVoiceContext isolation — transcript/reply deltas MUST NOT re-render useSharedPersonalAgentVoice consumers
    Socket.instances = [];
    let pageRenders = 0;
    let liveRenders = 0;
    const LiveSubtitle = React.memo(function LiveSubtitle() {
      liveRenders++;
      const live = useOptionalSharedPersonalAgentVoiceLiveText();
      return <div data-testid="live-sub">{live?.transcript}|{live?.reply}</div>;
    });
    const FakeAssistantPage = React.memo(function FakeAssistantPage() {
      pageRenders++;
      const shared = useSharedPersonalAgentVoice('u1:ws-iso:true', 'ws-iso', () => {}, 'conv-iso');
      return (
        <div>
          <span data-testid="shared-state">{shared.state}</span>
          <button type="button" onClick={() => void shared.start()}>start iso</button>
          <LiveSubtitle />
        </div>
      );
    });
    await act(async () => {
      root.render(
        <PersonalAgentVoiceProvider scope="u1:ws-iso:true" workspaceId="ws-iso">
          <FakeAssistantPage />
        </PersonalAgentVoiceProvider>,
      );
    });
    await click('start iso');
    const isoSocket = Socket.instances[0];
    act(() => isoSocket.event({ type: 'ready' }));
    await flush();

    const pageRendersBeforeDeltas = pageRenders;
    const liveRendersBeforeDeltas = liveRenders;
    for (let i = 1; i <= 10; i++) {
      act(() => {
        isoSocket.event({ type: 'transcript', final: false, text: `用户话语${i}` });
        isoSocket.event({ type: 'reply', final: false, text: `字${i}` });
      });
    }
    expect(pageRenders).toBe(pageRendersBeforeDeltas);
    expect(liveRenders).toBeGreaterThan(liveRendersBeforeDeltas);
    expect(host.querySelector('[data-testid="live-sub"]')?.textContent).toContain('用户话语10|字1字2');
  } finally {
    vi.useRealTimers();
  }
});

it('W6-B P1-7: forwards initial currentPage to /voice/sessions and silently syncs page_context over WS when route or focused record changes', async () => {
  let sessionBody: any = null;
  seam.api.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/voice/status')) return { configured: true };
    if (url.endsWith('/voice/sessions')) {
      sessionBody = JSON.parse(String(init?.body ?? '{}'));
      return { id: 'vs-page', ticket: 'tk-page' };
    }
    return {};
  });

  function PageVoiceHost({ currentPage }: { currentPage?: string }) {
    const shared = useSharedPersonalAgentVoice('u1:ws-page:true', 'ws-page', () => {}, 'conv-page');
    return (
      <div>
        <span data-testid="page-state">{shared.state}</span>
        <span data-testid="page-prop">{currentPage}</span>
        <button type="button" onClick={() => void shared.start()}>start page voice</button>
      </div>
    );
  }

  await act(async () => {
    root.render(
      <PersonalAgentVoiceProvider scope="u1:ws-page:true" workspaceId="ws-page" currentPage="订单详情 · SO-2026-001">
        <PageVoiceHost currentPage="订单详情 · SO-2026-001" />
      </PersonalAgentVoiceProvider>,
    );
  });

  await click('start page voice');
  expect(sessionBody?.currentPage).toBe('订单详情 · SO-2026-001');

  const ws = Socket.instances[0];
  act(() => ws.event({ type: 'ready' }));
  await flush();

  // No redundant page_context immediately after ready if page hasn't changed
  const sentBefore = ws.send.mock.calls.map(c => String(c[0]));
  expect(sentBefore.some(msg => msg.includes('"page_context"'))).toBe(false);

  // Switch page/focused record mid-call -> silently sends page_context without stopping audio playback
  seam.stopAudio.mockClear();
  await act(async () => {
    root.render(
      <PersonalAgentVoiceProvider scope="u1:ws-page:true" workspaceId="ws-page" currentPage="财务管理 · INV-2026-009">
        <PageVoiceHost currentPage="财务管理 · INV-2026-009" />
      </PersonalAgentVoiceProvider>,
    );
  });
  await flush();
  const pageFrames = ws.send.mock.calls
    .map(c => { try { return JSON.parse(String(c[0])); } catch { return null; } })
    .filter(m => m?.type === 'page_context');
  expect(pageFrames).toEqual([{ type: 'page_context', currentPage: '财务管理 · INV-2026-009' }]);
  expect(seam.stopAudio).not.toHaveBeenCalled();

  // Re-render with identical currentPage -> no duplicate WS frame
  await act(async () => {
    root.render(
      <PersonalAgentVoiceProvider scope="u1:ws-page:true" workspaceId="ws-page" currentPage="财务管理 · INV-2026-009">
        <PageVoiceHost currentPage="财务管理 · INV-2026-009" />
      </PersonalAgentVoiceProvider>,
    );
  });
  await flush();
  const pageFramesAfter = ws.send.mock.calls
    .map(c => { try { return JSON.parse(String(c[0])); } catch { return null; } })
    .filter(m => m?.type === 'page_context');
  expect(pageFramesAfter).toHaveLength(1);
});
