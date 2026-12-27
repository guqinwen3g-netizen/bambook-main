import { createHash } from 'node:crypto';
import type { EmailMessage, EmailMessageFolder } from '../../shared/mistEmail';
import type { MailStateObservation } from '../../shared/mistMailState';
import { MAIL_FETCH_MAX_BYTES, type MailFolderInfo, type MailImapSession } from './transport';
import type { MailStateAttempt } from './stateQueue';

export type StateFolder = { remote: string; folder: EmailMessageFolder };
const error = (code: string, message: string) => Object.assign(new Error(message), { code });
export function stateFolders(folders: MailFolderInfo[]): StateFolder[] {
  const find = (flag: string, names: string[]) => folders.find(f => f.attribs.some(a => a.toLowerCase() === flag.toLowerCase())) || folders.find(f => names.includes(f.path.split(/[/.]/).pop()!.toLowerCase()));
  const mapping: Array<[EmailMessageFolder, MailFolderInfo | undefined]> = [
    ['inbox', folders.find(f => f.path.toUpperCase() === 'INBOX')],
    ['sent', find('\\Sent', ['sent', 'sent messages', 'sent items', '已发送'])],
    ['archive', find('\\Archive', ['archive', 'archives', '归档', '已归档'])],
    ['trash', find('\\Trash', ['trash', 'deleted messages', 'deleted items', '已删除', '垃圾箱'])],
  ];
  return mapping.filter(([, f]) => f).map(([folder, f]) => ({ remote: f!.path, folder }));
}
export const rawMailHash = (raw: Buffer) => createHash('sha256').update(raw).digest('hex');
const OBSERVE_MAX_RAW_FETCHES = 10;
const OBSERVE_MAX_RAW_BYTES = MAIL_FETCH_MAX_BYTES;
const FATAL_OBSERVE_CODES = new Set([
  'MAIL_SYNC_STOPPED',
  'MAIL_SYNC_TIMEOUT',
  'MAIL_STATE_INTERRUPTED',
  'MAIL_AUTH_FAILED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNECTION',
  'EPIPE',
  'EHOSTUNREACH',
  'ECONNREFUSED',
]);
function isFatalObserveError(err: unknown): boolean {
  const e = err as { code?: unknown; textCode?: unknown; source?: unknown } | null;
  const code = String(e?.code || '');
  if (FATAL_OBSERVE_CODES.has(code)) return true;
  if (code === 'EAUTH' || /AUTHENTICATIONFAILED|authentication/i.test(String(e?.textCode || e?.source || ''))) return true;
  return false;
}

