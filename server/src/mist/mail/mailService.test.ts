import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMistLocalRuntime } from '../local';
import { createMistServer } from '../server';
import { composeMail, classifySmtpError, describeMailError, type MailImapSession, type MailTransport } from './transport';
import { htmlToPlainText, MAIL_HTML_MAX_CHARS, MAIL_OUTBOUND_MAX_ATTACHMENTS, MistMailService, orphanedEmailFileIds, orphanedEmailFiles, pickMailFolders, sanitizeMailAttachmentName } from './service';
/** Test mail hosts are fakes behind a stub transport; resolve them to a documentation-range public address. */
const publicMailHost = async () => ['93.184.216.34'];

/**
 * 智能邮箱收发：用内存 IMAP/SMTP 替身覆盖服务端全链路（凭据、同步去重、附件隔离、发送幂等与安全重试）。
 * 真实协议另在服务器内部测试邮箱上实测，见交付记录。
 */
type Box = { uidValidity: number; nextUid: number; attribs: string[]; messages: Array<{ uid: number; raw: Buffer; seen: boolean }>; fail?: boolean };
type Mailbox = { password: string; boxes: Map<string, Box> };
const SECRET = 'S3cret-only-in-test';
class FakeMail {
  boxes = new Map<string, Mailbox>(); deliveries: Array<{ from: string; to: string[]; raw: Buffer }> = []; attemptsSeen: string[][] = []; smtpMode: 'ok' | 'reject-login' | 'drop-after-data' | 'deliver-then-drop' = 'ok';
  /** 服务器在 RCPT 阶段拒收的地址（550 原文）；全部被拒时与真实 SMTP 一样以信封错误结束，不提交正文。 */
  rejectRcpt = new Set<string>();
  add(address: string, password = SECRET) { this.boxes.set(address, { password, boxes: new Map([['INBOX', { uidValidity: 7, nextUid: 1, attribs: [], messages: [] }], ['Sent', { uidValidity: 9, nextUid: 1, attribs: ['\\Sent'], messages: [] }], ['Trash', { uidValidity: 3, nextUid: 1, attribs: ['\\Trash'], messages: [] }]]) }); }
  put(address: string, folder: string, raw: Buffer, seen = false) { const box = this.boxes.get(address)!.boxes.get(folder)!; box.messages.push({ uid: box.nextUid++, raw, seen }); }
  login(user: string, password: string) { const box = this.boxes.get(user); if (!box || box.password !== password) throw Object.assign(new Error('Invalid credentials (Failure)'), { textCode: 'AUTHENTICATIONFAILED', source: 'authentication' }); return box; }
  transport(): MailTransport {
    const self = this;
    return {
      async imap(_config, secret) {
        const mailbox = self.login(secret.username, secret.password); let open: Box | undefined;
        const session: MailImapSession = {
          async folders() { return [...mailbox.boxes.entries()].map(([p, b]) => ({ path: p, attribs: b.attribs })); },
          async open(p) { const box = mailbox.boxes.get(p); if (!box || box.fail) throw Object.assign(new Error('Mailbox unavailable'), { textCode: 'UNAVAILABLE' }); open = box; return { uidValidity: box.uidValidity, uidNext: box.nextUid }; },
          async uidsAfter(after) { return open!.messages.filter(m => m.uid > after).map(m => m.uid); },
          async fetch(uids) { return open!.messages.filter(m => uids.includes(m.uid)).map(m => ({ uid: m.uid, seen: m.seen, raw: m.raw })); },
          async hasMessageId(id) { return open!.messages.some(m => m.raw.toString('utf8').includes(id)); },
          async append(p, raw) { const box = mailbox.boxes.get(p)!; box.messages.push({ uid: box.nextUid++, raw, seen: true }); },
          async close() { /* noop */ },
        };
        return session;
      },
      async smtpVerify(_config, secret) { if (self.smtpMode === 'reject-login') throw Object.assign(new Error('Invalid login'), { code: 'EAUTH', mailStage: 'login', mailReplied: true }); self.login(secret.username, secret.password); },
      async smtpSend(_config, secret, _insecure, envelope, raw) {
        if (self.smtpMode === 'reject-login') throw Object.assign(new Error('Invalid login: 535'), { code: 'EAUTH', responseCode: 535, mailStage: 'login', mailReplied: true });
        self.login(secret.username, secret.password);
        if (self.smtpMode === 'drop-after-data') throw Object.assign(new Error('Connection closed unexpectedly'), { code: 'ECONNECTION', command: 'CONN', mailStage: 'send', mailReplied: false });
        const rejected = envelope.to.filter(to => self.rejectRcpt.has(to)), accepted = envelope.to.filter(to => !self.rejectRcpt.has(to));
        const rejectedErrors = rejected.map(to => Object.assign(new Error('Recipient command failed'), { recipient: to, responseCode: 550, response: `550 5.1.1 <${to}>: Recipient address rejected: User unknown` }));
        self.attemptsSeen.push([...envelope.to]);
        if (!accepted.length) throw Object.assign(new Error("Can't send mail - all recipients were rejected"), { code: 'EENVELOPE', responseCode: 550, response: rejectedErrors[0]?.response, rejected, rejectedErrors, mailStage: 'send', mailReplied: true });
        self.deliveries.push({ from: envelope.from, to: accepted, raw });
        for (const to of accepted) if (self.boxes.has(to)) self.put(to, 'INBOX', raw);
        if (self.smtpMode === 'deliver-then-drop') throw Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT', command: 'CONN', mailStage: 'send', mailReplied: false });
        return { response: '250 2.0.0 Ok: queued as TEST', accepted, rejected, rejectedReplies: rejected.map((address, i) => ({ address, reply: rejectedErrors[i].response })) };
      },
    };
  }
}
const transport = (host = '127.0.0.1') => ({ imapHost: host, imapPort: 993, imapSecure: true, smtpHost: host, smtpPort: 587, smtpSecure: false });
const raw = (subject: string, opts: { from?: string; to?: string; messageId?: string; inReplyTo?: string; attachment?: { name: string; body: string } } = {}) => composeMail({ from: { name: 'Buyer Demo', address: opts.from || 'customer-demo@sylway.cloud' }, to: [opts.to || 'sales@sylway.cloud'], cc: [], subject, text: `正文：${subject}`, messageId: opts.messageId || `<${subject.replace(/\W/g, '')}-${Math.random().toString(36).slice(2)}@sylway.cloud>`, date: new Date('2026-10-16T08:00:00Z'), inReplyTo: opts.inReplyTo, attachments: opts.attachment ? [{ filename: opts.attachment.name, contentType: 'text/plain', content: Buffer.from(opts.attachment.body) }] : [] });

let directory: string, fake: FakeMail, n = 0;
beforeEach(async () => { directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mist-mail-')); vi.stubEnv('MIST_LOCAL_WORKSPACE', '1'); vi.stubEnv('NODE_ENV', 'test'); vi.stubEnv('MIST_MAIL_ALLOWED_HOSTS', '127.0.0.1'); vi.stubEnv('MIST_MAIL_INSECURE_TLS_HOSTS', '127.0.0.1'); fake = new FakeMail(); fake.add('sales@sylway.cloud'); fake.add('customer-demo@sylway.cloud'); fake.add('finance@sylway.cloud'); });
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(directory, { recursive: true, force: true }); });
const W = '/api/mist/workspaces/';
async function setup() {
  const local = createMistLocalRuntime({ directory }), app = createMistServer(undefined, { local, mailResolve:publicMailHost, mailTransport: fake.transport() });
  const owner = request.agent(app); await owner.get('/api/mist/session').expect(200);
  let ws = (await owner.get(W + 'default').expect(200)).body.workspace;
  const latest = async (client = owner) => (ws = (await client.get(W + ws.id).expect(200)).body.workspace);
  const command = async (type: string, payload: unknown, client = owner, status = 200) => { await latest(client); const r = await client.post(W + ws.id + '/commands').send({ requestId: 'mail-test-' + (++n), expectedRevision: ws.revision, command: { type, payload } }).expect(status); if (status === 200) ws = r.body.workspace; return r.body; };
  const account = async (address: string, kind: 'personal' | 'shared' = 'personal', memberIds: string[] = [], client = owner) => {
    const body = await command('email.account.save', { input: { address, displayName: address.split('@')[0], kind, memberIds, aliases: [], signature: '', transport: { ...transport(), username: address } } }, client);
    return body.receipt.result.id as string;
  };
  const bind = async (id: string, password = SECRET, client = owner, status = 200) => { const r = await client.put(W + ws.id + "/email/accounts/" + id + "/credential").send({ password }); if (r.status !== status) throw new Error(JSON.stringify(r.body)); return r; };
  const sync = (id: string, client = owner, status = 200) => client.post(W + ws.id + '/email/accounts/' + id + '/sync').send({}).expect(status);
  return { app, local, owner, get ws() { return ws; }, latest, command, account, bind, sync };
}
const realMessages = (ws: any, accountId: string) => ws.state.email.messages.filter((m: any) => m.accountId === accountId);

