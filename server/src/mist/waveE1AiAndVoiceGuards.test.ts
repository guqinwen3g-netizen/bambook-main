import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import WebSocket, { WebSocketServer } from 'ws';
import { createMistState, type MistWorkspaceEnvelope } from '../shared/mistWorkspace';
import type { TokenPayload } from '../auth/service';
import type { AgentTaskView } from '../shared/mistAgentTasks';
import { buildDailyBriefFacts } from './dailyBrief';
import { detectPlatformTaskLoop } from './platformTaskWorker';
import { MistVoiceService, type VoiceBinding } from './voice/service';
import { MistApiError } from './errors';

describe('Wave E1: DailyBrief task isolation & PlatformTaskLoop hardening', () => {
  it('P1-7: excludes colleagues private supervision and exclusively assigned tasks from daily brief facts', () => {
    const state = createMistState({ id: () => 'e1-id', now: '2026-01-10T02:00:00.000Z', actorName: '管理员' }, 'empty');
    state.tasks = [
      {
        id: 'task-supervision-other',
        title: '督办：同事A逾期订单跟进',
        due: '2026-01-01',
        done: false,
        kind: 'supervision',
        assigneeIds: ['user-colleague'],
        target: { view: 'orders/detail', id: 'ord-1' },
      },
      {
        id: 'task-assigned-other',
        title: '仅指派给同事A的客户回访',
        due: '2026-01-01',
        done: false,
        kind: 'crm-follow-up',
        assigneeIds: ['user-colleague'],
        target: { view: 'customers', id: 'cust-1' },
      },
      {
        id: 'task-own',
        title: '本人负责的报价确认',
        due: '2026-01-01',
        done: false,
        kind: 'crm-follow-up',
        assigneeIds: ['user-self'],
        target: { view: 'quotations', id: 'q-1' },
      },
      {
        id: 'task-duty-role',
        title: '财务结算复核待办',
        due: '2026-01-01',
        done: false,
        kind: 'payable-review',
        assigneeIds: ['user-colleague'],
        permission: 'invoices:reconcile',
        target: { view: 'finance' },
      },
    ];
    const workspace: MistWorkspaceEnvelope = {
      id: 'ws-e1',
      name: '测试公司',
      revision: 1,
      updatedAt: '2026-01-10T02:00:00.000Z',
      state,
    };
    const salesActor: TokenPayload = {
      userId: 'user-self',
      email: 'self@example.test',
      displayName: '业务员甲',
      roles: ['sales'],
      roleIds: ['role-sales'],
      permissions: ['orders:read', 'quotations:read', 'customers:read', 'ai:chat'],
    };
    const salesFacts = buildDailyBriefFacts(workspace, salesActor, '2026-01-10', 'zh-CN');
    expect(salesFacts.counts.openTasks).toBe(1);
    expect(salesFacts.counts.overdueTasks).toBe(1);
    expect(JSON.stringify(salesFacts.facts)).toContain('本人负责的报价确认');
    expect(JSON.stringify(salesFacts.facts)).not.toContain('督办：同事A逾期订单跟进');
    expect(JSON.stringify(salesFacts.facts)).not.toContain('仅指派给同事A的客户回访');
    expect(JSON.stringify(salesFacts.facts)).not.toContain('财务结算复核待办');

    const financeActor: TokenPayload = {
      ...salesActor,
      userId: 'user-fin',
      roles: ['finance'],
      roleIds: ['role-finance'],
      permissions: ['invoices:reconcile', 'ai:chat'],
    };
    const finFacts = buildDailyBriefFacts(workspace, financeActor, '2026-01-10', 'zh-CN');
    expect(finFacts.counts.openTasks).toBe(1);
    expect(JSON.stringify(finFacts.facts)).toContain('财务结算复核待办');
    expect(JSON.stringify(finFacts.facts)).not.toContain('督办：同事A逾期订单跟进');
  });

  it('P2-1: catches checkpoint/preview interleaved read loops and varying-arg consecutive error loops', () => {
    const mkStep = (idx: number, name: string, args: Record<string, unknown>, result: unknown) => ({
      id: `s-${idx}`,
      at: new Date(1_700_000_000_000 + idx * 1000).toISOString(),
      completedAt: new Date(1_700_000_000_500 + idx * 1000).toISOString(),
      plan: { name, arguments: args },
      result,
    }) as any;

    // 1. Alternating bambook_query(X) + bambook_task(checkpoint) must NOT reset no-progress read count
    const interleaved = [
      mkStep(1, 'bambook_query', { type: 'order', query: 'SO-1' }, { items: [] }),
      mkStep(2, 'bambook_task', { action: 'checkpoint', checkpoint: 'p1' }, { ok: true }),
      mkStep(3, 'bambook_query', { type: 'order', query: 'SO-1' }, { items: [] }),
      mkStep(4, 'bambook_task', { action: 'checkpoint', checkpoint: 'p2' }, { ok: true }),
      mkStep(5, 'bambook_query', { type: 'order', query: 'SO-1' }, { items: [] }),
    ];
    expect(detectPlatformTaskLoop(interleaved)).toMatchObject({ status: 'warn', kind: 'read', count: 3 });

    const interleaved5 = [
      ...interleaved,
      mkStep(6, 'bambook_preview', { command: 'order.create', payload: {} }, { preview: true }),
      mkStep(7, 'bambook_query', { type: 'order', query: 'SO-1' }, { items: [] }),
      mkStep(8, 'bambook_task', { action: 'checkpoint', checkpoint: 'p3' }, { ok: true }),
      mkStep(9, 'bambook_query', { type: 'order', query: 'SO-1' }, { items: [] }),
    ];
    expect(detectPlatformTaskLoop(interleaved5)).toMatchObject({ status: 'break', kind: 'read', count: 5 });

    // 2. Repeated identical bambook_task(checkpoint) itself is detected
    const repeatedCheckpoints = Array.from({ length: 5 }, (_, i) =>
      mkStep(i + 1, 'bambook_task', { action: 'checkpoint', checkpoint: 'same' }, { ok: true }),
    );
    expect(detectPlatformTaskLoop(repeatedCheckpoints)).toMatchObject({ status: 'break', kind: 'read', count: 5 });

    // 3. Consecutive varying-arg errors trigger warn at 5 and break at 8
    const varyingErrors5 = Array.from({ length: 5 }, (_, i) =>
      mkStep(i + 1, 'bambook_execute', { command: 'order.create', payload: { idx: i } }, { error: true, message: `bad-${i}` }),
    );
    expect(detectPlatformTaskLoop(varyingErrors5)).toMatchObject({ status: 'warn', kind: 'error', count: 5 });

    const varyingErrors8 = Array.from({ length: 8 }, (_, i) =>
      mkStep(i + 1, 'bambook_execute', { command: 'order.create', payload: { idx: i } }, { error: true, message: `bad-${i}` }),
    );
    expect(detectPlatformTaskLoop(varyingErrors8)).toMatchObject({ status: 'break', kind: 'error', count: 8 });
  });
});

