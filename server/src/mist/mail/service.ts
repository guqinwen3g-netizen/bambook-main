import { observeMailState, observationChanged, stateFolders, rawMailHash } from './stateProtocol';
import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser';
import type { TokenPayload } from '../../auth/service';
import { hasScope } from '../../auth/permissionService';
import { fail, MistApiError } from '../errors';
import { logger } from '../../lib/logger';
import { RECEIVE_INTERVAL_MS, RECEIVE_LEASE_MS, type MailSyncActor, type ReceivingJob } from './receiverRegistry';
import type { MistRepository } from '../repository';
import type { MistStoredFile } from '../files';
import { MIST_FILE_MAX_BYTES } from '../files';
import { emailAddresses, emailSendEffectiveStatus, emailSendRecipients, type EmailAccount, type EmailAddress, type EmailDraftInput, type EmailFolderSync, type EmailMessage, type EmailMessageFolder, type EmailProblem, type EmailSend, type EmailSyncedMessage } from '../../shared/mistEmail';
import type { MistState } from '../../shared/mistWorkspace';
import { MailCredentialError, MistMailCredentials, PERMANENT_CREDENTIAL_CODES, TRANSIENT_CREDENTIAL_CODES, type MistMailSecret } from './credentials';
import { classifySmtpError, cleanReply, composeMail, describeMailError, imapSmtpTransport, MAIL_FETCH_BATCH_BYTES, MAIL_FETCH_MAX_BYTES, smtpRejectedReplies, type MailConnectTarget, type MailFetched, type MailFolderInfo, type MailImapSession, type MailTransport } from './transport';

/** 每次同步每个文件夹最多拉取的邮件数；剩余部分下次同步继续（按 UID 递增，不重复）。 */
export const MAIL_SYNC_BATCH = 100;
/** 后台自动收件每文件夹默认拉取批量（可通过 MAIL_BG_SYNC_BATCH 覆盖，受字节预算与 90s 租约保护）。 */
export const MAIL_BG_SYNC_BATCH = 20;
/** uidValidity 重置时单批最多拉取的原始邮件数，避免重扫历史邮件打爆 90s 租约。 */
export const MAIL_UIDVALIDITY_RESET_BATCH = 10;
export const MAIL_MESSAGE_MAX_ATTACHMENTS = 50;
/** 低于 applySync 1000 硬上限的安全批量文件上限，超限附件降级为 omitted。 */
export const MAIL_SYNC_MAX_FILES = 900;
export const MAIL_OUTBOUND_MAX_ATTACHMENTS = 20;
export const MAIL_OUTBOUND_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const MAIL_BIND_TIMEOUT_MS = 30_000;
export const MAIL_VERIFY_TIMEOUT_MS = 45_000;
export const MAIL_SEND_TIMEOUT_MS = 60_000;
export const MAIL_APPEND_SENT_TIMEOUT_MS = 20_000;
const BODY_LIMIT = 100_000;
/** 入站 HTML 正文解析与纯文本剥离的安全字符上限，避免数十 MiB 载荷阻塞主线程。 */
export const MAIL_HTML_MAX_CHARS = 512 * 1024;
export const MAIL_DNS_TIMEOUT_MS = 8_000;
const MAIL_PORTS = new Set([143, 465, 587, 993]);
const list = (value: string | undefined) => (value || '').split(',').map(item => item.trim().toLowerCase()).filter(Boolean);

/** 消毒邮件附件文件名：剥离路径与控制字符、拦截 . / ..，超 180 字符时保留后缀截断，与 files.ts:18 严格对齐。 */
export function sanitizeMailAttachmentName(raw: string | undefined, maxLen = 180): string {
  const base = path.basename(String(raw || '').replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!base || base === '.' || base === '..') return '未命名附件';
  if (base.length <= maxLen) return base;
  const ext = path.extname(base);
  const keepExt = ext.length > 1 && ext.length <= 32 && ext.length < base.length ? ext : '';
  const stem = base.slice(0, maxLen - keepExt.length).trimEnd();
  const candidate = `${stem || '附件'}${keepExt}`.trim();
  if (!candidate || candidate === '.' || candidate === '..' || candidate.length > maxLen) return `未命名附件${keepExt}`.slice(0, maxLen);
  return candidate;
}

const NAMED_ENTITIES = new Map<string, string>([
  ['nbsp', ' '], ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"],
  ['copy', '©'], ['reg', '®'], ['trade', '™'], ['mdash', '—'], ['ndash', '–'], ['hellip', '…'], ['bull', '•'],
]);
const BLOCK_CLOSE_TAGS = new Set([
  'p', 'div', 'tr', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'section', 'article', 'table',
]);
const isAsciiSpace = (code: number) => code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
const isAsciiLetter = (code: number) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
const isAsciiAlphaNum = (code: number) => isAsciiLetter(code) || (code >= 48 && code <= 57);
const hexDigitValue = (code: number) => (code >= 48 && code <= 57 ? code - 48 : code >= 65 && code <= 70 ? code - 55 : code >= 97 && code <= 102 ? code - 87 : -1);
function equalsAsciiLower(str: string, offset: number, lowerExpected: string): boolean {
  const n = lowerExpected.length;
  if (offset + n > str.length) return false;
  for (let k = 0; k < n; k++) {
    let c = str.charCodeAt(offset + k);
    if (c >= 65 && c <= 90) c += 32;
    if (c !== lowerExpected.charCodeAt(k)) return false;
  }
  return true;
}
function findTagEnd(input: string, from: number): number {
  const len = input.length;
  let quote = 0, afterEq = false;
  for (let p = from; p < len; p++) {
    const c = input.charCodeAt(p);
    if (quote !== 0) {
      if (c === quote) quote = 0;
      continue;
    }
    if (c === 62 /* '>' */) return p;
    if (c === 61 /* '=' */) { afterEq = true; continue; }
    if (isAsciiSpace(c)) continue;
    if (afterEq && (c === 34 /* '"' */ || c === 39 /* "'" */)) {
      quote = c;
      afterEq = false;
      continue;
    }
    afterEq = false;
  }
  return -1;
}
function findRawTextCloseEnd(input: string, from: number, tag: 'style' | 'script'): number {
  const len = input.length, tagLen = tag.length;
  let pos = from;
  while (pos < len) {
    const idx = input.indexOf('</', pos);
    if (idx === -1) return -1;
    const nameEnd = idx + 2 + tagLen;
    if (nameEnd < len && equalsAsciiLower(input, idx + 2, tag)) {
      const next = input.charCodeAt(nameEnd);
      if (next === 62 /* '>' */) return nameEnd + 1;
      if (isAsciiSpace(next) || next === 47 /* '/' */) {
        const closeGt = input.indexOf('>', nameEnd + 1);
        return closeGt === -1 ? -1 : closeGt + 1;
      }
    }
    pos = idx + 2;
  }
  return -1;
}
function decodeNumericCodePoint(code: number, fallback: string): string {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return fallback;
  if (code >= 0xd800 && code <= 0xdfff) return '';
  if ((code < 0x20 && code !== 0x09 && code !== 0x0a) || code === 0x7f) return ' ';
  try { return String.fromCodePoint(code); } catch { return fallback; }
}
function normalizePlainText(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let emptyRun = 0;
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    let start = 0, end = line.length;
    while (start < end) {
      const c = line.charCodeAt(start);
      if (c === 32 || c === 9 || c === 13) start++;
      else break;
    }
    while (end > start) {
      const c = line.charCodeAt(end - 1);
      if (c === 32 || c === 9 || c === 13) end--;
      else break;
    }
    if (start === end) {
      emptyRun++;
      if (emptyRun <= 1) out.push('');
      continue;
    }
    emptyRun = 0;
    let segStart = start, p = start;
    let collapsed: string[] | null = null;
    while (p < end) {
      const c = line.charCodeAt(p);
      if (c === 32 || c === 9) {
        let q = p + 1;
        while (q < end) {
          const cq = line.charCodeAt(q);
          if (cq === 32 || cq === 9) q++;
          else break;
        }
        if (q - p >= 2) {
          if (!collapsed) collapsed = [];
          if (p > segStart) collapsed.push(line.slice(segStart, p));
          collapsed.push(' ');
          segStart = q;
        }
        p = q;
      } else {
        p++;
      }
    }
    if (!collapsed) {
      out.push(start === 0 && end === line.length ? line : line.slice(start, end));
    } else {
      if (segStart < end) collapsed.push(line.slice(segStart, end));
      out.push(collapsed.join(''));
    }
  }
  return out.join('\n').trim();
}
/** HTML 回退纯文本：按安全上限截断并以单趟 O(N) 线性扫描剥离注释、style/script 与标签，按块级标签换行并解码常见字符实体。 */
export function htmlToPlainText(html: string): string {
  const raw = String(html || '');
  if (!raw) return '';
  let limit = raw.length > MAIL_HTML_MAX_CHARS ? MAIL_HTML_MAX_CHARS : raw.length;
  if (limit < raw.length && limit > 0) {
    const last = raw.charCodeAt(limit - 1);
    if (last >= 0xd800 && last <= 0xdbff) limit--;
  }
  const input = limit === raw.length ? raw : raw.slice(0, limit);
  const len = input.length;
  const chunks: string[] = [];
  let textStart = 0, i = 0;
  const flushText = (end: number) => {
    if (end > textStart) chunks.push(input.slice(textStart, end));
  };
  const pushSpace = () => {
    if (!chunks.length) return;
    const last = chunks[chunks.length - 1];
    if (last !== ' ' && last !== '\n') chunks.push(' ');
  };
  const pushNewline = () => {
    const n = chunks.length;
    if (n >= 2 && chunks[n - 1] === '\n' && chunks[n - 2] === '\n') return;
    chunks.push('\n');
  };

  while (i < len) {
    const ch = input.charCodeAt(i);
    if (ch === 60 /* '<' */) {
      if (i + 1 >= len) { i++; continue; }
      const next = input.charCodeAt(i + 1);

      // HTML 注释 <!-- ... -->；未闭合时直接安全截断至末尾（0 回溯）
      if (next === 33 /* '!' */ && i + 3 < len && input.charCodeAt(i + 2) === 45 /* '-' */ && input.charCodeAt(i + 3) === 45 /* '-' */) {
        flushText(i);
        const end = input.indexOf('-->', i + 4);
        if (end === -1) { textStart = len; break; }
        i = end + 3;
        textStart = i;
        continue;
      }

      // 非标签起始的裸 '<'（例如 "a < 10" 或 "<<<"），保留字面量并线性前进
      const isOpenLetter = isAsciiLetter(next);
      if (!isOpenLetter && next !== 47 /* '/' */ && next !== 33 /* '!' */ && next !== 63 /* '?' */) {
        i++;
        continue;
      }

      flushText(i);

      // 闭合标签 </...>
      if (next === 47 /* '/' */) {
        const gt = input.indexOf('>', i + 2);
        if (gt === -1) { textStart = len; break; }
        let nameEnd = i + 2;
        while (nameEnd < gt && isAsciiAlphaNum(input.charCodeAt(nameEnd))) nameEnd++;
        let onlySpaceAfter = true;
        for (let k = nameEnd; k < gt; k++) {
          if (!isAsciiSpace(input.charCodeAt(k))) { onlySpaceAfter = false; break; }
        }
        const tagLen = nameEnd - (i + 2);
        if (onlySpaceAfter && tagLen >= 1 && tagLen <= 10 && BLOCK_CLOSE_TAGS.has(input.slice(i + 2, nameEnd).toLowerCase())) {
          pushNewline();
        } else {
          pushSpace();
        }
        i = gt + 1;
        textStart = i;
        continue;
      }

      // 声明与处理指令 <!...> / <?...>
      if (next === 33 /* '!' */ || next === 63 /* '?' */) {
        const gt = input.indexOf('>', i + 2);
        if (gt === -1) { textStart = len; break; }
        pushSpace();
        i = gt + 1;
        textStart = i;
        continue;
      }

      // 开始标签 <tag ...>
      let nameEnd = i + 2;
      while (nameEnd < len && isAsciiAlphaNum(input.charCodeAt(nameEnd))) nameEnd++;
      const tagLen = nameEnd - (i + 1);
      const boundary = nameEnd < len ? input.charCodeAt(nameEnd) : -1;
      const validBoundary = boundary === -1 || boundary === 62 /* '>' */ || boundary === 47 /* '/' */ || isAsciiSpace(boundary);

      // <style ...>...</style> 与 <script ...>...</script>（未闭合直接安全截断至末尾，0 回溯）
      if (validBoundary && ((tagLen === 5 && equalsAsciiLower(input, i + 1, 'style')) || (tagLen === 6 && equalsAsciiLower(input, i + 1, 'script')))) {
        const gt = boundary === 62 ? nameEnd : boundary === -1 ? -1 : findTagEnd(input, nameEnd);
        if (gt === -1) { textStart = len; break; }
        if (input.charCodeAt(gt - 1) === 47 /* '/' */) {
          pushSpace();
          i = gt + 1;
          textStart = i;
          continue;
        }
        const closeEnd = findRawTextCloseEnd(input, gt + 1, tagLen === 5 ? 'style' : 'script');
        if (closeEnd === -1) { textStart = len; break; }
        pushSpace();
        i = closeEnd;
        textStart = i;
        continue;
      }

      const gt = boundary === 62 ? nameEnd : boundary === -1 ? -1 : findTagEnd(input, nameEnd);
      if (gt === -1) { textStart = len; break; }
      if (validBoundary && tagLen === 2 && equalsAsciiLower(input, i + 1, 'br')) {
        pushNewline();
      } else {
        pushSpace();
      }
      i = gt + 1;
      textStart = i;
      continue;
    }

    if (ch === 38 /* '&' */) {
      if (i + 2 < len && input.charCodeAt(i + 1) === 35 /* '#' */) {
        const c2 = input.charCodeAt(i + 2);
        if (c2 === 120 /* 'x' */ || c2 === 88 /* 'X' */) {
          let j = i + 3, code = 0;
          while (j < len) {
            const d = hexDigitValue(input.charCodeAt(j));
            if (d < 0) break;
            if (code <= 0x10ffff) code = code * 16 + d;
            j++;
          }
          if (j > i + 3 && j < len && input.charCodeAt(j) === 59 /* ';' */) {
            flushText(i);
            chunks.push(decodeNumericCodePoint(code, input.slice(i, j + 1)));
            i = j + 1;
            textStart = i;
            continue;
          }
          i = j;
          continue;
        }
        let j = i + 2, code = 0;
        while (j < len) {
          const d = input.charCodeAt(j) - 48;
          if (d < 0 || d > 9) break;
          if (code <= 0x10ffff) code = code * 10 + d;
          j++;
        }
        if (j > i + 2 && j < len && input.charCodeAt(j) === 59 /* ';' */) {
          flushText(i);
          chunks.push(decodeNumericCodePoint(code, input.slice(i, j + 1)));
          i = j + 1;
          textStart = i;
          continue;
        }
        i = j;
        continue;
      }

      let j = i + 1;
      while (j < len && isAsciiLetter(input.charCodeAt(j))) j++;
      if (j > i + 1 && j < len && input.charCodeAt(j) === 59 /* ';' */) {
        const entityLen = j - (i + 1);
        if (entityLen <= 6) {
          const named = NAMED_ENTITIES.get(input.slice(i + 1, j).toLowerCase());
          if (named !== undefined) {
            flushText(i);
            chunks.push(named);
            i = j + 1;
            textStart = i;
            continue;
          }
        }
        i = j + 1;
        continue;
      }
      i = j > i + 1 ? j : i + 1;
      continue;
    }

    i++;
  }

  flushText(len);
  return normalizePlainText(chunks.join(''));
}

