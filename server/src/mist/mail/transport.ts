import imaps from 'imap-simple';
import { isIP } from 'node:net';
import SMTPConnection from 'nodemailer/lib/smtp-connection';
import MailComposer from 'nodemailer/lib/mail-composer';
import type { EmailTransport } from '../../shared/mistEmail';
import { redactCredentials } from '../redactCredentials';
import type { MistMailSecret } from './credentials';

/** 远端文件夹与 IMAP 会话；接口刻意很小，测试可注入假实现，生产走 imap-simple / nodemailer。 */
export type MailFolderInfo = { path: string; attribs: string[] };
export type MailFetched = { uid: number; seen: boolean; starred?: boolean; raw: Buffer; omitted?: string; size?: number; omittedReason?: 'oversized' | 'size_unknown' | 'empty_body' };
export type MailMetadata = { uid: number; seen: boolean; starred: boolean };
export interface MailImapSession {
  folders(): Promise<MailFolderInfo[]>;
  open(path: string, writable?: boolean): Promise<{ uidValidity: number; uidNext: number }>;
  /** 当前打开文件夹中 UID 大于 afterUid 的邮件编号（升序）。 */
  uidsAfter(afterUid: number): Promise<number[]>;
  fetch(uids: number[]): Promise<MailFetched[]>;
  hasMessageId(messageId: string): Promise<boolean>;
  append(path: string, raw: Buffer): Promise<void>;
  close(force?:boolean): Promise<void>;
  destroyed?: boolean;
  metadata?(uids: number[]): Promise<MailMetadata[]>;
  updateFlag?(uid: number, flag: 'read' | 'starred', value: boolean): Promise<void>;
  canMove?(): boolean;
  move?(uid: number, path: string): Promise<number | undefined>;
  searchMessageId?(messageId: string): Promise<number[]>;
}
/** rejected 为服务器明确拒收的收件人及其回复原文（部分拒收时正文仍会提交给已接收的收件人）。 */
export type MailSendResult = { response: string; accepted: string[]; rejected: string[]; rejectedReplies?: Array<{ address: string; reply: string }> };
export const cleanReply = (value: unknown) => redactCredentials(String(value || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()).slice(0, 300);
/** 从 SMTP 结果或信封错误中取出逐个收件人的拒收原文。 */
export function smtpRejectedReplies(source: any): Array<{ address: string; reply: string }> {
  const errors: any[] = Array.isArray(source?.rejectedErrors) ? source.rejectedErrors : [];
  return (Array.isArray(source?.rejected) ? source.rejected : []).map((address: unknown) => {
    const match = errors.find(item => String(item?.recipient || '').toLowerCase() === String(address).toLowerCase());
    return { address: String(address).toLowerCase(), reply: cleanReply(match?.response || match?.message || '') };
  });
}
/**
 * 实际连接目标：imapHost / smtpHost 为本次连接用的地址（已校验并钉住的 IP，或运维白名单内按名字连接的主机），
 * imapServername / smtpServername 为原主机名，用于 TLS SNI 与证书校验。只由 MistMailService 的主机检查生成，不入库。
 */
export type MailConnectTarget = EmailTransport & { imapServername?: string; smtpServername?: string };
export interface MailTransport {
  imap(config: MailConnectTarget, secret: MistMailSecret, insecureTls: boolean, signal?: AbortSignal): Promise<MailImapSession>;
  smtpVerify(config: MailConnectTarget, secret: MistMailSecret, insecureTls: boolean, signal?: AbortSignal): Promise<void>;
  smtpSend(config: MailConnectTarget, secret: MistMailSecret, insecureTls: boolean, envelope: { from: string; to: string[] }, raw: Buffer, signal?: AbortSignal): Promise<MailSendResult>;
}

export type MailComposeInput = {
  from: { name: string; address: string }; to: string[]; cc: string[]; subject: string; text: string; messageId: string; date: Date;
  inReplyTo?: string; references?: string[]; attachments: Array<{ filename: string; contentType: string; content: Buffer }>;
};
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f\u2028\u2029]+/g;
const HEADER_INJECTION_RE = /[\u0000-\u001f\u007f\u2028\u2029]/;
const HEADER_ADDR_FORBIDDEN_RE = /[\s,;<>":\\()]/;
const MIME_TYPE_RE = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i;
const RFC5322_MSG_ID_RE = /^<[^\s<>\u0000-\u001f\u007f]+>$/;
const MAIL_HEADER_ID_MAX = 300;
const MAIL_MIME_TYPE_MAX = 160;
const MAIL_ADDRESS_MAX = 320;
const stripHeaderControlChars = (value: unknown) => String(value ?? '').replace(CONTROL_CHARS_RE, ' ').trim();
const assertSafeMailHeaderAddress = (value: unknown, field: string): string => {
  if (typeof value !== 'string' || HEADER_INJECTION_RE.test(value)) {
    throw new MailTransportError('MAIL_INVALID_HEADER', `Invalid ${field} address`);
  }
  const trimmed = value.trim();
  const at = trimmed.indexOf('@');
  if (
    !trimmed
    || trimmed.length > MAIL_ADDRESS_MAX
    || HEADER_ADDR_FORBIDDEN_RE.test(trimmed)
    || at <= 0
    || at !== trimmed.lastIndexOf('@')
    || at >= trimmed.length - 1
  ) {
    throw new MailTransportError('MAIL_INVALID_HEADER', `Invalid ${field} address`);
  }
  return trimmed;
};
const sanitizeComposeFilename = (value: unknown): string => {
  const cleaned = stripHeaderControlChars(value).replace(/[\\/:"*?<>|;]+/g, '_').replace(/^\.+/, '').trim();
  if (!cleaned) return 'attachment';
  if (cleaned.length <= 180) return cleaned;
  const dot = cleaned.lastIndexOf('.');
  if (dot > 0 && cleaned.length - dot <= 20) {
    const ext = cleaned.slice(dot);
    return `${cleaned.slice(0, 180 - ext.length)}${ext}`;
  }
  return cleaned.slice(0, 180);
};
const sanitizeMessageIdToken = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAIL_HEADER_ID_MAX || !RFC5322_MSG_ID_RE.test(trimmed)) return undefined;
  return trimmed;
};
const sanitizeMailMimeType = (value: unknown): string => {
  if (typeof value !== 'string') return 'application/octet-stream';
  const trimmed = value.trim();
  return trimmed.length <= MAIL_MIME_TYPE_MAX && MIME_TYPE_RE.test(trimmed) ? trimmed : 'application/octet-stream';
};
export class MailTransportError extends Error {
  readonly code: string;
  missingSize?: boolean;
  uid?: number;
  seen?: boolean;
  starred?: boolean;
  liedSize?: boolean;
  expectedSize?: number;
  mailStage?: Stage;
  mailReplied?: boolean;
  source?: string;

  constructor(code: string, message: string, extra?: Partial<Omit<MailTransportError, keyof Error | 'code'>>) {
    super(message);
    this.name = 'MailTransportError';
    this.code = code;
    if (extra) Object.assign(this, extra);
  }
}

/** 一次性生成原始 MIME：SMTP 投递与写入"已发送"使用同一份字节与 Message-ID。密送只进投递信封，不写入信头。 */
export async function composeMail(input: MailComposeInput): Promise<Buffer> {
  const messageId = sanitizeMessageIdToken(input.messageId);
  if (!messageId) throw new MailTransportError('MAIL_INVALID_HEADER', 'Invalid Message-ID header');
  const fromAddress = assertSafeMailHeaderAddress(input.from?.address, 'From');
  const to = (Array.isArray(input.to) ? input.to : []).map(addr => assertSafeMailHeaderAddress(addr, 'To'));
  const cc = (Array.isArray(input.cc) ? input.cc : []).map(addr => assertSafeMailHeaderAddress(addr, 'Cc'));
  const inReplyTo = sanitizeMessageIdToken(input.inReplyTo);
  const references = input.references?.map(sanitizeMessageIdToken).filter((item): item is string => Boolean(item));
  const attachments = input.attachments.map(att => ({
    ...att,
    filename: sanitizeComposeFilename(att.filename),
    contentType: sanitizeMailMimeType(att.contentType),
  }));
  const composer = new MailComposer({
    from: { name: stripHeaderControlChars(input.from.name), address: fromAddress },
    to,
    cc: cc.length ? cc : undefined,
    subject: stripHeaderControlChars(input.subject),
    text: input.text,
    messageId,
    date: input.date,
    inReplyTo,
    references: references?.length ? references : undefined,
    attachments,
  });
  return new Promise((resolve, reject) => composer.compile().build((error, message) => error ? reject(error) : resolve(message)));
}

function flatten(boxes: Record<string, any>, prefix = '', out: MailFolderInfo[] = []) {
  for (const [name, box] of Object.entries(boxes || {})) {
    const path = prefix ? `${prefix}${box?.delimiter || '/'}${name}` : name;
    out.push({ path, attribs: Array.isArray(box?.attribs) ? box.attribs.map(String) : [] });
    if (box?.children) flatten(box.children, path, out);
  }
  return out;
}
export const MAIL_FETCH_MAX_BYTES=64*1024*1024;
/** Multi-message IMAP fetch batch target; a single legitimate message (e.g. 25MiB attachment encoded to ~33MiB MIME) still honors MAIL_FETCH_MAX_BYTES. */
export const MAIL_FETCH_BATCH_BYTES=24*1024*1024;
export const MAIL_SEARCH_MAX_UIDS=500;
const SEEN = '\\Seen';
const OVERSIZED_OMITTED = '邮件原件超过 64MiB 上限，未下载正文与附件，请在原邮箱中查看';
const EMPTY_BODY_OMITTED = '收信服务器未返回邮件正文内容，请在原邮箱中查看';
const TRANSIENT_CONNECT_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'ECONNECTION', 'EAI_AGAIN', 'ECONNREFUSED', 'EPIPE', 'ENOTFOUND']);
export const MAIL_CONNECT_RETRY_DELAYS_MS = [150, 300] as const;