/** Locate only a unique, byte-identical copy. Message-ID alone is never proof of a move. */
export async function locateMail(
  session: MailImapSession,
  attempt: MailStateAttempt,
  folders: StateFolder[],
  check: () => Promise<void>,
  rawBudget?: { used: number; limit: number; bytes: number; maxBytes: number },
) {
  if (!attempt.hash) return [];
  const found: Array<{ remote: {folder: string;uid:number;uidValidity:number;hash:string}; folder: EmailMessageFolder; read:boolean;starred:boolean }> = [];
  for (const folder of folders) {
    await check(); const box = await session.open(folder.remote);
    const ids = attempt.messageId && session.searchMessageId ? await session.searchMessageId(attempt.messageId)
      : attempt.target?.path === folder.remote && attempt.target.uidValidity === box.uidValidity ? await session.uidsAfter(attempt.target.uidNext - 1) : [];
    if (ids.length > 10) throw error('MAIL_STATE_AMBIGUOUS', '原邮箱中有多份候选邮件，请人工核对');
    if (!ids.length) continue;
    if (rawBudget) {
      if (rawBudget.used + ids.length > rawBudget.limit || rawBudget.bytes >= rawBudget.maxBytes) throw error('MAIL_OBSERVE_BUDGET', '本轮状态定位已达上限，下轮继续');
      rawBudget.used += ids.length;
    }
    const raws = await session.fetch(ids);
    if (rawBudget) {
      for (const row of raws) rawBudget.bytes += row.raw.length;
    }
    if (raws.length !== ids.length || raws.some(row => row.omitted)) throw error('MAIL_STATE_AMBIGUOUS', '邮件位置暂时无法确认，请稍后核对');
    if (rawBudget && rawBudget.bytes > rawBudget.maxBytes) throw error('MAIL_OBSERVE_BUDGET', '本轮状态定位已达上限，下轮继续');
    for (const row of raws) if (rawMailHash(row.raw) === attempt.hash) found.push({ remote: { folder:folder.remote,uid:row.uid,uidValidity:box.uidValidity,hash:attempt.hash }, folder:folder.folder,read:row.seen,starred:!!row.starred });
  }
  return found;
}
/** Refresh a bounded rotating set of existing UIDs without downloading unchanged message bodies. */
export async function observeMailState(session: MailImapSession, messages: EmailMessage[], folders: StateFolder[], cursor: number, check: () => Promise<void>) {
  if (!session.metadata || !messages.length) return { observations: [] as MailStateObservation[], cursor:0 };
  const sorted = [...messages].filter(m => m.remote).sort((a,b) => a.id.localeCompare(b.id));
  const from = sorted.length ? cursor % sorted.length : 0, selected = [...sorted.slice(from),...sorted.slice(0,from)].slice(0,1000);
  const observations: MailStateObservation[] = []; let missingChecks = 0;
  const rawBudget = { used: 0, limit: OBSERVE_MAX_RAW_FETCHES, bytes: 0, maxBytes: OBSERVE_MAX_RAW_BYTES };
  const groups = new Map<string, EmailMessage[]>();
  for (const m of selected) {
    const existing = groups.get(m.remote!.folder);
    if (existing) existing.push(m);
    else groups.set(m.remote!.folder, [m]);
  }
  for (const [path, group] of groups) {
    if (session.destroyed) break;
    let box: { uidValidity: number; uidNext: number };
    let metadata: Array<{ uid: number; seen: boolean; starred: boolean }>;
    try {
      await check();
      box = await session.open(path);
      const current = group.filter(m => m.remote!.uidValidity === box.uidValidity);
      metadata = await session.metadata(current.map(m => m.remote!.uid));
    } catch (folderError: any) {
      await check();
      if (isFatalObserveError(folderError)) throw folderError;
      console.warn('[mail-state] observe folder failed', { path, code: typeof folderError?.code === 'string' ? folderError.code : 'UNKNOWN' });
      if (session.destroyed) break;
      continue;
    }
    const rows = new Map(metadata.map(r => [r.uid,r]));
    for (const m of group) {
      if (session.destroyed) break;
      const r = rows.get(m.remote!.uid);
      if (m.remote!.uidValidity === box.uidValidity && r) {
        observations.push({id:m.id,expected:m.remote!,remote:m.remote!,folder:m.remoteState?.folder || folders.find(f=>f.remote===path)?.folder || m.folder,read:r.seen,starred:r.starred});
      } else if (m.remote!.hash && missingChecks++ < 10 && rawBudget.used < rawBudget.limit && rawBudget.bytes < rawBudget.maxBytes) {
        try {
          const matches = await locateMail(session,{id:'observation',origin:m.remote!,messageId:m.messageId||'',hash:m.remote!.hash,issued:false},folders,check,rawBudget);
          if(matches.length===1) observations.push({id:m.id,expected:m.remote!,...matches[0]});
          else observations.push({id:m.id,expected:m.remote!,missing:true});
        } catch (locateError: any) {
          await check();
          if (isFatalObserveError(locateError)) throw locateError;
          if (session.destroyed) break;
          if (locateError?.code === 'MAIL_OBSERVE_BUDGET') continue;
          console.warn('[mail-state] locate during observe failed', { path, code: typeof locateError?.code === 'string' ? locateError.code : 'UNKNOWN' });
        }
      } else if (m.remote!.uidValidity === box.uidValidity || !m.remote!.hash) {
        observations.push({id:m.id,expected:m.remote!,missing:true});
      }
    }
  }
  return {observations,cursor:sorted.length ? (from+selected.length)%sorted.length : 0};
}
export function observationChanged(m:EmailMessage,o:MailStateObservation) {
  if(o.missing)return !m.remoteMissing;
  const old=m.remoteState;
  return !!m.remoteMissing || !old || old.read!==o.read || old.starred!==o.starred || old.folder!==o.folder
    || JSON.stringify(m.remote)!==JSON.stringify(o.remote);
}