/** 供 repository.ts 在 email.purge 事务提交后回收磁盘物理文件：只返回已从状态移除且在 after 中零引用的邮件附件 ID。 */
export function orphanedEmailFileIds(before: MistState, after: MistState): string[] {
  const afterFileIds = new Set((after.files || []).map(f => f.id));
  const afterMessageIds = new Set((after.email?.messages || []).map(m => m.id));
  const candidateIds = new Set<string>();
  for (const m of before.email?.messages || []) {
    if (afterMessageIds.has(m.id)) continue;
    for (const att of m.attachments || []) {
      if (att.fileId && !afterFileIds.has(att.fileId)) candidateIds.add(att.fileId);
    }
  }
  if (!candidateIds.size) return [];
  const beforeFileIds = new Set((before.files || []).map(f => f.id));
  for (const id of [...candidateIds]) if (!beforeFileIds.has(id)) candidateIds.delete(id);
  if (!candidateIds.size) return [];
  const stillReferenced = new Set<string>();
  const walk = (value: unknown): void => {
    if (typeof value === 'string') { if (candidateIds.has(value)) stillReferenced.add(value); }
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') Object.values(value).forEach(walk);
  };
  walk({ ...after, files: [] });
  return [...candidateIds].filter(id => !stillReferenced.has(id));
}

/** 返回与 orphanedEmailFileIds 对应的 MistStoredFile 列表，便于 repository.ts 直接调用 files.remove。 */
export function orphanedEmailFiles(before: MistState, after: MistState): MistStoredFile[] {
  const ids = new Set(orphanedEmailFileIds(before, after));
  if (!ids.size) return [];
  return (before.files || []).filter(file => ids.has(file.id)) as MistStoredFile[];
}

type Policy = { allowedHosts: string[]; allowPublicHosts: boolean; insecureTlsHosts: string[]; allowedRecipientDomains: string[] };
export function mailPolicy(env: NodeJS.ProcessEnv = process.env): Policy {
  return { allowedHosts: list(env.MIST_MAIL_ALLOWED_HOSTS), allowPublicHosts: env.MIST_MAIL_ALLOW_PUBLIC_HOSTS === '1', insecureTlsHosts: list(env.MIST_MAIL_INSECURE_TLS_HOSTS), allowedRecipientDomains: list(env.MIST_MAIL_ALLOWED_RECIPIENT_DOMAINS) };
}

/** 选择实际同步的远端文件夹：收件箱、已发送（特殊用途标记或常见名称）、归档；垃圾箱/垃圾邮件不同步。 */
export function pickMailFolders(folders: MailFolderInfo[]): Array<{ remote: string; folder: EmailMessageFolder }> {
  const has = (f: MailFolderInfo, flag: string) => f.attribs.some(item => item.toLowerCase() === flag.toLowerCase());
  const leaf = (f: MailFolderInfo) => f.path.split(/[/.]/).pop()!.toLowerCase();
  const inbox = folders.find(f => f.path.toUpperCase() === 'INBOX');
  const sent = folders.find(f => has(f, '\\Sent')) || folders.find(f => ['sent', 'sent messages', 'sent items', '已发送'].includes(leaf(f)));
  const archive = folders.find(f => has(f, '\\Archive')) || folders.find(f => ['archive', 'archives', '归档', '已归档'].includes(leaf(f)));
  return [...(inbox ? [{ remote: inbox.path, folder: 'inbox' as const }] : []), ...(sent ? [{ remote: sent.path, folder: 'sent' as const }] : []), ...(archive && archive !== sent ? [{ remote: archive.path, folder: 'archive' as const }] : [])];
}
function isInternalIpv4(ip: string): boolean {
  if (isIP(ip) !== 4) return true;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = parts;
  return (
    a === 0
    || a === 10
    || a === 127
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 0 && c === 0)
    || (a === 192 && b === 0 && c === 2)
    || (a === 192 && b === 88 && c === 99)
    || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113)
    || a >= 224
  );
}

function parseIpv6Groups(raw: string): number[] | null {
  let addr = raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx >= 0) addr = addr.slice(0, zoneIdx);
  if (!addr) return null;

  // 尾部内嵌 IPv4（如 ::ffff:127.0.0.1、0:0:0:0:0:ffff:10.0.0.1、::ffff:0:127.0.0.1、64:ff9b::10.0.0.1）
  const lastColon = addr.lastIndexOf(':');
  if (lastColon >= 0 && addr.slice(lastColon + 1).includes('.')) {
    const ipv4 = addr.slice(lastColon + 1);
    if (isIP(ipv4) !== 4) return null;
    const parts = ipv4.split('.').map(Number);
    const hi = ((parts[0] << 8) | parts[1]).toString(16);
    const lo = ((parts[2] << 8) | parts[3]).toString(16);
    addr = `${addr.slice(0, lastColon)}:${hi}:${lo}`;
  }

  if (isIP(addr) !== 6) return null;
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null;
  const full = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (full.length !== 8) return null;
  const groups: number[] = [];
  for (const part of full) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(parseInt(part, 16));
  }
  return groups;
}