function isTransientConnectError(error: any, requirePreDataStage = false): boolean {
  if (!error) return false;
  if (requirePreDataStage && error.mailStage !== 'connect') return false;
  const code = String(error.code || ''), detail = String(error.message || ''), text = String(error.textCode || error.source || '');
  if (code === 'EAUTH' || /AUTHENTICATIONFAILED|authentication/i.test(text)) return false;
  if (/SELF_SIGNED|CERT|UNABLE_TO_VERIFY|DEPTH_ZERO/i.test(code + ' ' + detail)) return false;
  if (Number(error.responseCode) >= 400) return false;
  return TRANSIENT_CONNECT_CODES.has(code);
}

async function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new MailTransportError('ETIMEDOUT', 'Mail operation timed out', { mailStage: 'connect', mailReplied: false });
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(new MailTransportError('ETIMEDOUT', 'Mail operation timed out', { mailStage: 'connect', mailReplied: false })); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** 仅在连接建立阶段（pre-DATA）对瞬时网络错误做短重试，绝不重试 SMTP send 阶段。 */
export async function retryPreDataConnect<T>(
  attempt: () => Promise<T>,
  options: { requirePreDataStage?: boolean; delaysMs?: readonly number[]; signal?: AbortSignal } = {},
): Promise<T> {
  const delays = options.delaysMs ?? MAIL_CONNECT_RETRY_DELAYS_MS;
  for (let i = 0; ; i++) {
    if (options.signal?.aborted) throw new MailTransportError('ETIMEDOUT', 'Mail operation timed out');
    try {
      return await attempt();
    } catch (error) {
      if (i >= delays.length || options.signal?.aborted || !isTransientConnectError(error, options.requirePreDataStage)) throw error;
      await sleepAbortable(delays[i], options.signal);
    }
  }
}

