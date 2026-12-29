import * as React from 'react';
import type { AgentTaskView } from '../../../../server/src/shared/mistAgentTasks';
import { interfaceLocale } from '../../../../services/interfaceLanguage';
import { mistApiRequest } from './workspace';
import { formatVoiceErrorMessage } from '../../../../components/mist/ai';
import { RealtimePcmPlayer, VOICE_AUTOPLAY_BLOCKED_CODE } from './voiceAudio';

export { formatVoiceErrorMessage };
export type VoiceState = 'idle' | 'connecting' | 'listening' | 'speaking' | 'error';
export type PendingVoiceUiDemo = { id: number; prompt: string; autoExecute: boolean };
export const VOICE_UI_DEMO_DELAY_MS = 450;
export const VOICE_SEND_BUFFER_LIMIT = 64_000;
export const VOICE_CONGESTION_FAIL_MS = 5_000;
export const VOICE_BURST_WINDOW_MS = 80;
export const VOICE_BURST_MAX_FRAMES = 2;
export const VOICE_HEALTH_CHECK_MS = 1_000;
export const VOICE_READY_TIMEOUT_MS = 15_000;
type Resources = { abort?: AbortController; socket?: WebSocket; stream?: MediaStream; player?: RealtimePcmPlayer; capture?: AudioWorkletNode; source?: MediaStreamAudioSourceNode; gain?: GainNode; timer?: ReturnType<typeof setInterval>; readyTimer?: ReturnType<typeof setTimeout>; cleanupContextListener?: () => void };
type VoiceTaskBinding = { taskId: string; questionId?: string };
const TERMINAL_VOICE_TASK_STATES = new Set(['succeeded', 'failed', 'cancelled', 'expired', 'budget_exhausted', 'access_changed']);
const STALE_BINDING_ERROR_CODES = new Set([
  'AGENT_TASK_CHANGED',
  'AGENT_TASK_NOT_READY',
  'AGENT_TASK_BUDGET',
  'AGENT_TASK_EXPIRED',
  'AGENT_TASK_CANCELLED',
  'AGENT_TASK_ACCESS_CHANGED',
  'VOICE_ACCESS_CHANGED',
  'NOT_FOUND',
]);
const isTerminalVoiceTask = (task: Partial<AgentTaskView> | undefined): boolean =>
  Boolean(task?.contentRestricted || (typeof task?.state === 'string' && TERMINAL_VOICE_TASK_STATES.has(task.state)));
