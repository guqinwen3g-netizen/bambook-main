import * as React from 'react';
import type { AgentTaskView } from '../../../../server/src/shared/mistAgentTasks';
import { interfaceLocale } from '../../../../services/interfaceLanguage';
import { mistApiRequest } from './workspace';
import { RealtimePcmPlayer } from './voiceAudio';
import { withRequestDeadline } from './requestDeadline';
import { useVoiceTaskReceipts, type VoiceAnswerReceipt } from './voiceTaskReceipts';

export type VoiceState = 'idle' | 'connecting' | 'listening' | 'speaking' | 'error';
type Resources = { socket?: WebSocket; stream?: MediaStream; player?: RealtimePcmPlayer; capture?: AudioWorkletNode; source?: MediaStreamAudioSourceNode; gain?: GainNode; timer?: ReturnType<typeof setInterval>; setup?: AbortController; readyTimer?: number; heartbeatInterval?: number; heartbeatDeadline?: number; receiptSessionId?: string; continuous?: boolean };
type VoiceTaskBinding = { taskId: string; questionId?: string };
type UnconfirmedSpeech = { scope: string; text: string; target?: VoiceTaskBinding | null };
const VOICE_SETUP_TIMEOUT_MS = 10_000;
// Allow the server's 15-second handshake deadline to report its own result.
const VOICE_READY_TIMEOUT_MS = 18_000;
const VOICE_HEARTBEAT_INTERVAL_MS = 10_000;
const VOICE_HEARTBEAT_REPLY_MS = 12_000;
const VOICE_TIMEOUT = '语音连接超时，请重试';
const VOICE_DISCONNECTED = '语音已断开，已交办事项继续执行';
/** A call stays with its original account, company and conversation. */
export function usePersonalAgentVoice(scope: string, workspaceId: string | undefined, onTask: (task: AgentTaskView, creationRequestId?: string) => void, conversationId?: string, receiptStorageScope?: string) {
  const callScope = JSON.stringify([scope, conversationId]);
  // Legacy groups have display IDs only; the older ticket behavior remains available.
  const storedConversationId = conversationId?.startsWith('legacy_') ? undefined : conversationId;
  const [state, setState] = React.useState<VoiceState>('idle'), [error, setError] = React.useState('');
  const [muted, setMuted] = React.useState(false), [transcript, setTranscript] = React.useState(''), [reply, setReply] = React.useState('');
  const [continuous,setContinuous]=React.useState(false);
  const [continuousCount,setContinuousCount]=React.useState(0);
  const [unconfirmed,setUnconfirmed]=React.useState<{ scope:string; choices:UnconfirmedSpeech[];selected:number }>();
  const resources = React.useRef<Resources>({}), generation = React.useRef(0), selection = React.useRef<VoiceTaskBinding | undefined>(undefined);
  const onTaskRef = React.useRef(onTask); onTaskRef.current = onTask;
  const liveScope = React.useRef(callScope); liveScope.current = callScope;
  const recoverAnswer=React.useCallback((receipt:VoiceAnswerReceipt,answerConversation:string)=>{
    const selected=selection.current;
    if(liveScope.current!==callScope||answerConversation!==storedConversationId
      ||selected?.taskId!==receipt.taskId||selected.questionId!==receipt.questionId)return false;
    selection.current={taskId:receipt.taskId};
    return true;
  },[callScope,storedConversationId]);
  const {open:rememberReceiptSession,acknowledge:rememberCreation,close:recoverReceiptSession}=
    useVoiceTaskReceipts(scope,workspaceId,receiptStorageScope,onTask,recoverAnswer);
  const dispose = React.useCallback(() => {
    generation.current++;
    const r = resources.current; resources.current = {};
    r.setup?.abort();
    window.clearTimeout(r.readyTimer);
    window.clearTimeout(r.heartbeatDeadline);
    window.clearInterval(r.heartbeatInterval);
    if (r.timer) clearInterval(r.timer);
    r.stream?.getTracks().forEach(track => track.stop());
    r.capture?.disconnect(); r.source?.disconnect(); r.gain?.disconnect();
    if (r.socket && r.socket.readyState < WebSocket.CLOSING) r.socket.close();
    void r.player?.close();
    if (r.receiptSessionId) recoverReceiptSession(r.receiptSessionId);
  }, [recoverReceiptSession]);
  const end = React.useCallback(() => { dispose(); setState('idle'); setMuted(false); setUnconfirmed(undefined); }, [dispose]);
  React.useEffect(() => { setState('idle'); setError(''); setTranscript(''); setReply(''); setUnconfirmed(undefined); selection.current = undefined; return dispose; }, [callScope, dispose]);
  const continuousAvailable=!!storedConversationId&&!!receiptStorageScope;
  const start = React.useCallback(async (taskId?: string, questionId?: string, continuous = false) => {
    if (!workspaceId || liveScope.current !== callScope || continuous && !continuousAvailable) return;
    dispose();
    const epoch = generation.current, setup = new AbortController(), r: Resources = { setup, continuous };
    resources.current = r;
    const current = () => generation.current === epoch && liveScope.current === callScope;
    const countedRequests=new Set<string>();
    const answeredQuestions=new Set<string>();
    let lastFinalTranscript = '';
    let pendingFinals = 0;
    let speechAccessBlocked = false;
    const fail = (message: string, code?: string, taskId?: unknown, turns?: unknown) => {
      if (!current()) return;
      if (code === 'VOICE_ACCESS_CHANGED') { selection.current = undefined; setReply(''); setTranscript(''); setUnconfirmed(undefined); }
      if (code === 'VOICE_TURN_AMBIGUOUS' && !speechAccessBlocked) {
        const recoverable:unknown[] = Array.isArray(turns) ? turns.slice(-2) : [{text:lastFinalTranscript,taskId}];
        const choices = recoverable.flatMap(candidate=>{
          if (!candidate || typeof candidate!=='object') return [];
          const {text,taskId:original}=candidate as {text?:unknown;taskId?:unknown};
          if (typeof text!=='string' || !text.trim() || text.length>4000) return [];
          const target = typeof original === 'string' && original
            ? { taskId:original, questionId:ticketBinding?.taskId === original && selection.current?.questionId === ticketBinding.questionId
              ? ticketBinding.questionId : undefined }
            : original === null && !ticketBinding ? null : undefined;
          return [{scope:callScope,text,target}];
        });
        if (choices.length) setUnconfirmed({ scope:callScope,choices,selected:choices.length-1 });
      }
      dispose(); setState('error'); setError(message); setMuted(false);
    };
    const interrupted = (message: string) => {
      if (current() && !speechAccessBlocked && pendingFinals>0 && lastFinalTranscript.trim() && lastFinalTranscript.length<=4000) {
        // The utterance may already be committing. Keep the words for copying without offering a replay or binding them to a question.
        setUnconfirmed({scope:callScope,choices:[{scope:callScope,text:lastFinalTranscript}],selected:0});
      }
      fail(message);
    };
    setState('connecting'); setError(''); setMuted(false); setTranscript(''); setReply(''); setUnconfirmed(undefined);
    setContinuous(continuous); setContinuousCount(0);
    if (taskId) selection.current = { taskId, questionId };
    let ticketBinding: VoiceTaskBinding | undefined;
    try {
      if (!navigator.onLine) throw new Error('请联网后重试语音');
      if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext || !window.AudioWorkletNode) throw new Error('当前设备不支持实时语音');
      window.addEventListener('offline', () => interrupted(VOICE_DISCONNECTED), { signal: setup.signal });
      // Unlock playback within the original click, before any network or permission wait.
      const player = RealtimePcmPlayer.create(24000);
      r.player = player;
      const voicePath = `/api/mist/workspaces/${encodeURIComponent(workspaceId)}/voice`;
      const status = await withRequestDeadline(setup, VOICE_SETUP_TIMEOUT_MS, VOICE_TIMEOUT, signal =>
        mistApiRequest(voicePath + '/status', { signal }));
      if (!current()) return;
      if (!status.configured) throw new Error('平台尚未配置实时语音');
      if (continuous && status.continuous!==true) throw new Error('连续语音交办暂不可用');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (!current()) { stream.getTracks().forEach(track => track.stop()); return; }
      r.stream = stream;
      for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => interrupted('麦克风已断开，已交办事项继续执行'), { once: true });
      const context = player.getAudioContext();
      const session = await withRequestDeadline(setup, VOICE_SETUP_TIMEOUT_MS, VOICE_TIMEOUT, async signal => {
        await context.audioWorklet.addModule(new URL('./voiceCapture.worklet.js', import.meta.url));
        signal.throwIfAborted();
        if (!current()) return undefined;
        ticketBinding = continuous ? undefined : selection.current;
        return mistApiRequest(voicePath + '/sessions', {
          method: 'POST', signal,
          body: JSON.stringify({ locale: interfaceLocale(), taskId: ticketBinding?.taskId, conversationId: storedConversationId,
            questionId: ticketBinding?.questionId, ...(continuous?{mode:'continuous'}:{}) }),
        });
      });
      if (!current()) return;
      if (typeof session?.id !== 'string' || typeof session.ticket !== 'string') throw new Error('语音响应无效，请重试');
      if (storedConversationId) {
        rememberReceiptSession(session.id,storedConversationId);
        r.receiptSessionId=session.id;
      }
      const bound = ticketBinding?.taskId;
      const url = new URL('/api/mist/voice/stream', window.location.href); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.searchParams.set('id', session.id);
      const socket = new WebSocket(url, ['bambook-voice-v1', 'bambook-ticket.' + session.ticket]); r.socket = socket; socket.binaryType = 'arraybuffer';
      r.readyTimer = window.setTimeout(() => fail(VOICE_TIMEOUT), VOICE_READY_TIMEOUT_MS);
      socket.onmessage = event => {
        if (!current()) return;
        let message: any; try { message = JSON.parse(event.data); } catch { fail('语音响应无效，请重试'); return; }
        if (message.type === 'ready') {
          if (r.capture) return;
          try {
            const selectedTaskId = continuous ? undefined : selection.current?.taskId;
            if (selectedTaskId && selectedTaskId !== bound) socket.send(JSON.stringify({ type: 'bind_task', taskId: selectedTaskId }));
            r.source = context.createMediaStreamSource(stream);
            r.capture = new AudioWorkletNode(context, 'bambook-voice-capture');
            r.gain = context.createGain(); r.gain.gain.value = 0;
            r.source.connect(r.capture); r.capture.connect(r.gain); r.gain.connect(context.destination);
          } catch {
            fail('麦克风采集中断，已交办事项继续执行');
            return;
          }
          window.clearTimeout(r.readyTimer);
          r.readyTimer = undefined;
          // Microphone or capture loss ends the call; delegated tasks keep running server-side.
          r.capture.onprocessorerror = () => interrupted('麦克风采集中断，已交办事项继续执行');
          r.capture.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
            if (!current() || socket.readyState !== WebSocket.OPEN || !stream.getAudioTracks().some(track => track.enabled)) return;
            if (socket.bufferedAmount > 64_000) { interrupted('语音网络拥堵，请重新连接'); return; }
            socket.send(data);
          };
          setState('listening');
          if (message.heartbeat === true) {
            r.heartbeatInterval = window.setInterval(() => {
              if (!current() || r.heartbeatDeadline !== undefined) return;
              if (socket.readyState !== WebSocket.OPEN) { interrupted(VOICE_DISCONNECTED); return; }
              r.heartbeatDeadline = window.setTimeout(() => interrupted(VOICE_DISCONNECTED), VOICE_HEARTBEAT_REPLY_MS);
              socket.send(JSON.stringify({ type: 'ping' }));
            }, VOICE_HEARTBEAT_INTERVAL_MS);
          }
          r.timer = setInterval(() => {
            if (!current()) return;
            if (context.state === 'closed') { interrupted('语音设备已关闭，已交办事项继续执行'); return; }
            setState(r.player?.isPlaying() ? 'speaking' : 'listening');
          }, 150);
        } else if (message.type === 'pong') {
          window.clearTimeout(r.heartbeatDeadline);
          r.heartbeatDeadline = undefined;
        } else if (message.type === 'speech_started' || message.type === 'speech_stopped') { r.player?.stop(); setReply(''); }
        else if (message.type === 'transcript') {
          if(speechAccessBlocked)return;
          const text=String(message.text??'');
          if(message.final&&text.trim()){
            lastFinalTranscript=text;
            pendingFinals++;
          }
          setTranscript(text);
        }
        else if (message.type === 'notice' && continuous && typeof message.message==='string') setReply(message.message);
        else if (message.type === 'reply' && !continuous) setReply(previous => message.final ? String(message.text ?? '') : previous + String(message.text ?? ''));
        else if (message.type === 'audio' && !continuous) void r.player?.enqueue(message.audio).catch(() => fail('语音播放失败，请重试'));
        else if (message.type === 'task' && message.item?.id) {
          const selected = selection.current;
          if(message.item.contentRestricted||message.item.state==='access_changed'){
            speechAccessBlocked=true;
            setTranscript('');
            setUnconfirmed(undefined);
          }else if(typeof message.answeredQuestionId==='string'&&selected?.taskId===message.item.id
            &&selected?.questionId===message.answeredQuestionId){
            const answerKey=JSON.stringify([message.item.id,message.answeredQuestionId]);
            if(!answeredQuestions.has(answerKey)){
              answeredQuestions.add(answerKey);
              pendingFinals=Math.max(0,pendingFinals-1);
            }
          }
          // A poll can show a text answer from another tab. Only the voice receipt settles our selected question.
          if (!continuous && (selected?.taskId !== message.item.id || selected?.questionId === message.answeredQuestionId)) selection.current = { taskId:message.item.id };
          if (storedConversationId && message.item.conversationId === storedConversationId && typeof message.creationRequestId === 'string') {
            rememberCreation(session.id,message.creationRequestId);
            if (!countedRequests.has(message.creationRequestId)) {
              countedRequests.add(message.creationRequestId);
              pendingFinals=Math.max(0,pendingFinals-1);
              if(continuous)setContinuousCount(countedRequests.size);
            }
            onTaskRef.current(message.item, message.creationRequestId);
          } else onTaskRef.current(message.item);
        }
        else if (message.type === 'error') {
          const explanation=message.message||'语音未完成，请重试';
          if(message.code==='VOICE_PROVIDER_FAILED')interrupted(explanation);
          else fail(explanation,message.code,message.taskId,message.turns);
        }
      };
      socket.onerror = () => interrupted('语音连接失败，请重试');
      socket.onclose = () => interrupted(VOICE_DISCONNECTED);
    } catch (e) {
      if (current() && ticketBinding?.questionId && selection.current === ticketBinding && (e as {code?:string})?.code === 'AGENT_TASK_CHANGED') {
        selection.current = undefined;
      }
      const denied = e instanceof DOMException && e.name === 'NotAllowedError';
      fail(denied ? '请允许使用麦克风后重试' : e instanceof Error ? e.message : '语音连接失败，请重试', (e as {code?:string})?.code);
    }
  }, [workspaceId, callScope, storedConversationId, continuousAvailable, dispose, rememberReceiptSession, rememberCreation]);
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
    if (resources.current.continuous || liveScope.current !== callScope || (conversationId && task.conversationId !== storedConversationId)) return;
    if (selection.current?.taskId !== task.id) selection.current = { taskId:task.id };
    const socket = resources.current.socket;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'bind_task', taskId: task.id }));
  };
  const clearUnconfirmedSpeech = () => {
    if(liveScope.current!==callScope)return;
    setUnconfirmed(current=>{
      if (current?.scope!==callScope || current.choices.length===1) return undefined;
      return { ...current, choices:current.choices.filter((_,index)=>index!==current.selected),selected:0 };
    });
    setError('');
    setState('idle');
  };
  const scopedSpeech=unconfirmed?.scope===callScope?unconfirmed:undefined;
  const selectUnconfirmedSpeech=(index:number)=>setUnconfirmed(current=>
    current?.scope===callScope&&current.choices[index]?{...current,selected:index}:current);
  return { state, error, muted, transcript, reply, start, end, toggleMute, interrupt, followTask,
    continuousAvailable,continuous,continuousCount,startContinuous:()=>start(undefined,undefined,true),
    unconfirmedSpeech:scopedSpeech?.choices[scopedSpeech.selected],
    unconfirmedChoices:scopedSpeech?.choices,selectUnconfirmedSpeech,clearUnconfirmedSpeech };
}