export class ImapSimpleSession implements MailImapSession {
  private _destroyed = false;
  constructor(private readonly connection: any) {}
  get destroyed() { return this._destroyed; }
  private operation<T>(start: (finish: (error?: unknown, value?: T) => void) => void, onAbort?: () => void): Promise<T> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const imap = this.connection.imap;
      const closed = () => { this._destroyed = true; finish(new MailTransportError('ECONNRESET', 'IMAP connection closed before acknowledgement')); };
      const finish = (error?: unknown, value?: T) => {
        if (settled) return; settled = true;
        imap?.removeListener?.('end', closed); imap?.removeListener?.('close', closed); imap?.removeListener?.('error', finish);
        if (error) { try { onAbort?.(); } catch { /* ignore */ } reject(error); } else resolve(value as T);
      };
      imap?.once?.('end', closed); imap?.once?.('close', closed); imap?.once?.('error', finish);
      try { start(finish); } catch (error) { finish(error); }
    });
  }
  folders() {
    return this.operation<MailFolderInfo[]>(finish => {
      Promise.resolve(this.connection.getBoxes()).then(boxes => finish(undefined, flatten(boxes)), error => finish(error));
    });
  }
  open(path: string, writable = false) {
    return this.operation<{ uidValidity: number; uidNext: number }>(finish => {
      // 直接调用 node-imap 的 openBox(path, readOnly, cb)，确保只读模式发出真实 IMAP EXAMINE 而非被 imap-simple 忽略的 SELECT。
      if (typeof this.connection.imap?.openBox === 'function') {
        this.connection.imap.openBox(path, !writable, (error: unknown, box: any) => {
          if (error) finish(error);
          else finish(undefined, { uidValidity: Number(box?.uidvalidity) || 0, uidNext: Number(box?.uidnext) || 0 });
        });
        return;
      }
      Promise.resolve(this.connection.openBox(path, !writable)).then(
        box => finish(undefined, { uidValidity: Number(box?.uidvalidity) || 0, uidNext: Number(box?.uidnext) || 0 }),
        error => finish(error),
      );
    });
  }
  metadata(uids: number[]): Promise<MailMetadata[]> {
    if (!uids.length) return Promise.resolve([]);
    return this.operation<MailMetadata[]>(finish => {
      const rows: MailMetadata[] = [], fetch = this.connection.imap.fetch(uids, { markSeen: false }); let messages = 0;
      fetch.on('message', (message: any) => { messages++; message.once('attributes', (attrs: any) => {
        if (Number.isSafeInteger(attrs.uid) && Array.isArray(attrs.flags)) rows.push({ uid: attrs.uid, seen: attrs.flags.includes(SEEN), starred: attrs.flags.includes('\\Flagged') });
      }); });
      fetch.once('error', (error: unknown) => finish(error));
      fetch.once('end', () => messages === rows.length ? finish(undefined, rows) : finish(new MailTransportError('MAIL_STATE_METADATA_INVALID', '原邮箱未返回完整状态，请稍后核对')));
    });
  }
  updateFlag(uid: number, flag: 'read' | 'starred', value: boolean): Promise<void> {
    return this.operation<void>(finish => this.connection.imap[value ? 'addFlags' : 'delFlags'](uid, flag === 'read' ? SEEN : '\\Flagged', finish));
  }
  canMove() { return this.connection.imap.serverSupports('MOVE'); }
  move(uid: number, path: string): Promise<number | undefined> {
    // Never enter node-imap's COPY/STORE/EXPUNGE fallback: it may affect another client's deleted mail.
    if (!this.canMove()) return Promise.reject(new MailTransportError('MAIL_MOVE_UNSUPPORTED', 'Safe IMAP MOVE unavailable'));
    return this.operation<number | undefined>(finish => this.connection.imap.move(uid, path, (error: unknown, ids: unknown) => {
      if (error) return finish(error);
      const id = Number(Array.isArray(ids) && ids.length === 1 ? ids[0] : ids);
      finish(undefined, Number.isSafeInteger(id) && id > 0 ? id : undefined);
    }));
  }
  private isValidMessageId(messageId: string): boolean {
    return !!messageId && messageId.length <= 300 && !/[\r\n\0]/.test(messageId);
  }
  searchMessageId(messageId: string): Promise<number[]> {
    if (!this.isValidMessageId(messageId)) return Promise.reject(new MailTransportError('MAIL_STATE_AMBIGUOUS', '邮件标识无效，请在原邮箱核对'));
    return this.operation<number[]>(finish => this.connection.imap.search([['HEADER', 'MESSAGE-ID', messageId]], (error: unknown, ids: number[]) => error ? finish(error) : finish(undefined, [...new Set((ids || []).map(Number).filter(uid => Number.isSafeInteger(uid) && uid > 0))].sort((a, b) => a - b).slice(0, MAIL_SEARCH_MAX_UIDS))));
  }
  uidsAfter(afterUid: number): Promise<number[]> {
    if (!Number.isSafeInteger(afterUid) || afterUid < 0 || afterUid >= 0xffffffff) return Promise.reject(new MailTransportError('MAIL_INVALID_UID', 'Invalid IMAP UID cursor'));
    return this.operation<number[]>(finish => this.connection.imap.search([['UID', `${afterUid + 1}:*`]], (error: Error | null, uids: number[]) => error ? finish(error) : finish(undefined, [...new Set((uids || []).map(Number).filter(uid => Number.isSafeInteger(uid) && uid > afterUid))].sort((a, b) => a - b).slice(0, MAIL_SEARCH_MAX_UIDS))));
  }
  /** Query sizes first; messages exceeding 64MiB become omitted placeholders (advancing lastUid without wedging), and normal messages fetch within the per-request raw-byte budget. */
  async fetch(uids: number[]): Promise<MailFetched[]> {
    if (!uids.length) return [];
    const sizes = await this.operation<Map<number, { size: number; seen: boolean; starred: boolean }>>(finish => {
      const result = new Map<number, { size: number; seen: boolean; starred: boolean }>(), fetch = this.connection.imap.fetch(uids, { size: true, markSeen: false }); let messages = 0;
      fetch.on('message', (message: any) => {
        messages++;
        message.once('attributes', (attrs: any) => {
          if (Number.isSafeInteger(attrs?.uid)) {
            const flags = Array.isArray(attrs?.flags) ? attrs.flags : [];
            result.set(attrs.uid, { size: attrs.size, seen: flags.includes(SEEN), starred: flags.includes('\\Flagged') });
          }
        });
      });
      fetch.once('error', (error: unknown) => finish(error));
      fetch.once('end', () => { if (messages !== result.size) finish(new MailTransportError('MAIL_MESSAGE_SIZE_UNKNOWN', 'Incomplete IMAP size metadata', { missingSize: false })); else finish(undefined, result); });
    });
    const chosen: number[] = [], oversized: MailFetched[] = []; let planned = 0;
    for (const uid of uids) {
      const info = sizes.get(uid);
      if (!info) continue; // A concurrently deleted UID has no body to import.
      const size = info.size;
      if (!Number.isSafeInteger(size) || size < 0) {
        throw new MailTransportError('MAIL_MESSAGE_SIZE_UNKNOWN', 'Missing RFC822.SIZE', {
          missingSize: true,
          uid,
          seen: info.seen,
          starred: info.starred,
        });
      }
      if (size > MAIL_FETCH_MAX_BYTES) {
        oversized.push({ uid, seen: info.seen, starred: info.starred, raw: Buffer.alloc(0), size, omitted: OVERSIZED_OMITTED, omittedReason: 'oversized' });
        continue;
      }
      if (chosen.length > 0 && planned + size > MAIL_FETCH_BATCH_BYTES) break;
      chosen.push(uid); planned += size;
    }
    if (!chosen.length) return oversized.sort((a, b) => a.uid - b.uid);
    const buffers: Buffer[][] = [];
    const messageCleanups: Array<(keepStreamError?: boolean) => void> = [];
    const cleanupAllMessages = (keepStreamError = false) => {
      while (messageCleanups.length) {
        try { messageCleanups.pop()!(keepStreamError); } catch { /* ignore */ }
      }
    };
    const fetched = await this.operation<MailFetched[]>(finish => {
      const rows: MailFetched[] = [], pending: Promise<void>[] = []; let received = 0, failed = false;
      const clearBuffers = () => { for (const chunks of buffers) chunks.length = 0; rows.length = 0; };
      const stop = (error: unknown) => { if (failed) return; failed = true; cleanupAllMessages(true); clearBuffers(); this._destroyed = true; this.connection.imap.destroy?.(); finish(error); };
      const fetch = this.connection.imap.fetch(chosen, { bodies: '', markSeen: false });
      fetch.on('message', (message: any) => {
        const chunks: Buffer[] = []; buffers.push(chunks); let uid = 0, flags: string[] = [];
        let activeStreamCleanup: ((keepError?: boolean) => void) | undefined;
        const onBody = (stream: any) => {
          const cleanupStream = (keepError = false) => {
            stream.removeListener?.('data', onData);
            stream.removeListener?.('end', onStreamEnd);
            stream.removeListener?.('close', onStreamEnd);
            if (!keepError) stream.removeListener?.('error', onStreamError);
            if (activeStreamCleanup === cleanupStream) activeStreamCleanup = undefined;
          };
          const onStreamEnd = () => { cleanupStream(false); };
          const onStreamError = (error: unknown) => { cleanupStream(true); stop(error); };
          const onData = (chunk: Buffer) => {
            if (failed) return; received += chunk.length;
            const streamBudget = chosen.length > 1 ? MAIL_FETCH_BATCH_BYTES : MAIL_FETCH_MAX_BYTES;
            if (received > streamBudget) {
              if (chosen.length === 1) {
                failed = true; cleanupAllMessages(true); clearBuffers(); this._destroyed = true; this.connection.imap.destroy?.();
                const info = sizes.get(chosen[0]);
                finish(undefined, [{ uid: chosen[0], seen: info?.seen ?? false, starred: info?.starred ?? false, raw: Buffer.alloc(0), size: received, omitted: OVERSIZED_OMITTED, omittedReason: 'oversized' }]);
                return;
              }
              stop(new MailTransportError('MAIL_MESSAGE_TOO_LARGE', 'Raw fetch budget exceeded', { liedSize: true }));
              return;
            }
            chunks.push(Buffer.from(chunk));
          };
          activeStreamCleanup = cleanupStream;
          stream.once?.('end', onStreamEnd);
          stream.once?.('close', onStreamEnd);
          stream.on?.('error', onStreamError);
          stream.on?.('data', onData);
        };
        const cleanupMessage = (keepStreamError = false) => {
          message.removeListener?.('body', onBody);
          activeStreamCleanup?.(keepStreamError);
        };
        messageCleanups.push(cleanupMessage);
        pending.push(new Promise<void>(done => {
          // Request specifies { bodies: '' }, so node-imap emits at most one matching 'body' event per message.
          message.once('body', onBody);
          message.once('attributes', (attrs: any) => { uid = Number(attrs?.uid); flags = Array.isArray(attrs?.flags) ? attrs.flags : []; });
          message.once('end', () => {
            if (!failed && Number.isSafeInteger(uid) && uid > 0) {
              const raw = chunks.length ? Buffer.concat(chunks) : Buffer.alloc(0);
              chunks.length = 0;
              if (raw.length > 0) {
                rows.push({ uid, seen: flags.includes(SEEN), starred: flags.includes('\\Flagged'), raw });
              } else {
                const expectedSize = sizes.get(uid)?.size;
                if (expectedSize === 0) {
                  rows.push({
                    uid,
                    seen: flags.includes(SEEN),
                    starred: flags.includes('\\Flagged'),
                    raw: Buffer.alloc(0),
                    size: 0,
                    omitted: EMPTY_BODY_OMITTED,
                    omittedReason: 'empty_body',
                  });
                } else {
                  stop(new MailTransportError('MAIL_EMPTY_BODY_UNEXPECTED', 'Unexpected empty IMAP message body', {
                    uid,
                    expectedSize,
                  }));
                }
              }
            }
            cleanupMessage(failed);
            done();
          });
        }));
      });
      fetch.once('error', stop);
      fetch.once('end', () => { void Promise.all(pending).then(() => { if (!failed) { cleanupAllMessages(false); finish(undefined, rows); } }); });
    }, () => { cleanupAllMessages(true); for (const chunks of buffers) chunks.length = 0; });
    return [...oversized, ...fetched].sort((a, b) => a.uid - b.uid);
  }
  hasMessageId(messageId: string): Promise<boolean> {
    if (!this.isValidMessageId(messageId)) return Promise.reject(new MailTransportError('MAIL_STATE_AMBIGUOUS', '邮件标识无效，请在原邮箱核对'));
    return this.operation<boolean>(finish => this.connection.imap.search([['HEADER', 'MESSAGE-ID', messageId]], (error: Error | null, uids: number[]) => error ? finish(error) : finish(undefined, Array.isArray(uids) && uids.length > 0)));
  }
  append(path: string, raw: Buffer) {
    return this.operation<void>(finish => {
      Promise.resolve(this.connection.append(raw, { mailbox: path, flags: [SEEN] })).then(() => finish(), error => finish(error));
    });
  }
  async close(force = false) {
    try {
      if (force) {
        this._destroyed = true;
        this.connection.imap.destroy();
      } else if (typeof this.connection.imap?.end === 'function') {
        // 绕过 imap-simple.end()（其 self.ending=true 监听器对无 .code 错误会抛未捕获 TypeError 拖垮进程）。
        this.connection.imap.end();
      } else {
        this.connection.end();
      }
    } catch { /* already closed */ }
  }
}

