import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createMistLocalRuntime } from '../local';
import { createMistServer } from '../server';
import { MistApiError } from '../errors';
import { createMistState } from '../../shared/mistWorkspace';
import { applyEmailCommand } from '../../shared/mistEmail';
import {
  dueMailState,
  MAIL_STATE_FIELD,
  MAIL_STATE_HASH,
  MAIL_STATE_LIMIT,
  MAIL_STATE_PREFIX,
  mailStateRecords,
  taskHasPendingMail,
  type MailStateRecord,
} from './stateQueue';
import type { MailTransport } from './transport';
import { SERVICE_KEY_HEADER } from '../agentIdentities';
import { TASK_HEADER } from '../agentTasks';

const publicMailHost = async () => ['93.184.216.34'];

type Row = { uid: number; raw: Buffer; seen: boolean; starred: boolean };
class StubMailbox {
  boxes: Record<string, Row[]> = { INBOX: [], Archive: [], Trash: [], Sent: [] };
  next: Record<string, number> = { INBOX: 1, Archive: 1, Trash: 1, Sent: 1 };
  validity = 7;
  flags = 0;
  moves = 0;
  folderCalls = 0;
  failFlag = false;
  dropReply = false;
  smtpCalls: Array<{ from: string; to: string[] }> = [];
  smtpOutcome: 'ok' | 'fail' | 'unknown' = 'ok';

  put(subject = 'Incoming') {
    const row = {
      uid: this.next.INBOX++,
      raw: Buffer.from(
        `From: Buyer <buyer@example.test>\r\nTo: staff@example.test\r\nSubject: ${subject}\r\nMessage-ID: <${randomUUID()}@example.test>\r\nDate: Sun, 1 Nov 2026 01:00:00 +0000\r\n\r\nOrder update ${subject}`,
      ),
      seen: false,
      starred: false,
    };
    this.boxes.INBOX.push(row);
    return row;
  }

  relocate(from: string, uid: number, to: string) {
    const row = this.boxes[from].find(r => r.uid === uid)!;
    this.boxes[from] = this.boxes[from].filter(r => r !== row);
    const copy = { ...row, uid: this.next[to]++ };
    this.boxes[to].push(copy);
    return copy.uid;
  }

  transport: MailTransport = {
    imap: async () => {
      let folder = 'INBOX';
      return {
        folders: async () => {
          this.folderCalls++;
          return Object.keys(this.boxes).map(p => ({ path: p, attribs: p === 'INBOX' ? [] : ['\\' + p] }));
        },
        open: async p => {
          folder = p;
          return { uidValidity: this.validity, uidNext: this.next[p] };
        },
        uidsAfter: async after => this.boxes[folder].filter(r => r.uid > after).map(r => r.uid),
        fetch: async ids => this.boxes[folder].filter(r => ids.includes(r.uid)),
        metadata: async ids =>
          this.boxes[folder].filter(r => ids.includes(r.uid)).map(r => ({ uid: r.uid, seen: r.seen, starred: r.starred })),
        updateFlag: async (uid, flag, value) => {
          this.flags++;
          if (this.failFlag) throw Object.assign(new Error('offline'), { code: 'ECONNRESET' });
          const row = this.boxes[folder].find(r => r.uid === uid)!;
          row[flag === 'read' ? 'seen' : 'starred'] = value;
        },
        canMove: () => true,
        move: async (uid, to) => {
          this.moves++;
          const id = this.relocate(folder, uid, to);
          if (this.dropReply) {
            this.dropReply = false;
            throw Object.assign(new Error('reply lost'), { code: 'ECONNRESET' });
          }
          return id;
        },
        searchMessageId: async id => this.boxes[folder].filter(r => r.raw.includes(id)).map(r => r.uid),
        hasMessageId: async id => this.boxes[folder].some(r => r.raw.includes(id)),
        append: async () => {},
        close: async () => {},
      };
    },
    smtpVerify: async () => {},
    smtpSend: async (_target, _secret, _insecure, envelope) => {
      this.smtpCalls.push({ from: envelope.from, to: [...envelope.to] });
      if (this.smtpOutcome === 'fail') {
        throw Object.assign(new Error('550 Mailbox rejected'), {
          mailStage: 'send',
          mailReplied: true,
          responseCode: 550,
          response: '550 Mailbox rejected',
        });
      }
      if (this.smtpOutcome === 'unknown') {
        throw Object.assign(new Error('Connection closed unexpectedly'), { code: 'ECONNRESET' });
      }
      return { response: '250 OK', accepted: envelope.to, rejected: [] };
    },
  };
}

let directory: string;
const workers: Array<{ stop(): Promise<void> }> = [];

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'mist-w34-mail-'));
  vi.stubEnv('MIST_LOCAL_WORKSPACE', '1');
  vi.stubEnv('NODE_ENV', 'test');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-11-01T01:00:00Z');
});