function isInternalIpv6(raw: string): boolean {
  const g = parseIpv6Groups(raw);
  if (!g) return true;
  // ::/128 (unspecified) & ::1/128 (loopback)
  if (g.slice(0, 7).every(v => v === 0) && (g[7] === 0 || g[7] === 1)) return true;
  // IPv4-mapped (::ffff:0:0/96), deprecated IPv4-compatible (::/96), RFC 6052 Well-Known NAT64 (64:ff9b::/96)
  const isV4Mapped = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff;
  const isV4Compat = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  const isWellKnownNat64 = g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  if (isV4Mapped || isV4Compat || isWellKnownNat64) {
    const ipv4 = `${(g[6] >> 8) & 0xff}.${g[6] & 0xff}.${(g[7] >> 8) & 0xff}.${g[7] & 0xff}`;
    return isInternalIpv4(ipv4);
  }
  // SIIT IPv4-translated (::ffff:0:0:0/96, non-globally-reachable)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) return true;
  // RFC 8215 Local-Use NAT64 (64:ff9b:1::/48)
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) return true;
  // 6to4 (2002::/16, deprecated tunnel encapsulation)
  if (g[0] === 0x2002) return true;
  // Teredo (2001::/32)
  if (g[0] === 0x2001 && g[1] === 0x0000) return true;
  // Discard-Only (100::/64)
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
  // Documentation (2001:db8::/32)
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
  // Benchmarking (2001:2::/48) & ORCHID / ORCHIDv2 (2001:10::/28, 2001:20::/28)
  if (g[0] === 0x2001 && ((g[1] === 0x0002 && g[2] === 0) || (g[1] & 0xfff0) === 0x0010 || (g[1] & 0xfff0) === 0x0020)) return true;
  // ULA (fc00::/7), Link-local (fe80::/10), deprecated Site-local (fec0::/10), Multicast (ff00::/8)
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  if ((g[0] & 0xffc0) === 0xfe80) return true;
  if ((g[0] & 0xffc0) === 0xfec0) return true;
  if ((g[0] & 0xff00) === 0xff00) return true;
  return false;
}

/** Loopback, private, link-local, CGNAT, unique-local, unspecified and tunnel/special ranges (IPv4 & canonical IPv6). */
export function isInternalAddress(address: string): boolean {
  let ip = String(address || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);
  if (!ip) return true;
  const kind = isIP(ip);
  if (kind === 4) return isInternalIpv4(ip);
  if (kind === 6) return isInternalIpv6(ip);
  return true;
}
const addresses = (value: AddressObject | AddressObject[] | undefined): EmailAddress[] => (Array.isArray(value) ? value : value ? [value] : []).flatMap(item => item.value).filter(item => item.address).map(item => ({ name: item.name || '', address: String(item.address).toLowerCase() }));
const problem = (code: string, message: string): EmailProblem => ({ code, message, at: new Date().toISOString() });
const domainOf = (address: string) => address.split('@').pop()!.toLowerCase();
/** 与草稿保存/指纹共用同一解析规则：逗号、分号（含全角）、空白均为分隔符。 */
const recipients = (value: string, label = '收件人') => emailAddresses(value || '', label);

const sameTransport = (a: EmailAccount['transport'], b: EmailAccount['transport']) =>
  !!a && !!b
  && a.imapHost === b.imapHost
  && a.imapPort === b.imapPort
  && a.imapSecure === b.imapSecure
  && a.smtpHost === b.smtpHost
  && a.smtpPort === b.smtpPort
  && a.smtpSecure === b.smtpSecure
  && a.username === b.username;

const sameAccountConfig = (a: EmailAccount, b: EmailAccount) =>
  a.address === b.address
  && (a.sourceGeneration ?? 1) === (b.sourceGeneration ?? 1)
  && sameTransport(a.transport, b.transport);

export class MistMailService {
  private readonly busy = new Map<string, Promise<unknown>>();
  private readonly receiving = new Map<string,{controller:AbortController;background:boolean}>();
  /**
   * Non-blocking single-process in-memory credential epoch & active-mutation guard to coordinate
   * bindCredential/disconnect with retry/deliverLocked without holding account lock across SMTP I/O.
   * Multi-replica deployments would require DB-backed credential versioning/locking.
   */
  private readonly accountCredentialEpoch = new Map<string, number>();
  private readonly activeCredentialChanges = new Map<string, number>();
  private readonly emergencyDisconnecting = new Set<string>();
  private credentialChangeSeq = 0;
  constructor(
    private readonly repository: MistRepository,
    private readonly credentials: MistMailCredentials,
    private readonly transport: MailTransport = imapSmtpTransport,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly now = () => new Date(),
    private readonly receiveOptions: { intervalMs?: number; leaseMs?: number; timeoutMs?: number; bindTimeoutMs?: number; verifyTimeoutMs?: number; sendTimeoutMs?: number; appendSentTimeoutMs?: number; maxSyncFiles?: number } = {},
    private readonly resolveHost: (host: string) => Promise<string[]> = async host => (await lookup(host, { all: true, verbatim: true })).map(row => row.address),
  ) {}