const UNSAFE_CREDENTIAL_CTRL_RE = /[\u0000-\u001f\u007f]/;
function assertSafeMailCredentials(secret: MistMailSecret): void {
  if (UNSAFE_CREDENTIAL_CTRL_RE.test(secret.username) || UNSAFE_CREDENTIAL_CTRL_RE.test(secret.password)) {
    throw new MailTransportError('MAIL_AUTH_FAILED', 'Mailbox credentials contain invalid control characters');
  }
}

/** servername 显式取原主机名：连接地址被钉成 IP 时仍按原主机名做 SNI 与证书校验；原主机本身是 IP 时不发 SNI（按 IP 校验证书）。 */
export const mailTls = (servername: string, insecureTls: boolean) => ({ servername: isIP(servername) ? undefined : servername, rejectUnauthorized: !insecureTls, minVersion: 'TLSv1.2' as const });

/**
 * SMTP 分阶段执行：连接/STARTTLS/登录阶段的任何失败都证明正文没有提交；
 * 投递阶段只有服务器明确回复拒绝（信封或正文被拒）才算失败，断线、超时等一律"结果不确定"。
 * 底层套接字错误不论阶段都标为 CONN，不能凭错误码判断，所以这里自行记录阶段。
 */
type Stage = 'connect' | 'login' | 'send';
function smtpSession(config: MailConnectTarget, secret: MistMailSecret, insecureTls: boolean, deliver?: { envelope: { from: string; to: string[] }; raw: Buffer }, signal?: AbortSignal): Promise<MailSendResult> {
  if (signal?.aborted) return Promise.reject(new MailTransportError('ETIMEDOUT', 'SMTP operation timed out', { mailStage: 'connect', mailReplied: false }));
  try {
    assertSafeMailCredentials(secret);
    if (deliver) {
      assertSafeMailHeaderAddress(deliver.envelope.from, 'From');
      for (const recipient of Array.isArray(deliver.envelope.to) ? deliver.envelope.to : []) {
        assertSafeMailHeaderAddress(recipient, 'To');
      }
    }
  } catch (error) {
    const mailStage: Stage = (error as { code?: string })?.code === 'MAIL_INVALID_HEADER' ? 'connect' : 'login';
    return Promise.reject(Object.assign(error as Error, { mailStage, mailReplied: false }));
  }
  const connection = new SMTPConnection({ host: config.smtpHost, port: config.smtpPort, secure: config.smtpSecure, requireTLS: !config.smtpSecure, ...(config.smtpServername && !isIP(config.smtpServername) ? { servername: config.smtpServername } : {}), tls: mailTls(config.smtpServername || config.smtpHost, insecureTls), connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 60000, logger: false, debug: false } as any);
  let stage: Stage = 'connect', settled = false;
  return new Promise((resolve, reject) => {
    const onAbort = () => finish(new MailTransportError('ETIMEDOUT', 'SMTP operation timed out'));
    const finish = (error: any, info?: MailSendResult, replied = false) => {
      if (settled) return; settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (error) { const failure = error instanceof Error ? error : new Error(String(error)); Object.assign(failure, { mailStage: stage, mailReplied: replied }); try { connection.close(); } catch { /* closed */ } reject(failure); return; }
      try { connection.quit(); } catch { /* closed */ } resolve(info!);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    connection.on('error', (error: any) => finish(error));
    connection.once('end', () => finish(new MailTransportError('ECONNECTION', 'Connection closed unexpectedly')));
    connection.connect(() => {
      if (settled) return;
      stage = 'login';
      connection.login({ user: secret.username, pass: secret.password } as any, (error: any) => {
        if (error) return finish(error);
        if (!deliver) return finish(null, { response: '', accepted: [], rejected: [] });
        stage = 'send';
        connection.send(deliver.envelope as any, deliver.raw, (failure: any, info: any) => {
          if (failure) return finish(failure, undefined, !!failure.responseCode || failure.code === 'EENVELOPE');
          finish(null, { response: cleanReply(info?.response || ''), accepted: (info?.accepted || []).map(String), rejected: (info?.rejected || []).map(String), rejectedReplies: smtpRejectedReplies(info) });
        });
      });
    });
  });
}

function tlsRequiredError(): Error {
  return new MailTransportError('MAIL_TLS_REQUIRED', 'IMAP server did not upgrade to TLS via STARTTLS; refusing plaintext login', { source: 'tls' });
}

/** Connect non-implicit-TLS IMAP with mandatory STARTTLS upgrade: refuses LOGIN/AUTHENTICATE and ready unless socket is TLS-encrypted. */
async function connectImapWithRequiredStartTls(options: Record<string, any>, signal?: AbortSignal): Promise<any> {
  if (signal?.aborted) throw new MailTransportError('ETIMEDOUT', 'IMAP connection timed out');
  // Lazy load so implicit-TLS tests mocking only `imap-simple` do not require `imap` directly.
  const imapModule: any = await import('imap');
  const Imap = imapModule.default ?? imapModule;
  const imap = new Imap({ ...options, tls: false, autotls: 'always' });
  return new Promise((resolve, reject) => {
    let settled = false;
    let parser: any;
    const isEncrypted = () => Boolean(imap?._sock?.encrypted);
    const onUntagged = (info: any) => {
      if (info?.type === 'preauth' && !isEncrypted()) failConnect(tlsRequiredError());
    };
    const removeUntagged = (target: any) => {
      if (!target) return;
      if (typeof target.removeListener === 'function') target.removeListener('untagged', onUntagged);
      else if (typeof target.off === 'function') target.off('untagged', onUntagged);
    };
    const cleanup = () => {
      imap.removeListener?.('ready', onReady);
      imap.removeListener?.('error', onError);
      imap.removeListener?.('close', onClose);
      imap.removeListener?.('end', onEnd);
      removeUntagged(parser);
      if (imap._parser !== parser) removeUntagged(imap._parser);
      signal?.removeEventListener('abort', onAbort);
    };
    const clearTimers = () => {
      if (imap._tmrConn) clearTimeout(imap._tmrConn);
      if (imap._tmrAuth) clearTimeout(imap._tmrAuth);
      if (imap._tmrKeepalive) clearTimeout(imap._tmrKeepalive);
    };
    const destroySocket = () => {
      try { imap._sock?.destroy?.(); } catch { /* closed */ }
      try { imap.destroy?.(); } catch { /* closed */ }
    };
    const failConnect = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      imap.on?.('error', () => undefined);
      clearTimers();
      destroySocket();
      reject(error);
    };
    const onAbort = () => failConnect(new MailTransportError('ETIMEDOUT', 'IMAP connection timed out'));
    const onError = (error: unknown) => failConnect(error);
    const onEnd = () => failConnect(new Error('Connection ended unexpectedly'));
    const onClose = () => failConnect(new Error('Connection closed unexpectedly'));
    const onReady = () => {
      if (settled) return;
      if (!isEncrypted()) {
        failConnect(tlsRequiredError());
        return;
      }
      settled = true;
      cleanup();
      const connection = new (imaps as any).ImapSimple(imap);
      (connection as any).on?.('error', () => undefined);
      resolve(connection);
    };
    // Prevent node-imap from falling through to plaintext LOGIN/AUTHENTICATE when STARTTLS is absent or stripped.
    const originalEnqueue = imap._enqueue.bind(imap);
    imap._enqueue = (fullcmd: string, promote?: any, cb?: any) => {
      if (/^(LOGIN|AUTHENTICATE)\b/i.test(String(fullcmd || '')) && !isEncrypted()) {
        failConnect(tlsRequiredError());
        return;
      }
      return originalEnqueue(fullcmd, promote, cb);
    };
    // Avoid a redundant second STARTTLS attempt if a server still advertises STARTTLS post-upgrade.
    const originalServerSupports = imap.serverSupports.bind(imap);
    imap.serverSupports = (cap: string) => {
      if (isEncrypted() && String(cap).toUpperCase() === 'STARTTLS') return false;
      return originalServerSupports(cap);
    };
    imap.once('ready', onReady);
    imap.once('error', onError);
    imap.once('close', onClose);
    imap.once('end', onEnd);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) { failConnect(new MailTransportError('ETIMEDOUT', 'IMAP connection timed out')); return; }
    try { imap.connect(); } catch (error) { failConnect(error); return; }
    parser = imap._parser;
    if (settled) return;
    // Fail closed immediately on unencrypted PREAUTH (node-imap otherwise stalls until authTimeout without emitting 'ready').
    parser?.on?.('untagged', onUntagged);
  });
}

