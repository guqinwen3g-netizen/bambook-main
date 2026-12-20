import { execFileSync } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { promises as fs } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createMistLocalRuntime } from '../local';
import { createMistServer } from '../server';
import { MistPrivateFiles, validateFileInput } from '../files';
import { composeMail, describeMailError, imapSmtpTransport, type MailImapSession, type MailTransport } from './transport';

const SECRET = 'S3cret-w173-only';
const W = '/api/mist/workspaces/';
const publicMailHost = async () => ['93.184.216.34'];

function startRawImapServer(
  mode: 'no-starttls' | 'reject-starttls' | 'preauth' | 'starttls-loop-cap',
  tlsCreds?: { key: Buffer; cert: Buffer },
) {
  const receivedCommands: string[] = [];
  const plaintextCommands: string[] = [];
  const encryptedCommands: string[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer(rawSocket => {
    sockets.add(rawSocket);
    rawSocket.once('close', () => sockets.delete(rawSocket));
    let encrypted = false;
    let buffer = '';
    const attach = (sock: net.Socket) => {
      sock.on('data', chunk => {
        buffer += chunk.toString('utf8');
        let idx: number;
        while ((idx = buffer.indexOf('\r\n')) >= 0) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          receivedCommands.push(line);
          if (encrypted) encryptedCommands.push(line);
          else plaintextCommands.push(line);
          const space = line.indexOf(' ');
          const tag = space >= 0 ? line.slice(0, space) : '*';
          const rest = space >= 0 ? line.slice(space + 1) : line;
          if (/^CAPABILITY\b/i.test(rest)) {
            const cap =
              mode === 'reject-starttls' || mode === 'starttls-loop-cap'
                ? 'IMAP4rev1 STARTTLS AUTH=PLAIN'
                : 'IMAP4rev1 AUTH=PLAIN';
            sock.write(`* CAPABILITY ${cap}\r\n`);
            sock.write(`${tag} OK CAPABILITY completed\r\n`);
          } else if (/^STARTTLS\b/i.test(rest)) {
            if (mode === 'starttls-loop-cap' && tlsCreds && !encrypted) {
              sock.write(`${tag} OK Begin TLS negotiation now\r\n`);
              buffer = '';
              encrypted = true;
              rawSocket.removeAllListeners('data');
              const tlsSocket = new tls.TLSSocket(rawSocket, {
                isServer: true,
                key: tlsCreds.key,
                cert: tlsCreds.cert,
              });
              sockets.add(tlsSocket);
              tlsSocket.once('close', () => sockets.delete(tlsSocket));
              tlsSocket.on('error', () => undefined);
              attach(tlsSocket);
            } else {
              sock.write(`${tag} NO STARTTLS unavailable\r\n`);
            }
          } else if (/^LOGIN\b/i.test(rest) && encrypted) {
            sock.write(`${tag} OK [CAPABILITY IMAP4rev1 STARTTLS] Logged in\r\n`);
          } else if (/^LIST\b/i.test(rest) && encrypted) {
            sock.write('* LIST () "/" "INBOX"\r\n');
            sock.write(`${tag} OK LIST completed\r\n`);
          } else if (/^LOGOUT\b/i.test(rest)) {
            sock.write('* BYE Bye\r\n');
            sock.write(`${tag} OK LOGOUT completed\r\n`);
            sock.end();
          } else {
            sock.write(`${tag} NO Not allowed\r\n`);
          }
        }
      });
      sock.on('error', () => undefined);
    };
    if (mode === 'preauth') {
      rawSocket.write('* PREAUTH [CAPABILITY IMAP4rev1] Ready without auth\r\n');
    } else {
      const cap =
        mode === 'reject-starttls' || mode === 'starttls-loop-cap'
          ? 'IMAP4rev1 STARTTLS AUTH=PLAIN'
          : 'IMAP4rev1 AUTH=PLAIN';
      rawSocket.write(`* OK [CAPABILITY ${cap}] IMAP ready\r\n`);
    }
    attach(rawSocket);
  });
  return new Promise<{
    port: number;
    receivedCommands: string[];
    plaintextCommands: string[];
    encryptedCommands: string[];
    close: () => Promise<void>;
  }>(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({
        port: addr.port,
        receivedCommands,
        plaintextCommands,
        encryptedCommands,
        close: () =>
          new Promise<void>(done => {
            for (const sock of sockets) sock.destroy();
            sockets.clear();
            server.close(() => done());
          }),
      });
    });
  });
}

