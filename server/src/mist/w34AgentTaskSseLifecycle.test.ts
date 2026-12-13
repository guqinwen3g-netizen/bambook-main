import express from 'express';
import request from 'supertest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  closeActiveStreams,
  createMistRouter,
  getActiveStreamCount,
  getUserActiveStreamCount,
} from './route';
import { platformTaskStream } from './platformTaskStream';
import { MistPlatformTaskWorker, PlatformTaskAbortedError } from './platformTaskWorker';
import { MistRepository, type MistContract } from './repository';
import { MistPrivateFiles } from './files';
import { createMistLocalRuntime } from './local';
import { createMistServer } from './server';
import { MemoryMistDatabase, testActor, testAuthority, testContract } from './__tests__/support';
import * as mistContract from '../shared/mistWorkspace';
import { createAuthService } from '../auth/service';
import { revokeCurrentSession } from '../auth/currentSessionRevocation';
import type { LlmCompletionInput } from '../ai/llmProviders';

type OpenedSse = {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  firstChunk: Promise<string>;
  ended: Promise<string>;
  getBuffer: () => string;
  abort: () => void;
};

function openRawSse(
  server: http.Server,
  options: {
    path: string;
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<OpenedSse> {
  const { port } = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: options.method ?? 'GET',
        path: options.path,
        headers: {
          Accept: 'text/event-stream',
          Connection: 'keep-alive',
          ...(options.body
            ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(options.body) }
            : {}),
          ...(options.headers ?? {}),
        },
      },
      (res) => {
        res.setEncoding('utf8');
        let buf = '';
        let firstResolved = false;
        let resolveFirst!: (chunk: string) => void;
        const firstChunk = new Promise<string>((r) => {
          resolveFirst = r;
        });
        const ended = new Promise<string>((r) => {
          res.on('data', (chunk: string) => {
            buf += chunk;
            if (!firstResolved) {
              firstResolved = true;
              resolveFirst(buf);
            }
          });
          res.once('end', () => {
            if (!firstResolved) {
              firstResolved = true;
              resolveFirst(buf);
            }
            r(buf);
          });
          res.once('close', () => {
            if (!firstResolved) {
              firstResolved = true;
              resolveFirst(buf);
            }
            r(buf);
          });
        });
        resolve({
          statusCode: res.statusCode ?? 0,
          headers: res.headers,
          firstChunk,
          ended,
          getBuffer: () => buf,
          abort: () => req.destroy(),
        });
      },
    );
    req.once('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function waitForCount(getter: () => number, expected: number, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (getter() === expected) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  expect(getter()).toBe(expected);
}

const tool = (name: string, args: Record<string, unknown>) => JSON.stringify({ name, arguments: args });

