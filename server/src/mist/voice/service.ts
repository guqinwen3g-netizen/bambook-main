import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { Duplex } from 'node:stream';
import WebSocket, { WebSocketServer } from 'ws';
import type { AgentTaskView } from '../../shared/mistAgentTasks';
import { validConversationId } from '../agentConversations';
import { MistApiError } from '../errors';
import { samePublicOrigin } from '../../shared/bambookPublicOrigins';
import { VOICE_ENDPOINT, VOICE_INPUT_RATE, VOICE_OUTPUT_RATE, VOICE_SESSION_TOOL_LIMIT, voiceConfig, voiceSession, voiceSpeak, voiceText, voiceToolResult, type VoiceConfig } from './protocol';

const fail = (code: string, message: string, status = 400): never => { throw new MistApiError(code, message, status); };
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const TICKET_TTL = 30_000, CALL_TTL = 15 * 60_000, MAX_BUFFER = 1_048_576;
const AUDIO_OUTPUT_TIMEOUT_MS = 15_000;
const ACCESS_CHANGED_CODE = 'VOICE_ACCESS_CHANGED';
const ACCESS_CHANGED_MESSAGE = '语音授权已变化，请重新连接';
const speechItemId = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\s\u0000-\u001f]/u.test(value) ? value : undefined;
const continuousTaskTitle = (text: string) => {
  const prefix = /^(?:请)?新建任务(?:[\s，,：:]+|(?=核对|查询|检查|汇总|整理|统计))/u.exec(text)
    ?? /^(?:new task|create a new task)[,:]\s*/iu.exec(text);
  const title = prefix ? text.slice(prefix[0].length).trim() : '';
  return /[^\p{P}\s]/u.test(title) ? title : undefined;
};
export type VoiceBinding = {
  owner: string; workspaceId: string; locale: string; taskId?: string;
  authorize(): Promise<void>;
  task(id: string): Promise<AgentTaskView>;
  submit(text: string, requestId: string, current: AgentTaskView | undefined, sessionId: string): Promise<AgentTaskView>;
  createContinuousTask?(text: string, requestId: string, sessionId: string, title: string): Promise<AgentTaskView>;
  control(action: 'pause' | 'resume' | 'cancel', current: AgentTaskView, requestId: string): Promise<AgentTaskView>;
};
type Ticket = { id: string; tokenHash: string; origin: string; at: number; binding: VoiceBinding };
export type VoiceOptions = { config?: () => VoiceConfig | null; connect?: (config: VoiceConfig) => WebSocket; now?: () => number; pollMs?: number };
/** Credentials never enter a ticket, browser response, business state or log. */
export class MistVoiceService {
  private tickets = new Map<string, Ticket>();
  private calls = new Map<string, () => void>();
  private owners = new Set<string>();
  private now: () => number;
  private config: () => VoiceConfig | null;
  constructor(private options: VoiceOptions = {}) { this.now = options.now ?? Date.now; this.config = options.config ?? voiceConfig; }
  status() { return { configured: !!this.config(), continuous: true, provider: 'doubao', inputSampleRate: VOICE_INPUT_RATE, outputSampleRate: VOICE_OUTPUT_RATE, maxCallSeconds: CALL_TTL / 1000 }; }
  stopCalls() { for (const close of this.calls.values()) close(); for (const ticket of this.tickets.values()) this.owners.delete(ticket.binding.owner); this.tickets.clear(); }
  async issue(binding: VoiceBinding, origin: string) {
    await binding.authorize();
    if (!this.config()) fail('VOICE_NOT_CONFIGURED', '平台尚未配置实时语音', 503);
    if (!/^https?:\/\//.test(origin) || new URL(origin).origin !== origin) fail('VOICE_ORIGIN_INVALID', '语音来源无效', 403);
    if (binding.taskId && (await binding.task(binding.taskId)).contentRestricted) fail(ACCESS_CHANGED_CODE, ACCESS_CHANGED_MESSAGE, 403);
    const now = this.now();
    let replaceTicket: string | undefined;
    // After all authorization awaits, replace only a ticket that has not entered an upgrade.
    for (const [key, ticket] of this.tickets) {
      if (now - ticket.at >= TICKET_TTL) {
        this.tickets.delete(key);
        this.owners.delete(ticket.binding.owner);
      } else if (ticket.binding.owner === binding.owner) {
        replaceTicket = key;
      }
    }
    if (!replaceTicket && this.owners.has(binding.owner)) fail('VOICE_ALREADY_ACTIVE', '请先结束当前语音', 409);
    if (!replaceTicket && this.owners.size >= 100) fail('VOICE_BUSY', '语音繁忙，请稍后重试', 429);
    const token = randomBytes(32).toString('base64url'), id = randomUUID();
    if (replaceTicket) this.tickets.delete(replaceTicket);
    this.tickets.set(id, { id, tokenHash: digest(token), origin, at: now, binding });
    this.owners.add(binding.owner);
    return { id, ticket: token, expiresIn: TICKET_TTL / 1000 };
  }
  attach(server: Server) {
    const sockets = new WebSocketServer({ noServer: true, maxPayload: 32_768, perMessageDeflate: false, handleProtocols: protocols => protocols.has('bambook-voice-v1') ? 'bambook-voice-v1' : false });
    const upgrade = (req: any, socket: Duplex, head: Buffer) => {
      const reject = (status: number) => { socket.end(`HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
      let url: URL;
      try { url = new URL(req.url ?? '', 'http://localhost'); } catch { reject(400); return; }
      if (url.pathname !== '/api/mist/voice/stream') { reject(404); return; }
      const id = url.searchParams.get('id') ?? '';
      // Carry the short-lived ticket in a subprotocol header, not an access-log URL.
      const protocols = String(req.headers['sec-websocket-protocol'] ?? '').split(',').map(value => value.trim());
      const token = protocols.find(value => value.startsWith('bambook-ticket.'))?.slice(15) ?? '', ticket = this.tickets.get(id);
      if (!ticket || token.length !== 43 || ticket.tokenHash !== digest(token) || this.now() - ticket.at >= TICKET_TTL || req.headers.origin !== ticket.origin) { reject(401); return; }
      // The ticket was minted on an authenticated same-origin HTTP route. Origin is
      // checked again here; a WebSocket must not become a cross-site cookie tunnel.
      if (!samePublicOrigin(req.headers.host ?? '', ticket.origin) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(ticket.origin)) { reject(403); return; }
      this.tickets.delete(id); // one-use, including a failed provider handshake
      void ticket.binding.authorize().then(() => {
        if (socket.destroyed) { this.owners.delete(ticket.binding.owner); return; }
        sockets.handleUpgrade(req, socket, head, browser => this.start(browser, ticket));
      }).catch(() => { this.owners.delete(ticket.binding.owner); reject(403); });
    };
    server.on('upgrade', upgrade);
    return () => { server.off('upgrade', upgrade); for (const close of this.calls.values()) close(); sockets.close(); };
  }
  private start(browser: WebSocket, ticket: Ticket) {
    const binding = ticket.binding, config = this.config();
    const createContinuousTask = binding.createContinuousTask;
    const continuousTurns = new Map<string, { authorized: Promise<boolean>; completed: boolean }>();
    if (!config) { this.owners.delete(binding.owner); browser.close(1011, '语音暂不可用'); return; }
    let provider: WebSocket;
    try { provider = this.options.connect?.(config) ?? new WebSocket(VOICE_ENDPOINT, { headers: { 'X-Api-Key': config.apiKey, 'X-Api-Connect-Id': randomUUID() }, handshakeTimeout: 10_000, maxPayload: MAX_BUFFER, perMessageDeflate: false }); }
    catch { this.owners.delete(binding.owner); browser.close(1011, '语音连接失败'); return; }
    let closed = false, ready = false, polling = false, taskId = binding.taskId;
    // A pending bind has a target before its authorization changes the readable task.
    let targetTaskId = taskId;
    let finalSpeech: { text: string; key: string; binding: Promise<void>; targetTaskId?: string } | undefined;
    let unresolvedSpeechKey: string | undefined;
    let overlappingSpeech = false;
    let announcementsPending = 0, announcementsSpoken = 0;
    const announcementAudio = new Set<string>();
    let lastTask = '', authAt = this.now(), utterance = 0;
    const consumedTranscripts = new Set<string>();
    const dispatchedSpeechKeys = new Set<string>();
    const reviewableSpeech = new Map<string, { text: string; taskId: string | null }>();
    let frameAt = this.now(), bytes = 0, messages = 0, lastPongAt = this.now(), pingAt = this.now();
    let bindingChange: Promise<void> = Promise.resolve();
    let suppressAudio = false, lastResponseId = '';
    let audioOutput: { responseId: string; at: number } | undefined;
    const matchesAudioOutput = (responseId: string) => audioOutput
      && (!responseId || !audioOutput.responseId || audioOutput.responseId === responseId);
    const blockedResponses = new Set<string>();
    const handled = new Map<string, { work: Promise<unknown>; binding: Promise<void>; taskId?: string }>();
    const send = (payload: unknown) => { if (closed) return; if (browser.readyState === WebSocket.OPEN && browser.bufferedAmount < MAX_BUFFER) browser.send(JSON.stringify(payload)); else if (browser.bufferedAmount >= MAX_BUFFER) close(); };
    const upstream = (payload: unknown) => { if (closed) return; if (provider.readyState === WebSocket.OPEN && provider.bufferedAmount < MAX_BUFFER) provider.send(JSON.stringify(payload)); else if (provider.bufferedAmount >= MAX_BUFFER) close(); };
    const interrupt = () => {
      suppressAudio = true;
      audioOutput = undefined;
      if (lastResponseId) blockedResponses.add(lastResponseId);
      if (blockedResponses.size > 32) blockedResponses.delete(blockedResponses.values().next().value!);
      upstream({ type: 'response.cancel', event_id: randomUUID() });
    };
    const close = () => {
      if (closed) return; closed = true;
      clearTimeout(timeout); clearInterval(poll); clearTimeout(handshake);
      this.calls.delete(ticket.id); this.owners.delete(binding.owner);
      browser.close(1000); provider.close();
      // Hanging up only closes speech. It never cancels a persistent work task.
    };
    const error = (code: string, message: string) => { send({ type: 'error', code, message }); close(); };
    const notice = (code: string, message: string) => send({ type: 'notice', code, message });
    const accessChanged = () => error(ACCESS_CHANGED_CODE, ACCESS_CHANGED_MESSAGE);
    const stopIfRestricted = (task: AgentTaskView | undefined) => {
      if (!task?.contentRestricted) return false;
      // End the provider context as well as playback: that session can still hold the original report.
      send({ type: 'task', item: task });
      send({ type: 'speech_stopped' });
      accessChanged();
      return true;
    };
    const submitContinuous = async (itemId: string, text: string, title: string, authorized: Promise<boolean>) => {
      if (!createContinuousTask || !await authorized) return;
      try { await binding.authorize(); } catch { accessChanged(); return; }
      // A recognized explicit submission is allowed to finish after the microphone closes.
      const requestId = 'voice-' + digest(ticket.id + ':continuous-asr:' + itemId).slice(0, 56);
      try {
        const item = await createContinuousTask(text, requestId, ticket.id, title);
        if (stopIfRestricted(item)) return;
        send({ type: 'task', item, creationRequestId: requestId });
      } catch (failure) {
        if (failure instanceof MistApiError && [401, 403].includes(failure.status)) { accessChanged(); return; }
        notice('VOICE_CONTINUOUS_SUBMIT_FAILED', failure instanceof MistApiError && failure.status < 500
          ? failure.message : '语音交办暂未确认，请先核对任务');
      }
    };
    const timeout = setTimeout(() => error('VOICE_TIME_LIMIT', '本次语音已结束，可重新连接'), CALL_TTL);
    const handshake = setTimeout(() => error('VOICE_CONNECT_TIMEOUT', '语音连接超时，请重试'), 15_000);
    const current = async (stillBound = () => true) => {
      while (!closed && stillBound()) {
        const change = bindingChange;
        await change;
        if (closed || !stillBound()) return;
        if (change !== bindingChange) continue;
        const id = taskId;
        if (!id) return;
        try {
          const task = await binding.task(id);
          if (!closed && stillBound() && change === bindingChange && id === taskId) return task;
        } catch (failure) {
          if (!closed && stillBound() && change === bindingChange && id === taskId) throw failure;
        }
      }
    };
    const publishTask = async () => {
      const task = await current();
      if (!task || stopIfRestricted(task)) return;
      const key = JSON.stringify([task.id, task.state, task.checkpoint, task.result, task.questions, task.waitingProposalIds]);
      if (key === lastTask) return; lastTask = key;
      send({ type: 'task', item: task });
      const question = task.questions?.find(q => !q.answer)?.question;
      const speech = task.waitingProposalIds.length ? '有事项需要你在页面确认。' : question || (['succeeded', 'failed'].includes(task.state) ? task.result : '');
      if (ready && speech) {
        announcementsPending++;
        upstream(voiceSpeak(speech, question ? '请在原事项查看问题并补充资料。' : task.state === 'failed' ? '任务未完成，请在原事项查看原因。' : '任务已经处理，请在原事项查看结果。'));
      }
    };
    const poll = setInterval(() => {
      if (closed || !ready) return;
      if (audioOutput && this.now() - audioOutput.at >= AUDIO_OUTPUT_TIMEOUT_MS) {
        error('VOICE_AUDIO_STALLED', '语音播报超时，已交办事项继续执行');
        return;
      }
      if (polling) return;
      polling = true;
      void (async () => {
        if (this.now() - lastPongAt > 45_000) { error('VOICE_DISCONNECTED', '语音已断开，已交办事项继续执行'); return; }
        if (this.now() - pingAt >= 20_000) { browser.ping(); pingAt = this.now(); }
        if (this.now() - authAt >= 10_000) { await binding.authorize(); authAt = this.now(); }
        await publishTask();
      })().catch(accessChanged).finally(() => { polling = false; });
    }, this.options.pollMs ?? 2000);
    this.calls.set(ticket.id, close);
    const dispatch = async (name: string, args: Record<string, unknown>, callId: string) => {
      const actsOnTask = name === 'bambook_voice_task' || name === 'bambook_voice_control';
      const speech = finalSpeech;
      const text = speech?.text ?? '', speechKey = speech?.key ?? '';
      const acceptedBinding = speech ? speech.binding : bindingChange, acceptedTaskId = speech ? speech.targetTaskId : targetTaskId;
      const stillBound = () => acceptedBinding === bindingChange && acceptedTaskId === targetTaskId;
      await binding.authorize();
      const task = await current(actsOnTask ? stillBound : undefined);
      if (closed) return;
      if (actsOnTask && !stillBound()) fail('AGENT_TASK_CHANGED', '任务已更新，请核对状态', 409);
      if (stopIfRestricted(task)) return;
      if (name === 'bambook_voice_context') {
        if (Object.keys(args).length) fail('INVALID_INPUT', '上下文不接受额外参数');
        return { task: task ? { name: task.name, state: task.state, instructions: task.instructions, checkpoint: task.checkpoint, result: task.result, questions: task.questions, requiresPageConfirmation: task.waitingProposalIds.length > 0 } : null };
      }
      if (name === 'bambook_voice_interrupt') {
        if (Object.keys(args).length) fail('INVALID_INPUT', '停止声音不接受额外参数');
        interrupt(); send({ type: 'speech_stopped' }); return { speech: 'stopped', taskUnchanged: true, outcome_spoken: true };
      }
      if (name !== 'bambook_voice_task' && name !== 'bambook_voice_control') fail('FORBIDDEN', '语音工具不可用', 403);
      if (name === 'bambook_voice_task' && Object.keys(args).length) fail('INVALID_INPUT', '交办参数必须是空对象 {}');
      if (name === 'bambook_voice_control' && (!task || Object.keys(args).some(k => k !== 'action') || !['pause', 'resume', 'cancel'].includes(String(args.action)))) fail('INVALID_INPUT', '请指定当前任务和操作');
      if (!text.trim() || !speechKey) fail('VOICE_TRANSCRIPT_REQUIRED', '请先说出要办理的事项');
      if (consumedTranscripts.has(speechKey)) fail('VOICE_TRANSCRIPT_USED', '这句话已交办，请等待结果或继续补充');
      // A provider cannot replace the user's actual final words with an invented
      // instruction. One final utterance can cause at most one task/control action.
      consumedTranscripts.add(speechKey);
      let result: AgentTaskView;
      const requestId = 'voice-' + digest(ticket.id + ':' + callId).slice(0, 56);
      if (name === 'bambook_voice_task') {
        result = await binding.submit(text, requestId, task, ticket.id);
      } else {
        result = await binding.control(args.action as 'pause' | 'resume' | 'cancel', task!, requestId);
      }
      if (closed) return;
      if (!stillBound()) fail('AGENT_TASK_CHANGED', '任务已更新，请核对状态', 409);
      taskId = result.id;
      targetTaskId = result.id;
      if (stopIfRestricted(result)) return;
      // Only the committed spoken answer acknowledges a question to the browser.
      // Periodic task snapshots may also contain answers written by another client.
      const answeredQuestionId = name === 'bambook_voice_task' && task?.id === result.id
        ? result.questions?.find(question => question.answeredAt
          && task.questions?.some(previous => previous.id === question.id && !previous.answeredAt))?.id
        : undefined;
      const creationRequestId = name === 'bambook_voice_task' && task?.id !== result.id && validConversationId(result.conversationId)
        ? requestId : undefined;
      send({ type: 'task', item: result, ...(answeredQuestionId ? { answeredQuestionId } : {}), ...(creationRequestId ? { creationRequestId } : {}) });
      return { name: result.name, state: result.state, result: result.result, question: result.questions?.find(q => !q.answer)?.question, requiresPageConfirmation: result.waitingProposalIds.length > 0, outcome_spoken: false };
    };
    provider.on('open', () => upstream(voiceSession(config, ticket.id, binding.locale, !!createContinuousTask)));
    provider.on('message', data => {
      if (closed) return;
      let payload: Record<string, any>;
      try { payload = JSON.parse(data.toString()); } catch { error('VOICE_PROTOCOL_ERROR', '语音响应无效，请重试'); return; }
      if (payload.type === 'session.created') {
        ready = true;
        clearTimeout(handshake);
        send({ type: 'ready', id: ticket.id, inputSampleRate: VOICE_INPUT_RATE, outputSampleRate: VOICE_OUTPUT_RATE, heartbeat: true });
        return;
      }
      if (payload.type === 'error') { error('VOICE_PROVIDER_FAILED', '语音服务暂不可用，请稍后重试'); return; }
      if (payload.type === 'session.closed') { close(); return; }
      if (payload.type === 'conversation.item.input_audio_transcription.started') {
        if (createContinuousTask) {
          const id = speechItemId(payload.item_id);
          if (ready && id && !continuousTurns.has(id) && continuousTurns.size < VOICE_SESSION_TOOL_LIMIT) {
            const authorized = binding.authorize().then(() => true, () => { accessChanged(); return false; });
            continuousTurns.set(id, { authorized, completed: false });
          }
        } else { finalSpeech = undefined; utterance++; interrupt(); }
        send({ type: 'speech_started' });
        return;
      }
      if (payload.type === 'conversation.item.input_audio_transcription.delta') { send({ type: 'transcript', final: false, text: voiceText(payload) }); return; }
      if (payload.type === 'conversation.item.input_audio_transcription.completed') {
        if (createContinuousTask) {
          const original = typeof payload.text === 'string' ? payload.text : payload.transcript;
          const text = typeof original === 'string' ? original.slice(0, 4001) : '';
          const id = speechItemId(payload.item_id);
          const turn = id ? continuousTurns.get(id) : undefined;
          send({ type: 'transcript', final: true, text: text.slice(0, 4000) });
          if (turn?.completed) return;
          if (turn) turn.completed = true;
          const title = continuousTaskTitle(text.trim());
          if (!title) {
            if (/^(?:请)?新建任务/u.test(text.trim()) || /^(?:new task|create a new task)\b/iu.test(text.trim())) {
              notice('VOICE_CONTINUOUS_PREFIX_INCOMPLETE', '这句未交办，请说「新建任务」后再说具体事项');
            }
            return;
          }
          if (text.length > 4000) notice('VOICE_CONTINUOUS_TOO_LONG', '语音交办过长，请分开重说');
          else if (!id || !turn) notice('VOICE_CONTINUOUS_TURN_UNAVAILABLE', continuousTurns.size >= VOICE_SESSION_TOOL_LIMIT
            ? '本次连续交办已达到语音轮次上限' : '这次语音未能完整核对，请重说');
          else void submitContinuous(id, text, title, turn.authorized);
          return;
        }
        const text = voiceText(payload);
        if (text.trim()) {
          const item = payload.item_id;
          const key = typeof item === 'string' && item.length > 0 && item.length <= 200
            ? digest('asr:' + item) : digest(utterance + ':' + text);
          if (unresolvedSpeechKey && unresolvedSpeechKey !== key) overlappingSpeech = true;
          unresolvedSpeechKey = key;
          finalSpeech = { text, key, binding: bindingChange, targetTaskId };
          if (!dispatchedSpeechKeys.has(key)) {
            reviewableSpeech.set(key, { text, taskId: targetTaskId ?? null });
            if (reviewableSpeech.size > 2) reviewableSpeech.delete(reviewableSpeech.keys().next().value!);
          }
        }
        send({ type: 'transcript', final: true, text });
        return;
      }
      // Continuous mode accepts final ASR only. The provider cannot submit, control or confirm work.
      if (createContinuousTask) return;
      if (payload.type === 'response.done') {
        // Standalone announcements also emit this unlabelled usage event. It
        // cannot settle a user's turn while any announcement can own it.
        if (announcementsPending > 0) {
          if (announcementsSpoken > 0) { announcementsPending--; announcementsSpoken--; }
          return;
        }
        // A single response can finish without ambiguity. With several possible
        // turns the provider's terminal event has no reliable transcript locator.
        if (!overlappingSpeech) {
          unresolvedSpeechKey = undefined;
          finalSpeech = undefined;
          reviewableSpeech.clear();
        }
        return;
      }
      if (payload.type === 'response.function_call_arguments.done') {
        const items = Array.isArray(payload.items) ? payload.items : payload.items ? [payload.items] : [];
        for (const item of items.slice(0, 5)) {
          const callId = item.call_id, name = item.name ?? item.function?.name;
          if (typeof callId !== 'string' || !callId || callId.length > 200 || typeof name !== 'string') continue;
          let callback = handled.get(callId);
          const duplicate = !!callback;
          if (!callback) {
            const actsOnTask = name === 'bambook_voice_task' || name === 'bambook_voice_control';
            if (overlappingSpeech && actsOnTask) {
              send({ type: 'error', code: 'VOICE_TURN_AMBIGUOUS', message: '连续语音指令未能区分，请核对已有任务',
                taskId: finalSpeech?.targetTaskId ?? taskId ?? null, turns: [...reviewableSpeech.values()] });
              close();
              return;
            }
            if (handled.size >= VOICE_SESSION_TOOL_LIMIT) { error('VOICE_CALL_LIMIT', '本次语音已达到限额，请重新连接'); return; }
            let args: unknown;
            try { const rawArgs = item.arguments ?? item.function?.arguments ?? {}; args = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs; } catch { args = null; }
            if (actsOnTask && finalSpeech) {
              // A callback entering authorization might already commit before
              // the connection closes. Never offer it for another submission.
              dispatchedSpeechKeys.add(finalSpeech.key);
              reviewableSpeech.delete(finalSpeech.key);
            }
            const work = args && typeof args === 'object' && !Array.isArray(args) ? dispatch(name, args as Record<string, unknown>, callId) : Promise.reject(new MistApiError('INVALID_INPUT', '语音参数无效', 400));
            callback = { binding: bindingChange, taskId, work: work.catch(e => ({ error: true, message: e instanceof MistApiError ? e.message : '操作未完成，请在任务页核对原结果' })) };
            handled.set(callId, callback);
          }
          const sameBinding = () => callback.binding === bindingChange && callback.taskId === taskId;
          void callback.work.then(async result => {
            if (closed) return;
            if (duplicate) {
              // A repeated provider callback cannot reuse an earlier result across an access change.
              if (!sameBinding()) return;
              await binding.authorize();
              const task = await current();
              if (!sameBinding() || stopIfRestricted(task)) return;
            }
            if (!closed) upstream(voiceToolResult(callId, result));
          }).catch(accessChanged);
        }
        return;
      }
      // An idle cancellation has no acknowledgement in the real service. The
      // next distinct audio-start event is the boundary; late old-response data
      // stays blocked even if it arrives after the next response has begun.
      const responseId = typeof payload.response_id === 'string' ? payload.response_id : '';
      if (responseId && announcementsPending > 0) {
        if (payload.type === 'response.output_audio.started' && payload.tts_type === 'chat_tts_text') announcementAudio.add(responseId);
        if (payload.type === 'response.output_audio.done' && announcementAudio.delete(responseId)) announcementsSpoken++;
      }
      if (responseId && blockedResponses.has(responseId)) return;
      if (payload.type === 'response.canceled') {
        if (matchesAudioOutput(responseId)) audioOutput = undefined;
        return;
      }
      if (payload.type === 'response.output_audio.started') {
        lastResponseId = responseId;
        suppressAudio = false;
        audioOutput = { responseId, at: this.now() };
        return;
      }
      if (payload.type === 'response.output_audio.delta') {
        const audio = payload.audio ?? payload.delta;
        if (!suppressAudio && typeof audio === 'string' && audio.length <= MAX_BUFFER && /^[A-Za-z0-9+/]*={0,2}$/.test(audio)) {
          if (audio.length && (!audioOutput || matchesAudioOutput(responseId))) {
            audioOutput = { responseId: responseId || audioOutput?.responseId || '', at: this.now() };
          }
          send({ type: 'audio', audio });
        }
      } else if (payload.type === 'response.output_text.delta' || payload.type === 'response.output_text.done') send({ type: 'reply', final: payload.type.endsWith('.done'), text: voiceText(payload) });
      else if (payload.type === 'response.output_audio.done') {
        if (matchesAudioOutput(responseId)) audioOutput = undefined;
        send({ type: 'audio_done' });
      }
    });
    browser.on('message', (raw, binary) => {
      if (!ready || closed) return;
      const data = Buffer.isBuffer(raw) ? raw : Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw);
      if (this.now() - frameAt >= 1000) { frameAt = this.now(); bytes = 0; messages = 0; }
      if (++messages > 100 || (bytes += data.length) > 96_000) { error('VOICE_RATE_LIMIT', '语音传输过快，请重新连接'); return; }
      if (binary) {
        if (data.length % 2 || data.length > 6400) { error('VOICE_AUDIO_INVALID', '语音格式无效'); return; }
        upstream({ type: 'input_audio_buffer.append', event_id: randomUUID(), audio: data.toString('base64') }); return;
      }
      let message: any; try { message = JSON.parse(data.toString()); } catch { error('VOICE_INPUT_INVALID', '语音请求无效'); return; }
      if (message.type === 'ping' && Object.keys(message).length === 1) send({ type: 'pong' });
      else if (message.type === 'interrupt') interrupt();
      else if (message.type === 'mute' && typeof message.muted === 'boolean') upstream({ type: message.muted ? 'input_audio_mute.commit' : 'input_audio_unmute.commit', event_id: randomUUID() });
      else if (message.type === 'bind_task' && typeof message.taskId === 'string' && message.taskId.length <= 100 && !Object.keys(message).some(key => !['type', 'taskId'].includes(key))) {
        if (createContinuousTask) return;
        targetTaskId = message.taskId;
        bindingChange = bindingChange.then(async () => {
          if (closed) return;
          await binding.authorize();
          const item = await binding.task(message.taskId);
          if (closed) return;
          taskId = item.id; lastTask = '';
          if (!stopIfRestricted(item)) send({ type: 'task', item });
        }).catch(() => error('VOICE_TASK_UNAVAILABLE', '该事项无法接续，请在任务页核对'));
      }
      else if (message.type === 'end') close();
      else error('VOICE_INPUT_INVALID', '语音请求无效');
    });
    browser.on('close', close); browser.on('error', close);
    browser.on('pong', () => { lastPongAt = this.now(); });
    provider.on('close', () => { if (!closed) error('VOICE_DISCONNECTED', '语音已断开，请重新连接；已交办任务继续执行'); });
    provider.on('error', () => error('VOICE_CONNECT_FAILED', '语音连接失败，请重试'));
  }
}
