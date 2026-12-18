import * as React from 'react';
import type { AgentTaskView } from '../../../../server/src/shared/mistAgentTasks';
import { interfaceLocale, uiText } from '../../../../services/interfaceLanguage';
import { mistApiRequest } from './workspace';
import { RealtimePcmPlayer } from './voiceAudio';

export type VoiceState = 'idle' | 'connecting' | 'listening' | 'speaking' | 'error';

/** 将浏览器麦克风设备/网络原始英文报错映射为清晰中文提示，不直接抛出底层英文异常。 */
export function formatVoiceErrorMessage(error: unknown): string {
  const name = error instanceof DOMException || error instanceof Error ? error.name : '';
  const raw = error instanceof Error ? error.message.trim() : typeof error === 'string' ? error.trim() : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return uiText('请允许使用麦克风后重试（若浏览器未弹窗，请在网站设置中将麦克风改为允许）');
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return uiText('未检测到可用麦克风设备，请检查设备连接后重试');
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return uiText('麦克风正被其他应用占用或无法启动，请关闭占用程序后重试');
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return uiText('当前麦克风不支持所需的音频参数，请更换录音设备后重试');
  }
  if (name === 'AbortError') {
    return uiText('麦克风启动已中断，请重试');
  }
  if (name === 'SecurityError') {
    return uiText('当前页面环境不支持麦克风权限，请确认使用安全连接访问');
  }
  if (/failed to fetch|load failed|networkerror|network request failed|fetch failed/i.test(raw)) {
    return uiText('网络连接异常，请稍后重试');
  }
  if (raw) return uiText(raw);
  return uiText('语音连接失败，请重试');
}
type Resources = { socket?: WebSocket; stream?: MediaStream; player?: RealtimePcmPlayer; capture?: AudioWorkletNode; source?: MediaStreamAudioSourceNode; gain?: GainNode; timer?: ReturnType<typeof setInterval> };
type VoiceTaskBinding = { taskId: string; questionId?: string };
/** A call stays with its original account, company and conversation. */
export function usePersonalAgentVoice(scope: string, workspaceId: string | undefined, onTask: (task: AgentTaskView) => void, conversationId?: string) {
  const callScope = JSON.stringify([scope, conversationId]);
  // Legacy groups have display IDs only; the older ticket behavior remains available.
  const storedConversationId = conversationId?.startsWith('legacy_') ? undefined : conversationId;
  const [state, setState] = React.useState<VoiceState>('idle'), [error, setError] = React.useState('');
  const [muted, setMuted] = React.useState(false), [transcript, setTranscript] = React.useState(''), [reply, setReply] = React.useState('');
  const resources = React.useRef<Resources>({}), generation = React.useRef(0), selection = React.useRef<VoiceTaskBinding | undefined>(undefined);
  const onTaskRef = React.useRef(onTask); onTaskRef.current = onTask;
  const liveScope = React.useRef(callScope); liveScope.current = callScope;
  const dispose = React.useCallback(() => {
    generation.current++;
    const r = resources.current; resources.current = {};
    if (r.timer) clearInterval(r.timer);
    r.stream?.getTracks().forEach(track => track.stop());
    r.capture?.disconnect(); r.source?.disconnect(); r.gain?.disconnect();
    if (r.socket && r.socket.readyState < WebSocket.CLOSING) r.socket.close();
    void r.player?.close();
  }, []);
  const end = React.useCallback(() => { dispose(); setState('idle'); setMuted(false); }, [dispose]);
  const voiceConfiguredRef = React.useRef<boolean | null>(null);
  React.useEffect(() => {
    voiceConfiguredRef.current = null;
    if (!workspaceId) return;
    let alive = true;
    void mistApiRequest(`/api/mist/workspaces/${encodeURIComponent(workspaceId)}/voice/status`)
      .then((res: { configured?: boolean }) => { if (alive) voiceConfiguredRef.current = Boolean(res?.configured); })
      .catch(() => { /* 点击时再实查 */ });
    return () => { alive = false; };
  }, [workspaceId]);
  React.useEffect(() => { setState('idle'); setError(''); setTranscript(''); setReply(''); selection.current = undefined; return dispose; }, [callScope, dispose]);
  const start = React.useCallback(async (taskId?: string, questionId?: string) => {
    if (!workspaceId || liveScope.current !== callScope) return;
    dispose(); const epoch = generation.current, r: Resources = {}; resources.current = r;
    const current = () => generation.current === epoch && liveScope.current === callScope;
    const fail = (message: string, code?: string) => {
      if (!current()) return;
      if (code === 'VOICE_ACCESS_CHANGED') { selection.current = undefined; setReply(''); }
      dispose(); setState('error'); setError(message); setMuted(false);
    };
    setState('connecting'); setError(''); setMuted(false); setTranscript(''); setReply('');
    if (taskId) selection.current = { taskId, questionId };
    let ticketBinding: VoiceTaskBinding | undefined;
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext || !window.AudioWorkletNode) throw new Error('当前设备不支持实时语音');
      // Unlock playback within the original click, before any network or permission wait.
      r.player = RealtimePcmPlayer.create(24000);
      if (voiceConfiguredRef.current === false) throw new Error('平台尚未配置实时语音');
      const statusPromise = mistApiRequest(`/api/mist/workspaces/${encodeURIComponent(workspaceId)}/voice/status`);
      // 若已预检确认平台支持语音，必须在点击同步栈内立即触发 getUserMedia，避免 macOS Safari 等待网络后丢失用户手势而不弹窗。
      const mediaConstraints = { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } };
      let stream: MediaStream;
      if (voiceConfiguredRef.current === true) {
        const mediaPromise = navigator.mediaDevices.getUserMedia(mediaConstraints);
        const [status, acquired] = await Promise.all([statusPromise, mediaPromise]);
        voiceConfiguredRef.current = Boolean(status?.configured);
        if (!current()) { acquired.getTracks().forEach(track => track.stop()); return; }
        if (!status.configured) { acquired.getTracks().forEach(track => track.stop()); throw new Error('平台尚未配置实时语音'); }
        stream = acquired;
      } else {
        const status = await statusPromise;
        voiceConfiguredRef.current = Boolean(status?.configured);
        if (!current()) return;
        if (!status.configured) throw new Error('平台尚未配置实时语音');
        stream = await navigator.mediaDevices.getUserMedia(mediaConstraints);
        if (!current()) { stream.getTracks().forEach(track => track.stop()); return; }
      }
      r.stream = stream;
      for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => fail('麦克风已断开，已交办事项继续执行'), { once: true });
      const context = r.player.getAudioContext();
      await context.audioWorklet.addModule(new URL('./voiceCapture.worklet.js', import.meta.url));
      if (!current()) return;
      ticketBinding = selection.current;
      const bound = ticketBinding?.taskId;
      const session = await mistApiRequest(`/api/mist/workspaces/${encodeURIComponent(workspaceId)}/voice/sessions`, {
        method: 'POST',
        body: JSON.stringify({ locale: interfaceLocale(), taskId: bound, conversationId: storedConversationId, questionId: ticketBinding?.questionId }),
      });
      if (!current()) return;
      const url = new URL('/api/mist/voice/stream', window.location.href); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.searchParams.set('id', session.id);
      const socket = new WebSocket(url, ['bambook-voice-v1', 'bambook-ticket.' + session.ticket]); r.socket = socket; socket.binaryType = 'arraybuffer';
      socket.onmessage = event => {
        if (!current()) return;
        let message: any; try { message = JSON.parse(event.data); } catch { fail('语音响应无效，请重试'); return; }
        if (message.type === 'ready') {
          const selectedTaskId = selection.current?.taskId;
          if (selectedTaskId && selectedTaskId !== bound) socket.send(JSON.stringify({ type: 'bind_task', taskId: selectedTaskId }));
          r.source = context.createMediaStreamSource(stream);
          r.capture = new AudioWorkletNode(context, 'bambook-voice-capture');
          // Microphone or capture loss ends the call; delegated tasks keep running server-side.
          r.capture.onprocessorerror = () => fail('麦克风采集中断，已交办事项继续执行');
          r.gain = context.createGain(); r.gain.gain.value = 0;
          r.capture.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
            if (!current() || socket.readyState !== WebSocket.OPEN || !stream.getAudioTracks().some(track => track.enabled)) return;
            if (socket.bufferedAmount > 64_000) { fail('语音网络拥堵，请重新连接'); return; }
            socket.send(data);
          };
          r.source.connect(r.capture); r.capture.connect(r.gain); r.gain.connect(context.destination);
          setState('listening');
          r.timer = setInterval(() => {
            if (!current()) return;
            if (context.state === 'closed') { fail('语音设备已关闭，已交办事项继续执行'); return; }
            setState(r.player?.isPlaying() ? 'speaking' : 'listening');
          }, 150);
        } else if (message.type === 'speech_started' || message.type === 'speech_stopped') { r.player?.stop(); setReply(''); }
        else if (message.type === 'transcript') setTranscript(String(message.text ?? ''));
        else if (message.type === 'reply') setReply(previous => message.final ? String(message.text ?? '') : previous + String(message.text ?? ''));
        else if (message.type === 'audio') void r.player?.enqueue(message.audio).catch(() => fail('语音播放失败，请重试'));
        else if (message.type === 'task' && message.item?.id) {
          const selected = selection.current;
          // A poll can show a text answer from another tab. Only the voice receipt settles our selected question.
          if (selected?.taskId !== message.item.id || selected?.questionId === message.answeredQuestionId) selection.current = { taskId:message.item.id };
          onTaskRef.current(message.item);
        }
        else if (message.type === 'ui_demo' && typeof message.prompt === 'string' && message.prompt.trim()) {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('mist:xiaozhu-prompt', {
              detail: { prompt: message.prompt.trim(), autoExecute: true },
            }));
          }
        }
        else if (message.type === 'error') fail(message.message || '语音未完成，请重试', message.code);
      };
      socket.onerror = () => fail('语音连接失败，请重试');
      socket.onclose = () => fail('语音已断开，已交办事项继续执行');
    } catch (e) {
      if (current() && ticketBinding?.questionId && selection.current === ticketBinding && (e as {code?:string})?.code === 'AGENT_TASK_CHANGED') {
        selection.current = undefined;
      }
      fail(formatVoiceErrorMessage(e), (e as {code?:string})?.code);
    }
  }, [workspaceId, callScope, storedConversationId, dispose]);
  const toggleMute = () => {
    const next = !muted, r = resources.current;
    r.stream?.getAudioTracks().forEach(track => { track.enabled = !next; });
    if (r.socket?.readyState === WebSocket.OPEN) r.socket.send(JSON.stringify({ type: 'mute', muted: next }));
    setMuted(next);
  };
  const interrupt = () => {
    resources.current.player?.stop();
    const socket = resources.current.socket;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'interrupt' }));
  };
  const followTask = (task: AgentTaskView) => {
    if (liveScope.current !== callScope || (conversationId && task.conversationId !== storedConversationId)) return;
    if (selection.current?.taskId !== task.id) selection.current = { taskId:task.id };
    const socket = resources.current.socket;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'bind_task', taskId: task.id }));
  };
  return { state, error, muted, transcript, reply, start, end, toggleMute, interrupt, followTask };
}