/** Connect implicit-TLS (IMAPS) with signal-bound abort that immediately destroys the underlying socket and timers. */
async function connectImapWithImplicitTls(options: Record<string, any>, signal: AbortSignal): Promise<any> {
  if (signal.aborted) throw new MailTransportError('ETIMEDOUT', 'IMAP connection timed out');
  const imapModule: any = await import('imap');
  const Imap = imapModule.default ?? imapModule;
  const imap = new Imap({ ...options, tls: true, autotls: 'never' });
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      imap.removeListener?.('ready', onReady);
      imap.removeListener?.('error', onError);
      imap.removeListener?.('close', onClose);
      imap.removeListener?.('end', onEnd);
      signal.removeEventListener('abort', onAbort);
    };
    const clearTimers = () => {
      if (imap._tmrConn) clearTimeout(imap._tmrConn);
      if (imap._tmrAuth) clearTimeout(imap._tmrAuth);
      if (imap._tmrKeepalive) clearTimeout(imap._tmrKeepalive);
    };
    const destroySocket = () => {
      try { imap._sock?.destroy?.(); } catch { /* closed */ }
      try { imap.destroy?.(); } catch { /* closed */ }
    };
    const failConnect = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      imap.on?.('error', () => undefined);
      clearTimers();
      destroySocket();
      reject(error);
    };
    const onAbort = () => failConnect(new MailTransportError('ETIMEDOUT', 'IMAP connection timed out'));
    const onError = (error: unknown) => failConnect(error);
    const onEnd = () => failConnect(new Error('Connection ended unexpectedly'));
    const onClose = () => failConnect(new Error('Connection closed unexpectedly'));
    const onReady = () => {
      if (settled) return;
      if (signal.aborted) {
        failConnect(new MailTransportError('ETIMEDOUT', 'IMAP connection timed out'));
        return;
      }
      settled = true;
      cleanup();
      const connection = new (imaps as any).ImapSimple(imap);
      (connection as any).on?.('error', () => undefined);
      resolve(connection);
    };
    imap.once('ready', onReady);
    imap.once('error', onError);
    imap.once('close', onClose);
    imap.once('end', onEnd);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) { failConnect(new MailTransportError('ETIMEDOUT', 'IMAP connection timed out')); return; }
    try { imap.connect(); } catch (error) { failConnect(error); }
  });
}

