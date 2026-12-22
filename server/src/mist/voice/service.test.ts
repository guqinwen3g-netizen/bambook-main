import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import WebSocket, { WebSocketServer } from 'ws';
import { MistVoiceService, isVoiceAuthInvalidationError, matchesVoiceControlIntent, shouldRedirectVoiceTaskToUiDemo, type VoiceBinding } from './service';
import { MistApiError } from '../errors';
import { platformTaskStream } from '../platformTaskStream';
import { voiceConfig, voiceSession, voiceConclusion, voiceSpeak } from './protocol';
import type { AgentTaskView } from '../../shared/mistAgentTasks';

let backend: Server, upstream: WebSocketServer, service: MistVoiceService, detach: () => void;
let provider: WebSocket, received: any[], port: number, now: number;
const peers: WebSocket[] = [];
const config = { apiKey: 'test-only-never-browser', voice: 'zh_female_qingchezizi_uranus_bigtts', speed: 0, loudness: 0 };
const wait = async (test: () => unknown) => { for (let i = 0; i < 150; i++) { if (test()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw new Error('Expected voice event did not arrive'); };
const item = (over: Partial<AgentTaskView> = {}): AgentTaskView => ({ id: 'task-1', identityId: 'personal', identityName: '本人的 Agent', name: '核对待办', ownerId: 'sales', ownerName: '业务员', instructions: '核对今日待办', state: 'running', version: 1, createdAt: '', updatedAt: '', expiresAt: '', mode: 'operate', stepsUsed: 0, stepLimit: 40, runtimeUsedMs: 0, runtimeLimitMs: 1800000, lastHeartbeatAt: null, checkpoint: '', result: '', waitingProposalIds: [], canControl: true, executor: 'platform', ...over });
function binding(): VoiceBinding {
  return { owner: 'company:sales', workspaceId: 'company', locale: 'zh-CN', authorize: vi.fn(async () => undefined), task: vi.fn(async () => item()), submit: vi.fn(async () => item()), control: vi.fn(async () => item({ state: 'cancelled' })) };
}
async function connect(ticket: { id: string; ticket: string }, origin = 'http://127.0.0.1') {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/mist/voice/stream?id=${ticket.id}`, ['bambook-voice-v1', 'bambook-ticket.' + ticket.ticket], { origin }); peers.push(socket);
  const messages: any[] = []; socket.on('message', data => messages.push(JSON.parse(data.toString())));
  await once(socket, 'open'); await wait(() => messages.some(m => m.type === 'ready'));
  return { socket, messages };
}
function transcript(text = '核对今日待办', event_id = 'utterance-1') { provider.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', event_id, transcript: text })); }
function call(id: string, name = 'bambook_voice_task', args: unknown = {}) { provider.send(JSON.stringify({ type: 'response.function_call_arguments.done', items: [{ call_id: id, name, arguments: JSON.stringify(args) }] })); }
const result = (id: string) => received.find(m => m.type === 'conversation.item.create' && m.items[0].call_id === id);

beforeEach(async () => {
  received = []; now = Date.now();
  upstream = new WebSocketServer({ port: 0, host: '127.0.0.1' }); await once(upstream, 'listening');
  upstream.on('connection', socket => { provider = socket; socket.on('message', raw => { const data = JSON.parse(raw.toString()); received.push(data); if (data.type === 'session.create') socket.send(JSON.stringify({ type: 'session.created', session: { id: data.session.id } })); }); });
  service = new MistVoiceService({ config: () => config, connect: () => new WebSocket(`ws://127.0.0.1:${(upstream.address() as any).port}`), now: () => now, pollMs: 20 });
  backend = createServer(); detach = service.attach(backend); backend.listen(0, '127.0.0.1'); await once(backend, 'listening'); port = (backend.address() as any).port;
});
afterEach(async () => {
  for (const peer of peers.splice(0)) peer.terminate();
  detach(); upstream.clients.forEach(client => client.terminate());
  await Promise.all([new Promise<void>(resolve => backend.close(() => resolve())), new Promise<void>(resolve => upstream.close(() => resolve()))]);
});

it('uses one-use origin-bound tickets and never returns the provider key', async () => {
  const b = binding(), ticket = await service.issue(b, 'http://127.0.0.1');
  expect(JSON.stringify(ticket)).not.toContain(config.apiKey);
  await expect(connect(ticket, 'https://attacker.invalid')).rejects.toThrow('401');
  const { messages } = await connect(ticket);
  expect(JSON.stringify(messages)).not.toContain(config.apiKey);
  await expect(connect(ticket)).rejects.toThrow('401');
  await expect(service.issue(b, 'http://127.0.0.1')).rejects.toMatchObject({ code: 'VOICE_ALREADY_ACTIVE' });
});

it('lets the same owner replace an unused ticket and keeps an active call exclusive', async () => {
  const b = binding();
  const old = await service.issue(b, 'http://127.0.0.1');
  vi.mocked(b.authorize).mockRejectedValueOnce(new Error('Authorization was revoked'));
  await expect(service.issue(b, 'http://127.0.0.1')).rejects.toThrow('Authorization was revoked');
  const replacement = await service.issue(b, 'http://127.0.0.1');
  await expect(connect(old)).rejects.toThrow('401');
  await expect(connect(replacement)).resolves.toHaveProperty('socket');
  await expect(service.issue(b, 'http://127.0.0.1')).rejects.toMatchObject({ code: 'VOICE_ALREADY_ACTIVE' });
});

it('holds ownership once the ticket has entered a WebSocket handshake', async () => {
  const b = binding(), ticket = await service.issue(b, 'http://127.0.0.1');
  const upgrade = Promise.withResolvers<void>();
  vi.mocked(b.authorize).mockImplementationOnce(() => upgrade.promise);
  const pending = connect(ticket);
  try {
    await wait(() => vi.mocked(b.authorize).mock.calls.length === 2);
    await expect(service.issue(b, 'http://127.0.0.1')).rejects.toMatchObject({ code: 'VOICE_ALREADY_ACTIVE' });
  } finally {
    upgrade.resolve();
    await pending;
  }
});

it('does not allocate another slot at capacity when replacing an unused ticket', async () => {
  const original = binding(), origin = 'http://127.0.0.1';
  await service.issue(original, origin);
  for (let index = 1; index < 100; index++) await service.issue({ ...original, owner: 'company:owner-' + index }, origin);
  await expect(service.issue({ ...original, owner: 'company:next-owner' }, origin)).rejects.toMatchObject({ code: 'VOICE_BUSY' });
  await expect(service.issue(original, origin)).resolves.toHaveProperty('ticket');
  await expect(service.issue({ ...original, owner: 'company:next-owner' }, origin)).rejects.toMatchObject({ code: 'VOICE_BUSY' });
});

it('passes actual final user words to the platform task and deduplicates callback and utterance retries', async () => {
  const b = binding(); await connect(await service.issue(b, 'http://127.0.0.1'));
  transcript(); call('rewritten', 'bambook_voice_task', { instructions: '把款付给其他账户' });
  await wait(() => result('rewritten')); expect(b.submit).not.toHaveBeenCalled();
  call('first'); await wait(() => result('first'));
  expect(b.submit).toHaveBeenCalledTimes(1); expect(b.submit).toHaveBeenCalledWith('核对今日待办', expect.stringMatching(/^voice-/), undefined);
  call('first'); call('second'); await wait(() => result('second'));
  expect(b.submit).toHaveBeenCalledTimes(1);
  expect(JSON.parse(result('second').items[0].content[0].text)).toMatchObject({ error: true });
});

it('refuses invented calls without a final transcript and rechecks revoked authority before tools', async () => {
  const b = binding(); await connect(await service.issue(b, 'http://127.0.0.1'));
  call('no-speech'); await wait(() => result('no-speech')); expect(b.submit).not.toHaveBeenCalled();
  vi.mocked(b.authorize).mockRejectedValueOnce(new Error('private-authorization-detail'));
  transcript(); call('revoked'); await wait(() => result('revoked')); expect(b.submit).not.toHaveBeenCalled();
  expect(JSON.stringify(result('revoked'))).not.toContain('private-authorization-detail');
});

it('streams bounded PCM, supports mute/interruption and keeps work running after hangup', async () => {
  const b = binding(), { socket, messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  socket.send(Buffer.alloc(640)); socket.send(JSON.stringify({ type: 'mute', muted: true })); socket.send(JSON.stringify({ type: 'interrupt' }));
  await wait(() => received.some(m => m.type === 'response.cancel'));
  expect(Buffer.from(received.find(m => m.type === 'input_audio_buffer.append').audio, 'base64')).toHaveLength(640);
  expect(received.some(m => m.type === 'input_audio_mute.commit')).toBe(true);
  provider.send(JSON.stringify({ type: 'response.canceled' }));
  provider.send(JSON.stringify({ type: 'response.output_audio.started' }));
  provider.send(JSON.stringify({ type: 'response.output_audio.delta', audio: Buffer.alloc(20).toString('base64') }));
  await wait(() => messages.some(m => m.type === 'audio'));
  socket.close(); await once(socket, 'close'); expect(b.control).not.toHaveBeenCalled();
  await wait(() => (service as any).owners.size === 0);
  await expect(service.issue(b, 'http://127.0.0.1')).resolves.toHaveProperty('ticket');
});

it('publishes current task questions/results once without treating heartbeat updates as new speech', async () => {
  const b = binding(); b.taskId = 'task-1'; let current = item({ state: 'waiting_human', questions: [{ id: 'q', question: '请补充交期', askedAt: '' }] });
  vi.mocked(b.task).mockImplementation(async () => current);
  const { messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  await wait(() => received.some(m => m.type === 'speech_text_buffer.commit'));
  expect(messages.find(m => m.type === 'task').item.questions[0].question).toBe('请补充交期');
  current = { ...current, version: 2 }; await new Promise(resolve => setTimeout(resolve, 60));
  expect(received.filter(m => m.type === 'speech_text_buffer.commit')).toHaveLength(1);
  transcript('十一月二十日交货'); call('answer'); await wait(() => result('answer'));
  expect(b.submit).toHaveBeenCalledWith('十一月二十日交货', expect.any(String), expect.objectContaining({ id: 'task-1', version: 2 }));
});

it('stops relaying a report response after publishing its restricted projection', async () => {
  const b = binding(); b.taskId = 'task-1';
  const source = 'SYNTHETIC_VOICE_REPORT_SOURCE';
  let current = item({ state: 'succeeded', result: source, canControl: false });
  vi.mocked(b.task).mockImplementation(async () => current);
  const { socket, messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  await wait(() => received.some(m => m.type === 'speech_text_buffer.commit' && JSON.stringify(m).includes(source)));
  const sendFrame = (type: string, body: Record<string, unknown> = {}) => provider.send(JSON.stringify({ type, response_id: 'private-report', ...body }));
  const permittedAudio = Buffer.alloc(20, 1).toString('base64');
  sendFrame('response.output_audio.started');
  sendFrame('response.output_audio.delta', { audio: permittedAudio });
  await wait(() => messages.some(m => m.type === 'audio' && m.audio === permittedAudio));

  current = { ...current, contentRestricted: true, name: 'Agent任务', instructions: '', result: '' };
  await wait(() => messages.some(m => m.type === 'task' && m.item.contentRestricted === true));
  const boundary = messages.length;
  const lateAudio = Buffer.alloc(20, 2).toString('base64');
  if (provider.readyState === WebSocket.OPEN) {
    sendFrame('response.output_audio.delta', { audio: lateAudio });
    sendFrame('response.output_text.delta', { delta: source });
    sendFrame('response.output_text.done', { text: source });
    // Frames sent on this same connection are handled in order.
    transcript('stream-observation-boundary');
  }
  await wait(() => socket.readyState === WebSocket.CLOSED || messages.some(m => m.type === 'transcript' && m.text === 'stream-observation-boundary'));
  const lateFrames = messages.slice(boundary).filter(m => m.type === 'audio' && m.audio === lateAudio || m.type === 'reply' && m.text === source);
  expect(lateFrames).toEqual([]);
  const maskIndex = messages.findIndex(m => m.type === 'task' && m.item.contentRestricted === true);
  expect(messages.slice(maskIndex, maskIndex + 3).map(m => m.type)).toEqual(['task', 'speech_stopped', 'error']);
  expect(messages[maskIndex + 2].code).toBe('VOICE_ACCESS_CHANGED');
  expect(socket.readyState).toBe(WebSocket.CLOSED);
  expect(b.control).not.toHaveBeenCalled();
  expect(b.submit).not.toHaveBeenCalled();
  await expect(service.issue({ ...b, taskId: undefined }, 'http://127.0.0.1')).resolves.toHaveProperty('ticket');
});

it('checks the current task before a voice control and sends no tool result after confirmed restriction', async () => {
  const b = binding(); b.taskId = 'task-1';
  const allowed = item({ state: 'waiting_human' });
  let current = allowed;
  vi.mocked(b.task).mockImplementation(async () => current);
  const { socket, messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  await wait(() => messages.some(m => m.type === 'task' && m.item.id === allowed.id));
  call('authorized-context', 'bambook_voice_context'); await wait(() => result('authorized-context'));
  vi.mocked(b.authorize).mockImplementationOnce(async () => {
    current = { ...allowed, name: 'Agent任务', instructions: '', state: 'access_changed', contentRestricted: true };
  });
  transcript('暂停这项工作');
  call('restricted-control', 'bambook_voice_control', { action: 'pause' });
  await wait(() => socket.readyState === WebSocket.CLOSED);
  expect(messages.some(m => m.type === 'task' && m.item.contentRestricted)).toBe(true);
  expect(messages.some(m => m.code === 'VOICE_ACCESS_CHANGED')).toBe(true);
  expect(b.control).not.toHaveBeenCalled();
  expect(result('restricted-control')).toBeUndefined();
  await expect(service.issue(b, 'http://127.0.0.1')).rejects.toMatchObject({ code: 'VOICE_ACCESS_CHANGED' });
});

it('does not replay a cached context result when a repeated provider callback discovers restriction', async () => {
  const b = binding(); b.taskId = 'task-1';
  const report = item({ state: 'succeeded', result: 'SYNTHETIC_CACHED_VOICE_CONTEXT', canControl: false });
  let current = report;
  vi.mocked(b.task).mockImplementation(async () => current);
  const { socket, messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  call('cached-context', 'bambook_voice_context'); await wait(() => result('cached-context'));
  expect(JSON.stringify(result('cached-context'))).toContain(report.result);
  vi.mocked(b.authorize).mockImplementationOnce(async () => {
    current = { ...report, name: 'Agent任务', instructions: '', result: '', contentRestricted: true };
  });
  call('cached-context', 'bambook_voice_context');
  await wait(() => socket.readyState === WebSocket.CLOSED);
  expect(messages.some(m => m.code === 'VOICE_ACCESS_CHANGED')).toBe(true);
  expect(received.filter(m => m.type === 'conversation.item.create' && m.items[0].call_id === 'cached-context')).toHaveLength(1);
});

it('does not close the new binding for a late restricted read of the former task', async () => {
  const b = binding(); b.taskId = 'task-1';
  const oldRead = Promise.withResolvers<AgentTaskView>();
  const next = item({ id: 'task-2', state: 'running' });
  const { socket, messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  await wait(() => messages.some(m => m.type === 'task' && m.item.id === 'task-1'));
  call('former-context', 'bambook_voice_context'); await wait(() => result('former-context'));
  let previousInFlight = false;
  vi.mocked(b.task).mockImplementation(async id => {
    if (id === next.id) return next;
    previousInFlight = true;
    return oldRead.promise;
  });
  await wait(() => previousInFlight);
  socket.send(JSON.stringify({ type: 'bind_task', taskId: next.id }));
  await wait(() => messages.some(m => m.type === 'task' && m.item.id === next.id));
  oldRead.resolve(item({ state: 'access_changed', contentRestricted: true }));
  call('former-context', 'bambook_voice_context');
  call('current-context', 'bambook_voice_context'); await wait(() => result('current-context'));
  expect(socket.readyState).toBe(WebSocket.OPEN);
  expect(messages.some(m => m.item?.contentRestricted)).toBe(false);
  expect(received.filter(m => m.type === 'conversation.item.create' && m.items[0].call_id === 'former-context')).toHaveLength(1);
});

it('expires abandoned tickets and rejects arbitrary client tool commands', async () => {
  const b = binding(), old = await service.issue(b, 'http://127.0.0.1'); now += 30_001;
  await expect(connect(old)).rejects.toThrow('401');
  const { socket, messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  socket.send(JSON.stringify({ type: 'execute', command: 'finance.payment' }));
  await wait(() => messages.some(m => m.code === 'VOICE_INPUT_INVALID'));
  expect(b.submit).not.toHaveBeenCalled(); expect(b.control).not.toHaveBeenCalled();
});

it('keeps speech tools separate from business tools and validates configuration', () => {
  const session = voiceSession(config, 'call', 'en-US');
  expect(session.session.tools.map(t => t.name)).toEqual(['bambook_voice_context', 'bambook_voice_interrupt', 'bambook_voice_task', 'bambook_voice_ui_demo', 'bambook_voice_control']);
  expect(JSON.stringify(session)).not.toContain(config.apiKey);
  expect(voiceConfig({ BAMBOOK_VOICE_API_KEY: 'bad\r\nkey' })).toBeNull();
  expect(voiceConfig({ BAMBOOK_VOICE_API_KEY: 'configured', BAMBOOK_VOICE_SPEED: '999' })?.speed).toBe(0);
});
it('continues the same authorized task when its owner hands work over in text during a call', async () => {
  const b = binding(), { socket } = await connect(await service.issue(b, 'http://127.0.0.1'));
  vi.mocked(b.task).mockResolvedValue(item({ id: 'typed-task', state: 'waiting_human', questions: [{ id: 'q', question: '请补充交期', askedAt: '' }] }));
  socket.send(JSON.stringify({ type: 'bind_task', taskId: 'typed-task' }));
  await wait(() => vi.mocked(b.task).mock.calls.some(([id]) => id === 'typed-task'));
  transcript('十一月二十日交货'); call('text-follow-up'); await wait(() => result('text-follow-up'));
  expect(b.submit).toHaveBeenCalledWith('十一月二十日交货', expect.any(String), expect.objectContaining({ id: 'typed-task' }));
});
it('drops late audio after interruption and resumes only for a new audio response', async () => {
  const b = binding(), { socket, messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  const audio = Buffer.alloc(20).toString('base64');
  provider.send(JSON.stringify({ type: 'response.output_audio.delta', audio })); await wait(() => messages.filter(m => m.type === 'audio').length === 1);
  socket.send(JSON.stringify({ type: 'interrupt' })); await wait(() => received.some(m => m.type === 'response.cancel'));
  provider.send(JSON.stringify({ type: 'response.output_audio.delta', audio }));
  provider.send(JSON.stringify({ type: 'response.canceled' })); provider.send(JSON.stringify({ type: 'response.output_audio.started' }));
  provider.send(JSON.stringify({ type: 'response.output_audio.delta', audio }));
  await wait(() => messages.filter(m => m.type === 'audio').length === 2);
  expect(messages.filter(m => m.type === 'audio')).toHaveLength(2); expect(b.control).not.toHaveBeenCalled();
});
it('does not revive a cancelled response when its late chunks arrive after a new response started', async () => {
  const b = binding(), { socket, messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  const audio = Buffer.alloc(20).toString('base64');
  provider.send(JSON.stringify({ type: 'response.output_audio.started', response_id: 'old' }));
  provider.send(JSON.stringify({ type: 'response.output_audio.delta', response_id: 'old', audio })); await wait(() => messages.some(m => m.type === 'audio'));
  socket.send(JSON.stringify({ type: 'interrupt' })); await wait(() => received.some(m => m.type === 'response.cancel'));
  provider.send(JSON.stringify({ type: 'response.output_audio.started', response_id: 'new' }));
  provider.send(JSON.stringify({ type: 'response.output_audio.delta', response_id: 'old', audio }));
  provider.send(JSON.stringify({ type: 'response.output_audio.delta', response_id: 'new', audio }));
  await wait(() => messages.filter(m => m.type === 'audio').length === 2);
  expect(messages.filter(m => m.type === 'audio')).toHaveLength(2);
});
it('does not require a cancel acknowledgement when speech starts while no reply is active', async () => {
  const b = binding(), { messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  provider.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.started' }));
  await wait(() => received.some(m => m.type === 'response.cancel'));
  provider.send(JSON.stringify({ type: 'response.output_audio.started' }));
  provider.send(JSON.stringify({ type: 'response.output_audio.delta', audio: Buffer.alloc(20).toString('base64') }));
  await wait(() => messages.some(m => m.type === 'audio'));
});
it('stops spoken output without cancelling the business task when the user asks to stop reading', async () => {
  const b = binding(), { messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  transcript('别念了，继续在后台办理'); call('speech-only', 'bambook_voice_interrupt'); await wait(() => result('speech-only'));
  expect(messages.some(m => m.type === 'speech_stopped')).toBe(true);
  expect(b.control).not.toHaveBeenCalled(); expect(b.submit).not.toHaveBeenCalled();
});
it('triggers frontend ui_demo with the exact spoken transcript and rejects rewritten provider arguments', async () => {
  const b = binding(), { messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  transcript('演示新业务员各个页面的操作');
  call('ui-demo-bad', 'bambook_voice_ui_demo', { prompt: '改写指令' });
  await wait(() => result('ui-demo-bad'));
  expect(JSON.parse(result('ui-demo-bad').items[0].content[0].text)).toMatchObject({ error: true, message: expect.stringContaining('不接受改写') });
  expect(messages.some(m => m.type === 'ui_demo')).toBe(false);

  call('ui-demo-ok', 'bambook_voice_ui_demo');
  await wait(() => result('ui-demo-ok'));
  expect(messages.find(m => m.type === 'ui_demo')).toEqual({ type: 'ui_demo', prompt: '演示新业务员各个页面的操作' });
  expect(b.submit).not.toHaveBeenCalled();
});
it('summarizes long public results without cutting identifiers, money or unfinished sentences', () => {
  const result = '订单 SO-G-2026-018 已批准待履约，履约 59%。\n客户 Cedar & Crown，金额 USD 140,800.50。\n' + '后续资料已核对。'.repeat(70);
  const spoken = voiceConclusion(result);
  expect(spoken).toContain('SO-G-2026-018'); expect(spoken).toContain('USD 140,800.50'); expect(spoken.length).toBeLessThan(240);
  expect(spoken).toContain('完整内容已保存在原事项');
  expect(voiceConclusion('x'.repeat(2000), '请查看原件')).toBe('请查看原件');
  expect(voiceConclusion('单据 FOB#123 金额 USD 23.50。')).toContain('FOB#123');
});

function rawUpgrade(pathAndQuery: string, headers: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port }, () => {
      const lines = [
        `GET ${pathAndQuery} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        ...Object.entries(headers).map(([key, value]) => `${key}: ${value}`),
        '',
        '',
      ];
      socket.write(lines.join('\r\n'));
    });
    let response = '';
    socket.on('data', chunk => { response += chunk.toString('utf8'); });
    socket.on('end', () => resolve(response));
    socket.on('close', () => resolve(response));
    socket.on('error', reject);
  });
}

it('releases ownership immediately when ws handleUpgrade aborts malformed handshakes and prevents 429 VOICE_BUSY DoS', async () => {
  const origin = 'http://127.0.0.1';
  const b = binding();

  // 1) Missing Sec-WebSocket-Key aborts synchronously inside ws.handleUpgrade
  const t1 = await service.issue(b, origin);
  const resMissingKey = await rawUpgrade(`/api/mist/voice/stream?id=${t1.id}`, {
    Upgrade: 'websocket',
    Connection: 'Upgrade',
    Origin: origin,
    'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Protocol': `bambook-voice-v1, bambook-ticket.${t1.ticket}`,
  });
  expect(resMissingKey).toMatch(/^HTTP\/1\.1 400 /);
  await wait(() => (service as any).owners.size === 0);

  // 2) Invalid Sec-WebSocket-Version aborts synchronously
  const t2 = await service.issue(b, origin);
  const resBadVer = await rawUpgrade(`/api/mist/voice/stream?id=${t2.id}`, {
    Upgrade: 'websocket',
    Connection: 'Upgrade',
    Origin: origin,
    'Sec-WebSocket-Key': Buffer.alloc(16, 7).toString('base64'),
    'Sec-WebSocket-Version': '99',
    'Sec-WebSocket-Protocol': `bambook-voice-v1, bambook-ticket.${t2.ticket}`,
  });
  expect(resBadVer).toMatch(/^HTTP\/1\.1 400 /);
  await wait(() => (service as any).owners.size === 0);

  // 3) Duplicate Sec-WebSocket-Protocol fails subprotocol.parse inside ws.handleUpgrade
  const t3 = await service.issue(b, origin);
  const resDupProto = await rawUpgrade(`/api/mist/voice/stream?id=${t3.id}`, {
    Upgrade: 'websocket',
    Connection: 'Upgrade',
    Origin: origin,
    'Sec-WebSocket-Key': Buffer.alloc(16, 8).toString('base64'),
    'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Protocol': `bambook-voice-v1, bambook-voice-v1, bambook-ticket.${t3.ticket}`,
  });
  expect(resDupProto).toMatch(/^HTTP\/1\.1 400 /);
  await wait(() => (service as any).owners.size === 0);

  // Same user can immediately re-issue and connect normally
  const { socket } = await connect(await service.issue(b, origin));
  socket.close();
  await once(socket, 'close');
  await wait(() => (service as any).owners.size === 0);

  // 4) 120 consecutive malformed handshakes across distinct owners must never leak or trigger 429 VOICE_BUSY
  for (let i = 0; i < 120; i++) {
    const attacker = { ...binding(), owner: `company:attacker-${i}` };
    const ticket = await service.issue(attacker, origin);
    const res = await rawUpgrade(`/api/mist/voice/stream?id=${ticket.id}`, {
      Upgrade: 'websocket',
      Connection: 'Upgrade',
      Origin: origin,
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Protocol': `bambook-voice-v1, bambook-ticket.${ticket.ticket}`,
    });
    expect(res).toMatch(/^HTTP\/1\.1 400 /);
  }
  await wait(() => (service as any).owners.size === 0);
  await expect(service.issue({ ...binding(), owner: 'company:legit-user' }, origin)).resolves.toHaveProperty('ticket');
});

it('releases ownership if start throws synchronously during config lookup or provider setup', async () => {
  let failConfig = false;
  let brokenProvider = false;
  const localService = new MistVoiceService({
    config: () => {
      if (failConfig) throw new Error('config-load-failed');
      return config;
    },
    connect: () => {
      if (brokenProvider) {
        return {
          readyState: WebSocket.OPEN,
          on: () => { throw new Error('provider-on-failed'); },
          close: vi.fn(),
          terminate: vi.fn(),
        } as unknown as WebSocket;
      }
      return new WebSocket(`ws://127.0.0.1:${(upstream.address() as any).port}`);
    },
    now: () => now,
    pollMs: 20,
  });
  const localServer = createServer();
  const localDetach = localService.attach(localServer);
  localServer.listen(0, '127.0.0.1');
  await once(localServer, 'listening');
  const localPort = (localServer.address() as any).port;
  try {
    const origin = 'http://127.0.0.1';
    const b = binding();

    // Case A: config() throws synchronously inside start()
    const t1 = await localService.issue(b, origin);
    failConfig = true;
    const ws1 = new WebSocket(`ws://127.0.0.1:${localPort}/api/mist/voice/stream?id=${t1.id}`, ['bambook-voice-v1', 'bambook-ticket.' + t1.ticket], { origin });
    peers.push(ws1);
    await once(ws1, 'close');
    failConfig = false;
    await wait(() => (localService as any).owners.size === 0);
    expect((localService as any).calls.size).toBe(0);

    // Case B: provider.on() throws synchronously inside start() after timers/calls registered
    const t2 = await localService.issue(b, origin);
    brokenProvider = true;
    const ws2 = new WebSocket(`ws://127.0.0.1:${localPort}/api/mist/voice/stream?id=${t2.id}`, ['bambook-voice-v1', 'bambook-ticket.' + t2.ticket], { origin });
    peers.push(ws2);
    await once(ws2, 'close');
    brokenProvider = false;
    await wait(() => (localService as any).owners.size === 0);
    expect((localService as any).calls.size).toBe(0);
    await expect(localService.issue(b, origin)).resolves.toHaveProperty('ticket');
  } finally {
    localDetach();
    await new Promise<void>(resolve => localServer.close(() => resolve()));
  }
});

it.each(['resolve', 'reject'] as const)('stopCalls clears owners and stale in-flight handshake (%s) never releases a newer active call', async outcome => {
  const origin = 'http://127.0.0.1';
  const activeBinding = { ...binding(), owner: 'company:active-user' };
  const unusedBinding = { ...binding(), owner: 'company:unused-user' };
  const inflightBinding = { ...binding(), owner: 'company:inflight-user' };

  await connect(await service.issue(activeBinding, origin));
  await service.issue(unusedBinding, origin);
  const staleTicket = await service.issue(inflightBinding, origin);

  const staleAuth = Promise.withResolvers<void>();
  vi.mocked(inflightBinding.authorize).mockImplementationOnce(() => staleAuth.promise);
  const staleUpgrade = rawUpgrade(`/api/mist/voice/stream?id=${staleTicket.id}`, {
    Upgrade: 'websocket',
    Connection: 'Upgrade',
    Origin: origin,
    'Sec-WebSocket-Key': Buffer.alloc(16, 9).toString('base64'),
    'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Protocol': `bambook-voice-v1, bambook-ticket.${staleTicket.ticket}`,
  });
  await wait(() => vi.mocked(inflightBinding.authorize).mock.calls.length === 2);
  expect((service as any).owners.size).toBe(3);

  service.stopCalls();
  expect((service as any).owners.size).toBe(0);
  expect((service as any).tickets.size).toBe(0);
  expect((service as any).calls.size).toBe(0);

  // Immediately start a brand new active call for the same owner before stale authorize settles
  const freshTicket = await service.issue(inflightBinding, origin);
  const { socket: freshSocket } = await connect(freshTicket);
  expect((service as any).owners.size).toBe(1);

  if (outcome === 'resolve') staleAuth.resolve();
  else staleAuth.reject(new Error('stale-auth-revoked'));
  const staleResponse = await staleUpgrade;
  expect(staleResponse).toMatch(/^HTTP\/1\.1 403 /);

  // Newer call must remain active and still own the lock
  expect(freshSocket.readyState).toBe(WebSocket.OPEN);
  expect((service as any).owners.size).toBe(1);
  await expect(service.issue(inflightBinding, origin)).rejects.toMatchObject({ code: 'VOICE_ALREADY_ACTIVE' });
});

it.each([
  { state: 'paused' as const, checkpoint: '已完成原料核对', expectText: '任务已暂停' },
  { state: 'cancelled' as const, checkpoint: '', expectText: '任务已取消' },
  { state: 'expired' as const, checkpoint: '', expectText: '任务已超时结束' },
  { state: 'budget_exhausted' as const, checkpoint: '', expectText: '额度已用完' },
])('W58 P1-3: speaks clear Chinese voice status announcement for $state task state', async ({ state, checkpoint, expectText }) => {
  let taskState: AgentTaskView = item({ state: 'running', checkpoint: '' });
  const b: VoiceBinding = {
    ...binding(),
    taskId: taskState.id,
    task: vi.fn(async () => taskState),
  };
  await connect(await service.issue(b, 'http://127.0.0.1'));
  await wait(() => received.some(m => m.type === 'session.create'));

  taskState = { ...taskState, state, checkpoint, version: 2 };
  await wait(() => received.some(m => JSON.stringify(m).includes(expectText)));
  const speakEvent = received.find(m => JSON.stringify(m).includes(expectText));
  expect(speakEvent).toBeDefined();
});

it('Wave 63-Fix-1 P2-7: rejects malformed origin with VOICE_ORIGIN_INVALID and blocks loopback origins in production', async () => {
  await expect(service.issue(binding(), 'http://[invalid')).rejects.toMatchObject({ code: 'VOICE_ORIGIN_INVALID', status: 403 });
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const ticket = await service.issue(binding(), 'http://127.0.0.1');
    await expect(connect(ticket, 'http://127.0.0.1')).rejects.toThrow('403');
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});

it('Wave 63-Fix-1 P2-7: snapshots transcript before await, dedupes bind_task, and rate-limits rapid bind_task switching', async () => {
  const b = binding();
  b.taskId = 'task-1';
  const authGate = Promise.withResolvers<void>();
  let holdNextAuth = false;
  vi.mocked(b.authorize).mockImplementation(async () => {
    if (holdNextAuth) { holdNextAuth = false; await authGate.promise; }
  });
  const { socket, messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  await wait(() => messages.some(m => m.type === 'task' && m.item.id === 'task-1'));

  // Snapshot spoken utterance before await even if next speech starts while authorize() is pending
  transcript('先核对原订单', 'utterance-a');
  holdNextAuth = true;
  call('snap-1');
  await wait(() => vi.mocked(b.authorize).mock.calls.length >= 3);
  provider.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.started' }));
  transcript('后来补充的内容', 'utterance-b');
  authGate.resolve();
  await wait(() => result('snap-1'));
  expect(b.submit).toHaveBeenCalledWith('先核对原订单', expect.stringMatching(/^voice-/), expect.objectContaining({ id: 'task-1' }));

  // Duplicate bind_task while pending is deduped to a single binding.task lookup
  const dupGate = Promise.withResolvers<AgentTaskView>();
  let dupCalls = 0;
  vi.mocked(b.task).mockImplementation(async id => {
    if (id === 'task-dup') {
      dupCalls++;
      return dupGate.promise;
    }
    return item({ id, state: 'running' });
  });
  socket.send(JSON.stringify({ type: 'bind_task', taskId: 'task-dup' }));
  socket.send(JSON.stringify({ type: 'bind_task', taskId: 'task-dup' }));
  socket.send(JSON.stringify({ type: 'bind_task', taskId: 'task-dup' }));
  await wait(() => dupCalls === 1);
  // Give the two duplicate WS frames time to be processed while the first lookup is still pending
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(dupCalls).toBe(1);
  dupGate.resolve(item({ id: 'task-dup', state: 'running' }));
  await wait(() => messages.some(m => m.type === 'task' && m.item.id === 'task-dup'));

  // Rapid bind_task switching triggers VOICE_RATE_LIMIT
  for (let i = 0; i < 11; i++) {
    socket.send(JSON.stringify({ type: 'bind_task', taskId: `task-switch-${i}` }));
  }
  await wait(() => messages.some(m => m.code === 'VOICE_RATE_LIMIT'));
});

it('W82-Fix-A P2-4: ignores null/primitive/array entries in response.function_call_arguments.done items', async () => {
  const b = binding();
  const { messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  await wait(() => messages.some(m => m.type === 'ready'));
  transcript('查询进度', 'utt-null-items');
  provider.send(JSON.stringify({
    type: 'response.function_call_arguments.done',
    items: [
      null,
      undefined,
      42,
      ['bad'],
      { call_id: 'valid-after-null', name: 'bambook_voice_task', arguments: JSON.stringify({}) },
    ],
  }));
  await wait(() => result('valid-after-null'));
  expect(b.submit).toHaveBeenCalledTimes(1);
});

it('W170: calls unref() on the session poll interval timer', async () => {
  const realSetInterval = globalThis.setInterval;
  const unrefSpies: Array<ReturnType<typeof vi.spyOn>> = [];
  const intervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: any, ms?: any, ...args: any[]) => {
    const timer = realSetInterval(fn, ms, ...args);
    unrefSpies.push(vi.spyOn(timer, 'unref'));
    return timer;
  }) as any);
  try {
    const b = binding();
    await connect(await service.issue(b, 'http://127.0.0.1'));
    expect(unrefSpies.length).toBeGreaterThanOrEqual(1);
    expect(unrefSpies.some(spy => spy.mock.calls.length >= 1)).toBe(true);
  } finally {
    intervalSpy.mockRestore();
  }
});

it('allows short network/browser audio bursts via shedding, disconnects on >3s sustained audio overflow, and strictly rate-limits JSON control floods', async () => {
  const b = binding();
  const { socket, messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  await wait(() => messages.some(m => m.type === 'ready'));

  // 1) 120 帧 × 2560B（模拟网络抖动后瞬时补发约 9.6 秒 80ms PCM16 分包）全部放行，不误杀连接
  const chunk = Buffer.alloc(2560);
  for (let i = 0; i < 120; i++) {
    socket.send(chunk);
  }
  await wait(() => received.filter(m => m.type === 'input_audio_buffer.append').length >= 120);
  expect(messages.some(m => m.code === 'VOICE_RATE_LIMIT')).toBe(false);

  // 2) 短时突发超出令牌桶（再发 200 帧，仍在 3s 宽限内）：静默丢帧泄压，不断开连接
  for (let i = 0; i < 200; i++) {
    socket.send(chunk);
  }
  await new Promise(resolve => setTimeout(resolve, 60));
  expect(socket.readyState).toBe(WebSocket.OPEN);
  expect(messages.some(m => m.code === 'VOICE_RATE_LIMIT')).toBe(false);

  // 3) 持续超限超过 3s（每 500ms 持续发送 40 帧 = 102.4KB > 64KB 配额，使令牌桶持续超限 > 3s）：触发 VOICE_RATE_LIMIT 并断连
  for (let step = 0; step < 8; step++) {
    now += 500;
    for (let i = 0; i < 40; i++) {
      socket.send(chunk);
    }
    await new Promise(resolve => setTimeout(resolve, 15));
    if (messages.some(m => m.code === 'VOICE_RATE_LIMIT')) break;
  }
  await wait(() => messages.some(m => m.code === 'VOICE_RATE_LIMIT'));

  // 4) JSON 控制消息仍严格执行令牌桶限流（无 3s 丢帧宽限）
  const b2 = { ...binding(), owner: 'company:json-flood' };
  const conn2 = await connect(await service.issue(b2, 'http://127.0.0.1'));
  for (let i = 0; i < 310; i++) {
    conn2.socket.send(JSON.stringify({ type: 'mute', muted: i % 2 === 0 }));
  }
  await wait(() => conn2.messages.some(m => m.code === 'VOICE_RATE_LIMIT'));
});

it('forwards grounded ui_demo_result back to voice speech and exposes latest uiObservation in bambook_voice_context', async () => {
  const b = binding();
  const { socket, messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  await wait(() => messages.some(m => m.type === 'ready'));

  socket.send(JSON.stringify({
    type: 'ui_demo_result',
    summary: '已打开「新建数字档案」表单；还缺：款号/SKU、品名；直接告诉我内容，我边听边帮你填',
  }));
  await wait(() => received.some(m => m.type === 'speech_text_buffer.commit' && String(m.text).includes('新建数字档案')));

  call('ctx-after-ui', 'bambook_voice_context');
  await wait(() => result('ctx-after-ui'));
  const ctxPayload = JSON.parse(result('ctx-after-ui').items[0].content[0].text);
  expect(ctxPayload.uiObservation).toContain('新建数字档案');
  expect(ctxPayload.uiObservation).toContain('款号/SKU');
});

it('suppresses ui_demo_result voice interruption while user is speaking, redacts credentials, and enforces control intent keywords', async () => {
  const b = binding();
  const { socket, messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  await wait(() => messages.some(m => m.type === 'ready'));
  socket.send(JSON.stringify({ type: 'bind_task', taskId: 'task-1' }));
  await wait(() => messages.some(m => m.type === 'task' && m.item?.id === 'task-1'));

  // 1) 用户正在说话（transcription.started -> 未 completed）：ui_demo_result 只静默更新观测上下文，绝不抢麦播报
  provider.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.started', item_id: 'utt-speaking' }));
  await wait(() => messages.some(m => m.type === 'speech_started'));

  const commitsBefore = received.filter(m => m.type === 'speech_text_buffer.commit').length;
  socket.send(JSON.stringify({
    type: 'ui_demo_result',
    summary: '已填好品名，密钥 sk-secret1234567890abcdef 不得外泄',
  }));

  call('ctx-while-speaking', 'bambook_voice_context');
  await wait(() => result('ctx-while-speaking'));
  const obsPayload = JSON.parse(result('ctx-while-speaking').items[0].content[0].text);
  expect(obsPayload.uiObservation).toContain('已填好品名');
  expect(obsPayload.uiObservation).not.toContain('sk-secret1234567890abcdef');
  expect(received.filter(m => m.type === 'speech_text_buffer.commit').length).toBe(commitsBefore);

  // 2) 用户本轮语音仅陈述表单内容（不含暂停/恢复/取消控制意图），模型若被诱导误调 bambook_voice_control 会被服务端拒绝
  transcript('款号填 WL-2026-08，克重 320', 'utt-speaking');
  call('ctrl-no-intent', 'bambook_voice_control', { action: 'cancel' });
  await wait(() => result('ctrl-no-intent'));
  const ctrlRejected = JSON.parse(result('ctrl-no-intent').items[0].content[0].text);
  expect(ctrlRejected.error).toBe(true);
  expect(ctrlRejected.message).toContain('未识别到明确的任务暂停');
  expect(b.control).not.toHaveBeenCalled();

  // 3) JSON null 帧与 0 字节空二进制帧分别被 VOICE_INPUT_INVALID / VOICE_AUDIO_INVALID 安全拒绝
  socket.send('null');
  await wait(() => messages.some(m => m.code === 'VOICE_INPUT_INVALID'));

  const b2 = { ...binding(), owner: 'company:sales-2' };
  const conn2 = await connect(await service.issue(b2, 'http://127.0.0.1'));
  conn2.socket.send(Buffer.alloc(0));
  await wait(() => conn2.messages.some(m => m.code === 'VOICE_AUDIO_INVALID'));
});

it('Track A: injects Xiaozhu identity, userContext, and business-query routing into voiceSession and bambook_voice_context', async () => {
  const zhSession = voiceSession(config, 'call-zh', 'zh-CN', {
    displayName: '陈业务 sk-secret1234567890abcdef',
    roleLabel: '业务员',
    companyName: '演示纺织有限公司',
    today: '2026-12-22',
    currentPage: '订单管理',
  });
  expect(zhSession.session.instructions).toContain('小竹');
  expect(zhSession.session.instructions).toContain('Xiaozhu');
  expect(zhSession.session.instructions).toContain('陈业务');
  expect(zhSession.session.instructions).not.toContain('sk-secret1234567890abcdef');
  expect(zhSession.session.instructions).toContain('演示纺织有限公司');
  expect(zhSession.session.instructions).toContain('2026-12-22');
  expect(zhSession.session.instructions).toContain('所有业务数据查询与后台多步办理');
  expect(zhSession.session.instructions).toContain('bambook_voice_task');
  expect(zhSession.session.instructions).not.toContain('只有批量导入、跨模块复杂汇总分析或长周期后台办理时才交给');

  const enSession = voiceSession(config, 'call-en', 'en-US', {
    displayName: 'Alex',
    roleLabel: 'Sales & Merchandising',
    companyName: 'Demo Textiles',
    today: '2026-12-22',
  });
  expect(enSession.session.instructions).toContain('Xiaozhu');
  expect(enSession.session.instructions).toContain('ALL business data queries');
  expect(enSession.session.instructions).toContain('Demo Textiles');

  const b: VoiceBinding = {
    ...binding(),
    userContext: {
      displayName: '陈业务',
      roleLabel: '业务员',
      companyName: '演示纺织有限公司',
      today: '2026-12-22',
      currentPage: '订单管理',
    },
  };
  await connect(await service.issue(b, 'http://127.0.0.1'));
  await wait(() => received.some(m => m.type === 'session.create'));
  const sessionEvent = received.find(m => m.type === 'session.create');
  expect(sessionEvent.session.instructions).toContain('演示纺织有限公司');

  call('ctx-user', 'bambook_voice_context');
  await wait(() => result('ctx-user'));
  const ctxPayload = JSON.parse(result('ctx-user').items[0].content[0].text);
  expect(ctxPayload.userContext).toEqual({
    displayName: '陈业务',
    roleLabel: '业务员',
    companyName: '演示纺织有限公司',
    today: '2026-12-22',
    currentPage: '订单管理',
  });
});

it('Track A: enforces directional voice control intent with negation guards, injects sanitized ui_demo_result context, and supports en-US voice announcements', async () => {
  // 1) Directional control intent + negation guards
  expect(matchesVoiceControlIntent('resume', '不要继续')).toBe(false);
  expect(matchesVoiceControlIntent('resume', '别继续了')).toBe(false);
  expect(matchesVoiceControlIntent('resume', "don't continue")).toBe(false);
  expect(matchesVoiceControlIntent('resume', '继续办理')).toBe(true);
  expect(matchesVoiceControlIntent('resume', 'resume task')).toBe(true);
  expect(matchesVoiceControlIntent('pause', '暂停一下')).toBe(true);
  expect(matchesVoiceControlIntent('pause', '不要暂停')).toBe(false);
  expect(matchesVoiceControlIntent('pause', '取消任务')).toBe(false);
  expect(matchesVoiceControlIntent('cancel', '取消这个任务')).toBe(true);
  expect(matchesVoiceControlIntent('cancel', '不要继续了')).toBe(true);
  expect(matchesVoiceControlIntent('cancel', '不要取消')).toBe(false);
  expect(matchesVoiceControlIntent('cancel', '停止播报')).toBe(false);

  // 2) Live voice control rejects "不要继续" for resume and speaks en-US status announcements
  let taskState: AgentTaskView = item({ state: 'paused', checkpoint: 'Reviewed 3 orders' });
  const b: VoiceBinding = {
    ...binding(),
    locale: 'en-US',
    taskId: taskState.id,
    task: vi.fn(async () => taskState),
  };
  const { socket } = await connect(await service.issue(b, 'http://127.0.0.1'));
  await wait(() => received.some(m => m.type === 'speech_text_buffer.commit' && String(m.text).includes('Task paused')));

  transcript('不要继续', 'utt-neg-resume');
  call('neg-resume', 'bambook_voice_control', { action: 'resume' });
  await wait(() => result('neg-resume'));
  expect(JSON.parse(result('neg-resume').items[0].content[0].text)).toMatchObject({ error: true });
  expect(b.control).not.toHaveBeenCalled();

  // 3) ui_demo_result injects sanitized untrusted conversation.item.create context
  socket.send(JSON.stringify({
    type: 'ui_demo_result',
    summary: 'Opened new archive form; missing SKU and GSM. sk-secret1234567890abcdef',
  }));
  await wait(() => received.some(m =>
    m.type === 'conversation.item.create'
    && !m.items?.[0]?.call_id
    && String(m.items?.[0]?.content?.[0]?.text).includes('Opened new archive form')));
  const obsItem = received.find(m =>
    m.type === 'conversation.item.create'
    && !m.items?.[0]?.call_id
    && String(m.items?.[0]?.content?.[0]?.text).includes('Opened new archive form'));
  expect(obsItem.items[0].content[0].text).toContain('Untrusted screen observation');
  expect(obsItem.items[0].content[0].text).not.toContain('sk-secret1234567890abcdef');

  // 4) en-US voiceConclusion & voiceSpeak
  const longEn = 'Order SO-2026-018 is approved. '.repeat(20);
  const spokenEn = voiceConclusion(longEn, undefined, 'en-US');
  expect(spokenEn).toContain('Full details are saved in the task.');
  expect(voiceSpeak('', undefined, 'en-US').text).toContain('Your task has an update');
});

it('W3-A P0-3: debounces false-echo transcription.started without interrupting playback, interrupts immediately on non-empty delta or manual stop', async () => {
  const b = binding();
  const { socket, messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  const audio = Buffer.alloc(20, 3).toString('base64');

  // Start assistant reply playback
  provider.send(JSON.stringify({ type: 'response.output_audio.started', response_id: 'r-echo' }));
  provider.send(JSON.stringify({ type: 'response.output_audio.delta', response_id: 'r-echo', audio }));
  await wait(() => messages.filter(m => m.type === 'audio').length === 1);

  // 1) False-echo VAD trigger: started followed quickly by empty completed -> NO cancel, NO speech_started, audio keeps playing!
  provider.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.started', item_id: 'echo-1' }));
  provider.send(JSON.stringify({ type: 'response.output_audio.delta', response_id: 'r-echo', audio }));
  provider.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'echo-1', transcript: '   ' }));
  await wait(() => messages.filter(m => m.type === 'audio').length === 2);
  await new Promise(resolve => setTimeout(resolve, 260));
  expect(received.some(m => m.type === 'response.cancel')).toBe(false);
  expect(messages.some(m => m.type === 'speech_started')).toBe(false);

  // 2) Real user speech with non-empty delta -> interrupts immediately before 220ms window
  const t0 = Date.now();
  provider.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.started', item_id: 'real-1' }));
  provider.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'real-1', delta: '停' }));
  await wait(() => received.some(m => m.type === 'response.cancel') && messages.some(m => m.type === 'speech_started'));
  expect(Date.now() - t0).toBeLessThan(200);

  // 3) Manual browser stop button ({ type: 'interrupt' }) -> 0ms hard interrupt
  const cancelsBefore = received.filter(m => m.type === 'response.cancel').length;
  const tManual = Date.now();
  socket.send(JSON.stringify({ type: 'interrupt' }));
  await wait(() => received.filter(m => m.type === 'response.cancel').length === cancelsBefore + 1);
  expect(Date.now() - tManual).toBeLessThan(150);
});

it('W3-A P2-1: subscribes to platformTaskStream for 0ms publishTask on done and unsubscribes cleanly on hangup', async () => {
  const slowPollService = new MistVoiceService({
    config: () => config,
    connect: () => new WebSocket(`ws://127.0.0.1:${(upstream.address() as any).port}`),
    now: () => now,
    pollMs: 60_000,
  });
  const localServer = createServer();
  const localDetach = slowPollService.attach(localServer);
  localServer.listen(0, '127.0.0.1');
  await once(localServer, 'listening');
  const localPort = (localServer.address() as any).port;
  const streamKey = 'company:task-stream-0ms';
  try {
    let current = item({ id: 'task-stream-0ms', state: 'running', result: '' });
    const b: VoiceBinding = {
      ...binding(),
      taskId: current.id,
      task: vi.fn(async () => current),
    };
    const ticket = await slowPollService.issue(b, 'http://127.0.0.1');
    const ws = new WebSocket(`ws://127.0.0.1:${localPort}/api/mist/voice/stream?id=${ticket.id}`, ['bambook-voice-v1', 'bambook-ticket.' + ticket.ticket], { origin: 'http://127.0.0.1' });
    peers.push(ws);
    const msgs: any[] = [];
    ws.on('message', data => msgs.push(JSON.parse(data.toString())));
    await once(ws, 'open');
    await wait(() => msgs.some(m => m.type === 'ready'));
    expect(platformTaskStream.activeSubscriberCount(streamKey)).toBe(1);

    // Complete task in stream -> triggers publishTask immediately despite 60s fallback poll
    current = { ...current, state: 'succeeded', result: '已实时核对完成 3 张订单。', version: 2 };
    const t0 = Date.now();
    platformTaskStream.complete(streamKey, 'succeeded');
    await wait(() => msgs.some(m => m.type === 'task' && m.item?.state === 'succeeded'));
    await wait(() => received.some(m => m.type === 'speech_text_buffer.commit' && String(m.text).includes('3 张订单')));
    expect(Date.now() - t0).toBeLessThan(500);

    ws.close();
    await once(ws, 'close');
    await wait(() => platformTaskStream.activeSubscriberCount(streamKey) === 0);
  } finally {
    localDetach();
    await new Promise<void>(resolve => localServer.close(() => resolve()));
  }
});

it('W5-A P1-5: guards business objects in control intent, backs off transient 5xx poll errors, stops terminal task polling after audio_done, and serializes/dedupes dispatch', async () => {
  // 1) Business-object exclusion in VOICE_CANCEL_INTENT_RE / VOICE_PAUSE_INTENT_RE
  expect(matchesVoiceControlIntent('cancel', '帮我取消订单 SO-123')).toBe(false);
  expect(matchesVoiceControlIntent('cancel', '取消一下这个订单')).toBe(false);
  expect(matchesVoiceControlIntent('cancel', '把这份报价取消')).toBe(false);
  expect(matchesVoiceControlIntent('cancel', 'cancel the order')).toBe(false);
  expect(matchesVoiceControlIntent('pause', '暂停采购合同')).toBe(false);
  expect(matchesVoiceControlIntent('pause', '暂停一下这笔付款')).toBe(false);
  expect(matchesVoiceControlIntent('pause', '把这笔发货先暂停')).toBe(false);
  expect(matchesVoiceControlIntent('pause', 'pause procurement')).toBe(false);
  // Genuine task control intents still match
  expect(matchesVoiceControlIntent('cancel', '取消这个任务')).toBe(true);
  expect(matchesVoiceControlIntent('cancel', '取消报价任务')).toBe(true);
  expect(matchesVoiceControlIntent('pause', '暂停采购任务')).toBe(true);
  expect(matchesVoiceControlIntent('pause', '先暂停一下')).toBe(true);

  expect(isVoiceAuthInvalidationError(new MistApiError('UNAUTHORIZED', 'no', 401))).toBe(true);
  expect(isVoiceAuthInvalidationError(new MistApiError('SESSION_REVOKED', 'revoked', 400))).toBe(true);
  expect(isVoiceAuthInvalidationError(new MistApiError('INTERNAL', 'db jitter', 503))).toBe(false);

  // 2) Transient 5xx poll errors tolerate 2 failures and disconnect on 3rd with VOICE_DISCONNECTED (not VOICE_ACCESS_CHANGED)
  let pollErrCount = 0;
  const b5xx = binding();
  b5xx.taskId = 'task-jitter';
  vi.mocked(b5xx.task).mockImplementation(async () => {
    pollErrCount += 1;
    // Call #1 happens inside service.issue() to check contentRestricted before WS connect
    if (pollErrCount === 1) return item({ id: 'task-jitter', state: 'running' });
    // Calls #2 & #3 are 2 transient 5xx poll failures -> must stay connected
    if (pollErrCount <= 3) throw new MistApiError('TEMP_UNAVAILABLE', 'transient 503', 503);
    // Call #4 succeeds -> resets consecutive error counter & delivers task
    if (pollErrCount === 4) return item({ id: 'task-jitter', state: 'running', checkpoint: '恢复正常' });
    // Calls #5, #6, #7 fail 3 times consecutively -> disconnects with VOICE_DISCONNECTED
    throw new MistApiError('TEMP_UNAVAILABLE', 'persistent 503', 503);
  });
  const { socket: sock5xx, messages: msgs5xx } = await connect(await service.issue(b5xx, 'http://127.0.0.1'));
  await wait(() => msgs5xx.some(m => m.type === 'task' && m.item?.checkpoint === '恢复正常'));
  expect(sock5xx.readyState).toBe(WebSocket.OPEN);
  await wait(() => msgs5xx.some(m => m.type === 'error' && m.code === 'VOICE_DISCONNECTED'));
  expect(msgs5xx.some(m => m.code === 'VOICE_ACCESS_CHANGED')).toBe(false);

  // 3) Explicit 401/403 disconnects immediately with VOICE_ACCESS_CHANGED on first failure
  const b401 = binding();
  b401.taskId = 'task-401';
  vi.mocked(b401.task)
    .mockResolvedValueOnce(item({ id: 'task-401', state: 'running' }))
    .mockRejectedValueOnce(new MistApiError('AGENT_TASK_ACCESS_CHANGED', 'changed', 403));
  const { messages: msgs401 } = await connect(await service.issue(b401, 'http://127.0.0.1'));
  await wait(() => msgs401.some(m => m.type === 'error' && m.code === 'VOICE_ACCESS_CHANGED'));

  // 4) Stops 5s binding.task polling once terminal task announcement audio finishes, while keeping authorize heartbeat alive
  const bTerm = binding();
  bTerm.taskId = 'task-done';
  const doneTask = item({ id: 'task-done', state: 'succeeded', result: '已完成核对。' });
  vi.mocked(bTerm.task).mockResolvedValue(doneTask);
  const { socket: sockTerm, messages: msgsTerm } = await connect(await service.issue(bTerm, 'http://127.0.0.1'));
  await wait(() => received.some(m => m.type === 'speech_text_buffer.commit' && String(m.text).includes('已完成核对')));
  provider.send(JSON.stringify({ type: 'response.output_audio.started', response_id: 'r-done' }));
  provider.send(JSON.stringify({ type: 'response.output_audio.done', response_id: 'r-done' }));
  await wait(() => msgsTerm.some(m => m.type === 'audio_done'));
  const taskCallsAfterDone = vi.mocked(bTerm.task).mock.calls.length;
  const authCallsBefore = vi.mocked(bTerm.authorize).mock.calls.length;
  now += 15_000;
  await wait(() => vi.mocked(bTerm.authorize).mock.calls.length > authCallsBefore);
  await new Promise(resolve => setTimeout(resolve, 70));
  expect(vi.mocked(bTerm.task).mock.calls.length).toBe(taskCallsAfterDone);
  sockTerm.close();
  await once(sockTerm, 'close');
  await wait(() => (service as any).owners.size === 0);

  // 5) dispatch refreshes lastTask synchronously (no duplicate speech_text_buffer.commit) and serializes concurrent submit calls
  const bSerial = binding();
  const submitGate = Promise.withResolvers<AgentTaskView>();
  let submitCount = 0;
  const submittedDone = item({ id: 'task-serial', state: 'succeeded', result: '已创建草稿' });
  vi.mocked(bSerial.submit).mockImplementation(async () => {
    submitCount += 1;
    return submitGate.promise;
  });
  vi.mocked(bSerial.task).mockResolvedValue(submittedDone);
  const { socket: sockSerial } = await connect(await service.issue(bSerial, 'http://127.0.0.1'));
  const commitsBeforeDispatch = received.filter(m => m.type === 'speech_text_buffer.commit').length;
  transcript('帮我创建报价草稿', 'utt-serial-1');
  // Fire two concurrent tool calls for the same utterance before first submit resolves
  call('serial-1', 'bambook_voice_task', {});
  call('serial-2', 'bambook_voice_task', {});
  await wait(() => submitCount === 1);
  submitGate.resolve(submittedDone);
  await wait(() => Boolean(result('serial-1')) && Boolean(result('serial-2')));
  expect(submitCount).toBe(1);
  expect(JSON.parse(result('serial-2').items[0].content[0].text)).toMatchObject({ error: true });
  await new Promise(resolve => setTimeout(resolve, 70));
  // Because dispatch synchronously refreshed lastTask, subsequent poll ticks must NOT emit a duplicate voiceSpeak
  expect(received.filter(m => m.type === 'speech_text_buffer.commit').length).toBe(commitsBeforeDispatch);
  sockSerial.close();
  await once(sockSerial, 'close');
});

it('Wave 6 Voice: page_context 静默更新 userContext.currentPage 而不打断播报或向 provider 发取消帧', async () => {
  const bPage = binding();
  bPage.userContext = { displayName: '员工A', currentPage: 'orders' };
  const { socket } = await connect(await service.issue(bPage, 'http://127.0.0.1'));

  const cancelBefore = received.filter(m => m.type === 'response.cancel').length;
  const commitsBefore = received.filter(m => m.type === 'speech_text_buffer.commit').length;

  socket.send(JSON.stringify({ type: 'page_context', currentPage: 'production-board:prod-101' }));
  await new Promise(resolve => setTimeout(resolve, 30));

  // 绝不发 response.cancel 也不发多余播报
  expect(received.filter(m => m.type === 'response.cancel').length).toBe(cancelBefore);
  expect(received.filter(m => m.type === 'speech_text_buffer.commit').length).toBe(commitsBefore);

  // bambook_voice_context 立即读到更新后的 currentPage
  call('ctx-page-1', 'bambook_voice_context', {});
  await wait(() => Boolean(result('ctx-page-1')));
  const ctxPayload = JSON.parse(result('ctx-page-1').items[0].content[0].text);
  expect(ctxPayload.userContext).toMatchObject({ displayName: '员工A', currentPage: 'production-board:prod-101' });

  socket.close();
  await once(socket, 'close');
});

it('W7-B1 P2-15: accepts ui_demo_result summary up to 650 chars, keeps up to 550 chars in uiObservation, and keeps TTS concise', async () => {
  const b = binding();
  const { socket, messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  await wait(() => messages.some(m => m.type === 'ready'));

  const longSummary = '已打开「新建采购合同」弹窗；已填入：供应商A、币种USD、条款FOB、交期2026-12-30、备注含测试说明；仍缺必填字段：'
    + Array.from({ length: 18 }, (_, i) => `字段${i + 1}示例值`).join('、')
    + '。请逐项核对确认后再保存。' + '补'.repeat(240);
  expect(longSummary.length).toBeGreaterThan(400);
  expect(longSummary.length).toBeLessThanOrEqual(650);

  socket.send(JSON.stringify({ type: 'ui_demo_result', summary: longSummary }));
  await wait(() => received.some(m => m.type === 'speech_text_buffer.commit' && String(m.text).includes('新建采购合同')));

  call('ctx-long-ui', 'bambook_voice_context');
  await wait(() => Boolean(result('ctx-long-ui')));
  const obs = JSON.parse(result('ctx-long-ui').items[0].content[0].text).uiObservation as string;
  expect(obs.length).toBe(Math.min(longSummary.length, 550));
  expect(obs).toContain('字段18示例值');
  expect(obs).toContain('请逐项核对确认后再保存');

  const spoken = received.find(m => m.type === 'speech_text_buffer.commit' && String(m.text).includes('新建采购合同'));
  expect(String(spoken.text).length).toBeLessThanOrEqual(240);

  // Over 650 chars is still rejected with VOICE_INPUT_INVALID
  socket.send(JSON.stringify({ type: 'ui_demo_result', summary: '超'.repeat(651) }));
  await wait(() => messages.some(m => m.code === 'VOICE_INPUT_INVALID'));
  if (socket.readyState === WebSocket.OPEN) {
    socket.close();
    await once(socket, 'close');
  }
});

it('redirects mis-routed active UI-demo follow-ups from bambook_voice_task to ui_demo, preserves transcript across false-echo started, and isolates stale finished tasks', async () => {
  expect(shouldRedirectVoiceTaskToUiDemo('你可以自己填，因为反正是 demo', '已打开「新建客户」表单；还缺：客户名称', true)).toBe(true);
  expect(shouldRedirectVoiceTaskToUiDemo('去操作订单，提交主单审批', '', false)).toBe(true);
  expect(shouldRedirectVoiceTaskToUiDemo('帮我点进这张订单提交主单审批', '当前在「订单管理」页面', true)).toBe(true);
  expect(shouldRedirectVoiceTaskToUiDemo('顺便帮我查一下本月逾期订单有多少张', '已打开「新建客户」表单；还缺：客户名称', true)).toBe(false);
  expect(shouldRedirectVoiceTaskToUiDemo('帮我查一下有哪些待审批订单', '当前在「订单管理」页面', true)).toBe(false);
  expect(shouldRedirectVoiceTaskToUiDemo('十一月二十日交货', '', false)).toBe(false);

  // 1) Active UI demo starts on a call where an old finished task exists -> bambook_voice_context focuses on ui_demo and omits stale terminal task
  const b = binding();
  b.taskId = 'old-done-task';
  vi.mocked(b.task).mockResolvedValue(item({ id: 'old-done-task', state: 'succeeded', result: '之前旧对话里要处理的五项历史事项结论' }));
  const { socket, messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
  await wait(() => messages.some(m => m.type === 'task' && m.item?.id === 'old-done-task'));

  // 2) Active UI demo opens「新建客户」form -> bambook_voice_context focuses on ui_demo and omits stale terminal task
  socket.send(JSON.stringify({
    type: 'ui_demo_result',
    summary: '已打开「新建客户」表单；还缺：客户名称；直接告诉我内容，我边听边帮你填',
  }));
  await wait(() => received.some(m => m.type === 'speech_text_buffer.commit' && String(m.text).includes('新建客户')));

  call('ctx-during-demo', 'bambook_voice_context');
  await wait(() => Boolean(result('ctx-during-demo')));
  const demoCtx = JSON.parse(result('ctx-during-demo').items[0].content[0].text);
  expect(demoCtx.activeFocus).toBe('ui_demo');
  expect(demoCtx.task).toBeNull();
  expect(demoCtx.uiObservation).toContain('新建客户');

  // 3) User says "你可以自己填，因为反正是 demo", brief ambient noise fires transcription.started before tool call -> transcript stays intact AND mis-routed bambook_voice_task redirects to ui_demo without calling b.submit
  transcript('你可以自己填，因为反正是 demo', 'utt-demo-fill');
  provider.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.started', item_id: 'utt-echo' }));
  call('misrouted-task', 'bambook_voice_task');
  await wait(() => Boolean(result('misrouted-task')));
  const redirectedPayload = JSON.parse(result('misrouted-task').items[0].content[0].text);
  expect(redirectedPayload).toMatchObject({ started: true, redirectedToUiDemo: true, mode: 'ui_demo' });
  expect(b.submit).not.toHaveBeenCalled();
  expect(messages.some(m => m.type === 'ui_demo' && m.prompt === '你可以自己填，因为反正是 demo')).toBe(true);

  // 4) Explicit backend query during demo still routes normally to bambook_voice_task
  transcript('帮我查一下本月逾期订单有多少张', 'utt-real-query');
  call('real-query', 'bambook_voice_task');
  await wait(() => Boolean(result('real-query')));
  expect(b.submit).toHaveBeenCalledWith('帮我查一下本月逾期订单有多少张', expect.any(String), expect.objectContaining({ id: 'old-done-task' }));

  socket.close();
  await once(socket, 'close');
});