export type PersonalAgentVoiceController = ReturnType<typeof usePersonalAgentVoice>;

type SharedVoiceContextValue = {
  scope: string;
  voice: PersonalAgentVoiceController;
  setConversationId: (id: string | undefined) => void;
  setTaskListener: (listener: ((task: AgentTaskView) => void) | null) => void;
};

const PersonalAgentVoiceContext = React.createContext<SharedVoiceContextValue | null>(null);

/**
 * 顶层语音通话宿主：将实时语音的 WebSocket 与麦克风生命周期提升至 WorkspaceApp 级别，
 * 使语音演示触发跨页导航离开小竹页时不断线，同时切换账号/公司/对话仍严格遵守安全隔离。
 */
export function PersonalAgentVoiceProvider({
  scope,
  workspaceId,
  children,
}: {
  scope: string;
  workspaceId: string | undefined;
  children: React.ReactNode;
}) {
  const [conversationId, setConversationIdState] = React.useState<string | undefined>(undefined);
  const taskListenerRef = React.useRef<((task: AgentTaskView) => void) | null>(null);
  const prevScopeRef = React.useRef(scope);
  const onTask = React.useCallback((task: AgentTaskView) => {
    taskListenerRef.current?.(task);
  }, []);
  React.useLayoutEffect(() => {
    if (prevScopeRef.current === scope) return;
    prevScopeRef.current = scope;
    setConversationIdState(undefined);
    taskListenerRef.current = null;
  }, [scope]);
  const voice = usePersonalAgentVoice(scope, workspaceId, onTask, conversationId);
  const setConversationId = React.useCallback((nextId: string | undefined) => {
    if (nextId === undefined) return;
    setConversationIdState(prev => (prev === nextId ? prev : nextId));
  }, []);
  const setTaskListener = React.useCallback((listener: ((task: AgentTaskView) => void) | null) => {
    taskListenerRef.current = listener;
  }, []);
  const value = React.useMemo<SharedVoiceContextValue>(
    () => ({ scope, voice, setConversationId, setTaskListener }),
    [scope, voice, setConversationId, setTaskListener],
  );
  return React.createElement(PersonalAgentVoiceContext.Provider, { value }, children);
}

