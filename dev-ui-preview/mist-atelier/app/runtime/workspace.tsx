import { AssistantConversationProvider, stableAssistantStorageScope } from './assistantConversation';
import type {CreditPrintCorrection} from '../../../../server/src/shared/mistCreditDocuments';
import { interfaceLocale, uiText, ui } from '../../../../services/interfaceLanguage';
import {bindBusinessClock} from './businessClock';
import React from 'react';
import { getAuthHeaders } from '../../../../services/authHeaders';
import { canPlayNotificationSound, playFeedbackSound, playNotificationSound } from '../../../../services/uiSoundService';
import { markNoticeSounds, newAudibleNotices } from './notificationSound';
import {agentTaskNoticeScope,useAgentTaskNotices,type AgentTaskNotices} from './agentTaskNotices';
import {dailyBriefScope,useDailyBrief,type DailyBriefController} from './dailyBrief';
import { useMistSession } from './auth';
import { requestMistAuthRecheck } from './authRecheck';
import { downloadGeneratedBlob, sanitizeExportFilename } from './exportRequests';
import type { MistCommand, MistFile, MistRunReceipt, MistState, MistWorkspaceEnvelope } from '../../../../server/src/shared/mistWorkspace';
import type { TaskAttachment } from '../../../../server/src/shared/mistTaskAttachments';

type Pending = { workspaceId: string; requestId: string; expectedRevision: number; kind: 'command' | 'upload' | 'archive' | 'restore' | 'member' | 'mail-send'; command?: MistCommand; signature?: { svg: string }; file?: { name: string; size: number; sha256?: string }; actorId?: string; claimId?: string; action?: 'add' | 'remove'; account?: string;
  /** 邮件发送意图：发出前存本机，丢失回执后用同一 requestKey 核对；凭据类动作绝不写入。 */
  mail?: { requestKey: string; draftId?: string; forwardOfId?: string; input: Record<string, unknown>;
    /** 回执与原意图不符（账号 / 请求编号 / 主题 / 收件人 / 已被其他意图认领）时写入：停在待人工核对，不再自动核对或重发。 */
    review?: string } };
export type MistUploadOptions={claimId:string};
export type ArchivedMistWorkspace={id:string;name:string;revision:number;archivedAt:string};
export type MistPendingCreate = { actorId: string; slug: string; name: string; seed: 'demo' | 'empty' };
type Authority = { key: string; userId?: string; companyId?: string; status: string };
function recoveryStorageKey(kind: 'pending' | 'pending-create' | 'selected-workspace', bound: Authority) {
  return 'bambook.mist.' + kind + ':' + bound.userId + (bound.companyId ? ':' + bound.companyId : '');
}
export type MistCommandRecovery={workspaceId:string;requestId:string;actorId:string;revision:number;resultId?:string};
export interface MistWorkspaceContext {
  agentTaskNotices?:AgentTaskNotices;
  dailyBrief?:DailyBriefController;
  state: MistState | null; workspace: MistWorkspaceEnvelope | null; workspaces: Array<{ id: string; name: string; shared?: boolean }>;
  /** 同步读取当前已落定的最新公司版本号（供同微任务内 uploadFile 后紧接发命令时读取，避免被 React 异步批处理延迟）。 */
  getLiveRevision?: () => number | undefined;
  loading: boolean; saving: boolean; error: string; pending: Pending | null;
  /** A live dialog has shown this exact confirmed failure; pending results keep their shell notice. */
  dismissError?: (message: string) => void;
  pendingCreate?: MistPendingCreate | null;
  commandRecovery?:MistCommandRecovery|null;
  /** reauth：只在确认高风险 Agent 提议时随本次请求发送，不写入本机待核对记录。
   *  signature：合同与资金类批准的当场手写签字；属于请求内容，随待核对记录保存以便按原请求重发。
   *  expectedRevision：编辑器实际核对的来源版本；与该来源快照一起绑定，不随后台同步偷换。 */
  run: (command: MistCommand, options?: { reauth?: { password: string }; signature?: { svg: string }; expectedRevision?: number }) => Promise<MistRunReceipt>;
  uploadFile: (file: File, options?:MistUploadOptions) => Promise<MistFile>;
  downloadFile: (file: MistFile) => Promise<void>;
  downloadTaskAttachment: (taskId: string, file: TaskAttachment) => Promise<void>;
  readTaskAttachment: (taskId: string, file: TaskAttachment, options?: { signal?: AbortSignal }) => Promise<Blob>;
  /** 读取附件原件（带登录凭据），供在线预览使用；不会触发下载。 */
  readFile: (file: MistFile, options?: { signal?: AbortSignal }) => Promise<Blob>;
  prepareCreditDocument: (creditId: string, versionId: string) => Promise<void>;
  issueCreditDocument: (creditId: string, versionId: string, correction?:CreditPrintCorrection) => Promise<Record<string, unknown>>;
  downloadCreditDocument: (creditId: string, versionId: string) => Promise<void>;
  fileUrl: (file: MistFile) => string;
  refresh: () => Promise<void>; recover: (options?:{requestId:string;receiptOnly?:true}) => Promise<MistRunReceipt | undefined>;
  /** 撤下上一条已明确被服务端拒绝（结果确定、无需核对）的操作提示；离开页面时由外壳调用。 */
  dismissRejection?: () => void;
  switchWorkspace: (id: string) => Promise<void>;
  createWorkspace: (name: string, seed?: 'demo' | 'empty') => Promise<void>;
  archivedWorkspaces?:ArchivedMistWorkspace[];
  refreshArchived?:()=>Promise<void>;
  archiveWorkspace?:()=>Promise<void>;
  restoreWorkspace?:(id:string)=>Promise<void>;
  /** 所有者授权/撤销其他账号进入本公司；对方能看到什么仍由其自身岗位权限决定（服务端裁剪）。 */
  changeMember?:(action:'add'|'remove',account:string)=>Promise<void>;
  /** 智能邮箱真实收发：绑定/断开凭据、同步、发送、重发与核对；凭据只提交到服务端，不进入公司状态。 */
  mail?:(action:MistMailAction,options?:{signal?:AbortSignal})=>Promise<MistMailResult>;
  /** 待人工核对的发送意图：本人核对已发送 / 待发送后关闭本机记录；不会发送任何邮件。 */
  closeMailReview?:()=>Promise<void>;
  /** 放弃待核对操作：先向服务端核查回执，若确认未执行（404）则清除本机待核对记录并刷新最新快照；若已执行则自动采纳回执。 */
  discardPending?: () => Promise<void>;
}
export type MistMailAction =
  | { kind: 'bind'; accountId: string; password: string }
  | { kind: 'disconnect'; accountId: string }
  | { kind: 'sync'; accountId: string }
  | { kind: 'analyze'; messageId: string; consent: true; signal?: AbortSignal }
  | { kind: 'send'; requestKey: string; draftId?: string; input?: Record<string, unknown>; forwardOfId?: string }
  | { kind: 'retry'; sendId: string; confirmUnknown?: boolean }
  | { kind: 'verify'; sendId: string };
export interface MistMailResult { revision?: number; sync?: { remaining?: number; failedFolders?: string[]; error?: string | null; [key: string]: unknown }; send?: { id: string; status: string; message?: string; replayed?: boolean; recovered?: boolean; recoveredFor?: string; found?: boolean; foundIn?: string[]; confirmed?: boolean; recipients?: Array<{ address: string; status: string }> }; persisted?: boolean }
const Context = React.createContext<MistWorkspaceContext | null>(null);
const BASE = '/api/mist/workspaces';
const nonempty = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const object = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
const mailRequestKey = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(value);
const claimIdentifier=(value:unknown):value is string=>typeof value==='string'&&value.length<=120&&/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
async function creditPdfBytes(blob: Blob): Promise<Uint8Array> {
  const buffer = typeof blob.arrayBuffer === 'function' ? await blob.arrayBuffer() : await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader(); reader.onload = () => {
      const result = reader.result;
      if (result && typeof result !== 'string' && Object.prototype.toString.call(result) === '[object ArrayBuffer]' && Number.isSafeInteger(result.byteLength)) resolve(result);
      else reject(new RequestError('CN PDF 读取失败'));
    }; reader.onerror = () => reject(new RequestError('CN PDF 读取失败')); reader.readAsArrayBuffer(blob);
  });
  const bytes = new Uint8Array(buffer);
  const header = String.fromCharCode(...bytes.subarray(0, 5));
  const ending = String.fromCharCode(...bytes.subarray(Math.max(0, bytes.length - 1024)));
  if (bytes.length < 10 || header !== '%PDF-' || !/%%EOF\s*$/.test(ending)) throw new RequestError('服务未返回有效的 CN PDF 原件，请核对文档生成结果');
  return bytes;
}
function uploadTarget(options:unknown):string|undefined{
  if(options===undefined)return undefined;
  if(!object(options)||Object.keys(options).length!==1||!claimIdentifier(options.claimId))throw new RequestError('请选择当前案件的有效上传目标');
  return options.claimId;
}
/** 所有者，或服务端确认的被授权成员，才能使用该公司快照。 */
export function workspaceAccessibleBy(value: MistWorkspaceEnvelope, userId?: string | null) { return !!userId && (value.ownerId === userId || value.access?.role === 'member' && Array.isArray(value.state?.memberIds) && value.state.memberIds.includes(userId)); }
class RequestError extends Error { constructor(message: string, public status = 0, public code?: string) { super(message); } }
const WORKSPACE_READ_TIMEOUT_MS = 15_000;
const WORKSPACE_WRITE_TIMEOUT_MS = 45_000;
const WORKSPACE_UPLOAD_BYTES_PER_SECOND = 64 * 1024;
const WORKSPACE_INLINE_UPLOAD_THRESHOLD = 1024 * 1024;

function deadlineMsForRequest(init: RequestInit): number {
  const method = (init.method ?? 'GET').toUpperCase();
  const base = method === 'GET' || method === 'HEAD'
    ? WORKSPACE_READ_TIMEOUT_MS
    : WORKSPACE_WRITE_TIMEOUT_MS;
  if (typeof FormData !== 'undefined' && init.body instanceof FormData) {
    let bytes = 0;
    for (const value of init.body.values()) {
      if (typeof Blob !== 'undefined' && value instanceof Blob) bytes += value.size;
    }
    if (bytes > WORKSPACE_INLINE_UPLOAD_THRESHOLD) {
      return base + Math.min(10 * 60_000, Math.ceil(bytes / WORKSPACE_UPLOAD_BYTES_PER_SECOND) * 1000);
    }
  }
  return base;
}

async function runWithDeadline<T>(
  callerSignal: AbortSignal | null | undefined,
  timeoutMs: number,
  timeoutMessage: string,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (callerSignal?.aborted) {
    throw callerSignal.reason ?? Object.assign(new Error('请求已取消'), { name: 'AbortError' });
  }
  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort(callerSignal?.reason ?? Object.assign(new Error('请求已取消'), { name: 'AbortError' }));
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort(new RequestError(timeoutMessage, 0, 'TIMEOUT'));
  }, timeoutMs);
  let onAbort: () => void = () => {};
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => reject(controller.signal.reason);
    controller.signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([operation(controller.signal), interrupted]);
  } catch (failure) {
    if (timedOut) throw new RequestError(timeoutMessage, 0, 'TIMEOUT');
    throw failure;
  } finally {
    window.clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
    controller.signal.removeEventListener('abort', onAbort);
  }
}

function downloadBlob(blob: Blob, name: string) {
  downloadGeneratedBlob(blob, sanitizeExportFilename(name, 'download'), { revokeAfter: 30_000 });
}
function envelope(value: unknown, actorId: string, workspaceId?: string): MistWorkspaceEnvelope {
  const candidate = value as MistWorkspaceEnvelope;
  const arrays: Array<keyof MistState> = ['devs', 'versions', 'drafts', 'fabrics', 'orders', 'orderLines', 'productions', 'receipts', 'invoices', 'allocations', 'payments', 'customers', 'contacts', 'files', 'events', 'tasks', 'notifications', 'calendar'];
  if (!candidate || !nonempty(candidate.id) || workspaceId && candidate.id !== workspaceId || !workspaceAccessibleBy(candidate, actorId)
    || !Number.isSafeInteger(candidate.revision) || candidate.revision < 0 || candidate.state?.schemaVersion !== 1
    || arrays.some(key => !Array.isArray(candidate.state[key])) || !object(candidate.state.settings) || !!candidate.state.workspaceArchive) throw new RequestError('公司响应不完整或身份、来源不一致');
  return candidate;
}
/**
 * 结构共享：新读到的公司里没有变化的记录沿用旧对象，只有真正变了的记录换新引用。
 * 后台同步他人修改时，正在编辑的表单、展开状态等依赖记录引用的页面不会因无关更新被重置。
 */