async function generateSelfSignedCert(dir: string) {
  const keyPath = path.join(dir, 'key.pem');
  const certPath = path.join(dir, 'cert.pem');
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath, '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1'],
    { stdio: 'ignore' },
  );
  return {
    key: await fs.readFile(keyPath),
    cert: await fs.readFile(certPath),
  };
}

let directory: string;
let seq = 0;

async function setupServer(mailTransport: MailTransport) {
  const local = createMistLocalRuntime({ directory });
  const app = createMistServer(undefined, { local, mailResolve: publicMailHost, mailTransport });
  const owner = request.agent(app);
  await owner.get('/api/mist/session').expect(200);
  let ws = (await owner.get(W + 'default').expect(200)).body.workspace;
  const latest = async () => (ws = (await owner.get(W + ws.id).expect(200)).body.workspace);
  const command = async (type: string, payload: unknown) => {
    await latest();
    const r = await owner
      .post(W + ws.id + '/commands')
      .send({ requestId: 'w173-test-' + (++seq), expectedRevision: ws.revision, command: { type, payload } })
      .expect(200);
    ws = r.body.workspace;
    return r.body;
  };
  const account = async (address: string) => {
    const body = await command('email.account.save', {
      input: {
        address,
        displayName: address.split('@')[0],
        kind: 'personal',
        memberIds: [],
        aliases: [],
        signature: '',
        transport: { imapHost: '127.0.0.1', imapPort: 993, imapSecure: true, smtpHost: '127.0.0.1', smtpPort: 587, smtpSecure: false, username: address },
      },
    });
    return body.receipt.result.id as string;
  };
  const bind = (id: string) => owner.put(W + ws.id + '/email/accounts/' + id + '/credential').send({ password: SECRET }).expect(200);
  const sync = (id: string) => owner.post(W + ws.id + '/email/accounts/' + id + '/sync').send({}).expect(200);
  return { app, local, owner, get ws() { return ws; }, latest, command, account, bind, sync };
}

