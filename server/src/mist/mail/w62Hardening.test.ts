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
import type { MailTransport } from './transport';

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

  it('P1-4: transient decrypt/key/IO credential errors do NOT permanently block auto-receiving', async () => {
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
      new MailCredentialError('MAIL_CREDENTIAL_DECRYPT_FAILED', 'decrypt fail'),
      new MailCredentialError('MAIL_CREDENTIAL_KEY_MISSING', 'key missing'),
      Object.assign(new Error('io error'), { code: 'EACCES' }),
    ]) {
      vi.spyOn(f.creds, 'load').mockRejectedValueOnce(err);
      const finishSpy = vi.spyOn(f.repo, 'finishMailSync');
      await expect(f.service.sync(f.actor, f.wsId, f.accountId)).rejects.toMatchObject({ code: err.code });
      expect(finishSpy).toHaveBeenCalled();
      expect(finishSpy.mock.calls.at(-1)![1].block).toBe(false);
      finishSpy.mockRestore();
    }

    const blockSpy = vi.spyOn(f.repo, 'blockMailReceiving');
    const onError = vi.fn();
    const receiver = new MistMailReceiver(
      f.repo,
      {
        sync: vi.fn().mockRejectedValue(Object.assign(new MailCredentialError('MAIL_CREDENTIAL_DECRYPT_FAILED', 'bad key'), { status: 500 })),
      } as any,
      { onError },
    );
    await (receiver as any).perform(
      { workspaceId: f.wsId, accountId: f.accountId, version: 1, authority: { ownerId: f.actor.userId, issuedAt: Date.now(), ceiling: ['emails:read', 'emails:write'] } },
      new AbortController().signal,
    );
    expect(blockSpy).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith('MAIL_RECEIVING_RUN_FAILED');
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
});
