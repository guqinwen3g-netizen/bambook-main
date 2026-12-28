import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as contract from '../../shared/mistWorkspace';
import { MistRepository, type MistContract } from '../repository';
import { MistPrivateFiles } from '../files';
import { createMistLocalRuntime } from '../local';
import { logger } from '../../lib/logger';
import { MistApiError } from '../errors';
import { MistMailCredentials, MailCredentialError } from './credentials';
import { MistMailService, MAIL_FETCH_MAX_BYTES, MAIL_UIDVALIDITY_RESET_BATCH } from './service';
import { MistMailReceiver } from './receiverWorker';
import { dueReceiving, RECEIVING_FIELD, RECEIVING_HASH, RECEIVING_PREFIX } from './receiverRegistry';
import { dueMailState, MAIL_STATE_FIELD, MAIL_STATE_HASH, MAIL_STATE_PREFIX } from './stateQueue';
import { observeMailState } from './stateProtocol';
import { MAIL_FETCH_BATCH_BYTES, type MailTransport } from './transport';

const PUBLIC_IP = async () => ['93.184.216.34'];
const TEST_ENV = { NODE_ENV: 'test', MIST_MAIL_ALLOW_PUBLIC_HOSTS: '1' };

async function makeFixture(transport: MailTransport, env: NodeJS.ProcessEnv = TEST_ENV, receiveOptions: ConstructorParameters<typeof MistMailService>[5] = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'w62-mail-'));
  const local = createMistLocalRuntime({ directory });
  await local.ready;
  const actor = await local.actorForProfile('demo-sales');
  const files = new MistPrivateFiles(path.join(directory, 'files'));
  const repo = new MistRepository(local.database, contract as MistContract, files, local.authorize);
  const creds = new MistMailCredentials(path.join(directory, 'creds'), undefined, env);
  const service = new MistMailService(repo, creds, transport, env, () => new Date(), receiveOptions, PUBLIC_IP);
  const ws = await repo.create(actor, { name: 'Mail Hardening Test', seed: 'demo' });
  const saved = await repo.execute(actor, ws.id, {
    requestId: randomUUID(),
    expectedRevision: ws.revision,
    command: {
      type: 'email.account.save',
      payload: {
        input: {
          address: 'sales@example.test',
          displayName: 'Sales',
          kind: 'personal',
          memberIds: [],
          aliases: [],
          signature: '',
          transport: {
            imapHost: 'mail.example.test',
            imapPort: 993,
            imapSecure: true,
            smtpHost: 'mail.example.test',
            smtpPort: 587,
            smtpSecure: false,
            username: 'sales@example.test',
          },
        },
      },
    },
  });
  const accountId = (saved.receipt as any).result.id as string;
  await service.bindCredential(actor, ws.id, accountId, 'test-password-123');
  return { directory, local, actor, repo, creds, service, wsId: ws.id, accountId };
}

function minimalRaw(subject: string, id: string): Buffer {
  return Buffer.from(
    `From: Buyer <buyer@example.org>\r\nTo: sales@example.test\r\nSubject: ${subject}\r\nMessage-ID: <${id}@example.org>\r\nDate: Mon, 01 Dec 2026 08:00:00 +0000\r\n\r\nHello world\r\n`,
  );
}