describe('Wave E1: Voice service P1-3, P1-5 & P2-3 guards', () => {
  let backend: Server, upstream: WebSocketServer, service: MistVoiceService, detach: () => void;
  let provider: WebSocket, received: any[], port: number, now: number;
  const peers: WebSocket[] = [];
  const config = { apiKey: 'test-only-never-browser', voice: 'zh_female_qingchezizi_uranus_bigtts', speed: 0, loudness: 0 };
  const wait = async (test: () => unknown) => {
    for (let i = 0; i < 150; i++) {
      if (test()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error('Expected voice event did not arrive');
  };
  const item = (over: Partial<AgentTaskView> = {}): AgentTaskView => ({
    id: 'task-1', identityId: 'personal', identityName: '本人的 Agent', name: '核对待办',
    ownerId: 'sales', ownerName: '业务员', instructions: '核对今日待办', state: 'running',
    version: 1, createdAt: '', updatedAt: '', expiresAt: '', mode: 'operate',
    stepsUsed: 0, stepLimit: 40, runtimeUsedMs: 0, runtimeLimitMs: 1800000,
    lastHeartbeatAt: null, checkpoint: '', result: '', waitingProposalIds: [],
    canControl: true, executor: 'platform', ...over,
  });
  function mkBinding(): VoiceBinding {
    return {
      owner: 'company:sales',
      workspaceId: 'company',
      locale: 'zh-CN',
      userContext: { displayName: '员工甲', currentPage: 'customers:c-1' },
      authorize: vi.fn(async () => undefined),
      task: vi.fn(async () => item()),
      submit: vi.fn(async () => item()),
      control: vi.fn(async () => item({ state: 'cancelled' })),
    };
  }
  async function connect(ticket: { id: string; ticket: string }) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/mist/voice/stream?id=${ticket.id}`, ['bambook-voice-v1', 'bambook-ticket.' + ticket.ticket], { origin: 'http://127.0.0.1' });
    peers.push(socket);
    const messages: any[] = [];
    socket.on('message', data => messages.push(JSON.parse(data.toString())));
    await once(socket, 'open');
    await wait(() => messages.some(m => m.type === 'ready'));
    return { socket, messages };
  }

  beforeEach(async () => {
    received = [];
    now = 1_700_000_000_000;
    upstream = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await once(upstream, 'listening');
    upstream.on('connection', socket => {
      provider = socket;
      socket.on('message', raw => {
        const data = JSON.parse(raw.toString());
        received.push(data);
        if (data.type === 'session.create') {
          socket.send(JSON.stringify({ type: 'session.created', session: { id: data.session.id } }));
        }
      });
    });
    service = new MistVoiceService({
      config: () => config,
      connect: () => new WebSocket(`ws://127.0.0.1:${(upstream.address() as any).port}`),
      now: () => now,
      pollMs: 60_000,
    });
    backend = createServer();
    detach = service.attach(backend);
    backend.listen(0, '127.0.0.1');
    await once(backend, 'listening');
    port = (backend.address() as any).port;
  });

  afterEach(async () => {
    for (const peer of peers.splice(0)) peer.terminate();
    detach();
    upstream.clients.forEach(client => client.terminate());
    await Promise.all([
      new Promise<void>(resolve => backend.close(() => resolve())),
      new Promise<void>(resolve => upstream.close(() => resolve())),
    ]);
  });

  it('P1-3: immediately disconnects browser and provider when first tool call hits auth invalidation (never sends tool result)', async () => {
    const b = mkBinding();
    const { socket, messages } = await connect(await service.issue(b, 'http://127.0.0.1'));
    vi.mocked(b.authorize).mockRejectedValue(new MistApiError('UNAUTHORIZED', '会话已撤销', 401));
    provider.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', event_id: 'u1', transcript: '帮我查订单' }));
    provider.send(JSON.stringify({
      type: 'response.function_call_arguments.done',
      items: [{ call_id: 'call-auth-1', name: 'bambook_voice_task', arguments: '{}' }],
    }));
    await wait(() => messages.some(m => m.type === 'error' && m.code === 'VOICE_ACCESS_CHANGED'));
    await wait(() => socket.readyState === WebSocket.CLOSED);
    // Must NEVER return a function_call_output for the revoked call
    const leaked = received.find(m => m.type === 'conversation.item.create' && m.items?.[0]?.call_id === 'call-auth-1');
    expect(leaked).toBeUndefined();
  });

  it('P1-5 & P2-3: syncs page_context silently to upstream, invalidates stale uiDemoActive after manual cross-module switch, and suppresses late post-interrupt output_text', async () => {
    const b = mkBinding();
    const { socket, messages } = await connect(await service.issue(b, 'http://127.0.0.1'));

    // 1. Trigger a UI demo form observation so uiDemoActive becomes true
    socket.send(JSON.stringify({ type: 'ui_demo_result', summary: '已打开新建客户表单，等待填写客户名', speak: false }));
    await wait(() => received.some(m => m.type === 'conversation.item.create' && String(m.items?.[0]?.content?.[0]?.text || '').includes('已打开新建客户表单')));

    // Advance clock > 3s and manually navigate to a different module -> should sync page_context to upstream AND clear stale uiDemoActive
    now += 5000;
    const commitsBefore = received.filter(m => m.type === 'speech_text_buffer.commit').length;
    socket.send(JSON.stringify({ type: 'page_context', currentPage: 'procurement:po-9' }));
    await wait(() => received.some(m => m.type === 'conversation.item.create' && String(m.items?.[0]?.content?.[0]?.text || '').includes('procurement:po-9')));
    expect(received.filter(m => m.type === 'speech_text_buffer.commit').length).toBe(commitsBefore);

    // Confirm bambook_voice_context sees updated page AND cleared stale form observation
    provider.send(JSON.stringify({
      type: 'response.function_call_arguments.done',
      items: [{ call_id: 'ctx-after-nav', name: 'bambook_voice_context', arguments: '{}' }],
    }));
    await wait(() => received.some(m => m.type === 'conversation.item.create' && m.items?.[0]?.call_id === 'ctx-after-nav'));
    const ctxMsg = received.find(m => m.type === 'conversation.item.create' && m.items?.[0]?.call_id === 'ctx-after-nav');
    const ctxJson = JSON.parse(ctxMsg.items[0].content[0].text);
    expect(ctxJson.userContext.currentPage).toBe('procurement:po-9');
    expect(ctxJson.uiObservation).toBeUndefined();

    // 2. P2-3: interrupt suppresses late output_text without fresh response_id, while fresh response_id passes through
    provider.send(JSON.stringify({ type: 'response.output_audio.started', response_id: 'resp-old' }));
    socket.send(JSON.stringify({ type: 'interrupt' }));
    await wait(() => received.some(m => m.type === 'response.cancel'));
    const replyCountBefore = messages.filter(m => m.type === 'reply').length;
    provider.send(JSON.stringify({ type: 'response.output_text.delta', delta: '旧回复残片' }));
    provider.send(JSON.stringify({ type: 'response.output_text.done', response_id: 'resp-old', text: '旧回复完整' }));
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(messages.filter(m => m.type === 'reply').length).toBe(replyCountBefore);

    provider.send(JSON.stringify({ type: 'response.output_text.delta', response_id: 'resp-new', delta: '新回复正常' }));
    await wait(() => messages.some(m => m.type === 'reply' && m.text === '新回复正常'));

    socket.close();
    await once(socket, 'close');
  });
});
