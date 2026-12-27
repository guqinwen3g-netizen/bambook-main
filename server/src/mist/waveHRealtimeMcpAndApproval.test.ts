import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { Duplex } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { MistVoiceService } from './voice/service';
import { MistRepository } from './repository';
import { MistPrivateFiles } from './files';
import { createMistLocalRuntime } from './local';
import { createMistServer } from './server';
import { assertTaskControl, createTask, issueTaskControl, releaseTaskSession, taskRecord } from './agentTasks';
import { resolveReviewDecisionSignatures } from '../shared/mistSignatures';
import { applyMistCommand, createMistState } from '../shared/mistWorkspace';
import { MemoryMistDatabase, testActor, testAuthority, testContract } from './__tests__/support';
import { TEST_SIGNATURE } from './__tests__/signature';

const tempDirs: string[] = [];
async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Wave H realtime voice, MCP durable revocation, signature exfil guard, multi-level payment signatures & bank receipt duplicate confirm', () => {
  it('[H2 P0-1] MistVoiceService.attach installs socket error handler immediately on upgrade preventing uncaughtException crash on unauthenticated TCP RST', async () => {
    const voice = new MistVoiceService({
      config: () => ({ apiKey: 'test-key', voice: 'zh_female_qingchezizi_uranus_bigtts', speed: 0, loudness: 0 }),
    });
    const fakeServer = new EventEmitter() as any;
    const detach = voice.attach(fakeServer);

    class StubSocket extends Duplex {
      public chunks: string[] = [];
      _read() {}
      _write(chunk: any, _enc: BufferEncoding, cb: (error?: Error | null) => void) {
        this.chunks.push(String(chunk));
        cb();
      }
    }

    const socket = new StubSocket();
    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown) => uncaught.push(err);
    process.on('uncaughtException', onUncaught);
    try {
      // Unauthenticated upgrade request to invalid path triggers reject() + error listener is attached
      fakeServer.emit('upgrade', { url: '/api/mist/voice/stream?id=bad', headers: { host: 'bambook.sylway.cloud' } }, socket, Buffer.alloc(0));
      expect(socket.listenerCount('error')).toBeGreaterThanOrEqual(1);
      // Simulating abrupt EPIPE / ECONNRESET must NOT throw uncaughtException
      expect(() => socket.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))).not.toThrow();
      expect(socket.destroyed).toBe(true);
      expect(uncaught).toHaveLength(0);
    } finally {
      process.off('uncaughtException', onUncaught);
      detach();
    }
  });

  it('[H2 P1-1] executeInternal blocks referencing archived decisionSignatures fileId and same-digest clones in business commands', async () => {
    const dir = await makeTempDir('waveh-sig-exfil-');
    const db = new MemoryMistDatabase();
    const auth = testAuthority();
    const files = new MistPrivateFiles(dir);
    const repo = new MistRepository(db, testContract as any, files, auth.authorize);
    const ws = await repo.create(testActor('owner'), { name: 'Sig Guard' });

    const uploadedSig = await repo.upload(
      testActor('owner'),
      ws.id,
      { requestId: 'up-sig', expectedRevision: 0 },
      { name: 'sig.svg', mimeType: 'image/svg+xml', bytes: Buffer.from(TEST_SIGNATURE.svg, 'utf8') },
    );
    const sigFileId = String(uploadedSig.receipt.result.fileId || uploadedSig.receipt.result.id);

    // Upload a second file with identical bytes (same-digest clone)
    const uploadedClone = await repo.upload(
      testActor('owner'),
      ws.id,
      { requestId: 'up-clone', expectedRevision: 1 },
      { name: 'clone.svg', mimeType: 'image/svg+xml', bytes: Buffer.from(TEST_SIGNATURE.svg, 'utf8') },
    );
    const cloneFileId = String(uploadedClone.receipt.result.fileId || uploadedClone.receipt.result.id);

    const row = db.workspaces.get(ws.id);
    row.state.decisionSignatures = [{
      id: 'dsig-1',
      commandType: 'order.governance.decide',
      entityId: 'ord-1',
      decision: 'approved',
      fileId: sigFileId,
      actorId: 'boss-1',
      actor: 'Boss',
      at: '2026-12-27T00:00:00Z',
      requestId: 'req-approve-1',
      reviewId: 'order:r1',
    }];

    // Direct reference to signature fileId must fail 404 FILE_NOT_FOUND
    await expect(repo.execute(testActor('owner'), ws.id, {
      requestId: 'exfil-direct',
      expectedRevision: row.revision,
      command: { type: 'notes.add', payload: { fileIds: [sigFileId] } } as any,
    })).rejects.toMatchObject({ code: 'FILE_NOT_FOUND', status: 404 });

    // Reference to same-digest clone must also fail 404 FILE_NOT_FOUND
    await expect(repo.execute(testActor('owner'), ws.id, {
      requestId: 'exfil-clone',
      expectedRevision: row.revision,
      command: { type: 'notes.add', payload: { fileIds: [cloneFileId] } } as any,
    })).rejects.toMatchObject({ code: 'FILE_NOT_FOUND', status: 404 });
  });

  it('[H2 P1-2 / G1 P2-4] releaseTaskSession durably persists revoked workerId into TaskRecord.control so revoked sessions cannot revive after restart; DELETE /mcp without session header returns 400', async () => {
    const dir = await makeTempDir('waveh-mcp-revoke-');
    vi.stubEnv('MIST_LOCAL_WORKSPACE', '1');
    vi.stubEnv('NODE_ENV', 'test');
    const local = createMistLocalRuntime({ directory: dir });
    const app = createMistServer(undefined, { local });
    const human = request.agent(app);
    await human.get('/api/mist/session').expect(200);
    const wsId = (await human.get('/api/mist/workspaces/default').expect(200)).body.workspace.id;

    // Create external agent identity & task & issue bmc1_ control credential
    const identityId = randomUUID();
    await human.post(`/api/mist/workspaces/${wsId}/agent-identities`).send({ id: identityId, name: 'MCP Runner', ownerId: 'local-operator', mode: 'read' }).expect(201);
    await human.post(`/api/mist/workspaces/${wsId}/agent-identities/${identityId}/issue`).send({ requestId: randomUUID(), version: 1 }).expect(200);
    const createdTask = (await human.post(`/api/mist/workspaces/${wsId}/agent-tasks`).send({
      requestId: randomUUID(), identityId, name: 'Durable MCP Revoke Test', instructions: 'Check orders',
    }).expect(201)).body.item;
    const issuedControl = (await human.post(`/api/mist/workspaces/${wsId}/agent-tasks/${createdTask.id}/issue`).send({
      requestId: randomUUID(), version: createdTask.version,
    }).expect(200)).body;
    const controlToken: string = issuedControl.token;

    // 1) DELETE /api/mist/mcp with bmc1_ missing Mcp-Session-Id -> 400
    await request(app)
      .delete('/api/mist/mcp')
      .set('x-bambook-task-control', controlToken)
      .set('MCP-Protocol-Version', '2025-06-18')
      .expect(400);

    // 2) Initialize session, then DELETE /api/mist/mcp with Mcp-Session-Id -> 204 & durable revocation in DB
    const initRes = await request(app)
      .post('/api/mist/mcp')
      .set('x-bambook-task-control', controlToken)
      .set('MCP-Protocol-Version', '2025-06-18')
      .send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } })
      .expect(200);
    const sessionId = initRes.headers['mcp-session-id'];
    expect(sessionId).toMatch(/^bms1_/);

    await request(app)
      .delete('/api/mist/mcp')
      .set('x-bambook-task-control', controlToken)
      .set('MCP-Protocol-Version', '2025-06-18')
      .set('Mcp-Session-Id', sessionId)
      .expect(204);

    // 3) Simulate process restart by spinning up a brand-new server instance against the SAME persisted local DB
    const restartedApp = createMistServer(undefined, { local: createMistLocalRuntime({ directory: dir }) });
    const reviveRes = await request(restartedApp)
      .post('/api/mist/mcp')
      .set('x-bambook-task-control', controlToken)
      .set('MCP-Protocol-Version', '2025-06-18')
      .set('Mcp-Session-Id', sessionId)
      .send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    expect(reviveRes.status).toBe(401);

    // Unused imports check guard (verify direct unit APIs also exist)
    expect(typeof assertTaskControl).toBe('function');
    expect(typeof createTask).toBe('function');
    expect(typeof issueTaskControl).toBe('function');
    expect(typeof releaseTaskSession).toBe('function');
    expect(typeof taskRecord).toBe('function');
  });

  it('[H2 P2-1 / G2 P2-3] resolveReviewDecisionSignatures preserves both first and second signer signatures across pending, approved, and rejected multi-level payment reviews', () => {
    const task: any = {
      id: 'payment:pr-1',
      kind: 'payment',
      entityId: 'pr-1',
      requesterId: 'u-sales',
      reviewerIds: ['u-boss'],
      status: 'pending',
    };
    const state: any = {
      payables: {
        requests: [{
          id: 'pr-1',
          requesterId: 'u-sales',
          reviewerIds: ['u-mgr', 'u-boss'],
          state: 'pending',
          tier: { levels: [{ level: 'department', reviewerIds: ['u-mgr'] }, { level: 'executive', reviewerIds: ['u-boss'] }] },
          approvals: [{ level: 'department', actorId: 'u-mgr', actor: 'Manager', at: '2026-12-27T01:00:00Z', decision: 'approved', note: 'L1 ok' }],
        }],
      },
      decisionSignatures: [
        { id: 'sig-1', commandType: 'payable.request.decide', entityId: 'pr-1', decision: 'approved', fileId: 'file-sig-1', actorId: 'u-mgr', actor: 'Manager', at: '2026-12-27T01:00:00Z', requestId: 'req-1', reviewId: 'payment:pr-1' },
      ],
    };

    // Pending (after level 1 signed): L1 signature is already resolved
    const pendingSigs = resolveReviewDecisionSignatures(state, task, [task]);
    expect(pendingSigs.map(s => s.fileId)).toEqual(['file-sig-1']);

    // Approved (after level 2 signed): both L1 and L2 signatures are returned in approval order
    state.payables.requests[0].state = 'approved';
    state.payables.requests[0].approvals.push({ level: 'executive', actorId: 'u-boss', actor: 'Boss', at: '2026-12-27T02:00:00Z', decision: 'approved', note: 'L2 ok' });
    state.payables.requests[0].decision = { actorId: 'u-boss', actor: 'Boss', at: '2026-12-27T02:00:00Z', decision: 'approved', note: 'L2 ok' };
    state.decisionSignatures.push({ id: 'sig-2', commandType: 'payable.request.decide', entityId: 'pr-1', decision: 'approved', fileId: 'file-sig-2', actorId: 'u-boss', actor: 'Boss', at: '2026-12-27T02:00:00Z', requestId: 'req-2', reviewId: 'payment:pr-1' });
    task.status = 'approved';
    const approvedSigs = resolveReviewDecisionSignatures(state, task, [task]);
    expect(approvedSigs.map(s => s.fileId)).toEqual(['file-sig-1', 'file-sig-2']);

    // Rejected at L2: L1 approved signature remains retrievable for audit trail
    state.payables.requests[0].state = 'rejected';
    state.payables.requests[0].approvals[1].decision = 'rejected';
    state.payables.requests[0].decision.decision = 'rejected';
    task.status = 'rejected';
    const rejectedSigs = resolveReviewDecisionSignatures(state, task, [task]);
    expect(rejectedSigs.map(s => s.fileId)).toEqual(['file-sig-1']);
  });

  it('[H2 P2-2 / G2 P2-4] finance.importReceipts allows two same-batch empty-ref rows, blocks duplicate against already-persisted empty-ref receipt without confirmDuplicateEmptyRef, and allows with explicit confirm', () => {
    let seq = 1;
    const ctx: any = { actorId: 'u-fin', actorName: 'Finance', now: '2026-12-27T04:00:00Z', id: () => `id-${seq++}` };
    let state = createMistState(ctx);
    state.receipts = [];

    // 1) Same batch with two identical empty-ref rows still succeeds (preserves existing contract)
    const first = applyMistCommand(state, {
      type: 'finance.importReceipts',
      payload: {
        receipts: [
          { date: '2026-12-26', payer: 'Demo Buyer', amount: 1000, currency: 'USD', ref: '' },
          { date: '2026-12-26', payer: 'Demo Buyer', amount: 1000, currency: 'USD', ref: '' },
        ],
      },
    }, ctx);
    state = first.state;
    expect(first.result).toEqual({ imported: 2, skipped: 0 });
    expect(state.receipts).toHaveLength(2);

    // 2) Re-importing same empty-ref receipt against persisted state requires explicit confirmation
    expect(() => applyMistCommand(state, {
      type: 'finance.importReceipts',
      payload: {
        receipts: [{ date: '2026-12-26', payer: 'Demo Buyer', amount: 1000, currency: 'USD', ref: '' }],
      },
    }, ctx)).toThrow(/核实后勾选确认/);
    expect(state.receipts).toHaveLength(2);

    // 3) Explicit confirmDuplicateEmptyRef: true allows intentional distinct deposit
    const confirmed = applyMistCommand(state, {
      type: 'finance.importReceipts',
      payload: {
        confirmDuplicateEmptyRef: true,
        receipts: [{ date: '2026-12-26', payer: 'Demo Buyer', amount: 1000, currency: 'USD', ref: '' }],
      },
    }, ctx);
    state = confirmed.state;
    expect(confirmed.result).toEqual({ imported: 1, skipped: 0 });
    expect(state.receipts).toHaveLength(3);
  });
});