/** A call stays with its original account, company and conversation. */
export function usePersonalAgentVoice(
  scope: string,
  workspaceId: string | undefined,
  onTask: (task: AgentTaskView) => void,
  conversationId?: string,
  hasUnsavedChanges?: () => boolean,
  currentPage?: string,
) {
  const callScope = JSON.stringify([scope, conversationId]);
  // Legacy groups have display IDs only; the older ticket behavior remains available.
  const storedConversationId = conversationId?.startsWith('legacy_') ? undefined : conversationId;
  const [state, setState] = React.useState<VoiceState>('idle'), [error, setError] = React.useState('');
  const [muted, setMuted] = React.useState(false), [audioBlocked, setAudioBlocked] = React.useState(false), [transcript, setTranscript] = React.useState(''), [reply, setReply] = React.useState('');
  const mutedRef = React.useRef(false);
  const [pendingUiDemo, setPendingUiDemo] = React.useState<PendingVoiceUiDemo | null>(null);
  const resources = React.useRef<Resources>({}), generation = React.useRef(0), selection = React.useRef<VoiceTaskBinding | undefined>(undefined);
  const demoTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDemoRef = React.useRef<PendingVoiceUiDemo | null>(null);
  const demoSeqRef = React.useRef(0);
  const userSpeakingRef = React.useRef(false);
  const userSpeakingAtRef = React.useRef(0);
  const replyFinalRef = React.useRef(false);
  const onTaskRef = React.useRef(onTask); onTaskRef.current = onTask;
  const hasUnsavedChangesRef = React.useRef(hasUnsavedChanges); hasUnsavedChangesRef.current = hasUnsavedChanges;
  const currentPageRef = React.useRef(currentPage); currentPageRef.current = currentPage;
  const lastSentPageRef = React.useRef('');
  const liveScope = React.useRef(callScope); liveScope.current = callScope;
  const clearDemoTimer = React.useCallback(() => {
    if (demoTimerRef.current !== null) {
      clearTimeout(demoTimerRef.current);
      demoTimerRef.current = null;
    }
    pendingDemoRef.current = null;
  }, []);
  const clearPendingUiDemo = React.useCallback(() => {
    clearDemoTimer();
    setPendingUiDemo(null);
  }, [clearDemoTimer]);
  const isDirty = React.useCallback(() => {
    try {
      return Boolean(hasUnsavedChangesRef.current?.());
    } catch {
      return true;
    }
  }, []);
  const dispatchUiDemo = React.useCallback((prompt: string, autoExecute: boolean) => {
    if (typeof window === 'undefined') return;
    const dirtyNow = isDirty();
    window.dispatchEvent(new CustomEvent('mist:xiaozhu-prompt', {
      detail: {
        prompt,
        autoExecute: dirtyNow ? false : autoExecute,
        source: 'voice',
        ...(dirtyNow ? { reason: 'unsaved' } : {}),
      },
    }));
  }, [isDirty]);
  const dispose = React.useCallback(() => {
    generation.current++;
    userSpeakingRef.current = false;
    userSpeakingAtRef.current = 0;
    replyFinalRef.current = false;
    lastSentPageRef.current = '';
    clearDemoTimer();
    const r = resources.current; resources.current = {};
    r.abort?.abort();
    if (r.readyTimer) clearTimeout(r.readyTimer);
    if (r.timer) clearInterval(r.timer);
    r.cleanupContextListener?.();
    r.stream?.getTracks().forEach(track => track.stop());
    if (r.capture) {
      r.capture.onprocessorerror = null;
      r.capture.port.onmessage = null;
      try { r.capture.port.postMessage('stop'); } catch { /* ignore already-closed MessagePort */ }
      try { r.capture.port.close?.(); } catch { /* ignore */ }
    }
    r.capture?.disconnect(); r.source?.disconnect(); r.gain?.disconnect();
    if (r.socket) {
      r.socket.onopen = null;
      r.socket.onmessage = null;
      r.socket.onerror = null;
      r.socket.onclose = null;
      if (r.socket.readyState < WebSocket.CLOSING) r.socket.close();
    }
    r.player?.setPlaybackListener?.(null);
    try {
      const closing = r.player?.close();
      if (closing && typeof (closing as Promise<void>).catch === 'function') {
        void (closing as Promise<void>).catch(() => undefined);
      }
    } catch {
      // Ignore synchronous cleanup errors on already-closed AudioContexts.
    }
  }, [clearDemoTimer]);
  const end = React.useCallback(() => {
    dispose();
    setPendingUiDemo(null);
    setState('idle');
    setAudioBlocked(false);
    mutedRef.current = false;
    setMuted(false);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('mist:xiaozhu-voice-session', { detail: { phase: 'ended', scope } }));
    }
  }, [dispose, scope]);
  const voiceConfiguredRef = React.useRef<boolean | null>(null);
  React.useEffect(() => {
    voiceConfiguredRef.current = null;
    if (!workspaceId) return;
    let alive = true;
    const preflightAbort = new AbortController();
    void mistApiRequest(`/api/mist/workspaces/${encodeURIComponent(workspaceId)}/voice/status`, { signal: preflightAbort.signal })
      .then((res: { configured?: boolean }) => { if (alive && !preflightAbort.signal.aborted) voiceConfiguredRef.current = Boolean(res?.configured); })
      .catch(() => { /* 点击时再实查 */ });
    return () => { alive = false; preflightAbort.abort(); };
  }, [workspaceId]);
  React.useEffect(() => { setState('idle'); setError(''); setAudioBlocked(false); mutedRef.current = false; setMuted(false); setTranscript(''); setReply(''); setPendingUiDemo(null); selection.current = undefined; return dispose; }, [callScope, dispose]);
  const start = React.useCallback(async (taskId?: string, questionId?: string) => {
    if (!workspaceId || liveScope.current !== callScope) return;
    dispose(); const epoch = generation.current, r: Resources = { abort: new AbortController() }; resources.current = r;
    const current = () => generation.current === epoch && liveScope.current === callScope;
    const fail = (message: string, code?: string) => {
      if (!current()) return;
      if (code === 'VOICE_ACCESS_CHANGED') { selection.current = undefined; setReply(''); }
      else if (code === 'VOICE_TASK_UNAVAILABLE') { selection.current = undefined; }
      dispose(); setPendingUiDemo(null); setAudioBlocked(false); setState('error'); setError(message); mutedRef.current = false; setMuted(false);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('mist:xiaozhu-voice-session', { detail: { phase: 'error', scope } }));
      }
    };
    setState('connecting'); setError(''); setAudioBlocked(false); mutedRef.current = false; setMuted(false); setTranscript(''); setReply(''); setPendingUiDemo(null);
    if (taskId) selection.current = { taskId, questionId };
    let ticketBinding: VoiceTaskBinding | undefined;
    try {
      const AudioContextCtor = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!navigator.mediaDevices?.getUserMedia || !AudioContextCtor || !window.AudioWorkletNode) throw new Error('当前设备不支持实时语音');
      // Unlock playback within the original click, before any network or permission wait.
      r.player = RealtimePcmPlayer.create(24000);
      r.player.setPlaybackListener?.(playing => {
        if (!current()) return;
        setState(prev => (prev === 'listening' || prev === 'speaking' ? (playing ? 'speaking' : 'listening') : prev));
      });
      // 仅将 voiceConfiguredRef === true 作为 Safari 同步手势优化提示；为 false/null 时仍发起实查，避免后台新开启语音后长期挡死。
      const statusPromise = mistApiRequest(`/api/mist/workspaces/${encodeURIComponent(workspaceId)}/voice/status`, { signal: r.abort?.signal });
      // 若已预检确认平台支持语音，必须在点击同步栈内立即触发 getUserMedia，避免 macOS Safari 等待网络后丢失用户手势而不弹窗。
      const mediaConstraints = { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } };
      let stream: MediaStream;
      if (voiceConfiguredRef.current === true) {
        const mediaPromise = navigator.mediaDevices.getUserMedia(mediaConstraints);
        let settled = false;
        let accepted = false;
        let acquiredStream: MediaStream | null = null;
        let stoppedTracks = false;
        const stopAcquired = (target: MediaStream | null) => {
          if (!target || stoppedTracks) return;
          stoppedTracks = true;
          target.getTracks().forEach(track => track.stop());
        };
        void mediaPromise.then(candidate => {
          acquiredStream = candidate;
          if ((settled && !accepted) || !current()) stopAcquired(candidate);
        }, () => undefined);
        try {
          const [status, acquired] = await Promise.all([statusPromise, mediaPromise]);
          voiceConfiguredRef.current = Boolean(status?.configured);
          if (!current()) { stopAcquired(acquired); return; }
          if (!status.configured) { stopAcquired(acquired); throw new Error('平台尚未配置实时语音'); }
          accepted = true;
          stream = acquired;
        } finally {
          settled = true;
          if (!accepted) stopAcquired(acquiredStream);
        }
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
      let resumingContext = false;
      const tryResumeContext = () => {
        if (!current() || resumingContext) return;
        const ctxState = context.state as string;
        if (ctxState === 'running') {
          r.player?.flushBlockedIfRunning?.();
          setAudioBlocked(false);
          return;
        }
        if ((ctxState === 'suspended' || ctxState === 'interrupted') && typeof context.resume === 'function') {
          resumingContext = true;
          let timer: ReturnType<typeof setTimeout> | undefined;
          void Promise.race([
            Promise.resolve(context.resume()),
            new Promise<void>(resolve => { timer = setTimeout(resolve, 250); }),
          ])
            .then(() => {
              if (!current()) return;
              const afterState = context.state as string;
              if (afterState === 'running') {
                r.player?.flushBlockedIfRunning?.();
                setAudioBlocked(false);
              } else if (afterState === 'suspended' || afterState === 'interrupted') {
                setAudioBlocked(true);
              }
            })
            .catch(() => {
              if (!current()) return;
              const afterState = context.state as string;
              if (afterState === 'suspended' || afterState === 'interrupted') {
                setAudioBlocked(true);
              }
            })
            .finally(() => {
              if (timer !== undefined) clearTimeout(timer);
              resumingContext = false;
            });
        }
      };
      if (typeof context.addEventListener === 'function') {
        context.addEventListener('statechange', tryResumeContext);
        r.cleanupContextListener = () => {
          context.removeEventListener?.('statechange', tryResumeContext);
        };
      }
      tryResumeContext();
      // Serve worklet from same-origin voiceCapture.worklet.js under BASE_URL so Vite never inlines it as a data: URL blocked by strict script-src 'self' CSP.
      const workletBase = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
      await context.audioWorklet.addModule(new URL(`${workletBase}voiceCapture.worklet.js`, window.location.href));
      if (!current()) return;
      ticketBinding = selection.current;
      const bound = ticketBinding?.taskId;
      const initialPage = currentPageRef.current?.trim().slice(0, 60) || undefined;
      const session = await mistApiRequest(`/api/mist/workspaces/${encodeURIComponent(workspaceId)}/voice/sessions`, {
        method: 'POST',
        signal: r.abort?.signal,
        body: JSON.stringify({
          locale: interfaceLocale(),
          taskId: bound,
          conversationId: storedConversationId,
          questionId: ticketBinding?.questionId,
          ...(initialPage ? { currentPage: initialPage } : {}),
        }),
      });
      if (!current()) return;
      const url = new URL('/api/mist/voice/stream', window.location.href); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.searchParams.set('id', session.id);
      const socket = new WebSocket(url, ['bambook-voice-v1', 'bambook-ticket.' + session.ticket]); r.socket = socket; socket.binaryType = 'arraybuffer';
      const clearReadyTimer = () => {
        if (r.readyTimer) {
          clearTimeout(r.readyTimer);
          r.readyTimer = undefined;
        }
      };
      r.readyTimer = setTimeout(() => {
        r.readyTimer = undefined;
        fail('语音连接超时，请重试');
      }, VOICE_READY_TIMEOUT_MS);
      let readyHandled = false;
      socket.onmessage = event => {
        if (!current()) return;
        let message: any; try { message = JSON.parse(event.data); } catch { fail('语音响应无效，请重试'); return; }
        if (message.type === 'ready') {
          if (readyHandled) return;
          readyHandled = true;
          clearReadyTimer();
          try {
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('mist:xiaozhu-voice-session', { detail: { phase: 'started', scope } }));
            }
            const selectedTaskId = selection.current?.taskId;
            if (selectedTaskId && selectedTaskId !== bound) socket.send(JSON.stringify({ type: 'bind_task', taskId: selectedTaskId }));
            lastSentPageRef.current = initialPage ?? '';
            const latestPage = currentPageRef.current?.trim().slice(0, 60) || '';
            if (latestPage && latestPage !== lastSentPageRef.current && socket.readyState === WebSocket.OPEN) {
              lastSentPageRef.current = latestPage;
              socket.send(JSON.stringify({ type: 'page_context', currentPage: latestPage }));
            }
            r.source = context.createMediaStreamSource(stream);
            r.capture = new AudioWorkletNode(context, 'bambook-voice-capture');
            // Microphone or capture loss ends the call; delegated tasks keep running server-side.
            r.capture.onprocessorerror = () => fail('麦克风采集中断，已交办事项继续执行');
            r.gain = context.createGain(); r.gain.gain.value = 0;
            let congestionSince: number | null = null;
            let burstWindowStart: number | null = null;
            let burstFrameCount = 0;
            r.capture.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
              if (!current() || socket.readyState !== WebSocket.OPEN || !stream.getAudioTracks().some(track => track.enabled)) return;
              const now = Date.now();
              if (socket.bufferedAmount > VOICE_SEND_BUFFER_LIMIT) {
                if (congestionSince === null) congestionSince = now;
                else if (now - congestionSince > VOICE_CONGESTION_FAIL_MS) {
                  fail('语音网络拥堵，请重新连接');
                }
                return;
              }
              congestionSince = null;
              if (burstWindowStart === null || now - burstWindowStart >= VOICE_BURST_WINDOW_MS) {
                burstWindowStart = now;
                burstFrameCount = 0;
              }
              if (burstFrameCount >= VOICE_BURST_MAX_FRAMES) return;
              burstFrameCount += 1;
              try { socket.send(data); } catch { fail('语音连接中断，请重新连接'); }
            };
            r.source.connect(r.capture); r.capture.connect(r.gain); r.gain.connect(context.destination);
            // iOS Safari may leave AudioContext suspended/interrupted after getUserMedia or a prior call.
            tryResumeContext();
            setState('listening');
            r.timer = setInterval(() => {
              if (!current()) return;
              const ctxState = context.state as string;
              if (ctxState === 'closed') { fail('语音设备已关闭，已交办事项继续执行'); return; }
              if (ctxState === 'suspended' || ctxState === 'interrupted') tryResumeContext();
              setState(r.player?.isPlaying() ? 'speaking' : 'listening');
            }, VOICE_HEALTH_CHECK_MS);
          } catch {
            fail('语音设备初始化失败，请重试');
          }
        } else if (message.type === 'speech_started') { userSpeakingRef.current = true; userSpeakingAtRef.current = Date.now(); replyFinalRef.current = false; r.player?.stop(); setState(prev => (prev === 'speaking' ? 'listening' : prev)); setReply(''); clearPendingUiDemo(); }
        else if (message.type === 'speech_stopped') { userSpeakingRef.current = false; userSpeakingAtRef.current = 0; replyFinalRef.current = false; r.player?.stop(); setState(prev => (prev === 'speaking' ? 'listening' : prev)); setReply(''); }
        else if (message.type === 'transcript') { if (message.final) { userSpeakingRef.current = false; userSpeakingAtRef.current = 0; } setTranscript(String(message.text ?? '')); }
        else if (message.type === 'reply') {
          const text = String(message.text ?? '');
          const wasFinal = replyFinalRef.current;
          replyFinalRef.current = Boolean(message.final);
          setReply(previous => (message.final || wasFinal) ? text : previous + text);
        }
        else if (message.type === 'audio') {
          void Promise.resolve(r.player?.enqueue(message.audio)).then(
            () => { if (current()) setAudioBlocked(false); },
            (err: unknown) => {
              if (!current()) return;
              if ((err as { code?: string })?.code === VOICE_AUTOPLAY_BLOCKED_CODE) {
                setAudioBlocked(true);
                return;
              }
              fail('语音播放失败，请重试');
            },
          );
        }
        else if (message.type === 'task' && message.item?.id) {
          const selected = selection.current;
          if (isTerminalVoiceTask(message.item)) {
            if (selected?.taskId === message.item.id) selection.current = undefined;
          } else if (selected?.taskId !== message.item.id || selected?.questionId === message.answeredQuestionId) {
            // A poll can show a text answer from another tab. Only the voice receipt settles our selected question.
            selection.current = { taskId: message.item.id };
          }
          onTaskRef.current(message.item);
        }
        else if (message.type === 'ui_demo' && typeof message.prompt === 'string' && message.prompt.trim()) {
          const prompt = message.prompt.trim();
          clearPendingUiDemo();
          if (isDirty()) {
            // 有未保存草稿（或脏状态查询异常）时立即降级为非自动执行，避免倒计时误切页或覆盖表单。
            dispatchUiDemo(prompt, false);
          } else {
            const pending: PendingVoiceUiDemo = { id: ++demoSeqRef.current, prompt, autoExecute: true };
            pendingDemoRef.current = pending;
            setPendingUiDemo(pending);
            demoTimerRef.current = setTimeout(() => {
              demoTimerRef.current = null;
              if (!current() || pendingDemoRef.current?.id !== pending.id) return;
              pendingDemoRef.current = null;
              setPendingUiDemo(null);
              dispatchUiDemo(pending.prompt, pending.autoExecute);
            }, VOICE_UI_DEMO_DELAY_MS);
          }
        }
        else if (message.type === 'error') fail(message.message || '语音未完成，请重试', message.code);
      };
      socket.onerror = () => { clearReadyTimer(); fail('语音连接失败，请重试'); };
      socket.onclose = () => { clearReadyTimer(); fail('语音已断开，已交办事项继续执行'); };
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (current() && ticketBinding && selection.current === ticketBinding && typeof code === 'string' && STALE_BINDING_ERROR_CODES.has(code)) {
        selection.current = undefined;
      }
      fail(formatVoiceErrorMessage(e), code);
    }
  }, [workspaceId, callScope, storedConversationId, dispose, clearPendingUiDemo, dispatchUiDemo, isDirty]);
  const toggleMute = React.useCallback(() => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    if (next) {
      userSpeakingRef.current = false;
      userSpeakingAtRef.current = 0;
    }
    const r = resources.current;
    r.stream?.getAudioTracks().forEach(track => { track.enabled = !next; });
    if (r.socket?.readyState === WebSocket.OPEN) r.socket.send(JSON.stringify({ type: 'mute', muted: next }));
  }, []);
  const interrupt = React.useCallback(() => {
    clearPendingUiDemo();
    resources.current.player?.stop();
    setState(prev => (prev === 'speaking' ? 'listening' : prev));
    const socket = resources.current.socket;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'interrupt' }));
  }, [clearPendingUiDemo]);
  const unlockAudio = React.useCallback(async () => {
    const epoch = generation.current;
    const player = resources.current.player;
    if (!player) return false;
    try {
      if (typeof player.unlock === 'function') {
        const ok = await player.unlock();
        if (generation.current !== epoch || resources.current.player !== player) return false;
        if (ok) setAudioBlocked(false);
        return ok;
      }
      const ctx = player.getAudioContext();
      if (ctx && typeof ctx.resume === 'function') {
        await ctx.resume();
        if (generation.current !== epoch || resources.current.player !== player) return false;
      }
      const running = !ctx || (ctx.state as string) === 'running' || ctx.state === undefined;
      if (running) setAudioBlocked(false);
      return running;
    } catch {
      return false;
    }
  }, []);
  const followTask = React.useCallback((task: AgentTaskView) => {
    if (liveScope.current !== callScope || (conversationId && task.conversationId !== storedConversationId)) return;
    if (isTerminalVoiceTask(task)) {
      if (selection.current?.taskId === task.id) selection.current = undefined;
      return;
    }
    if (selection.current?.taskId !== task.id) selection.current = { taskId:task.id };
    const socket = resources.current.socket;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'bind_task', taskId: task.id }));
  }, [callScope, conversationId, storedConversationId]);
  const confirmUiDemo = React.useCallback(() => {
    const pending = pendingDemoRef.current;
    if (!pending) return;
    clearPendingUiDemo();
    dispatchUiDemo(pending.prompt, pending.autoExecute);
  }, [clearPendingUiDemo, dispatchUiDemo]);
  const cancelUiDemo = React.useCallback(() => {
    clearPendingUiDemo();
  }, [clearPendingUiDemo]);
  const reportUiDemoResult = React.useCallback((summary: string, options?: { speak?: boolean; scope?: string }) => {
    if (options?.scope && options.scope !== scope) return;
    const clean = summary.replace(/\s+/g, ' ').trim().slice(0, 360);
    if (!clean) return;
    const socket = resources.current.socket;
    if (socket?.readyState === WebSocket.OPEN) {
      // 若用户正在开口说话（与服务端 15s 超时自愈口径一致），仅静默更新服务端屏幕上下文，绝不插嘴打断用户发言。
      const userActivelySpeaking = userSpeakingRef.current && Date.now() - userSpeakingAtRef.current < 15_000;
      const shouldSpeak = options?.speak !== false && !userActivelySpeaking;
      socket.send(JSON.stringify({ type: 'ui_demo_result', summary: clean, ...(shouldSpeak ? {} : { speak: false }) }));
    }
  }, [scope]);
  React.useEffect(() => {
    if (state !== 'listening' && state !== 'speaking') return;
    const nextPage = currentPage?.trim().slice(0, 60) || '';
    if (!nextPage || nextPage === lastSentPageRef.current) return;
    const socket = resources.current.socket;
    if (socket?.readyState === WebSocket.OPEN) {
      lastSentPageRef.current = nextPage;
      socket.send(JSON.stringify({ type: 'page_context', currentPage: nextPage }));
    }
  }, [currentPage, state]);
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onUiResult = (event: Event) => {
      const detail = (event as CustomEvent<{ summary?: unknown; speak?: unknown; scope?: unknown }>).detail;
      if (typeof detail?.summary !== 'string' || !detail.summary.trim()) return;
      if (typeof detail.scope === 'string' && detail.scope && detail.scope !== scope) return;
      reportUiDemoResult(detail.summary, { speak: detail.speak === false ? false : true });
    };
    window.addEventListener('mist:xiaozhu-ui-result', onUiResult);
    return () => window.removeEventListener('mist:xiaozhu-ui-result', onUiResult);
  }, [reportUiDemoResult, scope]);
  return { state, error, muted, audioBlocked, transcript, reply, pendingUiDemo, start, end, toggleMute, interrupt, unlockAudio, followTask, confirmUiDemo, cancelUiDemo, reportUiDemoResult };
}