export function useOptionalSharedPersonalAgentVoice(): PersonalAgentVoiceController | null {
  return React.useContext(PersonalAgentVoiceContext)?.voice ?? null;
}

/** 优先复用 WorkspaceApp 顶层长连接语音实例；独立渲染页面（如单测）自动回退到本地实例。 */
export function useSharedPersonalAgentVoice(
  scope: string,
  workspaceId: string | undefined,
  onTask: (task: AgentTaskView) => void,
  conversationId?: string,
): PersonalAgentVoiceController {
  const shared = React.useContext(PersonalAgentVoiceContext);
  const matched = shared?.scope === scope ? shared : null;
  const onTaskRef = React.useRef(onTask);
  onTaskRef.current = onTask;

  React.useLayoutEffect(() => {
    if (!matched) return;
    matched.setConversationId(conversationId);
  }, [matched, conversationId]);

  React.useLayoutEffect(() => {
    if (!matched) return;
    const listener = (task: AgentTaskView) => onTaskRef.current(task);
    matched.setTaskListener(listener);
    return () => {
      matched.setTaskListener(null);
    };
  }, [matched]);

  const fallback = usePersonalAgentVoice(matched ? '' : scope, matched ? undefined : workspaceId, onTask, matched ? undefined : conversationId);
  return matched ? matched.voice : fallback;
}