describe('Wave 34 Track 4: Agent Task SSE Concurrency, Heartbeat Revocation & Pause/Cancel Lifecycle', () => {
  let root: string;
  const servers: http.Server[] = [];
  const workers: MistPlatformTaskWorker[] = [];

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'mist-w34-sse-'));
    vi.stubEnv('MIST_LOCAL_WORKSPACE', '1');
    vi.stubEnv('NODE_ENV', 'test');
  });

  afterEach(async () => {
    closeActiveStreams();
    platformTaskStream.closeAll();
    await Promise.all(workers.splice(0).map((w) => w.stop()));
    await Promise.all(
      servers.splice(0).map(
        (s) => new Promise<void>((resolve) => s.close(() => resolve())),
      ),
    );
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  async function listenApp(app: express.Express): Promise<http.Server> {
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    servers.push(server);
    return server;
  }

  it('enforces per-user and global SSE connection limits with 429 and returns 100% quota on RST, early abort, and concurrent bursts', async () => {
    const auth = testAuthority();
    const repo = new MistRepository(new MemoryMistDatabase(), testContract, new MistPrivateFiles(root), auth.authorize);
    const getTaskSpy = vi.spyOn(repo, 'getAgentTask').mockResolvedValue({ id: 'task-1', state: 'running' } as any);

    const app = express();
    app.use(express.json());
    app.use(
      '/api/mist',
      createMistRouter({
        repository: repo,
        rateLimits: { sseMaxPerUser: 2, sseMaxGlobal: 3 },
        authenticate: (req, res, next) => {
          const id = req.headers['x-test-user'];
          if (typeof id !== 'string') {
            res.status(401).json({ ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录' } });
            return;
          }
          (req as any).actor = testActor(id);
          next();
        },
      }),
    );
    const server = await listenApp(app);

    // 1) User A opens 2 streams -> allowed; 3rd -> 429 MIST_SSE_USER_LIMIT_EXCEEDED before hitting DB
    const a1 = await openRawSse(server, { path: '/api/mist/workspaces/ws-1/agent-tasks/task-1/stream', headers: { 'x-test-user': 'user-a' } });
    const a2 = await openRawSse(server, { path: '/api/mist/workspaces/ws-1/agent-tasks/task-1/stream', headers: { 'x-test-user': 'user-a' } });
    expect(a1.statusCode).toBe(200);
    expect(a2.statusCode).toBe(200);
    await Promise.all([a1.firstChunk, a2.firstChunk]);
    expect(getActiveStreamCount()).toBe(2);
    expect(getUserActiveStreamCount('user-a')).toBe(2);

    const callsBeforeLimit = getTaskSpy.mock.calls.length;
    const a3 = await openRawSse(server, { path: '/api/mist/workspaces/ws-1/agent-tasks/task-1/stream', headers: { 'x-test-user': 'user-a' } });
    expect(a3.statusCode).toBe(429);
    expect(Number(a3.headers['retry-after'])).toBeGreaterThan(0);
    const a3Body = JSON.parse(await a3.ended);
    expect(a3Body).toMatchObject({
      ok: false,
      error: { code: 'MIST_SSE_USER_LIMIT_EXCEEDED', message: '当前实时连接过多，请关闭部分页面后重试' },
    });
    // Must reject before hitting repository.getAgentTask
    expect(getTaskSpy.mock.calls.length).toBe(callsBeforeLimit);

    // 2) User B takes the 3rd global slot -> allowed; User C hits 429 MIST_SSE_GLOBAL_LIMIT_EXCEEDED
    const b1 = await openRawSse(server, { path: '/api/mist/workspaces/ws-1/agent-tasks/task-1/stream', headers: { 'x-test-user': 'user-b' } });
    expect(b1.statusCode).toBe(200);
    await b1.firstChunk;
    expect(getActiveStreamCount()).toBe(3);
    expect(getUserActiveStreamCount('user-b')).toBe(1);

    const c1 = await openRawSse(server, { path: '/api/mist/workspaces/ws-1/agent-tasks/task-1/stream', headers: { 'x-test-user': 'user-c' } });
    expect(c1.statusCode).toBe(429);
    const c1Body = JSON.parse(await c1.ended);
    expect(c1Body).toMatchObject({
      ok: false,
      error: { code: 'MIST_SSE_GLOBAL_LIMIT_EXCEEDED', message: '当前实时连接已达上限，请稍后重试' },
    });

    // 3) Client RST/abrupt destroy strictly returns both user & global quota
    a1.abort();
    await a1.ended;
    await waitForCount(() => getUserActiveStreamCount('user-a'), 1);
    expect(getActiveStreamCount()).toBe(2);

    // User A can immediately open a fresh stream once quota is returned
    const a4 = await openRawSse(server, { path: '/api/mist/workspaces/ws-1/agent-tasks/task-1/stream', headers: { 'x-test-user': 'user-a' } });
    expect(a4.statusCode).toBe(200);
    await a4.firstChunk;
    expect(getActiveStreamCount()).toBe(3);

    a2.abort();
    a4.abort();
    b1.abort();
    await Promise.all([a2.ended, a4.ended, b1.ended]);
    await waitForCount(() => getActiveStreamCount(), 0);
    expect(getUserActiveStreamCount('user-a')).toBe(0);
    expect(getUserActiveStreamCount('user-b')).toBe(0);

    // 4) Client aborts DURING pending repository.getAgentTask (early RST) -> zero leaked quota!
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((r) => {
      releaseSlow = r;
    });
    let enteredSlow!: () => void;
    const slowEntered = new Promise<void>((r) => {
      enteredSlow = r;
    });
    getTaskSpy.mockImplementationOnce(async () => {
      enteredSlow();
      await slowGate;
      return { id: 'task-1', state: 'running' } as any;
    });

    const { port } = server.address() as AddressInfo;
    const earlyReq = http.request({
      host: '127.0.0.1',
      port,
      method: 'GET',
      path: '/api/mist/workspaces/ws-1/agent-tasks/task-1/stream',
      headers: { 'x-test-user': 'early-user', Accept: 'text/event-stream' },
    });
    earlyReq.on('error', () => { /* expected ECONNRESET after destroy */ });
    earlyReq.end();
    await slowEntered;
    earlyReq.destroy();
    await new Promise((r) => setTimeout(r, 30));
    releaseSlow();
    await new Promise((r) => setTimeout(r, 50));
    expect(getActiveStreamCount()).toBe(0);
    expect(getUserActiveStreamCount('early-user')).toBe(0);

    // 5) Concurrent TOCTOU burst: 5 simultaneous requests pass pre-check, only 2 acquire quota, 3 get 429
    let releaseBurst!: () => void;
    const burstGate = new Promise<void>((r) => {
      releaseBurst = r;
    });
    let burstInFlight = 0;
    let allFiveIn!: () => void;
    const fiveEntered = new Promise<void>((r) => {
      allFiveIn = r;
    });
    getTaskSpy.mockImplementation(async () => {
      burstInFlight++;
      if (burstInFlight === 5) allFiveIn();
      await burstGate;
      return { id: 'task-1', state: 'running' } as any;
    });

    const burstPromises = Array.from({ length: 5 }, () =>
      openRawSse(server, {
        path: '/api/mist/workspaces/ws-1/agent-tasks/task-1/stream',
        headers: { 'x-test-user': 'burst-user' },
      }),
    );
    await fiveEntered;
    releaseBurst();
    const burstConns = await Promise.all(burstPromises);
    const okConns = burstConns.filter((c) => c.statusCode === 200);
    const limitedConns = burstConns.filter((c) => c.statusCode === 429);
    expect(okConns).toHaveLength(2);
    expect(limitedConns).toHaveLength(3);
    await Promise.all(okConns.map((c) => c.firstChunk));
    expect(getActiveStreamCount()).toBe(2);
    expect(getUserActiveStreamCount('burst-user')).toBe(2);

    for (const c of okConns) c.abort();
    await Promise.all(burstConns.map((c) => c.ended));
    await waitForCount(() => getActiveStreamCount(), 0);
    expect(getUserActiveStreamCount('burst-user')).toBe(0);
  });

  it('closes SSE immediately on heartbeat when session is revoked via isCurrentSessionRevoked (no further delta leakage, quota released)', async () => {
    const authService = createAuthService();
    const revocations = new Map<string, { id: string; userId: string; expiresAt: Date }>();
    const fakePrisma = {
      authSessionRevocation: {
        createMany: async ({ data }: { data: Array<{ id: string; userId: string; expiresAt: Date }> }) => {
          for (const row of data) {
            if (!revocations.has(row.id)) revocations.set(row.id, row);
          }
          return { count: data.length };
        },
        findUnique: async ({ where }: { where: { id: string } }) => {
          const found = revocations.get(where.id);
          return found ? { expiresAt: found.expiresAt } : null;
        },
      },
    };

    const auth = testAuthority();
    const repo = new MistRepository(new MemoryMistDatabase(), testContract, new MistPrivateFiles(root), auth.authorize);
    vi.spyOn(repo, 'getAgentTask').mockResolvedValue({ id: 'task-sec', state: 'running' } as any);

    const token = authService.signToken({
      userId: 'owner',
      displayName: 'Owner',
      roles: ['owner'],
      permissions: ['ai:chat'],
      departmentIds: ['company'],
      sessionId: randomUUID(),
    });
    const claims = authService.verifyToken(token);

    const app = express();
    app.use(express.json());
    app.use(
      '/api/mist',
      createMistRouter({
        prisma: fakePrisma,
        repository: repo,
        sseHeartbeatMs: 35,
      }),
    );
    const server = await listenApp(app);

    const conn = await openRawSse(server, {
      path: '/api/mist/workspaces/ws-sec/agent-tasks/task-sec/stream',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(conn.statusCode).toBe(200);
    await conn.firstChunk;

    platformTaskStream.append('ws-sec:task-sec', 'visible-before-logout');
    await vi.waitFor(() => expect(conn.getBuffer()).toContain('visible-before-logout'));

    // Revoke the active session in the backing revocation store
    await revokeCurrentSession(fakePrisma as any, claims, token);

    const fullBody = await conn.ended;
    expect(fullBody).toContain('visible-before-logout');
    expect(fullBody).not.toContain('event: done');

    // Subsequent chunks emitted after revocation must never reach the closed stream
    platformTaskStream.append('ws-sec:task-sec', 'secret-after-logout');
    await new Promise((r) => setTimeout(r, 40));
    expect(conn.getBuffer()).not.toContain('secret-after-logout');

    await waitForCount(() => getActiveStreamCount(), 0);
    expect(getUserActiveStreamCount('owner')).toBe(0);
    expect(platformTaskStream.activeSubscriberCount('ws-sec:task-sec')).toBe(0);

    // Reconnecting with the revoked token must fail immediately with 401 SESSION_REVOKED and consume 0 quota
    const retry = await openRawSse(server, {
      path: '/api/mist/workspaces/ws-sec/agent-tasks/task-sec/stream',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(retry.statusCode).toBe(401);
    expect(JSON.parse(await retry.ended)).toMatchObject({
      ok: false,
      error: { code: 'SESSION_REVOKED' },
    });
    expect(getActiveStreamCount()).toBe(0);
  });

  it('closes SSE on heartbeat when account is disabled or downgraded (access_changed/contentRestricted) and prevents re-entrant query pile-up', async () => {
    const auth = testAuthority();
    const repo = new MistRepository(new MemoryMistDatabase(), testContract, new MistPrivateFiles(root), auth.authorize);

    // Part A: Re-entrancy lock prevents overlapping heartbeat queries when getAgentTask(..., true) is slow
    let inFlightSummary = 0;
    let maxInFlightSummary = 0;
    let summaryCalls = 0;
    let releaseFirstSummary!: () => void;
    const firstSummaryGate = new Promise<void>((r) => {
      releaseFirstSummary = r;
    });
    let firstSummaryEntered!: () => void;
    const firstSummaryStarted = new Promise<void>((r) => {
      firstSummaryEntered = r;
    });

    let heartbeatMode: 'running' | 'downgraded' | 'disabled' = 'running';
    vi.spyOn(repo, 'getAgentTask').mockImplementation(async (_actor, _ws, taskId, summaryOnly) => {
      if (!summaryOnly) return { id: taskId, state: 'running' } as any;
      summaryCalls++;
      inFlightSummary++;
      maxInFlightSummary = Math.max(maxInFlightSummary, inFlightSummary);
      try {
        if (summaryCalls === 1) {
          firstSummaryEntered();
          await firstSummaryGate;
        }
        if (heartbeatMode === 'disabled') {
          const err: any = new Error('账号已失效，请重新登录');
          err.code = 'ACCOUNT_DISABLED';
          err.status = 401;
          throw err;
        }
        if (heartbeatMode === 'downgraded') {
          return { id: taskId, state: 'access_changed', contentRestricted: true } as any;
        }
        return { id: taskId, state: 'running' } as any;
      } finally {
        inFlightSummary--;
      }
    });

    const app = express();
    app.use(express.json());
    app.use(
      '/api/mist',
      createMistRouter({
        repository: repo,
        sseHeartbeatMs: 25,
        authenticate: (req, _res, next) => {
          (req as any).actor = testActor(String(req.headers['x-test-user'] || 'member'));
          next();
        },
      }),
    );
    const server = await listenApp(app);

    const connDowngraded = await openRawSse(server, {
      path: '/api/mist/workspaces/ws-auth/agent-tasks/task-a/stream',
      headers: { 'x-test-user': 'member-a' },
    });
    expect(connDowngraded.statusCode).toBe(200);
    await connDowngraded.firstChunk;

    // Wait while 1st summary query hangs across multiple 25ms heartbeat intervals
    await firstSummaryStarted;
    await new Promise((r) => setTimeout(r, 110));
    expect(maxInFlightSummary).toBe(1);
    expect(summaryCalls).toBe(1);

    // Release 1st heartbeat (still running), then downgrade member permissions
    releaseFirstSummary();
    await new Promise((r) => setTimeout(r, 15));
    heartbeatMode = 'downgraded';

    const downgradedBody = await connDowngraded.ended;
    expect(downgradedBody).not.toContain('event: done');
    platformTaskStream.append('ws-auth:task-a', 'secret-after-downgrade');
    await new Promise((r) => setTimeout(r, 30));
    expect(connDowngraded.getBuffer()).not.toContain('secret-after-downgrade');
    await waitForCount(() => getActiveStreamCount(), 0);
    expect(getUserActiveStreamCount('member-a')).toBe(0);

    // Part B: Account disabled throws 401 ACCOUNT_DISABLED during heartbeat -> immediate stream closure
    heartbeatMode = 'running';
    const connDisabled = await openRawSse(server, {
      path: '/api/mist/workspaces/ws-auth/agent-tasks/task-b/stream',
      headers: { 'x-test-user': 'member-b' },
    });
    expect(connDisabled.statusCode).toBe(200);
    await connDisabled.firstChunk;

    heartbeatMode = 'disabled';
    const disabledBody = await connDisabled.ended;
    expect(disabledBody).not.toContain('event: done');
    platformTaskStream.append('ws-auth:task-b', 'secret-after-disable');
    await new Promise((r) => setTimeout(r, 30));
    expect(connDisabled.getBuffer()).not.toContain('secret-after-disable');
    await waitForCount(() => getActiveStreamCount(), 0);
    expect(getUserActiveStreamCount('member-b')).toBe(0);
    expect(platformTaskStream.activeSubscriberCount('ws-auth:task-b')).toBe(0);
  });

  it('aborts in-flight LLM immediately on cancel, closes SSE with cancelled state, keeps cancelled state cleanly without retry/error or Map leaks', async () => {
    const errors: string[] = [];
    let capturedSignal: AbortSignal | undefined;
    let capturedOnDelta: ((chunk: string) => void) | undefined;
    let modelStartedResolve!: () => void;
    const modelStarted = new Promise<void>((r) => {
      modelStartedResolve = r;
    });

    const complete = vi.fn(async (input: LlmCompletionInput) => {
      capturedSignal = input.signal;
      capturedOnDelta = input.onDelta;
      input.onDelta?.('{"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded","result":"部分输出');
      modelStartedResolve();
      return await new Promise<string>((_resolve, reject) => {
        input.signal?.addEventListener(
          'abort',
          () => {
            // Simulate realistic delayed AbortError from upstream HTTP client
            setTimeout(() => {
              const err = new Error('The operation was aborted');
              err.name = 'AbortError';
              reject(err);
            }, 15);
          },
          { once: true },
        );
      });
    });

    const local = createMistLocalRuntime({ directory: root });
    // Intentionally huge pulseMs (60s) to prove abort is triggered immediately by route, NOT by 5s heartbeat polling!
    const app = createMistServer(undefined, {
      local,
      agentTasks: {
        complete,
        tickMs: 3_600_000,
        pulseMs: 60_000,
        onError: (code) => errors.push(code),
      },
    });
    const worker = app.locals.platformTaskWorker as MistPlatformTaskWorker;
    workers.push(worker);
    worker.start(3_600_000);

    const server = await listenApp(app);
    const human = request.agent(app);
    const sessionRes = await human.get('/api/mist/session').expect(200);
    const cookieHeader = (Array.isArray(sessionRes.headers['set-cookie'])
      ? sessionRes.headers['set-cookie']
      : [sessionRes.headers['set-cookie']].filter(Boolean)
    ).map((c) => String(c).split(';')[0]).join('; ');
    const ws = (await human.get('/api/mist/workspaces/default').expect(200)).body.workspace;
    const base = `/api/mist/workspaces/${ws.id}`;
    const identityId = randomUUID();
    await human.post(`${base}/agent-identities`).send({ id: identityId, name: '小竹测试', ownerId: 'local-operator', mode: 'operate' }).expect(201);
    await human.post(`${base}/agent-identities/${identityId}/issue`).send({ requestId: randomUUID(), version: 1 }).expect(200);
    const task = (await human.post(`${base}/agent-tasks`).send({
      requestId: randomUUID(),
      identityId,
      name: '长耗时任务',
      instructions: '请整理数据',
      executor: 'platform',
    }).expect(201)).body.item;

    await worker.tick();
    await modelStarted;
    expect(worker.hasActiveRun(ws.id, task.id)).toBe(true);
    expect(platformTaskStream.activeAbortListenerCount()).toBe(1);

    // Open SSE stream while LLM is running
    const sse = await openRawSse(server, {
      path: `/api/mist/workspaces/${ws.id}/agent-tasks/${task.id}/stream`,
      headers: { Cookie: cookieHeader },
    });
    expect(sse.statusCode).toBe(200);
    await sse.firstChunk;
    await vi.waitFor(() => expect(sse.getBuffer()).toContain('部分输出'));

    // Wrong version (409) must NOT abort the in-flight LLM or close the SSE stream
    await human.post(`${base}/agent-tasks/${task.id}/cancel`).send({ requestId: randomUUID(), version: 999 }).expect(409);
    expect(capturedSignal?.aborted).toBe(false);
    expect(getActiveStreamCount()).toBe(1);

    // Real cancel -> immediately aborts LLM signal and closes SSE with done state=cancelled
    const t0 = Date.now();
    const cancelledRes = await human.post(`${base}/agent-tasks/${task.id}/cancel`).send({
      requestId: randomUUID(),
      version: task.version,
    }).expect(200);
    expect(cancelledRes.body.item.state).toBe('cancelled');
    expect(capturedSignal?.aborted).toBe(true);

    const sseBody = await sse.ended;
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(sseBody).toContain('event: done');
    expect(sseBody).toContain('"state":"cancelled"');

    // Late trailing chunks from aborted upstream SDK must not leak into stream buffer
    capturedOnDelta?.('不应泄漏的尾字');
    expect(platformTaskStream.snapshot(`${ws.id}:${task.id}`)).toBe('');

    await worker.settled();
    // Wait past delayed upstream AbortError to confirm no unhandled rejection or state corruption
    await new Promise((r) => setTimeout(r, 40));

    expect(errors).toEqual([]);
    const finalTask = (await human.get(`${base}/agent-tasks/${task.id}`).expect(200)).body.item;
    expect(finalTask.state).toBe('cancelled');
    expect(worker.activeRunCount()).toBe(0);
    expect(platformTaskStream.activeAbortListenerCount()).toBe(0);
    expect(platformTaskStream.activeSubscriberCount()).toBe(0);
    await waitForCount(() => getActiveStreamCount(), 0);
  });

  it('aborts in-flight LLM immediately on pause, closes SSE with paused state, preserves paused state cleanly, and resumes to succeeded', async () => {
    const errors: string[] = [];
    let callCount = 0;
    let firstSignal: AbortSignal | undefined;
    let firstStartedResolve!: () => void;
    const firstStarted = new Promise<void>((r) => {
      firstStartedResolve = r;
    });

    const complete = vi.fn(async (input: LlmCompletionInput) => {
      callCount++;
      if (callCount === 1) {
        firstSignal = input.signal;
        firstStartedResolve();
        return await new Promise<string>((_resolve, reject) => {
          input.signal?.addEventListener(
            'abort',
            () => reject(new PlatformTaskAbortedError('paused')),
            { once: true },
          );
        });
      }
      return tool('bambook_task', { action: 'finish', outcome: 'succeeded', result: '恢复后顺利完成。' });
    });

    const local = createMistLocalRuntime({ directory: root });
    const app = createMistServer(undefined, {
      local,
      agentTasks: {
        complete,
        tickMs: 3_600_000,
        pulseMs: 60_000,
        onError: (code) => errors.push(code),
      },
    });
    const worker = app.locals.platformTaskWorker as MistPlatformTaskWorker;
    workers.push(worker);
    worker.start(3_600_000);

    const server = await listenApp(app);
    const human = request.agent(app);
    const sessionRes = await human.get('/api/mist/session').expect(200);
    const cookieHeader = (Array.isArray(sessionRes.headers['set-cookie'])
      ? sessionRes.headers['set-cookie']
      : [sessionRes.headers['set-cookie']].filter(Boolean)
    ).map((c) => String(c).split(';')[0]).join('; ');
    const ws = (await human.get('/api/mist/workspaces/default').expect(200)).body.workspace;
    const base = `/api/mist/workspaces/${ws.id}`;
    const identityId = randomUUID();
    await human.post(`${base}/agent-identities`).send({ id: identityId, name: '小竹测试', ownerId: 'local-operator', mode: 'operate' }).expect(201);
    await human.post(`${base}/agent-identities/${identityId}/issue`).send({ requestId: randomUUID(), version: 1 }).expect(200);
    const task = (await human.post(`${base}/agent-tasks`).send({
      requestId: randomUUID(),
      identityId,
      name: '可暂停任务',
      instructions: '执行并可暂停恢复',
      executor: 'platform',
    }).expect(201)).body.item;

    await worker.tick();
    await firstStarted;

    const sse = await openRawSse(server, {
      path: `/api/mist/workspaces/${ws.id}/agent-tasks/${task.id}/stream`,
      headers: { Cookie: cookieHeader },
    });
    expect(sse.statusCode).toBe(200);
    await sse.firstChunk;

    const t0 = Date.now();
    const paused = (await human.post(`${base}/agent-tasks/${task.id}/pause`).send({
      requestId: randomUUID(),
      version: task.version,
    }).expect(200)).body.item;
    expect(paused.state).toBe('paused');
    expect(firstSignal?.aborted).toBe(true);

    const sseBody = await sse.ended;
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(sseBody).toContain('event: done');
    expect(sseBody).toContain('"state":"paused"');

    await worker.settled();
    expect(errors).toEqual([]);
    const afterPause = (await human.get(`${base}/agent-tasks/${task.id}`).expect(200)).body.item;
    expect(afterPause.state).toBe('paused');
    expect(worker.activeRunCount()).toBe(0);
    expect(platformTaskStream.activeAbortListenerCount()).toBe(0);
    await waitForCount(() => getActiveStreamCount(), 0);

    // Resume task and verify it runs cleanly to completion
    const resumed = (await human.post(`${base}/agent-tasks/${task.id}/resume`).send({
      requestId: randomUUID(),
      version: afterPause.version,
    }).expect(200)).body.item;
    expect(resumed.state).toBe('queued');

    await worker.tick();
    await worker.settled();
    const finished = (await human.get(`${base}/agent-tasks/${task.id}`).expect(200)).body.item;
    expect(finished.state).toBe('succeeded');
    expect(finished.result).toBe('恢复后顺利完成。');
    expect(errors).toEqual([]);
    expect(worker.activeRunCount()).toBe(0);
    expect(platformTaskStream.activeAbortListenerCount()).toBe(0);
  });

  it('supports direct worker.abortTask and worker.abortTaskById hooks and cleans up runs Map in finally', async () => {
    const errors: string[] = [];
    let capturedSignal: AbortSignal | undefined;
    let startedResolve!: () => void;
    const started = new Promise<void>((r) => {
      startedResolve = r;
    });

    const complete = vi.fn(async (input: LlmCompletionInput) => {
      capturedSignal = input.signal;
      startedResolve();
      return await new Promise<string>((_resolve, reject) => {
        input.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    });

    const local = createMistLocalRuntime({ directory: root });
    const app = createMistServer(undefined, {
      local,
      agentTasks: { complete, tickMs: 3_600_000, pulseMs: 60_000, onError: (code) => errors.push(code) },
    });
    const worker = app.locals.platformTaskWorker as MistPlatformTaskWorker;
    workers.push(worker);
    worker.start(3_600_000);

    const human = request.agent(app);
    await human.get('/api/mist/session').expect(200);
    const ws = (await human.get('/api/mist/workspaces/default').expect(200)).body.workspace;
    const base = `/api/mist/workspaces/${ws.id}`;
    const identityId = randomUUID();
    await human.post(`${base}/agent-identities`).send({ id: identityId, name: '小竹测试', ownerId: 'local-operator', mode: 'operate' }).expect(201);
    await human.post(`${base}/agent-identities/${identityId}/issue`).send({ requestId: randomUUID(), version: 1 }).expect(200);
    const task = (await human.post(`${base}/agent-tasks`).send({
      requestId: randomUUID(),
      identityId,
      name: '钩子测试',
      instructions: '测试直接中止钩子',
      executor: 'platform',
    }).expect(201)).body.item;

    await worker.tick();
    await started;
    expect(worker.hasActiveRun(ws.id, task.id)).toBe(true);
    expect(worker.abortTask(ws.id, 'non-existent')).toBe(false);
    expect(worker.abortTaskById(task.id, 'cancelled')).toBe(1);
    expect(capturedSignal?.aborted).toBe(true);

    await worker.settled();
    expect(worker.activeRunCount()).toBe(0);
    expect(platformTaskStream.activeAbortListenerCount()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('shares per-user SSE limit across /assistant SSE and /agent-tasks stream and releases quota on completion', async () => {
    const auth = testAuthority();
    auth.users.get('owner')!.permissions.push('ai:chat');
    const repo = new MistRepository(new MemoryMistDatabase(), mistContract as MistContract, new MistPrivateFiles(root), auth.authorize);
    repo.setPlatformTaskRuntime(() => true);
    vi.spyOn(repo, 'getAgentTask').mockResolvedValue({ id: 'task-share', state: 'running' } as any);

    let releaseAssistant!: () => void;
    const assistantGate = new Promise<void>((r) => {
      releaseAssistant = r;
    });
    let assistantStartedResolve!: () => void;
    const assistantStarted = new Promise<void>((r) => {
      assistantStartedResolve = r;
    });

    const app = express();
    app.use(express.json());
    app.use(
      '/api/mist',
      createMistRouter({
        repository: repo,
        rateLimits: { sseMaxPerUser: 1, sseMaxGlobal: 5 },
        authenticate: (req, _res, next) => {
          (req as any).actor = testActor('owner');
          next();
        },
        assistantDeps: {
          providers: () => [{ id: 'mock', label: 'Mock', baseUrl: 'http://127.0.0.1', apiKey: 'test', model: 'mock-model' }] as any,
          subscription: () => null,
          complete: async (input) => {
            input.onDelta?.('hello');
            assistantStartedResolve();
            await assistantGate;
            return 'done';
          },
        },
      }),
    );
    const server = await listenApp(app);
    const ws = (await request(app).get('/api/mist/workspaces/default').expect(200)).body.workspace;

    // 1) Open /assistant SSE -> occupies the single per-user slot
    const assistantSse = await openRawSse(server, {
      method: 'POST',
      path: `/api/mist/workspaces/${ws.id}/assistant`,
      body: JSON.stringify({ message: '你好' }),
    });
    expect(assistantSse.statusCode).toBe(200);
    await assistantStarted;
    expect(getActiveStreamCount()).toBe(1);
    expect(getUserActiveStreamCount('owner')).toBe(1);

    // 2) Opening /agent-tasks SSE for the same user hits 429
    const blockedTaskSse = await openRawSse(server, {
      path: `/api/mist/workspaces/${ws.id}/agent-tasks/task-share/stream`,
    });
    expect(blockedTaskSse.statusCode).toBe(429);
    expect(JSON.parse(await blockedTaskSse.ended)).toMatchObject({
      ok: false,
      error: { code: 'MIST_SSE_USER_LIMIT_EXCEEDED' },
    });

    // 3) Finish /assistant SSE -> quota released -> /agent-tasks SSE succeeds
    releaseAssistant();
    await assistantSse.ended;
    await waitForCount(() => getActiveStreamCount(), 0);
    expect(getUserActiveStreamCount('owner')).toBe(0);

    const allowedTaskSse = await openRawSse(server, {
      path: `/api/mist/workspaces/${ws.id}/agent-tasks/task-share/stream`,
    });
    expect(allowedTaskSse.statusCode).toBe(200);
    await allowedTaskSse.firstChunk;
    allowedTaskSse.abort();
    await allowedTaskSse.ended;
    await waitForCount(() => getActiveStreamCount(), 0);
  });

  it('disconnects SSE on heartbeat through real MistRepository.getAgentTask(..., true) when user is disabled or loses ai:chat permission', async () => {
    const auth = testAuthority();
    auth.users.get('owner')!.permissions.push('ai:chat', 'users:write');
    const initialPermissions = [...auth.users.get('owner')!.permissions];
    const repo = new MistRepository(new MemoryMistDatabase(), mistContract as MistContract, new MistPrivateFiles(root), auth.authorize);
    repo.setPlatformTaskRuntime(() => true);

    const app = express();
    app.use(express.json());
    app.use(
      '/api/mist',
      createMistRouter({
        repository: repo,
        sseHeartbeatMs: 35,
        authenticate: (req, _res, next) => {
          (req as any).actor = {
            ...testActor(String(req.headers['x-test-user'] || 'owner')),
            roles: [],
            authorizationLoaded: true,
          };
          next();
        },
      }),
    );
    const server = await listenApp(app);
    const ws = (await request(app).get('/api/mist/workspaces/default').set('x-test-user', 'owner').expect(200)).body.workspace;
    const base = `/api/mist/workspaces/${ws.id}`;
    const identityId = randomUUID();
    await request(app).post(`${base}/agent-identities`).set('x-test-user', 'owner').send({ id: identityId, name: '真实权限助理', ownerId: 'owner', mode: 'operate' }).expect(201);
    await request(app).post(`${base}/agent-identities/${identityId}/issue`).set('x-test-user', 'owner').send({ requestId: randomUUID(), version: 1 }).expect(200);
    const task = (await request(app).post(`${base}/agent-tasks`).set('x-test-user', 'owner').send({
      requestId: randomUUID(),
      identityId,
      name: '实时权限任务',
      instructions: '检查实时权限变化',
      executor: 'platform',
    }).expect(201)).body.item;
    expect(task.state).toBe('queued');

    // 1) Revoke ai:chat permission -> real getAgentTask(..., true) returns contentRestricted/access_changed -> immediate SSE close
    const connDowngrade = await openRawSse(server, {
      path: `${base}/agent-tasks/${task.id}/stream`,
      headers: { 'x-test-user': 'owner' },
    });
    expect(connDowngrade.statusCode).toBe(200);
    await connDowngrade.firstChunk;
    auth.users.get('owner')!.permissions = [];

    const downgradeBody = await connDowngrade.ended;
    expect(downgradeBody).not.toContain('event: done');
    platformTaskStream.append(`${ws.id}:${task.id}`, 'leaked-after-permission-revoke');
    await new Promise((r) => setTimeout(r, 30));
    expect(connDowngrade.getBuffer()).not.toContain('leaked-after-permission-revoke');
    await waitForCount(() => getActiveStreamCount(), 0);

    // Restore permissions and reopen stream, then disable account -> real getAgentTask(..., true) throws 401 -> immediate SSE close
    auth.users.get('owner')!.permissions = [...initialPermissions];
    const connDisable = await openRawSse(server, {
      path: `${base}/agent-tasks/${task.id}/stream`,
      headers: { 'x-test-user': 'owner' },
    });
    expect(connDisable.statusCode).toBe(200);
    await connDisable.firstChunk;
    auth.users.get('owner')!.active = false;

    const disableBody = await connDisable.ended;
    expect(disableBody).not.toContain('event: done');
    platformTaskStream.append(`${ws.id}:${task.id}`, 'leaked-after-account-disable');
    await new Promise((r) => setTimeout(r, 30));
    expect(connDisable.getBuffer()).not.toContain('leaked-after-account-disable');
    await waitForCount(() => getActiveStreamCount(), 0);
    expect(getUserActiveStreamCount('owner')).toBe(0);
  });

  it('aborts in-flight multi-step tool loop cleanly on cancel without acknowledging post-abort steps or writing failed', async () => {
    const errors: string[] = [];
    let toolGateResolve!: () => void;
    const toolGate = new Promise<void>((r) => {
      toolGateResolve = r;
    });
    let toolStartedResolve!: () => void;
    const toolStarted = new Promise<void>((r) => {
      toolStartedResolve = r;
    });

    const complete = vi.fn(async () =>
      JSON.stringify({
        calls: [
          { name: 'bambook_commands', arguments: { prefix: 'order' } },
          { name: 'bambook_commands', arguments: { prefix: 'customer' } },
        ],
      }),
    );

    const local = createMistLocalRuntime({ directory: root });
    const app = createMistServer(undefined, {
      local,
      agentTasks: { complete, tickMs: 3_600_000, pulseMs: 60_000, onError: (code) => errors.push(code) },
    });
    const worker = app.locals.platformTaskWorker as MistPlatformTaskWorker;
    const repo = app.locals.mistRepository as MistRepository;
    workers.push(worker);
    worker.start(3_600_000);

    const origReserve = repo.reserveAgentTaskRequest.bind(repo);
    let reserveCalls = 0;
    vi.spyOn(repo, 'reserveAgentTaskRequest').mockImplementation(async (...args) => {
      reserveCalls++;
      const res = await origReserve(...args);
      if (reserveCalls === 1) {
        toolStartedResolve();
        await toolGate;
      }
      return res;
    });

    const human = request.agent(app);
    await human.get('/api/mist/session').expect(200);
    const ws = (await human.get('/api/mist/workspaces/default').expect(200)).body.workspace;
    const base = `/api/mist/workspaces/${ws.id}`;
    const identityId = randomUUID();
    await human.post(`${base}/agent-identities`).send({ id: identityId, name: '工具中止助理', ownerId: 'local-operator', mode: 'operate' }).expect(201);
    await human.post(`${base}/agent-identities/${identityId}/issue`).send({ requestId: randomUUID(), version: 1 }).expect(200);
    const task = (await human.post(`${base}/agent-tasks`).send({
      requestId: randomUUID(),
      identityId,
      name: '工具阶段取消',
      instructions: '执行查询工具',
      executor: 'platform',
    }).expect(201)).body.item;

    await worker.tick();
    await toolStarted;

    // Cancel while step 1 tool reservation is in flight
    await human.post(`${base}/agent-tasks/${task.id}/cancel`).send({
      requestId: randomUUID(),
      version: task.version,
    }).expect(200);
    toolGateResolve();

    await worker.settled();
    expect(errors).toEqual([]);
    const finalTask = (await human.get(`${base}/agent-tasks/${task.id}`).expect(200)).body.item;
    expect(finalTask.state).toBe('cancelled');
    expect(worker.activeRunCount()).toBe(0);
    expect(platformTaskStream.activeAbortListenerCount()).toBe(0);
  });
});