export type PersonalAgentVoiceController = ReturnType<typeof usePersonalAgentVoice>;
export type PersonalAgentVoiceLiveText = { transcript: string; reply: string };

type SharedVoiceContextValue = {
  scope: string;
  voice: PersonalAgentVoiceController;
  conversationId: string | undefined;
  setConversationId: (id: string | undefined) => void;
  setTaskListener: (listener: ((task: AgentTaskView) => void) | null, expected?: (task: AgentTaskView) => void) => void;
};

const PersonalAgentVoiceContext = React.createContext<SharedVoiceContextValue | null>(null);
const PersonalAgentVoiceShellContext = React.createContext<PersonalAgentVoiceController | null>(null);
const PersonalAgentVoiceLiveTextContext = React.createContext<PersonalAgentVoiceLiveText | null>(null);

/**
 * 顶层语音通话宿主：将实时语音的 WebSocket 与麦克风生命周期提升至 WorkspaceApp 级别，
 * 使语音演示触发跨页导航离开小竹页时不断线，同时切换账号/公司/对话仍严格遵守安全隔离；
 * 并将高频更新的转写/回复文字拆入独立上下文，避免每次增量文字触发整棵 WorkspaceApp 重渲染。
 */
export function PersonalAgentVoiceProvider({
  scope,
  workspaceId,
  hasUnsavedChanges,
  currentPage,
  children,
}: {
  scope: string;
  workspaceId: string | undefined;
  hasUnsavedChanges?: () => boolean;
  currentPage?: string;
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
  const voice = usePersonalAgentVoice(scope, workspaceId, onTask, conversationId, hasUnsavedChanges, currentPage);
  const voiceStateRef = React.useRef<VoiceState>(voice.state);
  voiceStateRef.current = voice.state;
  const setConversationId = React.useCallback((nextId: string | undefined) => {
    setConversationIdState(prev => {
      if (prev === nextId) return prev;
      // 显式清空（undefined）必须立即生效以保证会话隔离；仅在实时语音通话进行中忽略从一个具体会话被动覆写到另一个新会话（如展开完整版/受限存储返回小竹），防止静默掐断通话。
      if (nextId !== undefined && prev !== undefined && voiceStateRef.current !== 'idle' && voiceStateRef.current !== 'error') {
        return prev;
      }
      return nextId;
    });
  }, []);
  const setTaskListener = React.useCallback((listener: ((task: AgentTaskView) => void) | null, expected?: (task: AgentTaskView) => void) => {
    if (listener === null && expected !== undefined && taskListenerRef.current !== expected) return;
    taskListenerRef.current = listener;
  }, []);
  // 仅向壳层与 AssistantPage 暴露低频控制态（剥离每帧变化的 transcript/reply），防止实时语音逐字转写/播报触发整页重绘；
  // 实时字幕由独立子组件订阅 useOptionalSharedPersonalAgentVoiceLiveText() 定点渲染。
  const shellVoice = React.useMemo<PersonalAgentVoiceController>(
    () => ({
      state: voice.state,
      error: voice.error,
      muted: voice.muted,
      audioBlocked: voice.audioBlocked,
      transcript: '',
      reply: '',
      pendingUiDemo: voice.pendingUiDemo,
      start: voice.start,
      end: voice.end,
      toggleMute: voice.toggleMute,
      interrupt: voice.interrupt,
      unlockAudio: voice.unlockAudio,
      followTask: voice.followTask,
      confirmUiDemo: voice.confirmUiDemo,
      cancelUiDemo: voice.cancelUiDemo,
      reportUiDemoResult: voice.reportUiDemoResult,
    }),
    [voice.state, voice.error, voice.muted, voice.audioBlocked, voice.pendingUiDemo, voice.start, voice.end, voice.toggleMute, voice.interrupt, voice.unlockAudio, voice.followTask, voice.confirmUiDemo, voice.cancelUiDemo, voice.reportUiDemoResult],
  );
  const value = React.useMemo<SharedVoiceContextValue>(
    () => ({ scope, voice: shellVoice, conversationId, setConversationId, setTaskListener }),
    [scope, shellVoice, conversationId, setConversationId, setTaskListener],
  );
  const liveText = React.useMemo<PersonalAgentVoiceLiveText>(
    () => ({ transcript: voice.transcript, reply: voice.reply }),
    [voice.transcript, voice.reply],
  );
  return React.createElement(
    PersonalAgentVoiceContext.Provider,
    { value },
    React.createElement(
      PersonalAgentVoiceShellContext.Provider,
      { value: shellVoice },
      React.createElement(PersonalAgentVoiceLiveTextContext.Provider, { value: liveText }, children),
    ),
  );
}

export function useOptionalSharedPersonalAgentVoice(): PersonalAgentVoiceController | null {
  return React.useContext(PersonalAgentVoiceShellContext);
}

export function useOptionalSharedPersonalAgentVoiceLiveText(): PersonalAgentVoiceLiveText | null {
  return React.useContext(PersonalAgentVoiceLiveTextContext);
}

/** 返回当前作用域内活跃实时语音绑定的对话 ID（通话进行中用于受限存储下「返回小竹」优先对齐原会话）。 */
export function useOptionalSharedVoiceConversationId(scope: string): string | undefined {
  const shared = React.useContext(PersonalAgentVoiceContext);
  if (!shared || shared.scope !== scope) return undefined;
  return shared.voice.state === 'connecting' || shared.voice.state === 'listening' || shared.voice.state === 'speaking'
    ? shared.conversationId
    : undefined;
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
      matched.setTaskListener(null, listener);
    };
  }, [matched]);

  const fallback = usePersonalAgentVoice(matched ? '' : scope, matched ? undefined : workspaceId, onTask, matched ? undefined : conversationId);
  return matched ? matched.voice : fallback;
}