export const imapSmtpTransport: MailTransport = {
  async imap(config, secret, insecureTls, signal) {
    assertSafeMailCredentials(secret);
    return retryPreDataConnect(async () => {
      const imapOptions = {
        user: secret.username, password: secret.password, host: config.imapHost, port: config.imapPort, tls: config.imapSecure, autotls: config.imapSecure ? 'never' : 'always',
        authTimeout: 15000, connTimeout: 15000, socketTimeout: 60000, tlsOptions: mailTls(config.imapServername || config.imapHost, insecureTls),
      };
      const connection = config.imapSecure
        ? (signal
            ? await connectImapWithImplicitTls(imapOptions, signal)
            : await imaps.connect({ imap: imapOptions } as any))
        : await connectImapWithRequiredStartTls(imapOptions, signal);
      // 断线等异步错误不能让进程退出；当前操作会因连接失效而得到明确错误。
      (connection as any).on?.('error', () => undefined);
      if (signal?.aborted) {
        try { connection.imap?._sock?.destroy?.(); } catch { /* closed */ }
        try { connection.imap?.destroy?.(); } catch { /* closed */ }
        throw new MailTransportError('ETIMEDOUT', 'IMAP connection timed out');
      }
      return new ImapSimpleSession(connection);
    }, { signal });
  },
  async smtpVerify(config, secret, insecureTls, signal) {
    await retryPreDataConnect(() => smtpSession(config, secret, insecureTls, undefined, signal), { requirePreDataStage: true, signal });
  },
  smtpSend(config, secret, insecureTls, envelope, raw, signal) {
    return retryPreDataConnect(() => smtpSession(config, secret, insecureTls, { envelope, raw }, signal), { requirePreDataStage: true, signal });
  },
};