  private bgSyncBatch(): number {
    const raw = Number(this.env.MAIL_BG_SYNC_BATCH);
    if (Number.isInteger(raw) && raw >= 1) return Math.min(raw, MAIL_SYNC_BATCH);
    return MAIL_BG_SYNC_BATCH;
  }
  private outboundMaxAttachmentBytes(): number {
    const raw = Number(this.env.MAIL_OUTBOUND_MAX_ATTACHMENT_BYTES);
    if (Number.isFinite(raw) && raw >= 1024) return Math.min(raw, MIST_FILE_MAX_BYTES);
    return MAIL_OUTBOUND_MAX_ATTACHMENT_BYTES;
  }
  private async withDeadline<T>(ms: number, run: (signal: AbortSignal, track: (session: MailImapSession | undefined) => void) => Promise<T>): Promise<T> {
    const controller = new AbortController(), signal = controller.signal;
    let activeSession: MailImapSession | undefined;
    const closeActive = () => { void activeSession?.close(true).catch(() => undefined); };
    signal.addEventListener('abort', closeActive, { once: true });
    const timer = setTimeout(() => controller.abort(), ms);
    timer.unref?.();
    const track = (session: MailImapSession | undefined) => {
      activeSession = session;
      if (signal.aborted && session) void session.close(true).catch(() => undefined);
    };
    // 先触发 run(signal) 注册其自身的 abort 监听（如 smtpSession 精确附带 mailStage），再注册兜底超时。
    // 超时后留出短宽限窗口等待底层传输抛出带阶段的精确异常，防止连接/登录阶段超时被裸 ETIMEDOUT 吞没误判为 unknown。
    const runPromise = Promise.resolve().then(() => run(signal, track));
    let onAbort: (() => void) | undefined;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    const waitAbort = new Promise<never>((_resolve, reject) => {
      const rejectTimeout = () => reject(Object.assign(new Error('邮件服务器操作超时'), { code: 'ETIMEDOUT' }));
      onAbort = () => {
        fallbackTimer = setTimeout(rejectTimeout, 250);
        fallbackTimer.unref?.();
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return await Promise.race([runPromise, waitAbort]);
    } finally {
      clearTimeout(timer);
      if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
      signal.removeEventListener('abort', closeActive);
      if (onAbort) signal.removeEventListener('abort', onAbort);
      if (signal.aborted) closeActive();
    }
  }

  private policy() { return mailPolicy(this.env); }
  private exclusive<T>(key: string, label: string, run: () => Promise<T>): Promise<T> {
    if (this.busy.has(key)) fail('MAIL_BUSY', `${label}正在进行，请稍后查看结果`, 409);
    const task = Promise.resolve().then(run);
    const tracked = task.finally(() => {
      if (this.busy.get(key) === tracked) this.busy.delete(key);
    });
    this.busy.set(key, tracked);
    return tracked;
  }
  private credentialEpoch(key: string): number {
    return this.accountCredentialEpoch.get(key) ?? 0;
  }
  private bumpCredentialEpoch(key: string): void {
    const next = this.credentialEpoch(key) + 1;
    if (this.accountCredentialEpoch.has(key)) this.accountCredentialEpoch.delete(key);
    else if (this.accountCredentialEpoch.size >= 5_000) {
      const oldest = this.accountCredentialEpoch.keys().next().value;
      if (oldest !== undefined) this.accountCredentialEpoch.delete(oldest);
    }
    this.accountCredentialEpoch.set(key, next);
    this.credentialChangeSeq += 1;
  }
  private beginCredentialChange(key: string): void {
    this.activeCredentialChanges.set(key, (this.activeCredentialChanges.get(key) ?? 0) + 1);
    this.bumpCredentialEpoch(key);
  }
  private endCredentialChange(key: string): void {
    this.bumpCredentialEpoch(key);
    const left = (this.activeCredentialChanges.get(key) ?? 0) - 1;
    if (left > 0) this.activeCredentialChanges.set(key, left);
    else this.activeCredentialChanges.delete(key);
  }
  /** 只在本人/授权成员可见范围内找真实账号；共享邮箱管理操作（绑定凭据/断开）额外放行 emails:admin 维护共享账号元数据。 */
  private async account(prior: TokenPayload, workspaceId: string, accountId: string, options?: { allowAdminShared?: boolean }) {
    const snapshot = await this.repository.mailSnapshot(prior, workspaceId, options?.allowAdminShared ? { includeManagedSharedAccounts: true } : undefined);
    const account = snapshot.state.email.accounts.find(row => row.id === accountId);
    if (!account) fail('NOT_FOUND', '邮箱不存在或当前账号无权使用', 404);
    if (account!.example || !account!.transport) fail('PRECONDITION', '示例邮箱没有真实收发服务', 422);
    return { ...snapshot, account: account! };
  }
  /**
   * 唯一的“检查并钉住地址”入口：所有 IMAP / SMTP 连接都用这里返回的目标，不再按主机名重新解析（防 DNS 重绑定）。
   * - 所有主机（含运维白名单 MIST_MAIL_ALLOWED_HOSTS）均强制校验标准邮件端口 MAIL_PORTS，防止借白名单主机探测任意内网端口；
   * - 运维白名单 MIST_MAIL_ALLOWED_HOSTS 内的主机（如经 /etc/hosts 指向本机的自建邮件服务器）保持按名字连接；
   * - 其余主机：仅白名单为空或显式启用 MIST_MAIL_ALLOW_PUBLIC_HOSTS=1 时允许；
   *   解析出的全部地址须为公网地址，连接固定使用第一个已校验地址，TLS servername 保持原主机名以校验证书；
   * - 主机本身就是 IP 时直接使用该 IP。
   */
  private resolveHostBounded(name: string, signal?: AbortSignal): Promise<string[]> {
    if (signal?.aborted) {
      return Promise.reject(new MistApiError('MAIL_SYNC_STOPPED', '操作已取消或超时', 409));
    }
    return new Promise<string[]>((resolve, reject) => {
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        fn();
      };
      const onAbort = () => done(() => reject(new MistApiError('MAIL_SYNC_STOPPED', '操作已取消或超时', 409)));
      const timer = setTimeout(() => done(() => reject(Object.assign(new Error('DNS lookup timed out'), { code: 'ETIMEDOUT' }))), MAIL_DNS_TIMEOUT_MS);
      timer.unref?.();
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      this.resolveHost(name).then(
        addrs => done(() => resolve(addrs)),
        err => done(() => reject(err)),
      );
    });
  }
  private async checkHosts(account: EmailAccount, signal?: AbortSignal): Promise<MailConnectTarget> {
    const policy = this.policy(), t = account.transport!, pinned: Record<'imap' | 'smtp', { host: string; servername: string }> = {} as any;
    // 同一次检查内每个主机名只解析一次：收信与发信同名时钉住同一地址，不给第二次解析留出重绑定机会。
    const resolved = new Map<string, Promise<string[]>>(), resolve = (name: string) => { if (!resolved.has(name)) resolved.set(name, this.resolveHostBounded(name, signal)); return resolved.get(name)!; };
    for (const [kind, host, port, label] of [['imap', t.imapHost, t.imapPort, '收信'], ['smtp', t.smtpHost, t.smtpPort, '发信']] as const) {
      const trimmedHost = host.trim();
      const name = trimmedHost.toLowerCase();
      if (!MAIL_PORTS.has(port)) fail('MAIL_HOST_NOT_ALLOWED', `${label}服务器 ${host}:${port} 不在允许范围内`, 422);
      if (policy.allowedHosts.includes(name)) { pinned[kind] = { host: trimmedHost, servername: trimmedHost }; continue; }
      if (policy.allowedHosts.length && !policy.allowPublicHosts) fail('MAIL_HOST_NOT_ALLOWED', `${label}服务器 ${host}:${port} 不在允许范围内`, 422);
      const bare = name.replace(/^\[|\]$/g, '');
      let addresses: string[];
      if (isIP(bare)) {
        addresses = [bare];
      } else {
        try {
          addresses = await resolve(name);
        } catch (err) {
          if (err instanceof MistApiError) throw err;
          fail('MAIL_HOST_UNRESOLVED', `${label}服务器 ${host} 无法解析，请核对地址`, 422);
        }
      }
      if (!addresses.length || addresses.some(address => typeof address !== 'string' || !isIP(address) || isInternalAddress(address))) fail('MAIL_HOST_NOT_ALLOWED', `${label}服务器 ${host} 指向内部网络，不能使用`, 422);
      pinned[kind] = { host: addresses[0], servername: bare };
    }
    return { ...t, imapHost: pinned.imap.host, imapServername: pinned.imap.servername, smtpHost: pinned.smtp.host, smtpServername: pinned.smtp.servername };
  }
  private insecure(host: string) { return this.policy().insecureTlsHosts.includes(host.trim().toLowerCase()); }
  private async secret(workspaceId: string, account: EmailAccount): Promise<MistMailSecret> {
    if (account.removed) fail('PRECONDITION', '该邮箱已移除', 422);
    if (!account.credentialSet) fail('MAIL_CREDENTIAL_MISSING', '该邮箱尚未完成凭据绑定', 422);
    let loaded: MistMailSecret | null;
    try {
      loaded = await this.credentials.load(workspaceId, account.id);
    } catch (error) {
      if (error instanceof MailCredentialError) {
        if (PERMANENT_CREDENTIAL_CODES.has(error.code)) fail(error.code, error.message, 422);
        if (TRANSIENT_CREDENTIAL_CODES.has(error.code)) fail(error.code, error.message, 503);
        fail(error.code, error.message, 422);
      }
      throw error;
    }
    if (!loaded || loaded.username !== account.transport!.username) fail('MAIL_CREDENTIAL_MISSING', '服务器上没有该邮箱的有效凭据，请重新绑定', 422);
    return loaded;
  }
  /** 只接受 checkHosts 返回的已钉住目标；不提供按账号主机名直接连接的路径。 */
  private async imap(account: EmailAccount, target: MailConnectTarget, secret: MistMailSecret, signal?: AbortSignal) { return this.transport.imap(target, secret, this.insecure(account.transport!.imapHost), signal); }
  private smtpVerify(account: EmailAccount, target: MailConnectTarget, secret: MistMailSecret, signal?: AbortSignal) { return this.transport.smtpVerify(target, secret, this.insecure(account.transport!.smtpHost), signal); }
  private write(prior: TokenPayload, workspaceId: string, type: string, payload: Record<string, unknown>) { return this.repository.executeMail(prior, workspaceId, { type, payload }); }

  /** 绑定凭据：先真实登录收信与发信服务器，成功才写入服务端凭据目录；密码不回传、不落公司。 */
  async bindCredential(prior: TokenPayload, workspaceId: string, accountId: string, password: unknown) {
    if (typeof password !== 'string' || !password || password.length > 1024) fail('INVALID_INPUT', '请填写邮箱密码或授权码', 400);
    if (/[\u0000-\u001f\u007f]/.test(password as string)) fail('INVALID_INPUT', '邮箱密码或授权码不能包含换行或控制字符', 400);
    const key = `${workspaceId}:${accountId}`;
    return this.exclusive(key, '该邮箱的连接操作', async () => {
      const { actor, account } = await this.account(prior, workspaceId, accountId, { allowAdminShared: true });
      const canAdminShared = account.kind === 'shared' && hasScope(actor, 'emails:admin');
      if (account.ownerId !== actor.userId && !canAdminShared) fail('FORBIDDEN', '只有接入该邮箱的本人可以绑定凭据', 403);
      if (account.removed) fail('PRECONDITION', '该邮箱已移除', 422);
      const target = await this.checkHosts(account);
      const storeProblem = MistMailCredentials.productionProblem(this.env);
      if (storeProblem) fail('MAIL_CREDENTIAL_STORE_UNAVAILABLE', '服务器暂不能保存邮箱凭据，请联系平台管理员', 409);
      const secret = { username: account.transport!.username, password: password as string };
      let stage: 'imap' | 'smtp' = 'imap';
      try {
        await this.withDeadline(this.receiveOptions.bindTimeoutMs ?? MAIL_BIND_TIMEOUT_MS, async (signal, track) => {
          const connecting = this.imap(account, target, secret, signal);
          void connecting.then(s => { if (signal.aborted) void s.close(true).catch(() => undefined); }, () => undefined);
          const session = await connecting;
          track(session);
          try { await session.folders(); } finally { await session.close(signal.aborted).catch(() => undefined); track(undefined); }
          stage = 'smtp';
          await this.smtpVerify(account, target, secret, signal);
        });
      } catch (error) {
        const reason = describeMailError(error, stage);
        const latestSnapshot = await this.account(prior, workspaceId, accountId, { allowAdminShared: true }).catch(() => null);
        if (latestSnapshot) {
          const { actor: latestActor, account: latest } = latestSnapshot;
          const latestCanAdminShared = latest.kind === 'shared' && hasScope(latestActor, 'emails:admin');
          if ((latest.ownerId === latestActor.userId || latestCanAdminShared) && !latest.removed && sameAccountConfig(account, latest)) {
            await this.write(prior, workspaceId, 'email.server.account', { id: accountId, lastError: problem(reason.code, reason.message), ...(latest.credentialSet ? {} : { connection: 'error' }) });
          }
        }
        fail(reason.code, `${reason.message}；凭据未保存`, 422);
      }
      // 校验耗时较长，写入凭据前重新读取账号并复核归属、移除状态、地址/代际与传输配置。
      const { actor: freshActor, account: freshAccount } = await this.account(prior, workspaceId, accountId, { allowAdminShared: true });
      const freshCanAdminShared = freshAccount.kind === 'shared' && hasScope(freshActor, 'emails:admin');
      if (freshAccount.ownerId !== freshActor.userId && !freshCanAdminShared) fail('FORBIDDEN', '只有接入该邮箱的本人可以绑定凭据', 403);
      if (freshAccount.removed) fail('PRECONDITION', '该邮箱已移除', 422);
      if (!sameAccountConfig(account, freshAccount)) fail('CONFLICT', '邮箱服务器设置已变更，请重新绑定凭据', 409);
      this.beginCredentialChange(key);
      try {
        try { await this.credentials.save(workspaceId, accountId, secret); }
        catch (error: any) { if (error?.code === 'MAIL_CREDENTIAL_STORE_UNAVAILABLE') fail('MAIL_CREDENTIAL_STORE_UNAVAILABLE', '服务器暂不能保存邮箱凭据，请联系平台管理员', 409); throw error; }
        try {
          return await this.write(prior, workspaceId, 'email.server.account', { id: accountId, credentialSet: true, connection: 'connected', lastError: null });
        } catch (error) {
          if (!freshAccount.credentialSet) {
            await this.credentials.remove(workspaceId, accountId).catch((cleanupError: unknown) => {
              logger.warn('[mist/mail] failed to clean up orphaned credential', { workspaceId, accountId, code: (cleanupError as any)?.code });
            });
          }
          throw error;
        }
      } finally {
        this.endCredentialChange(key);
      }
    });
  }
  async disconnect(prior: TokenPayload, workspaceId: string, accountId: string) {
    const key = `${workspaceId}:${accountId}`;
    // 获取账号独占锁前先鉴权并中止在途同步，避免长耗时/卡死的 sync 锁死紧急断连。
    const { actor: preActor, account: preAccount } = await this.account(prior, workspaceId, accountId, { allowAdminShared: true });
    const preCanAdminShared = preAccount.kind === 'shared' && hasScope(preActor, 'emails:admin');
    if (preAccount.ownerId !== preActor.userId && !preCanAdminShared) fail('FORBIDDEN', '只有接入该邮箱的本人可以断开', 403);
    const activeReceive = this.receiving.get(key);
    const inFlight = this.busy.get(key);
    if (activeReceive) {
      await this.repository.invalidateMailReceiving(prior, workspaceId, accountId, this.now().getTime());
      activeReceive.controller.abort();
      if (inFlight) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            inFlight.catch(() => undefined),
            new Promise<void>(resolve => {
              timer = setTimeout(resolve, 5_000);
              (timer as { unref?: () => void }).unref?.();
            }),
          ]);
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      }
    }
    const performDisconnect = async () => {
      const { actor, account } = await this.account(prior, workspaceId, accountId, { allowAdminShared: true });
      const canAdminShared = account.kind === 'shared' && hasScope(actor, 'emails:admin');
      if (account.ownerId !== actor.userId && !canAdminShared) fail('FORBIDDEN', '只有接入该邮箱的本人可以断开', 403);
      this.beginCredentialChange(key);
      try {
        await this.repository.invalidateMailReceiving(prior, workspaceId, accountId, this.now().getTime());
        this.receiving.get(key)?.controller.abort();
        await this.credentials.remove(workspaceId, accountId);
        return await this.write(prior, workspaceId, 'email.server.account', { id: accountId, credentialSet: false, lastError: null });
      } finally {
        this.endCredentialChange(key);
      }
    };
    if (activeReceive && inFlight && this.busy.get(key) === inFlight && !this.activeCredentialChanges.has(key)) {
      if (this.emergencyDisconnecting.has(key)) fail('MAIL_BUSY', '该邮箱的连接操作正在进行，请稍后查看结果', 409);
      this.emergencyDisconnecting.add(key);
      try {
        return await performDisconnect();
      } finally {
        this.emergencyDisconnecting.delete(key);
      }
    }
    return this.exclusive(key, '该邮箱的连接操作', performDisconnect);
  }

  /** Internal protocol access; callers must hold and revalidate a current account I/O lease. */
  async openStateSession(prior:MailSyncActor,workspaceId:string,accountId:string,signal?:AbortSignal) {
    await this.repository.assertMailSync(prior,workspaceId);
    const snapshot=await this.account(prior,workspaceId,accountId);
    let target:MailConnectTarget;
    try{target=await this.checkHosts(snapshot.account,signal);}
    catch(error){if(signal?.aborted)throw Object.assign(new Error('IMAP connection timed out'),{code:'ETIMEDOUT'});throw error;}
    const secret=await this.secret(workspaceId,snapshot.account);
    const session=await this.imap(snapshot.account,target,secret,signal);
    if(signal?.aborted){await session.close(true).catch(()=>undefined);throw Object.assign(new Error('IMAP connection timed out'),{code:'ETIMEDOUT'});}
    return {...snapshot,session};
  }
  async receivingViews(prior:TokenPayload,workspaceId:string) {return this.repository.mailReceivingViews(prior,workspaceId,this.now().getTime());}
  async setReceiving(prior:TokenPayload,workspaceId:string,accountId:string,input:Record<string,unknown>) {
    const result=await this.repository.setMailReceiving(prior,workspaceId,accountId,input,this.now().getTime());
    if(input.enabled===false){const run=this.receiving.get(`${workspaceId}:${accountId}`);if(run?.background)run.controller.abort();}
    return result;
  }
  /** A durable account lease serializes UI and server receive; background work imports INBOX only. */
  async sync(prior: TokenPayload, workspaceId: string, accountId: string, options:{background?:boolean;job?:ReceivingJob;signal?:AbortSignal}={}) {
    const background=options.background===true,key=`${workspaceId}:${accountId}`;
    return this.exclusive(key,'该邮箱的同步',async()=>{
      const op=await this.repository.claimMailSync(prior,workspaceId,accountId,background,options.job,this.receiveOptions.leaseMs??RECEIVE_LEASE_MS,this.now().getTime());
      const lease=op.mailSyncLease!,controller=new AbortController(),signal=controller.signal;
      let timedOut=false,authorityError:unknown,outcome:{ok:boolean;pending?:number;stateCursor?:number;error?:{code:string;message:string};block?:boolean}={ok:false};
      const stopped=()=>new MistApiError(timedOut?'MAIL_SYNC_TIMEOUT':'MAIL_SYNC_STOPPED',timedOut?'收件超时，将稍后重试':'收件操作已停止',409);
      const check=()=>{if(signal.aborted)throw authorityError??stopped();};
      const wait=<T>(promise:Promise<T>):Promise<T>=>new Promise((resolve,reject)=>{
        const abort=()=>reject(authorityError??stopped());promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
        if(signal.aborted){abort();return;}signal.addEventListener('abort',abort,{once:true});
      });
      const assertCurrent=async()=>{check();await this.repository.assertMailSync(op,workspaceId);check();};
      const parentAbort=()=>controller.abort();options.signal?.addEventListener('abort',parentAbort,{once:true});if(options.signal?.aborted)parentAbort();
      const timeout=setTimeout(()=>{timedOut=true;controller.abort();},this.receiveOptions.timeoutMs??90_000);timeout.unref?.();
      let checking=false;
      const heartbeat=setInterval(()=>{if(checking||signal.aborted)return;checking=true;void this.repository.assertMailSync(op,workspaceId).catch(error=>{authorityError=error;controller.abort();}).finally(()=>{checking=false;});},15_000);heartbeat.unref?.();
      this.receiving.set(key,{controller,background});
      const files:MistStoredFile[]=[],storage=this.repository.mailFiles();
      const cleanup=async(keep:Set<string>)=>{for(const file of files)if(!keep.has(file.id))await storage.remove(workspaceId,file).catch(()=>undefined);};
      let session:MailImapSession|undefined;
      let writeAttempted=false,committed=false;
      const close=()=>{void session?.close(true).catch(()=>undefined);};signal.addEventListener('abort',close,{once:true});
      try {
        const {account,state}=await this.account(op,workspaceId,accountId);const connectTarget=await wait(this.checkHosts(account,signal));const secret=await this.secret(workspaceId,account);
        const folders:EmailFolderSync[]=[],messages:EmailSyncedMessage[]=[];let observations:import('../../shared/mistMailState').MailStateObservation[]=[],stateCursor=lease.stateCursor||0;let lastError:EmailProblem|null=null,remaining=0;
        const openImap=async()=>{const connecting=this.imap(account,connectTarget,secret,signal);void connecting.then(value=>{if(signal.aborted)void value.close(true).catch(()=>undefined);},()=>undefined);return wait(connecting);};
        try{session=await openImap();}catch(error){check();const reason=describeMailError(error,'imap');lastError=problem(reason.code,reason.message);}
        if(session){
          let targets:Array<{remote:string;folder:EmailMessageFolder}>=[];
          try{const listed=await wait(session.folders());targets=pickMailFolders(listed).filter(t=>!background||t.folder==='inbox'||t.folder==='sent');
            const checked=await wait(observeMailState(session,state.email.messages.filter(m=>m.accountId===accountId&&(m.source||1)===(account.sourceGeneration||1)),stateFolders(listed),stateCursor,assertCurrent));observations=checked.observations.filter(o=>{const m=state.email.messages.find(m=>m.id===o.id);return m&&observationChanged(m,o);});stateCursor=checked.cursor;
            if(session.destroyed){await session.close(true).catch(()=>undefined);session=undefined;}
          }catch(error){check();if(session?.destroyed){await session.close(true).catch(()=>undefined);session=undefined;}const reason=describeMailError(error,'imap');lastError=problem(reason.code,reason.message);}
          const batchLimit=background?this.bgSyncBatch():MAIL_SYNC_BATCH;
          for(const target of targets){
            const known=account.folders?.find(f=>f.remote===target.remote),at=this.now().toISOString();
            try{
              if(!session||session.destroyed){if(session)await session.close(true).catch(()=>undefined);session=await openImap();}
              await assertCurrent();const box=await wait(session.open(target.remote));
              const uidValidityReset=Boolean(known&&known.uidValidity>0&&known.uidValidity!==box.uidValidity);
              const after=known&&known.uidValidity===box.uidValidity?known.lastUid:0;
              const effectiveLimit=uidValidityReset?Math.min(batchLimit,MAIL_UIDVALIDITY_RESET_BATCH):batchLimit;
              const uids=await wait(session.uidsAfter(after));
              const batch=uids.slice(0,effectiveLimit);
              let rows:MailFetched[];
              let sessionDestroyed=false;
              try{
                rows=await wait(session.fetch(batch));
                sessionDestroyed=Boolean(session.destroyed);
              }catch(fetchError:any){
                check();
                const fetchCode=fetchError?.code;
                const isDefiniteMissingSize=(err:any)=>err?.code==='MAIL_MESSAGE_SIZE_UNKNOWN'&&err?.missingSize===true;
                if(fetchCode==='MAIL_MESSAGE_SIZE_UNKNOWN'&&!isDefiniteMissingSize(fetchError)){
                  await session.close(true).catch(()=>undefined);session=undefined;
                  throw fetchError;
                }
                const canIsolateSingle=isDefiniteMissingSize(fetchError);
                if(fetchCode==='MAIL_MESSAGE_TOO_LARGE'&&batch.length===1){
                  await session.close(true).catch(()=>undefined);session=undefined;
                  rows=[{uid:batch[0],seen:false,starred:false,raw:Buffer.alloc(0),size:MAIL_FETCH_MAX_BYTES+1,omitted:'邮件原件超过 64MiB 上限，未下载正文与附件，请在原邮箱中查看',omittedReason:'oversized'}];
                } else {
                if((fetchCode!=='MAIL_MESSAGE_TOO_LARGE'&&!canIsolateSingle)||(batch.length<=1&&!canIsolateSingle))throw fetchError;
                // Multi-UID failure (lied RFC822.SIZE or confirmed missing RFC822.SIZE): isolate per UID so healthy mail advances past poison items.
                if(fetchCode==='MAIL_MESSAGE_TOO_LARGE'){
                  await session.close(true).catch(()=>undefined);session=undefined;
                }
                rows=[];let totalRawBytes=0;
                for(const uid of batch){
                  if(rows.length>0&&totalRawBytes>=MAIL_FETCH_BATCH_BYTES)break;
                  await assertCurrent();
                  if(!session||session.destroyed){
                    if(session)await session.close(true).catch(()=>undefined);
                    session=await openImap();
                    const reopened=await wait(session.open(target.remote));
                    if(reopened.uidValidity!==box.uidValidity)break;
                  }
                  let single:MailFetched[];
                  try{
                    single=await wait(session.fetch([uid]));
                  }catch(singleError:any){
                    check();
                    if(singleError?.code==='MAIL_MESSAGE_TOO_LARGE'){
                      await session.close(true).catch(()=>undefined);session=undefined;
                      rows.push({uid,seen:false,starred:false,raw:Buffer.alloc(0),size:MAIL_FETCH_MAX_BYTES+1,omitted:'邮件原件超过 64MiB 上限，未下载正文与附件，请在原邮箱中查看',omittedReason:'oversized'});
                      continue;
                    }
                    if(isDefiniteMissingSize(singleError)){
                      rows.push({uid,seen:Boolean(singleError?.seen),starred:Boolean(singleError?.starred),raw:Buffer.alloc(0),size:0,omitted:'收信服务器未提供有效的邮件大小，未下载正文与附件，请在原邮箱中查看',omittedReason:'size_unknown'});
                      continue;
                    }
                    if(rows.length){
                      await session.close(true).catch(()=>undefined);session=undefined;
                      break;
                    }
                    if(singleError?.code==='MAIL_MESSAGE_SIZE_UNKNOWN'){
                      await session.close(true).catch(()=>undefined);session=undefined;
                    }
                    throw singleError;
                  }
                  const item=single[0];
                  if(!item)continue;
                  if(item.omitted){
                    if(session.destroyed||!item.omittedReason||item.omittedReason==='oversized'){
                      await session.close(true).catch(()=>undefined);session=undefined;
                    }
                    rows.push(item);
                    continue;
                  }
                  if(totalRawBytes+item.raw.length>MAIL_FETCH_BATCH_BYTES&&rows.length>0)break;
                  totalRawBytes+=item.raw.length;
                  rows.push(item);
                }
                }
              }
              if(sessionDestroyed&&session){await session.close(true).catch(()=>undefined);session=undefined;}
              remaining+=Math.max(0,uids.length-rows.length);await assertCurrent();let lastUid=after;
              for(let i=0;i<rows.length;i++){
                const row=rows[i];
                check();
                try{messages.push(await this.parse(workspaceId,row,target,box.uidValidity,files));}
                finally{(rows as (typeof row|undefined)[])[i]=undefined;}
                check();
                lastUid=Math.max(lastUid,row.uid);
              }
              folders.push({remote:target.remote,folder:target.folder,uidValidity:box.uidValidity,lastUid,lastSyncAt:at});
            }catch(error){check();if(session?.destroyed){await session.close(true).catch(()=>undefined);session=undefined;}const reason=describeMailError(error,'imap');folders.push({remote:target.remote,folder:target.folder,uidValidity:known?.uidValidity||0,lastUid:known?.lastUid||0,lastSyncAt:known?.lastSyncAt||null,error:reason.message});}
          }
          if(!targets.length&&!lastError)lastError=problem('MAIL_NO_FOLDERS','收信服务器没有可同步的收件箱');
        }
        await assertCurrent();const failedFolders=folders.filter(f=>f.error).map(f=>f.remote);
        const significant=observations.length>0||messages.length>0||files.length>0||account.connection==='syncing'||!!account.syncStartedAt||JSON.stringify([account.lastError?.code,account.lastError?.message])!==JSON.stringify([lastError?.code,lastError?.message])||folders.some(f=>{const old=account.folders?.find(k=>k.remote===f.remote);return !old||old.uidValidity!==f.uidValidity||old.lastUid!==f.lastUid||old.error!==f.error;});
        const blocked=['MAIL_AUTH_FAILED','MAIL_CREDENTIAL_MISSING'].includes(lastError?.code||'');
        outcome={ok:!lastError&&!failedFolders.length,stateCursor,pending:remaining,...(lastError||failedFolders.length?{error:{code:lastError?.code||'MAIL_FOLDER_FAILED',message:blocked?'邮箱授权已失效，请重新绑定并开启自动收件':'暂时无法收信，将自动重试'}}:{}),block:blocked};
        if(background&&!significant)return {workspace:undefined,receipt:undefined,sync:{added:0,merged:0,skipped:0,remaining,failedFolders,error:lastError?.message||null,errorCode:lastError?.code||null,background:true}};
        writeAttempted=true;
        const result=await this.write(op,workspaceId,'email.server.sync',{accountId,source:account.sourceGeneration||1,at:this.now().toISOString(),folders,messages,files,lastError,observations});
        committed=true;
        await cleanup(new Set(((result.receipt as any)?.result?.fileIds||[]) as string[]));
        return {...result,sync:{...(result.receipt as any)?.result,remaining,failedFolders,error:lastError?.message||null,errorCode:lastError?.code||null,background}};
      }catch(error){
        const code=String((error as any)?.code||'MAIL_RECEIVE_FAILED');
        const definiteRejection=error instanceof MistApiError&&[400,401,403,404,409,422].includes(error.status);
        if(!committed&&(!writeAttempted||definiteRejection)){
          await cleanup(new Set());
        }else if(!committed&&files.length>0){
          logger.warn('[mist/mail] preserving uploaded attachments after ambiguous sync write error',{workspaceId,accountId,fileCount:files.length,code});
        }
        const transientCredentialOrIo=TRANSIENT_CREDENTIAL_CODES.has(code);
        const external=PERMANENT_CREDENTIAL_CODES.has(code);
        const auth=!transientCredentialOrIo&&[401,403,404].includes((error as any)?.status);
        outcome={ok:false,error:{code:/^[A-Z_0-9]+$/.test(code)?code:'MAIL_RECEIVE_FAILED',message:external?'邮箱授权已失效，请重新绑定并开启自动收件':auth?'接入人授权已失效，请本人重新开启自动收件':'暂时无法收信，将自动重试'},block:external||background&&auth};throw error;
      }finally{
        clearTimeout(timeout);clearInterval(heartbeat);options.signal?.removeEventListener('abort',parentAbort);signal.removeEventListener('abort',close);this.receiving.delete(key);
        await session?.close(signal.aborted).catch(()=>undefined);
        await this.repository.finishMailSync(lease,outcome,this.receiveOptions.intervalMs??RECEIVE_INTERVAL_MS,this.now().getTime()).catch((err:unknown)=>{logger.warn('[mist/mail] finishMailSync failed',{workspaceId:lease.workspaceId,accountId:lease.accountId,code:(err as any)?.code});});
      }
    });
  }
  private async parse(workspaceId: string, row: MailFetched, target: { remote: string; folder: EmailMessageFolder }, uidValidity: number, files: MistStoredFile[]): Promise<EmailSyncedMessage> {
    if (row.omitted) {
      const reason = row.omittedReason ?? 'oversized';
      const subject =
        reason === 'size_unknown'
          ? '（邮件大小未知，未下载）'
          : reason === 'empty_body'
            ? '（邮件内容为空，未下载）'
            : '（邮件原件超过 64MiB，未下载）';
      const attachmentName =
        reason === 'size_unknown'
          ? '大小未知未下载'
          : reason === 'empty_body'
            ? '正文为空未下载'
            : '原件超大未下载';
      const attachmentSize =
        reason === 'oversized' ? (row.size || MAIL_FETCH_MAX_BYTES) : Math.max(0, row.size || 0);
      return {
        remote: { folder: target.remote, uid: row.uid, uidValidity }, folder: target.folder, read: row.seen, starred: !!row.starred,
        messageId: '', inReplyTo: '', references: [], from: { name: '', address: '' }, to: [], cc: [],
        subject, body: row.omitted, at: this.now().toISOString(),
        attachments: [{ id: randomUUID(), name: attachmentName, size: attachmentSize, contentType: 'message/rfc822', omitted: row.omitted }],
      };
    }
    let mail: ParsedMail | undefined;
    try {
      mail = await simpleParser(row.raw, {
        skipHtmlToText: true,
        skipTextToHtml: true,
        skipTextLinks: true,
        skipImageLinks: true,
        maxHtmlLengthToParse: MAIL_HTML_MAX_CHARS,
      });
    } catch { mail = undefined; }
    const base = { remote: { folder: target.remote, uid: row.uid, uidValidity }, folder: target.folder, read: row.seen, starred: !!row.starred, hash: rawMailHash(row.raw) };
    if (!mail) return { ...base, messageId: '', inReplyTo: '', references: [], from: { name: '', address: '' }, to: [], cc: [], subject: '（邮件无法解析）', body: '这封邮件的内容无法解析，请在原邮箱中查看。', at: this.now().toISOString(), attachments: [] };
    const attachments: EmailSyncedMessage['attachments'] = [];
    const maxSyncFiles = this.receiveOptions.maxSyncFiles ?? MAIL_SYNC_MAX_FILES;
    const rawAttachments = (mail.attachments || []).filter(item => !!item.content?.length);
    const hasOverflow = rawAttachments.length > MAIL_MESSAGE_MAX_ATTACHMENTS;
    const processCount = hasOverflow ? MAIL_MESSAGE_MAX_ATTACHMENTS - 1 : rawAttachments.length;
    for (let i = 0; i < processCount; i++) {
      const item = rawAttachments[i];
      const name = sanitizeMailAttachmentName(item.filename), actualSize = item.content.length;
      const rawContentType = typeof item.contentType === 'string' ? item.contentType.trim() : '';
      const contentType = rawContentType.length <= 160 && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(rawContentType) ? rawContentType : 'application/octet-stream';
      if (actualSize > MIST_FILE_MAX_BYTES) {
        attachments.push({ id: randomUUID(), name, size: actualSize, contentType, omitted: '超过 50MiB，未保存，请在原邮箱中查看' });
        continue;
      }
      if (files.length >= maxSyncFiles) {
        attachments.push({ id: randomUUID(), name, size: actualSize, contentType, omitted: '单批附件数量达到上限，未保存，请在原邮箱中查看' });
        continue;
      }
      try {
        const stored = await this.repository.mailFiles().write(workspaceId, { bytes: item.content, name, mimeType: contentType }, this.now().toISOString(), { previews: false });
        files.push(stored);
        attachments.push({ id: randomUUID(), name: stored.name, size: stored.size, contentType: stored.mimeType, fileId: stored.id });
      } catch (error: unknown) {
        logger.warn('[mist/mail] attachment save failed', { workspaceId, code: (error as any)?.code });
        attachments.push({ id: randomUUID(), name, size: actualSize, contentType, omitted: '附件保存失败，请在原邮箱中查看' });
      }
    }
    if (hasOverflow) {
      const overflow = rawAttachments.slice(processCount);
      const overflowSize = overflow.reduce((sum, item) => sum + item.content.length, 0);
      attachments.push({
        id: randomUUID(),
        name: `其余 ${overflow.length} 个附件`,
        size: overflowSize,
        contentType: 'application/octet-stream',
        omitted: `单封邮件超过 ${MAIL_MESSAGE_MAX_ATTACHMENTS} 个附件上限，未保存，请在原邮箱中查看`,
      });
    }
    const references = Array.isArray(mail.references) ? mail.references : mail.references ? [mail.references] : [];
    const rawText = typeof mail.text === 'string' ? mail.text : '';
    const body = (rawText.trim() ? rawText.slice(0, BODY_LIMIT).replace(/\u00a0/g, ' ') : typeof mail.html === 'string' ? htmlToPlainText(mail.html) : '').slice(0, BODY_LIMIT);
    const mailDate = mail.date instanceof Date && Number.isFinite(mail.date.getTime()) ? mail.date : this.now();
    const cleanSubject = typeof mail.subject === 'string'
      ? mail.subject.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 300)
      : '';
    return { ...base, messageId: mail.messageId || '', inReplyTo: mail.inReplyTo || '', references, from: addresses(mail.from)[0] || { name: '', address: '' }, to: addresses(mail.to), cc: addresses(mail.cc), subject: cleanSubject || '（无主题）', body, at: mailDate.toISOString(), attachments };
  }

  private checkRecipients(send: Pick<EmailSend, 'to' | 'cc' | 'bcc'>) {
    // 在登记发送意图之前按共享规则拆分 To/CC/BCC，每个地址都按小写域名检查；未配置白名单时不限制。
    const allowed = this.policy().allowedRecipientDomains, all = [...recipients(send.to, '收件人'), ...recipients(send.cc, '抄送'), ...recipients(send.bcc, '密送')].map(item => item.toLowerCase());
    if (!all.length) fail('VALIDATION', '请填写收件人', 422);
    if (allowed.length) for (const address of all) if (!allowed.includes(domainOf(address))) fail('MAIL_RECIPIENT_NOT_ALLOWED', `收件人 ${address} 不在允许投递的域名内`, 422);
  }
  /** 发送：先持久化"发送中"记录（同一 requestKey 只登记一次），再投递；结果按 accepted / failed / unknown 写回。 */
  async send(prior: TokenPayload, workspaceId: string, body: { requestKey?: unknown; draftId?: unknown; input?: unknown; forwardOfId?: unknown }) {
    const input = (body.input && typeof body.input === 'object' ? body.input : {}) as EmailDraftInput;
    const { account } = await this.account(prior, workspaceId, String(input.accountId || ''));
    await this.checkHosts(account); this.checkRecipients({ to: String(input.to || ''), cc: String(input.cc || ''), bcc: String(input.bcc || '') });
    const begun = await this.write(prior, workspaceId, 'email.server.send.begin', { mode: 'new', requestKey: body.requestKey, ...(body.draftId ? { draftId: String(body.draftId) } : {}), input, ...(body.forwardOfId ? { forwardOfId: String(body.forwardOfId) } : {}), messageId: `<${randomUUID()}@${domainOf(account.address)}>` });
    const started = (begun.receipt as any).result as { id: string; status: string; existing: boolean; recovered?: boolean; recoveredFor?: string };
    // 同一意图重放或同草稿/同内容的未决发送：返回原记录，不再投递；recoveredFor 表示服务端已把本次 requestKey 登记为原记录的别名。
    if (started.existing) return { ...begun, send: { id: started.id, status: started.status, replayed: true, ...(started.recovered ? { recovered: true } : {}), ...(started.recoveredFor ? { recoveredFor: started.recoveredFor } : {}) } };
    return this.deliver(prior, workspaceId, started.id);
  }
  async retry(prior: TokenPayload, workspaceId: string, sendId: string, confirmUnknown: unknown) {
    return this.exclusive(`send:${workspaceId}:${sendId}`, '该邮件的发送', async () => {
      const preSnapshotSeq = this.credentialChangeSeq;
      const snapshot = await this.repository.mailSnapshot(prior, workspaceId, { forSendDeliveryId: sendId }), record = snapshot.state.email.sends.find(row => row.id === sendId);
      if (!record) fail('NOT_FOUND', '发送记录不存在', 404);
      const account = snapshot.state.email.accounts.find(row => row.id === record.accountId);
      if (!account || account.removed || account.example || !account.transport) fail('PRECONDITION', '发信邮箱不可用，请核对邮箱设置', 422);
      const accountKey = `${workspaceId}:${account.id}`;
      const credentialEpoch = this.credentialEpoch(accountKey);
      if (this.activeCredentialChanges.has(accountKey) || this.credentialChangeSeq !== preSnapshotSeq) {
        fail('MAIL_BUSY', '该邮箱的凭据正在变更，请稍后重试', 409);
      }
      const target = await this.checkHosts(account); this.checkRecipients(record); const secret = await this.secret(workspaceId, account);
      if (this.activeCredentialChanges.has(accountKey) || this.credentialEpoch(accountKey) !== credentialEpoch) {
        fail('MAIL_BUSY', '该邮箱的凭据正在变更，请稍后重试', 409);
      }
      await this.write(prior, workspaceId, 'email.server.send.begin', { mode: 'retry', id: sendId, confirmUnknown: confirmUnknown === true });
      const transport = account.transport;
      return this.deliverLocked(prior, workspaceId, sendId, {
        accountId: account.id,
        sourceGeneration: account.sourceGeneration ?? 1,
        credentialEpoch,
        imapHost: transport.imapHost,
        imapPort: transport.imapPort,
        imapSecure: transport.imapSecure,
        smtpHost: transport.smtpHost,
        smtpPort: transport.smtpPort,
        smtpSecure: transport.smtpSecure,
        username: transport.username,
        target,
        secret,
      });
    });
  }
  private async deliver(prior: TokenPayload, workspaceId: string, sendId: string) {
    return this.exclusive(`send:${workspaceId}:${sendId}`, '该邮件的发送', () => this.deliverLocked(prior, workspaceId, sendId));
  }
  private async deliverLocked(
    prior: TokenPayload,
    workspaceId: string,
    sendId: string,
    preloaded?: {
      accountId: string;
      sourceGeneration: number;
      credentialEpoch: number;
      imapHost: string;
      imapPort: number;
      imapSecure: boolean;
      smtpHost: string;
      smtpPort: number;
      smtpSecure: boolean;
      username: string;
      target: MailConnectTarget;
      secret: MistMailSecret;
    },
  ) {
      const preSnapshotSeq = preloaded ? undefined : this.credentialChangeSeq;
      const { state } = await this.repository.mailSnapshot(prior, workspaceId, { forSendDeliveryId: sendId });
      const record = state.email.sends.find(row => row.id === sendId);
      if (!record) fail('NOT_FOUND', '发送记录不存在', 404);
      const account = state.email.accounts.find(row => row.id === record.accountId);
      const accountKey = `${workspaceId}:${record.accountId}`;
      const finish = (outcome: string, code: string, message: string, response = '', accepted: string[] = [], rejected: Array<{ address: string; reply: string }> = []) => this.write(prior, workspaceId, 'email.server.send.finish', { id: sendId, outcome, code, message, response, accepted, rejected });
      let raw: Buffer, secret: MistMailSecret, target: MailConnectTarget, resolvedAccount: EmailAccount & { transport: NonNullable<EmailAccount['transport']> };
      let usedEpoch = 0;
      try {
        if (!account || account.removed || account.example || !account.transport) fail('PRECONDITION', '发信邮箱不可用，未发送', 422);
        if (this.activeCredentialChanges.has(accountKey)) fail('MAIL_BUSY', '该邮箱的凭据正在变更，未发送，请稍后重试', 409);
        resolvedAccount = account as EmailAccount & { transport: NonNullable<EmailAccount['transport']> };
        const t = resolvedAccount.transport;
        const currentEpoch = this.credentialEpoch(accountKey);
        if (!preloaded && this.credentialChangeSeq !== preSnapshotSeq) {
          fail('MAIL_CREDENTIAL_CHANGED', '邮箱凭据已变更，未发送，请重新核对后重试', 409);
        }
        const canReuse = !!preloaded
          && preloaded.credentialEpoch === currentEpoch
          && resolvedAccount.credentialSet === true
          && preloaded.accountId === resolvedAccount.id
          && preloaded.sourceGeneration === (resolvedAccount.sourceGeneration ?? 1)
          && preloaded.imapHost === t.imapHost
          && preloaded.imapPort === t.imapPort
          && preloaded.imapSecure === t.imapSecure
          && preloaded.smtpHost === t.smtpHost
          && preloaded.smtpPort === t.smtpPort
          && preloaded.smtpSecure === t.smtpSecure
          && preloaded.username === t.username;
        usedEpoch = currentEpoch;
        // 投递前在本次连接处重新检查并钉住地址；retry 已在同一锁内校验且凭据代际/账号状态/全部传输配置未变时直接复用。
        target = canReuse ? preloaded.target : await this.checkHosts(resolvedAccount);
        secret = canReuse ? preloaded.secret : await this.secret(workspaceId, resolvedAccount);
        raw = await this.compose(prior, workspaceId, state, record, resolvedAccount);
        if (this.activeCredentialChanges.has(accountKey) || this.credentialEpoch(accountKey) !== usedEpoch) {
          fail('MAIL_CREDENTIAL_CHANGED', '邮箱凭据已变更，未发送，请重新核对后重试', 409);
        }
      } catch (error: any) {
        const safe = error instanceof MistApiError;
        if (!safe) {
          logger.error('[mist/mail] deliver prepare failed', {
            workspaceId,
            sendId,
            code: typeof error?.code === 'string' || typeof error?.code === 'number' ? String(error.code) : undefined,
            errorName: error instanceof Error ? error.name : typeof error,
          });
        }
        const safeCode = safe ? error.code : 'MAIL_PREPARE_FAILED';
        const safeMessage = safe ? error.message : '邮件准备失败，未发送，请稍后重试';
        const result = await finish('failed', safeCode, safeMessage);
        return { ...result, send: { id: sendId, status: 'failed', message: safeMessage } };
      }
      // 只投递给本次待投递的收件人（新发送为全部；重发时只含之前未被接收的收件人）。
      const envelope = emailSendRecipients(record).filter(row => row.status === 'pending').map(row => row.address);
      if (!envelope.length) { const result = await finish('failed', 'MAIL_NO_PENDING_RECIPIENTS', '没有需要投递的收件人'); return { ...result, send: { id: sendId, status: (result.receipt as any)?.result?.status || 'failed', message: '没有需要投递的收件人' } }; }
      let outcome: 'accepted' | 'failed' | 'unknown', code = 'SMTP_ACCEPTED', message = '发信服务器已接收', response = '';
      let accepted: string[] = [], rejected: Array<{ address: string; reply: string }> = [];
      try {
        const info = await this.withDeadline(this.receiveOptions.sendTimeoutMs ?? MAIL_SEND_TIMEOUT_MS, signal =>
          this.transport.smtpSend(target, secret, this.insecure(resolvedAccount.transport.smtpHost), { from: record.from, to: envelope }, raw, signal),
        );
        outcome = 'accepted'; response = cleanReply(info.response); accepted = info.accepted.map(item => item.toLowerCase());
        rejected = info.rejectedReplies?.length ? info.rejectedReplies : info.rejected.map(address => ({ address: address.toLowerCase(), reply: '' }));
        if (rejected.length) { code = 'SMTP_PARTIAL'; message = `发信服务器只接收了部分收件人；被拒：${rejected.map(item => item.address).join('、')}`; }
      } catch (error: any) {
        outcome = classifySmtpError(error); const reason = describeMailError(error, 'smtp');
        code = outcome === 'failed' ? reason.code : 'SEND_RESULT_UNCERTAIN';
        message = outcome === 'failed' ? `${reason.message}，邮件未发出` : '与发信服务器的连接在投递过程中中断，无法确认对方是否收到；请先核对，勿直接重发';
        response = cleanReply(error?.response || (error?.responseCode ? error?.message : '') || '');
        if (outcome === 'failed') rejected = smtpRejectedReplies(error);
      }
      // 写回失败时记录仍是"发送中"，超时后显示为"结果待核对"，不会被自动重发。
      const result = await finish(outcome, code, message, response, accepted, rejected), done = (result.receipt as any)?.result || {};
      // 远端"已发送"只在第一次有收件人被接收且凭据未变更时写入一次，重发被拒收件人不再重复写入。
      if (done.firstCopy && !this.activeCredentialChanges.has(accountKey) && this.credentialEpoch(accountKey) === usedEpoch) {
        await this.appendSent(resolvedAccount, target, secret, raw).catch((err: unknown) => { logger.warn('[mist/mail] appendSent failed', { workspaceId, sendId, code: (err as any)?.code }); });
      }
      return { ...result, send: { id: sendId, status: done.status || (outcome === 'accepted' ? 'sent' : outcome), message, recipients: done.recipients || [] } };
  }
  private replyReferences(state: MistState, parent: EmailMessage | undefined): string[] {
    if (!parent) return [];
    const chain: string[] = [];
    const visited = new Set<string>([parent.id]);
    const ancestors: EmailMessage[] = [];
    let current: EmailMessage | undefined = parent;
    while (current?.inReplyTo && ancestors.length < 20) {
      const prev = state.email.messages.find(row => row.accountId === parent.accountId && row.messageId === current!.inReplyTo && !visited.has(row.id));
      if (!prev) break;
      visited.add(prev.id);
      ancestors.unshift(prev);
      current = prev;
    }
    for (const row of [...ancestors, parent]) {
      for (const ref of row.references || []) if (ref && !chain.includes(ref)) chain.push(ref);
      if (row.inReplyTo && !chain.includes(row.inReplyTo)) chain.push(row.inReplyTo);
      if (row.messageId && !chain.includes(row.messageId)) chain.push(row.messageId);
    }
    return chain.slice(-20);
  }
  private async compose(prior: TokenPayload, workspaceId: string, state: MistState, record: EmailSend, account: EmailAccount) {
    if (record.fileIds.length > MAIL_OUTBOUND_MAX_ATTACHMENTS) fail('MAIL_ATTACHMENT_LIMIT', `外发邮件附件不能超过 ${MAIL_OUTBOUND_MAX_ATTACHMENTS} 个，邮件未发出`, 422);
    const maxBytes = this.outboundMaxAttachmentBytes();
    const storage = this.repository.mailFiles(), attachments = [];
    let totalBytes = 0;
    for (const fileId of record.fileIds) {
      const file = state.files.find(row => row.id === fileId);
      if (!file) fail('MAIL_ATTACHMENT_UNAVAILABLE', '附件不存在或当前账号无权使用，邮件未发出', 422);
      if (totalBytes + (file!.size || 0) > maxBytes) fail('MAIL_ATTACHMENT_LIMIT', `外发邮件附件总大小超过 ${Math.round(maxBytes / (1024 * 1024))}MiB 上限，邮件未发出`, 422);
      const content = await storage.read(workspaceId, file as MistStoredFile);
      totalBytes += content.length;
      if (totalBytes > maxBytes) fail('MAIL_ATTACHMENT_LIMIT', `外发邮件附件总大小超过 ${Math.round(maxBytes / (1024 * 1024))}MiB 上限，邮件未发出`, 422);
      attachments.push({ filename: sanitizeMailAttachmentName(file!.name), contentType: file!.mimeType, content });
    }
    const parent = record.replyToId ? state.email.messages.find(row => row.id === record.replyToId && row.accountId === record.accountId) : undefined;
    void prior;
    return composeMail({ from: { name: account.displayName, address: record.from }, to: recipients(record.to), cc: recipients(record.cc), subject: record.subject, text: record.body, messageId: record.messageId, date: new Date(record.createdAt), inReplyTo: parent?.messageId, references: this.replyReferences(state, parent), attachments });
  }
  /** 与常见邮件客户端一致：投递成功后把同一份原文写入远端"已发送"，便于之后核对与同步合并。 */
  private async appendSent(account: EmailAccount, target: MailConnectTarget, secret: MistMailSecret, raw: Buffer) {
    await this.withDeadline(this.receiveOptions.appendSentTimeoutMs ?? MAIL_APPEND_SENT_TIMEOUT_MS, async (signal, track) => {
      const connecting = this.imap(account, target, secret, signal);
      void connecting.then(s => { if (signal.aborted) void s.close(true).catch(() => undefined); }, () => undefined);
      const session = await connecting;
      track(session);
      try { const sent = pickMailFolders(await session.folders()).find(item => item.folder === 'sent'); if (sent) await session.append(sent.remote, raw); } finally { await session.close(signal.aborted).catch(() => undefined); track(undefined); }
    });
  }
  /** 核对结果不确定的发送：只在本邮箱自身的文件夹中按 Message-ID 查找，不读其他邮箱。找到副本只在待确认收件人全是本邮箱地址时才确认已接收；否则仅记录"本邮箱有副本"。 */
  async verify(prior: TokenPayload, workspaceId: string, sendId: string) {
    return this.exclusive(`send:${workspaceId}:${sendId}`, '该邮件的核对', async () => {
      const snapshot = await this.repository.mailSnapshot(prior, workspaceId, { forSendDeliveryId: sendId }), record = snapshot.state.email.sends.find(row => row.id === sendId);
      if (!record) fail('NOT_FOUND', '发送记录不存在', 404);
      if (emailSendEffectiveStatus(record!, this.now().getTime()) !== 'unknown') fail('PRECONDITION', '只有结果待核对的发送需要核对', 422);
      const account = snapshot.state.email.accounts.find(row => row.id === record!.accountId);
      if (!account || account.removed || !account.transport || account.example) fail('PRECONDITION', account?.removed ? '该邮箱已移除' : '示例邮箱没有真实收发服务', 422);
      // 核对同样经过主机检查与地址钉住（此前该路径直接按主机名连接）。
      const target = await this.checkHosts(account!), secret = await this.secret(workspaceId, account!);
      const foundIn: EmailMessageFolder[] = [];
      try {
        await this.withDeadline(this.receiveOptions.verifyTimeoutMs ?? MAIL_VERIFY_TIMEOUT_MS, async (signal, track) => {
          const connecting = this.imap(account!, target, secret, signal);
          void connecting.then(s => { if (signal.aborted) void s.close(true).catch(() => undefined); }, () => undefined);
          const session = await connecting;
          track(session);
          try {
            // 逐个查本邮箱自身的收件箱/已发送/归档，记录副本出现在哪里；只有收件箱副本才可能确认"本邮箱作为收件人已收到"。
            for (const folder of pickMailFolders(await session.folders())) { await session.open(folder.remote); if (await session.hasMessageId(record!.messageId)) foundIn.push(folder.folder); }
          } finally { await session.close(signal.aborted).catch(() => undefined); track(undefined); }
        });
      } catch (error) {
        const reason = describeMailError(error, 'imap');
        fail(reason.code, `${reason.message}，无法核对`, 422);
      }
      const found = foundIn.length > 0;
      // 只读本邮箱自身的文件夹；找到副本能否确认由共享规则决定（仅收件箱副本且待确认收件人全是本邮箱地址时才确认）。
      const result = await this.write(prior, workspaceId, 'email.server.send.finish', { id: sendId, outcome: found ? 'verified' : 'not_found', code: found ? 'MESSAGE_ID_FOUND' : 'MESSAGE_ID_NOT_FOUND', message: found ? '已在本邮箱中找到该邮件' : '本邮箱中未找到该邮件', response: found ? '按 Message-ID 在本邮箱中核对到' : '', foundIn });
      const done = (result.receipt as any)?.result || {};
      return { ...result, send: { id: sendId, status: done.status || 'unknown', found, foundIn, confirmed: !!done.confirmed, recipients: done.recipients || [] } };
    });
  }
}