describe('智能邮箱真实收发（服务端）', () => {
  it('凭据只在登录校验成功后写入服务端私有文件，绝不回传或进入公司', async () => {
    const t = await setup(), id = await t.account('sales@sylway.cloud');
    const wrong = await t.bind(id, 'wrong-password', t.owner, 422);
    expect(wrong.body.error.code).toBe('MAIL_AUTH_FAILED');
    await expect(fs.stat(path.join(directory, 'mail-credentials', t.ws.id, id + '.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    let ws = await t.latest();
    expect(ws.state.email.accounts.find((a: any) => a.id === id)).toMatchObject({ connection: 'error', credentialSet: false, lastError: { code: 'MAIL_AUTH_FAILED' } });
    const ok = await t.bind(id);
    expect(ok.body.workspace.state.email.accounts.find((a: any) => a.id === id)).toMatchObject({ connection: 'connected', credentialSet: true, lastError: null });
    const stat = await fs.stat(path.join(directory, 'mail-credentials', t.ws.id, id + '.json'));
    expect(stat.mode & 0o777).toBe(0o600);
    ws = await t.latest();
    const store = await fs.readFile(path.join(directory, 'store.json'), 'utf8');
    for (const text of [JSON.stringify(ok.body), JSON.stringify(ws), store]) expect(text).not.toContain(SECRET);
    // 共享邮箱接入需要邮件账户管理权限；成员只能是本公司成员（按用户 ID）。
    await t.command('email.account.save', { input: { address: 'orders@sylway.cloud', displayName: 'orders', kind: 'shared', memberIds: ['someone-else'], aliases: [], signature: '', transport: { ...transport(), username: 'orders@sylway.cloud' } } }, t.owner, 404);
  });

  it('未登记内部主机时，拒绝指向本机、内网或解析到内网的邮件服务器，公网服务器可接入', async () => {
    vi.stubEnv('MIST_MAIL_ALLOWED_HOSTS', '');
    const dns: Record<string, string[]> = { 'mail.public.test': ['93.184.216.34'], 'mail.inside.test': ['10.1.2.3'], 'mail.mixed.test': ['93.184.216.35', '127.0.0.1'], 'mail.mapped.test': ['::ffff:192.168.1.5'] };
    const local = createMistLocalRuntime({ directory }), app = createMistServer(undefined, { local, mailResolve: async host => { if (!dns[host]) throw new Error('ENOTFOUND'); return dns[host]; }, mailTransport: fake.transport() });
    const owner = request.agent(app); await owner.get('/api/mist/session').expect(200);
    let ws = (await owner.get(W + 'default').expect(200)).body.workspace;
    const save = async (host: string) => { ws = (await owner.get(W + ws.id).expect(200)).body.workspace; const r = await owner.post(W + ws.id + '/commands').send({ requestId: 'mail-host-' + (++n), expectedRevision: ws.revision, command: { type: 'email.account.save', payload: { input: { address: 'staff-' + n + '@example.test', displayName: 'staff', kind: 'personal', memberIds: [], aliases: [], signature: '', transport: { ...transport(host), username: 'sales@sylway.cloud' } } } } }); if (r.status !== 200) throw new Error(host + ' save ' + r.status + ' ' + JSON.stringify(r.body).slice(0, 300)); return r.body.receipt.result.id as string; };
    const bind = async (id: string) => owner.put(W + ws.id + '/email/accounts/' + id + '/credential').send({ password: SECRET });
    await expect(save('::1')).rejects.toThrow('收信服务器格式无效');
    for (const host of ['127.0.0.1', '10.0.0.8', '169.254.169.254', 'mail.inside.test', 'mail.mixed.test', 'mail.mapped.test']) {
      const r = await bind(await save(host));
      expect(r.status, host).toBe(422);expect(r.body.error.code, host).toBe('MAIL_HOST_NOT_ALLOWED');
    }
    const unresolved = await bind(await save('mail.unknown.test'));
    expect(unresolved.status).toBe(422);expect(unresolved.body.error.code).toBe('MAIL_HOST_UNRESOLVED');
    // Host check passes; the stub server then authenticates the mailbox normally.
    const accepted = await bind(await save('mail.public.test'));
    expect(accepted.status, JSON.stringify(accepted.body).slice(0, 300)).toBe(200);
  });

  it('客户端不能直接写入收信/发信结果；不在允许范围的服务器被拒绝', async () => {
    const t = await setup(), id = await t.account('sales@sylway.cloud');
    const forged = await t.command('email.server.sync', { accountId: id, at: new Date().toISOString(), folders: [], messages: [], files: [], lastError: null }, t.owner, 400);
    expect(forged.error.code).toBe('INVALID_COMMAND');
    await t.command('email.server.send.finish', { id: 'x', outcome: 'accepted', code: '', message: '' }, t.owner, 400);
    await t.command('email.account.save', { id, input: { address: 'sales@sylway.cloud', displayName: 'sales', kind: 'personal', memberIds: [], aliases: [], signature: '', transport: { ...transport('10.0.0.8'), username: 'sales@sylway.cloud' } } });
    expect((await t.bind(id, SECRET, t.owner, 422)).body.error.code).toBe('MAIL_HOST_NOT_ALLOWED');
  });

  it('按 UIDVALIDITY + UID 增量同步，不重复入库；附件写入私有文件并可下载；部分文件夹失败单独记录', async () => {
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);
    fake.put('sales@sylway.cloud', 'INBOX', await raw('PO 确认', { attachment: { name: 'po.txt', body: 'PO-88231 内容' } }));
    fake.put('sales@sylway.cloud', 'Sent', await raw('样品寄出', { from: 'sales@sylway.cloud', to: 'customer-demo@sylway.cloud' }), true);
    fake.put('sales@sylway.cloud', 'Trash', await raw('垃圾'));
    const first = await t.sync(id);
    expect(first.body.sync).toMatchObject({ added: 2, skipped: 0 });
    let ws = first.body.workspace, rows = realMessages(ws, id);
    expect(rows.map((m: any) => [m.folder, m.subject, m.example]).sort()).toEqual([['inbox', 'PO 确认', false], ['sent', '样品寄出', false]]);
    const po = rows.find((m: any) => m.subject === 'PO 确认');
    expect(po.remote).toEqual({ folder: 'INBOX', uid: 1, uidValidity: 7, hash:expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(po.attachments[0]).toMatchObject({ name: 'po.txt', fileId: expect.any(String) });
    const download = await t.owner.get(W + ws.id + '/files/' + po.attachments[0].fileId).buffer(true).expect(200);
    expect(Buffer.from(download.body).toString('utf8')).toBe('PO-88231 内容');
    // 再同步：没有新邮件，不重复
    const again = await t.sync(id);
    expect(again.body.sync).toMatchObject({ added: 0 }); expect(realMessages(again.body.workspace, id)).toHaveLength(2);
    // 新邮件只增量拉取；已发送文件夹失败时其余照常，并保留失败记录
    fake.put('sales@sylway.cloud', 'INBOX', await raw('付款通知'));
    fake.boxes.get('sales@sylway.cloud')!.boxes.get('Sent')!.fail = true;
    const partial = await t.sync(id);
    ws = partial.body.workspace;
    expect(realMessages(ws, id)).toHaveLength(3);
    expect(ws.state.email.accounts.find((a: any) => a.id === id)).toMatchObject({ connection: 'partial', failedFolders: ['已发送'] });
    fake.boxes.get('sales@sylway.cloud')!.boxes.get('Sent')!.fail = false;
    // UIDVALIDITY 变化：重新编号的同一封邮件按 Message-ID 认回，不重复
    const inbox = fake.boxes.get('sales@sylway.cloud')!.boxes.get('INBOX')!; inbox.uidValidity = 8; inbox.messages.forEach((m, i) => { m.uid = 100 + i; }); inbox.nextUid = 200;
    const reset = await t.sync(id);
    expect(reset.body.sync.added).toBe(0); expect(reset.body.sync.merged).toBe(2);
    expect(realMessages(reset.body.workspace, id)).toHaveLength(3);
    expect(reset.body.workspace.state.email.accounts.find((a: any) => a.id === id)).toMatchObject({ connection: 'connected', failedFolders: [] });
  });

  it('连接或认证失败时同步记录错误，不改动已同步邮件', async () => {
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);
    fake.put('sales@sylway.cloud', 'INBOX', await raw('第一封'));
    await t.sync(id);
    fake.boxes.get('sales@sylway.cloud')!.password = 'rotated';
    const failed = await t.sync(id);
    expect(failed.body.sync.error).toContain('用户名或密码不正确');
    expect(failed.body.workspace.state.email.accounts.find((a: any) => a.id === id)).toMatchObject({ connection: 'error', lastError: { code: 'MAIL_AUTH_FAILED' } });
    expect(realMessages(failed.body.workspace, id)).toHaveLength(1);
  });

  it('按用户 ID 隔离：成员看不到他人个人邮箱的邮件与附件，也不能操作；共享邮箱只给授权成员', async () => {
    const t = await setup(), personal = await t.account('sales@sylway.cloud'); await t.bind(personal);
    fake.put('sales@sylway.cloud', 'INBOX', await raw('私人报价', { attachment: { name: 'secret.txt', body: 'private' } }));
    const synced = (await t.sync(personal)).body.workspace, mail = realMessages(synced, personal)[0];
    await t.command('email.followUp', { id: mail.id, owner: '本地操作员', due: '2026-10-20', note: '' });
    await request(t.app).get('/api/mist/session');
    // 授权 local-sales 进入公司
    await t.latest();
    await t.owner.post(W + t.ws.id + '/members').send({ requestId: 'mail-member-' + (++n), expectedRevision: t.ws.revision, action: 'add', account: 'local-sales' }).expect(200);
    const shared = await t.account('finance@sylway.cloud', 'shared', ['local-sales']); await t.bind(shared);
    fake.put('finance@sylway.cloud', 'INBOX', await raw('共享来信', { to: 'finance@sylway.cloud' }));
    await t.sync(shared);
    const sales = request.agent(t.app); await sales.get('/api/mist/session').expect(200); await sales.post('/api/mist/session').send({ profileId: 'local-sales' }).expect(200);
    const seen = (await sales.get(W + t.ws.id).expect(200)).body.workspace;
    const text = JSON.stringify(seen);
    expect(seen.state.email.accounts.map((a: any) => a.address)).toContain('finance@sylway.cloud');
    expect(seen.state.email.accounts.map((a: any) => a.address)).not.toContain('sales@sylway.cloud');
    expect(text).not.toContain('私人报价'); expect(text).not.toContain(mail.id);
    expect(seen.state.email.messages.map((m: any) => m.subject)).toContain('共享来信');
    await sales.get(W + t.ws.id + '/files/' + mail.attachments[0].fileId).expect(404);
    const flag = await sales.post(W + t.ws.id + '/commands').send({ requestId: 'mail-test-' + (++n), expectedRevision: seen.revision, command: { type: 'email.flag', payload: { id: mail.id, flag: 'starred', value: true } } }).expect(404);
    expect(flag.body.error.code).toBe('NOT_FOUND');
    await sales.post(W + t.ws.id + '/email/accounts/' + personal + '/sync').send({}).expect(404);
    // 成员不能把他人邮件的附件挂进草稿
    await sales.post(W + t.ws.id + '/commands').send({ requestId: 'mail-test-' + (++n), expectedRevision: seen.revision, command: { type: 'email.draft.save', payload: { input: { accountId: shared, from: 'finance@sylway.cloud', to: 'x@sylway.cloud', cc: '', bcc: '', subject: 's', body: '', template: '', links: [], fileIds: [mail.attachments[0].fileId] } } } }).expect(404);
    // 共享成员不是接入人：不能改账号设置或绑定凭据
    await sales.put(W + t.ws.id + '/email/accounts/' + shared + '/credential').send({ password: SECRET }).expect(403);
  });

  it('回复经 SMTP 真实投递，生成已发送记录并保留来源；同一请求重放不重复投递', async () => {
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);
    const original = '<po-thread-1@sylway.cloud>';
    fake.put('sales@sylway.cloud', 'INBOX', await raw('询价', { messageId: original, attachment: { name: 'spec.txt', body: 'spec' } }));
    let ws = (await t.sync(id)).body.workspace; const parent = realMessages(ws, id)[0];
    const customer = ws.state.customers[0];
    await t.command('email.link', { id: parent.id, link: { kind: 'customer', id: customer.id } });
    const draft = (await t.command('email.draft.save', { input: { accountId: id, from: 'sales@sylway.cloud', to: 'customer-demo@sylway.cloud', cc: '', bcc: 'finance@sylway.cloud', subject: 'Re: 询价', body: '报价见附件', template: '', links: [{ kind: 'customer', id: customer.id }], fileIds: [parent.attachments[0].fileId], replyToId: parent.id } })).receipt.result.id;
    ws = await t.latest();
    const input = { ...ws.state.email.drafts.find((d: any) => d.id === draft) }; delete input.id; delete input.createdAt; delete input.updatedAt; delete input.updatedBy;
    const body = { requestKey: 'send-key-0001', draftId: draft, input };
    const sent = await t.owner.post(W + ws.id + '/email/sends').send(body).expect(200);
    expect(sent.body.send.status).toBe('sent');
    expect(fake.deliveries).toHaveLength(1);
    expect(fake.deliveries[0].to.sort()).toEqual(['customer-demo@sylway.cloud', 'finance@sylway.cloud']);
    const mime = fake.deliveries[0].raw.toString('utf8');
    expect(mime).toContain(`In-Reply-To: ${original}`); expect(mime).toContain('spec.txt'); expect(mime).not.toMatch(/^Bcc:/mi);
    ws = sent.body.workspace;
    const record = ws.state.email.sends[0];
    expect(record).toMatchObject({ status: 'sent', response: expect.stringContaining('250') });
    const copy = ws.state.email.messages.find((m: any) => m.id === record.sentMessageId);
    expect(copy).toMatchObject({ folder: 'sent', threadId: parent.threadId, links: [{ kind: 'customer', id: customer.id }], example: false });
    expect(ws.state.email.drafts.some((d: any) => d.id === draft)).toBe(false);
    // 已发送远端副本：再同步按 Message-ID 合并，不重复
    const resync = await t.sync(id);
    expect(realMessages(resync.body.workspace, id).filter((m: any) => m.folder === 'sent')).toHaveLength(1);
    // 同一 requestKey 重放：返回原记录，不再投递
    const replay = await t.owner.post(W + ws.id + '/email/sends').send(body).expect(200);
    expect(replay.body.send).toMatchObject({ id: record.id, status: 'sent', replayed: true });
    expect(fake.deliveries).toHaveLength(1);
    // 收件方真实收到
    expect(fake.boxes.get('customer-demo@sylway.cloud')!.boxes.get('INBOX')!.messages).toHaveLength(1);
  });

  it('明确失败可重发；结果不确定不自动重发，必须核对或确认未送达后才重发', async () => {
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);
    const input = { accountId: id, from: 'sales@sylway.cloud', to: 'customer-demo@sylway.cloud', cc: '', bcc: '', subject: '出货通知', body: '已出运', template: '', links: [], fileIds: [] };
    fake.smtpMode = 'reject-login';
    const failed = await t.owner.post(W + t.ws.id + '/email/sends').send({ requestKey: 'send-key-fail1', input }).expect(200);
    expect(failed.body.send.status).toBe('failed');
    const sendId = failed.body.send.id;
    fake.smtpMode = 'ok';
    const retried = await t.owner.post(W + t.ws.id + '/email/sends/' + sendId + '/retry').send({}).expect(200);
    expect(retried.body.send.status).toBe('sent'); expect(fake.deliveries).toHaveLength(1);
    await t.owner.post(W + t.ws.id + '/email/sends/' + sendId + '/retry').send({}).expect(422);

    fake.smtpMode = 'drop-after-data';
    const unknown = await t.owner.post(W + t.ws.id + '/email/sends').send({ requestKey: 'send-key-unk1', input: { ...input, subject: '不确定' } }).expect(200);
    expect(unknown.body.send.status).toBe('unknown');
    const uid = unknown.body.send.id;
    const blind = await t.owner.post(W + t.ws.id + '/email/sends/' + uid + '/retry').send({}).expect(409);
    expect(blind.body.error.code).toBe('SEND_RESULT_UNCERTAIN');
    const check = await t.owner.post(W + t.ws.id + '/email/sends/' + uid + '/verify').send({}).expect(200);
    expect(check.body.send.status).toBe('unknown');
    fake.smtpMode = 'ok';
    const confirmed = await t.owner.post(W + t.ws.id + '/email/sends/' + uid + '/retry').send({ confirmUnknown: true }).expect(200);
    expect(confirmed.body.send.status).toBe('sent'); expect(fake.deliveries).toHaveLength(2);
    const record = confirmed.body.workspace.state.email.sends.find((s: any) => s.id === uid);
    expect(record.attempts.map((a: any) => a.outcome)).toEqual(['claimed', 'unknown', 'not_found', 'claimed', 'accepted']);

    // 发给自己且已送达但连接中断：核对按 Message-ID 找到后确认已发送，不重发
    fake.smtpMode = 'deliver-then-drop';
    const self = await t.owner.post(W + t.ws.id + '/email/sends').send({ requestKey: 'send-key-self1', input: { ...input, to: 'sales@sylway.cloud', subject: '抄给自己' } }).expect(200);
    expect(self.body.send.status).toBe('unknown');
    const verified = await t.owner.post(W + t.ws.id + '/email/sends/' + self.body.send.id + '/verify').send({}).expect(200);
    expect(verified.body.send.status).toBe('sent'); expect(fake.deliveries).toHaveLength(3);
  });

  it('部分收件人被拒：记录收件人级结果；只对被拒收件人重发，已接收者不会再收到；全部被拒为失败', async () => {
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);
    const send = (key: string, patch: Record<string, string> = {}) => t.owner.post(W + t.ws.id + '/email/sends').send({ requestKey: key, input: { accountId: id, from: 'sales@sylway.cloud', to: 'customer-demo@sylway.cloud, bounce@sylway.cloud', cc: 'finance@sylway.cloud', bcc: '', subject: '装箱单', body: '见附件', template: '', links: [], fileIds: [], ...patch } }).expect(200);
    const sentBox = () => fake.boxes.get('sales@sylway.cloud')!.boxes.get('Sent')!.messages;
    fake.rejectRcpt.add('bounce@sylway.cloud');
    const first = await send('send-key-part1');
    expect(first.body.send.status).toBe('partial');
    let ws = first.body.workspace, record = ws.state.email.sends.find((s: any) => s.id === first.body.send.id);
    expect(record.recipients.map((r: any) => [r.address, r.role, r.status])).toEqual([['customer-demo@sylway.cloud', 'to', 'accepted'], ['bounce@sylway.cloud', 'to', 'rejected'], ['finance@sylway.cloud', 'cc', 'accepted']]);
    expect(record.recipients[1].reply).toContain('550 5.1.1 <bounce@sylway.cloud>');
    expect(record.attempts.map((a: any) => a.outcome)).toEqual(['claimed', 'partial']);
    // 已发送副本只生成一份并如实关联发送记录；远端"已发送"只写一次
    const copies = () => realMessages(ws, id).filter((m: any) => m.folder === 'sent' && m.sendId === record.id);
    expect(copies()).toHaveLength(1); expect(sentBox()).toHaveLength(1);
    expect(ws.state.events.some((e: any) => e.text.includes('部分收件人'))).toBe(true);
    // 同一请求重放：返回部分接收状态，不再投递
    const replay = await send('send-key-part1');
    expect(replay.body.send).toMatchObject({ id: record.id, status: 'partial', replayed: true }); expect(fake.attemptsSeen).toHaveLength(1);
    // 重发：信封只含被拒收件人；仍被拒 → 仍为部分接收
    const again = await t.owner.post(W + t.ws.id + '/email/sends/' + record.id + '/retry').send({}).expect(200);
    expect(fake.attemptsSeen[1]).toEqual(['bounce@sylway.cloud']); expect(again.body.send.status).toBe('partial');
    // 修复后重发：只投给被拒者，整封变为已发送；已接收者收件箱仍只有一封
    fake.rejectRcpt.clear();
    const fixed = await t.owner.post(W + t.ws.id + '/email/sends/' + record.id + '/retry').send({}).expect(200);
    expect(fake.attemptsSeen[2]).toEqual(['bounce@sylway.cloud']); expect(fixed.body.send.status).toBe('sent');
    ws = fixed.body.workspace; record = ws.state.email.sends.find((s: any) => s.id === record.id);
    expect(record.recipients.every((r: any) => r.status === 'accepted')).toBe(true);
    expect(record.attempts.map((a: any) => a.outcome)).toEqual(['claimed', 'partial', 'claimed', 'failed', 'claimed', 'accepted']);
    expect(fake.boxes.get('customer-demo@sylway.cloud')!.boxes.get('INBOX')!.messages).toHaveLength(1);
    expect(fake.boxes.get('finance@sylway.cloud')!.boxes.get('INBOX')!.messages).toHaveLength(1);
    expect(copies()).toHaveLength(1); expect(sentBox()).toHaveLength(1);
    await t.owner.post(W + t.ws.id + '/email/sends/' + record.id + '/retry').send({}).expect(422);

    // 全部被拒：失败、不生成已发送副本；修复后安全重发
    fake.rejectRcpt.add('nobody@sylway.cloud');
    const all = await send('send-key-allrj', { to: 'nobody@sylway.cloud', cc: '' });
    expect(all.body.send.status).toBe('failed');
    let rec = all.body.workspace.state.email.sends.find((s: any) => s.id === all.body.send.id);
    expect(rec.recipients).toMatchObject([{ address: 'nobody@sylway.cloud', status: 'rejected', reply: expect.stringContaining('550') }]); expect(rec.sentMessageId).toBeUndefined();
    fake.rejectRcpt.clear();
    const ok = await t.owner.post(W + t.ws.id + '/email/sends/' + rec.id + '/retry').send({}).expect(200);
    expect(ok.body.send.status).toBe('sent');
    rec = ok.body.workspace.state.email.sends.find((s: any) => s.id === rec.id); expect(rec.sentMessageId).toEqual(expect.any(String));

    // 全部接收：每个收件人都记为已接收
    const full = await send('send-key-full1', { to: 'customer-demo@sylway.cloud' });
    expect(full.body.send.status).toBe('sent');
    expect(full.body.workspace.state.email.sends.find((s: any) => s.id === full.body.send.id).recipients.map((r: any) => r.status)).toEqual(['accepted', 'accepted']);
  });

  it('多收件人结果不确定时，在本邮箱找到副本不能确认其他收件人；只有收件人全是本邮箱自身时才确认', async () => {
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);
    fake.smtpMode = 'deliver-then-drop';
    const multi = await t.owner.post(W + t.ws.id + '/email/sends').send({ requestKey: 'send-key-mult1', input: { accountId: id, from: 'sales@sylway.cloud', to: 'sales@sylway.cloud, customer-demo@sylway.cloud', cc: '', bcc: '', subject: '多收件人中断', body: '', template: '', links: [], fileIds: [] } }).expect(200);
    expect(multi.body.send.status).toBe('unknown');
    const check = await t.owner.post(W + t.ws.id + '/email/sends/' + multi.body.send.id + '/verify').send({}).expect(200);
    expect(check.body.send).toMatchObject({ status: 'unknown', found: true, confirmed: false });
    const rec = check.body.workspace.state.email.sends.find((s: any) => s.id === multi.body.send.id);
    expect(rec.recipients.map((r: any) => r.status)).toEqual(['unknown', 'unknown']); expect(rec.attempts.at(-1).outcome).toBe('copy_found'); expect(rec.sentMessageId).toBeUndefined();
    // 仍不能盲目重发
    await t.owner.post(W + t.ws.id + '/email/sends/' + rec.id + '/retry').send({}).expect(409);
    expect(fake.deliveries).toHaveLength(1);
  });

  it('重绑到新收信来源：清空旧游标、换代际，新来源同号 UID 正常入库；旧邮件保留；仅改发信设置不重置', async () => {
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);
    for (let i = 1; i <= 42; i++) fake.put('sales@sylway.cloud', 'INBOX', await raw(`旧来源 ${i}`));
    let ws = (await t.sync(id)).body.workspace;
    expect(ws.state.email.accounts.find((a: any) => a.id === id).folders.find((f: any) => f.remote === 'INBOX')).toMatchObject({ uidValidity: 7, lastUid: 42 });
    const oldIds = realMessages(ws, id).map((m: any) => m.id), ownerId = ws.state.email.accounts.find((a: any) => a.id === id).ownerId;
    // 新来源（不同地址与服务器），同样 UIDVALIDITY=7，UID 从 1 开始
    fake.add('factory-demo@sylway.cloud');
    fake.put('factory-demo@sylway.cloud', 'INBOX', await raw('新来源第一封', { to: 'factory-demo@sylway.cloud', messageId: '<new-source-1@sylway.cloud>' }));
    await t.command('email.account.save', { id, input: { address: 'factory-demo@sylway.cloud', displayName: 'factory', kind: 'personal', memberIds: [], aliases: [], signature: '', transport: { ...transport('127.0.0.1'), imapPort: 143, imapSecure: false, username: 'factory-demo@sylway.cloud' } } });
    let acct = t.ws.state.email.accounts.find((a: any) => a.id === id);
    expect(acct).toMatchObject({ sourceGeneration: 2, folders: [], credentialSet: false, connection: 'not_connected', ownerId, memberIds: [] });
    await t.bind(id);
    const fresh = await t.sync(id);
    expect(fresh.body.sync.added).toBe(1); expect(fresh.body.sync.skipped).toBe(0);
    ws = fresh.body.workspace;
    const added = realMessages(ws, id).find((m: any) => m.subject === '新来源第一封');
    expect(added).toMatchObject({ source: 2, remote: { folder: 'INBOX', uid: 1, uidValidity: 7 } });
    expect(oldIds.every((oid: string) => realMessages(ws, id).some((m: any) => m.id === oid))).toBe(true);
    expect(realMessages(ws, id)).toHaveLength(43);
    // 重复同步不重复入库
    expect((await t.sync(id)).body.sync).toMatchObject({ added: 0, merged: 0 });
    // 仅改发信设置：需重新校验凭据，但代际与收信游标不变，重新同步不重复导入
    await t.command('email.account.save', { id, input: { address: 'factory-demo@sylway.cloud', displayName: '工厂', kind: 'personal', memberIds: [], aliases: [], signature: '新签名', transport: { ...transport('127.0.0.1'), imapPort: 143, imapSecure: false, smtpPort: 465, smtpSecure: true, username: 'factory-demo@sylway.cloud' } } });
    acct = t.ws.state.email.accounts.find((a: any) => a.id === id);
    expect(acct).toMatchObject({ sourceGeneration: 2, credentialSet: false }); expect(acct.folders.find((f: any) => f.remote === 'INBOX')).toMatchObject({ lastUid: 1 });
    await t.bind(id);
    expect((await t.sync(id)).body.sync).toMatchObject({ added: 0 });
    // 只改显示名：不需要重新绑定
    await t.command('email.account.save', { id, input: { address: 'factory-demo@sylway.cloud', displayName: '工厂邮箱', kind: 'personal', memberIds: [], aliases: [], signature: '新签名', transport: { ...transport('127.0.0.1'), imapPort: 143, imapSecure: false, smtpPort: 465, smtpSecure: true, username: 'factory-demo@sylway.cloud' } } });
    expect(t.ws.state.email.accounts.find((a: any) => a.id === id)).toMatchObject({ sourceGeneration: 2, credentialSet: true });
  });

  it('设置允许投递域名时拒绝外部收件人，不登记发送；示例邮箱不能发送', async () => {
    vi.stubEnv('MIST_MAIL_ALLOWED_RECIPIENT_DOMAINS', 'sylway.cloud');
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);
    const blocked = await t.owner.post(W + t.ws.id + '/email/sends').send({ requestKey: 'send-key-ext01', input: { accountId: id, from: 'sales@sylway.cloud', to: 'buyer@example.com', cc: '', bcc: '', subject: 'x', body: '', template: '', links: [], fileIds: [] } }).expect(422);
    expect(blocked.body.error.code).toBe('MAIL_RECIPIENT_NOT_ALLOWED');
    expect((await t.latest()).state.email.sends).toHaveLength(0); expect(fake.deliveries).toHaveLength(0);
    const example = t.ws.state.email.accounts.find((a: any) => a.example);
    if (example) await t.owner.post(W + t.ws.id + '/email/sends').send({ requestKey: 'send-key-ex001', input: { accountId: example.id, from: example.address, to: 'sales@sylway.cloud', cc: '', bcc: '', subject: 'x', body: '', template: '', links: [], fileIds: [] } }).expect(422);
  });

  it('收件人按共享规则逐个拆分并检查域名：分号、全角分隔、空白、大写的 CC/BCC 外部地址都在登记前拒绝', async () => {
    vi.stubEnv('MIST_MAIL_ALLOWED_RECIPIENT_DOMAINS', 'sylway.cloud');
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);
    const base = { accountId: id, from: 'sales@sylway.cloud', to: 'customer-demo@sylway.cloud', cc: '', bcc: '', subject: '域名检查', body: '', template: '', links: [], fileIds: [] };
    const cases = [{ to: 'external@outside.test; customer-demo@sylway.cloud' }, { to: 'customer-demo@sylway.cloud；external@outside.test' }, { to: 'customer-demo@sylway.cloud external@outside.test' }, { cc: 'finance@sylway.cloud，EXTERNAL@OUTSIDE.TEST' }, { bcc: 'External@Outside.Test' }];
    for (const [i, patch] of cases.entries()) {
      const r = await t.owner.post(W + t.ws.id + '/email/sends').send({ requestKey: 'send-key-dom0' + i, input: { ...base, ...patch } }).expect(422);
      expect(r.body.error.code).toBe('MAIL_RECIPIENT_NOT_ALLOWED'); expect(r.body.error.message).toContain('external@outside.test');
    }
    expect((await t.latest()).state.email.sends).toHaveLength(0); expect(fake.deliveries).toHaveLength(0); expect(fake.attemptsSeen).toHaveLength(0);
    // 同一规则拆分的允许地址可正常投递，信封逐个地址
    const ok = await t.owner.post(W + t.ws.id + '/email/sends').send({ requestKey: 'send-key-dom-ok', input: { ...base, to: 'customer-demo@sylway.cloud；finance@sylway.cloud' } }).expect(200);
    expect(ok.body.send.status).toBe('sent'); expect(fake.attemptsSeen[0]).toEqual(['customer-demo@sylway.cloud', 'finance@sylway.cloud']);
  });

  it('发送意图：同一请求改内容被拒；同草稿/同内容的未决发送换新请求或重启后只回到原记录，不重复投递', async () => {
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);
    const input = { accountId: id, from: 'sales@sylway.cloud', to: 'customer-demo@sylway.cloud', cc: '', bcc: '', subject: '报价确认', body: '请确认报价', template: '', links: [], fileIds: [] };
    const draftId = (await t.command('email.draft.save', { input })).receipt.result.id as string;
    const post = (client: any, key: string, patch: Record<string, unknown> = {}, extra: Record<string, unknown> = { draftId }, status = 200) => client.post(W + t.ws.id + '/email/sends').send({ requestKey: key, ...extra, input: { ...input, ...patch } }).expect(status);
    // 同一意图改 To / 主题 / 正文：明确冲突，不投递；同内容重放仍只投递一次
    fake.smtpMode = 'ok';
    const first = await post(t.owner, 'send-key-int01', {}, {});
    expect(first.body.send.status).toBe('sent'); expect(fake.attemptsSeen).toHaveLength(1);
    for (const patch of [{ to: 'finance@sylway.cloud' }, { subject: '报价确认（改）' }, { body: '改过的正文' }]) {
      const r = await post(t.owner, 'send-key-int01', patch, {}, 409); expect(r.body.error.code).toBe('SEND_INTENT_CONFLICT');
    }
    expect((await post(t.owner, 'send-key-int01', { to: 'Customer-Demo@sylway.cloud' }, {})).body.send).toMatchObject({ id: first.body.send.id, replayed: true });
    expect(fake.attemptsSeen).toHaveLength(1);

    // 草稿发送：服务器已投递但连接中断 → 结果待核对
    fake.smtpMode = 'deliver-then-drop';
    const unknown = await post(t.owner, 'send-key-drf01');
    expect(unknown.body.send.status).toBe('unknown'); expect(fake.deliveries).toHaveLength(2);
    fake.smtpMode = 'ok';
    // 刷新后换新请求编号再发同一草稿：回到原记录，不投递
    const again = await post(t.owner, 'send-key-drf02');
    expect(again.body.send).toMatchObject({ id: unknown.body.send.id, status: 'unknown', replayed: true, recovered: true });
    // 服务重启（新运行时，同一数据目录）后仍回到原记录
    const restarted = createMistServer(undefined, { local: createMistLocalRuntime({ directory }), mailTransport: fake.transport() });
    const client = request.agent(restarted); await client.get('/api/mist/session').expect(200);
    const after = await post(client, 'send-key-drf03');
    expect(after.body.send).toMatchObject({ id: unknown.body.send.id, recovered: true });
    // 没有草稿、内容相同的新请求也不能绕过核对
    expect((await post(t.owner, 'send-key-drf04', {}, {})).body.send).toMatchObject({ id: unknown.body.send.id, recovered: true });
    // 同草稿改了内容：要求先处理原记录
    const changed = await post(t.owner, 'send-key-drf05', { body: '补充说明' }, { draftId }, 409);
    expect(changed.body.error.code).toBe('SEND_PENDING_VERIFY');
    expect(fake.deliveries).toHaveLength(2); expect(fake.attemptsSeen).toHaveLength(2);
    const ws = await t.latest();
    expect(ws.state.email.sends.filter((s: any) => s.draftId === draftId)).toHaveLength(1);

    // 明确失败后同草稿重新发送：新记录取代旧记录，旧记录不能再重发
    const draft2 = (await t.command('email.draft.save', { input: { ...input, subject: '样品寄送' } })).receipt.result.id as string;
    fake.smtpMode = 'reject-login';
    const failed = await post(t.owner, 'send-key-fai01', { subject: '样品寄送' }, { draftId: draft2 });
    expect(failed.body.send.status).toBe('failed');
    fake.smtpMode = 'ok';
    const resent = await post(t.owner, 'send-key-fai02', { subject: '样品寄送', body: '更新后的正文' }, { draftId: draft2 });
    expect(resent.body.send.status).toBe('sent'); expect(resent.body.send.id).not.toBe(failed.body.send.id);
    const old = resent.body.workspace.state.email.sends.find((s: any) => s.id === failed.body.send.id);
    expect(old.supersededById).toBe(resent.body.send.id);
    expect((await t.owner.post(W + t.ws.id + '/email/sends/' + old.id + '/retry').send({}).expect(422)).body.error.message).toContain('取代');
  });

  it('别名意图：B 回到未决的 A 后，A 变 sent / 重启 / 改内容时用 key B 重放都只回到 A，SMTP 始终 1 次', async () => {
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);
    const input = { accountId: id, from: 'sales@sylway.cloud', to: 'sales@sylway.cloud', cc: '', bcc: '', subject: '别名核对', body: '同一封邮件', template: '', links: [], fileIds: [] };
    const post = (client: any, key: string, patch: Record<string, unknown> = {}, status = 200) => client.post(W + t.ws.id + '/email/sends').send({ requestKey: key, input: { ...input, ...patch } }).expect(status);
    fake.smtpMode = 'deliver-then-drop';
    const a = await post(t.owner, 'alias-key-a01');
    expect(a.body.send.status).toBe('unknown'); expect(fake.deliveries).toHaveLength(1);
    fake.smtpMode = 'ok';
    // B 发出：服务端回到 A 并把 key B 登记为 A 的别名（B 的响应在客户端丢失也不影响）
    const b = await post(t.owner, 'alias-key-b01');
    expect(b.body.send).toMatchObject({ id: a.body.send.id, replayed: true, recovered: true, recoveredFor: 'alias-key-b01' });
    expect(b.body.workspace.state.email.sends.find((s: any) => s.id === a.body.send.id).aliasKeys).toEqual(['alias-key-b01']);
    expect(fake.deliveries).toHaveLength(1);
    // A 被核实为 sent，之后核对 B：仍回到 A，不当成新发送
    const verified = await t.owner.post(W + t.ws.id + '/email/sends/' + a.body.send.id + '/verify').send({}).expect(200);
    expect(verified.body.send.status).toBe('sent');
    const check = await post(t.owner, 'alias-key-b01');
    expect(check.body.send).toMatchObject({ id: a.body.send.id, status: 'sent', replayed: true, recoveredFor: 'alias-key-b01' });
    expect(fake.deliveries).toHaveLength(1);
    // 重启运行时（同一数据目录）后再核对 B：一样
    const restarted = createMistServer(undefined, { local: createMistLocalRuntime({ directory }), mailTransport: fake.transport() });
    const client = request.agent(restarted); await client.get('/api/mist/session').expect(200);
    expect((await post(client, 'alias-key-b01')).body.send).toMatchObject({ id: a.body.send.id, status: 'sent', recoveredFor: 'alias-key-b01' });
    // key B 改内容重放：意图冲突，不投递
    expect((await post(client, 'alias-key-b01', { body: '改过的正文' }, 409)).body.error.code).toBe('SEND_INTENT_CONFLICT');
    expect((await post(t.owner, 'alias-key-b01', { subject: '别名核对（改）' }, 409)).body.error.code).toBe('SEND_INTENT_CONFLICT');
    expect(fake.deliveries).toHaveLength(1);
    expect((await t.latest()).state.email.sends).toHaveLength(1);
  });
  it('别名意图：A 变 failed 并被新发送取代后，用 key B 核对仍只回到 A，不投递', async () => {
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);
    const input = { accountId: id, from: 'sales@sylway.cloud', to: 'customer-demo@sylway.cloud', cc: '', bcc: '', subject: '失败后核对', body: '同一封邮件', template: '', links: [], fileIds: [] };
    const post = (key: string, status = 200) => t.owner.post(W + t.ws.id + '/email/sends').send({ requestKey: key, input }).expect(status);
    fake.smtpMode = 'drop-after-data';
    const a = await post('alias-key-a02');
    expect(a.body.send.status).toBe('unknown'); expect(fake.deliveries).toHaveLength(0);
    fake.smtpMode = 'ok';
    expect((await post('alias-key-b02')).body.send).toMatchObject({ id: a.body.send.id, recovered: true, recoveredFor: 'alias-key-b02' });
    // 确认未送达后重发，服务器明确拒绝 → A 变 failed
    fake.smtpMode = 'reject-login';
    expect((await t.owner.post(W + t.ws.id + '/email/sends/' + a.body.send.id + '/retry').send({ confirmUnknown: true }).expect(200)).body.send.status).toBe('failed');
    fake.smtpMode = 'ok';
    expect(fake.deliveries).toHaveLength(0);
    const failedCheck = await post('alias-key-b02');
    expect(failedCheck.body.send).toMatchObject({ id: a.body.send.id, status: 'failed', replayed: true, recoveredFor: 'alias-key-b02' });
    expect(fake.deliveries).toHaveLength(0);
    // 新意图 C 明确重新发送：取代 A（这是 C 自己的 1 次投递）
    const c = await post('alias-key-c02');
    expect(c.body.send.status).toBe('sent'); expect(c.body.send.id).not.toBe(a.body.send.id); expect(fake.deliveries).toHaveLength(1);
    expect(c.body.workspace.state.email.sends.find((s: any) => s.id === a.body.send.id).supersededById).toBe(c.body.send.id);
    // 被取代后再核对 B：仍回到 A，不投递
    const superseded = await post('alias-key-b02');
    expect(superseded.body.send).toMatchObject({ id: a.body.send.id, status: 'failed', replayed: true, recoveredFor: 'alias-key-b02' });
    expect(fake.deliveries).toHaveLength(1); expect(fake.attemptsSeen).toHaveLength(1);
  });
  it('只在已发送中找到旧副本不能确认任何收件人：部分接收后补发自身断线，核对仍待确认', async () => {
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);
    fake.rejectRcpt.add('sales@sylway.cloud');
    const first = await t.owner.post(W + t.ws.id + '/email/sends').send({ requestKey: 'send-key-cpy01', input: { accountId: id, from: 'sales@sylway.cloud', to: 'customer-demo@sylway.cloud', cc: 'sales@sylway.cloud', bcc: '', subject: '副本核对', body: '', template: '', links: [], fileIds: [] } }).expect(200);
    expect(first.body.send.status).toBe('partial');
    expect(fake.boxes.get('sales@sylway.cloud')!.boxes.get('Sent')!.messages).toHaveLength(1);
    // 只补发给本邮箱自身，提交正文后断线且未投递
    fake.rejectRcpt.clear(); fake.smtpMode = 'drop-after-data';
    const retry = await t.owner.post(W + t.ws.id + '/email/sends/' + first.body.send.id + '/retry').send({}).expect(200);
    expect(retry.body.send.status).toBe('unknown');
    expect(fake.boxes.get('sales@sylway.cloud')!.boxes.get('INBOX')!.messages).toHaveLength(0);
    const check = await t.owner.post(W + t.ws.id + '/email/sends/' + first.body.send.id + '/verify').send({}).expect(200);
    expect(check.body.send).toMatchObject({ status: 'unknown', found: true, foundIn: ['sent'], confirmed: false });
    const rec = check.body.workspace.state.email.sends.find((s: any) => s.id === first.body.send.id);
    expect(rec.recipients.map((r: any) => [r.address, r.status])).toEqual([['customer-demo@sylway.cloud', 'accepted'], ['sales@sylway.cloud', 'unknown']]);
    expect(rec.attempts.at(-1)).toMatchObject({ outcome: 'copy_found', message: expect.stringContaining('已发送') });
  });

  it('文件夹选择与 SMTP 结果分类', () => {
    expect(pickMailFolders([{ path: 'INBOX', attribs: [] }, { path: 'Sent', attribs: ['\\Sent'] }, { path: 'Junk', attribs: ['\\Junk'] }, { path: 'Trash', attribs: ['\\Trash'] }])).toEqual([{ remote: 'INBOX', folder: 'inbox' }, { remote: 'Sent', folder: 'sent' }]);
    expect(classifySmtpError({ mailStage: 'connect', code: 'ECONNECTION' })).toBe('failed');
    expect(classifySmtpError({ mailStage: 'login', code: 'EAUTH' })).toBe('failed');
    expect(classifySmtpError({ mailStage: 'send', mailReplied: true, responseCode: 550 })).toBe('failed');
    expect(classifySmtpError({ mailStage: 'send', mailReplied: false, code: 'ETIMEDOUT', command: 'CONN' })).toBe('unknown');
    expect(classifySmtpError({ code: 'ESOCKET' })).toBe('unknown');
    const rejected550 = describeMailError({ responseCode: 550, response: '550 5.1.1 <x@y.test>: Recipient address rejected\r\n' }, 'smtp');
    expect(rejected550.code).toBe('SMTP_REJECTED');
    expect(rejected550.message).toContain('邮箱地址无效');
    expect(rejected550.message).not.toContain('Recipient address rejected');
    expect(describeMailError({ responseCode: 535, response: '535 5.7.8 Authentication credentials invalid' }, 'smtp')).toEqual({
      code: 'MAIL_AUTH_FAILED',
      message: '发信服务器拒绝登录：用户名或密码不正确',
    });
    const tooLarge = describeMailError({ responseCode: 552, response: '552 5.3.4 Message size exceeds fixed limit' }, 'smtp');
    expect(tooLarge.code).toBe('SMTP_REJECTED');
    expect(tooLarge.message).toContain('附件过大');
    expect(tooLarge.message).not.toContain('Message size');
    const rateLimited = describeMailError({ responseCode: 451, response: '451 4.7.0 Too many requests, rate limit exceeded' }, 'smtp');
    expect(rateLimited.code).toBe('SMTP_TEMPORARY_FAILURE');
    expect(rateLimited.message).toContain('发信频率受限');
    expect(rateLimited.message).not.toContain('Too many requests');
    const spamRejected = describeMailError({ responseCode: 554, response: '554 5.7.1 Message rejected due to spam policy' }, 'smtp');
    expect(spamRejected.code).toBe('SMTP_REJECTED');
    expect(spamRejected.message).toContain('对方邮箱拒收');
    expect(spamRejected.message).not.toContain('spam policy');
    expect(describeMailError({ code: 'EAUTH', responseCode: 535 }, 'smtp').code).toBe('MAIL_AUTH_FAILED');
  });

  it('毒丸邮件免疫：超长/危险文件名、超 50 附件、写盘失败、>64MiB 占位项均降级进 omitted 并推进 lastUid', async () => {
    // 1) 文件名消毒与 HTML 清洗纯函数验证
    const longName = 'a'.repeat(210) + '.pdf';
    const sanitized = sanitizeMailAttachmentName(longName);
    expect(sanitized.length).toBeLessThanOrEqual(180);
    expect(sanitized.endsWith('.pdf')).toBe(true);
    expect(sanitizeMailAttachmentName('..')).toBe('未命名附件');
    expect(sanitizeMailAttachmentName('.')).toBe('未命名附件');
    expect(sanitizeMailAttachmentName('foo/bar/\u0000evil.txt')).toBe('evil.txt');
    expect(htmlToPlainText('<style>.a{color:red}</style><script>alert(1)</script><p>Hello&nbsp;&amp;&nbsp;&lt;World&gt;&#39;!</p>')).toBe("Hello & <World>'!");

    // 2) 构造 55 个附件（含超长文件名与危险文件名）+ 一封 >64MiB 占位邮件 + 一封正常邮件
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);
    const manyAttachments = Array.from({ length: 55 }, (_, i) => ({
      filename: i === 0 ? 'x'.repeat(220) + '.xlsx' : i === 1 ? '..' : `att-${i}.txt`,
      contentType: 'text/plain',
      content: Buffer.from(`content-${i}`),
    }));
    const rawMany = await composeMail({
      from: { name: 'Buyer', address: 'customer-demo@sylway.cloud' },
      to: ['sales@sylway.cloud'], cc: [], subject: '大量附件毒丸测试', text: '请查收',
      messageId: '<poison-att@sylway.cloud>', date: new Date('2026-10-16T08:00:00Z'),
      attachments: manyAttachments,
    });
    const rawHtmlOnly = Buffer.from(
      'From: Buyer <customer-demo@sylway.cloud>\r\nTo: sales@sylway.cloud\r\nSubject: HTML Only\r\nMessage-ID: <html-only@sylway.cloud>\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><head><style>body{display:none}</style><script>evil()</script></head><body><p>PO&nbsp;Confirmed &amp; Ready</p></body></html>',
    );
    const rawNormal = await raw('超大邮件之后的正常邮件');
    fake.put('sales@sylway.cloud', 'INBOX', rawMany);
    fake.put('sales@sylway.cloud', 'INBOX', rawHtmlOnly);
    fake.put('sales@sylway.cloud', 'INBOX', rawNormal);

    // 注入一条 transport 返回的 >64MiB 占位项在 uid=4（模拟 transport.ts 返回 omitted）
    const origTransport = fake.transport.bind(fake);
    const wrappedTransport: MailTransport = {
      ...origTransport(),
      async imap(config, secret, insecure) {
        const s = await origTransport().imap(config, secret, insecure);
        let currentFolder = '';
        return {
          ...s,
          async open(folder) {
            currentFolder = folder;
            return s.open(folder);
          },
          async uidsAfter(after) {
            const base = await s.uidsAfter(after);
            return currentFolder === 'INBOX' && after < 4 ? [...base, 4] : base;
          },
          async fetch(uids) {
            const base = await s.fetch(uids.filter(u => !(currentFolder === 'INBOX' && u === 4)));
            if (currentFolder === 'INBOX' && uids.includes(4)) base.push({ uid: 4, seen: false, starred: false, raw: Buffer.alloc(0), size: 70 * 1024 * 1024, omitted: '邮件原件超过 64MiB 上限，未下载正文与附件，请在原邮箱中查看' });
            return base.sort((a, b) => a.uid - b.uid);
          },
        };
      },
    };
    const local2 = createMistLocalRuntime({ directory });
    const app2 = createMistServer(undefined, { local: local2, mailTransport: wrappedTransport, mailResolve: publicMailHost });
    const owner2 = request.agent(app2); await owner2.get('/api/mist/session').expect(200);
    const synced = await owner2.post(W + t.ws.id + '/email/accounts/' + id + '/sync').send({}).expect(200);
    expect(synced.body.sync).toMatchObject({ added: 4, failedFolders: [] });
    const ws = synced.body.workspace;
    const acct = ws.state.email.accounts.find((a: any) => a.id === id);
    expect(acct.folders.find((f: any) => f.remote === 'INBOX').lastUid).toBe(4);
    const manyMsg = ws.state.email.messages.find((m: any) => m.subject === '大量附件毒丸测试');
    expect(manyMsg.attachments).toHaveLength(50);
    expect(manyMsg.attachments[0].name.length).toBeLessThanOrEqual(180);
    expect(manyMsg.attachments[0].name.endsWith('.xlsx')).toBe(true);
    expect(manyMsg.attachments[49].omitted).toContain('超过 50 个附件上限');
    const oversizedMsg = ws.state.email.messages.find((m: any) => m.remote?.uid === 4);
    expect(oversizedMsg.attachments[0].omitted).toContain('64MiB');
    const htmlMsg = ws.state.email.messages.find((m: any) => m.subject === 'HTML Only');
    expect(htmlMsg.body).not.toContain('display:none');
    expect(htmlMsg.body).not.toContain('evil()');
    expect(htmlMsg.body).toContain('PO Confirmed & Ready');
  });

  it('出站附件封顶（最多 20 个、总大小 25MiB）、完整 references 链与 orphanedEmailFileIds 回收', async () => {
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);
    // 1) 多跳回复链：同步一封带 References 的邮件再回复，验证发出原件带完整 References
    const threadRaw = await composeMail({
      from: { name: 'Buyer', address: 'customer-demo@sylway.cloud' },
      to: ['sales@sylway.cloud'], cc: [], subject: 'Re: 订单核对', text: '收到',
      messageId: '<msg-2@sylway.cloud>', inReplyTo: '<msg-1@sylway.cloud>', references: ['<msg-0@sylway.cloud>', '<msg-1@sylway.cloud>'],
      date: new Date('2026-10-16T08:00:00Z'), attachments: [],
    });
    fake.put('sales@sylway.cloud', 'INBOX', threadRaw);
    const synced = await t.sync(id);
    const parent = synced.body.workspace.state.email.messages.find((m: any) => m.messageId === '<msg-2@sylway.cloud>');
    expect(parent.references).toEqual(expect.arrayContaining(['<msg-0@sylway.cloud>', '<msg-1@sylway.cloud>']));
    const replyRes = await t.owner.post(W + t.ws.id + '/email/sends').send({
      requestKey: 'send-ref-chain-1',
      input: { accountId: id, from: 'sales@sylway.cloud', to: 'customer-demo@sylway.cloud', cc: '', bcc: '', subject: 'Re: 订单核对', body: '好的', template: '', links: [], fileIds: [], replyToId: parent.id },
    }).expect(200);
    expect(replyRes.body.send.status).toBe('sent');
    const sentRaw = fake.deliveries.at(-1)!.raw.toString('utf8');
    expect(sentRaw).toContain('<msg-0@sylway.cloud>');
    expect(sentRaw).toContain('<msg-1@sylway.cloud>');
    expect(sentRaw).toContain('<msg-2@sylway.cloud>');

    // 2) 出站超过 20 个附件：在投递前明确失败（MAIL_ATTACHMENT_LIMIT），不调用 SMTP
    const uploadedIds: string[] = [];
    for (let i = 0; i < MAIL_OUTBOUND_MAX_ATTACHMENTS + 1; i++) {
      const wsCur = await t.latest();
      const up = await t.owner.post(W + t.ws.id + '/files')
        .field('requestId', `up-limit-${i}`)
        .field('expectedRevision', String(wsCur.revision))
        .attach('file', Buffer.from(`f-${i}`), { filename: `f-${i}.txt`, contentType: 'text/plain' })
        .expect(201);
      uploadedIds.push(up.body.receipt.result.id || up.body.workspace.state.files.at(-1).id);
    }
    const deliveriesBefore = fake.deliveries.length;
    const tooMany = await t.owner.post(W + t.ws.id + '/email/sends').send({
      requestKey: 'send-too-many-att',
      input: { accountId: id, from: 'sales@sylway.cloud', to: 'customer-demo@sylway.cloud', cc: '', bcc: '', subject: '附件过多', body: '测试', template: '', links: [], fileIds: uploadedIds },
    }).expect(200);
    expect(tooMany.body.send.status).toBe('failed');
    expect(tooMany.body.send.message).toContain('20');
    expect(fake.deliveries).toHaveLength(deliveriesBefore);

    // 3) orphanedEmailFileIds / orphanedEmailFiles 只返回已彻底删除且零引用的邮件附件
    const beforeState: any = {
      files: [
        { id: 'f-orphan', name: 'a.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'w/f-orphan', createdAt: '2026-10-16T00:00:00Z' },
        { id: 'f-shared', name: 'b.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'w/f-shared', createdAt: '2026-10-16T00:00:00Z' },
      ],
      orders: [{ id: 'o-1', fileIds: ['f-shared'] }],
      email: { messages: [{ id: 'm-1', attachments: [{ id: 'a1', fileId: 'f-orphan' }, { id: 'a2', fileId: 'f-shared' }] }] },
    };
    const afterState: any = {
      files: [{ id: 'f-shared', name: 'b.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'w/f-shared', createdAt: '2026-10-16T00:00:00Z' }],
      orders: [{ id: 'o-1', fileIds: ['f-shared'] }],
      email: { messages: [] },
    };
    expect(orphanedEmailFileIds(beforeState, afterState)).toEqual(['f-orphan']);
    expect(orphanedEmailFiles(beforeState, afterState).map(f => f.id)).toEqual(['f-orphan']);
  });

  it('bindCredential 与 verify 墙钟超时中止并强制关闭套接字', async () => {
    const closeSpy = vi.fn(async () => undefined);
    const hangingTransport: MailTransport = {
      async imap() {
        return {
          folders: () => new Promise(() => undefined),
          open: async () => ({ uidValidity: 1, uidNext: 1 }),
          uidsAfter: async () => [],
          fetch: async () => [],
          hasMessageId: async () => false,
          append: async () => undefined,
          close: closeSpy,
        };
      },
      smtpVerify: async () => undefined,
      smtpSend: async () => { throw new Error('not used'); },
    };
    const local = createMistLocalRuntime({ directory });
    const app = createMistServer(undefined, { local, mailTransport: hangingTransport, mailResolve: publicMailHost, mailReceive: { bindTimeoutMs: 40, verifyTimeoutMs: 40 } as any });
    const owner = request.agent(app); await owner.get('/api/mist/session').expect(200);
    const ws = (await owner.get(W + 'default').expect(200)).body.workspace;
    const acc = (await owner.post(W + ws.id + '/commands').send({ requestId: 'to-acc-1', expectedRevision: ws.revision, command: { type: 'email.account.save', payload: { input: { address: 'sales@sylway.cloud', displayName: 'sales', kind: 'personal', memberIds: [], aliases: [], signature: '', transport: { ...transport(), username: 'sales@sylway.cloud' } } } } }).expect(200)).body.receipt.result.id;
    const res = await owner.put(W + ws.id + '/email/accounts/' + acc + '/credential').send({ password: SECRET }).expect(422);
    expect(res.body.error.code).toBe('MAIL_TIMEOUT');
    expect(closeSpy).toHaveBeenCalledWith(true);
  });

  it('htmlToPlainText 正常 HTML 清洗回归：注释/style/script/块级换行/中文与实体解码语义一致且阻断原型键泄露', () => {
    const richHtml = [
      '<!DOCTYPE html>',
      '<html><head>',
      '<!-- 单行注释 -->',
      '<!-- 多行\n注释 <script>ignored</script> -->',
      '<STYLE type="text/css">body { color: red; } .x > .y { display: none; }</STYLE >',
      '<SCRIPT type="text/javascript">const x = 1 < 2 && 3 > 1; alert("xss");</SCRIPT>',
      '<script src="https://cdn.example.com/tracker.js" />',
      '</head><body>',
      '<h2>报价单&nbsp;确认</h2>',
      '<p>尊敬的客户：<br/>您好！单价 < 100 元，金额 &amp; 条款如下：</p>',
      '<div><ul>',
      '<li>型号&quot;A-1&quot; &mdash; &#x4e2d;&#25991;说明&#39;OK&#X27;</li>',
      '<li>&lt;特殊标签&gt; &copy; 2026 &hellip;</li>',
      '</ul></div>',
      '<table><tr><td>总计</td><td>USD 1,200</td></tr></table>',
      '<p>未知实体 &constructor; &toString; &__proto__; &#9999999999; &#x110000; 保留原文</p>',
      '<p>控制字符&#0;与&#13;转为空格，多   空格\t\t折叠</p>',
      '<br><br><br><br><p>落款</p>',
      '</body></html>',
    ].join('\n');

    const plain = htmlToPlainText(richHtml);
    expect(plain).not.toContain('单行注释');
    expect(plain).not.toContain('多行');
    expect(plain).not.toContain('display: none');
    expect(plain).not.toContain('alert(');
    expect(plain).not.toContain('function Object');
    // 行尾 \n 与块级闭合标签换行合并为段落空行 \n\n，单行内 <br/> 为单换行 \n
    expect(plain).toBe([
      '报价单 确认',
      '',
      '尊敬的客户：',
      '您好！单价 < 100 元，金额 & 条款如下：',
      '',
      '型号"A-1" — 中文说明\'OK\'',
      '',
      '<特殊标签> © 2026 …',
      '',
      '总计 USD 1,200',
      '',
      '未知实体 &constructor; &toString; &__proto__; &#9999999999; &#x110000; 保留原文',
      '',
      '控制字符 与 转为空格，多 空格 折叠',
      '',
      '落款',
    ].join('\n'));

    // 紧凑单行 HTML（无源码换行）：每个块级闭合标签 / <br> 精确产生单换行 \n
    expect(htmlToPlainText('<div>第一行</div><p>第二行<br>第三行</p><ul><li>条目一</li><li>条目二</li></ul><table><tr><td>A</td><td>B</td></tr></table>')).toBe(
      '第一行\n第二行\n第三行\n条目一\n条目二\nA B',
    );

    // 属性内含 '>' / '/>' 与嵌套标签边界：不误截断标签，也不被伪自闭合绕过 <script> 剥离
    expect(htmlToPlainText('<a title="1 > 0 && a \'b\'" data-expr=\'x > y\'>点击查看</a>')).toBe('点击查看');
    expect(htmlToPlainText('<script title="a/>">alert("bypass")</script><div><span>嵌套<b>正文</b></span></div>')).toBe('嵌套 正文');
    expect(htmlToPlainText('<div data-x=raw"quote>畸形引号后正文保留</div>')).toBe('畸形引号后正文保留');

    // 超大 HTML 安全截断至 MAIL_HTML_MAX_CHARS，且截断在未闭合标签处不泄露残缺标签
    const overLimit = '<p>保留头部内容</p>' + 'a'.repeat(MAIL_HTML_MAX_CHARS - 20) + '<a href="https://example.com/truncated-tag';
    const truncated = htmlToPlainText(overLimit);
    expect(truncated.startsWith('保留头部内容\n')).toBe(true);
    expect(truncated).not.toContain('truncated-tag');
    expect(truncated.length).toBeLessThanOrEqual(MAIL_HTML_MAX_CHARS);
  });

  it('htmlToPlainText 免疫 O(N^2) ReDoS：所有对抗未闭合标签/注释/空白/实体载荷均在 50ms 内返回', () => {
    // 预热 V8 JIT，避免冷启动抖动影响确定性耗时断言
    expect(htmlToPlainText('<p>warmup</p>')).toBe('warmup');

    const adversarialPayloads: Array<{ name: string; payload: string; expected: string }> = [
      { name: 'unclosed <script a>', payload: '<script a>'.repeat(40000), expected: '' },
      { name: 'unclosed <SCRIPT A>', payload: '<SCRIPT A>'.repeat(40000), expected: '' },
      { name: 'unclosed <style>', payload: '<style>'.repeat(40000), expected: '' },
      { name: 'unclosed <!-- comment with space', payload: '<!-- '.repeat(40000), expected: '' },
      { name: 'unclosed <!-- comment tight', payload: '<!--'.repeat(40000), expected: '' },
      { name: 'repeated <div>', payload: '<div>'.repeat(40000), expected: '' },
      { name: 'deeply nested <div>', payload: '<div>'.repeat(20000) + '深层正文' + '</div>'.repeat(20000), expected: '深层正文' },
      { name: 'quoted > in attr flood', payload: '<div title="a > b">'.repeat(20000), expected: '' },
      { name: 'unclosed quote + > flood', payload: '<div title="' + '>'.repeat(100000), expected: '' },
      { name: 'unclosed <div without >', payload: '<div '.repeat(40000), expected: '' },
      { name: 'unclosed </div without >', payload: '</div '.repeat(40000), expected: '' },
      { name: 'script with unclosed </script ', payload: '<script>' + '</script '.repeat(40000), expected: '' },
      { name: 'script with decoy </x>', payload: '<script>' + '</x>'.repeat(40000), expected: '' },
      { name: 'repeated <br>', payload: '<br>'.repeat(40000), expected: '' },
      { name: 'whitespace backtracking flood', payload: ' '.repeat(100000), expected: '' },
      { name: 'entity scan flood &a', payload: '&a'.repeat(40000), expected: '&a'.repeat(40000) },
      { name: 'oversized hex entity', payload: '&#x' + 'f'.repeat(100000) + ';', expected: '&#x' + 'f'.repeat(100000) + ';' },
      { name: 'bare < flood', payload: '<'.repeat(40000), expected: '<'.repeat(40000) },
      { name: '2MiB prefix + unclosed script', payload: '<p>前置正文</p>' + '<script a>'.repeat(200000), expected: '前置正文' },
    ];

    for (const { name, payload, expected } of adversarialPayloads) {
      const start = performance.now();
      const result = htmlToPlainText(payload);
      const elapsedMs = performance.now() - start;
      expect(result, `payload=${name}`).toBe(expected);
      expect(elapsedMs, `payload=${name} took ${elapsedMs.toFixed(2)}ms`).toBeLessThan(50);
    }
  });

  it('入站同步禁用主线程 html-to-text 后：纯文本/多部分/附件完整保留，巨型恶意 HTML 邮件毫秒级解析不阻塞', async () => {
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);

    // 1) multipart/alternative（含 text/plain + text/html）+ 附件：保持优先 text/plain 且附件完好
    const boundaryAlt = 'b-alt-25';
    const rawMultipart = Buffer.from([
      'From: Buyer <customer-demo@sylway.cloud>',
      'To: sales@sylway.cloud',
      'Subject: Multipart With Attachment',
      'Message-ID: <multi-alt@sylway.cloud>',
      'MIME-Version: 1.0',
      `Content-Type: multipart/mixed; boundary="b-mix-25"`,
      '',
      '--b-mix-25',
      `Content-Type: multipart/alternative; boundary="${boundaryAlt}"`,
      '',
      `--${boundaryAlt}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      '纯文本正文\u00a0保留',
      `--${boundaryAlt}`,
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>HTML 版本不应覆盖纯文本</p>',
      `--${boundaryAlt}--`,
      '--b-mix-25',
      'Content-Type: text/plain; name="quote.txt"',
      'Content-Disposition: attachment; filename="quote.txt"',
      '',
      'QUOTE-CONTENT-001',
      '--b-mix-25--',
      '',
    ].join('\r\n'));

    // 2) 巨型纯 HTML + 内联 cid 图片附件 + ReDoS 载荷（约 2MiB HTML）：绝不触发 html-to-text 主线程阻塞，附件保留
    const hugeAdversarialHtml = '<p>重要合同确认&nbsp;&amp;&nbsp;请查收附件</p><img src="cid:logo1@sylway.cloud"/>'
      + '<style>body{color:#000}</style>'
      + '<script a>'.repeat(120000)
      + '<!-- '.repeat(120000);
    const rawHugeHtmlWithCid = Buffer.from([
      'From: Buyer <customer-demo@sylway.cloud>',
      'To: sales@sylway.cloud',
      'Subject: Huge Adversarial HTML Mail',
      'Message-ID: <huge-html-dos@sylway.cloud>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/related; boundary="b-rel-25"',
      '',
      '--b-rel-25',
      'Content-Type: text/html; charset=utf-8',
      '',
      hugeAdversarialHtml,
      '--b-rel-25',
      'Content-Type: image/png; name="logo.png"',
      'Content-ID: <logo1@sylway.cloud>',
      'Content-Disposition: inline; filename="logo.png"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('fake-png-bytes').toString('base64'),
      '--b-rel-25--',
      '',
    ].join('\r\n'));

    fake.put('sales@sylway.cloud', 'INBOX', rawMultipart);
    fake.put('sales@sylway.cloud', 'INBOX', rawHugeHtmlWithCid);

    const start = performance.now();
    const synced = await t.sync(id);
    const elapsedMs = performance.now() - start;

    expect(synced.body.sync).toMatchObject({ added: 2, failedFolders: [] });
    // 含 2MiB 恶意 HTML 的整次端到端同步解析也应在极短时间内完成（绝不卡死主线程）
    expect(elapsedMs).toBeLessThan(3000);

    const msgs = synced.body.workspace.state.email.messages;
    const altMsg = msgs.find((m: any) => m.subject === 'Multipart With Attachment');
    expect(altMsg.body).toBe('纯文本正文 保留');
    expect(altMsg.attachments).toHaveLength(1);
    expect(altMsg.attachments[0]).toMatchObject({ name: 'quote.txt', fileId: expect.any(String) });

    const dosMsg = msgs.find((m: any) => m.subject === 'Huge Adversarial HTML Mail');
    expect(dosMsg.body).toBe('重要合同确认 & 请查收附件');
    expect(dosMsg.attachments).toHaveLength(1);
    expect(dosMsg.attachments[0]).toMatchObject({ name: 'logo.png', fileId: expect.any(String) });
  });

  it('发信准备阶段非 MistApiError 运行时异常不直接泄露内部错误文本', async () => {
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);
    const secretSpy = vi.spyOn(MistMailService.prototype as any, 'secret').mockRejectedValueOnce(new Error('ENOENT: /srv/private/secret.key permission denied'));
    try {
      const sent = await t.owner.post(W + t.ws.id + '/email/sends').send({
        requestKey: 'req-prepare-runtime-err',
        input: { accountId: id, from: 'sales@sylway.cloud', to: 'customer-demo@sylway.cloud', cc: '', bcc: '', subject: '测试脱敏', body: '正文', template: '', links: [], fileIds: [] },
      }).expect(200);
      expect(sent.body.send.status).toBe('failed');
      expect(sent.body.send.message).toBe('邮件准备失败，未发送，请稍后重试');
      expect(sent.body.send.message).not.toContain('ENOENT');
      expect(sent.body.send.message).not.toContain('/srv/private');
    } finally {
      secretSpy.mockRestore();
    }
  });

  it('单封隔离遇到 missingSize: false 准备 break 时强制关闭会话，防下一文件夹复用失步连接', async () => {
    const t = await setup(), id = await t.account('sales@sylway.cloud'); await t.bind(id);
    const makeRaw = (subj: string, msgId: string) => Buffer.from([
      'From: Buyer <customer-demo@sylway.cloud>',
      'To: sales@sylway.cloud',
      `Subject: ${subj}`,
      `Message-ID: <${msgId}@sylway.cloud>`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      subj,
      '',
    ].join('\r\n'));
    fake.put('sales@sylway.cloud', 'INBOX', makeRaw('OK 1', 'w90-ok-1'));
    fake.put('sales@sylway.cloud', 'INBOX', makeRaw('POISON 2', 'w90-poison-2'));
    fake.put('sales@sylway.cloud', 'Sent', makeRaw('SENT OK', 'w90-sent-1'));

    let sessionSeq = 0;
    const sessionEvents: Array<{ sid: number; event: string; arg?: unknown }> = [];
    const baseTransport = fake.transport();
    const wrappedTransport: MailTransport = {
      ...baseTransport,
      async imap(config, secret, options) {
        const s = await baseTransport.imap(config, secret, options);
        const sid = ++sessionSeq;
        let currentFolder = '';
        sessionEvents.push({ sid, event: 'openImap' });
        return {
          ...s,
          async open(folder) {
            currentFolder = folder;
            sessionEvents.push({ sid, event: 'openFolder', arg: folder });
            return s.open(folder);
          },
          async fetch(uids) {
            if (currentFolder === 'INBOX' && uids.length > 1) {
              throw Object.assign(new Error('missing size'), { code: 'MAIL_MESSAGE_SIZE_UNKNOWN', missingSize: true });
            }
            if (currentFolder === 'INBOX' && uids.length === 1 && uids[0] === 2) {
              throw Object.assign(new Error('ambiguous missing size'), { code: 'MAIL_MESSAGE_SIZE_UNKNOWN', missingSize: false });
            }
            return s.fetch(uids);
          },
          async close(force) {
            sessionEvents.push({ sid, event: 'close', arg: Boolean(force) });
            return s.close(force);
          },
        };
      },
    };
    const local2 = createMistLocalRuntime({ directory });
    const app2 = createMistServer(undefined, { local: local2, mailTransport: wrappedTransport, mailResolve: publicMailHost });
    const owner2 = request.agent(app2); await owner2.get('/api/mist/session').expect(200);
    const synced = await owner2.post(W + t.ws.id + '/email/accounts/' + id + '/sync').send({}).expect(200);
    expect(synced.body.sync).toMatchObject({ failedFolders: [] });
    // 会话 1 在 INBOX 单封隔离遇到 missingSize: false 且 rows.length > 0 break 时必须被 close(true)
    expect(sessionEvents).toContainEqual({ sid: 1, event: 'close', arg: true });
    // Sent 必须在新的会话 2 上打开，不复用失步的会话 1
    expect(sessionEvents).toContainEqual({ sid: 2, event: 'openFolder', arg: 'Sent' });
    const subjects = synced.body.workspace.state.email.messages.map((m: any) => m.subject);
    expect(subjects).toContain('OK 1');
    expect(subjects).toContain('SENT OK');
  });

  it('withDeadline 在操作提前完成时同时移除 closeActive 与 onAbort 监听器', async () => {
    const added: EventListenerOrEventListenerObject[] = [];
    const removed: EventListenerOrEventListenerObject[] = [];
    const addSpy = vi.spyOn(AbortSignal.prototype, 'addEventListener').mockImplementation(function (this: AbortSignal, type, listener, options) {
      if (type === 'abort' && listener) added.push(listener);
      return EventTarget.prototype.addEventListener.call(this, type, listener, options);
    });
    const removeSpy = vi.spyOn(AbortSignal.prototype, 'removeEventListener').mockImplementation(function (this: AbortSignal, type, listener, options) {
      if (type === 'abort' && listener) removed.push(listener);
      return EventTarget.prototype.removeEventListener.call(this, type, listener, options);
    });
    try {
      const svc = new MistMailService({} as any, {} as any, fake.transport(), {});
      const value = await (svc as any).withDeadline(5000, async () => 'done');
      expect(value).toBe('done');
      expect(added.length).toBeGreaterThanOrEqual(2);
      for (const listener of added) expect(removed).toContain(listener);
    } finally {
      addSpy.mockRestore();
      removeSpy.mockRestore();
    }
  });

  it('withDeadline 在操作抛错 reject 时仍移除全部 abort 监听器', async () => {
    const added: EventListenerOrEventListenerObject[] = [];
    const removed: EventListenerOrEventListenerObject[] = [];
    const addSpy = vi.spyOn(AbortSignal.prototype, 'addEventListener').mockImplementation(function (this: AbortSignal, type, listener, options) {
      if (type === 'abort' && listener) added.push(listener);
      return EventTarget.prototype.addEventListener.call(this, type, listener, options);
    });
    const removeSpy = vi.spyOn(AbortSignal.prototype, 'removeEventListener').mockImplementation(function (this: AbortSignal, type, listener, options) {
      if (type === 'abort' && listener) removed.push(listener);
      return EventTarget.prototype.removeEventListener.call(this, type, listener, options);
    });
    try {
      const svc = new MistMailService({} as any, {} as any, fake.transport(), {});
      await expect((svc as any).withDeadline(5000, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
      expect(added.length).toBeGreaterThanOrEqual(2);
      for (const listener of added) expect(removed).toContain(listener);
    } finally {
      addSpy.mockRestore();
      removeSpy.mockRestore();
    }
  });

  it('W122 S3: verify 全程互斥、retry 在前置校验/begin 前互斥且内部 deliverLocked 不自锁', async () => {
    const deferred = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>(r => { resolve = r; });
      return { promise, resolve };
    };
    const makeState = (status: 'unknown' | 'failed' | 'sending', recipientStatus: 'unknown' | 'failed' | 'pending') => ({
      email: {
        accounts: [{
          id: 'acc-1', address: 'sales@sylway.cloud', displayName: '销售邮箱', kind: 'personal',
          ownerId: 'u1', memberIds: [], aliases: [], signature: '', connection: 'connected',
          credentialSet: true, removed: false, example: false,
          transport: { ...transport(), username: 'sales@sylway.cloud' },
        }],
        messages: [],
        sends: [{
          id: 'send-1', requestKey: 'rk-1', accountId: 'acc-1', from: 'sales@sylway.cloud',
          to: 'buyer@partner.test', cc: '', bcc: '', subject: 'S', body: 'B', links: [], fileIds: [],
          messageId: '<m1@sylway.cloud>', response: '', status,
          recipients: [{ address: 'buyer@partner.test', role: 'to', status: recipientStatus, reply: '' }],
          attempts: [{ at: '2026-10-16T08:00:00Z', actor: 'u1', outcome: status, code: 'X', message: 'm' }],
          createdBy: 'u1', createdById: 'u1', createdAt: '2026-10-16T08:00:00Z', updatedAt: '2026-10-16T08:00:00Z',
        }],
      },
      files: [],
    });

    const imapEntered = deferred<void>();
    const imapRelease = deferred<void>();
    let imapCalls = 0;
    let smtpCalls = 0;
    const controlledTransport: MailTransport = {
      async imap() {
        imapCalls += 1;
        imapEntered.resolve();
        await imapRelease.promise;
        return {
          async folders() { return [{ path: 'INBOX', attribs: [] }]; },
          async open() { return { uidValidity: 1, uidNext: 1 }; },
          async uidsAfter() { return []; },
          async fetch() { return []; },
          async hasMessageId() { return false; },
          async append() {},
          async close() {},
        };
      },
      async smtpVerify() {},
      async smtpSend(_c, _s, _i, envelope) {
        smtpCalls += 1;
        return { response: '250 OK', accepted: envelope.to, rejected: [], rejectedReplies: [] };
      },
    };

    let currentStatus: 'unknown' | 'failed' | 'sending' = 'unknown';
    let recipientStatus: 'unknown' | 'failed' | 'pending' = 'unknown';
    const writeCalls: string[] = [];
    const repo = {
      mailSnapshot: vi.fn(async () => ({ actor: { userId: 'u1' }, state: makeState(currentStatus, recipientStatus) })),
      executeMail: vi.fn(async (_prior: any, _ws: string, cmd: { type: string; payload: any }) => {
        writeCalls.push(cmd.type + ':' + (cmd.payload?.mode || cmd.payload?.outcome || ''));
        if (cmd.type === 'email.server.send.begin') {
          currentStatus = 'sending';
          recipientStatus = 'pending';
          return { receipt: { result: { id: 'send-1', status: 'sending' } } };
        }
        return { receipt: { result: { status: cmd.payload?.outcome === 'accepted' ? 'sent' : 'unknown', recipients: [] } } };
      }),
      mailFiles: () => ({ read: vi.fn(), write: vi.fn(), remove: vi.fn() }),
    } as any;
    const creds = { load: vi.fn(async () => ({ username: 'sales@sylway.cloud', password: SECRET })) } as any;
    const svc = new MistMailService(repo, creds, controlledTransport, { MIST_MAIL_ALLOWED_HOSTS: '127.0.0.1' });

    // 1) verify 期间：并发 verify 与并发 retry 都必须被同键锁拦截为 409 MAIL_BUSY，且不触发 begin/smtp
    const firstVerify = svc.verify({} as any, 'ws-1', 'send-1');
    await imapEntered.promise;
    await expect(svc.verify({} as any, 'ws-1', 'send-1')).rejects.toMatchObject({ status: 409, code: 'MAIL_BUSY' });
    await expect(svc.retry({} as any, 'ws-1', 'send-1', true)).rejects.toMatchObject({ status: 409, code: 'MAIL_BUSY' });
    expect(imapCalls).toBe(1);
    expect(writeCalls).toEqual([]);
    imapRelease.resolve();
    expect((await firstVerify).send.status).toBe('unknown');

    // 2) retry 正常完成：内部调用 deliverLocked 不自锁，期间并发 retry / verify 均返回 409 MAIL_BUSY
    currentStatus = 'failed';
    recipientStatus = 'failed';
    writeCalls.length = 0;
    const retryPrepEntered = deferred<void>();
    const retryPrepRelease = deferred<void>();
    creds.load.mockImplementationOnce(async () => {
      retryPrepEntered.resolve();
      await retryPrepRelease.promise;
      return { username: 'sales@sylway.cloud', password: SECRET };
    });
    creds.load.mockClear();
    const firstRetry = svc.retry({} as any, 'ws-1', 'send-1', false);
    await retryPrepEntered.promise;
    await expect(svc.retry({} as any, 'ws-1', 'send-1', false)).rejects.toMatchObject({ status: 409, code: 'MAIL_BUSY' });
    await expect(svc.verify({} as any, 'ws-1', 'send-1')).rejects.toMatchObject({ status: 409, code: 'MAIL_BUSY' });
    retryPrepRelease.resolve();
    const retryResult = await firstRetry;
    expect(retryResult.send.status).toBe('sent');
    expect(smtpCalls).toBe(1);
    expect(creds.load).toHaveBeenCalledTimes(1);
    expect(writeCalls).toEqual(['email.server.send.begin:retry', 'email.server.send.finish:accepted']);

    // 3) [NIT-2] retry 前置校验（secret）抛错后锁正确释放，后续重调不报 409 MAIL_BUSY
    currentStatus = 'failed';
    recipientStatus = 'failed';
    writeCalls.length = 0;
    creds.load.mockResolvedValueOnce(null);
    await expect(svc.retry({} as any, 'ws-1', 'send-1', false)).rejects.toMatchObject({ status: 422, code: 'MAIL_CREDENTIAL_MISSING' });
    expect(writeCalls).toEqual([]);
    const afterFailureRetry = await svc.retry({} as any, 'ws-1', 'send-1', false);
    expect(afterFailureRetry.send.status).toBe('sent');
    expect(smtpCalls).toBe(2);
    expect(writeCalls).toEqual(['email.server.send.begin:retry', 'email.server.send.finish:accepted']);

    // 4) [W125 BLOCKER-1] retry 预校验后、deliverLocked 快照中 credentialSet 变为 false（并发断开）：拒绝复用旧 secret，抛 MAIL_CREDENTIAL_MISSING 且零 smtpSend
    currentStatus = 'failed';
    recipientStatus = 'failed';
    writeCalls.length = 0;
    const smtpBeforeDisconnect = smtpCalls;
    repo.mailSnapshot
      .mockImplementationOnce(async () => ({ actor: { userId: 'u1' }, state: makeState('failed', 'failed') }))
      .mockImplementationOnce(async () => {
        const disconnected = makeState('sending', 'pending');
        disconnected.email.accounts[0].credentialSet = false;
        return { actor: { userId: 'u1' }, state: disconnected };
      });
    const disconnectedRetry = await svc.retry({} as any, 'ws-1', 'send-1', false);
    expect(disconnectedRetry.send.status).toBe('failed');
    expect(smtpCalls).toBe(smtpBeforeDisconnect);
    expect(repo.executeMail).toHaveBeenLastCalledWith(
      expect.anything(),
      'ws-1',
      expect.objectContaining({
        type: 'email.server.send.finish',
        payload: expect.objectContaining({ outcome: 'failed', code: 'MAIL_CREDENTIAL_MISSING' }),
      }),
    );
  });

  it('P2-11 外发附件文件名经 sanitizeMailAttachmentName 清洗（拦截路径遍历与控制字符）', async () => {
    let sentRaw = '';
    let smtpCalled = false;
    const spyTransport: MailTransport = {
      async imap() {
        return {
          async folders() { return []; },
          async open() { return { uidValidity: 1, uidNext: 1 }; },
          async uidsAfter() { return []; },
          async fetch() { return []; },
          async hasMessageId() { return false; },
          async append() {},
          async close() {},
        };
      },
      async smtpVerify() {},
      async smtpSend(_c, _s, _i, envelope, raw) {
        smtpCalled = true;
        sentRaw = raw.toString('utf8');
        return { response: '250 OK', accepted: envelope.to, rejected: [], rejectedReplies: [] };
      },
    };
    const file = { id: 'f-1', name: '../../evil/\u0000\r\nquote.pdf', mimeType: 'application/pdf', size: 5 };
    const state: any = {
      email: {
        accounts: [{
          id: 'acc-1', address: 'sales@sylway.cloud', displayName: '销售邮箱', kind: 'personal',
          ownerId: 'u1', memberIds: [], aliases: [], signature: '', connection: 'connected',
          credentialSet: true, removed: false, example: false,
          transport: { ...transport(), username: 'sales@sylway.cloud' },
        }],
        messages: [],
        sends: [{
          id: 'send-p211', requestKey: 'rk-p211', accountId: 'acc-1', from: 'sales@sylway.cloud',
          to: 'buyer@partner.test', cc: '', bcc: '', subject: 'Attachment test', body: 'Body', links: [], fileIds: ['f-1'],
          messageId: '<p211@sylway.cloud>', response: '', status: 'failed',
          recipients: [{ address: 'buyer@partner.test', role: 'to', status: 'failed', reply: '' }],
          attempts: [{ at: '2026-10-16T08:00:00Z', actor: 'u1', outcome: 'failed', code: 'X', message: 'm' }],
          createdBy: 'u1', createdById: 'u1', createdAt: '2026-10-16T08:00:00Z', updatedAt: '2026-10-16T08:00:00Z',
        }],
      },
      files: [file],
    };
    const repo: any = {
      mailSnapshot: vi.fn(async () => ({ actor: { userId: 'u1' }, state })),
      executeMail: vi.fn(async (_prior: any, _ws: string, cmd: { type: string; payload: any }) => {
        if (cmd.type === 'email.server.send.begin') {
          state.email.sends[0].status = 'sending';
          state.email.sends[0].recipients[0].status = 'pending';
          return { receipt: { result: { id: 'send-p211', status: 'sending' } } };
        }
        return { receipt: { result: { status: cmd.payload?.outcome === 'accepted' ? 'sent' : 'failed', recipients: [] } } };
      }),
      mailFiles: () => ({ read: vi.fn(async () => Buffer.from('%PDF-')), write: vi.fn(), remove: vi.fn() }),
    };
    const creds: any = { load: vi.fn(async () => ({ username: 'sales@sylway.cloud', password: SECRET })) };
    const svc = new MistMailService(repo, creds, spyTransport, { MIST_MAIL_ALLOWED_HOSTS: '127.0.0.1' });
    const res = await svc.retry({} as any, 'ws-1', 'send-p211', false);
    expect(smtpCalled).toBe(true);
    expect(res.send.status).toBe('sent');
    expect(sentRaw).toContain('filename=quote.pdf');
    expect(sentRaw).not.toContain('../');
    expect(sentRaw).not.toContain('evil');
  });

  it('W174: bindCredential re-reads account inside lock for fresh credentialSet orphan cleanup, removed, ownership, and transport changes', async () => {
    const deferred = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>(r => { resolve = r; });
      return { promise, resolve };
    };
    const makeAccount = (overrides: Record<string, any> = {}) => ({
      id: 'acc-w174', address: 'ops@example.test', displayName: 'Ops', kind: 'personal',
      ownerId: 'u1', memberIds: [], aliases: [], signature: '', connection: 'not_connected',
      credentialSet: false, removed: false, example: false,
      transport: { ...transport(), username: 'ops@example.test' },
      ...overrides,
    });
    const runCase = async (
      initial: Record<string, any>,
      afterVerify: Record<string, any>,
      options: { failWrite?: boolean; freshActorId?: string } = {},
    ) => {
      let current = makeAccount(initial);
      const verifyEntered = deferred<void>();
      const verifyRelease = deferred<void>();
      const t: MailTransport = {
        async imap() {
          return {
            async folders() { return [{ path: 'INBOX', attribs: [] }]; },
            async open() { return { uidValidity: 1, uidNext: 1 }; },
            async uidsAfter() { return []; },
            async fetch() { return []; },
            async hasMessageId() { return false; },
            async append() {},
            async close() {},
          };
        },
        async smtpVerify() {
          verifyEntered.resolve();
          await verifyRelease.promise;
        },
        async smtpSend(_c, _s, _i, env) { return { response: '250 OK', accepted: env.to, rejected: [], rejectedReplies: [] }; },
      };
      let currentActorId = 'u1';
      const repo: any = {
        mailSnapshot: vi.fn(async () => ({ actor: { userId: currentActorId, permissions: [] }, state: { email: { accounts: [current], messages: [], sends: [] }, files: [] } })),
        executeMail: vi.fn(async () => {
          if (options.failWrite) throw new Error('write-failed');
          return { receipt: { result: { id: 'acc-w174' } } };
        }),
        invalidateMailReceiving: vi.fn(async () => undefined),
        mailFiles: () => ({ read: vi.fn(), write: vi.fn(), remove: vi.fn() }),
      };
      const creds: any = { save: vi.fn(async () => undefined), remove: vi.fn(async () => undefined), load: vi.fn(async () => null) };
      const svc = new MistMailService(repo, creds, t, { NODE_ENV: 'test', MIST_LOCAL_WORKSPACE: '1', MIST_MAIL_ALLOWED_HOSTS: '127.0.0.1' });
      const pending = svc.bindCredential({ userId: 'u1' } as any, 'ws-w174', 'acc-w174', 'pw-next');
      await Promise.race([
        verifyEntered.promise,
        pending.then(() => { throw new Error('bindCredential settled before verify'); }),
      ]);
      current = makeAccount(afterVerify);
      if (options.freshActorId) currentActorId = options.freshActorId;
      verifyRelease.resolve();
      return { pending, creds };
    };

    // 1a) credentialSet flipped false -> true during verify: write failure must NOT delete existing credential file
    const c1 = await runCase({ credentialSet: false }, { credentialSet: true }, { failWrite: true });
    await expect(c1.pending).rejects.toThrow('write-failed');
    expect(c1.creds.save).toHaveBeenCalledOnce();
    expect(c1.creds.remove).not.toHaveBeenCalled();

    // 1b) credentialSet flipped true -> false during verify: write failure MUST clean up orphaned credential file
    const c2 = await runCase({ credentialSet: true }, { credentialSet: false }, { failWrite: true });
    await expect(c2.pending).rejects.toThrow('write-failed');
    expect(c2.creds.save).toHaveBeenCalledOnce();
    expect(c2.creds.remove).toHaveBeenCalledOnce();

    // 1c) transport changed during verify: rejects with 409 CONFLICT without saving
    const c3 = await runCase(
      { credentialSet: false },
      { credentialSet: false, transport: { ...transport(), smtpPort: 465, smtpSecure: true, username: 'ops@example.test' } },
    );
    await expect(c3.pending).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });
    expect(c3.creds.save).not.toHaveBeenCalled();

    // 1d) account removed during verify: rejects with 422 PRECONDITION without saving
    const c4 = await runCase({ credentialSet: false }, { credentialSet: false, removed: { at: '2026-10-16T08:00:00Z', actor: 'u1', reason: 'done' } });
    await expect(c4.pending).rejects.toMatchObject({ status: 422, code: 'PRECONDITION' });
    expect(c4.creds.save).not.toHaveBeenCalled();

    // 1e) ownership changed during verify: rejects with 403 FORBIDDEN without saving
    const c5 = await runCase({ credentialSet: false, ownerId: 'u1' }, { credentialSet: false, ownerId: 'u2' });
    await expect(c5.pending).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(c5.creds.save).not.toHaveBeenCalled();
  });

  it('W174: coordinates retry/deliverLocked with bindCredential rotation and concurrent disconnect without stale secrets or deadlock', async () => {
    const deferred = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>(r => { resolve = r; });
      return { promise, resolve };
    };
    let storedPassword = 'pw-v1';
    let credentialSet = true;
    const smtpPasswords: string[] = [];
    const writeCalls: string[] = [];
    let sendStatus: 'failed' | 'sending' = 'failed';
    let recipStatus: 'failed' | 'pending' = 'failed';
    const makeState = () => ({
      email: {
        accounts: [{
          id: 'acc-1', address: 'sales@example.test', displayName: 'Sales', kind: 'personal',
          ownerId: 'u1', memberIds: [], aliases: [], signature: '', connection: credentialSet ? 'connected' : 'not_connected',
          credentialSet, removed: false, example: false,
          transport: { ...transport(), username: 'sales@example.test' },
        }],
        messages: [],
        sends: [{
          id: 'send-w174', requestKey: 'rk-w174', accountId: 'acc-1', from: 'sales@example.test',
          to: 'buyer@partner.test', cc: '', bcc: '', subject: 'S', body: 'B', links: [], fileIds: ['f-1'],
          messageId: '<w174@example.test>', response: '', status: sendStatus,
          recipients: [{ address: 'buyer@partner.test', role: 'to', status: recipStatus, reply: '' }],
          attempts: [{ at: '2026-10-16T08:00:00Z', actor: 'u1', outcome: sendStatus, code: 'X', message: 'm' }],
          createdBy: 'u1', createdById: 'u1', createdAt: '2026-10-16T08:00:00Z', updatedAt: '2026-10-16T08:00:00Z',
        }],
      },
      files: [{ id: 'f-1', name: 'doc.txt', mimeType: 'text/plain', size: 2 }],
    });

    const t: MailTransport = {
      async imap() {
        return {
          async folders() { return [{ path: 'INBOX', attribs: [] }]; },
          async open() { return { uidValidity: 1, uidNext: 1 }; },
          async uidsAfter() { return []; },
          async fetch() { return []; },
          async hasMessageId() { return false; },
          async append() {},
          async close() {},
        };
      },
      async smtpVerify() {},
      async smtpSend(_c, secret, _i, env) {
        smtpPasswords.push(secret.password);
        return { response: '250 OK', accepted: env.to, rejected: [], rejectedReplies: [] };
      },
    };

    let onBeginHook: (() => Promise<void>) | undefined;
    let onReadFileHook: (() => Promise<void>) | undefined;
    let onRemoveCredHook: (() => Promise<void>) | undefined;
    const repo: any = {
      mailSnapshot: vi.fn(async () => ({ actor: { userId: 'u1', permissions: [] }, state: makeState() })),
      executeMail: vi.fn(async (_prior: any, _ws: string, cmd: { type: string; payload: any }) => {
        writeCalls.push(cmd.type + ':' + (cmd.payload?.mode || cmd.payload?.outcome || ''));
        if (cmd.type === 'email.server.send.begin') {
          sendStatus = 'sending';
          recipStatus = 'pending';
          if (onBeginHook) await onBeginHook();
          return { receipt: { result: { id: 'send-w174', status: 'sending' } } };
        }
        if (cmd.type === 'email.server.account' && cmd.payload?.credentialSet === false) credentialSet = false;
        if (cmd.type === 'email.server.account' && cmd.payload?.credentialSet === true) credentialSet = true;
        return { receipt: { result: { status: cmd.payload?.outcome === 'accepted' ? 'sent' : 'failed', recipients: [] } } };
      }),
      invalidateMailReceiving: vi.fn(async () => undefined),
      mailFiles: () => ({
        read: vi.fn(async () => {
          if (onReadFileHook) await onReadFileHook();
          return Buffer.from('ok');
        }),
        write: vi.fn(),
        remove: vi.fn(),
      }),
    };
    const creds: any = {
      load: vi.fn(async () => (credentialSet ? { username: 'sales@example.test', password: storedPassword } : null)),
      save: vi.fn(async (_ws: string, _acc: string, secret: { password: string }) => { storedPassword = secret.password; }),
      remove: vi.fn(async () => {
        if (onRemoveCredHook) await onRemoveCredHook();
        storedPassword = '';
      }),
    };
    const svc = new MistMailService(repo, creds, t, { NODE_ENV: 'test', MIST_LOCAL_WORKSPACE: '1', MIST_MAIL_ALLOWED_HOSTS: '127.0.0.1' });

    // 2a) Password rotated between retry preload and deliverLocked: stale pw-v1 must NOT be reused
    onBeginHook = async () => {
      onBeginHook = undefined;
      await svc.bindCredential({ userId: 'u1' } as any, 'ws-1', 'acc-1', 'pw-v2');
    };
    const rotatedRes = await svc.retry({ userId: 'u1' } as any, 'ws-1', 'send-w174', false);
    expect(rotatedRes.send.status).toBe('sent');
    expect(smtpPasswords).toEqual(['pw-v2']);
    expect(creds.load).toHaveBeenCalledTimes(2);

    // 2b) Active disconnect blocks retry before email.server.send.begin with 409 MAIL_BUSY
    sendStatus = 'failed';
    recipStatus = 'failed';
    writeCalls.length = 0;
    const removeEntered = deferred<void>();
    const removeRelease = deferred<void>();
    onRemoveCredHook = async () => {
      removeEntered.resolve();
      await removeRelease.promise;
    };
    const pendingDisconnect = svc.disconnect({ userId: 'u1' } as any, 'ws-1', 'acc-1');
    await removeEntered.promise;
    await expect(svc.retry({ userId: 'u1' } as any, 'ws-1', 'send-w174', false)).rejects.toMatchObject({ status: 409, code: 'MAIL_BUSY' });
    expect(writeCalls).toEqual([]);
    removeRelease.resolve();
    onRemoveCredHook = undefined;
    await pendingDisconnect;

    // 2c) Disconnect occurs during compose() (after secret loaded, before smtpSend): aborts with MAIL_CREDENTIAL_CHANGED and zero smtpSend
    await svc.bindCredential({ userId: 'u1' } as any, 'ws-1', 'acc-1', 'pw-v3');
    sendStatus = 'failed';
    recipStatus = 'failed';
    smtpPasswords.length = 0;
    writeCalls.length = 0;
    onReadFileHook = async () => {
      onReadFileHook = undefined;
      await svc.disconnect({ userId: 'u1' } as any, 'ws-1', 'acc-1');
    };
    const abortedRes = await svc.retry({ userId: 'u1' } as any, 'ws-1', 'send-w174', false);
    expect(abortedRes.send.status).toBe('failed');
    expect(smtpPasswords).toEqual([]);
    expect(repo.executeMail).toHaveBeenLastCalledWith(
      expect.anything(),
      'ws-1',
      expect.objectContaining({
        type: 'email.server.send.finish',
        payload: expect.objectContaining({ outcome: 'failed', code: 'MAIL_CREDENTIAL_CHANGED' }),
      }),
    );
  });

  it('W174 R2: bindCredential catch skips stale error write on removed, reconfigured, or transferred mailbox and rejects concurrent disconnect during smtpVerify', async () => {
    const deferred = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>(r => { resolve = r; });
      return { promise, resolve };
    };
    const makeAccount = (overrides: Record<string, any> = {}) => ({
      id: 'acc-r2', address: 'shared-r2@example.test', displayName: 'Shared R2', kind: 'shared',
      ownerId: 'u1', memberIds: [], aliases: [], signature: '', connection: 'not_connected',
      credentialSet: false, removed: false, example: false, sourceGeneration: 1,
      transport: { ...transport(), username: 'shared-r2@example.test' },
      ...overrides,
    });
    const runFailCase = async (mutate: () => Record<string, any>) => {
      let current = makeAccount();
      const verifyEntered = deferred<void>();
      const verifyRelease = deferred<void>();
      const t: MailTransport = {
        async imap() {
          return {
            async folders() { return [{ path: 'INBOX', attribs: [] }]; },
            async open() { return { uidValidity: 1, uidNext: 1 }; },
            async uidsAfter() { return []; },
            async fetch() { return []; },
            async hasMessageId() { return false; },
            async append() {},
            async close() {},
          };
        },
        async smtpVerify() {
          verifyEntered.resolve();
          await verifyRelease.promise;
          throw Object.assign(new Error('auth failed'), { code: 'EAUTH' });
        },
        async smtpSend(_c, _s, _i, env) { return { response: '250 OK', accepted: env.to, rejected: [], rejectedReplies: [] }; },
      };
      const writes: any[] = [];
      const repo: any = {
        mailSnapshot: vi.fn(async () => ({ actor: { userId: 'u1', permissions: [] }, state: { email: { accounts: [current], messages: [], sends: [] }, files: [] } })),
        executeMail: vi.fn(async (_prior: any, _ws: string, cmd: any) => { writes.push(cmd); return { receipt: { result: { id: 'acc-r2' } } }; }),
        invalidateMailReceiving: vi.fn(async () => undefined),
        mailFiles: () => ({ read: vi.fn(), write: vi.fn(), remove: vi.fn() }),
      };
      const creds: any = { save: vi.fn(async () => undefined), remove: vi.fn(async () => undefined), load: vi.fn(async () => null) };
      const svc = new MistMailService(repo, creds, t, { NODE_ENV: 'test', MIST_LOCAL_WORKSPACE: '1', MIST_MAIL_ALLOWED_HOSTS: '127.0.0.1' });
      const pending = svc.bindCredential({ userId: 'u1' } as any, 'ws-r2', 'acc-r2', 'pw-bad');
      await Promise.race([
        verifyEntered.promise,
        pending.then(() => { throw new Error('settled early'); }),
      ]);
      // Concurrent disconnect during bindCredential smtpVerify must fail fast with 409 MAIL_BUSY
      await expect(svc.disconnect({ userId: 'u1' } as any, 'ws-r2', 'acc-r2')).rejects.toMatchObject({ status: 409, code: 'MAIL_BUSY' });
      current = makeAccount(mutate());
      verifyRelease.resolve();
      await expect(pending).rejects.toMatchObject({ status: 422, code: 'MAIL_AUTH_FAILED' });
      return writes;
    };

    // (a) mailbox removed during verify
    expect(await runFailCase(() => ({ removed: { at: '2026-10-16T08:00:00Z', actor: 'u1', reason: 'done' } }))).toEqual([]);
    // (b) transport reconfigured during verify
    expect(await runFailCase(() => ({ transport: { ...transport(), smtpPort: 465, smtpSecure: true, username: 'shared-r2@example.test' } }))).toEqual([]);
    // (c) shared ownership transferred away during verify
    expect(await runFailCase(() => ({ ownerId: 'u2' }))).toEqual([]);
    // (d) sourceGeneration changed during verify
    expect(await runFailCase(() => ({ sourceGeneration: 2 }))).toEqual([]);
  });

  it('W174 R2: cleans up activeCredentialChanges when credentials.save throws, rejects snapshot race in retry, and skips appendSent when credentials change during smtpSend', async () => {
    let storedPassword = 'pw-1';
    let credentialSet = true;
    let sendStatus: 'failed' | 'sending' = 'failed';
    let recipStatus: 'failed' | 'pending' = 'failed';
    let appendCalls = 0;
    let smtpCalls = 0;
    const makeState = () => ({
      email: {
        accounts: [{
          id: 'acc-r2b', address: 'ops@example.test', displayName: 'Ops', kind: 'personal',
          ownerId: 'u1', memberIds: [], aliases: [], signature: '', connection: credentialSet ? 'connected' : 'not_connected',
          credentialSet, removed: false, example: false, sourceGeneration: 1,
          transport: { ...transport(), username: 'ops@example.test' },
        }],
        messages: [],
        sends: [{
          id: 'send-r2b', requestKey: 'rk-r2b', accountId: 'acc-r2b', from: 'ops@example.test',
          to: 'buyer@partner.test', cc: '', bcc: '', subject: 'S', body: 'B', links: [], fileIds: [],
          messageId: '<r2b@example.test>', response: '', status: sendStatus,
          recipients: [{ address: 'buyer@partner.test', role: 'to', status: recipStatus, reply: '' }],
          attempts: [{ at: '2026-10-16T08:00:00Z', actor: 'u1', outcome: sendStatus, code: 'X', message: 'm' }],
          createdBy: 'u1', createdById: 'u1', createdAt: '2026-10-16T08:00:00Z', updatedAt: '2026-10-16T08:00:00Z',
        }],
      },
      files: [],
    });
    let onSmtpSendHook: (() => Promise<void>) | undefined;
    let onSnapshotHook: (() => Promise<void>) | undefined;
    const t: MailTransport = {
      async imap() {
        return {
          async folders() { return [{ path: 'INBOX', attribs: [] }, { path: 'Sent', attribs: ['\\Sent'] }]; },
          async open() { return { uidValidity: 1, uidNext: 1 }; },
          async uidsAfter() { return []; },
          async fetch() { return []; },
          async hasMessageId() { return false; },
          async append() { appendCalls += 1; },
          async close() {},
        };
      },
      async smtpVerify() {},
      async smtpSend(_c, _s, _i, env) {
        smtpCalls += 1;
        if (onSmtpSendHook) await onSmtpSendHook();
        return { response: '250 OK', accepted: env.to, rejected: [], rejectedReplies: [] };
      },
    };
    const repo: any = {
      mailSnapshot: vi.fn(async () => {
        const snap = { actor: { userId: 'u1', permissions: [] }, state: makeState() };
        if (onSnapshotHook) await onSnapshotHook();
        return snap;
      }),
      executeMail: vi.fn(async (_prior: any, _ws: string, cmd: any) => {
        if (cmd.type === 'email.server.send.begin') {
          sendStatus = 'sending';
          recipStatus = 'pending';
          return { receipt: { result: { id: 'send-r2b', status: 'sending' } } };
        }
        if (cmd.type === 'email.server.account' && cmd.payload?.credentialSet === false) credentialSet = false;
        if (cmd.type === 'email.server.account' && cmd.payload?.credentialSet === true) credentialSet = true;
        return { receipt: { result: { status: cmd.payload?.outcome === 'accepted' ? 'sent' : 'failed', firstCopy: true, recipients: [] } } };
      }),
      invalidateMailReceiving: vi.fn(async () => undefined),
      mailFiles: () => ({ read: vi.fn(), write: vi.fn(), remove: vi.fn() }),
    };
    const creds: any = {
      load: vi.fn(async () => (credentialSet ? { username: 'ops@example.test', password: storedPassword } : null)),
      save: vi.fn(async (_ws: string, _acc: string, secret: { password: string }) => { storedPassword = secret.password; }),
      remove: vi.fn(async () => { storedPassword = ''; }),
    };
    const svc = new MistMailService(repo, creds, t, { NODE_ENV: 'test', MIST_LOCAL_WORKSPACE: '1', MIST_MAIL_ALLOWED_HOSTS: '127.0.0.1' });

    // 1) credentials.save() throws -> activeCredentialChanges is cleaned up in finally, so subsequent retry works
    creds.save.mockRejectedValueOnce(new Error('disk full'));
    await expect(svc.bindCredential({ userId: 'u1' } as any, 'ws-1', 'acc-r2b', 'pw-fail')).rejects.toThrow('disk full');
    sendStatus = 'failed';
    recipStatus = 'failed';
    const afterSaveErr = await svc.retry({ userId: 'u1' } as any, 'ws-1', 'send-r2b', false);
    expect(afterSaveErr.send.status).toBe('sent');
    expect(smtpCalls).toBe(1);
    expect(appendCalls).toBe(1);

    // 2) bindCredential completes while retry's mailSnapshot is in flight -> rejected with 409 MAIL_BUSY before send.begin/smtpSend
    sendStatus = 'failed';
    recipStatus = 'failed';
    const smtpBeforeRace = smtpCalls;
    onSnapshotHook = async () => {
      onSnapshotHook = undefined;
      await svc.bindCredential({ userId: 'u1' } as any, 'ws-1', 'acc-r2b', 'pw-rotated');
    };
    await expect(svc.retry({ userId: 'u1' } as any, 'ws-1', 'send-r2b', false)).rejects.toMatchObject({ status: 409, code: 'MAIL_BUSY' });
    expect(smtpCalls).toBe(smtpBeforeRace);

    // 3) disconnect occurs during smtpSend -> appendSent is skipped
    sendStatus = 'failed';
    recipStatus = 'failed';
    appendCalls = 0;
    onSmtpSendHook = async () => {
      onSmtpSendHook = undefined;
      await svc.disconnect({ userId: 'u1' } as any, 'ws-1', 'acc-r2b');
    };
    const sentWhileDisconnected = await svc.retry({ userId: 'u1' } as any, 'ws-1', 'send-r2b', false);
    expect(sentWhileDisconnected.send.status).toBe('sent');
    expect(appendCalls).toBe(0);
  });
});

describe('Wave 6 P0-1, P1-2, P1-6 & P2-4: 共享邮箱只读预览、原始 hash 校验、断连中止在途同步、畸形 Date、管理员维护与 cleanReply 脱敏', () => {
  it('P0-1 & P1-2: 共享邮箱缺报价成本或采购单价权限时无条件只读预览 (persisted=false)，且 analyzeEmail 对齐固定经营时钟', async () => {
    const { analyzeEmail } = await import('./intelligence');
    const savedCalls: any[] = [];
    const seenPrompts: string[] = [];
    const sharedMessage = {
      id: 'msg-w6-shared',
      accountId: 'acc-w6-shared',
      folder: 'inbox',
      from: { name: '买家', address: 'buyer@mock.test' },
      to: [{ name: '共享箱', address: 'shared@mock.test' }],
      cc: [],
      subject: '确认大货交期',
      body: '你好，请确认下周发货安排，没有任何敏感成本数字。',
      at: '2026-10-15T01:00:00.000Z',
      attachments: [],
      read: false,
      starred: false,
      important: false,
      category: { label: '', source: 'none', detail: '' },
      extracted: [],
      links: [],
      followUpTaskIds: [],
      submissions: [],
      example: false,
    };
    const ws = {
      id: 'ws-w6-mail',
      ownerId: 'u-admin',
      revision: 3,
      access: { role: 'member' as const, canManageMembers: false, canManageCompany: false, hidden: [] },
      state: {
        settings: { businessClock: { mode: 'fixed', at: '2026-10-15T04:00:00.000Z', timezone: 'Asia/Shanghai' } },
        email: {
          accounts: [{ id: 'acc-w6-shared', kind: 'shared', ownerId: 'u-admin', memberIds: ['u-admin', 'u-low'], address: 'shared@mock.test', displayName: '共享箱' }],
          messages: [sharedMessage],
          drafts: [],
          sends: [],
        },
        orders: [],
        customers: [],
        devs: [],
        market: { products: [], suppliers: [], relations: [], quotations: [] },
        fulfillment: { purchases: [], shipments: [], customs: [] },
      },
    };
    const makeFakeRepo = (actorObj: any) => ({
      getForAssistant: async () => ({ actor: actorObj, workspace: ws }),
      executeMail: async (_a: any, _ws: string, cmd: any) => {
        savedCalls.push(cmd);
        return { workspace: ws, receipt: { id: 'r-1' } };
      },
    }) as any;
    const fakeComplete = async (input: any) => {
      seenPrompts.push(String(input.messages?.map((m: any) => m.content).join('\n') ?? ''));
      return JSON.stringify({
        category: '订单往来',
        summary: '买家确认下周发货安排',
        fields: [],
        warnings: [],
      });
    };

    const aiDeps = {
      complete: fakeComplete,
      providers: () => [{ id: 'mock', name: 'mock', model: 'mock-model', baseUrl: 'https://mock.test', apiKey: 'test-only-key' }],
    };

    // 1) 缺采购单价权限 (仅 emails:write + pricing:read，无 procurement:write/reports:admin) -> 无条件只读 persisted: false，不落库
    const actorLow = { userId: 'u-low', roles: [], permissions: ['emails:read', 'emails:write', 'ai:chat', 'pricing:read'], departmentIds: [], authorizationLoaded: true } as any;
    const resLow = await analyzeEmail(
      makeFakeRepo(actorLow),
      actorLow,
      ws.id,
      'msg-w6-shared',
      { consent: true },
      undefined,
      aiDeps,
    );
    expect(resLow.persisted).toBe(false);
    expect(savedCalls).toHaveLength(0);
    // 确认使用了固定经营时钟 2026-10-15
    expect(seenPrompts[0]).toContain('2026-10-15');

    // 2) 同时具备报价成本、采购单价及往来读权限 -> 正常持久化 persisted: true
    const actorFull = { userId: 'u-admin', roles: [], permissions: ['emails:read', 'emails:write', 'ai:chat', 'pricing:read', 'procurement:write', 'relations:read', 'suppliers:read'], departmentIds: [], authorizationLoaded: true } as any;
    const resFull = await analyzeEmail(
      makeFakeRepo(actorFull),
      actorFull,
      ws.id,
      'msg-w6-shared',
      { consent: true },
      undefined,
      aiDeps,
    );
    expect(resFull.persisted).toBe(true);
    expect(savedCalls).toHaveLength(1);
    expect(savedCalls[0].type).toBe('email.server.analysis');
  });

  it('P0-1 & P2-4: 仓储拒绝缺权限用户覆写共享邮箱分析并按原始未脱敏报文校验 hash；emails:admin 可维护非成员共享邮箱元数据', async () => {
    const { MistRepository } = await import('../repository');
    const { MemoryMistDatabase, testAuthority } = await import('../__tests__/support');
    const { MistPrivateFiles } = await import('../files');
    const { applyMistCommand, createMistState, mistCommandPermission } = await import('../../shared/mistWorkspace');
    const { emailAnalysisHash } = await import('./intelligence');
    const { mkdtemp, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const { randomUUID } = await import('node:crypto');

    const dir = await mkdtemp(path.join(tmpdir(), 'mail-w6-repo-'));
    try {
      const db = new MemoryMistDatabase();
      const auth = testAuthority();
      const companyId = randomUUID();
      const workspaceId = randomUUID();
      auth.users.set('u-low', { active: true, permissions: ['emails:read', 'emails:write', 'ai:chat'] });
      auth.users.set('u-admin-nonmember', { active: true, permissions: ['emails:read', 'emails:write', 'emails:admin'] });
      auth.users.set('u-full', { active: true, permissions: ['emails:read', 'emails:write', 'ai:chat', 'pricing:read', 'procurement:write'] });
      for (const uid of ['u-low', 'u-admin-nonmember', 'u-full']) {
        db.companyMembers.push({ companyId, userId: uid, status: 'active' } as any);
      }
      const state = createMistState({ id: randomUUID, now: '2026-10-15T02:00:00.000Z', actorId: 'u-full', actorName: '全权同事' }, 'empty');
      state.email.accounts.push({
        id: 'acc-sh',
        address: 'team@mock.test',
        displayName: '团队共享箱',
        kind: 'shared',
        ownerId: 'u-full',
        ownerName: '全权同事',
        memberIds: ['u-full', 'u-low'],
        memberNames: ['全权同事', '受限同事'],
        aliases: [],
        signature: '',
        transport: { imapHost: 'mail.mock.test', imapPort: 993, imapSecure: true, smtpHost: 'mail.mock.test', smtpPort: 465, smtpSecure: true, username: 'team@mock.test' },
        connection: 'connected',
        credentialSet: true,
        lastError: null,
        lastSyncAt: null,
        failedFolders: [],
        folders: [],
        syncStartedAt: null,
        sourceGeneration: 1,
        example: false,
      } as any);
      const rawMsg = {
        id: 'msg-sh-1',
        accountId: 'acc-sh',
        folder: 'inbox',
        threadId: 'msg-sh-1',
        from: { name: '工厂', address: 'factory@mock.test' },
        to: [{ name: '团队共享箱', address: 'team@mock.test' }],
        cc: [],
        subject: '采购单价确认',
        body: '采购单价 48.50 CNY/米，请确认报价成本。',
        at: '2026-10-15T01:00:00.000Z',
        attachments: [],
        read: false,
        starred: false,
        important: false,
        category: { label: '', source: 'none', detail: '' },
        extracted: [],
        links: [],
        followUpTaskIds: [],
        submissions: [],
        example: false,
      };
      state.email.messages.push(rawMsg as any);
      db.workspaces.set(workspaceId, { id: workspaceId, ownerId: 'u-full', companyId, slug: 'c@' + companyId, name: 'MockCo', revision: 1, state, createdAt: new Date(), updatedAt: new Date() });

      const repo = new MistRepository(db as any, { createMistState, applyMistCommand, mistCommandPermission } as any, new MistPrivateFiles(dir), auth.authorize as any);
      const mkActor = (userId: string): any => ({ userId, displayName: userId, roles: [], roleIds: [], permissions: [], departmentIds: [], companyId, authorizationLoaded: true });

      const rawHash = emailAnalysisHash(rawMsg as any);
      const sampleAnalysis = { id: 'ana-1', at: '2026-10-15T02:00:00.000Z', sourceHash: rawHash, category: '询价', summary: '摘要', extracted: [], links: [], suggestedReply: '' };

      // 1) 缺报价成本/采购单价权限的用户试图写 email.server.analysis -> 403 FORBIDDEN
      await expect(repo.executeMail(mkActor('u-low'), workspaceId, {
        type: 'email.server.analysis',
        payload: { id: 'msg-sh-1', analysis: sampleAnalysis },
      })).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });

      // 2) 全权用户传入伪造/脱敏后的错误 hash -> 409 CONFLICT；传入原始未脱敏 hash -> 落库成功
      await expect(repo.executeMail(mkActor('u-full'), workspaceId, {
        type: 'email.server.analysis',
        payload: { id: 'msg-sh-1', analysis: { ...sampleAnalysis, sourceHash: '0'.repeat(64) } },
      })).rejects.toMatchObject({ code: 'CONFLICT', status: 409 });

      const okAna = await repo.executeMail(mkActor('u-full'), workspaceId, {
        type: 'email.server.analysis',
        payload: { id: 'msg-sh-1', analysis: sampleAnalysis },
      });
      expect(okAna.workspace.revision).toBe(2);

      // 3) 缺权限用户同样不能经 email.extraction.review 覆写共享邮箱复核
      await expect(repo.execute(mkActor('u-low'), workspaceId, {
        requestId: 'req-low-rev', expectedRevision: 2,
        command: { type: 'email.extraction.review', payload: { id: 'msg-sh-1', extracted: [] } } as any,
      })).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });

      // 4) 非成员但持 emails:admin 的管理员可通过 mailSnapshot(includeManagedSharedAccounts) 维护共享邮箱元数据与断开，且仍看不到共享邮箱正文邮件
      const adminSnap = await repo.mailSnapshot(mkActor('u-admin-nonmember'), workspaceId, { includeManagedSharedAccounts: true });
      expect(adminSnap.state.email.accounts.some(a => a.id === 'acc-sh')).toBe(true);
      expect(adminSnap.state.email.messages.some(m => m.id === 'msg-sh-1')).toBe(false);
      await expect(repo.invalidateMailReceiving(mkActor('u-admin-nonmember'), workspaceId, 'acc-sh')).resolves.toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('P1-6 & P2-4: disconnect 提前 abort 卡住的在途同步；畸形 mail.date 回退 now() 不毒化同步；cleanReply 叠加凭据脱敏', async () => {
    const { MistMailService } = await import('./service');
    const { MistMailCredentials } = await import('./credentials');
    const { cleanReply } = await import('./transport');
    const { mkdtemp, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');

    // 1) cleanReply 脱敏 Bearer Token 与 API 密钥
    expect(cleanReply('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456.sig789\r\n')).not.toContain('eyJhbGciOiJIUzI1NiJ9');

    const dir = await mkdtemp(path.join(tmpdir(), 'mail-w6-svc-'));
    try {
      vi.stubEnv('MIST_MAIL_ALLOWED_HOSTS', 'mail.mock.test');
      const creds = new MistMailCredentials(dir);
      await creds.save('ws-1', 'acc-w6', { username: 'u@mock.test', password: 'pw-mock-123' });
      const account = {
        id: 'acc-w6', address: 'u@mock.test', displayName: '测试箱', kind: 'personal',
        ownerId: 'u1', ownerName: 'U1', memberIds: ['u1'], aliases: [], signature: '',
        transport: { imapHost: 'mail.mock.test', imapPort: 993, imapSecure: true, smtpHost: 'mail.mock.test', smtpPort: 465, smtpSecure: true, username: 'u@mock.test' },
        connection: 'connected', credentialSet: true, folders: [], failedFolders: [], sourceGeneration: 1, example: false,
      };
      const fakeRepo: any = {
        mailSnapshot: vi.fn(async () => ({ actor: { userId: 'u1', permissions: ['emails:write'] }, revision: 1, state: { email: { accounts: [account], messages: [], drafts: [], sends: [] } } })),
        claimMailSync: vi.fn(async (p: any) => ({ ...p, mailSyncLease: { id: 'l1', workspaceId: 'ws-1', accountId: 'acc-w6', expiresAt: Date.now() + 60_000 } })),
        assertMailSync: vi.fn(async () => {}),
        finishMailSync: vi.fn(async () => {}),
        invalidateMailReceiving: vi.fn(async () => {}),
        executeMail: vi.fn(async (_a: any, _ws: string, cmd: any) => ({ workspace: { id: 'ws-1', revision: 2 }, receipt: { id: 'r1', cmd } })),
        mailFiles: () => ({ write: vi.fn(), read: vi.fn(), remove: vi.fn() }),
      };

      // 2a) 模拟在途同步卡住且监听 signal abort，验证 disconnect 主动 abort 并迅速完成断连
      let syncAborted = false;
      let syncStarted!: () => void;
      const startedPromise = new Promise<void>(r => { syncStarted = r; });
      const transportHang: any = {
        imap: async (_cfg: any, _cred: any, _insec: any, signal?: AbortSignal) => {
          syncStarted();
          return await new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              syncAborted = true;
              reject(Object.assign(new Error('aborted'), { code: 'ETIMEDOUT' }));
            }, { once: true });
          });
        },
        smtpVerify: vi.fn(),
        smtpSend: vi.fn(),
      };
      const svcHang = new MistMailService(
        fakeRepo,
        creds,
        transportHang,
        { ...process.env, MIST_MAIL_ALLOWED_HOSTS: 'mail.mock.test' },
        () => new Date('2026-10-15T03:00:00.000Z'),
        {},
        publicMailHost,
      );
      const syncPromise = svcHang.sync({ userId: 'u1' } as any, 'ws-1', 'acc-w6').catch(() => 'aborted');
      await startedPromise;
      const disc = await svcHang.disconnect({ userId: 'u1' } as any, 'ws-1', 'acc-w6');
      expect(syncAborted).toBe(true);
      expect(disc.receipt).toBeTruthy();
      await syncPromise;

      // 2b) 畸形/缺失 Date (含 Invalid Date 毒丸) 邮件同步时不抛出 RangeError，安全回退到 this.now()
      await creds.save('ws-1', 'acc-w6', { username: 'u@mock.test', password: 'pw-mock-123' });
      const badDateRaw = Buffer.from(
        'From: sender@mock.test\r\nTo: u@mock.test\r\nSubject: Missing Date Mail\r\nMessage-ID: <bad-date-1@mock.test>\r\n\r\nHello body',
      );
      const transportBadDate: any = {
        imap: async () => ({
          folders: async () => [{ path: 'INBOX', attribs: [] }],
          open: async () => ({ uidValidity: 1, uidNext: 2 }),
          uidsAfter: async () => [1],
          fetch: async () => [{ uid: 1, seen: false, starred: false, raw: badDateRaw }],
          hasMessageId: async () => false,
          append: async () => {},
          close: async () => {},
        }),
        smtpVerify: vi.fn(),
        smtpSend: vi.fn(),
      };
      // 直接注入返回 new Date('invalid') 的 simpleParser 验证 Invalid Date 毒丸防御不抛 RangeError
      vi.resetModules();
      vi.doMock('mailparser', () => ({
        simpleParser: async () => ({
          date: new Date('invalid'),
          messageId: '<poison-date-1@mock.test>',
          subject: 'Poison Date Mail',
          text: 'Hello poison date',
          attachments: [],
          from: { value: [{ name: 'Sender', address: 'sender@mock.test' }] },
          to: { value: [{ name: 'User', address: 'u@mock.test' }] },
          cc: { value: [] },
        }),
      }));
      try {
        const { MistMailService: FreshMailService } = await import('./service');
        const svcDate = new FreshMailService(
          fakeRepo,
          creds,
          transportBadDate,
          { ...process.env, MIST_MAIL_ALLOWED_HOSTS: 'mail.mock.test' },
          () => new Date('2026-10-15T05:00:00.000Z'),
          {},
          publicMailHost,
        );
        const synced = await svcDate.sync({ userId: 'u1' } as any, 'ws-1', 'acc-w6');
        expect(synced.sync.error).toBeNull();
        const syncCmd = fakeRepo.executeMail.mock.calls.find((c: any[]) => c[2]?.type === 'email.server.sync')?.[2];
        expect(syncCmd.payload.messages).toHaveLength(1);
        expect(syncCmd.payload.messages[0].at).toBe('2026-10-15T05:00:00.000Z');
      } finally {
        vi.doUnmock('mailparser');
        vi.resetModules();
      }
    } finally {
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