describe('Wave 62-C2 mail hardening regressions', () => {
  const dirs: string[] = [];
  beforeEach(() => {
    vi.stubEnv('MIST_LOCAL_WORKSPACE', '1');
    vi.stubEnv('NODE_ENV', 'test');
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  it('P1-3: dueReceiving and dueMailState paginate past >200 corrupt or leased head rows via keyset cursor', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const transport: MailTransport = {
      imap: async () => ({
        folders: async () => [{ path: 'INBOX', attribs: [] }],
        open: async () => ({ uidValidity: 1, uidNext: 1 }),
        uidsAfter: async () => [],
        fetch: async () => [],
        hasMessageId: async () => false,
        append: async () => undefined,
        close: async () => undefined,
      }),
      smtpVerify: async () => undefined,
      smtpSend: async (_c, _s, _i, e) => ({ response: '250 OK', accepted: e.to, rejected: [] }),
    };
    const f = await makeFixture(transport);
    dirs.push(f.directory);
    const now = Date.now();
    const baseTime = Date.parse('2020-01-01T00:00:00Z');

    // Insert 205 corrupt receiving rows and 205 corrupt mail-state rows older than valid rows.
    for (let i = 0; i < 205; i++) {
      const createdAt = new Date(baseTime + i * 1000);
      await f.local.database.mistCommandReceipt.create({
        data: {
          id: `corrupt-recv-${String(i).padStart(3, '0')}`,
          workspaceId: f.wsId,
          requestId: `${RECEIVING_PREFIX}bad-${i}`,
          actorId: 'wrong-actor',
          inputHash: RECEIVING_HASH,
          expectedRevision: 0,
          createdAt,
          result: {
            revision: 0,
            [RECEIVING_FIELD]: { schemaVersion: 1, workspaceId: f.wsId, accountId: `bad-${i}`, ownerId: 'other', enabled: true, nextRunAt: 0, version: 1 },
          },
        },
      });
      await f.local.database.mistCommandReceipt.create({
        data: {
          id: `corrupt-state-${String(i).padStart(3, '0')}`,
          workspaceId: f.wsId,
          requestId: `${MAIL_STATE_PREFIX}bad-${i}`,
          actorId: 'wrong-actor',
          inputHash: MAIL_STATE_HASH,
          expectedRevision: 0,
          createdAt,
          result: {
            revision: 0,
            [MAIL_STATE_FIELD]: { schemaVersion: 1, id: `bad-${i}`, workspaceId: f.wsId, accountId: f.accountId, messageId: 'm', phase: 'pending', nextRunAt: 0, version: 1, initiatorId: 'other' },
          },
        },
      });
    }

    const healthyRecvId = f.accountId;
    await f.local.database.mistCommandReceipt.create({
      data: {
        id: 'healthy-recv-row',
        workspaceId: f.wsId,
        requestId: `${RECEIVING_PREFIX}${healthyRecvId}`,
        actorId: f.actor.userId,
        inputHash: RECEIVING_HASH,
        expectedRevision: 0,
        createdAt: new Date(now - 5000),
        result: {
          revision: 0,
          [RECEIVING_FIELD]: {
            schemaVersion: 1,
            workspaceId: f.wsId,
            accountId: healthyRecvId,
            ownerId: f.actor.userId,
            sourceHash: 'src',
            version: 1,
            enabled: true,
            createdAt: new Date(now - 5000).toISOString(),
            authority: { ownerId: f.actor.userId, issuedAt: now - 5000, ceiling: ['emails:read', 'emails:write'] },
            nextRunAt: now - 1000,
            failures: 0,
            pending: 0,
          },
        },
      },
    });
    await f.local.database.mistCommandReceipt.create({
      data: {
        id: 'healthy-state-row',
        workspaceId: f.wsId,
        requestId: `${MAIL_STATE_PREFIX}good-1`,
        actorId: f.actor.userId,
        inputHash: MAIL_STATE_HASH,
        expectedRevision: 0,
        createdAt: new Date(now - 5000),
        result: {
          revision: 0,
          [MAIL_STATE_FIELD]: {
            schemaVersion: 1,
            id: 'good-1',
            workspaceId: f.wsId,
            accountId: f.accountId,
            messageId: 'msg-1',
            source: 1,
            sourceHash: 'src',
            initiatorId: f.actor.userId,
            authority: { userId: f.actor.userId },
            authorizedAt: now - 5000,
            operation: { kind: 'flag', flag: 'read', value: true },
            phase: 'pending',
            version: 1,
            createdAt: new Date(now - 5000).toISOString(),
            nextRunAt: now - 1000,
            failures: 0,
          },
        },
      },
    });

    // Cyclic keyset scan advances past all 205 corrupt head rows across bounded ticks (never permanently starved).
    let recvJobs: Awaited<ReturnType<typeof dueReceiving>> = [];
    for (let tick = 0; tick < 5 && !recvJobs.length; tick++) {
      recvJobs = await dueReceiving(f.local.database, now, 2);
    }
    expect(recvJobs.map(j => j.accountId)).toEqual([healthyRecvId]);

    let stateJobs: Awaited<ReturnType<typeof dueMailState>> = [];
    for (let tick = 0; tick < 5 && !stateJobs.length; tick++) {
      stateJobs = await dueMailState(f.local.database, now, 2);
    }
    expect(stateJobs.map(j => j.id)).toEqual(['good-1']);
    expect(warn).toHaveBeenCalled();
  });

  it('P1-4 / W70: transient key/IO credential errors keep retrying, while permanent decrypt/corrupt/plain-forbidden errors block immediately', async () => {
    const transport: MailTransport = {
      imap: async () => ({
        folders: async () => [{ path: 'INBOX', attribs: [] }],
        open: async () => ({ uidValidity: 1, uidNext: 1 }),
        uidsAfter: async () => [],
        fetch: async () => [],
        hasMessageId: async () => false,
        append: async () => undefined,
        close: async () => undefined,
      }),
      smtpVerify: async () => undefined,
      smtpSend: async (_c, _s, _i, e) => ({ response: '250 OK', accepted: e.to, rejected: [] }),
    };
    const f = await makeFixture(transport);
    dirs.push(f.directory);

    for (const err of [
      new MailCredentialError('MAIL_CREDENTIAL_KEY_MISSING', 'key missing'),
      new MailCredentialError('MAIL_CREDENTIAL_STORE_UNAVAILABLE', 'store unavailable'),
      Object.assign(new Error('io error'), { code: 'EACCES' }),
    ]) {
      vi.spyOn(f.creds, 'load').mockRejectedValueOnce(err);
      const finishSpy = vi.spyOn(f.repo, 'finishMailSync');
      await expect(f.service.sync(f.actor, f.wsId, f.accountId)).rejects.toMatchObject({ code: err.code });
      expect(finishSpy).toHaveBeenCalled();
      expect(finishSpy.mock.calls.at(-1)![1].block).toBe(false);
      finishSpy.mockRestore();
    }

    for (const err of [
      new MailCredentialError('MAIL_CREDENTIAL_DECRYPT_FAILED', 'decrypt fail'),
      new MailCredentialError('MAIL_CREDENTIAL_CORRUPT', 'corrupt'),
      new MailCredentialError('MAIL_CREDENTIAL_PLAIN_FORBIDDEN', 'plain forbidden'),
    ]) {
      vi.spyOn(f.creds, 'load').mockRejectedValueOnce(err);
      const finishSpy = vi.spyOn(f.repo, 'finishMailSync');
      await expect(f.service.sync(f.actor, f.wsId, f.accountId)).rejects.toMatchObject({ code: err.code });
      expect(finishSpy).toHaveBeenCalled();
      expect(finishSpy.mock.calls.at(-1)![1].block).toBe(true);
      finishSpy.mockRestore();
    }

    const blockSpy = vi.spyOn(f.repo, 'blockMailReceiving');
    const onError = vi.fn();
    const transientReceiver = new MistMailReceiver(
      f.repo,
      {
        sync: vi.fn().mockRejectedValue(Object.assign(new MailCredentialError('MAIL_CREDENTIAL_KEY_MISSING', 'missing key'), { status: 500 })),
      } as any,
      { onError },
    );
    await (transientReceiver as any).perform(
      { workspaceId: f.wsId, accountId: f.accountId, version: 1, authority: { ownerId: f.actor.userId, issuedAt: Date.now(), ceiling: ['emails:read', 'emails:write'] } },
      new AbortController().signal,
    );
    expect(blockSpy).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith('MAIL_RECEIVING_RUN_FAILED');

    const permanentReceiver = new MistMailReceiver(
      f.repo,
      {
        sync: vi.fn().mockRejectedValue(new MailCredentialError('MAIL_CREDENTIAL_DECRYPT_FAILED', 'bad key')),
      } as any,
      { onError },
    );
    await (permanentReceiver as any).perform(
      { workspaceId: f.wsId, accountId: f.accountId, version: 1, authority: { ownerId: f.actor.userId, issuedAt: Date.now(), ceiling: ['emails:read', 'emails:write'] } },
      new AbortController().signal,
    );
    expect(blockSpy).toHaveBeenCalledOnce();
  });

  it('P2-10: lied RFC822.SIZE multi-UID fetch falls back to per-UID fetch, skips oversized item, and advances lastUid', async () => {
    let fetchCalls = 0;
    const makeSession = () => ({
      folders: async () => [{ path: 'INBOX', attribs: [] }],
      open: async () => ({ uidValidity: 11, uidNext: 3 }),
      uidsAfter: async () => [1, 2],
      fetch: async (uids: number[]) => {
        fetchCalls++;
        if (uids.length > 1) {
          throw Object.assign(new Error('Raw fetch budget exceeded'), { code: 'MAIL_MESSAGE_TOO_LARGE' });
        }
        if (uids[0] === 1) {
          return [{ uid: 1, seen: false, starred: false, raw: Buffer.alloc(0), size: MAIL_FETCH_MAX_BYTES + 1, omitted: '邮件原件超过 64MiB 上限，未下载正文与附件，请在原邮箱中查看' }];
        }
        return [{ uid: 2, seen: false, starred: false, raw: minimalRaw('Healthy follow-up', 'uid-2') }];
      },
      hasMessageId: async () => false,
      append: async () => undefined,
      close: async () => undefined,
    });
    const transport: MailTransport = {
      imap: async () => makeSession(),
      smtpVerify: async () => undefined,
      smtpSend: async (_c, _s, _i, e) => ({ response: '250 OK', accepted: e.to, rejected: [] }),
    };
    const f = await makeFixture(transport);
    dirs.push(f.directory);

    const synced = await f.service.sync(f.actor, f.wsId, f.accountId);
    expect(fetchCalls).toBe(3); // [1,2] -> [1] -> [2]
    const account = synced.workspace!.state.email.accounts.find(a => a.id === f.accountId)!;
    expect(account.folders?.find(x => x.remote === 'INBOX')?.lastUid).toBe(2);
    expect(synced.workspace!.state.email.messages.some(m => m.subject === 'Healthy follow-up')).toBe(true);
    expect(synced.workspace!.state.email.messages.some(m => m.subject.includes('64MiB'))).toBe(true);
  });

  it('Wave AC2-08: single oversized poison UID (batch.length === 1) degrades to omitted and advances lastUid without infinite retry', async () => {
    let fetchCalls = 0;
    let forceClosed = 0;
    const transport: MailTransport = {
      imap: async () => ({
        folders: async () => [{ path: 'INBOX', attribs: [] }],
        open: async () => ({ uidValidity: 12, uidNext: 102 }),
        uidsAfter: async () => [101],
        fetch: async () => {
          fetchCalls++;
          throw Object.assign(new Error('Raw fetch budget exceeded'), { code: 'MAIL_MESSAGE_TOO_LARGE' });
        },
        hasMessageId: async () => false,
        append: async () => undefined,
        close: async (force?: boolean) => { if (force) forceClosed++; },
      }),
      smtpVerify: async () => undefined,
      smtpSend: async (_c, _s, _i, e) => ({ response: '250 OK', accepted: e.to, rejected: [] }),
    };
    const f = await makeFixture(transport);
    dirs.push(f.directory);

    const synced = await f.service.sync(f.actor, f.wsId, f.accountId);
    expect(fetchCalls).toBe(1);
    expect(forceClosed).toBeGreaterThanOrEqual(1);
    const account = synced.workspace!.state.email.accounts.find(a => a.id === f.accountId)!;
    expect(account.folders?.find(x => x.remote === 'INBOX')?.lastUid).toBe(101);
    expect(synced.workspace!.state.email.messages.some(m => m.subject.includes('64MiB'))).toBe(true);
  });

  it('P2-10: caps batch raw fetches on uidValidity reset and preserves attachments on ambiguous write errors', async () => {
    const requestedBatches: number[][] = [];
    let currentUidValidity = 7;
    const uids = Array.from({ length: 30 }, (_, i) => i + 1);
    const transport: MailTransport = {
      imap: async () => ({
        folders: async () => [{ path: 'INBOX', attribs: [] }],
        open: async () => ({ uidValidity: currentUidValidity, uidNext: 31 }),
        uidsAfter: async () => (currentUidValidity === 7 ? [] : uids),
        fetch: async (ids: number[]) => {
          requestedBatches.push([...ids]);
          return ids.map(uid => ({
            uid,
            seen: false,
            starred: false,
            raw: Buffer.from(
              `From: Buyer <buyer@example.org>\r\nTo: sales@example.test\r\nSubject: Msg ${uid}\r\nMessage-ID: <m-${uid}@example.org>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nBody\r\n--b\r\nContent-Type: text/plain; name="note-${uid}.txt"\r\nContent-Disposition: attachment; filename="note-${uid}.txt"\r\n\r\nhello\r\n--b--\r\n`,
            ),
          }));
        },
        hasMessageId: async () => false,
        append: async () => undefined,
        close: async () => undefined,
      }),
      smtpVerify: async () => undefined,
      smtpSend: async (_c, _s, _i, e) => ({ response: '250 OK', accepted: e.to, rejected: [] }),
    };
    const f = await makeFixture(transport);
    dirs.push(f.directory);

    // First sync seeds folder state with old uidValidity=7; then server resets uidValidity to 99.
    await f.service.sync(f.actor, f.wsId, f.accountId);
    requestedBatches.length = 0;
    currentUidValidity = 99;

    // Simulate ambiguous non-MistApiError during sync write and warning on finishMailSync.
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const removeSpy = vi.spyOn(f.repo.mailFiles(), 'remove');
    vi.spyOn(f.repo, 'executeMail').mockRejectedValueOnce(new Error('connection lost after commit'));
    vi.spyOn(f.repo, 'finishMailSync').mockRejectedValueOnce(Object.assign(new Error('db busy'), { code: 'EIO' }));

    await expect(f.service.sync(f.actor, f.wsId, f.accountId)).rejects.toThrow('connection lost after commit');
    expect(requestedBatches[0]).toHaveLength(MAIL_UIDVALIDITY_RESET_BATCH);
    expect(removeSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith('[mist/mail] preserving uploaded attachments after ambiguous sync write error', expect.objectContaining({ fileCount: MAIL_UIDVALIDITY_RESET_BATCH }));
    expect(warnSpy).toHaveBeenCalledWith('[mist/mail] finishMailSync failed', expect.objectContaining({ code: 'EIO' }));
  });

  it('P2-10: passes AbortSignal to smtpSend, cleans SMTP replies, trims insecureTlsHosts, and guards openStateSession timeout', async () => {
    let sawSignal: AbortSignal | undefined;
    let sawInsecure = false;
    const transport: MailTransport = {
      imap: async (_c, _s, insecure, signal) => {
        sawInsecure = insecure;
        sawSignal = signal;
        return {
          folders: async () => [{ path: 'INBOX', attribs: [] }],
          open: async () => ({ uidValidity: 1, uidNext: 1 }),
          uidsAfter: async () => [],
          fetch: async () => [],
          hasMessageId: async () => false,
          append: async () => undefined,
          close: async () => undefined,
        };
      },
      smtpVerify: async () => undefined,
      smtpSend: async (_c, _s, insecure, e, _raw, signal) => {
        sawInsecure = insecure;
        sawSignal = signal;
        return { response: '250 2.0.0\r\nOK queued\u0007', accepted: e.to, rejected: [] };
      },
    };
    const f = await makeFixture(transport, { ...TEST_ENV, MIST_MAIL_INSECURE_TLS_HOSTS: '  mail.example.test  ' }, { sendTimeoutMs: 5000 });
    dirs.push(f.directory);

    expect(sawInsecure).toBe(true);
    const sent = await f.service.send(f.actor, f.wsId, {
      requestKey: 'clean-reply-01',
      input: { accountId: f.accountId, from: 'sales@example.test', to: 'buyer@example.org', cc: '', bcc: '', subject: 'Hi', body: 'Body', template: '', links: [], fileIds: [] },
    });
    expect(sawSignal).toBeInstanceOf(AbortSignal);
    const stored = sent.workspace.state.email.sends.find(s => s.id === sent.send.id)!;
    expect(stored.response).toBe('250 2.0.0 OK queued');

    // openStateSession receives AbortSignal and rejects cleanly when already aborted
    const ac = new AbortController();
    const claim = await f.repo.claimMailSync(f.actor, f.wsId, f.accountId, false, undefined, 10_000, Date.now(), 'state');
    ac.abort();
    await expect(f.service.openStateSession(claim, f.wsId, f.accountId, ac.signal)).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    await f.repo.finishMailSync(claim.mailSyncLease!, { ok: true }, 60_000, Date.now());
  });

  it('P2-10: observeMailState skips a single failing folder without bricking healthy folders and bounds uidValidity raw fetches', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchSpy = vi.fn(async (ids: number[]) => ids.map(uid => ({ uid, seen: true, starred: false, raw: Buffer.from('x') })));
    const session = {
      folders: async () => [{ path: 'INBOX', attribs: [] }, { path: 'Broken', attribs: [] }],
      open: async (folder: string) => {
        if (folder === 'Broken') throw new MistApiError('UNAVAILABLE', 'folder broken', 503);
        return { uidValidity: 99, uidNext: 20 };
      },
      uidsAfter: async () => [],
      fetch: fetchSpy,
      hasMessageId: async () => false,
      append: async () => undefined,
      close: async () => undefined,
      metadata: async (uids: number[]) => uids.map(uid => ({ uid, seen: true, starred: false })),
      searchMessageId: async () => [1, 2, 3, 4],
    };
    const messages = [
      { id: 'broken-1', accountId: 'a', folder: 'archive', remote: { folder: 'Broken', uid: 1, uidValidity: 1 } },
      { id: 'ok-1', accountId: 'a', folder: 'inbox', remote: { folder: 'INBOX', uid: 5, uidValidity: 99 } },
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `reset-${i}`,
        accountId: 'a',
        folder: 'inbox',
        messageId: `<r-${i}@example.org>`,
        remote: { folder: 'INBOX', uid: 10 + i, uidValidity: 1, hash: 'abc' },
      })),
    ] as any;
    const res = await observeMailState(
      session,
      messages,
      [{ remote: 'INBOX', folder: 'inbox' }],
      0,
      async () => undefined,
    );
    expect(warn).toHaveBeenCalledWith('[mail-state] observe folder failed', expect.objectContaining({ path: 'Broken' }));
    expect(res.observations.some(o => o.id === 'ok-1' && !o.missing)).toBe(true);
    expect(res.observations.some(o => o.id === 'broken-1')).toBe(false);
    // Raw fetches across all reset messages must stay capped <= 10 (at most 2 batches of 4 = 8).
    const totalFetched = fetchSpy.mock.calls.reduce((sum, [ids]) => sum + ids.length, 0);
    expect(totalFetched).toBeLessThanOrEqual(10);
  });

  it('W70: observeMailState enforces cumulative rawBudget byte cap (64 MiB)', async () => {
    const chunk33MiB = Buffer.alloc(33 * 1024 * 1024, 0x61);
    const fetchSpy = vi.fn(async (ids: number[]) => ids.map(uid => ({ uid, seen: true, starred: false, raw: chunk33MiB })));
    const session = {
      folders: async () => [{ path: 'INBOX', attribs: [] }],
      open: async () => ({ uidValidity: 99, uidNext: 20 }),
      uidsAfter: async () => [],
      fetch: fetchSpy,
      hasMessageId: async () => false,
      append: async () => undefined,
      close: async () => undefined,
      metadata: async () => [],
      searchMessageId: async () => [1],
    };
    const messages = Array.from({ length: 6 }, (_, i) => ({
      id: `big-${i}`,
      accountId: 'a',
      folder: 'inbox',
      messageId: `<b-${i}@example.org>`,
      remote: { folder: 'INBOX', uid: 10 + i, uidValidity: 1, hash: 'a'.repeat(64) },
    })) as any;
    const res = await observeMailState(
      session,
      messages,
      [{ remote: 'INBOX', folder: 'inbox' }],
      0,
      async () => undefined,
    );
    // Fetch 1 = 33 MiB (< 64 MiB), Fetch 2 = 66 MiB (> 64 MiB -> throws MAIL_OBSERVE_BUDGET, no Fetch 3+).
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(res.observations.filter(o => o.id === 'big-1')).toEqual([]);
  });

  it('W70: disconnect serializes with bindCredential and uses invalidateMailReceiving for admin shared disconnect', async () => {
    let holdBind = false;
    let releaseBind!: () => void;
    let bindEntered!: () => void;
    const bindReady = new Promise<void>(resolve => { bindEntered = resolve; });
    const transport: MailTransport = {
      imap: async () => ({
        folders: async () => {
          if (holdBind) {
            bindEntered();
            await new Promise<void>(resolve => { releaseBind = resolve; });
          }
          return [{ path: 'INBOX', attribs: [] }];
        },
        open: async () => ({ uidValidity: 1, uidNext: 1 }),
        uidsAfter: async () => [],
        fetch: async () => [],
        hasMessageId: async () => false,
        append: async () => undefined,
        close: async () => undefined,
      }),
      smtpVerify: async () => undefined,
      smtpSend: async (_c, _s, _i, e) => ({ response: '250 OK', accepted: e.to, rejected: [] }),
    };
    const f = await makeFixture(transport);
    dirs.push(f.directory);

    // Concurrent disconnect during bindCredential returns 409 MAIL_BUSY
    holdBind = true;
    const pendingBind = f.service.bindCredential(f.actor, f.wsId, f.accountId, 'pw-2');
    await bindReady;
    await expect(f.service.disconnect(f.actor, f.wsId, f.accountId)).rejects.toMatchObject({ code: 'MAIL_BUSY', status: 409 });
    releaseBind();
    holdBind = false;
    await pendingBind;

    // Admin disconnecting shared mailbox calls invalidateMailReceiving (never setMailReceiving), preserving ownerId and clearing non-background lease
    const operator = await f.local.actorForProfile('local-operator');
    const admin = await f.local.actorForProfile('local-reviewer');
    let sharedWs = await f.repo.create(operator, { name: 'Shared Disconnect Test', seed: 'demo' });
    sharedWs = (await f.repo.changeMember(operator, sharedWs.id, { requestId: randomUUID(), expectedRevision: sharedWs.revision, action: 'add', account: 'local-reviewer' })).workspace;
    const savedShared = await f.repo.execute(operator, sharedWs.id, {
      requestId: randomUUID(),
      expectedRevision: sharedWs.revision,
      command: {
        type: 'email.account.save',
        payload: {
          input: {
            address: 'shared-w70@example.test',
            displayName: 'Shared W70',
            kind: 'shared',
            memberIds: [admin.userId],
            aliases: [],
            signature: '',
            transport: {
              imapHost: 'mail.example.test',
              imapPort: 993,
              imapSecure: true,
              smtpHost: 'mail.example.test',
              smtpPort: 587,
              smtpSecure: false,
              username: 'shared-w70@example.test',
            },
          },
        },
      },
    });
    const sharedId = (savedShared.receipt as any).result.id as string;
    await f.service.bindCredential(operator, sharedWs.id, sharedId, 'shared-pw');
    const claim = await f.repo.claimMailSync(operator, sharedWs.id, sharedId, false, undefined, 60_000, Date.now());
    expect(claim.mailSyncLease?.background).toBe(false);

    const invalidateSpy = vi.spyOn(f.repo, 'invalidateMailReceiving');
    const setSpy = vi.spyOn(f.repo, 'setMailReceiving');
    await f.service.disconnect(admin, sharedWs.id, sharedId);
    expect(invalidateSpy).toHaveBeenCalledOnce();
    expect(setSpy).not.toHaveBeenCalled();

    const row = await f.local.database.mistCommandReceipt.findUnique({
      where: { workspaceId_requestId: { workspaceId: sharedWs.id, requestId: RECEIVING_PREFIX + sharedId } },
    });
    expect(row.result[RECEIVING_FIELD].ownerId).toBe(operator.userId);
    expect(row.result[RECEIVING_FIELD].lease).toBeUndefined();
    expect(row.result[RECEIVING_FIELD].enabled).toBe(false);
  });

  it('W70: bindCredential cleans up orphaned credential on initial write failure and keeps existing file on rebind failure', async () => {
    const transport: MailTransport = {
      imap: async () => ({
        folders: async () => [{ path: 'INBOX', attribs: [] }],
        open: async () => ({ uidValidity: 1, uidNext: 1 }),
        uidsAfter: async () => [],
        fetch: async () => [],
        hasMessageId: async () => false,
        append: async () => undefined,
        close: async () => undefined,
      }),
      smtpVerify: async () => undefined,
      smtpSend: async (_c, _s, _i, e) => ({ response: '250 OK', accepted: e.to, rejected: [] }),
    };
    const f = await makeFixture(transport);
    dirs.push(f.directory);

    // Create fresh unbound account (credentialSet: false)
    const ws = await f.repo.get(f.actor, f.wsId);
    const created = await f.repo.execute(f.actor, f.wsId, {
      requestId: randomUUID(),
      expectedRevision: ws.revision,
      command: {
        type: 'email.account.save',
        payload: {
          input: {
            address: 'fresh-w70@example.test',
            displayName: 'Fresh',
            kind: 'personal',
            memberIds: [],
            aliases: [],
            signature: '',
            transport: {
              imapHost: 'mail.example.test',
              imapPort: 993,
              imapSecure: true,
              smtpHost: 'mail.example.test',
              smtpPort: 587,
              smtpSecure: false,
              username: 'fresh-w70@example.test',
            },
          },
        },
      },
    });
    const freshId = (created.receipt as any).result.id as string;
    const origExec = f.repo.executeMail.bind(f.repo);
    vi.spyOn(f.repo, 'executeMail').mockRejectedValueOnce(new Error('db write boom'));
    await expect(f.service.bindCredential(f.actor, f.wsId, freshId, 'orphan-pw')).rejects.toThrow('db write boom');
    expect(await f.creds.load(f.wsId, freshId)).toBeNull();

    // Re-bind on already connected account keeps existing credential file if write fails
    vi.spyOn(f.repo, 'executeMail').mockRejectedValueOnce(new Error('db write boom 2'));
    await expect(f.service.bindCredential(f.actor, f.wsId, f.accountId, 'rotated-pw')).rejects.toThrow('db write boom 2');
    expect(await f.creds.load(f.wsId, f.accountId)).not.toBeNull();
    vi.spyOn(f.repo, 'executeMail').mockImplementation(origExec);
  });

  it('W70: checkHosts trims allowedHosts, verify rejects removed accounts, and parse stores sanitized mimeType & warns on write error', async () => {
    const rawWithBadMime = Buffer.from([
      'From: Buyer <buyer@example.org>',
      'To: sales@example.test',
      'Subject: Mime Test',
      'Message-ID: <mime-w70@example.org>',
      'Date: Mon, 01 Dec 2026 08:00:00 +0000',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="b1"',
      '',
      '--b1',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Body',
      '--b1',
      'Content-Type: text/plain; charset=utf-8; name="good.txt"',
      'Content-Disposition: attachment; filename="good.txt"',
      '',
      'hello',
      '--b1',
      'Content-Type: application/pdf; name="bad.pdf"',
      'Content-Disposition: attachment; filename="bad.pdf"',
      '',
      'failme',
      '--b1--',
      '',
    ].join('\r\n'));

    const transport: MailTransport = {
      imap: async () => ({
        folders: async () => [{ path: 'INBOX', attribs: [] }],
        open: async () => ({ uidValidity: 1, uidNext: 2 }),
        uidsAfter: async () => [1],
        fetch: async () => [{ uid: 1, seen: false, starred: false, raw: rawWithBadMime }],
        hasMessageId: async () => false,
        append: async () => undefined,
        close: async () => undefined,
      }),
      smtpVerify: async () => undefined,
      smtpSend: async (_c, _s, _i, e) => ({ response: '250 OK', accepted: e.to, rejected: [] }),
    };
    const f = await makeFixture(transport, { NODE_ENV: 'test', MIST_MAIL_ALLOWED_HOSTS: 'mail.example.test' });
    dirs.push(f.directory);

    // 1. checkHosts trims host when matching allowedHosts
    const target = await (f.service as any).checkHosts({
      transport: {
        imapHost: '  mail.example.test  ',
        imapPort: 993,
        imapSecure: true,
        smtpHost: ' mail.example.test ',
        smtpPort: 587,
        smtpSecure: false,
        username: 'u',
      },
    });
    expect(target.imapHost).toBe('mail.example.test');
    expect(target.imapServername).toBe('mail.example.test');
    expect(target.smtpHost).toBe('mail.example.test');
    expect(target.smtpServername).toBe('mail.example.test');

    // 2. parse stores stored.mimeType (sanitized) and warns on attachment write failure
    const mailFiles = f.repo.mailFiles();
    const origWrite = mailFiles.write;
    let calls = 0;
    vi.spyOn(f.repo, 'mailFiles').mockReturnValue({
      ...mailFiles,
      write: async (wsId, input, now) => {
        calls++;
        if (calls === 1) {
          const saved = await origWrite(wsId, input, now);
          return { ...saved, mimeType: 'application/octet-stream' };
        }
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      },
    });
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const synced = await f.service.sync(f.actor, f.wsId, f.accountId);
    const msg = synced.workspace!.state.email.messages.find((m: any) => m.messageId === '<mime-w70@example.org>');
    expect(msg?.attachments[0].contentType).toBe('application/octet-stream');
    expect(msg?.attachments[1].omitted).toContain('附件保存失败');
    expect(warnSpy).toHaveBeenCalledWith('[mist/mail] attachment save failed', { workspaceId: f.wsId, code: 'ENOSPC' });

    // 3. verify rejects removed account explicitly
    const ws = await f.repo.get(f.actor, f.wsId);
    const begun = await f.repo.executeMail(f.actor, f.wsId, {
      type: 'email.server.send.begin',
      payload: {
        mode: 'new',
        requestKey: 'verify-removed-01',
        input: {
          accountId: f.accountId,
          from: 'sales@example.test',
          to: 'buyer@example.org',
          cc: '',
          bcc: '',
          subject: 'Verify Removed',
          body: 'Hi',
          template: '',
          links: [],
          fileIds: [],
        },
        messageId: '<verify-removed@example.test>',
      },
    });
    const sendId = (begun.receipt as any).result.id as string;
    await f.repo.executeMail(f.actor, f.wsId, {
      type: 'email.server.send.finish',
      payload: { id: sendId, outcome: 'unknown', code: 'SEND_RESULT_UNCERTAIN', message: 'unknown' },
    });
    await f.repo.execute(f.actor, f.wsId, {
      requestId: randomUUID(),
      expectedRevision: (await f.repo.get(f.actor, f.wsId)).revision,
      command: { type: 'email.account.remove', payload: { id: f.accountId, reason: '停用' } },
    }).catch(() => undefined);
    // Simulate removed state directly on snapshot to assert verify()'s explicit account.removed branch
    const snap = await f.repo.mailSnapshot(f.actor, f.wsId);
    vi.spyOn(f.repo, 'mailSnapshot').mockResolvedValueOnce({
      ...snap,
      state: {
        ...snap.state,
        email: {
          ...snap.state.email,
          accounts: snap.state.email.accounts.map(a => a.id === f.accountId ? { ...a, removed: { at: ws.createdAt, by: 'owner', reason: '停用' } } : a),
        },
      },
    } as any);
    await expect(f.service.verify(f.actor, f.wsId, sendId)).rejects.toMatchObject({ code: 'PRECONDITION', message: '该邮箱已移除' });
  });

  it('W89 P1#2: isolates definite MAIL_MESSAGE_SIZE_UNKNOWN poison mails (batch and single) without wedging lastUid, while retrying incomplete/unflagged/transient failures', async () => {
    let mode: 'batch_missing' | 'single_missing' | 'single_incomplete' | 'batch_unflagged' | 'single_network' = 'batch_missing';
    let closeCount = 0;
    const transport: MailTransport = {
      imap: async () => ({
        folders: async () => [{ path: 'INBOX', attribs: [] }],
        open: async () => ({ uidValidity: 21, uidNext: 10 }),
        uidsAfter: async after => (
          mode === 'batch_missing' ? [1, 2]
            : mode === 'single_missing' ? [3]
              : mode === 'single_incomplete' ? [4]
                : mode === 'batch_unflagged' ? [4, 5]
                  : [5]
        ).filter(uid => uid > after),
        fetch: async (uids: number[]) => {
          if (mode === 'batch_missing') {
            if (uids.length > 1 || uids[0] === 1) {
              throw Object.assign(new Error('Missing RFC822.SIZE'), { code: 'MAIL_MESSAGE_SIZE_UNKNOWN', missingSize: true, uid: 1, seen: true, starred: false });
            }
            return [{ uid: 2, seen: false, starred: false, raw: minimalRaw('Healthy after unknown size', 'uid-2-w89') }];
          }
          if (mode === 'single_missing') {
            throw Object.assign(new Error('Missing RFC822.SIZE'), { code: 'MAIL_MESSAGE_SIZE_UNKNOWN', missingSize: true, uid: 3, seen: false, starred: true });
          }
          if (mode === 'single_incomplete') {
            throw Object.assign(new Error('Incomplete IMAP size metadata'), { code: 'MAIL_MESSAGE_SIZE_UNKNOWN', missingSize: false });
          }
          if (mode === 'batch_unflagged') {
            throw Object.assign(new Error('Ambiguous missing size'), { code: 'MAIL_MESSAGE_SIZE_UNKNOWN' });
          }
          throw Object.assign(new Error('socket reset'), { code: 'ECONNRESET' });
        },
        hasMessageId: async () => false,
        append: async () => undefined,
        close: async () => { closeCount++; },
      }),
      smtpVerify: async () => undefined,
      smtpSend: async (_c, _s, _i, e) => ({ response: '250 OK', accepted: e.to, rejected: [] }),
    };
    const f = await makeFixture(transport);
    dirs.push(f.directory);

    const syncedBatch = await f.service.sync(f.actor, f.wsId, f.accountId);
    const inboxAfterBatch = syncedBatch.workspace!.state.email.accounts.find(a => a.id === f.accountId)!.folders!.find(x => x.remote === 'INBOX')!;
    expect(inboxAfterBatch.lastUid).toBe(2);
    const msgsBatch = syncedBatch.workspace!.state.email.messages;
    expect(msgsBatch.some(m => m.subject === 'Healthy after unknown size')).toBe(true);
    const placeholder1 = msgsBatch.find(m => m.remote?.uid === 1)!;
    expect(placeholder1.subject).toBe('（邮件大小未知，未下载）');
    expect(placeholder1.read).toBe(true);
    expect(placeholder1.attachments[0].name).toBe('大小未知未下载');
    expect(placeholder1.attachments[0].size).toBe(0);

    mode = 'single_missing';
    const syncedSingle = await f.service.sync(f.actor, f.wsId, f.accountId);
    expect(syncedSingle.workspace!.state.email.accounts.find(a => a.id === f.accountId)!.folders!.find(x => x.remote === 'INBOX')!.lastUid).toBe(3);
    const placeholder3 = syncedSingle.workspace!.state.email.messages.find(m => m.remote?.uid === 3)!;
    expect(placeholder3.subject).toBe('（邮件大小未知，未下载）');
    expect(placeholder3.starred).toBe(true);

    mode = 'single_incomplete';
    const syncedIncomplete = await f.service.sync(f.actor, f.wsId, f.accountId);
    expect(syncedIncomplete.workspace!.state.email.accounts.find(a => a.id === f.accountId)!.folders!.find(x => x.remote === 'INBOX')!.lastUid).toBe(3);
    expect(syncedIncomplete.sync.failedFolders).toContain('INBOX');

    const closeBefore = closeCount;
    mode = 'batch_unflagged';
    const syncedUnflagged = await f.service.sync(f.actor, f.wsId, f.accountId);
    expect(syncedUnflagged.workspace!.state.email.accounts.find(a => a.id === f.accountId)!.folders!.find(x => x.remote === 'INBOX')!.lastUid).toBe(3);
    expect(syncedUnflagged.sync.failedFolders).toContain('INBOX');
    expect(closeCount).toBeGreaterThan(closeBefore);

    mode = 'single_network';
    const syncedNet = await f.service.sync(f.actor, f.wsId, f.accountId);
    expect(syncedNet.workspace!.state.email.accounts.find(a => a.id === f.accountId)!.folders!.find(x => x.remote === 'INBOX')!.lastUid).toBe(3);
    expect(syncedNet.sync.failedFolders).toContain('INBOX');
  });

  it('W89 P1#3 & P2#10: parses empty_body placeholder, frees row.raw after parse, and logs only code/errorName on deliver prepare failure', async () => {
    const rawBuf = minimalRaw('Memory release test', 'mem-w89');
    const fetchedRow = { uid: 2, seen: false, starred: false, raw: rawBuf };
    const transport: MailTransport = {
      imap: async () => ({
        folders: async () => [{ path: 'INBOX', attribs: [] }],
        open: async () => ({ uidValidity: 31, uidNext: 3 }),
        uidsAfter: async () => [1, 2],
        fetch: async () => [
          { uid: 1, seen: false, starred: false, raw: Buffer.alloc(0), size: 88, omitted: '收信服务器未返回邮件正文内容，请在原邮箱中查看', omittedReason: 'empty_body' },
          fetchedRow,
        ],
        hasMessageId: async () => false,
        append: async () => undefined,
        close: async () => undefined,
      }),
      smtpVerify: async () => undefined,
      smtpSend: async (_c, _s, _i, e) => ({ response: '250 OK', accepted: e.to, rejected: [] }),
    };
    const f = await makeFixture(transport);
    dirs.push(f.directory);

    const synced = await f.service.sync(f.actor, f.wsId, f.accountId);
    // W89 closure: service.ts releases its rows[i] slot for GC without mutating caller-owned fetch objects.
    expect(fetchedRow.raw.length).toBeGreaterThan(0);
    const emptyMsg = synced.workspace!.state.email.messages.find(m => m.remote?.uid === 1)!;
    expect(emptyMsg.subject).toBe('（邮件内容为空，未下载）');
    expect(emptyMsg.attachments[0]).toMatchObject({ name: '正文为空未下载', size: 88 });
    expect(synced.workspace!.state.email.accounts.find(a => a.id === f.accountId)!.folders!.find(x => x.remote === 'INBOX')!.lastUid).toBe(2);

    const errSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.spyOn(f.service as any, 'compose').mockRejectedValueOnce(Object.assign(new TypeError('ENOENT: /secret/local/path/token.key'), { code: 'ENOENT' }));
    const sendRes = await f.service.send(f.actor, f.wsId, {
      requestKey: 'w89-prepare-fail-log',
      input: {
        accountId: f.accountId,
        from: 'sales@example.test',
        to: 'buyer@example.org',
        cc: '',
        bcc: '',
        subject: 'Log Sanitize',
        body: 'Hi',
        template: '',
        links: [],
        fileIds: [],
      },
    });
    expect(sendRes.send.status).toBe('failed');
    expect(errSpy).toHaveBeenCalledWith('[mist/mail] deliver prepare failed', expect.objectContaining({
      workspaceId: f.wsId,
      code: 'ENOENT',
      errorName: 'TypeError',
    }));
    expect(JSON.stringify(errSpy.mock.calls)).not.toContain('/secret/local/path');
    expect(JSON.stringify(errSpy.mock.calls)).not.toContain('token.key');
  });

  it('W163: per-UID fallback stops at MAIL_FETCH_BATCH_BYTES (24MiB) before fetching extra UIDs while still allowing a single >24MiB <=64MiB message', async () => {
    const MiB = 1024 * 1024;
    expect(MAIL_FETCH_BATCH_BYTES).toBe(24 * MiB);

    const makeSizedRaw = (subject: string, id: string, targetBytes: number): Buffer => {
      const head = minimalRaw(subject, id);
      if (head.length >= targetBytes) return head;
      return Buffer.concat([head, Buffer.alloc(targetBytes - head.length, 0x20)]);
    };

    const runScenario = async (uids: number[], payloads: Record<number, Buffer>) => {
      const fetchCalls: number[][] = [];
      const transport: MailTransport = {
        imap: async () => ({
          folders: async () => [{ path: 'INBOX', attribs: [] }],
          open: async () => ({ uidValidity: 21, uidNext: uids[uids.length - 1] + 1 }),
          uidsAfter: async () => uids,
          fetch: async (ids: number[]) => {
            fetchCalls.push([...ids]);
            if (ids.length > 1) {
              throw Object.assign(new Error('Raw fetch budget exceeded'), { code: 'MAIL_MESSAGE_TOO_LARGE' });
            }
            const uid = ids[0];
            return [{ uid, seen: false, starred: false, raw: payloads[uid] }];
          },
          hasMessageId: async () => false,
          append: async () => undefined,
          close: async () => undefined,
        }),
        smtpVerify: async () => undefined,
        smtpSend: async (_c, _s, _i, e) => ({ response: '250 OK', accepted: e.to, rejected: [] }),
      };
      const f = await makeFixture(transport);
      dirs.push(f.directory);
      const synced = await f.service.sync(f.actor, f.wsId, f.accountId);
      const account = synced.workspace!.state.email.accounts.find(a => a.id === f.accountId)!;
      return {
        fetchCalls,
        lastUid: account.folders?.find(x => x.remote === 'INBOX')?.lastUid,
        remaining: synced.sync.remaining,
        subjects: synced.workspace!.state.email.messages.map(m => m.subject),
      };
    };

    // Case 1: 10MiB + 14MiB hits 24MiB exactly -> uid 3 must NOT be fetched at all.
    const exact = await runScenario([1, 2, 3], {
      1: makeSizedRaw('Msg 1', 'w163-1', 10 * MiB),
      2: makeSizedRaw('Msg 2', 'w163-2', 14 * MiB),
      3: makeSizedRaw('Msg 3', 'w163-3', 1024),
    });
    expect(exact.fetchCalls).toEqual([[1, 2, 3], [1], [2]]);
    expect(exact.lastUid).toBe(2);
    expect(exact.remaining).toBe(1);
    expect(exact.subjects).toContain('Msg 1');
    expect(exact.subjects).toContain('Msg 2');
    expect(exact.subjects).not.toContain('Msg 3');

    // Case 2: 15MiB + 10MiB exceeds 24MiB -> uid 2 is dropped and uid 3 must NOT be fetched.
    const overflow = await runScenario([1, 2, 3], {
      1: makeSizedRaw('Keep 1', 'w163-o1', 15 * MiB),
      2: makeSizedRaw('Defer 2', 'w163-o2', 10 * MiB),
      3: makeSizedRaw('Untouched 3', 'w163-o3', 1024),
    });
    expect(overflow.fetchCalls).toEqual([[1, 2, 3], [1], [2]]);
    expect(overflow.lastUid).toBe(1);
    expect(overflow.remaining).toBe(2);
    expect(overflow.subjects).toContain('Keep 1');
    expect(overflow.subjects).not.toContain('Defer 2');

    // Case 3: First message is 26MiB (>24MiB, <=64MiB) -> still allowed, and uid 2 must NOT be fetched.
    const singleLarge = await runScenario([1, 2], {
      1: makeSizedRaw('Large 26M', 'w163-l1', 26 * MiB),
      2: makeSizedRaw('Next Small', 'w163-l2', 1024),
    });
    expect(singleLarge.fetchCalls).toEqual([[1, 2], [1]]);
    expect(singleLarge.lastUid).toBe(1);
    expect(singleLarge.remaining).toBe(1);
    expect(singleLarge.subjects).toContain('Large 26M');
    expect(singleLarge.subjects).not.toContain('Next Small');
  });
});