describe('W173 mail security & reliability hardening', () => {
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mist-w173-mail-'));
    vi.stubEnv('MIST_LOCAL_WORKSPACE', '1');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('MIST_MAIL_ALLOWED_HOSTS', '127.0.0.1');
    vi.stubEnv('MIST_MAIL_INSECURE_TLS_HOSTS', '127.0.0.1');
    vi.stubEnv('MIST_MAIL_ALLOWED_RECIPIENT_DOMAINS', '');
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('P1-1: refuses plaintext LOGIN/AUTHENTICATE when STARTTLS is absent on non-imapSecure connection', async () => {
    const srv = await startRawImapServer('no-starttls');
    try {
      await expect(
        imapSmtpTransport.imap(
          { imapHost: '127.0.0.1', imapPort: srv.port, imapSecure: false, smtpHost: '127.0.0.1', smtpPort: 587, smtpSecure: false, username: 'alice@example.test' },
          { username: 'alice@example.test', password: SECRET },
          true,
        ),
      ).rejects.toMatchObject({ code: 'MAIL_TLS_REQUIRED' });
      expect(srv.receivedCommands.some(cmd => /\b(LOGIN|AUTHENTICATE)\b/i.test(cmd) || cmd.includes(SECRET))).toBe(false);
      expect(describeMailError({ code: 'MAIL_TLS_REQUIRED' }, 'imap')).toEqual({
        code: 'MAIL_TLS_REQUIRED',
        message: '收信服务器不支持加密连接（STARTTLS），已拒绝明文登录',
      });
    } finally {
      await srv.close();
    }
  });

  it('P1-1b: aborts without transmitting credentials when server refuses STARTTLS', async () => {
    const srv = await startRawImapServer('reject-starttls');
    try {
      await expect(
        imapSmtpTransport.imap(
          { imapHost: '127.0.0.1', imapPort: srv.port, imapSecure: false, smtpHost: '127.0.0.1', smtpPort: 587, smtpSecure: false, username: 'alice@example.test' },
          { username: 'alice@example.test', password: SECRET },
          true,
        ),
      ).rejects.toThrow(/STARTTLS/i);
      expect(srv.receivedCommands.some(cmd => /\b(LOGIN|AUTHENTICATE)\b/i.test(cmd) || cmd.includes(SECRET))).toBe(false);
    } finally {
      await srv.close();
    }
  });

  it('P1-1c: upgrades via STARTTLS and logs in over TLS without looping even when server keeps advertising STARTTLS', async () => {
    const creds = await generateSelfSignedCert(directory);
    const srv = await startRawImapServer('starttls-loop-cap', creds);
    let session: MailImapSession | undefined;
    try {
      session = await imapSmtpTransport.imap(
        { imapHost: '127.0.0.1', imapPort: srv.port, imapSecure: false, smtpHost: '127.0.0.1', smtpPort: 587, smtpSecure: false, username: 'alice@example.test' },
        { username: 'alice@example.test', password: SECRET },
        true,
      );
      expect(srv.plaintextCommands.some(cmd => /\b(LOGIN|AUTHENTICATE)\b/i.test(cmd) || cmd.includes(SECRET))).toBe(false);
      expect(srv.plaintextCommands.filter(cmd => /\bSTARTTLS\b/i.test(cmd))).toHaveLength(1);
      expect(srv.encryptedCommands.some(cmd => /\bSTARTTLS\b/i.test(cmd))).toBe(false);
      expect(srv.encryptedCommands.some(cmd => /\bLOGIN\b/i.test(cmd) && cmd.includes(SECRET))).toBe(true);
    } finally {
      await session?.close(true).catch(() => undefined);
      await srv.close();
    }
  });

  it('P1-1d: immediately rejects unencrypted PREAUTH greeting with MAIL_TLS_REQUIRED', async () => {
    const srv = await startRawImapServer('preauth');
    try {
      const startedAt = Date.now();
      await expect(
        imapSmtpTransport.imap(
          { imapHost: '127.0.0.1', imapPort: srv.port, imapSecure: false, smtpHost: '127.0.0.1', smtpPort: 587, smtpSecure: false, username: 'alice@example.test' },
          { username: 'alice@example.test', password: SECRET },
          true,
        ),
      ).rejects.toMatchObject({ code: 'MAIL_TLS_REQUIRED' });
      expect(Date.now() - startedAt).toBeLessThan(3000);
    } finally {
      await srv.close();
    }
  });

  it('P1-2: caps mimeType length at 160 in validateFileInput and inbound mail sync', async () => {
    const exactValid = `application/${'x'.repeat(148)}`;
    expect(exactValid).toHaveLength(160);
    expect(validateFileInput({ bytes: Buffer.from('ok'), name: 'a.bin', mimeType: exactValid }).mimeType).toBe(exactValid);
    const overlong = `application/${'x'.repeat(149)}`;
    expect(overlong).toHaveLength(161);
    expect(validateFileInput({ bytes: Buffer.from('ok'), name: 'a.bin', mimeType: overlong }).mimeType).toBe('application/octet-stream');

    const rawLongMime = Buffer.from([
      'From: buyer@example.test',
      'To: sales@sylway.cloud',
      'Subject: Long MIME test',
      'Message-ID: <long-mime@example.test>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="b1"',
      '',
      '--b1',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'hello',
      '--b1',
      `Content-Type: ${overlong}; name="report.bin"`,
      'Content-Disposition: attachment; filename="report.bin"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('payload').toString('base64'),
      '--b1--',
      '',
    ].join('\r\n'));

    const transport: MailTransport = {
      async imap() {
        let open = '';
        return {
          async folders() { return [{ path: 'INBOX', attribs: [] }]; },
          async open(p) { open = p; return { uidValidity: 1, uidNext: 2 }; },
          async uidsAfter(after) { return open === 'INBOX' && after < 1 ? [1] : []; },
          async fetch() { return [{ uid: 1, seen: false, raw: rawLongMime }]; },
          async hasMessageId() { return false; },
          async append() { /* noop */ },
          async close() { /* noop */ },
        };
      },
      async smtpVerify() { /* noop */ },
      async smtpSend() { return { response: '250 OK', accepted: [], rejected: [] }; },
    };

    const t = await setupServer(transport);
    const accId = await t.account('sales@sylway.cloud');
    await t.bind(accId);
    const synced = await t.sync(accId);
    expect(synced.body.sync.added).toBe(1);
    const msg = synced.body.workspace.state.email.messages.find((m: any) => m.messageId === '<long-mime@example.test>');
    expect(msg.attachments[0].contentType).toBe('application/octet-stream');
  });

  it('P1-3 & P2-2: reconnects after single oversized destroyed session and passes { previews: false } on inbound write', async () => {
    const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');
    const rawWithImage = await composeMail({
      from: { name: 'Buyer', address: 'buyer@example.test' },
      to: ['sales@sylway.cloud'],
      cc: [],
      subject: 'Image attachment',
      text: 'see attached',
      messageId: '<img-attach@example.test>',
      date: new Date('2026-10-16T08:00:00Z'),
      attachments: [{ filename: 'tiny.png', contentType: 'image/png', content: pngBytes }],
    });

    let imapConnects = 0;
    const transport: MailTransport = {
      async imap() {
        imapConnects++;
        let open = '';
        let dead = false;
        const session: MailImapSession = {
          get destroyed() { return dead; },
          async folders() { return [{ path: 'INBOX', attribs: [] }, { path: 'Sent', attribs: ['\\Sent'] }]; },
          async open(p) {
            if (dead) throw Object.assign(new Error('closed'), { code: 'ECONNRESET' });
            open = p;
            return { uidValidity: 1, uidNext: 2 };
          },
          async uidsAfter(after) {
            if (dead) throw Object.assign(new Error('closed'), { code: 'ECONNRESET' });
            return after < 1 ? [1] : [];
          },
          async fetch() {
            if (open === 'INBOX') {
              dead = true;
              return [{ uid: 1, seen: false, raw: Buffer.alloc(0), size: 70 * 1024 * 1024, omitted: '邮件原件超过 64MiB 上限，未下载正文与附件，请在原邮箱中查看', omittedReason: 'oversized' }];
            }
            if (dead) throw Object.assign(new Error('closed'), { code: 'ECONNRESET' });
            return [{ uid: 1, seen: true, raw: rawWithImage }];
          },
          async hasMessageId() { return false; },
          async append() { /* noop */ },
          async close(force) { if (force) dead = true; },
        };
        return session;
      },
      async smtpVerify() { /* noop */ },
      async smtpSend() { return { response: '250 OK', accepted: [], rejected: [] }; },
    };

    const writeSpy = vi.spyOn(MistPrivateFiles.prototype, 'write');
    try {
      const t = await setupServer(transport);
      const accId = await t.account('sales@sylway.cloud');
      await t.bind(accId);
      const connectsBeforeSync = imapConnects;
      const synced = await t.sync(accId);
      expect(synced.body.sync.failedFolders).toEqual([]);
      expect(synced.body.sync.added).toBe(2);
      expect(imapConnects - connectsBeforeSync).toBe(2);
      expect(writeSpy).toHaveBeenCalledTimes(1);
      expect(writeSpy.mock.calls[0][3]).toEqual({ previews: false });
    } finally {
      writeSpy.mockRestore();
    }
  });

  it('BLOCKER-2: reconnects cleanly for folder 2 after folder 1 fails with MAIL_EMPTY_BODY_UNEXPECTED/ECONNRESET', async () => {
    const sentRaw = await composeMail({
      from: { name: 'Sales', address: 'sales@sylway.cloud' },
      to: ['buyer@example.test'],
      cc: [],
      subject: 'Healthy sent',
      text: 'ok',
      messageId: '<healthy-sent@example.test>',
      date: new Date('2026-10-16T08:00:00Z'),
      attachments: [],
    });

    let imapConnects = 0;
    const transport: MailTransport = {
      async imap() {
        imapConnects++;
        let open = '';
        let dead = false;
        return {
          get destroyed() { return dead; },
          async folders() { return [{ path: 'INBOX', attribs: [] }, { path: 'Sent', attribs: ['\\Sent'] }]; },
          async open(p) {
            if (dead) throw Object.assign(new Error('closed'), { code: 'ECONNRESET' });
            open = p;
            return { uidValidity: 1, uidNext: 2 };
          },
          async uidsAfter(after) {
            if (dead) throw Object.assign(new Error('closed'), { code: 'ECONNRESET' });
            return after < 1 ? [1] : [];
          },
          async fetch() {
            if (open === 'INBOX') {
              dead = true;
              throw Object.assign(new Error('Unexpected empty body'), { code: 'MAIL_EMPTY_BODY_UNEXPECTED' });
            }
            if (dead) throw Object.assign(new Error('closed'), { code: 'ECONNRESET' });
            return [{ uid: 1, seen: true, raw: sentRaw }];
          },
          async hasMessageId() { return false; },
          async append() { /* noop */ },
          async close(force) { if (force) dead = true; },
        };
      },
      async smtpVerify() { /* noop */ },
      async smtpSend() { return { response: '250 OK', accepted: [], rejected: [] }; },
    };

    const t = await setupServer(transport);
    const accId = await t.account('sales@sylway.cloud');
    await t.bind(accId);
    const connectsBeforeSync = imapConnects;
    const synced = await t.sync(accId);
    expect(synced.body.sync.failedFolders).toEqual(['INBOX']);
    expect(synced.body.sync.added).toBe(1);
    expect(imapConnects - connectsBeforeSync).toBe(2);
    expect(synced.body.workspace.state.email.messages.some((m: any) => m.messageId === '<healthy-sent@example.test>')).toBe(true);
  });

  it('P2-1: sanitizes headers, RFC 5322 message IDs, and attachment contentType in composeMail', async () => {
    await expect(
      composeMail({
        from: { name: 'A', address: 'a@example.test' },
        to: ['b@example.test'],
        cc: [],
        subject: 'bad',
        text: 'body',
        messageId: 'invalid-no-brackets',
        date: new Date('2026-10-16T08:00:00Z'),
        attachments: [],
      }),
    ).rejects.toMatchObject({ code: 'MAIL_INVALID_HEADER' });

    const mime = (await composeMail({
      from: { name: 'Sender\r\nBcc: evil@example.test', address: 'a@example.test' },
      to: ['b@example.test'],
      cc: [],
      subject: 'Hello\r\nX-Injected: yes',
      text: 'body',
      messageId: '<ok-1@example.test>',
      inReplyTo: '<bad id>\r\nX-Evil: 1',
      references: ['<valid-ref@example.test>', 'no-brackets@example.test', '<space inside@example.test>', `<${'a'.repeat(305)}@x.test>`],
      date: new Date('2026-10-16T08:00:00Z'),
      attachments: [
        { filename: 'f.bin', contentType: 'text/plain\r\nX-Bad: 1', content: Buffer.from('abc') },
        { filename: 'g.bin', contentType: `application/${'z'.repeat(160)}`, content: Buffer.from('def') },
      ],
    })).toString('utf8');

    expect(mime).not.toMatch(/^Bcc:/im);
    expect(mime).not.toMatch(/^X-Injected:/im);
    expect(mime).not.toMatch(/^X-Evil:/im);
    expect(mime).not.toMatch(/^X-Bad:/im);
    expect(mime).not.toMatch(/^In-Reply-To:/im);
    expect(mime).toMatch(/^References: <valid-ref@example\.test>\r?$/m);
    expect(mime).not.toContain('no-brackets@example.test');
    expect(mime).toContain('Content-Type: application/octet-stream; name=f.bin');
    expect(mime).toContain('Content-Type: application/octet-stream; name=g.bin');
  });

  it('P2-3b: does not leak Message-ID from another account via replyToId when composing outbound reply', async () => {
    const secretMsgRaw = await composeMail({
      from: { name: 'Other', address: 'other@example.test' },
      to: ['a@sylway.cloud'],
      cc: [],
      subject: 'Private A',
      text: 'secret',
      messageId: '<private-account-a@example.test>',
      date: new Date('2026-10-16T08:00:00Z'),
      attachments: [],
    });

    const sentRaw: Buffer[] = [];
    const transport: MailTransport = {
      async imap(_c, secret) {
        const isA = secret.username === 'a@sylway.cloud';
        return {
          async folders() { return [{ path: 'INBOX', attribs: [] }, { path: 'Sent', attribs: ['\\Sent'] }]; },
          async open() { return { uidValidity: 1, uidNext: 2 }; },
          async uidsAfter(after) { return isA && after < 1 ? [1] : []; },
          async fetch() { return isA ? [{ uid: 1, seen: false, raw: secretMsgRaw }] : []; },
          async hasMessageId() { return false; },
          async append() { /* noop */ },
          async close() { /* noop */ },
        };
      },
      async smtpVerify() { /* noop */ },
      async smtpSend(_c, _s, _i, _e, raw) {
        sentRaw.push(raw);
        return { response: '250 OK', accepted: ['buyer@example.test'], rejected: [] };
      },
    };

    const t = await setupServer(transport);
    const accA = await t.account('a@sylway.cloud');
    const accB = await t.account('b@sylway.cloud');
    await t.bind(accA);
    await t.bind(accB);
    const syncA = await t.sync(accA);
    const msgAId = syncA.body.workspace.state.email.messages.find((m: any) => m.messageId === '<private-account-a@example.test>').id;

    const sendRes = await t.owner.post(W + t.ws.id + '/email/sends').send({
      requestKey: 'w173-cross-reply',
      input: {
        accountId: accB,
        from: 'b@sylway.cloud',
        to: 'buyer@example.test',
        cc: '',
        bcc: '',
        subject: 'Re: spoof',
        body: 'hi',
        replyToId: msgAId,
        template: '',
        links: [],
        fileIds: [],
      },
    });
    expect(sendRes.status).toBe(200);
    expect(sentRaw).toHaveLength(1);
    const sentText = sentRaw[0].toString('utf8');
    expect(sentText).not.toContain('<private-account-a@example.test>');
    expect(sentText).not.toMatch(/^In-Reply-To:/im);
    expect(sentText).not.toMatch(/^References:/im);
  });
});