/** 明确未送出 (failed) 与结果不确定 (unknown)：只有连接/登录阶段失败，或投递阶段服务器明确回复拒绝，才算 failed。 */
export function classifySmtpError(error: any): 'failed' | 'unknown' {
  if (error?.mailStage === 'connect' || error?.mailStage === 'login') return 'failed';
  if (error?.mailStage === 'send' && error?.mailReplied === true) return 'failed';
  return 'unknown';
}

/** 把底层协议错误转为可展示的中文原因；不包含凭据。 */
export function describeMailError(error: any, stage: 'imap' | 'smtp'): { code: string; message: string } {
  const code = String(error?.code || ''), text = String(error?.textCode || error?.source || ''), detail = String(error?.message || ''), label = stage === 'imap' ? '收信服务器' : '发信服务器';
  if(code==='MAIL_MESSAGE_TOO_LARGE')return{code,message:'邮件原件超过64MB上限，请在原邮箱处理后再同步'};
  if(code==='MAIL_MESSAGE_SIZE_UNKNOWN')return{code,message:'收信服务器未提供有效的邮件大小，将跳过异常邮件或稍后重试'};
  if(code==='MAIL_EMPTY_BODY_UNEXPECTED')return{code,message:'收信服务器返回空邮件正文，将稍后重试'};
  if(code==='MAIL_TLS_REQUIRED')return{code,message:`${label}不支持加密连接（STARTTLS），已拒绝明文登录`};
  if (code === 'EAUTH' || /AUTHENTICATIONFAILED|authentication/i.test(text) || /auth/i.test(detail) && /fail|invalid/i.test(detail)) return { code: 'MAIL_AUTH_FAILED', message: `${label}拒绝登录：用户名或密码不正确` };
  if (/SELF_SIGNED|CERT|UNABLE_TO_VERIFY|DEPTH_ZERO/i.test(code + ' ' + detail)) return { code: 'MAIL_TLS_UNTRUSTED', message: `${label}证书不受信任，连接已中止` };
  if (code === 'ETIMEDOUT' || /timeout/i.test(text + ' ' + detail)) return { code: 'MAIL_TIMEOUT', message: `${label}连接超时` };
  if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNECTION', 'EHOSTUNREACH', 'ECONNRESET'].includes(code)) return { code: 'MAIL_CONNECT_FAILED', message: `无法连接${label}` };
  const reply = Number(error?.responseCode), said = String(error?.response || detail).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (stage === 'smtp' && reply >= 500 && reply < 600) {
    if (reply === 530 || reply === 534 || reply === 535 || /auth|credential|password|login|5\.7\.8/i.test(said)) {
      return { code: 'MAIL_AUTH_FAILED', message: '发信服务器拒绝登录：用户名或密码不正确' };
    }
    if (reply === 552 || /size|too large|exceeds|message size|attachment.*large|5\.3\.4|5\.2\.3/i.test(said)) {
      return { code: 'SMTP_REJECTED', message: '邮件或附件过大，超出发信服务器限制，请精简附件后重试' };
    }
    if (/rate|limit|too many|quota|throttl|frequency|5\.7\.0|5\.4\.5/i.test(said)) {
      return { code: 'SMTP_REJECTED', message: '发信频率受限或已达发信上限，请稍后重试' };
    }
    if (reply === 501 || reply === 504 || reply === 551 || reply === 553 || /user unknown|no such user|does not exist|invalid.*address|recipient.*rejected|address.*rejected|mailbox unavailable|mailbox not found|bad.*address|5\.1\.1|5\.1\.2|5\.1\.3|5\.1\.0/i.test(said)) {
      return { code: 'SMTP_REJECTED', message: '邮箱地址无效或不存在，请核对收件人与发件人地址' };
    }
    if (reply === 550 || reply === 554 || reply === 571 || /spam|blocked|denied|policy|reject|blacklist|refused|5\.7\.1/i.test(said)) {
      return { code: 'SMTP_REJECTED', message: '对方邮箱拒收此邮件，请核对收件人地址或邮件内容' };
    }
    return { code: 'SMTP_REJECTED', message: '发信服务器拒收此邮件，请核对收件人或发信设置后重试' };
  }
  if (stage === 'smtp' && reply >= 400 && reply < 500) {
    if (/rate|limit|too many|quota|throttl|frequency|4\.7\.0/i.test(said)) {
      return { code: 'SMTP_TEMPORARY_FAILURE', message: '发信频率受限，发信服务器暂时拒绝，请稍后重发' };
    }
    if (reply === 452 || /storage|space|quota|size/i.test(said)) {
      return { code: 'SMTP_TEMPORARY_FAILURE', message: '对方邮箱空间不足或附件受限，发信服务器暂时拒绝，请稍后重发' };
    }
    return { code: 'SMTP_TEMPORARY_FAILURE', message: '发信服务器暂时繁忙或暂拒投递，请稍后重发' };
  }
  return { code: 'MAIL_PROTOCOL_ERROR', message: `${label}操作失败` };
}