afterEach(async () => {
  await Promise.all(workers.splice(0).map(w => w.stop()));
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

async function loginAs(app: ReturnType<typeof createMistServer>, profileId: string, workspaceId = 'default') {
  const client = request.agent(app);
  await client.get('/api/mist/session').expect(200);
  await client.post('/api/mist/session').send({ profileId }).expect(200);
  const read = async () => (await client.get(`/api/mist/workspaces/${workspaceId}`).expect(200)).body.workspace;
  const command = async (type: string, payload: any, status = 200) => {
    const w = await read();
    return client
      .post(`/api/mist/workspaces/${w.id}/commands`)
      .send({ requestId: randomUUID(), expectedRevision: w.revision, command: { type, payload } })
      .expect(status);
  };
  return { client, read, command };
}

async function createAccount(
  actor: Awaited<ReturnType<typeof loginAs>>,
  opts: { address: string; displayName: string; kind?: 'personal' | 'shared'; memberIds?: string[] },
) {
  const created = await actor.command('email.account.save', {
    input: {
      address: opts.address,
      displayName: opts.displayName,
      kind: opts.kind ?? 'personal',
      memberIds: opts.memberIds ?? [],
      aliases: [],
      signature: '',
      transport: {
        imapHost: 'mail.test',
        imapPort: 993,
        imapSecure: true,
        smtpHost: 'mail.test',
        smtpPort: 465,
        smtpSecure: true,
        username: opts.address,
      },
    },
  });
  const accountId = created.body.receipt.result.id as string;
  const workspaceId = created.body.workspace.id as string;
  await actor.client
    .put(`/api/mist/workspaces/${workspaceId}/email/accounts/${accountId}/credential`)
    .send({ password: 'synthetic' })
    .expect(200);
  return { accountId, workspaceId };
}

async function setupFixture(box = new StubMailbox()) {
  const local = createMistLocalRuntime({ directory });
  const app = createMistServer(undefined, {
    local,
    mailResolve: publicMailHost,
    mailTransport: box.transport,
    mailReceive: { tickMs: 3_600_000 },
  });
  const worker = app.locals.mailStateWorker;
  workers.push(worker);
  vi.spyOn(worker, 'wake').mockImplementation(() => {});
  worker.start();

  const owner = await loginAs(app, 'local-operator');
  const rootWs = await owner.read();
  const workspaceId = rootWs.id as string;
  for (const member of ['demo-sales', 'demo-buyer', 'demo-admin']) {
    const cur = await owner.read();
    await owner.client
      .post(`/api/mist/workspaces/${workspaceId}/members`)
      .send({ requestId: randomUUID(), expectedRevision: cur.revision, action: 'add', account: member })
      .expect(200);
  }
  const sales = await loginAs(app, 'demo-sales', workspaceId);
  const { accountId } = await createAccount(sales, {
    address: 'sales@example.test',
    displayName: '业务个人邮箱',
  });
  const base = `/api/mist/workspaces/${workspaceId}/email`;
  const sync = async (accId = accountId, client = sales.client) =>
    client.post(`${base}/accounts/${accId}/sync`).send({}).expect(200);
  const messages = async (accId = accountId) =>
    (await sales.read()).state.email.messages.filter((m: any) => m.accountId === accId);
  const allStateRecords = async (wsId = workspaceId): Promise<MailStateRecord[]> => {
    const rows = await local.database.mistCommandReceipt.findMany({
      where: { workspaceId: wsId, inputHash: MAIL_STATE_HASH },
    });
    return rows.map((r: any) => r.result?.[MAIL_STATE_FIELD]).filter(Boolean);
  };

  return { app, local, worker, box, owner, sales, accountId, workspaceId, base, sync, messages, allStateRecords };
}

async function createAgentTask(f: Awaited<ReturnType<typeof setupFixture>>) {
  const base = `/api/mist/workspaces/${f.workspaceId}`;
  const id = randomUUID();
  const admin = await loginAs(f.app, 'demo-admin', f.workspaceId);
  await admin.client
    .post(`${base}/agent-identities`)
    .send({ id, name: 'W34邮件助理', ownerId: 'demo-sales', mode: 'operate' })
    .expect(201);
  const key = (
    await f.sales.client
      .post(`${base}/agent-identities/${id}/issue`)
      .send({ requestId: randomUUID(), version: 1 })
      .expect(200)
  ).body.token;
  const task = (
    await f.sales.client
      .post(`${base}/agent-tasks`)
      .send({ requestId: randomUUID(), identityId: id, name: '清理邮箱状态', instructions: '核对来信并处理状态。' })
      .expect(201)
  ).body.item;
  const grant = (
    await request(f.app)
      .post(`${base}/agent-tasks/${task.id}/claim`)
      .set(SERVICE_KEY_HEADER, key)
      .send({ requestId: randomUUID(), workerId: 'w34-worker' })
      .expect(200)
  ).body.token;
  const tool = async (name: string, args: any) => {
    const r = await request(f.app)
      .post('/api/mist/mcp')
      .set(TASK_HEADER, grant)
      .set('X-Bambook-Task-Operation', randomUUID())
      .send({ jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: { name, arguments: { workspaceId: f.workspaceId, ...args } } })
      .expect(200);
    return r.body.result;
  };
  return { task, tool };
}

async function seedMailStateRow(
  db: any,
  opts: {
    workspaceId: string;
    accountId: string;
    messageId: string;
    phase: MailStateRecord['phase'];
    field?: 'read' | 'starred' | 'folder';
    leaseId?: string;
    sourceTaskId?: string;
  },
) {
  const id = randomUUID();
  const now = Date.now();
  const operation =
    opts.field === 'folder'
      ? ({ kind: 'move', folder: 'trash' } as const)
      : ({ kind: 'flag', flag: opts.field ?? 'read', value: true } as const);
  const record: MailStateRecord = {
    schemaVersion: 1,
    id,
    workspaceId: opts.workspaceId,
    accountId: opts.accountId,
    messageId: opts.messageId,
    source: 1,
    sourceHash: 'seed-hash',
    initiatorId: 'demo-sales',
    authority: { userId: 'demo-sales', permissionCeiling: ['emails:read', 'emails:write'] } as any,
    authorizedAt: now,
    ...(opts.sourceTaskId ? { sourceTaskId: opts.sourceTaskId, sourceTasks: { [opts.sourceTaskId]: true as const } } : {}),
    operation,
    phase: opts.phase,
    version: 1,
    createdAt: new Date(now).toISOString(),
    nextRunAt: opts.phase === 'pending' || opts.phase === 'running' ? now : 0,
    failures: opts.phase === 'failed' || opts.phase === 'blocked' ? 1 : 0,
    ...(opts.leaseId ? { leaseId: opts.leaseId } : {}),
  };
  await db.mistCommandReceipt.create({
    data: {
      id: randomUUID(),
      workspaceId: opts.workspaceId,
      requestId: MAIL_STATE_PREFIX + id,
      actorId: record.initiatorId,
      inputHash: MAIL_STATE_HASH,
      expectedRevision: 0,
      createdAt: new Date(record.createdAt),
      result: { revision: 0, [MAIL_STATE_FIELD]: record },
    },
  });
  return record;
}

describe('W34 Track 1: email.purge state queue convergence, worker null-ref safety & cross-mailbox draft send', () => {
  it('supersedes all active MailStateRecord phases (pending/running/failed/unknown/blocked) on email.purge without touching other messages, accounts or workspaces', async () => {
    const f = await setupFixture();
    f.box.put('Purge-A');
    f.box.put('Purge-B');
    f.box.put('Keep-C');
    await f.sync();
    const msgs = await f.messages();
    expect(msgs).toHaveLength(3);
    const [m1, m2, m3] = msgs;

    // Move m1 and m2 to trash first (without running worker so move records remain active)
    await f.sales.command('email.move', { id: m1.id, folder: 'trash' });
    await f.sales.command('email.move', { id: m2.id, folder: 'trash' });

    // Seed all active phases on purged messages + decoys on other message, other account, and other workspace
    const recFailed = await seedMailStateRow(f.local.database, {
      workspaceId: f.workspaceId,
      accountId: f.accountId,
      messageId: m1.id,
      phase: 'failed',
      field: 'read',
    });
    const recUnknown = await seedMailStateRow(f.local.database, {
      workspaceId: f.workspaceId,
      accountId: f.accountId,
      messageId: m1.id,
      phase: 'unknown',
      field: 'starred',
    });
    const recBlocked = await seedMailStateRow(f.local.database, {
      workspaceId: f.workspaceId,
      accountId: f.accountId,
      messageId: m2.id,
      phase: 'blocked',
      field: 'read',
    });
    const recRunning = await seedMailStateRow(f.local.database, {
      workspaceId: f.workspaceId,
      accountId: f.accountId,
      messageId: m2.id,
      phase: 'running',
      field: 'starred',
      leaseId: 'lease-active-1',
    });
    const keepOtherMsg = await seedMailStateRow(f.local.database, {
      workspaceId: f.workspaceId,
      accountId: f.accountId,
      messageId: m3.id,
      phase: 'failed',
      field: 'read',
    });
    const keepOtherAccount = await seedMailStateRow(f.local.database, {
      workspaceId: f.workspaceId,
      accountId: 'other-account-id',
      messageId: m1.id,
      phase: 'pending',
      field: 'read',
    });
    const keepOtherWorkspace = await seedMailStateRow(f.local.database, {
      workspaceId: 'other-workspace-id',
      accountId: f.accountId,
      messageId: m1.id,
      phase: 'pending',
      field: 'read',
    });

    const purged = await f.sales.command('email.purge', { ids: [m1.id, m2.id] });
    expect(purged.body.receipt.result.remoteQueued).toBeUndefined();

    const after = await f.allStateRecords();
    const byId = new Map(after.map(r => [r.id, r]));

    // All records for purged (workspaceId, accountId, m1/m2) are superseded with cleared lease and nextRunAt=0
    for (const r of after.filter(r => r.accountId === f.accountId && (r.messageId === m1.id || r.messageId === m2.id))) {
      expect(r.phase).toBe('superseded');
      expect(r.nextRunAt).toBe(0);
      expect(r.leaseId).toBeUndefined();
    }
    expect(byId.get(recFailed.id)?.phase).toBe('superseded');
    expect(byId.get(recUnknown.id)?.phase).toBe('superseded');
    expect(byId.get(recBlocked.id)?.phase).toBe('superseded');
    expect(byId.get(recRunning.id)?.phase).toBe('superseded');
    expect(byId.get(recRunning.id)?.leaseId).toBeUndefined();

    // Non-purged message in same account, different accountId, and different workspace stay untouched
    expect(byId.get(keepOtherMsg.id)?.phase).toBe('failed');
    expect(byId.get(keepOtherAccount.id)?.phase).toBe('pending');
    const otherWsRecords = await f.allStateRecords('other-workspace-id');
    expect(otherWsRecords.find(r => r.id === keepOtherWorkspace.id)?.phase).toBe('pending');

    // Active records for this workspace only contain the untouched ones
    const activeAfter = await mailStateRecords(f.local.database, f.workspaceId);
    expect(activeAfter.map(r => r.id).sort()).toEqual([keepOtherMsg.id, keepOtherAccount.id].sort());
  });

  it('releases the per-account MAIL_STATE_LIMIT (500) quota after email.purge so subsequent operations succeed', async () => {
    const f = await setupFixture();
    f.box.put('Trashed-One');
    f.box.put('Fresh-501');
    await f.sync();
    const [mTrash, mFresh] = await f.messages();

    // Move mTrash to trash -> creates 1 active MailStateRecord for accountId
    await f.sales.command('email.move', { id: mTrash.id, folder: 'trash' });

    // Fill remaining 499 slots to hit MAIL_STATE_LIMIT = 500
    for (let i = 0; i < MAIL_STATE_LIMIT - 1; i++) {
      await seedMailStateRow(f.local.database, {
        workspaceId: f.workspaceId,
        accountId: f.accountId,
        messageId: `other-msg-${i}`,
        phase: i % 3 === 0 ? 'failed' : i % 3 === 1 ? 'blocked' : 'unknown',
        field: 'read',
      });
    }

    // Attempting to enqueue a 501st operation on mFresh hits MAIL_STATE_LIMIT (409)
    const blocked = await f.sales.command('email.flag', { id: mFresh.id, flag: 'read', value: true }, 409);
    expect(blocked.body.error.code).toBe('MAIL_STATE_LIMIT');

    // Purging mTrash supersedes its active record and immediately frees quota (500 -> 499)
    await f.sales.command('email.purge', { ids: [mTrash.id] });

    // Now mFresh can be queued cleanly
    const ok = await f.sales.command('email.flag', { id: mFresh.id, flag: 'read', value: true }, 200);
    expect(ok.body.receipt.result.remoteQueued).toBe(true);
  });

  it('unblocks taskHasPendingMail and Agent task completion once purged messages release their active records', async () => {
    const f = await setupFixture();
    f.box.put('Agent-Msg-1');
    f.box.put('Agent-Msg-2');
    await f.sync();
    const [m1, m2] = await f.messages();
    const agent = await createAgentTask(f);

    // Agent marks both m1 and m2 read -> both create active task-linked MailStateRecords
    expect((await agent.tool('bambook_execute', { requestId: randomUUID(), command: { type: 'email.flag', payload: { id: m1.id, flag: 'read', value: true } } })).isError).not.toBe(true);
    expect((await agent.tool('bambook_execute', { requestId: randomUUID(), command: { type: 'email.flag', payload: { id: m2.id, flag: 'read', value: true } } })).isError).not.toBe(true);

    expect(await taskHasPendingMail(f.local.database, f.workspaceId, agent.task.id)).toBe(true);
    const blocked1 = await agent.tool('bambook_task', { action: 'finish', requestId: randomUUID(), outcome: 'succeeded', result: '完成' });
    expect(blocked1.isError).toBe(true);
    expect(JSON.stringify(blocked1)).toContain('请先核对待同步的邮箱操作');

    // Previewing email.purge (dryRun) must NOT unblock or mutate records
    await f.sales.command('email.move', { id: m1.id, folder: 'trash' });
    const delegated = (
      await f.sales.client
        .post('/api/mist/agent/delegations')
        .send({ mode: 'operate', workspaceId: f.workspaceId, id: randomUUID() })
        .expect(201)
    ).body.delegation;
    const preview = (
      await request(f.app)
        .post('/api/mist/mcp')
        .set('x-bambook-delegation', delegated.token)
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'bambook_preview',
            arguments: { workspaceId: f.workspaceId, command: { type: 'email.purge', payload: { ids: [m1.id] } } },
          },
        })
        .expect(200)
    ).body.result;
    expect(preview.isError).not.toBe(true);
    expect((await mailStateRecords(f.local.database, f.workspaceId)).some(r => r.messageId === m1.id)).toBe(true);

    // Purge m1 -> m2 still blocks task completion
    await f.sales.command('email.purge', { ids: [m1.id] });
    expect(await taskHasPendingMail(f.local.database, f.workspaceId, agent.task.id)).toBe(true);

    // Move & purge m2 -> taskHasPendingMail becomes false and Agent task finishes cleanly
    await f.sales.command('email.move', { id: m2.id, folder: 'trash' });
    await f.sales.command('email.purge', { ids: [m2.id] });
    expect(await taskHasPendingMail(f.local.database, f.workspaceId, agent.task.id)).toBe(false);

    const finished = await agent.tool('bambook_task', { action: 'finish', requestId: randomUUID(), outcome: 'succeeded', result: '已处理完毕' });
    expect(finished.isError).not.toBe(true);
    expect(finished.structuredContent.item.state).toBe('succeeded');
  });

  it('converges MistMailStateWorker cleanly on concurrent email.purge between claimMailState and openStateSession without TypeError or retry loops', async () => {
    const f = await setupFixture();
    f.box.put('Concurrent-Purge');
    await f.sync();
    const [m] = await f.messages();

    await f.sales.command('email.move', { id: m.id, folder: 'trash' });

    const mailService = (f.worker as any).mail;
    const realOpen = mailService.openStateSession.bind(mailService);
    let enteredOpen!: () => void;
    let releaseOpen!: () => void;
    const openStarted = new Promise<void>(resolve => {
      enteredOpen = resolve;
    });
    const openGate = new Promise<void>(resolve => {
      releaseOpen = resolve;
    });
    const openSpy = vi.spyOn(mailService, 'openStateSession').mockImplementationOnce(async (...args: any[]) => {
      enteredOpen();
      await openGate;
      return realOpen(...args);
    });

    f.box.folderCalls = 0;
    const ticking = f.worker.tick();
    await openStarted;

    // Concurrently purge m while worker already claimed the job and is entering openStateSession
    await f.sales.command('email.purge', { ids: [m.id] });
    releaseOpen();
    await ticking;

    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(f.box.folderCalls).toBe(0);
    expect(f.box.moves).toBe(0);
    expect(f.box.flags).toBe(0);

    // DB record stayed superseded (never downgraded to pending/blocked) and never re-runs
    const records = await f.allStateRecords();
    expect(records.every(r => r.phase === 'superseded')).toBe(true);
    expect(await dueMailState(f.local.database, Date.now() + 60 * 60_000, 10)).toEqual([]);

    for (let i = 0; i < 3; i++) {
      vi.setSystemTime(Date.now() + 31 * 60_000);
      await f.worker.tick();
    }
    expect(openSpy).toHaveBeenCalledTimes(1);
  });

  it('terminates MistMailStateWorker into blocked (nextRunAt=0) when connected state lacks message or message.remote, without 20-retry loops, while keeping transient ECONNRESET retryable', async () => {
    const f = await setupFixture();
    f.box.put('Missing-Local');
    f.box.put('Missing-Remote');
    f.box.put('Transient-Net');
    await f.sync();
    const [mMissing, mNoRemote, mTransient] = await f.messages();
    const mailService = (f.worker as any).mail;
    const realOpen = mailService.openStateSession.bind(mailService);

    // Case 1: connected.state omits mMissing (e.g. concurrent loss without pre-superseded receipt)
    await f.sales.command('email.flag', { id: mMissing.id, flag: 'starred', value: true });
    const spyMissing = vi.spyOn(mailService, 'openStateSession').mockImplementationOnce(async (...args: any[]) => {
      const res = await realOpen(...args);
      return {
        ...res,
        state: {
          ...res.state,
          email: { ...res.state.email, messages: res.state.email.messages.filter((row: any) => row.id !== mMissing.id) },
        },
      };
    });
    await f.worker.tick();
    expect(spyMissing).toHaveBeenCalledTimes(1);
    expect(f.box.flags).toBe(0);
    const missingRec = (await f.allStateRecords()).find(r => r.messageId === mMissing.id)!;
    expect(missingRec.phase).toBe('blocked');
    expect(missingRec.nextRunAt).toBe(0);
    expect(missingRec.failures).toBe(1);
    expect(missingRec.error).toBe('邮件不存在或已移除');

    // Advancing time & ticking repeatedly must NOT retry the blocked job
    for (let i = 0; i < 5; i++) {
      vi.setSystemTime(Date.now() + 31 * 60_000);
      await f.worker.tick();
    }
    expect(spyMissing).toHaveBeenCalledTimes(1);
    expect((await f.allStateRecords()).find(r => r.messageId === mMissing.id)!.failures).toBe(1);
    spyMissing.mockRestore();

    // Case 2: mNoRemote exists in connected.state but has remote=undefined
    await f.sales.command('email.flag', { id: mNoRemote.id, flag: 'starred', value: true });
    const spyNoRemote = vi.spyOn(mailService, 'openStateSession').mockImplementationOnce(async (...args: any[]) => {
      const res = await realOpen(...args);
      return {
        ...res,
        state: {
          ...res.state,
          email: {
            ...res.state.email,
            messages: res.state.email.messages.map((row: any) => (row.id === mNoRemote.id ? { ...row, remote: undefined } : row)),
          },
        },
      };
    });
    await f.worker.tick();
    expect(spyNoRemote).toHaveBeenCalledTimes(1);
    const noRemoteRec = (await f.allStateRecords()).find(r => r.messageId === mNoRemote.id)!;
    expect(noRemoteRec.phase).toBe('blocked');
    expect(noRemoteRec.nextRunAt).toBe(0);
    expect(noRemoteRec.failures).toBe(1);
    spyNoRemote.mockRestore();

    // Case 3: account removed PRECONDITION from openStateSession terminates into blocked (no 20-retry loop)
    await f.sales.command('email.flag', { id: mTransient.id, flag: 'starred', value: true });
    const spyPrecond = vi
      .spyOn(mailService, 'openStateSession')
      .mockRejectedValueOnce(new MistApiError('PRECONDITION', '该邮箱已移除', 422));
    await f.worker.tick();
    expect(spyPrecond).toHaveBeenCalledTimes(1);
    const precondRec = (await f.allStateRecords()).find(r => r.messageId === mTransient.id)!;
    expect(precondRec.phase).toBe('blocked');
    expect(precondRec.nextRunAt).toBe(0);
    spyPrecond.mockRestore();

    // Case 4: normal transient network error (ECONNRESET) still stays pending and recovers on retry
    await f.sales.command('email.flag', { id: mTransient.id, flag: 'read', value: true });
    f.box.failFlag = true;
    await f.worker.tick();
    const transientRec = (await f.allStateRecords()).find(
      r => r.messageId === mTransient.id && r.operation.kind === 'flag' && r.operation.flag === 'read',
    )!;
    expect(transientRec.phase).toBe('pending');
    expect(transientRec.nextRunAt).toBeGreaterThan(Date.now());

    f.box.failFlag = false;
    vi.setSystemTime(transientRec.nextRunAt + 1000);
    await f.worker.tick();
    const doneRec = (await f.allStateRecords()).find(r => r.id === transientRec.id)!;
    expect(doneRec.phase).toBe('done');
  });

  it('allows direct send of an existing draft after switching to another accessible mailbox and deletes the original draft on delivery', async () => {
    const f = await setupFixture();
    const { accountId: sharedAccId } = await createAccount(f.owner, {
      address: 'orders@example.test',
      displayName: '订单共享邮箱',
      kind: 'shared',
      memberIds: ['demo-sales'],
    });

    // Save draft under personal mailbox A
    const saved = await f.sales.command('email.draft.save', {
      input: {
        accountId: f.accountId,
        from: 'sales@example.test',
        to: 'buyer@partner.test',
        cc: '',
        bcc: '',
        subject: '跨邮箱草稿直发',
        body: '报价详情如下',
        template: '',
        links: [],
        fileIds: [],
      },
    });
    const draftId = saved.body.receipt.result.id as string;

    // Directly send the draft using accessible shared mailbox B WITHOUT re-saving the draft first
    const sent = await f.sales.client
      .post(`${f.base}/sends`)
      .send({
        requestKey: 'cross-send-key-0001',
        draftId,
        input: {
          accountId: sharedAccId,
          from: 'orders@example.test',
          to: 'buyer@partner.test',
          cc: '',
          bcc: '',
          subject: '跨邮箱草稿直发',
          body: '报价详情如下',
          template: '',
          links: [],
          fileIds: [],
        },
      })
      .expect(200);

    expect(sent.body.send.status).toBe('sent');
    expect(f.box.smtpCalls).toHaveLength(1);
    expect(f.box.smtpCalls[0]).toEqual({ from: 'orders@example.test', to: ['buyer@partner.test'] });

    const ws = await f.sales.read();
    // Original draft under mailbox A is cleaned up after delivery
    expect(ws.state.email.drafts.some((d: any) => d.id === draftId)).toBe(false);
    // Sent copy is recorded under target mailbox B
    const sentMsg = ws.state.email.messages.find((m: any) => m.folder === 'sent' && m.subject === '跨邮箱草稿直发');
    expect(sentMsg).toBeDefined();
    expect(sentMsg.accountId).toBe(sharedAccId);
    expect(sentMsg.from.address).toBe('orders@example.test');
  });

  it('rejects cross-user theft of an inaccessible draft (404) and unauthorized target mailboxes', async () => {
    const f = await setupFixture();
    const buyer = await loginAs(f.app, 'demo-buyer', f.workspaceId);

    const { accountId: buyerAccId } = await createAccount(buyer, {
      address: 'buyer-own@example.test',
      displayName: '采购个人邮箱',
    });
    const { accountId: salesOnlySharedId } = await createAccount(f.owner, {
      address: 'sales-shared@example.test',
      displayName: '仅业务共享邮箱',
      kind: 'shared',
      memberIds: ['demo-sales'],
    });

    // demo-sales creates a private draft in personal mailbox & a draft in sales-only shared mailbox
    const aliceDraftId = (
      await f.sales.command('email.draft.save', {
        input: {
          accountId: f.accountId,
          from: 'sales@example.test',
          to: 'vip@client.test',
          cc: '',
          bcc: '',
          subject: '私密报价草稿',
          body: '底价机密',
          template: '',
          links: [],
          fileIds: [],
        },
      })
    ).body.receipt.result.id as string;

    const sharedDraftId = (
      await f.sales.command('email.draft.save', {
        input: {
          accountId: salesOnlySharedId,
          from: 'sales-shared@example.test',
          to: 'vip@client.test',
          cc: '',
          bcc: '',
          subject: '共享草稿',
          body: '仅授权成员可见',
          template: '',
          links: [],
          fileIds: [],
        },
      })
    ).body.receipt.result.id as string;

    // Attack 1: demo-buyer tries to steal/delete demo-sales's private draft by sending via buyer's own valid mailbox
    const theft1 = await buyer.client
      .post(`${f.base}/sends`)
      .send({
        requestKey: 'theft-attempt-0001',
        draftId: aliceDraftId,
        input: {
          accountId: buyerAccId,
          from: 'buyer-own@example.test',
          to: 'attacker@evil.test',
          cc: '',
          bcc: '',
          subject: '盗发',
          body: '窃取',
          template: '',
          links: [],
          fileIds: [],
        },
      })
      .expect(404);
    expect(theft1.body.error.code).toBe('NOT_FOUND');

    // Attack 2: demo-buyer tries to steal draft from a shared mailbox where buyer is NOT a member
    const theft2 = await buyer.client
      .post(`${f.base}/sends`)
      .send({
        requestKey: 'theft-attempt-0002',
        draftId: sharedDraftId,
        input: {
          accountId: buyerAccId,
          from: 'buyer-own@example.test',
          to: 'attacker@evil.test',
          cc: '',
          bcc: '',
          subject: '盗发共享',
          body: '窃取',
          template: '',
          links: [],
          fileIds: [],
        },
      })
      .expect(404);
    expect(theft2.body.error.code).toBe('NOT_FOUND');

    // Attack 3: demo-buyer saves own draft, tries to send via demo-sales's mailbox
    const buyerDraftId = (
      await buyer.command('email.draft.save', {
        input: {
          accountId: buyerAccId,
          from: 'buyer-own@example.test',
          to: 'supplier@mill.test',
          cc: '',
          bcc: '',
          subject: '采购草稿',
          body: '询价',
          template: '',
          links: [],
          fileIds: [],
        },
      })
    ).body.receipt.result.id as string;

    await buyer.client
      .post(`${f.base}/sends`)
      .send({
        requestKey: 'theft-attempt-0003',
        draftId: buyerDraftId,
        input: {
          accountId: f.accountId,
          from: 'sales@example.test',
          to: 'supplier@mill.test',
          cc: '',
          bcc: '',
          subject: '借号发送',
          body: '越权',
          template: '',
          links: [],
          fileIds: [],
        },
      })
      .expect(404);

    // Zero SMTP deliveries occurred and Alice's drafts remain completely intact
    expect(f.box.smtpCalls).toHaveLength(0);
    const salesState = (await f.sales.read()).state;
    expect(salesState.email.drafts.some((d: any) => d.id === aliceDraftId)).toBe(true);
    expect(salesState.email.drafts.some((d: any) => d.id === sharedDraftId)).toBe(true);
  });

  it('prevents double-send when switching mailbox on a draft with an unresolved unknown send, and supersedes a prior failed send across mailboxes', async () => {
    const f = await setupFixture();
    const { accountId: accB } = await createAccount(f.sales, {
      address: 'sales-alt@example.test',
      displayName: '业务备用邮箱',
    });

    // 1. Draft D_unknown gets an uncertain send under mailbox A -> switching to mailbox B must fail with 409 SEND_PENDING_VERIFY
    const draftUnknown = (
      await f.sales.command('email.draft.save', {
        input: {
          accountId: f.accountId,
          from: 'sales@example.test',
          to: 'buyer@partner.test',
          cc: '',
          bcc: '',
          subject: '待核对草稿',
          body: '内容',
          template: '',
          links: [],
          fileIds: [],
        },
      })
    ).body.receipt.result.id as string;

    f.box.smtpOutcome = 'unknown';
    const firstUnknown = await f.sales.client
      .post(`${f.base}/sends`)
      .send({
        requestKey: 'unknown-send-0001',
        draftId: draftUnknown,
        input: {
          accountId: f.accountId,
          from: 'sales@example.test',
          to: 'buyer@partner.test',
          cc: '',
          bcc: '',
          subject: '待核对草稿',
          body: '内容',
          template: '',
          links: [],
          fileIds: [],
        },
      })
      .expect(200);
    expect(firstUnknown.body.send.status).toBe('unknown');

    f.box.smtpOutcome = 'ok';
    const blockedSwitch = await f.sales.client
      .post(`${f.base}/sends`)
      .send({
        requestKey: 'unknown-send-switch-0002',
        draftId: draftUnknown,
        input: {
          accountId: accB,
          from: 'sales-alt@example.test',
          to: 'buyer@partner.test',
          cc: '',
          bcc: '',
          subject: '待核对草稿',
          body: '内容',
          template: '',
          links: [],
          fileIds: [],
        },
      })
      .expect(409);
    expect(blockedSwitch.body.error.code).toBe('SEND_PENDING_VERIFY');

    // 2. Draft D_failed fails deterministically under mailbox A -> switching to mailbox B succeeds & supersedes old failed record
    const draftFailed = (
      await f.sales.command('email.draft.save', {
        input: {
          accountId: f.accountId,
          from: 'sales@example.test',
          to: 'buyer@partner.test',
          cc: '',
          bcc: '',
          subject: '失败切箱重发草稿',
          body: '正文',
          template: '',
          links: [],
          fileIds: [],
        },
      })
    ).body.receipt.result.id as string;

    f.box.smtpOutcome = 'fail';
    const failedSend = await f.sales.client
      .post(`${f.base}/sends`)
      .send({
        requestKey: 'failed-send-0001',
        draftId: draftFailed,
        input: {
          accountId: f.accountId,
          from: 'sales@example.test',
          to: 'buyer@partner.test',
          cc: '',
          bcc: '',
          subject: '失败切箱重发草稿',
          body: '正文',
          template: '',
          links: [],
          fileIds: [],
        },
      })
      .expect(200);
    expect(failedSend.body.send.status).toBe('failed');

    f.box.smtpOutcome = 'ok';
    const recoveredSend = await f.sales.client
      .post(`${f.base}/sends`)
      .send({
        requestKey: 'failed-send-switch-0002',
        draftId: draftFailed,
        input: {
          accountId: accB,
          from: 'sales-alt@example.test',
          to: 'buyer@partner.test',
          cc: '',
          bcc: '',
          subject: '失败切箱重发草稿',
          body: '正文',
          template: '',
          links: [],
          fileIds: [],
        },
      })
      .expect(200);
    expect(recoveredSend.body.send.status).toBe('sent');

    const ws = await f.sales.read();
    expect(ws.state.email.drafts.some((d: any) => d.id === draftFailed)).toBe(false);
    const oldFailed = ws.state.email.sends.find((s: any) => s.id === failedSend.body.send.id);
    expect(oldFailed.supersededById).toBe(recoveredSend.body.send.id);
  });

  it('fails closed (404) in both email.draft.save and beginSend when a draft references a missing account', () => {
    let seq = 0;
    const ctx = { id: () => `id-${++seq}`, now: '2026-11-01T01:00:00Z', actorName: '顾言', actorId: 'sales' };
    const state = createMistState(ctx, 'empty');
    state.email.accounts.push({
      id: 'acc-valid',
      address: 'sales@example.test',
      displayName: '业务',
      kind: 'personal',
      ownerId: 'sales',
      ownerName: '顾言',
      memberIds: [],
      memberNames: [],
      aliases: [],
      signature: '',
      connection: 'connected',
      credentialSet: true,
      lastSyncAt: null,
      failedFolders: [],
      example: false,
    });
    state.email.drafts.push({
      id: 'draft-orphan',
      accountId: 'acc-ghost-missing',
      from: 'ghost@example.test',
      to: 'buyer@partner.test',
      cc: '',
      bcc: '',
      subject: '孤儿草稿',
      body: '内容',
      template: '',
      links: [],
      fileIds: [],
      createdAt: ctx.now,
      updatedAt: ctx.now,
      updatedBy: '未知',
    });

    const input = {
      accountId: 'acc-valid',
      from: 'sales@example.test',
      to: 'buyer@partner.test',
      cc: '',
      bcc: '',
      subject: '改绑',
      body: '内容',
      template: '',
      links: [],
      fileIds: [],
    };

    expect(() =>
      applyEmailCommand(state, { type: 'email.draft.save', payload: { id: 'draft-orphan', input } }, ctx),
    ).toThrow(/草稿不存在或已删除/);

    expect(() =>
      applyEmailCommand(
        state,
        {
          type: 'email.server.send.begin',
          payload: { mode: 'new', requestKey: 'orphan-send-0001', draftId: 'draft-orphan', input, messageId: '<m1@example.test>' },
        },
        ctx,
      ),
    ).toThrow(/草稿不存在或已删除/);
  });
});
