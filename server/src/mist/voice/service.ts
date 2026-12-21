import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Server } from 'node:http';
import type { Duplex } from 'node:stream';
import WebSocket, { WebSocketServer } from 'ws';
import type { AgentTaskView } from '../../shared/mistAgentTasks';
import { MistApiError } from '../errors';
import { redactCredentials } from '../redactCredentials';
import { samePublicOrigin } from '../../shared/bambookPublicOrigins';
import { VOICE_ENDPOINT, VOICE_INPUT_RATE, VOICE_OUTPUT_RATE, prepareReadAloudChunks, voiceConfig, voiceReadAloudSession, voiceSession, voiceSpeak, voiceText, voiceToolResult, type VoiceConfig } from './protocol';

const fail = (code: string, message: string, status = 400): never => { throw new MistApiError(code, message, status); };
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const hashMatches = (expectedHex: string, actualHex: string) => {
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = Buffer.from(actualHex, 'hex');
  return expected.length > 0 && expected.length === actual.length && timingSafeEqual(expected, actual);
};
const isLoopbackOrigin = (origin: string) => /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
const isLoopbackHost = (host: string) => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
const TICKET_TTL = 30_000, CALL_TTL = 15 * 60_000, MAX_BUFFER = 1_048_576;
const VOICE_MSG_RATE_PER_SEC = 120, VOICE_MSG_BURST = 300;
const VOICE_BYTE_RATE_PER_SEC = 128_000, VOICE_BYTE_BURST = 320_000;
const VOICE_OBSERVATION_TTL_MS = 5 * 60_000;
const VOICE_USER_SPEAKING_MAX_MS = 15_000;
const VOICE_CONTROL_INTENT_RE = /(?:暂停|停下|先停|停一下|等一下|停止|取消|终止|别做|算了|不用做|继续|恢复|接着|\b(?:pause|stop|cancel|abort|resume|continue)\b)/i;
const ACCESS_CHANGED_CODE = 'VOICE_ACCESS_CHANGED';
const ACCESS_CHANGED_MESSAGE = '语音授权已变化，请重新连接';
export type VoiceBinding = {
  owner: string; workspaceId: string; locale: string; taskId?: string;
  authorize(): Promise<void>;
  task(id: string): Promise<AgentTaskView>;
  submit(text: string, requestId: string, current?: AgentTaskView): Promise<AgentTaskView>;
  control(action: 'pause' | 'resume' | 'cancel', current: AgentTaskView, requestId: string): Promise<AgentTaskView>;
};
type Ticket = { id: string; tokenHash: string; origin: string; at: number; binding: VoiceBinding };
export type VoiceOptions = { config?: () => VoiceConfig | null; connect?: (config: VoiceConfig) => WebSocket; now?: () => number; pollMs?: number };
/** Credentials never enter a ticket, browser response, business state or log. */
export class MistVoiceService {
  private tickets = new Map<string, Ticket>();
  private calls = new Map<string, () => void>();
  private owners = new Map<string, string>();
  private readAlouds = new Map<string, () => void>();
  private now: () => number;
  private config: () => VoiceConfig | null;
  constructor(private options: VoiceOptions = {}) { this.now = options.now ?? Date.now; this.config = options.config ?? voiceConfig; }
  private releaseOwner(owner: string, ticketId: string) { if (this.owners.get(owner) === ticketId) this.owners.delete(owner); }
  status() { return { configured: !!this.config(), provider: 'doubao', inputSampleRate: VOICE_INPUT_RATE, outputSampleRate: VOICE_OUTPUT_RATE, maxCallSeconds: CALL_TTL / 1000 }; }
  stopCalls() {
    for (const close of [...this.calls.values()]) close();
    this.calls.clear();
    this.tickets.clear();
    this.owners.clear();
    for (const abort of [...this.readAlouds.values()]) abort();
    this.readAlouds.clear();
  }
  /** Stream one-shot Doubao neural TTS PCM16 chunks for text-chat read-aloud ("小喇叭"). */
  async streamReadAloud(input: {
    owner: string;
    text: string;
    locale: string;
    signal?: AbortSignal;
    onChunk: (pcmBase64: string) => void;
  }): Promise<void> {
    const config = this.config();
    if (!config) throw new MistApiError('VOICE_NOT_CONFIGURED', '平台尚未配置实时语音', 503);
    const activeConfig: VoiceConfig = config;
    const safeText = redactCredentials(input.text);
    const chunks = prepareReadAloudChunks(safeText);
    if (!chunks.length) return;

    // Supersede any existing read-aloud for this same user immediately so two voices never talk over each other.
    this.readAlouds.get(input.owner)?.();
    if (this.readAlouds.size >= 50) fail('VOICE_BUSY', '语音朗读繁忙，请稍后重试', 429);
    if (input.signal?.aborted) return;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let provider: WebSocket | null = null;
      let chunkIndex = 0;
      let idleTimer: ReturnType<typeof setTimeout> | null = null;

      const clearTimers = () => {
        clearTimeout(handshakeTimer);
        clearTimeout(totalTimer);
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      };
      const finish = (err?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimers();
        input.signal?.removeEventListener('abort', onAbort);
        if (this.readAlouds.get(input.owner) === cancelSelf) {
          this.readAlouds.delete(input.owner);
        }
        if (provider) {
          try { provider.close(1000); } catch { provider.terminate(); }
          provider = null;
        }
        if (err) reject(err);
        else resolve();
      };
      const cancelSelf = () => finish();
      const onAbort = () => finish();

      this.readAlouds.set(input.owner, cancelSelf);
      input.signal?.addEventListener('abort', onAbort, { once: true });

      const resetIdle = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => finish(new MistApiError('VOICE_READ_TIMEOUT', '语音朗读超时，请稍后重试', 504)), 12_000);
        idleTimer.unref?.();
      };
      const handshakeTimer = setTimeout(() => finish(new MistApiError('VOICE_CONNECT_TIMEOUT', '语音连接超时，请重试', 504)), 10_000);
      handshakeTimer.unref?.();
      const totalTimer = setTimeout(() => finish(), 60_000);
      totalTimer.unref?.();

      try {
        provider = this.options.connect?.(activeConfig) ?? new WebSocket(VOICE_ENDPOINT, {
          headers: { 'X-Api-Key': activeConfig.apiKey, 'X-Api-Connect-Id': randomUUID() },
          handshakeTimeout: 10_000,
          maxPayload: MAX_BUFFER,
          perMessageDeflate: false,
        });
      } catch {
        finish(new MistApiError('VOICE_CONNECT_FAILED', '语音朗读连接失败', 502));
        return;
      }

      const sendUpstream = (payload: unknown) => {
        if (settled || !provider) return;
        if (provider.readyState === WebSocket.OPEN && provider.bufferedAmount < MAX_BUFFER) {
          provider.send(JSON.stringify(payload));
        } else {
          finish(new MistApiError('VOICE_CONNECT_FAILED', '语音朗读连接已中断', 502));
        }
      };

      const commitNextChunk = () => {
        if (settled) return;
        if (chunkIndex >= chunks.length) {
          finish();
          return;
        }
        const text = chunks[chunkIndex++];
        resetIdle();
        sendUpstream({
          type: 'speech_text_buffer.commit',
          event_id: randomUUID(),
          speech_id: randomUUID(),
          text,
        });
      };

      provider.on('open', () => {
        sendUpstream(voiceReadAloudSession(activeConfig, randomUUID(), input.locale));
      });
      provider.on('message', data => {
        if (settled) return;
        let payload: Record<string, any>;
        try { payload = JSON.parse(data.toString()); } catch { return; }
        if (payload.type === 'session.created') {
          clearTimeout(handshakeTimer);
          commitNextChunk();
          return;
        }
        if (payload.type === 'response.output_audio.delta') {
          const audio = payload.audio ?? payload.delta;
          if (typeof audio === 'string' && audio.length > 0 && audio.length <= MAX_BUFFER && /^[A-Za-z0-9+/]*={0,2}$/.test(audio)) {
            resetIdle();
            input.onChunk(audio);
          }
          return;
        }
        if (payload.type === 'response.output_audio.done') {
          commitNextChunk();
          return;
        }
        if (payload.type === 'error') {
          finish(new MistApiError('VOICE_PROVIDER_FAILED', '语音朗读暂不可用', 502));
          return;
        }
        if (payload.type === 'session.closed') {
          finish();
        }
      });
      provider.on('error', () => finish(new MistApiError('VOICE_CONNECT_FAILED', '语音朗读连接失败', 502)));
      provider.on('close', () => finish());
    });
  }
  async issue(binding: VoiceBinding, origin: string) {
    await binding.authorize();
    if (!this.config()) fail('VOICE_NOT_CONFIGURED', '平台尚未配置实时语音', 503);
    let parsedOrigin: URL;
    try { parsedOrigin = new URL(origin); } catch { throw new MistApiError('VOICE_ORIGIN_INVALID', '语音来源无效', 403); }
    if (!/^https?:\/\//.test(origin) || parsedOrigin.origin !== origin) fail('VOICE_ORIGIN_INVALID', '语音来源无效', 403);
    if (binding.taskId && (await binding.task(binding.taskId)).contentRestricted) fail(ACCESS_CHANGED_CODE, ACCESS_CHANGED_MESSAGE, 403);
    const now = this.now();
    let replaceTicket: string | undefined;
    // After all authorization awaits, replace only a ticket that has not entered an upgrade.
    for (const [key, ticket] of this.tickets) {
      if (now - ticket.at >= TICKET_TTL) {
        this.tickets.delete(key);
        this.releaseOwner(ticket.binding.owner, ticket.id);
      } else if (ticket.binding.owner === binding.owner) {
        replaceTicket = key;
      }
    }
    if (!replaceTicket && this.owners.has(binding.owner)) fail('VOICE_ALREADY_ACTIVE', '请先结束当前语音', 409);
    if (!replaceTicket && this.owners.size >= 100) fail('VOICE_BUSY', '语音繁忙，请稍后重试', 429);
    const token = randomBytes(32).toString('base64url'), id = randomUUID();
    if (replaceTicket) this.tickets.delete(replaceTicket);
    this.tickets.set(id, { id, tokenHash: digest(token), origin, at: now, binding });
    this.owners.set(binding.owner, id);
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
      if (!ticket || token.length !== 43 || !hashMatches(ticket.tokenHash, digest(token)) || this.now() - ticket.at >= TICKET_TTL || req.headers.origin !== ticket.origin) { reject(401); return; }
      // The ticket was minted on an authenticated same-origin HTTP route. Origin is
      // checked again here; a WebSocket must not become a cross-site cookie tunnel.
      const allowLoopback = process.env.NODE_ENV !== 'production';
      if (!samePublicOrigin(req.headers.host ?? '', ticket.origin) && !(allowLoopback && isLoopbackOrigin(ticket.origin) && isLoopbackHost(req.headers.host ?? ''))) { reject(403); return; }
      this.tickets.delete(id); // one-use, including a failed provider handshake
      let authorized = false;
      void ticket.binding.authorize().then(() => {
        authorized = true;
        if (socket.destroyed || socket.readable === false || socket.writable === false || this.owners.get(ticket.binding.owner) !== ticket.id) {
          this.releaseOwner(ticket.binding.owner, ticket.id);
          if (!socket.destroyed && socket.writable !== false && !socket.writableEnded) reject(403);
          return;
        }
        let started = false;
        let upgradedBrowser: WebSocket | undefined;
        try {
          sockets.handleUpgrade(req, socket, head, browser => {
            upgradedBrowser = browser;
            this.start(browser, ticket);
            started = true;
          });
        } finally {
          if (!started) {
            this.releaseOwner(ticket.binding.owner, ticket.id);
            if (upgradedBrowser) {
              try { upgradedBrowser.close(1011, '语音连接失败'); } catch { upgradedBrowser.terminate(); }
            }
          }
        }
      }).catch(() => {
        this.releaseOwner(ticket.binding.owner, ticket.id);
        if (!authorized && !socket.destroyed && socket.writable !== false && !socket.writableEnded) reject(403);
      });
    };
    server.on('upgrade', upgrade);
    return () => { server.off('upgrade', upgrade); this.stopCalls(); sockets.close(); };
  }
  private start(browser: WebSocket, ticket: Ticket) {
    const binding = ticket.binding;
    if (browser.readyState !== WebSocket.OPEN) { this.releaseOwner(binding.owner, ticket.id); return; }
    let config: VoiceConfig | null;
    try { config = this.config(); }
    catch { this.releaseOwner(binding.owner, ticket.id); browser.close(1011, '语音暂不可用'); return; }
    if (!config) { this.releaseOwner(binding.owner, ticket.id); browser.close(1011, '语音暂不可用'); return; }
    let provider: WebSocket;
    try { provider = this.options.connect?.(config) ?? new WebSocket(VOICE_ENDPOINT, { headers: { 'X-Api-Key': config.apiKey, 'X-Api-Connect-Id': randomUUID() }, handshakeTimeout: 10_000, maxPayload: MAX_BUFFER, perMessageDeflate: false }); }
    catch { this.releaseOwner(binding.owner, ticket.id); browser.close(1011, '语音连接失败'); return; }
    let closed = false, ready = false, polling = false, taskId = binding.taskId;
    let transcript = '', transcriptKey = '', consumedTranscript = '', lastTask = '', latestUiObservation = '', latestUiObservationAt = 0, authAt = this.now(), utterance = 0;
    let userSpeaking = false, userSpeakingAt = 0;
    let uiResultWindowAt = this.now(), uiResultCount = 0, lastSpokenUiSummary = '', lastSpokenUiAt = 0;
    let frameAt = this.now(), msgTokens = VOICE_MSG_BURST, byteTokens = VOICE_BYTE_BURST, lastPongAt = this.now(), pingAt = this.now();
    let bindWindowAt = this.now(), bindCount = 0, pendingBindTaskId: string | undefined;
    let bindingChange: Promise<void> = Promise.resolve();
    let suppressAudio = false, lastResponseId = '';
    const blockedResponses = new Set<string>();
    const handled = new Map<string, { work: Promise<unknown>; binding: Promise<void>; taskId?: string }>();
    const send = (payload: unknown) => { if (closed) return; if (browser.readyState === WebSocket.OPEN && browser.bufferedAmount < MAX_BUFFER) browser.send(JSON.stringify(payload)); else if (browser.bufferedAmount >= MAX_BUFFER) close(); };
    const upstream = (payload: unknown) => { if (closed) return; if (provider.readyState === WebSocket.OPEN && provider.bufferedAmount < MAX_BUFFER) provider.send(JSON.stringify(payload)); else if (provider.bufferedAmount >= MAX_BUFFER) close(); };
    const interrupt = () => {
      suppressAudio = true;
      if (lastResponseId) blockedResponses.add(lastResponseId);
      if (blockedResponses.size > 32) blockedResponses.delete(blockedResponses.values().next().value!);
      upstream({ type: 'response.cancel', event_id: randomUUID() });
    };
    const close = () => {
      if (closed) return; closed = true;
      clearTimeout(timeout); clearInterval(poll); clearTimeout(handshake);
      this.calls.delete(ticket.id); this.releaseOwner(binding.owner, ticket.id);
      try { browser.close(1000); } catch { browser.terminate(); }
      try { provider.close(); } catch { provider.terminate(); }
      // Hanging up only closes speech. It never cancels a persistent work task.
    };
    const error = (code: string, message: string) => { send({ type: 'error', code, message }); close(); };
    const accessChanged = () => error(ACCESS_CHANGED_CODE, ACCESS_CHANGED_MESSAGE);
    const stopIfRestricted = (task: AgentTaskView | undefined) => {
      if (!task?.contentRestricted) return false;
      // End the provider context as well as playback: that session can still hold the original report.
      send({ type: 'task', item: task });
      send({ type: 'speech_stopped' });
      accessChanged();
      return true;
    };
    const timeout = setTimeout(() => error('VOICE_TIME_LIMIT', '本次语音已结束，可重新连接'), CALL_TTL);
    timeout.unref?.();
    const handshake = setTimeout(() => error('VOICE_CONNECT_TIMEOUT', '语音连接超时，请重试'), 15_000);
    handshake.unref?.();
    const current = async () => {
      while (!closed) {
        const change = bindingChange;
        await change;
        if (closed) return;
        if (change !== bindingChange) continue;
        const id = taskId;
        if (!id) return;
        try {
          const task = await binding.task(id);
          if (!closed && change === bindingChange && id === taskId) return task;
        } catch (failure) {
          if (!closed && change === bindingChange && id === taskId) throw failure;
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
      let speech = '';
      let fallback = '任务已经处理，请在原事项查看结果。';
      if (task.waitingProposalIds.length) {
        speech = '有事项需要你在页面确认。';
        fallback = '有事项需要你在页面确认，请前往原事项核对。';
      } else if (question) {
        speech = question;
        fallback = '请在原事项查看问题并补充资料。';
      } else if (task.state === 'succeeded') {
        speech = task.result || '任务已经完成，请在原事项查看结果。';
        fallback = '任务已经处理，请在原事项查看结果。';
      } else if (task.state === 'failed') {
        speech = task.result || '任务未能完成，请在原事项查看原因。';
        fallback = '任务未完成，请在原事项查看原因。';
      } else if (task.state === 'paused') {
        speech = task.checkpoint ? `任务已暂停，当前进度：${task.checkpoint}` : '任务已暂停，你可以随时让我继续办理。';
        fallback = '任务已暂停，你可以随时让我恢复继续办理。';
      } else if (task.state === 'cancelled') {
        speech = '当前任务已取消，如需重新办理请随时告诉我。';
        fallback = '任务已取消，如需重新办理请告诉我。';
      } else if (task.state === 'expired') {
        speech = '当前任务已超时结束，请重新安排或到页面核对。';
        fallback = '任务已超时结束，请在原事项查看详情。';
      } else if (task.state === 'budget_exhausted') {
        speech = '当前任务步数或时长额度已用完，已保留当前进度，请在页面查看或分段继续办理。';
        fallback = '任务额度已用完，请在原事项查看进度。';
      }
      if (ready && speech) upstream(voiceSpeak(speech, fallback));
    };
    const poll = setInterval(() => {
      if (polling || closed || !ready) return; polling = true;
      void (async () => {
        if (this.now() - lastPongAt > 45_000) { error('VOICE_DISCONNECTED', '语音已断开，已交办事项继续执行'); return; }
        if (this.now() - pingAt >= 20_000) { browser.ping(); pingAt = this.now(); }
        if (this.now() - authAt >= 10_000) { await binding.authorize(); authAt = this.now(); }
        await publishTask();
      })().catch(accessChanged).finally(() => { polling = false; });
    }, this.options.pollMs ?? 2000);
    poll.unref?.();
    this.calls.set(ticket.id, close);
    const dispatch = async (name: string, args: Record<string, unknown>, callId: string) => {
      const spokenText = transcript, spokenKey = transcriptKey;
      await binding.authorize();
      const task = await current();
      if (closed || stopIfRestricted(task)) return;
      if (name === 'bambook_voice_context') {
        if (Object.keys(args).length) fail('INVALID_INPUT', '上下文不接受额外参数');
        const freshObservation = latestUiObservation && this.now() - latestUiObservationAt <= VOICE_OBSERVATION_TTL_MS
          ? latestUiObservation
          : '';
        return {
          task: task ? { name: task.name, state: task.state, instructions: task.instructions, checkpoint: task.checkpoint, result: task.result, questions: task.questions, requiresPageConfirmation: task.waitingProposalIds.length > 0 } : null,
          ...(freshObservation ? { uiObservation: freshObservation } : {}),
        };
      }
      if (name === 'bambook_voice_interrupt') {
        if (Object.keys(args).length) fail('INVALID_INPUT', '停止声音不接受额外参数');
        interrupt(); send({ type: 'speech_stopped' }); return { speech: 'stopped', taskUnchanged: true, outcome_spoken: true };
      }
      if (name === 'bambook_voice_ui_demo') {
        if (Object.keys(args).length) fail('INVALID_INPUT', '界面演示不接受改写后的内容');
        if (!spokenText.trim() || !spokenKey) fail('VOICE_TRANSCRIPT_REQUIRED', '请先说出要演示的操作');
        if (consumedTranscript === spokenKey) fail('VOICE_TRANSCRIPT_USED', '这句话已交办，请等待结果或继续补充');
        consumedTranscript = spokenKey;
        const prompt = spokenText.trim().slice(0, 500);
        send({ type: 'ui_demo', prompt });
        return { started: true, mode: 'ui_demo', prompt: prompt.slice(0, 200), outcome_spoken: false };
      }
      if (name !== 'bambook_voice_task' && name !== 'bambook_voice_control') fail('FORBIDDEN', '语音工具不可用', 403);
      if (name === 'bambook_voice_task' && Object.keys(args).length) fail('INVALID_INPUT', '交办不接受改写后的内容');
      if (name === 'bambook_voice_control' && (!task || Object.keys(args).some(k => k !== 'action') || !['pause', 'resume', 'cancel'].includes(String(args.action)))) fail('INVALID_INPUT', '请指定当前任务和操作');
      if (name === 'bambook_voice_control' && !VOICE_CONTROL_INTENT_RE.test(spokenText)) fail('INVALID_INPUT', '未识别到明确的任务暂停、继续或取消指令');
      if (!spokenText.trim() || !spokenKey) fail('VOICE_TRANSCRIPT_REQUIRED', '请先说出要办理的事项');
      if (consumedTranscript === spokenKey) fail('VOICE_TRANSCRIPT_USED', '这句话已交办，请等待结果或继续补充');
      // A provider cannot replace the user's actual final words with an invented
      // instruction. One final utterance can cause at most one task/control action.
      consumedTranscript = spokenKey;
      let result: AgentTaskView;
      const priorTaskId = taskId, priorBinding = bindingChange;
      const requestId = 'voice-' + digest(ticket.id + ':' + callId).slice(0, 56);
      if (name === 'bambook_voice_task') {
        result = await binding.submit(spokenText, requestId, task);
      } else {
        result = await binding.control(args.action as 'pause' | 'resume' | 'cancel', task!, requestId);
      }
      if (closed) return;
      if (priorTaskId !== taskId || priorBinding !== bindingChange) fail('AGENT_TASK_CHANGED', '任务已更新，请核对状态', 409);
      taskId = result.id;
      if (stopIfRestricted(result)) return;
      // Only the committed spoken answer acknowledges a question to the browser.
      // Periodic task snapshots may also contain answers written by another client.
      const answeredQuestionId = name === 'bambook_voice_task' && task?.id === result.id
        ? result.questions?.find(question => question.answeredAt
          && task.questions?.some(previous => previous.id === question.id && !previous.answeredAt))?.id
        : undefined;
      send({ type: 'task', item: result, ...(answeredQuestionId ? { answeredQuestionId } : {}) });
      return { name: result.name, state: result.state, result: result.result, question: result.questions?.find(q => !q.answer)?.question, requiresPageConfirmation: result.waitingProposalIds.length > 0, outcome_spoken: false };
    };
    try {
      provider.on('open', () => upstream(voiceSession(config, ticket.id, binding.locale)));
      provider.on('message', data => {
      if (closed) return;
      let payload: Record<string, any>;
      try { payload = JSON.parse(data.toString()); } catch { error('VOICE_PROTOCOL_ERROR', '语音响应无效，请重试'); return; }
      if (payload.type === 'session.created') { ready = true; clearTimeout(handshake); send({ type: 'ready', id: ticket.id, inputSampleRate: VOICE_INPUT_RATE, outputSampleRate: VOICE_OUTPUT_RATE }); return; }
      if (payload.type === 'error') { error('VOICE_PROVIDER_FAILED', '语音服务暂不可用，请稍后重试'); return; }
      if (payload.type === 'session.closed') { close(); return; }
      if (payload.type === 'conversation.item.input_audio_transcription.started') { transcript = ''; transcriptKey = ''; utterance++; userSpeaking = true; userSpeakingAt = this.now(); interrupt(); send({ type: 'speech_started' }); return; }
      if (payload.type === 'conversation.item.input_audio_transcription.delta') { send({ type: 'transcript', final: false, text: voiceText(payload) }); return; }
      if (payload.type === 'conversation.item.input_audio_transcription.completed') { userSpeaking = false; transcript = voiceText(payload); transcriptKey = digest(utterance + ':' + transcript); send({ type: 'transcript', final: true, text: transcript }); return; }
      if (payload.type === 'response.function_call_arguments.done') {
        const items = Array.isArray(payload.items) ? payload.items : payload.items ? [payload.items] : [];
        for (const item of items.slice(0, 5)) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
          const callId = item.call_id, name = item.name ?? item.function?.name;
          if (typeof callId !== 'string' || !callId || callId.length > 200 || typeof name !== 'string') continue;
          let callback = handled.get(callId);
          const duplicate = !!callback;
          if (!callback) {
            if (handled.size >= 100) { error('VOICE_CALL_LIMIT', '本次语音已达到限额，请重新连接'); return; }
            let args: unknown;
            try { const rawArgs = item.arguments ?? item.function?.arguments ?? {}; args = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs; } catch { args = null; }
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
      if (payload.type === 'response.canceled') return;
      const responseId = typeof payload.response_id === 'string' ? payload.response_id : '';
      if (responseId && blockedResponses.has(responseId)) return;
      if (payload.type === 'response.output_audio.started') { lastResponseId = responseId; suppressAudio = false; return; }
      if (payload.type === 'response.output_audio.delta') {
        const audio = payload.audio ?? payload.delta;
        if (!suppressAudio && typeof audio === 'string' && audio.length <= MAX_BUFFER && /^[A-Za-z0-9+/]*={0,2}$/.test(audio)) send({ type: 'audio', audio });
      } else if (payload.type === 'response.output_text.delta' || payload.type === 'response.output_text.done') send({ type: 'reply', final: payload.type.endsWith('.done'), text: voiceText(payload) });
      else if (payload.type === 'response.output_audio.done') send({ type: 'audio_done' });
    });
    browser.on('message', (raw, binary) => {
      if (closed) return;
      const data = Buffer.isBuffer(raw) ? raw : Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw);
      const now = this.now();
      const elapsedSec = Math.max(0, (now - frameAt) / 1000);
      frameAt = now;
      msgTokens = Math.min(VOICE_MSG_BURST, msgTokens + elapsedSec * VOICE_MSG_RATE_PER_SEC) - 1;
      byteTokens = Math.min(VOICE_BYTE_BURST, byteTokens + elapsedSec * VOICE_BYTE_RATE_PER_SEC) - data.length;
      if (!(msgTokens >= 0 && byteTokens >= 0)) { error('VOICE_RATE_LIMIT', '语音传输过快，请重新连接'); return; }
      if (!ready) return;
      if (binary) {
        if (data.length === 0 || data.length % 2 || data.length > 6400) { error('VOICE_AUDIO_INVALID', '语音格式无效'); return; }
        upstream({ type: 'input_audio_buffer.append', event_id: randomUUID(), audio: data.toString('base64') }); return;
      }
      let message: any; try { message = JSON.parse(data.toString()); } catch { error('VOICE_INPUT_INVALID', '语音请求无效'); return; }
      if (!message || typeof message !== 'object' || Array.isArray(message)) { error('VOICE_INPUT_INVALID', '语音请求无效'); return; }
      if (message.type === 'interrupt') interrupt();
      else if (message.type === 'mute' && typeof message.muted === 'boolean') upstream({ type: message.muted ? 'input_audio_mute.commit' : 'input_audio_unmute.commit', event_id: randomUUID() });
      else if (message.type === 'bind_task' && typeof message.taskId === 'string' && message.taskId.length <= 100 && !Object.keys(message).some(key => !['type', 'taskId'].includes(key))) {
        const nextTaskId = message.taskId;
        if (this.now() - bindWindowAt >= 10_000) { bindWindowAt = this.now(); bindCount = 0; }
        if (++bindCount > 10) { error('VOICE_RATE_LIMIT', '切换任务过于频繁，请稍后重试'); return; }
        if (pendingBindTaskId === nextTaskId || (pendingBindTaskId === undefined && taskId === nextTaskId)) return;
        pendingBindTaskId = nextTaskId;
        bindingChange = bindingChange.then(async () => {
          if (closed) return;
          await binding.authorize();
          const item = await binding.task(nextTaskId);
          if (closed) return;
          taskId = item.id; lastTask = '';
          if (!stopIfRestricted(item)) send({ type: 'task', item });
        }).catch(() => error('VOICE_TASK_UNAVAILABLE', '该事项无法接续，请在任务页核对')).finally(() => {
          if (pendingBindTaskId === nextTaskId) pendingBindTaskId = undefined;
        });
      }
      else if (message.type === 'ui_demo_result' && typeof message.summary === 'string' && message.summary.trim().length > 0 && message.summary.length <= 400 && (message.speak === undefined || typeof message.speak === 'boolean') && !Object.keys(message).some(key => !['type', 'summary', 'speak'].includes(key))) {
        const ts = this.now();
        if (ts - uiResultWindowAt >= 10_000) { uiResultWindowAt = ts; uiResultCount = 0; }
        if (++uiResultCount > 8) return;
        const cleanSummary = redactCredentials(message.summary.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 300);
        if (!cleanSummary) return;
        latestUiObservation = cleanSummary;
        latestUiObservationAt = ts;
        const activelySpeaking = userSpeaking && (ts - userSpeakingAt < VOICE_USER_SPEAKING_MAX_MS);
        const duplicateRecentSpeech = cleanSummary === lastSpokenUiSummary && (ts - lastSpokenUiAt < 3000);
        if (message.speak !== false && ready && !activelySpeaking && !duplicateRecentSpeech) {
          lastSpokenUiSummary = cleanSummary;
          lastSpokenUiAt = ts;
          upstream(voiceSpeak(cleanSummary, '界面操作已完成，请查看当前页面。'));
        }
      }
      else if (message.type === 'end') close();
      else error('VOICE_INPUT_INVALID', '语音请求无效');
    });
      browser.on('close', close); browser.on('error', close);
      browser.on('pong', () => { lastPongAt = this.now(); });
      provider.on('close', () => { if (!closed) error('VOICE_DISCONNECTED', '语音已断开，请重新连接；已交办任务继续执行'); });
      provider.on('error', () => error('VOICE_CONNECT_FAILED', '语音连接失败，请重试'));
      if (browser.readyState !== WebSocket.OPEN) close();
    } catch {
      close();
    }
  }
}