/** 后台同步版本号的间隔。 */
export const MIST_SYNC_INTERVAL_MS = 15_000;
/** 窗口聚焦/恢复可见的联合唤醒冷却，避免切窗双触发或刚同步/保存后立即重打 /revision。 */
export const MIST_WAKE_COOLDOWN_MS = 5_000;
/** 活跃工作区遇 HTTP 401 触发会话复核的冷却窗口，避免并发请求或后台同步形成 /auth/me 风暴。 */
export const MIST_AUTH_RECHECK_COOLDOWN_MS = 5_000;
type WorkspaceEtagEntry = { etag: string; workspace: MistWorkspaceEnvelope };
type WorkspaceReadResult =
  | { notModified: true; workspace: MistWorkspaceEnvelope; cacheKey: string }
  | { notModified: false; data: any; etag?: string; cacheKey: string };
function workspaceEtagCacheKey(bound: Authority, path: string): string {
  return JSON.stringify([bound.key, bound.userId ?? '', path]);
}
export function shareStructure<T>(previous: unknown, next: T): T {
  if (Object.is(previous, next)) return next;
  if (Array.isArray(previous) && Array.isArray(next)) {
    const byId = new Map<unknown, unknown>();
    for (const item of previous) if (object(item) && typeof item.id === 'string') byId.set(item.id, item);
    let same = previous.length === next.length;
    const out = next.map((item, index) => {
      const prior = object(item) && typeof item.id === 'string' && byId.has(item.id) ? byId.get(item.id) : previous[index];
      const shared = shareStructure(prior, item); if (shared !== previous[index]) same = false; return shared;
    });
    return (same ? previous : out) as T;
  }
  if (object(previous) && object(next) && !Array.isArray(previous) && !Array.isArray(next)) {
    const keys = Object.keys(next); let same = keys.length === Object.keys(previous).length;
    const out: Record<string, unknown> = {};
    for (const key of keys) { const shared = shareStructure(previous[key], next[key]); out[key] = shared; if (!Object.prototype.hasOwnProperty.call(previous, key) || shared !== previous[key]) same = false; }
    return (same ? previous : out) as T;
  }
  return next;
}
function receipt(value: unknown, intent: Pending): MistRunReceipt {
  const candidate = value as MistRunReceipt;
  if (!candidate || candidate.requestId !== intent.requestId || !Number.isSafeInteger(candidate.revision) || !object(candidate.result)) throw new RequestError('操作回执与原请求或版本不一致');
  const based = candidate.expectedRevision === intent.expectedRevision;
  // Only commands/uploads support the server's non-overlapping concurrency
  // merge. A version gap needs an explicit echo of the immutable request base.
  const rebased = (intent.kind === 'command' || intent.kind === 'upload') && based && candidate.revision > intent.expectedRevision;
  if (candidate.expectedRevision !== undefined && !based || candidate.revision !== intent.expectedRevision + 1 && !rebased) throw new RequestError('操作回执与原请求或版本不一致');
  return candidate;
}
function validateReceiptState(value: MistWorkspaceEnvelope, acknowledged: MistRunReceipt, intent: Pending) {
  if (value.revision < acknowledged.revision) throw new RequestError('公司快照早于操作回执，请核对原请求');
  if (intent.kind === 'member' && (acknowledged.result.workspaceId !== intent.workspaceId || acknowledged.result.action !== intent.action || !nonempty(acknowledged.result.userId))) throw new RequestError('授权回执与原操作不一致，请核对原请求');
  if (intent.kind === 'upload') {
    const fileId = acknowledged.result.fileId || acknowledged.result.id;
    const file = value.state.files.find(item => item.id === fileId);
    if (acknowledged.result.claimId!==intent.claimId || !nonempty(fileId) || !file || file.size !== intent.file?.size || file.name !== intent.file?.name || file.storageKey !== `${intent.workspaceId}/${file.id}`) throw new RequestError('上传回执没有对应本公司及原案件目标的原附件');
  }
}
/** 发送回执须指向本公司中由同一 requestKey 登记的发送记录，才算原意图已有结果。 */
/** 本机发送结案登记：每个发送意图（原 requestKey）核实后记下它认领的回执（send.id）。只存编号，不含正文与凭据。 */
type MailClaim = { workspaceId: string; requestKey: string; sendId: string; accountId: string; closedAt: string; alias?: boolean };
const MAIL_CLAIMS = 'bambook.mist.mail-receipts:';
const MAIL_CLAIMS_V2 = 'bambook.mist.mail-receipts.v2:';
const mailClaimsKey = (userId: string, workspaceId: string) => MAIL_CLAIMS_V2 + encodeURIComponent(userId) + ':' + encodeURIComponent(workspaceId);
const legacyMailClaimsKey = (userId: string) => MAIL_CLAIMS + userId;
const MAIL_REVIEW = 'MAIL_RECEIPT_MISMATCH', MAIL_MANUAL = 'MAIL_MANUAL_REVIEW';
function parseMailClaims(raw: string | null): MailClaim[] {
  if (!raw) return [];
  try {
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows) || rows.some(row => !object(row) || !nonempty(row.workspaceId) || !nonempty(row.requestKey) || !nonempty(row.sendId) || !nonempty(row.accountId))) throw new Error('invalid');
    return rows as MailClaim[];
  } catch { throw new RequestError('发送回执与原请求不符：本机发送结案记录格式无效，无法确认回执是否已被其他发送意图认领；不算已发送，也不会重发，已停在待人工核对', 409, MAIL_REVIEW); }
}
function readMailClaims(userId: string, workspaceId: string): MailClaim[] {
  let scopedRaw: string | null, legacyRaw: string | null;
  try {
    scopedRaw = localStorage.getItem(mailClaimsKey(userId, workspaceId));
    legacyRaw = localStorage.getItem(legacyMailClaimsKey(userId));
  } catch { throw new RequestError('发送回执与原请求不符：本机发送结案记录不可读，无法确认回执是否已被其他发送意图认领；不算已发送，也不会重发，已停在待人工核对', 409, MAIL_REVIEW); }
  const scopedRows = parseMailClaims(scopedRaw).filter(row => row.workspaceId === workspaceId);
  const legacyRows = parseMailClaims(legacyRaw).filter(row => row.workspaceId === workspaceId);
  if (!legacyRows.length) return scopedRows;
  const seen = new Set(scopedRows.map(row => `${row.workspaceId}\u0000${row.requestKey}`));
  return [...legacyRows.filter(row => !seen.has(`${row.workspaceId}\u0000${row.requestKey}`)), ...scopedRows];
}
function writeMailClaim(userId: string, claim: MailClaim) {
  const rows = readMailClaims(userId, claim.workspaceId).filter(row => !(row.workspaceId === claim.workspaceId && row.requestKey === claim.requestKey));
  rows.push(claim);
  try { localStorage.setItem(mailClaimsKey(userId, claim.workspaceId), JSON.stringify(rows.slice(-500))); }
  catch { throw new RequestError('无法保存本机发送结案记录；发送结果尚未确认，请稍后再核对原请求'); }
  // 兼容迁移：新分桶落盘成功后清理旧键中属于本公司的记录，保留其他公司的旧记录。
  try {
    const legacyKey = legacyMailClaimsKey(userId);
    const legacyRaw = localStorage.getItem(legacyKey);
    if (legacyRaw) {
      const legacyRows = parseMailClaims(legacyRaw);
      const remaining = legacyRows.filter(row => row.workspaceId !== claim.workspaceId);
      if (remaining.length !== legacyRows.length) {
        if (remaining.length) localStorage.setItem(legacyKey, JSON.stringify(remaining));
        else localStorage.removeItem(legacyKey);
      }
    }
  } catch { /* 旧键清理失败不影响已落盘的新分桶结案记录。 */ }
}
const mailAddresses = (value: unknown) => [...new Set((String(value ?? '').match(/[^\s<>,;，；"']+@[^\s<>,;，；"']+/g) || []).map(item => item.toLowerCase()))].sort().join(',');
const mailSubject = (value: unknown) => String(value ?? '').trim() || '（无主题）';
/** 回执核对：回执必须指向本公司里同一发送人、同一发件账号、同一 requestKey（或服务端确认的别名）、主题 / 收件人 / 正文一致、且未被其他意图认领的发送记录；任何一项不符都停在待人工核对。 */
function mailSendAcknowledged(data: any, value: MistWorkspaceEnvelope, intent: Pending, userId: string) {
  const id = data?.send?.id, sends = (value.state as any).email?.sends, input = intent.mail!.input;
  const stop = (reason: string) => { throw new RequestError('发送回执与原请求不符：' + reason + '；不算已发送，也不会重发，已停在待人工核对', 409, MAIL_REVIEW); };
  if (!nonempty(id) || !Array.isArray(sends)) stop('服务器没有返回可核对的发送记录');
  const row = sends.find((item: any) => item?.id === id);
  if (!row) stop('回执对应的发送记录不在本公司');
  // 服务端确认的关联：回执写明 recoveredFor = 本次 requestKey，且本公司的原记录已持久登记该别名。
  const alias = row.requestKey !== intent.requestId && data?.send?.recoveredFor === intent.requestId && Array.isArray(row.aliasKeys) && row.aliasKeys.includes(intent.requestId);
  const owner = readMailClaims(userId, intent.workspaceId).find(item => item.workspaceId === intent.workspaceId && item.sendId === id && item.requestKey !== intent.requestId);
  if (owner && !alias) stop('该回执已被其他发送意图认领');
  if (row.requestKey !== intent.requestId && !alias) stop('回执属于其他发送请求，服务端没有确认它是本次请求的结果');
  if (row.createdById !== userId) stop('发送人不一致');
  if (row.accountId !== input.accountId) stop('发件账号不一致');
  if (mailSubject(row.subject) !== mailSubject(input.subject)) stop('主题不一致');
  if ((['to', 'cc', 'bcc'] as const).some(role => mailAddresses(row[role]) !== mailAddresses(input[role]))) stop('收件人不一致');
  if (String(row.body ?? '').trim() !== String(input.body ?? '').trim()) stop('正文不一致');
  return { workspaceId: intent.workspaceId, requestKey: intent.requestId, sendId: id, accountId: String(input.accountId), closedAt: new Date().toISOString(), ...(alias ? { alias: true } : {}) } as MailClaim;
}
/** 高风险提议的密码复验被拒（缺密码、密码错误、错误次数过多锁定）：服务端未执行任何写入，属确定拒绝，恢复时重发也不会带密码。 */
const REAUTH_REJECTIONS = new Set(['REAUTH_REQUIRED', 'REAUTH_FAILED', 'REAUTH_LOCKED']);
const reauthRejected = (failure: unknown) => failure instanceof RequestError && failure.status >= 400 && failure.status < 500 && REAUTH_REJECTIONS.has(failure.code ?? '');
const mailReviewCode = (failure: unknown) => failure instanceof RequestError && (failure.code === MAIL_REVIEW || failure.code === MAIL_MANUAL);
const mailSendBody = (intent: Pending) => JSON.stringify({ requestKey: intent.mail!.requestKey, ...(intent.mail!.draftId ? { draftId: intent.mail!.draftId } : {}), input: intent.mail!.input, ...(intent.mail!.forwardOfId ? { forwardOfId: intent.mail!.forwardOfId } : {}) });
const mailSendSettled = (failure: unknown) => failure instanceof RequestError && failure.status >= 400 && failure.status < 500 && ![408, 429].includes(failure.status) && failure.code !== 'MAIL_BUSY' && !mailReviewCode(failure);
function readPending(raw: string, actorId: string): Pending {
  const value = JSON.parse(raw) as Pending;
  if (!object(value) || !nonempty(value.workspaceId) || !nonempty(value.requestId) || !Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 0
    || value.actorId && value.actorId !== actorId || !['command', 'upload','archive','restore','member','mail-send'].includes(value.kind)
    || value.kind === 'mail-send' && (!object(value.mail) || !mailRequestKey(value.mail.requestKey) || value.mail.requestKey !== value.requestId || !object(value.mail.input) || !nonempty(value.mail.input.accountId)
      || value.mail.draftId !== undefined && !nonempty(value.mail.draftId) || value.mail.forwardOfId !== undefined && !nonempty(value.mail.forwardOfId)
      || value.mail.review !== undefined && (!nonempty(value.mail.review) || value.mail.review.length > 500))
    || value.mail !== undefined && value.kind !== 'mail-send'
    || value.kind === 'member' && (!['add', 'remove'].includes(value.action!) || !nonempty(value.account) || value.account.length > 200)
    || value.claimId!==undefined&&(value.kind!=='upload'||!claimIdentifier(value.claimId))
    || value.kind === 'command' && (!object(value.command) || !nonempty(value.command.type) || !object(value.command.payload))
    || value.kind === 'upload' && (!value.file || !nonempty(value.file.name) || !Number.isSafeInteger(value.file.size) || value.file.size < 1 || value.file.size > 50 * 1024 * 1024
      || value.file.sha256 !== undefined && !/^[a-f0-9]{64}$/.test(value.file.sha256))) throw new RequestError('本机待核对记录格式无效，请重新核对操作历史');
  return { ...value, actorId };
}
function readPendingCreate(raw: string, actorId: string): MistPendingCreate {
  const value = JSON.parse(raw) as MistPendingCreate;
  if (!object(value) || value.actorId !== actorId || !nonempty(value.slug) || value.slug.length > 100 || value.slug !== value.slug.trim()
    || !nonempty(value.name) || value.name.length > 120 || value.name !== value.name.trim() || !['demo', 'empty'].includes(value.seed)) throw new RequestError('本机公司创建记录格式无效，请核对创建历史');
  return value;
}
function createNotice(intent: MistPendingCreate) { return `公司“${intent.name}”的创建结果待核对，请用相同名称和初始方式重试原创建请求`; }
/** 公司库 API 请求（带会话头与统一错误）；小组范围设置等只读或预览接口复用。 */
export async function mistApiRequest(path: string, init: RequestInit = {}): Promise<any> { return request(path, init); }
async function request(path: string, init: RequestInit = {}): Promise<any> {
  const headers = { 'X-Bambook-Locale': interfaceLocale(), ...getAuthHeaders(), ...(init.headers as Record<string, string> | undefined) };
  if (init.body instanceof FormData) {
    for (const headerName of Object.keys(headers)) {
      if (headerName.toLowerCase() === 'content-type') delete headers[headerName];
    }
  }
  return runWithDeadline(init.signal, deadlineMsForRequest(init), '请求超时，请检查网络或核对操作结果', async signal => {
    let response: Response;
    // A dropped connection or timeout leaves the outcome unknown (status 0), so writes stay pending for recovery.
    try { response = await fetch(path, { ...init, signal, headers, credentials: 'include' }); }
    catch (failure) { if ((failure as { name?: unknown })?.name === 'AbortError' || signal.aborted) throw failure; throw new RequestError('服务器不可达或超时，请检查网络', 0, 'NETWORK'); }
    const data = await response.json().catch(() => null);
    if (response.status === 401 && !signal.aborted && !init.signal?.aborted && !REAUTH_REJECTIONS.has(data?.error?.code ?? '')) requestMistAuthRecheck();
    if (!response.ok) throw new RequestError(data?.error?.message || data?.message || '操作未完成，请重试', response.status, data?.error?.code);
    if (!data) throw new RequestError('没有收到可核对的操作结果');
    return data;
  });
}
async function fileDigest(file: File): Promise<string> {
  const bytes = typeof file.arrayBuffer === 'function' ? await file.arrayBuffer() : await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader(); reader.onload = () => resolve(reader.result as ArrayBuffer); reader.onerror = () => reject(new RequestError('附件读取失败')); reader.readAsArrayBuffer(file);
  });
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function MistWorkspaceProvider({ children }: { children: React.ReactNode }) {
  const session = useMistSession();
  const canAccessView = React.useRef(session.canAccessView); canAccessView.current = session.canAccessView;
  const hasPermissionRef = React.useRef(session.hasPermission); hasPermissionRef.current = session.hasPermission;
  const sessionRefresh = React.useRef(session.refresh); sessionRefresh.current = session.refresh;
  const authRecheckInFlight = React.useRef<Promise<void> | null>(null);
  const lastAuthRecheckAt = React.useRef(0);
  const [current, setCurrent] = React.useState<{ key: string; value: MistWorkspaceEnvelope } | null>(null);
  const [workspaces, setWorkspaces] = React.useState<Array<{ id: string; name: string; shared?: boolean }>>([]);
  const [archivedWorkspaces,setArchivedWorkspaces]=React.useState<ArchivedMistWorkspace[]>([]);
  const [loading, setLoading] = React.useState(true), [saving, setSaving] = React.useState(false), [error, setError] = React.useState('');
  const rejection = React.useRef('');
  const [pending, setPending] = React.useState<Pending | null>(null);
  const [pendingCreate, setPendingCreate] = React.useState<MistPendingCreate | null>(null);
  const [commandRecovery,setCommandRecovery]=React.useState<MistCommandRecovery|null>(null);
  const authority: Authority = { key: JSON.stringify([session.sessionKey, session.user?.companyId ?? null]), userId: session.user?.id, companyId: session.user?.companyId || undefined, status: session.status };
  const live = React.useRef<Authority>(authority);
  live.current = authority;
  const activeScope = React.useRef<Authority>(live.current);
  const mounted = React.useRef(false), snapshot = React.useRef<MistWorkspaceEnvelope | null>(null), pendingRef = React.useRef<Pending | null>(null);
  const pendingCreateRef = React.useRef<MistPendingCreate | null>(null);
  const mutation = React.useRef<symbol | null>(null), navigating = React.useRef(false), scopeEpoch = React.useRef(0), readEpoch = React.useRef(0);
  const readController = React.useRef<AbortController | null>(null), wanted = React.useRef<string | undefined>(undefined);
  const latest = React.useRef(new Map<string, MistWorkspaceEnvelope>());
  const etagCache = React.useRef(new Map<string, WorkspaceEtagEntry>());
  const lastSyncActivityAt = React.useRef(0);
  const scopeIsCurrent = activeScope.current.key === authority.key && activeScope.current.userId === authority.userId && activeScope.current.status === authority.status;
  const visible = scopeIsCurrent && session.status === 'authenticated' && current?.key === authority.key && workspaceAccessibleBy(current.value, session.user?.id) ? current.value : null;
  const boundEpoch = scopeEpoch.current, boundWorkspaceId = visible?.id;
  const assertIdentity = React.useCallback((bound: Authority) => {
    if (!mounted.current || bound.status !== 'authenticated' || !bound.userId || live.current.status !== 'authenticated'
      || live.current.key !== bound.key || live.current.userId !== bound.userId) throw new RequestError('会话已变化，请在当前账号重新操作');
    return bound.userId;
  }, []);
  const assertSource = React.useCallback((bound: Authority, epoch: number, workspaceId?: string) => {
    assertIdentity(bound);
    if (navigating.current || epoch !== scopeEpoch.current || !workspaceId || snapshot.current?.id !== workspaceId) throw new RequestError('公司已切换，请在本公司重新操作');
  }, [assertIdentity]);
  /** 活跃工作区遇确切 HTTP 401 时触发去重/冷却的会话复核，让失效会话平滑过渡到登录页；网络故障与 5xx 绝不误登出。 */
  const recheckSessionOnUnauthorized = React.useCallback((failure: unknown, bound: Authority) => {
    if (!(failure instanceof RequestError) || failure.status !== 401 || reauthRejected(failure)) return;
    if (!mounted.current || live.current.status !== 'authenticated' || live.current.key !== bound.key || live.current.userId !== bound.userId) return;
    const refreshFn = sessionRefresh.current;
    if (typeof refreshFn !== 'function') return;
    if (authRecheckInFlight.current) return;
    const now = Date.now();
    if (lastAuthRecheckAt.current > 0 && now - lastAuthRecheckAt.current < MIST_AUTH_RECHECK_COOLDOWN_MS) return;
    lastAuthRecheckAt.current = now;
    let pendingCheck: Promise<void>;
    try {
      pendingCheck = Promise.resolve(refreshFn()).then(() => undefined, () => undefined);
    } catch {
      return;
    }
    authRecheckInFlight.current = pendingCheck;
    void pendingCheck.finally(() => {
      if (authRecheckInFlight.current === pendingCheck) authRecheckInFlight.current = null;
    });
  }, []);
  const publishPending = React.useCallback((value: Pending | null) => { pendingRef.current = value; setPending(value); }, []);
  const publishCreate = React.useCallback((value: MistPendingCreate | null) => { pendingCreateRef.current = value; setPendingCreate(value); }, []);
  const persistCreate = React.useCallback((value: MistPendingCreate, bound: Authority) => {
    assertIdentity(bound);
    try { localStorage.setItem(recoveryStorageKey('pending-create', bound), JSON.stringify(value)); }
    catch { throw new RequestError('无法保存本机创建恢复记录，本次尚未提交。请允许本机存储后重试'); }
    publishCreate(value);
  }, [assertIdentity, publishCreate]);
  const clearCreate = React.useCallback((bound: Authority) => {
    assertIdentity(bound); publishCreate(null);
    try { localStorage.removeItem(recoveryStorageKey('pending-create', bound)); }
    catch { setError('公司已创建，但本机恢复记录暂未清理；原创建请求可安全重试。'); }
  }, [assertIdentity, publishCreate]);
  const persist = React.useCallback((value: Pending, bound: Authority) => {
    assertIdentity(bound);
    try { localStorage.setItem(recoveryStorageKey('pending', bound), JSON.stringify(value)); }
    catch { throw new RequestError('无法保存本机恢复记录，本次尚未提交。请允许本机存储后重试'); }
    publishPending(value);
  }, [assertIdentity, publishPending]);
  const clearPending = React.useCallback((bound: Authority) => {
    assertIdentity(bound); const original = pendingRef.current; publishPending(null);
    try {
      localStorage.removeItem(recoveryStorageKey('pending', bound));
      // A failed legacy-key migration must not strand the exact acknowledged request. Never clear another company's record.
      if (bound.companyId && original) {
        const legacyKey = 'bambook.mist.pending:' + bound.userId, raw = localStorage.getItem(legacyKey);
        if (raw) {
          let legacy: Pending | null = null;
          try { legacy = readPending(raw, bound.userId!); } catch { /* Preserve an unreadable legacy recovery record. */ }
          if (legacy?.workspaceId === original.workspaceId && legacy.requestId === original.requestId) localStorage.removeItem(legacyKey);
        }
      }
    }
    catch { setError('操作已保存，但本机恢复记录暂未清理；重新打开后可核对同一回执。'); }
  }, [assertIdentity, publishPending]);
  /** 发送意图转为待人工核对：保留原意图（同一 requestKey）并写明原因；之后的核对不再重放。 */
  const holdForReview = React.useCallback((intent: Pending, reason: string, bound: Authority) => {
    const value: Pending = { ...intent, mail: { ...intent.mail!, review: reason.slice(0, 500) } };
    try { persist(value, bound); } catch { publishPending(value); }
  }, [persist, publishPending]);
  const invalidateEtagForWorkspace = React.useCallback((workspaceId: string) => {
    for (const [key, entry] of etagCache.current) {
      if (entry.workspace.id === workspaceId) etagCache.current.delete(key);
    }
  }, []);
  const pruneStaleEtags = React.useCallback((workspaceId: string, revision: number) => {
    for (const [key, entry] of etagCache.current) {
      if (entry.workspace.id === workspaceId && entry.workspace.revision < revision) etagCache.current.delete(key);
    }
  }, []);
  const put = React.useCallback((value: MistWorkspaceEnvelope, bound: Authority) => {
    assertIdentity(bound);
    const previous = latest.current.get(value.id);
    const next = previous && previous.revision > value.revision ? previous : previous ? shareStructure(previous, value) : value;
    pruneStaleEtags(next.id, next.revision);
    bindBusinessClock(next.state.settings.businessClock);
    lastSyncActivityAt.current = Date.now();
    latest.current.set(next.id, next); snapshot.current = next; setCurrent({ key: bound.key, value: next });
    return next;
  }, [assertIdentity, pruneStaleEtags]);
  const adoptNotModified = React.useCallback((cached: MistWorkspaceEnvelope, bound: Authority) => {
    assertIdentity(bound);
    const previous = latest.current.get(cached.id);
    const next = previous && previous.revision > cached.revision ? previous : cached;
    bindBusinessClock(next.state.settings.businessClock);
    lastSyncActivityAt.current = Date.now();
    if (latest.current.get(next.id) !== next) latest.current.set(next.id, next);
    if (snapshot.current !== next) {
      snapshot.current = next;
      setCurrent({ key: bound.key, value: next });
    }
    return next;
  }, [assertIdentity]);
  const readWorkspace = React.useCallback(async (path: string, bound: Authority, targetId?: string, init: RequestInit = {}): Promise<WorkspaceReadResult> => {
    const cacheKey = workspaceEtagCacheKey(bound, path);
    return runWithDeadline(init.signal, WORKSPACE_READ_TIMEOUT_MS, '公司数据读取超时，请检查网络后重试', async signal => {
      const attempt = async (allowConditional: boolean): Promise<WorkspaceReadResult> => {
        const cached = allowConditional ? etagCache.current.get(cacheKey) : undefined;
        const headers: Record<string, string> = { 'X-Bambook-Locale': interfaceLocale(), ...getAuthHeaders(), ...(init.headers as Record<string, string> | undefined) };
        if (cached?.etag) headers['If-None-Match'] = cached.etag;
        let response: Response;
        try { response = await fetch(path, { ...init, signal, cache: 'no-store', headers, credentials: 'include' }); }
        catch (failure) { if ((failure as { name?: unknown })?.name === 'AbortError' || signal.aborted) throw failure; throw new RequestError('服务器不可达或超时，请检查网络', 0, 'NETWORK'); }
        if (response.status === 304) {
          const usable = cached && workspaceAccessibleBy(cached.workspace, bound.userId) && (!targetId || cached.workspace.id === targetId);
          if (usable) {
            const freshEtag = response.headers?.get?.('ETag')?.trim();
            if (freshEtag && freshEtag !== cached.etag && mounted.current && live.current.key === bound.key && live.current.userId === bound.userId) {
              etagCache.current.set(cacheKey, { etag: freshEtag, workspace: cached.workspace });
            }
            return { notModified: true, workspace: cached.workspace, cacheKey };
          }
          etagCache.current.delete(cacheKey);
          if (allowConditional) return attempt(false);
          throw new RequestError('没有收到可核对的操作结果', 304);
        }
        const data = await response.json().catch(() => null);
        if (!response.ok) throw new RequestError(data?.error?.message || data?.message || '操作未完成，请重试', response.status, data?.error?.code);
        if (!data) throw new RequestError('没有收到可核对的操作结果');
        const etag = response.headers?.get?.('ETag')?.trim() || undefined;
        return { notModified: false, data, etag, cacheKey };
      };
      return attempt(true);
    });
  }, []);
  const commitWorkspaceRead = React.useCallback((result: WorkspaceReadResult, bound: Authority, userId: string, targetId?: string) => {
    if (result.notModified) return adoptNotModified(result.workspace, bound);
    const value = envelope(result.data.workspace, userId, targetId);
    const stored = put(value, bound);
    if (result.etag && stored.revision === value.revision && mounted.current && live.current.key === bound.key && live.current.userId === userId) {
      etagCache.current.set(result.cacheKey, { etag: result.etag, workspace: stored });
    }
    return stored;
  }, [adoptNotModified, put]);
  const fetchWorkspaceList = React.useCallback(async (bound: Authority, signal?: AbortSignal) => {
    const userId = assertIdentity(bound);
    const list = await request(BASE + '?summary=1', signal ? { signal } : {});
    return Array.isArray(list.workspaces)
      ? list.workspaces
          .filter((item: unknown) => object(item) && nonempty(item.id) && nonempty(item.name))
          .map((item: any) => ({ id: item.id, name: item.name, shared: item.access?.role === 'member' || nonempty(item.ownerId) && item.ownerId !== userId }))
      : [];
  }, [assertIdentity]);
  const refreshWorkspaceList = React.useCallback(async (bound: Authority, signal?: AbortSignal, shouldApply?: () => boolean) => {
    const userId = assertIdentity(bound);
    const items = await fetchWorkspaceList(bound, signal);
    if (signal?.aborted) return;
    if (shouldApply ? !shouldApply() : (!mounted.current || live.current.key !== bound.key || live.current.userId !== userId)) return;
    setWorkspaces(items);
  }, [assertIdentity, fetchWorkspaceList]);
  const rememberSelection = React.useCallback((id: string, bound: Authority) => {
    assertIdentity(bound);
    try { localStorage.setItem(recoveryStorageKey('selected-workspace', bound), id); }
    catch { setError('本公司已打开，但选择未能保存在本机；刷新后可能需要重新选择。'); }
  }, [assertIdentity]);
  const forgetSelection = React.useCallback((bound: Authority) => {
    assertIdentity(bound);
    try { localStorage.removeItem(recoveryStorageKey('selected-workspace', bound)); }
    catch { setError('原公司已不存在，但本机选择记录暂未清理。'); }
  }, [assertIdentity]);
  const load = React.useCallback(async (bound: Authority, id?: string, navigation = false, fallbackMissingSelection = false) => {
    const userId = assertIdentity(bound), generation = ++readEpoch.current;
    readController.current?.abort(); const controller = new AbortController(); readController.current = controller;
    if (navigation) { bindBusinessClock(undefined); scopeEpoch.current++; wanted.current = id; navigating.current = true; snapshot.current = null; rejection.current = ''; setCommandRecovery(null); setCurrent(null); }
    setLoading(true); setError('');
    const isCurrent = () => mounted.current && live.current.key === bound.key && live.current.userId === userId && generation === readEpoch.current;
    try {
      let targetId = id, readResult: WorkspaceReadResult;
      const initialReadPromise = readWorkspace(targetId ? BASE + '/' + encodeURIComponent(targetId) : BASE + '/default', bound, targetId, { signal: controller.signal });
      const parallelListPromise = !fallbackMissingSelection
        ? fetchWorkspaceList(bound, controller.signal).then(
            items => ({ ok: true as const, items }),
            (listFailure: unknown) => ({ ok: false as const, error: listFailure }),
          )
        : null;
      try { readResult = await initialReadPromise; }
      catch (failure) {
        if (!fallbackMissingSelection || !targetId || !(failure instanceof RequestError) || failure.status !== 404 || !isCurrent() || controller.signal.aborted) {
          throw failure;
        }
        forgetSelection(bound); targetId = undefined; wanted.current = undefined;
        readResult = await readWorkspace(BASE + '/default', bound, undefined, { signal: controller.signal });
      }
      if (!isCurrent()) {
        if (parallelListPromise) controller.abort();
        return;
      }
      const value = commitWorkspaceRead(readResult, bound, userId, targetId); wanted.current = value.id; rememberSelection(value.id, bound);
      if (parallelListPromise) {
        const listOutcome = await parallelListPromise;
        if (!isCurrent() || controller.signal.aborted) return;
        if (listOutcome.ok) {
          setWorkspaces(listOutcome.items);
        } else {
          recheckSessionOnUnauthorized(listOutcome.error, bound);
          setError(listOutcome.error instanceof Error ? listOutcome.error.message : '公司列表读取失败');
        }
      } else {
        try {
          await refreshWorkspaceList(bound, controller.signal, isCurrent);
        } catch (listFailure) {
          if (isCurrent() && !controller.signal.aborted) {
            recheckSessionOnUnauthorized(listFailure, bound);
            setError(listFailure instanceof Error ? listFailure.message : '公司列表读取失败');
          }
        }
      }
    } catch (failure) {
      if (isCurrent() && !controller.signal.aborted) {
        if (failure instanceof RequestError && [401,403,404].includes(failure.status)) {
          snapshot.current = null; setCurrent(null);
          if (id) { latest.current.delete(id); invalidateEtagForWorkspace(id); setWorkspaces(previous => previous.filter(item => item.id !== id)); }
          else etagCache.current.delete(workspaceEtagCacheKey(bound, BASE + '/default'));
        }
        recheckSessionOnUnauthorized(failure, bound);
        setError(failure instanceof Error ? failure.message : '公司读取失败');
      }
      if (!controller.signal.aborted) controller.abort();
    }
    finally { if (isCurrent()) { navigating.current = false; setLoading(false); const waiting = pendingCreateRef.current; if (waiting) setError(previous => previous || createNotice(waiting)); } }
  }, [assertIdentity, readWorkspace, commitWorkspaceRead, fetchWorkspaceList, refreshWorkspaceList, invalidateEtagForWorkspace, rememberSelection, forgetSelection, recheckSessionOnUnauthorized]);
  React.useEffect(() => {
    activeScope.current = authority;
    bindBusinessClock(undefined);
    mounted.current = true; scopeEpoch.current++; readEpoch.current++; readController.current?.abort();
    snapshot.current = null; latest.current.clear(); etagCache.current.clear(); lastSyncActivityAt.current = 0; wanted.current = undefined; navigating.current = false; mutation.current = null;
    rejection.current = ''; authRecheckInFlight.current = null; lastAuthRecheckAt.current = 0;
    setCurrent(null); setWorkspaces([]); setArchivedWorkspaces([]); setError(''); setSaving(false); setCommandRecovery(null); publishPending(null); publishCreate(null);
    // 首次登录 / 重置后须先改密：改密前服务端拒绝业务接口，改密完成（mustChangePassword 变化）后再读取公司。
    if (authority.status === 'authenticated' && authority.userId && !(session.user?.platformRole === 'platform_admin' && !session.user.roleIds?.length) && !session.user?.platformCompany && !session.user?.mustChangePassword) {
      let restored: Pending | null = null;
      let selected: string | undefined;
      let recoveryError = '';
      try { const raw = localStorage.getItem(recoveryStorageKey('pending', authority)); if (raw) restored = readPending(raw, authority.userId); }
      catch (failure) { recoveryError = failure instanceof Error ? failure.message : '本机恢复记录不可读'; }
      try { const raw = localStorage.getItem(recoveryStorageKey('pending-create', authority)); if (raw) publishCreate(readPendingCreate(raw, authority.userId)); }
      catch (failure) { recoveryError = failure instanceof Error ? failure.message : '本机创建恢复记录不可读'; }
      try {
        const raw = localStorage.getItem(recoveryStorageKey('selected-workspace', authority));
        if (raw && nonempty(raw) && raw === raw.trim() && raw.length <= 120) selected = raw;
        else if (raw) forgetSelection(authority);
      } catch { recoveryError = '本机公司选择不可读，请重新选择公司'; }
      if (authority.companyId) {
        // One shared workspace per company: resolve the authenticated company before inspecting legacy recovery.
        // A user can belong to multiple companies; another company's unresolved request must remain inert here.
        let legacy: Pending | null = null;
        try { const raw = localStorage.getItem('bambook.mist.pending:' + authority.userId); if (raw) legacy = readPending(raw, authority.userId); }
        catch { /* Keep unknown legacy data; do not bind it to the currently selected company. */ }
        publishPending(restored);
        void load(authority, undefined, true).then(() => {
          if (!mounted.current || live.current.key !== authority.key || live.current.userId !== authority.userId || live.current.status !== 'authenticated') return;
          if (pendingRef.current !== restored) return;
          const workspaceId = snapshot.current?.id;
          let candidate: Pending | null = workspaceId
            ? (restored?.workspaceId === workspaceId ? restored : null)
            : restored;
          // A failed/superseded read can leave no workspace. Missing legacy data must never
          // compare equal to that missing ID and become a literal "null" recovery record.
          if (!restored && pendingRef.current === null && legacy && workspaceId && legacy.workspaceId === workspaceId) {
            candidate = legacy;
            try {
              localStorage.setItem(recoveryStorageKey('pending', authority), JSON.stringify(legacy));
              localStorage.removeItem('bambook.mist.pending:' + authority.userId);
            } catch { recoveryError = '原请求已保留，本机恢复记录暂未迁移，请先核对。'; }
          }
          if (candidate !== pendingRef.current) publishPending(candidate);
          if (recoveryError) setError(previous => previous || recoveryError);
        });
      } else {
        // An unresolved command must reopen its exact workspace before recovery.
        const lifecycle=restored&&(restored.kind==='archive'||restored.kind==='restore');
        // Company sessions resolve their current shared default on sign-in, not a legacy personal cache.
        // Pending writes still reopen their exact source so they can be reconciled safely.
        const initialId = lifecycle ? selected : restored?.workspaceId ?? (session.user?.companyId ? undefined : selected);
        publishPending(restored); void load(authority, initialId, true, !!lifecycle||!restored && !!selected).finally(() => {
          if (recoveryError && mounted.current && live.current.key === authority.key && live.current.userId === authority.userId && live.current.status === 'authenticated') setError(previous => previous || recoveryError);
        });
      }
    } else setLoading(authority.status === 'loading');
    return () => { mounted.current = false; scopeEpoch.current++; readEpoch.current++; readController.current?.abort(); etagCache.current.clear(); lastSyncActivityAt.current = 0; authRecheckInFlight.current = null; lastAuthRecheckAt.current = 0; mutation.current = null; };
  }, [authority.key, authority.userId, authority.status, session.user?.mustChangePassword, load, publishPending, publishCreate, forgetSelection]);

  /**
   * 后台同步：前台每 15 秒查版本，后台最多每分钟查一次；有更新才静默读取完整内容。
   * 不打断正在进行的保存、切换或待核对的请求；读到的内容经结构共享并入，没变的记录引用不变。
   * 这样多人同时办公时，本页看到的版本始终接近最新，保存时极少因“落后太多”被要求刷新。
   */
  React.useEffect(() => {
    if (authority.status !== 'authenticated' || !authority.userId || !boundWorkspaceId) return;
    const bound = authority, workspaceId = boundWorkspaceId, epoch = boundEpoch;
    const syncController = new AbortController();
    let busy = false, stopped = false, lastHiddenSync = -Infinity;
    const quiet = () => stopped || syncController.signal.aborted || !mounted.current || navigating.current || !!mutation.current || !!pendingRef.current || !!pendingCreateRef.current
      || epoch !== scopeEpoch.current || snapshot.current?.id !== workspaceId || live.current.key !== bound.key || live.current.userId !== bound.userId || live.current.status !== 'authenticated';
    const sync = async (fromWake = false) => {
      if (busy || quiet()) return;
      if (fromWake && Date.now() - lastSyncActivityAt.current < MIST_WAKE_COOLDOWN_MS) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        if (!canPlayNotificationSound()) return;
        if (Date.now() - lastHiddenSync < 60_000) return;
        lastHiddenSync = Date.now();
      }
      busy = true;
      try {
        const known = snapshot.current!.revision, generation = readEpoch.current;
        const head = await request(BASE + '/' + encodeURIComponent(workspaceId) + '/revision', { signal: syncController.signal });
        if (!Number.isSafeInteger(head?.revision)) return;
        const currentRevision = snapshot.current?.revision;
        if (quiet() || generation !== readEpoch.current || currentRevision === undefined || head.revision < currentRevision) return;
        lastSyncActivityAt.current = Date.now();
        if (head.revision <= known) return;
        const readResult = await readWorkspace(BASE + '/' + encodeURIComponent(workspaceId), bound, workspaceId, { signal: syncController.signal });
        if (quiet() || generation !== readEpoch.current) return;
        const previous = snapshot.current;
        const next = commitWorkspaceRead(readResult, bound, bound.userId!, workspaceId);
        // Sound is advisory and must not interrupt workspace synchronization.
        try {
          if (previous && next.revision > previous.revision && canPlayNotificationSound()) {
            const ids = newAudibleNotices(previous.state, next.state, view => !!canAccessView.current?.(view as Parameters<typeof session.canAccessView>[0]), {
              me: bound.userId,
              can: perm => Boolean(hasPermissionRef.current?.(perm)),
              hiddenSections: next.access?.hidden?.map(section => section.key),
            });
            if (markNoticeSounds(JSON.stringify([bound.userId, workspaceId]), ids)) playNotificationSound();
          }
        } catch { /* Do not interfere with data synchronization. */ }
      } catch (failure) {
        // 后台同步失败默认不打扰当前操作，但 HTTP 401 代表会话已失效，交由会话层去重核验并平滑退登。
        if (!stopped) recheckSessionOnUnauthorized(failure, bound);
      }
      finally { busy = false; }
    };
    const timer = setInterval(() => { void sync(false); }, MIST_SYNC_INTERVAL_MS);
    const onFocus = () => { void sync(true); };
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') void sync(true);
    };
    window.addEventListener('focus', onFocus); document.addEventListener('visibilitychange', onVisibilityChange);
    return () => { stopped = true; syncController.abort(); clearInterval(timer); window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onVisibilityChange); };
  }, [authority.key, authority.userId, authority.status, boundWorkspaceId, boundEpoch, readWorkspace, commitWorkspaceRead, recheckSessionOnUnauthorized]);

  const lock = React.useCallback(() => {
    if (mutation.current) throw new RequestError('已有操作正在保存，请稍候');
    const token = Symbol('mist-mutation'); mutation.current = token; setSaving(true); return token;
  }, []);
  const unlock = React.useCallback((token: symbol, bound: Authority) => {
    if (mutation.current === token && mounted.current && live.current.key === bound.key) { mutation.current = null; setSaving(false); }
  }, []);
  const perform = React.useCallback(async (intent: Pending, body: BodyInit, bound: Authority): Promise<MistRunReceipt> => {
    const restoring = pendingRef.current?.requestId === intent.requestId;
    const operationEpoch = scopeEpoch.current;
    persist(intent, bound); setError('');
    try {
      const data = await request(BASE + '/' + encodeURIComponent(intent.workspaceId) + (intent.kind === 'upload' ? '/files' : intent.kind === 'member' ? '/members' : '/commands'), { method: 'POST', body });
      assertIdentity(bound);
      const acknowledged = receipt(data.receipt, intent), value = envelope(data.workspace, bound.userId!, intent.workspaceId);
      validateReceiptState(value, acknowledged, intent);
      // Other tabs of this same account should not announce the user's own command.
      try {
        if (snapshot.current?.id === intent.workspaceId) {
          const oldIds = new Set(snapshot.current.state.notifications.map(item => item.id));
          markNoticeSounds(JSON.stringify([bound.userId, intent.workspaceId]), value.state.notifications.filter(item => !oldIds.has(item.id)).map(item => item.id));
        }
      } catch { /* Sound deduplication cannot affect a successful receipt. */ }
      put(value, bound); clearPending(bound); return acknowledged;
    } catch (failure) {
      if (mounted.current && live.current.key === bound.key && live.current.userId === bound.userId && live.current.status === 'authenticated') {
        const known = reauthRejected(failure) || failure instanceof RequestError && failure.status >= 400 && failure.status < 500 && ![408, 429].includes(failure.status) && failure.code !== 'REQUEST_CONFLICT' && (!restoring || failure.status === 400 || failure.status === 422);
        if (known) clearPending(bound);
        recheckSessionOnUnauthorized(failure, bound);
        const message = (failure instanceof Error ? failure.message : '保存失败') + (known ? '' : '；结果尚未确认，请核对原请求');
        const refreshConflict = known && failure instanceof RequestError && failure.status === 409 && failure.code === 'REVISION_CONFLICT'
          && !pendingRef.current && !pendingCreateRef.current && !navigating.current && scopeEpoch.current === operationEpoch && snapshot.current?.id === intent.workspaceId;
        if (refreshConflict) {
          // The rejected command is not replayed. Keep the current page mounted while
          // adopting the latest source revision for the user's next explicit save.
          const priorGeneration = readEpoch.current;
          const generation = priorGeneration + 1;
          try {
            await load(bound, intent.workspaceId);
          } catch {
            // Refresh failures must never mask the original 409 conflict error.
          }
          if (mounted.current && live.current.key === bound.key && live.current.userId === bound.userId && live.current.status === 'authenticated'
            && scopeEpoch.current === operationEpoch && (readEpoch.current === generation || readEpoch.current === priorGeneration) && snapshot.current?.id === intent.workspaceId && !pendingRef.current && !pendingCreateRef.current) setError(message);
        } else setError(message);
        rejection.current = known ? message : '';
      }
      throw failure;
    }
  }, [persist, assertIdentity, put, clearPending, load, recheckSessionOnUnauthorized]);
  const refresh = React.useCallback(async () => {
    assertIdentity(authority);
    if (boundEpoch !== scopeEpoch.current || navigating.current) throw new RequestError('公司正在切换，请稍候');
    await load(authority, boundWorkspaceId ?? wanted.current);
  }, [authority.key, authority.userId, authority.status, boundEpoch, boundWorkspaceId, assertIdentity, load]);
  const readArchived=React.useCallback(async(bound:Authority)=>{
    assertIdentity(bound);const data=await request(BASE+'/archived');assertIdentity(bound);
    if(!Array.isArray(data.workspaces)||data.workspaces.some((row:any)=>!nonempty(row.id)||!nonempty(row.name)||!Number.isSafeInteger(row.revision)||!nonempty(row.archivedAt)))throw new RequestError('回收站响应不完整');
    setArchivedWorkspaces(data.workspaces);
  },[assertIdentity]);
  const adoptLifecycle=React.useCallback(async(data:any,intent:Pending,bound:Authority)=>{
    assertIdentity(bound);const acknowledged=receipt(data.receipt,intent);
    if(acknowledged.result.workspaceId!==intent.workspaceId||acknowledged.result.action!==intent.kind)throw new RequestError('公司操作回执来源不一致');
    const value=envelope(data.workspace,bound.userId!);
    if(intent.kind==='archive'){latest.current.delete(intent.workspaceId);invalidateEtagForWorkspace(intent.workspaceId);}
    readEpoch.current++;readController.current?.abort();
    scopeEpoch.current++;wanted.current=value.id;put(value,bound);rememberSelection(value.id,bound);clearPending(bound);
    try{await refreshWorkspaceList(bound);}catch(failure){if(mounted.current&&live.current.key===bound.key)setError(failure instanceof Error?failure.message:'公司列表读取失败');}
    try{await readArchived(bound);}catch(failure){if(mounted.current&&live.current.key===bound.key)setError(failure instanceof Error?failure.message:'回收站读取失败');}
    return acknowledged;
  },[assertIdentity,invalidateEtagForWorkspace,put,rememberSelection,clearPending,refreshWorkspaceList,readArchived]);
  const performLifecycle=React.useCallback(async(intent:Pending,bound:Authority)=>{
    const restoring=pendingRef.current?.requestId===intent.requestId;persist(intent,bound);setError('');
    try{const data=await request(BASE+'/'+encodeURIComponent(intent.workspaceId)+'/'+intent.kind,{method:'POST',body:JSON.stringify({requestId:intent.requestId,expectedRevision:intent.expectedRevision})});return await adoptLifecycle(data,intent,bound);}
    catch(failure){
      if(mounted.current&&live.current.key===bound.key&&live.current.userId===bound.userId&&live.current.status==='authenticated'){
        const known=!restoring&&failure instanceof RequestError&&failure.status>=400&&failure.status<500&&![408,429].includes(failure.status)&&failure.code!=='REQUEST_CONFLICT';
        if(known)clearPending(bound);
        recheckSessionOnUnauthorized(failure,bound);
        setError((failure instanceof Error?failure.message:'公司操作失败')+(known?'':'；请核对原请求'));
      }
      throw failure;
    }
  },[persist,adoptLifecycle,clearPending,recheckSessionOnUnauthorized]);
  const refreshArchived=React.useCallback(async()=>{try{await readArchived(authority);}catch(failure){recheckSessionOnUnauthorized(failure,authority);if(live.current.key===authority.key)setError(failure instanceof Error?failure.message:'回收站读取失败');throw failure;}},[authority.key,authority.userId,authority.status,readArchived,recheckSessionOnUnauthorized]);
  const changeMember=React.useCallback(async(action:'add'|'remove',account:string)=>{
    assertSource(authority,boundEpoch,boundWorkspaceId);if(pendingRef.current||pendingCreateRef.current||navigating.current)throw new RequestError('请先核对未完成操作');
    const row=snapshot.current;if(!row||row.access?.canManageMembers!==true)throw new RequestError('只有公司所有者可以授权其他账号');
    if(!['add','remove'].includes(action)||!nonempty(account)||account.trim().length>200)throw new RequestError('请选择授权操作和有效账号');
    const token=lock();
    try{const intent:Pending={workspaceId:row.id,requestId:crypto.randomUUID(),expectedRevision:row.revision,actorId:authority.userId,kind:'member',action,account:account.trim()};
      await perform(intent,JSON.stringify({requestId:intent.requestId,expectedRevision:intent.expectedRevision,action:intent.action,account:intent.account}),authority);}
    finally{unlock(token,authority);}
  },[authority.key,authority.userId,authority.status,boundEpoch,boundWorkspaceId,assertSource,lock,perform,unlock]);
  const mail=React.useCallback(async(action:MistMailAction,options?:{signal?:AbortSignal}):Promise<MistMailResult>=>{
    assertSource(authority,boundEpoch,boundWorkspaceId);
    if(pendingCreateRef.current)throw new RequestError(createNotice(pendingCreateRef.current));
    if(pendingRef.current)throw new RequestError('存在待核对的操作，请先核对原请求结果');
    const ws=encodeURIComponent(boundWorkspaceId!),id=(value:string)=>encodeURIComponent(value);
    const signal=options?.signal??('signal' in action?action.signal:undefined);
    const call:{path:string;method:string;body?:unknown}=action.kind==='bind'?{path:'accounts/'+id(action.accountId)+'/credential',method:'PUT',body:{password:action.password}}
      :action.kind==='disconnect'?{path:'accounts/'+id(action.accountId)+'/credential',method:'DELETE'}
      :action.kind==='sync'?{path:'accounts/'+id(action.accountId)+'/sync',method:'POST',body:{}}
      :action.kind==='analyze'?{path:'messages/'+id(action.messageId)+'/analyze',method:'POST',body:{consent:action.consent}}
      :action.kind==='send'?{path:'sends',method:'POST',body:{requestKey:action.requestKey,...(action.draftId?{draftId:action.draftId}:{}),...(action.input?{input:action.input}:{}),...(action.forwardOfId?{forwardOfId:action.forwardOfId}:{})}}
      :action.kind==='retry'?{path:'sends/'+id(action.sendId)+'/retry',method:'POST',body:action.confirmUnknown?{confirmUnknown:true}:{}}
      :{path:'sends/'+id(action.sendId)+'/verify',method:'POST',body:{}};
    if(action.kind==='send'&&(!mailRequestKey(action.requestKey)||!object(action.input)||!nonempty(action.input.accountId)))throw new RequestError('发送内容不完整，请重新核对后发送');
    // Model inference holds no client-wide mutation lock; the server commits a source-bound draft atomically.
    const token=action.kind==='analyze'?null:lock();
    // 只有发送意图会存本机（收件人/正文属于本人待发内容）；绑定密码等凭据动作从不持久。
    const intent:Pending|null=action.kind==='send'?{workspaceId:boundWorkspaceId!,requestId:action.requestKey,expectedRevision:snapshot.current!.revision,actorId:authority.userId,kind:'mail-send',mail:JSON.parse(JSON.stringify({requestKey:action.requestKey,...(action.draftId?{draftId:action.draftId}:{}),...(action.forwardOfId?{forwardOfId:action.forwardOfId}:{}),input:action.input}))}:null;
    try{
      if(intent)persist(intent,authority);
      const data=await request(BASE+'/'+ws+'/email/'+call.path,{method:call.method,...(call.body!==undefined?{body:JSON.stringify(call.body)}:{}),...(signal?{signal}:{})});
      assertSource(authority,boundEpoch,boundWorkspaceId);const value=envelope(data.workspace,authority.userId!,boundWorkspaceId);
      if(intent)writeMailClaim(authority.userId!,mailSendAcknowledged(data,value,intent,authority.userId!));
      put(value,authority);if(intent)clearPending(authority);
      return { ...(typeof value.revision === 'number' ? { revision: value.revision } : {}), ...(data.sync?{sync:data.sync}:{}),...(data.send?{send:data.send}:{}),...(data.persisted===false?{persisted:false}:{})};
    }catch(failure){
      recheckSessionOnUnauthorized(failure,authority);
      if(intent&&(pendingRef.current as Pending|null)?.requestId===intent.requestId&&mounted.current&&live.current.key===authority.key&&live.current.userId===authority.userId){
        if(mailReviewCode(failure)){holdForReview(intent,(failure as Error).message,authority);if(live.current.key===authority.key&&scopeEpoch.current===boundEpoch&&snapshot.current?.id===boundWorkspaceId)await load(authority,boundWorkspaceId).catch(()=>undefined);throw failure;}
        if(mailSendSettled(failure))clearPending(authority);
        else{const message=(failure instanceof Error?failure.message:'发送未完成');const unsure=message.includes('发送结果尚未确认')?message:message+'；发送结果尚未确认，请核对原请求';if(live.current.key===authority.key&&scopeEpoch.current===boundEpoch&&snapshot.current?.id===boundWorkspaceId)await load(authority,boundWorkspaceId).catch(()=>undefined);throw new RequestError(unsure,failure instanceof RequestError?failure.status:0,failure instanceof RequestError?failure.code:undefined);}
      }
      const callerAborted=Boolean(signal?.aborted)||(failure as {name?:unknown})?.name==='AbortError';
      if(!callerAborted&&live.current.key===authority.key&&scopeEpoch.current===boundEpoch&&snapshot.current?.id===boundWorkspaceId)await load(authority,boundWorkspaceId).catch(()=>undefined);
      throw failure;
    }finally{if(token)unlock(token,authority);}
  },[authority.key,authority.userId,authority.status,boundEpoch,boundWorkspaceId,assertSource,lock,load,put,unlock,persist,clearPending,holdForReview,recheckSessionOnUnauthorized]);
  const dismissError = React.useCallback((message:string)=>{
    if(live.current.key!==authority.key||live.current.userId!==authority.userId||live.current.status!=='authenticated'||scopeEpoch.current!==boundEpoch||snapshot.current?.id!==boundWorkspaceId||pendingRef.current||pendingCreateRef.current)return;
    setError(current=>current===message?'':current);
  },[authority.key,authority.userId,boundEpoch,boundWorkspaceId]);
  const run = React.useCallback(async (command: MistCommand, options?: { reauth?: { password: string }; signature?: { svg: string }; expectedRevision?: number }) => {
    assertSource(authority, boundEpoch, boundWorkspaceId);
    // Editors can bind a command to the same source snapshot they validated,
    // rather than silently adopting a revision received between render and submit.
    const expectedRevision=options?.expectedRevision??snapshot.current!.revision;
    if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0||expectedRevision>snapshot.current!.revision)throw new RequestError('编辑版本无效，请重新打开后核对');
    if (pendingCreateRef.current) throw new RequestError(createNotice(pendingCreateRef.current));
    if (pendingRef.current) throw new RequestError('存在待核对的操作，请先核对原请求结果');
    const token = lock();
    try {
      const intent: Pending = { workspaceId: boundWorkspaceId!, requestId: crypto.randomUUID(), expectedRevision, actorId: authority.userId, kind: 'command', command: JSON.parse(JSON.stringify(command)), ...(options?.signature ? { signature: { svg: options.signature.svg } } : {}) };
      const audible = !['settings.update','notification.read','notification.readAll','email.flag','email.move'].includes(command.type);
      try{const result=await perform(intent, JSON.stringify({ requestId: intent.requestId, expectedRevision: intent.expectedRevision, command: intent.command, ...(intent.signature ? { signature: intent.signature } : {}), ...(options?.reauth && command.type === 'agent.proposal.confirm' ? { reauth: { password: options.reauth.password } } : {}) }), authority); if(audible)playFeedbackSound('success');return result;}
      catch(failure){
        if(audible)playFeedbackSound('failure');
        // Forms retain the exact unresolved command identity, even if React batches away the saving frame.
        if(failure instanceof Error&&(pendingRef.current as Pending|null)?.requestId===intent.requestId)Object.assign(failure,{mistPendingCommand:{workspaceId:intent.workspaceId,requestId:intent.requestId,actorId:authority.userId!}});
        throw failure;
      }
    } finally { unlock(token, authority); }
  }, [authority.key, authority.userId, authority.status, boundEpoch, boundWorkspaceId, assertSource, lock, perform, unlock]);
  const uploadFile = React.useCallback(async (file: File,options?:MistUploadOptions) => {
    assertSource(authority, boundEpoch, boundWorkspaceId);
    const claimId=uploadTarget(options);
    if (pendingCreateRef.current) throw new RequestError(createNotice(pendingCreateRef.current));
    if (!file.size || file.size > 50 * 1024 * 1024) throw new RequestError('请上传一个不超过50MiB的实际文件');
    const token = lock();
    try {
      const digest = await fileDigest(file); assertSource(authority, boundEpoch, boundWorkspaceId);
      const previous = pendingRef.current;
      if (previous && (previous.kind !== 'upload' || previous.workspaceId !== boundWorkspaceId || previous.claimId!==claimId || previous.file?.name !== file.name || previous.file?.size !== file.size || previous.file.sha256 && previous.file.sha256 !== digest)) throw new RequestError('所选附件或案件目标与原上传不同，请先核对原上传结果');
      if (previous && !previous.file?.sha256) throw new RequestError('原上传记录缺少内容摘要，请先核对原上传回执，不能仅凭文件名重传');
      const intent: Pending = previous ?? { workspaceId: boundWorkspaceId!, requestId: crypto.randomUUID(), expectedRevision: snapshot.current!.revision, actorId: authority.userId, kind: 'upload', file: { name: file.name, size: file.size, sha256: digest },...(claimId===undefined?{}:{claimId}) };
      const form = new FormData(); form.append('file', file); form.append('requestId', intent.requestId); form.append('expectedRevision', String(intent.expectedRevision));
      if(intent.claimId!==undefined)form.append('claimId',intent.claimId);
      const acknowledged = await perform(intent, form, authority);
      const found = snapshot.current?.state.files.find(item => item.id === (acknowledged.result.fileId || acknowledged.result.id));
      if (!found) throw new RequestError('附件回执没有对应已保存的文件');
      return { ...found, url: BASE + '/' + encodeURIComponent(intent.workspaceId) + '/files/' + encodeURIComponent(found.id) };
    } finally { unlock(token, authority); }
  }, [authority.key, authority.userId, authority.status, boundEpoch, boundWorkspaceId, assertSource, lock, perform, unlock]);
  const fileUrl = React.useCallback((file: MistFile) => {
    assertSource(authority, boundEpoch, boundWorkspaceId);
    if (!snapshot.current?.state.files.some(item => item.id === file.id)) throw new RequestError('附件不属于本公司');
    return BASE + '/' + encodeURIComponent(boundWorkspaceId!) + '/files/' + encodeURIComponent(file.id);
  }, [authority.key, authority.userId, authority.status, boundEpoch, boundWorkspaceId, assertSource]);
  const readFile = React.useCallback(async (file: MistFile, options?: { signal?: AbortSignal }) => {
    const path = fileUrl(file);
    const blob = await runWithDeadline(options?.signal, WORKSPACE_READ_TIMEOUT_MS, '附件读取超时，请重试', async signal => {
      const response = await fetch(path, { headers: getAuthHeaders(), credentials: 'include', signal });
      if (!response.ok) {
        const failure = new RequestError('附件读取失败', response.status);
        recheckSessionOnUnauthorized(failure, authority);
        throw failure;
      }
      return response.blob();
    });
    assertSource(authority, boundEpoch, boundWorkspaceId);
    return blob;
  }, [authority.key, authority.userId, authority.status, boundEpoch, boundWorkspaceId, fileUrl, assertSource, recheckSessionOnUnauthorized]);
  const downloadFile = React.useCallback(async (file: MistFile) => {
    const blob = await readFile(file);
    downloadBlob(blob,file.name);
  }, [readFile]);
  const readTaskAttachment = React.useCallback(async (taskId: string, file: TaskAttachment, options?: { signal?: AbortSignal }) => {
    assertSource(authority,boundEpoch,boundWorkspaceId);
    const path = BASE + '/' + encodeURIComponent(boundWorkspaceId!) + '/agent-tasks/' + encodeURIComponent(taskId)
      + '/attachments/' + encodeURIComponent(file.id);
    const blob = await runWithDeadline(options?.signal, WORKSPACE_READ_TIMEOUT_MS, '附件读取超时，请重试', async signal => {
      const response = await fetch(path,{headers:getAuthHeaders(),credentials:'include',cache:'no-store',signal});
      if (!response.ok) {
        const failure = new RequestError('附件读取失败', response.status);
        recheckSessionOnUnauthorized(failure, authority);
        throw failure;
      }
      return response.blob();
    });
    assertSource(authority,boundEpoch,boundWorkspaceId);
    if (blob.size!==file.size) throw new RequestError('附件读取失败');
    return blob;
  },[authority.key,authority.userId,authority.status,boundEpoch,boundWorkspaceId,assertSource,recheckSessionOnUnauthorized]);
  const downloadTaskAttachment = React.useCallback(async (taskId:string,file:TaskAttachment) => {
    downloadBlob(await readTaskAttachment(taskId,file),file.name);
  },[readTaskAttachment]);
  const readCreditDocument = React.useCallback(async (creditId: string, versionId: string, draft: boolean) => {
    assertSource(authority, boundEpoch, boundWorkspaceId);
    if (!claimIdentifier(creditId) || !claimIdentifier(versionId)) throw new RequestError('CN 或版本编号无效');
    const path = BASE + '/' + encodeURIComponent(boundWorkspaceId!) + '/credits/' + encodeURIComponent(creditId) + '/versions/' + encodeURIComponent(versionId) + (draft ? '/preview.pdf' : '/document.pdf');
    const { blob, disposition } = await runWithDeadline(undefined, WORKSPACE_READ_TIMEOUT_MS, 'CN 原件读取超时，请重试', async signal => {
      const response = await fetch(path, { headers: getAuthHeaders(), credentials: 'include', signal });
      if (!response.ok) {
        let message = draft ? 'CN 草稿预览未完成' : '正式 CN 原件读取失败';
        try { const body = await response.json(); if (typeof body?.error?.message === 'string') message = body.error.message; } catch { /* Preserve the useful default when an upstream response is not JSON. */ }
        const failure = new RequestError(message, response.status);
        recheckSessionOnUnauthorized(failure, authority);
        throw failure;
      }
      if ((response.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase() !== 'application/pdf') throw new RequestError('服务未返回有效的 CN PDF，请核对文档生成结果');
      return { blob: await response.blob(), disposition: response.headers.get('Content-Disposition') ?? '' };
    });
    await creditPdfBytes(blob); assertSource(authority, boundEpoch, boundWorkspaceId);
    const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
    const fallbackName = sanitizeExportFilename(creditId + '-' + versionId + (draft ? '-DRAFT.pdf' : '.pdf'), 'document.pdf');
    let name = fallbackName;
    if (encoded) { try { name = sanitizeExportFilename(decodeURIComponent(encoded), fallbackName); } catch { /* Keep the safe identifier filename. */ } }
    downloadBlob(blob, name);
  }, [authority.key, authority.userId, authority.status, boundEpoch, boundWorkspaceId, assertSource, recheckSessionOnUnauthorized]);
  const prepareCreditDocument = React.useCallback((creditId: string, versionId: string) => readCreditDocument(creditId, versionId, true), [readCreditDocument]);
  const downloadCreditDocument = React.useCallback((creditId: string, versionId: string) => readCreditDocument(creditId, versionId, false), [readCreditDocument]);
  const issueCreditDocument = React.useCallback(async (creditId: string, versionId: string, correction?:CreditPrintCorrection) => {
    if (!claimIdentifier(creditId) || !claimIdentifier(versionId)) throw new RequestError('CN 或版本编号无效');
    if(correction&&(!claimIdentifier(correction.correctsPrintId)||!correction.reason.trim()))throw new RequestError('请填写更正原因并选择准确原件');
    return (await run({ type: 'platform.credit.issue', payload: { creditId, versionId,...(correction??{}) } })).result;
  }, [run]);
  const recover = React.useCallback(async (options?:{requestId:string;receiptOnly?:true}): Promise<MistRunReceipt | undefined> => {
    assertIdentity(authority);
    const intent = pendingRef.current; if (!intent) return;
    if(options&&(intent.kind!=='command'||intent.requestId!==options.requestId))return;
    if(intent.kind==='archive'||intent.kind==='restore'){
      if(intent.actorId&&intent.actorId!==authority.userId)throw new RequestError('待核对请求属于其他账号');const token=lock();setError('');
      try{let data:any;try{data=await request(BASE+'/'+encodeURIComponent(intent.workspaceId)+'/receipts/'+encodeURIComponent(intent.requestId));}catch(failure){if(failure instanceof RequestError&&failure.status===404)return await performLifecycle(intent,authority);throw failure;}
        const acknowledged=receipt(data.receipt,intent);let next:WorkspaceReadResult;const target=intent.kind==='restore'?intent.workspaceId:acknowledged.result.activeWorkspaceId;
        try{next=await readWorkspace(BASE+'/'+encodeURIComponent(String(target)),authority,String(target));}catch(failure){if(!(failure instanceof RequestError)||failure.status!==404)throw failure;next=await readWorkspace(BASE+'/default',authority);}
        return await adoptLifecycle({workspace:next.notModified?next.workspace:next.data.workspace,receipt:acknowledged},intent,authority);
      }catch(failure){recheckSessionOnUnauthorized(failure,authority);if(live.current.key===authority.key)setError(failure instanceof Error?failure.message:'原请求仍待核对');throw failure;}finally{unlock(token,authority);}
    }
    assertSource(authority, boundEpoch, boundWorkspaceId);
    if (intent.workspaceId !== boundWorkspaceId || intent.actorId && intent.actorId !== authority.userId) throw new RequestError('待核对请求属于其他账号或公司');
    if (intent.kind === 'mail-send') {
      // 已转待人工核对：不再自动核对、不再重放，避免把不相符的回执当成已发或触发重发。
      if (intent.mail!.review) throw new RequestError('这封邮件待人工核对：' + intent.mail!.review + '。系统不会把它算作已发送，也不会自动重发；请在已发送 / 待发送中核对后关闭本记录', 409, MAIL_MANUAL);
      const token = lock(); setError('');
      try {
        const claimed = readMailClaims(authority.userId!, intent.workspaceId).find(item => item.workspaceId === intent.workspaceId && item.requestKey === intent.requestId);
        if (claimed) {
          // 本机已结案（例如结案后、清理待核对记录前刷新或重启）：只读取本公司核对原回执，不再提交发送。
          const next = await readWorkspace(BASE + '/' + encodeURIComponent(intent.workspaceId), authority, intent.workspaceId); assertSource(authority, boundEpoch, boundWorkspaceId);
          const value = next.notModified ? next.workspace : envelope(next.data.workspace, authority.userId!, intent.workspaceId), row = ((value.state as any).email?.sends || []).find((item: any) => item?.id === claimed.sendId);
          mailSendAcknowledged({ send: { id: claimed.sendId, ...(claimed.alias ? { recoveredFor: intent.requestId } : {}) } }, value, intent, authority.userId!);
          const stored = commitWorkspaceRead(next, authority, authority.userId!, intent.workspaceId); clearPending(authority);
          return { requestId: intent.requestId, revision: stored.revision, result: { send: { id: claimed.sendId, status: row?.status, replayed: true, ...(claimed.alias ? { recovered: true, recoveredFor: intent.requestId } : {}) } } } as unknown as MistRunReceipt;
        }
        // 用原 requestKey 与原内容重放：服务端已登记则只返回原记录、不重复投递；从未收到则按已确认的原内容发送一次。
        const data = await request(BASE + '/' + encodeURIComponent(intent.workspaceId) + '/email/sends', { method: 'POST', body: mailSendBody(intent) });
        assertSource(authority, boundEpoch, boundWorkspaceId);
        const value = envelope(data.workspace, authority.userId!, intent.workspaceId);
        writeMailClaim(authority.userId!, mailSendAcknowledged(data, value, intent, authority.userId!));
        put(value, authority); clearPending(authority);
        return { requestId: intent.requestId, revision: value.revision, result: { send: data.send } } as unknown as MistRunReceipt;
      } catch (failure) {
        recheckSessionOnUnauthorized(failure, authority);
        if (mounted.current && live.current.key === authority.key && live.current.userId === authority.userId && live.current.status === 'authenticated' && pendingRef.current?.requestId === intent.requestId) {
          if (mailReviewCode(failure)) holdForReview(intent, (failure as Error).message, authority);
          else if (mailSendSettled(failure)) clearPending(authority);
        }
        if (mailReviewCode(failure)) throw failure;
        // 由调用页面展示（邮箱页有专门的核对横幅）；不写入全局读取错误，避免误报“邮箱未读取”。
        const message = failure instanceof Error ? failure.message : '发送结果仍待核对';
        throw mailSendSettled(failure) || message.includes('发送结果尚未确认') ? failure : new RequestError(message + '；发送结果尚未确认，请稍后再核对', failure instanceof RequestError ? failure.status : 0, failure instanceof RequestError ? failure.code : undefined);
      } finally { unlock(token, authority); }
    }
    const token = lock(); setError('');
    const recovered=(acknowledged:MistRunReceipt)=>{
      assertSource(authority,boundEpoch,boundWorkspaceId);
      if(intent.kind==='command')setCommandRecovery({workspaceId:intent.workspaceId,requestId:intent.requestId,actorId:authority.userId!,revision:acknowledged.revision,...(typeof acknowledged.result.id==='string'?{resultId:acknowledged.result.id}:{})});
      return acknowledged;
    };
    try {
      let data: any;
      try { data = await request(BASE + '/' + encodeURIComponent(intent.workspaceId) + '/receipts/' + encodeURIComponent(intent.requestId)); }
      catch (failure) {
        assertSource(authority, boundEpoch, boundWorkspaceId);
        if (options?.receiptOnly&&failure instanceof RequestError&&failure.status===404) return;
        if (failure instanceof RequestError && failure.status === 404 && intent.kind === 'command') return recovered(await perform(intent, JSON.stringify({ requestId: intent.requestId, expectedRevision: intent.expectedRevision, command: intent.command, ...(intent.signature ? { signature: intent.signature } : {}) }), authority));
        if (failure instanceof RequestError && failure.status === 404 && intent.kind === 'member') return await perform(intent, JSON.stringify({ requestId: intent.requestId, expectedRevision: intent.expectedRevision, action: intent.action, account: intent.account }), authority);
        throw failure;
      }
      assertSource(authority, boundEpoch, boundWorkspaceId); const acknowledged = receipt(data.receipt, intent);
      const next = await readWorkspace(BASE + '/' + encodeURIComponent(intent.workspaceId), authority, intent.workspaceId); assertSource(authority, boundEpoch, boundWorkspaceId);
      const value = next.notModified ? next.workspace : envelope(next.data.workspace, authority.userId!, intent.workspaceId);
      validateReceiptState(value, acknowledged, intent);
      commitWorkspaceRead(next, authority, authority.userId!, intent.workspaceId); clearPending(authority); return recovered(acknowledged);
    } catch (failure) {
      recheckSessionOnUnauthorized(failure, authority);
      if (mounted.current && live.current.key === authority.key && live.current.userId === authority.userId && live.current.status === 'authenticated') setError(failure instanceof Error ? failure.message : '原请求仍待核对');
      throw failure;
    } finally { unlock(token, authority); }
  }, [authority.key, authority.userId, authority.status, boundEpoch, boundWorkspaceId, assertIdentity,assertSource, lock, perform,performLifecycle,adoptLifecycle, put, readWorkspace, commitWorkspaceRead, clearPending, unlock, holdForReview, recheckSessionOnUnauthorized]);
  const closeMailReview = React.useCallback(async () => {
    assertIdentity(authority);
    const intent = pendingRef.current;
    if (!intent || intent.kind !== 'mail-send' || !intent.mail?.review) throw new RequestError('没有待人工核对的发送记录');
    if (intent.actorId && intent.actorId !== authority.userId) throw new RequestError('待核对请求属于其他账号');
    // 只关闭本机待核对记录，不提交、不重发；不写入结案登记（没有可认领的回执）。
    clearPending(authority);
  }, [authority.key, authority.userId, authority.status, assertIdentity, clearPending]);
  const discardPending = React.useCallback(async () => {
    assertIdentity(authority);
    const intent = pendingRef.current; if (!intent) return;
    if (intent.kind === 'mail-send') throw new RequestError('邮件发送记录请在邮箱页面核对后关闭');
    if (intent.actorId && intent.actorId !== authority.userId) throw new RequestError('待核对请求属于其他账号');
    if (intent.kind !== 'archive' && intent.kind !== 'restore' && boundWorkspaceId && intent.workspaceId !== boundWorkspaceId) {
      throw new RequestError('待核对请求属于其他账号或公司');
    }
    const token = lock(); setError('');
    try {
      let data: any;
      try { data = await request(BASE + '/' + encodeURIComponent(intent.workspaceId) + '/receipts/' + encodeURIComponent(intent.requestId)); }
      catch (failure) {
        if (failure instanceof RequestError && failure.status === 404) {
          clearPending(authority); setError('');
          if (intent.workspaceId === boundWorkspaceId) await load(authority, intent.workspaceId);
          return;
        }
        throw failure;
      }
      assertIdentity(authority);
      const acknowledged = receipt(data.receipt, intent);
      if (intent.kind === 'archive' || intent.kind === 'restore') {
        const target = intent.kind === 'restore' ? intent.workspaceId : acknowledged.result.activeWorkspaceId;
        let next: WorkspaceReadResult;
        try { next = await readWorkspace(BASE + '/' + encodeURIComponent(String(target)), authority, String(target)); } catch (failure) { if (!(failure instanceof RequestError) || failure.status !== 404) throw failure; next = await readWorkspace(BASE + '/default', authority); }
        await adoptLifecycle({ workspace: next.notModified ? next.workspace : next.data.workspace, receipt: acknowledged }, intent, authority);
        return;
      }
      assertSource(authority, boundEpoch, boundWorkspaceId);
      if (intent.workspaceId !== boundWorkspaceId) throw new RequestError('待核对请求属于其他账号或公司');
      const next = await readWorkspace(BASE + '/' + encodeURIComponent(intent.workspaceId), authority, intent.workspaceId);
      assertSource(authority, boundEpoch, boundWorkspaceId);
      const value = next.notModified ? next.workspace : envelope(next.data.workspace, authority.userId!, intent.workspaceId);
      validateReceiptState(value, acknowledged, intent);
      commitWorkspaceRead(next, authority, authority.userId!, intent.workspaceId);
      clearPending(authority);
      if (intent.kind === 'command') {
        setCommandRecovery({
          workspaceId: intent.workspaceId,
          requestId: intent.requestId,
          actorId: authority.userId!,
          revision: acknowledged.revision,
          ...(typeof acknowledged.result.id === 'string' ? { resultId: acknowledged.result.id } : {}),
        });
      }
    } catch (failure) {
      recheckSessionOnUnauthorized(failure, authority);
      if (mounted.current && live.current.key === authority.key && live.current.userId === authority.userId && live.current.status === 'authenticated') setError(failure instanceof Error ? failure.message : '无法确认原请求状态');
      throw failure;
    } finally { unlock(token, authority); }
  }, [authority.key, authority.userId, authority.status, boundEpoch, boundWorkspaceId, assertIdentity, assertSource, lock, clearPending, load, adoptLifecycle, readWorkspace, commitWorkspaceRead, unlock, recheckSessionOnUnauthorized]);
  const switchWorkspace = React.useCallback(async (id: string) => {
    assertIdentity(authority);
    if (mutation.current || pendingRef.current || pendingCreateRef.current) throw new RequestError('请先核对未完成操作');
    if (!nonempty(id)) throw new RequestError('请选择有效公司');
    await load(authority, id, true);
  }, [authority.key, authority.userId, authority.status, assertIdentity, load]);
  const createWorkspace = React.useCallback(async (name: string, seed: 'demo' | 'empty' = 'empty') => {
    assertIdentity(authority);
    if (pendingRef.current || navigating.current || boundEpoch !== scopeEpoch.current) throw new RequestError('请先核对当前操作或在本公司重试');
    const normalizedName = name.trim();
    if (!normalizedName || normalizedName.length > 120 || !['demo', 'empty'].includes(seed)) throw new RequestError('请输入有效公司名称和初始方式');
    const previous = pendingCreateRef.current;
    if (previous && (previous.name !== normalizedName || previous.seed !== seed)) throw new RequestError(createNotice(previous));
    const intent: MistPendingCreate = previous ?? { actorId: authority.userId!, slug: crypto.randomUUID(), name: normalizedName, seed };
    const token = lock();
    let submitted = false, responded = false;
    try {
      persistCreate(intent, authority); setError(''); submitted = true;
      const data = await request(BASE, { method: 'POST', body: JSON.stringify({ name: intent.name, seed: intent.seed, slug: intent.slug }) }); responded = true; assertIdentity(authority);
      const value = envelope(data.workspace, authority.userId!);
      const requestId = 'create:' + intent.slug;
      const acknowledgement = await request(BASE + '/' + encodeURIComponent(value.id) + '/receipts/' + encodeURIComponent(requestId)); assertIdentity(authority);
      if (acknowledgement.receipt?.requestId !== requestId || acknowledgement.receipt.revision !== 0 || acknowledgement.receipt.result?.workspaceId !== value.id) throw new RequestError('创建回执与原请求或公司不一致');
      readEpoch.current++; readController.current?.abort();
      scopeEpoch.current++; wanted.current = value.id; put(value, authority); rememberSelection(value.id, authority);
      clearCreate(authority);
      try {
        await refreshWorkspaceList(authority);
        if (mounted.current && live.current.key === authority.key && live.current.userId === authority.userId) {
          setError(currentError => currentError === createNotice(intent) ? '' : currentError);
        }
      } catch (failure) {
        if (mounted.current && live.current.key === authority.key && live.current.userId === authority.userId) {
          setError(failure instanceof Error ? failure.message : '公司列表读取失败');
        }
      }
    } catch (failure) {
      if (mounted.current && live.current.key === authority.key && live.current.userId === authority.userId && live.current.status === 'authenticated') {
        const known = !previous && (!submitted || !responded && failure instanceof RequestError && failure.status >= 400 && failure.status < 500 && ![408, 429].includes(failure.status) && failure.code !== 'REQUEST_CONFLICT');
        if (known && pendingCreateRef.current?.slug === intent.slug) clearCreate(authority);
        recheckSessionOnUnauthorized(failure, authority);
        setError((failure instanceof Error ? failure.message : '创建公司失败') + (known ? '' : '；' + createNotice(intent)));
      }
      throw failure;
    } finally { unlock(token, authority); }
  }, [authority.key, authority.userId, authority.status, boundEpoch, assertIdentity, lock, refreshWorkspaceList, put, rememberSelection, persistCreate, clearCreate, unlock, recheckSessionOnUnauthorized]);
  const changeArchive=React.useCallback(async(kind:'archive'|'restore',id?:string)=>{
    assertIdentity(authority);if(pendingRef.current||pendingCreateRef.current||navigating.current)throw new RequestError('请先核对未完成操作');
    if(kind==='archive')assertSource(authority,boundEpoch,boundWorkspaceId);const row=kind==='archive'?snapshot.current:archivedWorkspaces.find(row=>row.id===id);if(!row)throw new RequestError('公司不存在，请刷新回收站');
    const token=lock();try{await performLifecycle({workspaceId:row.id,expectedRevision:row.revision,requestId:crypto.randomUUID(),actorId:authority.userId,kind},authority);}finally{unlock(token,authority);}
  },[authority.key,authority.userId,authority.status,boundEpoch,boundWorkspaceId,archivedWorkspaces,assertIdentity,assertSource,lock,performLifecycle,unlock]);
  const archiveWorkspace = React.useCallback(() => changeArchive('archive'), [changeArchive]);
  const restoreWorkspace = React.useCallback((id: string) => changeArchive('restore', id), [changeArchive]);
  const noticeScope=agentTaskNoticeScope(session.sessionKey,visible?.id,session.user);
  const onNoticeUnauthorized = React.useCallback((failure: unknown) => {
    recheckSessionOnUnauthorized(failure, authority);
  }, [authority.key, authority.userId, authority.companyId, authority.status, recheckSessionOnUnauthorized]);
  const agentTaskNotices=useAgentTaskNotices(noticeScope,visible?.id,mistApiRequest,JSON.stringify([session.user?.id,visible?.id]),onNoticeUnauthorized);
  const briefScope=dailyBriefScope(session.sessionKey,visible?.id,session.user);
  const dailyBrief=useDailyBrief(briefScope,visible?.id,mistApiRequest,onNoticeUnauthorized);
  const dismissRejection = React.useCallback(() => {
    if (!mounted.current || live.current.key !== authority.key || live.current.userId !== authority.userId || live.current.status !== 'authenticated' || scopeEpoch.current !== boundEpoch) return;
    const message = rejection.current;
    if (!message) return;
    rejection.current = '';
    setError(previous => previous === message ? '' : previous);
  }, [authority.key, authority.userId, authority.status, boundEpoch]);
  const getLiveRevision = React.useCallback(
    () => (live.current.key === authority.key && scopeEpoch.current === boundEpoch ? snapshot.current?.revision : undefined),
    [authority.key, boundEpoch],
  );
  const contextValue = React.useMemo<MistWorkspaceContext>(() => ({
    dismissRejection,
    agentTaskNotices,
    dailyBrief,
    state: visible?.state ?? null,
    workspace: visible,
    getLiveRevision,
    workspaces: scopeIsCurrent ? workspaces : [],
    archivedWorkspaces: scopeIsCurrent ? archivedWorkspaces : [],
    refreshArchived,
    archiveWorkspace,
    restoreWorkspace,
    changeMember,
    mail,
    closeMailReview,
    discardPending,
    loading: scopeIsCurrent ? loading : session.status !== 'anonymous',
    error: scopeIsCurrent && !pending ? error : '',
    saving: scopeIsCurrent ? saving : false,
    pending: scopeIsCurrent ? pending : null,
    pendingCreate: scopeIsCurrent ? pendingCreate : null,
    commandRecovery: scopeIsCurrent && commandRecovery?.workspaceId === visible?.id && commandRecovery?.actorId === session.user?.id ? commandRecovery : null,
    run,
    dismissError,
    uploadFile,
    downloadFile,
    downloadTaskAttachment,
    readTaskAttachment,
    readFile,
    prepareCreditDocument,
    issueCreditDocument,
    downloadCreditDocument,
    fileUrl,
    refresh,
    recover,
    switchWorkspace,
    createWorkspace,
  }), [
    dismissRejection, agentTaskNotices, dailyBrief, visible, getLiveRevision, scopeIsCurrent, workspaces, archivedWorkspaces,
    refreshArchived, archiveWorkspace, restoreWorkspace, changeMember, mail, closeMailReview,
    discardPending, loading, session.status, session.user?.id, error, saving, pending,
    pendingCreate, commandRecovery, run, dismissError, uploadFile, downloadFile,
    downloadTaskAttachment, readTaskAttachment, readFile, prepareCreditDocument,
    issueCreditDocument, downloadCreditDocument, fileUrl, refresh, recover,
    switchWorkspace, createWorkspace,
  ]);
  return <Context.Provider value={contextValue}><AssistantConversationProvider scope={session.sessionKey+':'+(visible?.id??'')} storageScope={stableAssistantStorageScope(session.user?.id,visible?.id)}>{uiText(children)}</AssistantConversationProvider></Context.Provider>;
}
export function useMistWorkspace(): MistWorkspaceContext {
  const context = React.useContext(Context); if (!context) throw new Error('useMistWorkspace must be used inside MistWorkspaceProvider'); return context;
}

export function useOptionalMistWorkspace(): MistWorkspaceContext | undefined {
  return React.useContext(Context) ?? undefined;
}

/** Reuse settings components with the platform settings projection, not a business workspace. */
export function MistWorkspaceScope({ value, children }: { value: MistWorkspaceContext; children: React.ReactNode }) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
