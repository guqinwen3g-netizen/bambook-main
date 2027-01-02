/**
 * 智能邮箱公司切片：邮箱账号（非秘密设置）、已同步邮件、标记/关联/跟进、草稿与发送记录。
 * - 收信与发信由服务端邮件服务通过 IMAP / SMTP 真实执行，并经 email.server.* 命令写回；客户端不能直接提交这些命令。
 * - 账号凭据只存在服务端凭据目录，不进入公司状态、前端或日志。
 * - 示例邮箱（example）始终标注示例，不能发信，也不冒充真实收件。
 */
import { MistCommandError, isRecord } from './mistWorkspacePure';
import type { MistContext, MistState } from './mistWorkspace';
import type { MailRemoteRef, MailStateObservation, MailStateField } from './mistMailState';
import { reviewEmailAnalysis, type EmailAnalysis, type EmailExtractionReview, type EmailReviewInput } from './mistEmailReview';
import { isCalendarDay, mistBusinessDate, shiftCalendarDay } from './mistBusinessClock';
import { mistInvoiceCustomerId } from './mistOpeningBalance';
import { relationHoldReason } from './mistRelationHold';

export const MAX_EMAIL_TEMPLATES = 200;
export const MAX_EMAIL_DRAFTS_PER_ACCOUNT = 200;
export const MAX_EMAIL_DRAFTS_GLOBAL = 2000;
export const MAX_EMAIL_ACCOUNTS_PER_USER = 10;
export const MAX_EMAIL_ACCOUNTS_GLOBAL = 100;
export const MAX_EMAIL_FOLLOWUPS_PER_MESSAGE = 100;
export const MAX_EMAIL_SUBMISSIONS_PER_MESSAGE = 100;
export const MAX_EMAIL_LINKS_PER_MESSAGE = 50;
export const MAX_EMAIL_MESSAGES_PER_ACCOUNT = 5000;
export const MAX_EMAIL_MESSAGES_GLOBAL = 10000;
export const MAX_EMAIL_SENDS = 20000;
/** 对齐 mistWorkspace.ts（MAX_PERSONAL_TASKS_GLOBAL/MAX_CALENDAR_EVENTS=5000）与 mistCrm.ts（MAX_CRM_FOLLOWUPS=10000），避免经邮箱绕过全局 JSONB 容量护栏。 */
export const MAX_EMAIL_TASKS_GLOBAL = 5000;
export const MAX_EMAIL_CALENDAR_EVENTS = 5000;
export const MAX_EMAIL_CRM_FOLLOWUPS = 10000;

export type EmailAddress = { name: string; address: string };
export type EmailFolder = 'inbox' | 'drafts' | 'outbox' | 'sent' | 'archive' | 'trash';
export type EmailMessageFolder = 'inbox' | 'sent' | 'archive' | 'trash';
export type EmailLinkKind = 'customer' | 'development' | 'order' | 'invoice' | 'supplier' | 'purchase' | 'quotation' | 'rfq';
export type EmailLink = { kind: EmailLinkKind; id: string };
export type EmailConnection = 'not_connected' | 'example' | 'connected' | 'syncing' | 'partial' | 'error';
/** 收发服务器设置（非秘密）。smtpSecure=false 表示先明文连接再强制 STARTTLS。 */
export type EmailTransport = { imapHost: string; imapPort: number; imapSecure: boolean; smtpHost: string; smtpPort: number; smtpSecure: boolean; username: string };
export type EmailProblem = { code: string; message: string; at: string };
/** 每个实际同步的远端文件夹：按 UIDVALIDITY + UID 增量同步，失败的文件夹保留上次结果与错误。 */
export type EmailFolderSync = { remote: string; folder: EmailMessageFolder; uidValidity: number; lastUid: number; lastSyncAt: string | null; error?: string };
export type EmailAccount = {
  id: string; address: string; displayName: string; kind: 'personal' | 'shared'; ownerName: string; memberNames: string[]; aliases: string[]; signature: string;
  connection: EmailConnection; lastSyncAt: string | null; failedFolders: string[]; example: boolean;
  /** 真实账号的归属：按用户 ID 控制可见与可操作范围；个人邮箱只有本人，共享邮箱为本人 + 授权成员。 */
  ownerId?: string; memberIds?: string[]; transport?: EmailTransport; credentialSet?: boolean; lastError?: EmailProblem | null; folders?: EmailFolderSync[]; syncStartedAt?: string | null;
  /**
   * 收信来源代际：邮箱地址、收信服务器、端口、加密方式或登录用户名变化即视为换了一个远端邮箱，代际 +1 并清空文件夹游标；
   * 之后同步的去重键与 Message-ID 合并都只在当前代际内进行，旧来源已同步的邮件原样保留。缺省按 1。
   */
  sourceGeneration?: number;
  /** Removed from use: history stays readable, no new drafts, sends, sync or credentials. */
  removed?: { at: string; actor: string; reason: string };
};
/** fileId 指向私有附件文件；omitted 说明未保存内容的原因（如超过大小上限）。 */
export type EmailAttachment = { id: string; name: string; size: number; contentType: string; fileId?: string; omitted?: string };
export type EmailCategory = { label: string; source: 'rule' | 'ai' | 'none' | 'failed'; detail: string };
export type EmailMessage = {
  id: string; accountId: string; folder: EmailMessageFolder; previousFolder?: EmailMessageFolder; threadId: string;
  from: EmailAddress; to: EmailAddress[]; cc: EmailAddress[]; subject: string; body: string; at: string; attachments: EmailAttachment[];
  read: boolean; starred: boolean; important: boolean; category: EmailCategory; extracted: Array<{ field: string; value: string }>;
  links: EmailLink[]; followUpTaskIds: string[]; submissions: Array<{ at: string; actor: string; link: EmailLink; taskId: string; review?: EmailExtractionReview; resolution?: { at: string; actor: string; outcome: 'handled' | 'not_applicable'; note: string } }>; example: boolean;
  analysis?: EmailAnalysis; extractionReview?: EmailExtractionReview;
  /** 已同步邮件的远端身份（去重键 = 账号 + 收信来源代际 + 文件夹 + UIDVALIDITY + UID）。 */
  remote?: MailRemoteRef; messageId?: string;
  remoteState?: { folder: EmailMessageFolder; read: boolean; starred: boolean };
  remoteMissing?: boolean;
  /** 真实邮件所属的收信来源代际（同步入库或本系统发出时的账号代际），缺省按 1。 */
  source?: number; inReplyTo?: string; references?: string[]; sendId?: string; forwardOfId?: string;
};
/** sent = 全部收件人都被发信服务器接收；partial = 部分接收、其余被明确拒绝或未送出（只能对未接收者重发）。接收不等于对方最终收到。 */
export type EmailSendStatus = 'sending' | 'sent' | 'partial' | 'failed' | 'unknown';
/** 收件人级结果：pending 待投递；accepted 服务器已接收；rejected 服务器明确拒收该地址；failed 本次投递整体未送出；unknown 无法确认。 */
export type EmailRecipientStatus = 'pending' | 'accepted' | 'rejected' | 'failed' | 'unknown';
export type EmailSendRecipient = { address: string; role: 'to' | 'cc' | 'bcc'; status: EmailRecipientStatus; reply: string; at: string | null };
export type EmailSendAttempt = { at: string; actor: string; outcome: 'claimed' | 'accepted' | 'partial' | 'failed' | 'unknown' | 'verified' | 'copy_found' | 'not_found'; code: string; message: string; recipients?: string[] };
/** 持久发送记录：先落库再投递；结果不确定时保持 unknown，不自动重发。 */
export type EmailSend = {
  id: string; requestKey: string; accountId: string; draftId?: string; replyToId?: string; forwardOfId?: string;
  from: string; to: string; cc: string; bcc: string; subject: string; body: string; links: EmailLink[]; fileIds: string[];
  messageId: string; status: EmailSendStatus; attempts: EmailSendAttempt[]; response: string; sentMessageId?: string;
  /** 每个收件人的投递结果；旧记录缺省时按整封状态推导（见 emailSendRecipients）。 */
  recipients?: EmailSendRecipient[];
  /** 登记时冻结的发送内容指纹（账号、发件身份、规范化收件人、主题、正文、附件清单、回复 / 转发来源）。旧记录缺省时按已冻结字段现算。 */
  fingerprint?: string;
  /** 明确失败（无人接收）后，同一草稿或同内容以新的发送意图重新发送：旧记录保留、标记被取代，不再出现在待发送。 */
  supersededById?: string;
  /** 服务端确认的别名发送意图：同一主体、同一邮箱、同一内容指纹的新 requestKey 回到本记录（recovered）时持久登记；之后用该 key 重放只回到本记录，不再投递。旧记录缺省按空。 */
  aliasKeys?: string[];
  createdBy: string; createdById: string; createdAt: string; updatedAt: string;
};
export type EmailDraftInput = { accountId: string; from: string; to: string; cc: string; bcc: string; subject: string; body: string; template: string; links: EmailLink[]; fileIds: string[]; replyToId?: string };
export type EmailDraft = EmailDraftInput & { id: string; createdAt: string; updatedAt: string; updatedBy: string };
/** Company mail template. Placeholders in braces are filled from the draft's linked records: {客户} {订单号} {款号} {交期} {报价号} {出运号}. */
export type EmailTemplate = { id: string; name: string; subject: string; body: string; updatedAt: string; updatedBy: string; archived?: boolean };
export type EmailState = { accounts: EmailAccount[]; messages: EmailMessage[]; drafts: EmailDraft[]; sends: EmailSend[]; templates?: EmailTemplate[] };
export type EmailAccountInput = { address: string; displayName: string; kind: 'personal' | 'shared'; ownerId?: string; memberIds: string[]; aliases: string[]; signature: string; transport: EmailTransport };
export type EmailSyncedMessage = {
  remote: { folder: string; uid: number; uidValidity: number }; folder: EmailMessageFolder; messageId: string; inReplyTo: string; references: string[];
  from: EmailAddress; to: EmailAddress[]; cc: EmailAddress[]; subject: string; body: string; at: string; read: boolean; starred?: boolean; hash?: string; attachments: EmailAttachment[];
};
type StoredFile = { id: string; name: string; mimeType: string; size: number; storageKey: string; createdAt: string; uploadedBy?: string };
export type EmailCommand =
  | { type: 'email.flag'; payload: { id: string; flag: 'read' | 'starred' | 'important'; value: boolean } }
  | { type: 'email.move'; payload: { id: string; folder: 'inbox' | 'archive' | 'trash' | 'restore' } }
  | { type: 'email.state.retry'; payload: { id: string; acceptRemote?: boolean } }
  | { type: 'email.link'; payload: { id: string; link: EmailLink } }
  | { type: 'email.unlink'; payload: { id: string; link: EmailLink } }
  | { type: 'email.followUp'; payload: { id: string; owner?: string; ownerId?: string; due: string; note: string } }
  | { type: 'email.bulk'; payload: { ids: string[]; action: 'read' | 'unread' | 'archive' | 'trash' | 'restore' | 'link'; link?: EmailLink } }
  | { type: 'email.purge'; payload: { ids: string[] } }
  | { type: 'email.account.remove'; payload: { id: string; reason: string } }
  | { type: 'email.template.save'; payload: { id?: string; name: string; subject: string; body: string; archived?: boolean } }
  | { type: 'email.submitExtraction'; payload: { id: string; link: EmailLink } }
  | { type: 'email.extraction.review'; payload: EmailReviewInput }
  | { type: 'email.extraction.resolve'; payload: { id: string; taskId: string; outcome: 'handled' | 'not_applicable'; note: string } }
  | { type: 'email.draft.save'; payload: { id?: string; input: EmailDraftInput } }
  | { type: 'email.draft.delete'; payload: { id: string } }
  | { type: 'email.account.save'; payload: { id?: string; input: EmailAccountInput } }
  // 以下 email.server.* 只能由服务端邮件服务在真实 IMAP / SMTP 操作后提交。
  | { type: 'email.server.analysis'; payload: { id: string; analysis: EmailAnalysis; expectedAnalysisId?: string | null } }
  | { type: 'email.server.account'; payload: { id: string; connection?: EmailConnection; credentialSet?: boolean; lastError?: EmailProblem | null; syncStartedAt?: string | null } }
  | { type: 'email.server.sync'; payload: { accountId: string; source?: number; at: string; folders: EmailFolderSync[]; messages: EmailSyncedMessage[]; files: StoredFile[]; lastError: EmailProblem | null; observations?: MailStateObservation[] } }
  | { type: 'email.server.state'; payload: { accountId: string; source: number; operationId: string; attemptId: string; observation: MailStateObservation } }
  | { type: 'email.server.send.begin'; payload: { mode: 'new'; requestKey: string; draftId?: string; input: EmailDraftInput; forwardOfId?: string; messageId: string } | { mode: 'retry'; id: string; confirmUnknown?: boolean } }
  | { type: 'email.server.send.finish'; payload: { id: string; outcome: 'accepted' | 'failed' | 'unknown' | 'verified' | 'not_found'; code: string; message: string; response?: string; accepted?: string[]; rejected?: Array<{ address: string; reply: string }>; foundIn?: EmailMessageFolder[] } };
export const EMAIL_SERVER_COMMAND = /^email\.server\./;
/** 发送中超过该时长仍未写回结果，按"结果待核对"处理（进程中断等）。 */
export const EMAIL_SEND_STALE_MS = 5 * 60 * 1000;

const fail = (message: string, code = 'VALIDATION'): never => { throw new MistCommandError(code, message); };
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const HOST_RE = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*$/;
const FOLDER_LABEL: Record<EmailMessageFolder, string> = { inbox: '收件箱', sent: '已发送', archive: '已归档', trash: '已删除' };
const clip = (value: unknown, max: number) => (typeof value === 'string' ? value : '').slice(0, max);
const cleanHeaderId = (value: unknown, max = 300) => clip(value, max).replace(/[\r\n\0]+/g, '').trim();
const text = (value: unknown, label: string, required = false, max = 2000) => { const v = typeof value === 'string' ? value.trim() : ''; if (required && !v) fail(`请填写${label}`); if (v.length > max) fail(`${label}过长`); return v; };
const LINK_KINDS: EmailLinkKind[] = ['customer', 'development', 'order', 'invoice', 'supplier', 'purchase', 'quotation', 'rfq'];
export const EMAIL_LINK_LABEL: Record<EmailLinkKind, string> = { customer: '客户', development: '开发案', order: '订单', invoice: '发票', supplier: '供应商', purchase: '采购单', quotation: '报价', rfq: '询价' };
export function emailBusinessOwner(root: MistState, value: EmailLink): string | undefined {
  if (!value || !LINK_KINDS.includes(value.kind)) return undefined;
  const orderOwner = (orderId?: string) => orderId ? root.orders.find(o => o.id === orderId)?.ownerId || undefined : undefined;
  const customerOwner = (customerId?: string) => customerId ? root.customers.find(c => c.id === customerId)?.ownerId || undefined : undefined;
  const devOwner = (devId?: string) => {
    if (!devId) return undefined;
    const dev = (root.devs || []).find(d => d.id === devId);
    return dev?.ownerId || customerOwner(dev?.customerId);
  };
  switch (value.kind) {
    case 'customer': return customerOwner(value.id);
    case 'development': return devOwner(value.id);
    case 'order': return orderOwner(value.id);
    case 'invoice': {
      const inv = (root.invoices || []).find(i => i.id === value.id);
      if (!inv) return undefined;
      if (inv.orderId) return orderOwner(inv.orderId) || customerOwner(mistInvoiceCustomerId(root, inv));
      if (inv.devId) return devOwner(inv.devId) || customerOwner(mistInvoiceCustomerId(root, inv));
      if (inv.sampleRequestId) {
        const req = (root.sampleRequests || []).find(r => r.id === inv.sampleRequestId);
        const owner = (req?.orderId ? orderOwner(req.orderId) : undefined) || req?.requesterId;
        if (owner) return owner;
      }
      return customerOwner(mistInvoiceCustomerId(root, inv));
    }
    case 'purchase': { const p = root.fulfillment.purchases.find(x => x.id === value.id); return p?.requesterId || orderOwner(p?.orderId); }
    case 'rfq': {
      const rfq = (root as MistState & { rfqs?: Array<{ id: string; orderId?: string; devId?: string }> }).rfqs?.find(r => r.id === value.id);
      if (!rfq) return undefined;
      return orderOwner(rfq.orderId) || devOwner(rfq.devId);
    }
    case 'quotation': { const q = root.market.quotations.find(x => x.id === value.id); return customerOwner(q?.customerId); }
    case 'supplier': { const sup = root.market.suppliers.find(x => x.id === value.id) as { handlers?: Record<string, { id: string }> } | undefined; return Object.values(sup?.handlers || {})[0]?.id; }
  }
}
/** Customer the linked record belongs to, so a submission can also land in that customer's follow-up history. */
export function emailLinkCustomerId(root: MistState, value: EmailLink): string | undefined {
  const orderCustomer = (orderId?: string) => orderId ? root.orders.find(o => o.id === orderId)?.customerId : undefined;
  switch (value.kind) {
    case 'customer': return root.customers.some(c => c.id === value.id) ? value.id : undefined;
    case 'development': return (root.devs || []).find(d => d.id === value.id)?.customerId;
    case 'order': return orderCustomer(value.id);
    case 'invoice': {
      const inv = (root.invoices || []).find(i => i.id === value.id);
      if (!inv) return undefined;
      const direct = mistInvoiceCustomerId(root, inv);
      if (direct) return direct;
      if (inv.sampleRequestId) {
        const req = (root.sampleRequests || []).find(r => r.id === inv.sampleRequestId);
        return req?.customerId || orderCustomer(req?.orderId);
      }
      return undefined;
    }
    case 'rfq': {
      const rfq = (root as MistState & { rfqs?: Array<{ id: string; orderId?: string; devId?: string }> }).rfqs?.find(r => r.id === value.id);
      if (!rfq) return undefined;
      return orderCustomer(rfq.orderId) || (rfq.devId ? (root.devs || []).find(d => d.id === rfq.devId)?.customerId : undefined);
    }
    case 'quotation': return root.market.quotations.find(q => q.id === value.id)?.customerId;
    default: return undefined;
  }
}

export function createEmailState(_context: MistContext, _root: unknown): EmailState { return { accounts: [], messages: [], drafts: [], sends: [] }; }
/** 示例与旧账号没有 ownerId，沿用公司成员可见；真实账号只给本人与授权成员。 */
export function emailAccountAccessible(account: Pick<EmailAccount, 'ownerId' | 'memberIds'>, actorId?: string) {
  if (!account.ownerId || actorId === undefined) return true;
  return account.ownerId === actorId || (account.memberIds || []).includes(actorId);
}
/** 邮箱管理权：个人邮箱仅本人；共享邮箱为接入人或持有 emails:admin 的管理员（示例/已移除邮箱不可管理）。 */
export function canManageEmailAccount(account: Pick<EmailAccount, 'kind' | 'ownerId' | 'example' | 'removed'>, actorId?: string, canAdmin = false) {
  if (account.example || account.removed) return false;
  if (account.ownerId && actorId && account.ownerId === actorId) return true;
  return account.kind === 'shared' && canAdmin;
}
/** 当前账号可见的邮件数据范围（账号、邮件、草稿、发送记录以及它们的 ID）。 */
export function emailVisibleScope(email: EmailState | undefined, actorId?: string) {
  const accounts = (email?.accounts || []).filter(row => emailAccountAccessible(row, actorId)), ids = new Set(accounts.map(row => row.id));
  const messages = (email?.messages || []).filter(row => ids.has(row.accountId)), drafts = (email?.drafts || []).filter(row => ids.has(row.accountId)), sends = (email?.sends || []).filter(row => ids.has(row.accountId));
  return { accounts, messages, drafts, sends, entityIds: new Set([...messages.map(row => row.id), ...sends.map(row => row.id), ...drafts.map(row => row.id), ...accounts.map(row => row.id)]) };
}
/** 发送状态：sending 超时视为结果待核对。 */
export function emailSendEffectiveStatus(send: Pick<EmailSend, 'status' | 'updatedAt'>, now = Date.now()): EmailSendStatus {
  return send.status === 'sending' && now - new Date(send.updatedAt).getTime() > EMAIL_SEND_STALE_MS ? 'unknown' : send.status;
}
const RECIPIENT_FROM_STATUS: Record<EmailSendStatus, EmailRecipientStatus> = { sending: 'pending', sent: 'accepted', partial: 'unknown', failed: 'failed', unknown: 'unknown' };
/** 收件人级结果（去重，按收件人、抄送、密送顺序）；旧记录没有收件人明细时按整封状态推导。 */
export function emailSendRecipients(send: Pick<EmailSend, 'to' | 'cc' | 'bcc' | 'status' | 'recipients' | 'updatedAt'>): EmailSendRecipient[] {
  if (send.recipients?.length) return send.recipients;
  const status = RECIPIENT_FROM_STATUS[send.status] || 'unknown';
  return sendRecipientRows(send).map(row => ({ ...row, status, reply: '', at: status === 'pending' ? null : send.updatedAt }));
}
function sendRecipientRows(send: Pick<EmailSend, 'to' | 'cc' | 'bcc'>) {
  const seen = new Set<string>(), rows: Array<{ address: string; role: 'to' | 'cc' | 'bcc' }> = [];
  for (const role of ['to', 'cc', 'bcc'] as const) for (const address of emailAddressesLoose(send[role] || '')) if (!seen.has(address)) { seen.add(address); rows.push({ address, role }); }
  return rows;
}
/** 由收件人结果推导整封状态：全部接收 = sent；有无法确认 = unknown；部分接收 = partial；无人接收 = failed。 */
function sendStatusOf(rows: EmailSendRecipient[]): EmailSendStatus {
  if (rows.some(row => row.status === 'pending')) return 'sending';
  if (rows.length && rows.every(row => row.status === 'accepted')) return 'sent';
  if (rows.some(row => row.status === 'unknown')) return 'unknown';
  return rows.some(row => row.status === 'accepted') ? 'partial' : 'failed';
}
/** 重发只针对尚未被服务器接收的收件人。 */
export function emailSendRetryTargets(send: Pick<EmailSend, 'to' | 'cc' | 'bcc' | 'status' | 'recipients' | 'updatedAt'>) { return emailSendRecipients(send).filter(row => row.status !== 'accepted'); }
const sourceOf = (row: { source?: number } | undefined) => row?.source || 1;
/** 收信来源身份：任何一项变化都表示远端邮箱已不是同一个，旧的 UID 游标与去重键失效。 */
const imapSourceKey = (address: string, t: EmailTransport | undefined) => t ? [address.toLowerCase(), t.imapHost.toLowerCase(), t.imapPort, t.imapSecure ? 'tls' : 'starttls', t.username.toLowerCase()].join('|') : '';
/** 个人邮箱由本人以邮件编辑权限接入；共享邮箱涉及他人可见范围，需要邮件账户管理权限（emails:admin）。 */
export function emailCommandPermission(command: EmailCommand) { return command.type === 'email.account.save' && (command.payload as { input?: { kind?: string } })?.input?.kind === 'shared' || command.type === 'email.template.save' ? 'emails:admin' : 'emails:write'; }
/** Fill {placeholders} from the draft's linked records; unknown placeholders stay for the user to replace. */
export function fillEmailTemplate(root: MistState, value: string, links: EmailLink[], visibility?: Pick<EmailLinkTargetVisibility, 'canReadCustomers'>): string {
  const canCustomer = visibility?.canReadCustomers !== false;
  const order = root.orders.find(o => links.some(l => l.kind === 'order' && l.id === o.id)) || root.orders.find(o => links.some(l => l.kind === 'invoice' && root.invoices.find(i => i.id === l.id)?.orderId === o.id));
  const quote = root.market.quotations.find(q => links.some(l => l.kind === 'quotation' && l.id === q.id));
  const customerId = links.find(l => l.kind === 'customer')?.id || order?.customerId || quote?.customerId;
  const customer = root.customers.find(c => c.id === customerId), line = order ? root.orderLines.find(l => l.orderId === order.id) : undefined;
  const shipment = order ? root.fulfillment.shipments.filter(sh => sh.lines.some(l => l.orderId === order.id) && sh.state !== 'cancelled').at(-1) : undefined;
  const values: Record<string, string | undefined> = { 客户: canCustomer ? customer?.name : undefined, 订单号: order?.code, 款号: line?.style, 交期: order?.due, 报价号: quote?.code, 出运号: shipment?.code };
  return value.replace(/\{(客户|订单号|款号|交期|报价号|出运号)\}/g, (all, key) => values[key] || all);
}

export type EmailLinkTargetVisibility = { canReadCustomers?: boolean; canReadSuppliers?: boolean };
/** 关联目标必须是本公司里真实存在的对象。 */
export function emailLinkTarget(root: MistState, link: EmailLink, visibility?: EmailLinkTargetVisibility): { label: string; view: string; id: string; section?: string } | null {
  const canCustomer = visibility?.canReadCustomers !== false;
  const canSupplier = visibility?.canReadSuppliers !== false;
  if (link.kind === 'customer') { const row = root?.customers?.find(item => item.id === link.id); return row ? { label: canCustomer ? row.name : '已隐藏', view: 'crm', id: row.id } : null; }
  if (link.kind === 'development') { const row = root?.devs?.find(item => item.id === link.id); return row ? { label: `${row.code} · ${row.name}`, view: 'development/detail', id: row.id } : null; }
  if (link.kind === 'order') { const row = root?.orders?.find(item => item.id === link.id); return row ? { label: `${row.code} · ${canCustomer ? row.customer : (row.customer ? '已隐藏' : '')}`, view: 'orders/detail', id: row.id } : null; }
  if (link.kind === 'supplier') { const row = root?.market?.suppliers?.find(item => item.id === link.id); return row ? { label: canSupplier ? row.name : '已隐藏', view: 'suppliers', id: row.id } : null; }
  if (link.kind === 'purchase') { const row = root?.fulfillment?.purchases?.find(item => item.id === link.id); return row ? { label: `${row.code} · ${canSupplier ? row.supplier : (row.supplier ? '已隐藏' : '')}`, view: 'procurement', id: row.id } : null; }
  if (link.kind === 'quotation') { const row = root?.market?.quotations?.find(item => item.id === link.id); const customerName = root?.customers?.find(c => c.id === row?.customerId)?.name || ''; return row ? { label: `${row.code} · ${canCustomer ? customerName : (customerName ? '已隐藏' : '')}`, view: 'quotations', id: row.id } : null; }
  if (link.kind === 'rfq') { const row = (root as MistState & { rfqs?: Array<{ id: string; code: string; description: string }> })?.rfqs?.find(item => item.id === link.id); return row ? { label: `${row.code} · ${row.description}`, view: 'procurement', section: 'rfq', id: row.id } : null; }
  const row = root?.invoices?.find(item => item.id === link.id); return row ? { label: `${row.code} · ${canCustomer ? row.customer : (row.customer ? '已隐藏' : '')}`, view: 'invoices', id: row.id } : null;
}
function link(root: MistState, value: EmailLink): EmailLink {
  if (!value || !LINK_KINDS.includes(value.kind)) fail('关联对象类型无效');
  const id = text(value.id, '关联对象', true, 200); if (!emailLinkTarget(root, { kind: value.kind, id })) fail('关联对象不在本公司', 'NOT_FOUND');
  return { kind: value.kind, id };
}
const sameLink = (a: EmailLink, b: EmailLink) => a.kind === b.kind && a.id === b.id;
function account(root: MistState, id: unknown, context: MistContext) {
  const row = root.email.accounts.find(item => item.id === id);
  if (!row || !emailAccountAccessible(row, context.actorId)) fail('邮箱不存在或当前账号无权使用', 'NOT_FOUND');
  return row!;
}
/** 邮件只能由其所属邮箱的本人或授权成员操作；按用户 ID 判断，不比较显示姓名。 */
function message(root: MistState, id: string, context: MistContext) {
  const row = root.email.messages.find(item => item.id === id), owner = row && root.email.accounts.find(item => item.id === row.accountId);
  if (!row || !owner || !emailAccountAccessible(owner, context.actorId)) fail('邮件不存在或已移除', 'NOT_FOUND');
  return row!;
}
function send(root: MistState, id: unknown, context: MistContext) {
  const row = root.email.sends.find(item => item.id === id);
  if (!row) fail('发送记录不存在', 'NOT_FOUND');
  account(root, row!.accountId, context); return row!;
}
/** 不可见邮箱的私有附件不能被挂进草稿或发送（同步覆盖邮件、草稿与发送记录附件）。 */
function privateMailFileIds(root: MistState, actorId?: string) {
  const ids = new Set<string>();
  const isBlockedAccount = (accountId: string) => {
    const owner = root.email.accounts.find(item => item.id === accountId);
    return !owner || !emailAccountAccessible(owner, actorId);
  };
  for (const row of root.email.messages) {
    if (isBlockedAccount(row.accountId)) for (const file of row.attachments) if (file.fileId) ids.add(file.fileId);
  }
  for (const row of root.email.drafts || []) {
    if (isBlockedAccount(row.accountId)) for (const fileId of row.fileIds || []) if (fileId) ids.add(fileId);
  }
  for (const row of root.email.sends || []) {
    if (isBlockedAccount(row.accountId)) for (const fileId of row.fileIds || []) if (fileId) ids.add(fileId);
  }
  return ids;
}
function transportOf(value: unknown): EmailTransport {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const host = (key: string, label: string) => { const h = text(v[key], label, true, 253).toLowerCase(); if (!HOST_RE.test(h)) fail(`${label}格式无效`); return h; };
  const port = (key: string, label: string) => { const n = Number(v[key]); if (!Number.isInteger(n) || n < 1 || n > 65535) fail(`${label}无效`); return n; };
  const username = text(v.username, '登录用户名', true, 254);
  if (/[\u0000-\u001f\u007f]/.test(username)) fail('登录用户名不能包含换行或控制字符');
  return { imapHost: host('imapHost', '收信服务器'), imapPort: port('imapPort', '收信端口'), imapSecure: v.imapSecure !== false, smtpHost: host('smtpHost', '发信服务器'), smtpPort: port('smtpPort', '发信端口'), smtpSecure: v.smtpSecure === true, username };
}
function draftOf(root: MistState, input: EmailDraftInput, context: MistContext) {
  const owner = account(root, input?.accountId, context);
  if (owner.removed) fail('该邮箱已移除', 'PRECONDITION');
  const from = text(input.from, '发件身份', true, 200); if (from !== owner.address && !owner.aliases.includes(from)) fail('发件身份不在该邮箱允许的别名中');
  const blocked = privateMailFileIds(root, context.actorId);
  const rawLinks = input.links === undefined ? [] : Array.isArray(input.links) ? input.links : fail('关联对象格式无效');
  if (rawLinks.length > 50) fail('关联业务对象过多，单封邮件最多 50 项');
  const dedupedLinks: EmailLink[] = [];
  for (const item of rawLinks) {
    const parsed = link(root, item);
    if (!dedupedLinks.some(existing => sameLink(existing, parsed))) dedupedLinks.push(parsed);
  }
  const rawFileIds = input.fileIds === undefined ? [] : Array.isArray(input.fileIds) ? input.fileIds : fail('附件列表格式无效');
  const dedupedFileIds = [...new Set(rawFileIds.map(String))];
  if (dedupedFileIds.length > 50) fail('附件过多，单封邮件最多 50 个');
  const draft = {
    accountId: owner.id,
    from,
    to: addressList(text(input.to, '收件人', false, 2000), '收件人'),
    cc: addressList(text(input.cc, '抄送', false, 2000), '抄送'),
    bcc: addressList(text(input.bcc, '密送', false, 2000), '密送'),
    subject: text(input.subject, '主题', false, 300),
    body: text(input.body, '正文', false, 20000),
    template: text(input.template, '模板', false, 40),
    links: dedupedLinks,
    fileIds: dedupedFileIds,
    ...(input.replyToId ? { replyToId: sameAccountMessage(root, String(input.replyToId), owner.id, context, '回复邮件不属于当前发件邮箱').id } : {}),
  };
  for (const fileId of draft.fileIds) if (!root.files.some(file => file.id === fileId) || blocked.has(fileId)) fail('附件不在本公司', 'NOT_FOUND');
  return { owner, draft };
}
const addressRows = (value: string): EmailAddress[] => value.split(/,\s*/).filter(Boolean).map(address => ({ name: '', address }));
function addressRow(value: unknown): EmailAddress { const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>; return { name: clip(v.name, 200).trim(), address: clip(v.address, 254).trim() }; }
function isoAt(value: unknown, fallback: string) { const t = typeof value === 'string' ? Date.parse(value) : NaN; return Number.isFinite(t) ? new Date(t).toISOString() : fallback; }
/** 发送被服务器接收后，在已发送中生成真实记录，保留来源关联与回复线索。 */
function sameAccountMessage(root: MistState, id: string, accountId: string, context: MistContext, conflictMessage: string) {
  const row = message(root, id, context);
  if (row.accountId !== accountId) fail(conflictMessage, 'CONFLICT');
  return row;
}
function recordSent(root: MistState, row: EmailSend, context: MistContext) {
  if (row.sentMessageId) return row.sentMessageId;
  const owner = root.email.accounts.find(item => item.id === row.accountId)!;
  const parent = row.replyToId ? root.email.messages.find(item => item.id === row.replyToId && item.accountId === row.accountId) : undefined;
  const forwarded = row.forwardOfId ? root.email.messages.find(item => item.id === row.forwardOfId && item.accountId === row.accountId) : undefined;
  const id = context.id();
  const parentRefs = parent ? [...new Set([...(parent.references || []), ...(parent.inReplyTo ? [parent.inReplyTo] : []), ...(parent.messageId ? [parent.messageId] : [])])].slice(-20) : [];
  root.email.messages.unshift({
    id, accountId: row.accountId, folder: 'sent', threadId: parent?.threadId || id, from: { name: owner.displayName, address: row.from }, to: addressRows(row.to), cc: addressRows(row.cc), subject: row.subject, body: row.body, at: context.now,
    attachments: row.fileIds.map(fileId => root.files.find(file => file.id === fileId)).filter((file): file is NonNullable<typeof file> => !!file).map(file => ({ id: context.id(), name: file.name, size: file.size, contentType: file.mimeType, fileId: file.id })),
    read: true, starred: false, important: false, category: { label: '', source: 'none', detail: '未配置分类规则' }, extracted: [], links: row.links.map(item => ({ ...item })), followUpTaskIds: [], submissions: [], example: false,
    messageId: row.messageId, sendId: row.id, source: owner.sourceGeneration || 1, ...(parent?.messageId ? { inReplyTo: parent.messageId } : {}), ...(parentRefs.length ? { references: parentRefs } : {}), ...(forwarded ? { forwardOfId: forwarded.id } : {}),
  });
  row.sentMessageId = id;
  if (row.draftId) {
    const draft = root.email.drafts.find(item => item.id === row.draftId);
    const draftOwner = draft ? root.email.accounts.find(item => item.id === draft.accountId) : undefined;
    if (draft && draftOwner && emailAccountAccessible(draftOwner, context.actorId)) {
      root.email.drafts = root.email.drafts.filter(item => item.id !== draft.id);
    }
  }
  if (parent) log(root, context, parent.id, `已回复：${row.subject}`);
  if (forwarded) log(root, context, forwarded.id, `已转发：${row.subject}`);
  log(root, context, id, row.status === 'sent' ? `发送成功（服务器已接收）：${row.subject}` : `部分收件人已被服务器接收：${row.subject}（其余未接收，见发送记录）`);
  return id;
}
function log(root: MistState, context: MistContext, entityId: string, textValue: string) { root.events.unshift({ id: context.id(), entityType: 'email', entityId, actor: context.actorName, at: context.now, text: textValue, fileIds: [] }); }
/** 收件地址统一解析：逗号、分号（含全角）与空白都是分隔符；逐个校验格式。服务端域名限制、信封与草稿保存共用这一规则。 */
export function emailAddresses(value: unknown, label = '收件人'): string[] {
  const parts = (typeof value === 'string' ? value : '').split(/[,;，；\s]+/).map(item => item.trim()).filter(Boolean);
  for (const item of parts) if (!EMAIL_RE.test(item)) fail(`${label}中的地址格式无效：${item}`);
  return parts;
}
const addressList = (value: string, label: string) => emailAddresses(value, label).join(', ');
/** 与投递有关的不可变内容指纹：同一发送意图（requestKey）内容不一致即拒绝；同内容的未决发送不能用新意图绕过核对。 */
export function emailSendFingerprint(v: { accountId: string; from: string; to: string; cc: string; bcc: string; subject: string; body: string; fileIds: string[]; replyToId?: string; forwardOfId?: string }) {
  const list = (value: string) => [...new Set(emailAddressesLoose(value))].sort().join(',');
  const canonical = JSON.stringify([v.accountId, (v.from || '').toLowerCase(), list(v.to), list(v.cc), list(v.bcc), v.subject || '（无主题）', v.body || '', [...new Set(v.fileIds || [])].sort(), v.replyToId || '', v.forwardOfId || '']);
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < canonical.length; i++) { const c = canonical.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909); h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `v1:${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}:${canonical.length}`;
}
const emailAddressesLoose = (value: string) => (value || '').split(/[,;，；\s]+/).map(item => item.trim().toLowerCase()).filter(Boolean);
const storedFingerprint = (row: EmailSend) => row.fingerprint || emailSendFingerprint(row);

export function applyEmailCommand(root: MistState, command: EmailCommand, context: MistContext): { id: string } & Record<string, unknown> {
  if (!command || typeof command.type !== 'string' || !isRecord(command.payload)) fail('操作格式无效');
  const p = command.payload as Record<string, unknown>;
  const linkVisibility: EmailLinkTargetVisibility = {
    canReadCustomers: !context.can || context.can('relations:read'),
    canReadSuppliers: !context.can || context.can('suppliers:read'),
  };
  switch (command.type) {
    case 'email.server.analysis': {
      const row = message(root, command.payload.id, context);
      if (row.folder === 'trash') fail('请先恢复邮件再整理', 'PRECONDITION');
      row.analysis = command.payload.analysis;
      log(root, context, row.id, '生成邮件整理草稿'); return { id: row.id };
    }
    case 'email.extraction.review': {
      const row = message(root, command.payload.id, context);
      if (!row.analysis || row.folder === 'trash') fail('请先整理有效邮件', 'PRECONDITION');
      let reviewed;
      try { reviewed = reviewEmailAnalysis(row.analysis!, command.payload); } catch (e) { fail(e instanceof Error ? e.message : '复核内容无效'); }
      row.extractionReview = { ...reviewed!, id: context.id(), analysisId: row.analysis!.id, at: context.now, actor: context.actorName, actorId: context.actorId };
      row.extracted = reviewed!.fields.map(f => ({ field: f.field, value: f.value }));
      row.category = { label: reviewed!.category, source: 'ai', detail: '人工已复核' };
      log(root, context, row.id, '复核邮件资料'); return { id: row.id };
    }
    case 'email.extraction.resolve': {
      const row = message(root, command.payload.id, context), p = command.payload;
      const submission = row.submissions.find(s => s.taskId === p.taskId), task = root.tasks.find(t => t.id === p.taskId);
      if (!submission || !task || !task.assigneeIds.includes(context.actorId || '')) fail('只能处理分配给本人的邮件资料', 'FORBIDDEN');
      if (task!.done || submission!.resolution) fail('该资料已处理，请刷新', 'CONFLICT');
      if (!['handled', 'not_applicable'].includes(p.outcome)) fail('处理结果无效');
      const note = text(p.note, '处理说明', true, 1000);
      submission!.resolution = { at: context.now, actor: context.actorName, outcome: p.outcome, note };
      task!.done = true; task!.doneAt = context.now; task!.doneBy = context.actorName;
      log(root, context, row.id, p.outcome === 'handled' ? '完成邮件资料处理' : '邮件资料不适用'); return { id: row.id };
    }
    case 'email.state.retry': {
      if (p.acceptRemote !== undefined && typeof p.acceptRemote !== 'boolean') fail('核对方式无效');
      return { id: message(root, String(p.id), context).id };
    }
    case 'email.flag': {
      const row = message(root, String(p.id), context); const flag = command.payload.flag; if (!['read', 'starred', 'important'].includes(flag)) fail('标记类型无效');
      if (typeof command.payload.value !== 'boolean') fail('标记值无效');
      row[flag] = !!command.payload.value; return { id: row.id };
    }
    case 'email.move': {
      const row = message(root, String(p.id), context), target = command.payload.folder;
      if (target === 'restore') { if (row.folder !== 'trash') fail('只有已删除的邮件可以恢复', 'PRECONDITION'); row.folder = row.previousFolder || 'inbox'; delete row.previousFolder; log(root, context, row.id, '恢复邮件 ' + row.subject); return { id: row.id }; }
      if (!['inbox', 'archive', 'trash'].includes(target)) fail('目标文件夹无效');
      if (row.folder === 'sent' && target === 'inbox') fail('已发送邮件不能移到收件箱', 'PRECONDITION');
      if (row.folder === target) return { id: row.id };
      if (target === 'trash') row.previousFolder = row.folder;
      else if (row.folder === 'trash') delete row.previousFolder;
      row.folder = target; log(root, context, row.id, (target === 'trash' ? '删除邮件 ' : target === 'archive' ? '归档邮件 ' : '移回收件箱 ') + row.subject); return { id: row.id };
    }
    case 'email.link': {
      const row = message(root, String(p.id), context);
      if (row.folder === 'trash') fail('请先恢复邮件再关联', 'PRECONDITION');
      const value = link(root, command.payload.link);
      if (!row.links.some(item => sameLink(item, value))) {
        if (row.links.length >= MAX_EMAIL_LINKS_PER_MESSAGE) fail(`单封邮件关联对象已达上限（最多 ${MAX_EMAIL_LINKS_PER_MESSAGE} 个）`, 'LIMIT_EXCEEDED');
        row.links.push(value);
        log(root, context, row.id, `关联${EMAIL_LINK_LABEL[value.kind]} ${emailLinkTarget(root, value, linkVisibility)!.label}`);
      }
      return { id: row.id };
    }
    case 'email.unlink': {
      const row = message(root, String(p.id), context), rawLink = command.payload.link as unknown;
      if (!rawLink || typeof rawLink !== 'object' || Array.isArray(rawLink)) return fail('请指定要移除的关联对象');
      const kind = (rawLink as { kind?: unknown }).kind, id = (rawLink as { id?: unknown }).id;
      if (typeof kind !== 'string' || typeof id !== 'string' || !kind.trim() || !id.trim()) return fail('请指定要移除的关联对象');
      const value: EmailLink = { kind: kind as EmailLink['kind'], id };
      if (row.submissions.some(item => sameLink(item.link, value))) fail('已向该对象提交过资料，关联不能移除', 'PRECONDITION');
      row.links = row.links.filter(item => !sameLink(item, value)); log(root, context, row.id, '移除邮件关联'); return { id: row.id };
    }
    case 'email.bulk': {
      const ids = command.payload.ids, action = command.payload.action;
      if (!Array.isArray(ids) || !ids.length || ids.length > 200) fail('请选择 1–200 封邮件');
      if (!['read', 'unread', 'archive', 'trash', 'restore', 'link'].includes(action)) fail('批量操作无效');
      const value = action === 'link' ? link(root, command.payload.link as EmailLink) : undefined;
      const uniqueIds = [...new Set(ids.map(String))];
      const rows = uniqueIds.map(id => message(root, id, context));
      if (action === 'link') {
        for (const row of rows) {
          if (row.folder !== 'trash' && !row.links.some(item => sameLink(item, value!))) {
            if (row.links.length >= MAX_EMAIL_LINKS_PER_MESSAGE) {
              fail(`单封邮件关联对象已达上限（最多 ${MAX_EMAIL_LINKS_PER_MESSAGE} 个）`, 'LIMIT_EXCEEDED');
            }
          }
        }
      }
      let applied = 0;
      for (const row of rows) {
        if (action === 'read' || action === 'unread') { if (row.read !== (action === 'read')) { row.read = action === 'read'; applied++; } }
        else if (action === 'link') {
          if (row.folder !== 'trash' && !row.links.some(item => sameLink(item, value!))) {
            row.links.push(value!);
            applied++;
          }
        }
        else if (action === 'restore') { if (row.folder === 'trash') { row.folder = row.previousFolder || 'inbox'; delete row.previousFolder; applied++; } }
        else if (row.folder !== action && row.folder !== 'trash') { if (action === 'trash') row.previousFolder = row.folder; row.folder = action; applied++; }
      }
      log(root, context, ids[0], `批量${{ read: '标为已读', unread: '标为未读', archive: '归档', trash: '删除', restore: '恢复', link: '关联' }[action]} ${applied} 封邮件${value ? ' · ' + emailLinkTarget(root, value, linkVisibility)!.label : ''}`);
      return { id: String(ids[0]), applied };
    }
    case 'email.purge': {
      // Permanent removal of messages already in 已删除. Messages that carry business submissions stay as records.
      const ids = command.payload.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > 500) fail('请选择要彻底删除的邮件');
      const rows = [...new Set(ids.map(String))].map(id => message(root, id, context));
      if (rows.some(row => row.folder !== 'trash')) fail('只能彻底删除「已删除」中的邮件', 'PRECONDITION');
      if (rows.some(row => row.submissions.length)) fail('已提交过业务资料的邮件需保留记录，不能彻底删除', 'PRECONDITION');
      const orderConfirmationEmailIds = new Set<string>();
      for (const order of root.orders || []) {
        const gov = order.governance;
        if (!gov) continue;
        for (const emailId of gov.contract?.confirmationEmailIds || []) orderConfirmationEmailIds.add(emailId);
        for (const emailId of gov.changeDraft?.contract?.confirmationEmailIds || []) orderConfirmationEmailIds.add(emailId);
        for (const emailId of gov.approvedSnapshot?.contract?.confirmationEmailIds || []) orderConfirmationEmailIds.add(emailId);
        for (const round of gov.rounds || []) {
          for (const emailId of round.snapshot?.contract?.confirmationEmailIds || []) orderConfirmationEmailIds.add(emailId);
        }
      }
      if (rows.some(row => orderConfirmationEmailIds.has(row.id))) fail('已作为订单确认依据的邮件需保留记录，不能彻底删除', 'PRECONDITION');
      const gone = new Set(rows.map(row => row.id)), files = new Set(rows.flatMap(row => row.attachments.map(a => a.fileId).filter(Boolean) as string[]));
      root.email.messages = root.email.messages.filter(row => !gone.has(row.id));
      const isPurgedEmailTarget = (target?: { view?: string; id?: string } | null) =>
        target?.view === 'emails' && typeof target.id === 'string' && gone.has(target.id);
      const purgedTaskIds = new Set((root.tasks || []).filter(task => isPurgedEmailTarget(task.target)).map(task => task.id));
      root.tasks = (root.tasks || []).filter(task => !isPurgedEmailTarget(task.target));
      root.calendar = (root.calendar || []).filter(entry => !isPurgedEmailTarget(entry.target));
      if (root.crm?.followUps?.length) {
        root.crm.followUps = root.crm.followUps.filter(f =>
          !(typeof f.sourceEmailId === 'string' && gone.has(f.sourceEmailId))
          && !(f.nextTaskId && purgedTaskIds.has(f.nextTaskId)),
        );
      }
      if (root.events?.length) {
        root.events = root.events.filter(ev => !(typeof ev.sourceEmailId === 'string' && gone.has(ev.sourceEmailId)));
      }
      // Mail attachments can also be evidence on business records. Check all remaining
      // references (not the file registry itself), matching the read projection's exact-ID rule.
      const stillUsed = new Set<string>();
      const walk = (value: unknown): void => {
        if (typeof value === 'string') { if (files.has(value)) stillUsed.add(value); }
        else if (Array.isArray(value)) value.forEach(walk);
        else if (value && typeof value === 'object') Object.values(value).forEach(walk);
      };
      walk({ ...root, files: [] });
      root.files = root.files.filter(file => !files.has(file.id) || stillUsed.has(file.id));
      log(root, context, rows[0].accountId, `彻底删除 ${rows.length} 封邮件`);
      return { id: rows[0].accountId, applied: rows.length };
    }
    case 'email.template.save': {
      const v = command.payload, existingTemplates = root.email.templates ?? [];
      const row = v.id ? existingTemplates.find(t => t.id === v.id) : undefined;
      if (v.id && !row) fail('模板不存在', 'NOT_FOUND');
      const name = text(v.name, '模板名称', true, 60), subject = text(v.subject, '主题', false, 300), body = text(v.body, '正文', true, 20000);
      if (existingTemplates.some(t => t.id !== row?.id && !t.archived && t.name === name)) fail('已有同名模板');
      if (!row && existingTemplates.length >= MAX_EMAIL_TEMPLATES) {
        fail(`邮件模板已达上限（最多 ${MAX_EMAIL_TEMPLATES} 个），请先清理旧模板再新建`, 'LIMIT_EXCEEDED');
      }
      const list = (root.email.templates ||= []);
      if (row) Object.assign(row, { name, subject, body, archived: v.archived === true, updatedAt: context.now, updatedBy: context.actorName });
      else list.push({ id: context.id(), name, subject, body, updatedAt: context.now, updatedBy: context.actorName });
      log(root, context, row?.id || list.at(-1)!.id, `${row ? (v.archived ? '停用' : '更新') : '新增'}邮件模板 ${name}`);
      return { id: row?.id || list.at(-1)!.id };
    }
    case 'email.account.remove': {
      const row = root.email.accounts.find(item => item.id === command.payload.id);
      const canAdminShared = row?.kind === 'shared' && !row.example && context.can?.('emails:admin') === true;
      if (!row || (!emailAccountAccessible(row, context.actorId) && !canAdminShared)) fail('邮箱不存在或当前账号无权使用', 'NOT_FOUND');
      const reason = text(command.payload.reason, '移除原因', true, 300);
      if (row!.credentialSet) fail('请先断开邮箱连接', 'PRECONDITION');
      if (row!.ownerId && row!.ownerId !== context.actorId && !canAdminShared) fail('邮箱只能由开通人移除', 'FORBIDDEN');
      if (root.email.sends.some(sd => sd.accountId === row!.id && ['sending', 'unknown', 'partial'].includes(emailSendEffectiveStatus(sd, Date.parse(context.now))))) fail('还有结果待核对或部分未送达的发送，请先核对或处理', 'PRECONDITION');
      // Messages, drafts and send records stay readable as history under the removed account.
      row!.removed = { at: context.now, actor: context.actorName, reason };
      row!.connection = 'not_connected';
      const byAdmin = !!row!.ownerId && row!.ownerId !== context.actorId && canAdminShared;
      log(root, context, row!.id, byAdmin ? `管理员移除共享邮箱 ${row!.address}（原接入人 ${row!.ownerName || row!.ownerId}）：${reason}` : `移除邮箱 ${row!.address}：${reason}`);
      return { id: row!.id };
    }
    case 'email.followUp': {
      const row = message(root, String(p.id), context);
      if (row.folder === 'trash') fail('请先恢复邮件再生成跟进', 'PRECONDITION');
      const note = text(p.note, '说明', false, 500), due = text(p.due, '截止日', true, 10);
      if (!isCalendarDay(due)) fail('截止日格式无效');
      // The follow-up goes to a real member who can see this mailbox; free-text names are not assignees.
      const ownerId = typeof command.payload.ownerId === 'string' && command.payload.ownerId ? command.payload.ownerId : context.actorId;
      const member = (root.members || []).find(m => m.userId === ownerId), owner = ownerId === context.actorId ? context.actorName : member?.name || '';
      if (!ownerId || ownerId !== context.actorId && !member) fail('请选择本公司在职成员作为负责人');
      if (!emailAccountAccessible(root.email.accounts.find(a => a.id === row.accountId)!, ownerId)) fail('负责人无权查看此邮箱，请使用已授权的共享邮箱');
      if (row.followUpTaskIds.length >= MAX_EMAIL_FOLLOWUPS_PER_MESSAGE) fail(`该邮件跟进任务已达上限（最多 ${MAX_EMAIL_FOLLOWUPS_PER_MESSAGE} 条）`, 'LIMIT_EXCEEDED');
      if (root.tasks.filter(t => t.kind === 'email-follow-up' || t.kind === 'email-extraction-review').length >= MAX_EMAIL_TASKS_GLOBAL) {
        fail(`邮件派生待办已达上限（最多 ${MAX_EMAIL_TASKS_GLOBAL} 条），请先清理已完成任务`, 'LIMIT_EXCEEDED');
      }
      if (root.calendar.length >= MAX_EMAIL_CALENDAR_EVENTS) fail(`日程总数已达上限（最多 ${MAX_EMAIL_CALENDAR_EVENTS} 条），请联系管理员清理后再试`, 'LIMIT_EXCEEDED');
      const id = context.id(), customerLink = row.links.map(l => emailLinkCustomerId(root, l)).find(Boolean), target = { view: 'emails', id: row.id };
      const customerBlockedForCrmFollowUp = Boolean(
        customerLink
        && ((root.market?.relations || []).some(r => r.customerId === customerLink && r.status === 'archived')
          || Boolean(relationHoldReason(root, { customerId: customerLink }))),
      );
      const allowCustomerFollowUp = !customerBlockedForCrmFollowUp && (
        context.canRecordCustomerFollowUp !== undefined
          ? context.canRecordCustomerFollowUp
          : (!context.can || context.can('relations:write'))
      );
      if (customerLink && root.crm && allowCustomerFollowUp && root.crm.followUps.length >= MAX_EMAIL_CRM_FOLLOWUPS) {
        fail(`跟进记录已达上限（${MAX_EMAIL_CRM_FOLLOWUPS} 条），请联系管理员归档后再建`, 'LIMIT_EXCEEDED');
      }
      root.tasks.unshift({ id, title: `跟进邮件：${row.subject}`, due, done: false, kind: 'email-follow-up', target, assigneeIds: [ownerId!] });
      root.calendar.push({ id: context.id(), title: `邮件跟进 · ${row.subject}`, date: due, time: '', note: `${owner}${note ? ' · ' + note : ''} · 来源：${row.from.name || row.from.address}`, target });
      // Linked to a customer: the follow-up also appears in the customer's follow-up history only when the actor holds CRM write authority for that customer.
      if (customerLink && root.crm && allowCustomerFollowUp) root.crm.followUps.unshift({ id: context.id(), customerId: customerLink, method: 'email', content: `邮件：${row.subject}${note ? '\n' + note : ''}`, at: row.at, nextDate: due, nextTaskId: id, link: null, actor: context.actorName, ...(context.actorId ? { actorId: context.actorId } : {}), createdAt: context.now, sourceEmailId: row.id, sourceEmailAccountId: row.accountId });
      row.followUpTaskIds.push(id); log(root, context, row.id, `生成邮件跟进（${owner}，${due}）`); return { id };
    }
    case 'email.submitExtraction': {
      const row = message(root, String(p.id), context);
      if (row.folder === 'trash') fail('请先恢复邮件再提交资料', 'PRECONDITION');
      const value = link(root, command.payload.link);
      if (!row.example && (!row.extractionReview || row.extractionReview.analysisId !== row.analysis?.id)) fail('请先复核当前整理结果', 'PRECONDITION');
      if (!row.extracted.length) fail('这封邮件没有可提交的抽取资料', 'PRECONDITION');
      if (!row.links.some(item => sameLink(item, value))) fail('请先确认关联该业务对象', 'PRECONDITION');
      if (row.submissions.some(item => sameLink(item.link, value) && (!row.extractionReview || item.review?.id === row.extractionReview.id))) fail('已向该对象提交过这份资料', 'PRECONDITION');
      const target = emailLinkTarget(root, value, linkVisibility)!, id = context.id();
      const ownerId = emailBusinessOwner(root, value) || (row.example ? context.actorId : undefined);
      if (!ownerId) fail('请先指定业务负责人', 'PRECONDITION');
      if (!ownerId || !emailAccountAccessible(root.email.accounts.find(a => a.id === row.accountId)!, ownerId)) fail('业务负责人无权查看此邮箱，请使用已授权的共享邮箱交接', 'PRECONDITION');
      if (row.submissions.length >= MAX_EMAIL_SUBMISSIONS_PER_MESSAGE) fail(`该邮件提交资料记录已达上限（最多 ${MAX_EMAIL_SUBMISSIONS_PER_MESSAGE} 条）`, 'LIMIT_EXCEEDED');
      if (root.tasks.filter(t => t.kind === 'email-follow-up' || t.kind === 'email-extraction-review').length >= MAX_EMAIL_TASKS_GLOBAL) {
        fail(`邮件派生待办已达上限（最多 ${MAX_EMAIL_TASKS_GLOBAL} 条），请先清理已完成任务`, 'LIMIT_EXCEEDED');
      }
      root.tasks.unshift({ id, title: `处理邮件资料：${target.label}`.slice(0, 100), due: mistBusinessDate(context.now), done: false, kind: 'email-extraction-review', target: { view: 'emails', id: row.id }, assigneeIds: [ownerId!] });
      // The business record's own history shows the submission (customer communication timeline, order / supplier events).
      const customerId = emailLinkCustomerId(root, value), entity = value.kind === 'customer' ? 'customer' : value.kind;
      root.events.unshift({ id: context.id(), entityType: entity, entityId: value.id, actor: context.actorName, at: context.now, text: `邮件资料：${row.subject}（来自 ${row.from.name || row.from.address}）`, fileIds: [], sourceEmailId: row.id, sourceEmailAccountId: row.accountId });
      if (customerId && value.kind !== 'customer') root.events.unshift({ id: context.id(), entityType: 'customer', entityId: customerId, actor: context.actorName, at: context.now, text: `邮件资料提交到${EMAIL_LINK_LABEL[value.kind]} ${target.label}：${row.subject}`, fileIds: [], sourceEmailId: row.id, sourceEmailAccountId: row.accountId });
      row.submissions.push({ at: context.now, actor: context.actorName, link: value, taskId: id, ...(row.extractionReview ? { review: JSON.parse(JSON.stringify(row.extractionReview)) } : {}) });
      log(root, context, row.id, `提交邮件资料到${EMAIL_LINK_LABEL[value.kind]} ${target.label}（待处理）`); return { id: row.id };
    }
    case 'email.draft.save': {
      const { draft } = draftOf(root, command.payload.input || ({} as EmailDraftInput), context);
      const existing = command.payload.id ? root.email.drafts.find(row => {
        if (row.id !== command.payload.id) return false;
        const draftOwner = root.email.accounts.find(item => item.id === row.accountId);
        return !!draftOwner && emailAccountAccessible(draftOwner, context.actorId);
      }) || fail('草稿不存在或已删除', 'NOT_FOUND') : undefined;
      if (existing && existing.accountId !== draft.accountId) fail('草稿不能跨邮箱变更发件账号', 'CONFLICT');
      if (existing) { Object.assign(existing, draft, { updatedAt: context.now, updatedBy: context.actorName }); if (!draft.replyToId) delete existing.replyToId; return { id: existing.id }; }
      if (root.email.drafts.length >= MAX_EMAIL_DRAFTS_GLOBAL) fail(`草稿总数已达上限（最多 ${MAX_EMAIL_DRAFTS_GLOBAL} 封），请先清理无用草稿`, 'LIMIT_EXCEEDED');
      if (root.email.drafts.filter(d => d.accountId === draft.accountId).length >= MAX_EMAIL_DRAFTS_PER_ACCOUNT) {
        fail(`当前邮箱草稿已达上限（最多 ${MAX_EMAIL_DRAFTS_PER_ACCOUNT} 封），请先删除无用草稿`, 'LIMIT_EXCEEDED');
      }
      const id = context.id(); root.email.drafts.unshift({ ...draft, id, createdAt: context.now, updatedAt: context.now, updatedBy: context.actorName }); return { id };
    }
    case 'email.draft.delete': {
      const target = root.email.drafts.find(row => row.id === String(p.id));
      if (!target) fail('草稿不存在或已删除', 'NOT_FOUND');
      account(root, target!.accountId, context);
      root.email.drafts = root.email.drafts.filter(row => row.id !== target!.id); return { id: target!.id };
    }
    case 'email.account.save': { const old = command.payload.id ? root.email.accounts.find(a => a.id === command.payload.id) : undefined; if (old?.removed) fail('该邮箱已移除', 'PRECONDITION'); return saveAccount(root, command.payload, context); }
    case 'email.server.account': {
      const row = root.email.accounts.find(item => item.id === p.id);
      const canAdminShared = row?.kind === 'shared' && !row.example && context.can?.('emails:admin') === true;
      if (!row || (!emailAccountAccessible(row, context.actorId) && !canAdminShared)) fail('邮箱不存在或当前账号无权使用', 'NOT_FOUND');
      if (row!.example) fail('示例邮箱没有真实连接', 'PRECONDITION');
      const v = command.payload;
      if (v.connection !== undefined) { if (!['not_connected', 'connected', 'syncing', 'partial', 'error'].includes(v.connection)) fail('连接状态无效'); row!.connection = v.connection; }
      if (v.credentialSet !== undefined) row!.credentialSet = !!v.credentialSet;
      if (v.lastError !== undefined) row!.lastError = v.lastError ? { code: clip(v.lastError.code, 60), message: clip(v.lastError.message, 300), at: isoAt(v.lastError.at, context.now) } : null;
      if (v.syncStartedAt !== undefined) row!.syncStartedAt = v.syncStartedAt ? isoAt(v.syncStartedAt, context.now) : null;
      const byAdmin = !!row!.ownerId && row!.ownerId !== context.actorId && canAdminShared;
      if (v.credentialSet === false) { row!.connection = 'not_connected'; log(root, context, row!.id, byAdmin ? `管理员断开共享邮箱 ${row!.address}（接入人 ${row!.ownerName || row!.ownerId}）` : `断开邮箱 ${row!.address}`); }
      else if (v.credentialSet === true) log(root, context, row!.id, byAdmin ? `管理员为共享邮箱 ${row!.address} 绑定凭据并通过登录校验` : `邮箱 ${row!.address} 已通过登录校验并绑定凭据`);
      return { id: row!.id };
    }
    case 'email.server.sync': return applySync(root, command.payload, context);
    case 'email.server.state': {
      const a = account(root, command.payload.accountId, context);
      if ((a.sourceGeneration || 1) !== command.payload.source) fail('邮箱来源已变化', 'CONFLICT');
      if (!isRecord(command.payload.observation)) fail('邮件远端状态格式无效');
      applyMailObservation(root, a.id, command.payload.observation, context);
      return { id: command.payload.observation.id };
    }
    case 'email.server.send.begin': return beginSend(root, command.payload, context);
    case 'email.server.send.finish': return finishSend(root, command.payload, context);
  }
  return fail('未知邮件操作');
}

const lower = (value: unknown) => clip(value, 254).trim().toLowerCase();
/** 写回投递结果：只改本次投递中（pending）的收件人；已被接收的收件人结果不会被后续尝试覆盖。 */
function finishSend(root: MistState, v: Extract<EmailCommand, { type: 'email.server.send.finish' }>['payload'], context: MistContext) {
  const row = send(root, v?.id, context), outcome = v.outcome, owner = root.email.accounts.find(item => item.id === row.accountId)!;
  const rows = emailSendRecipients(row).map(item => ({ ...item }));
  const attempt = (value: EmailSendAttempt['outcome'], message = clip(v.message, 300), recipients?: string[]) => row.attempts.push({ at: context.now, actor: context.actorName, outcome: value, code: clip(v.code, 60), message, ...(recipients ? { recipients } : {}) });
  const mark = (item: EmailSendRecipient, status: EmailRecipientStatus, reply: string) => Object.assign(item, { status, reply: clip(reply, 300), at: context.now });
  const hadCopy = !!row.sentMessageId;
  const done = (extra: Record<string, unknown> = {}) => {
    row.recipients = rows;
    row.status = sendStatusOf(rows); row.updatedAt = context.now;
    const copy = rows.some(item => item.status === 'accepted') ? recordSent(root, row, context) : undefined;
    return { id: row.id, status: row.status, ...(copy ? { sentMessageId: copy, firstCopy: !hadCopy } : {}), recipients: rows.map(item => ({ address: item.address, status: item.status })), ...extra };
  };
  if (outcome === 'verified' || outcome === 'not_found') {
    if (emailSendEffectiveStatus(row, Date.parse(context.now)) !== 'unknown') fail('只有结果待核对的发送需要核对', 'PRECONDITION');
    // 中断后停在"发送中"的收件人同样按无法确认处理。
    for (const item of rows) if (item.status === 'pending') mark(item, 'unknown', '投递过程中断，结果无法确认');
    const open = rows.filter(item => item.status === 'unknown');
    if (outcome === 'not_found') {
      if (row.attempts.length >= 100) fail('发送核对记录已达上限（最多 100 条），请直接确认或结束该发送记录', 'LIMIT_EXCEEDED');
      attempt('not_found'); log(root, context, row.id, `核对发送结果：未在本邮箱找到 ${row.subject}，仍待确认`); return done({ confirmed: false });
    }
    // 只有本邮箱收件箱里出现该 Message-ID，才是本邮箱自身收到的证据；已发送 / 归档里的副本可能是本系统或客户端写入的发件副本，只能记为"有副本"。
    // 且仅当待确认的收件人全部是本邮箱自身地址时才据此确认，其他收件人保持待确认。
    const self = new Set([owner.address, ...owner.aliases].map(item => item.toLowerCase()));
    const inbox = Array.isArray(v.foundIn) && v.foundIn.includes('inbox');
    if (inbox && open.length && open.every(item => self.has(item.address))) {
      for (const item of open) mark(item, 'accepted', clip(v.response || '已在本邮箱中按 Message-ID 找到该邮件', 300));
      attempt('verified', clip(v.message, 300), open.map(item => item.address)); row.response = clip(v.response || '已在本邮箱中核对到该邮件', 300);
      return done({ confirmed: true });
    }
    if (row.attempts.length >= 100) fail('发送核对记录已达上限（最多 100 条），请直接确认或结束该发送记录', 'LIMIT_EXCEEDED');
    attempt('copy_found', inbox ? '本邮箱收件箱中有该邮件，但不能据此确认其他收件人是否收到，仍待确认' : '只在本邮箱的已发送 / 归档中找到副本（可能是发件副本），不能证明任何收件人已收到，仍待确认', open.map(item => item.address));
    log(root, context, row.id, `核对发送结果：本邮箱中有 ${row.subject} 的副本，其他收件人仍待确认`);
    return done({ confirmed: false, copyFound: true });
  }
  if (row.status !== 'sending') fail('发送记录不在发送中，不能重复写回结果', 'PRECONDITION');
  if (!['accepted', 'failed', 'unknown'].includes(outcome)) fail('发送结果无效');
  const targets = rows.filter(item => item.status === 'pending'), envelope = targets.map(item => item.address);
  const rejected = new Map((Array.isArray(v.rejected) ? v.rejected : []).map(item => [lower(item?.address), clip(item?.reply, 300)] as const).filter(([address]) => address));
  const accepted = new Set((Array.isArray(v.accepted) ? v.accepted : []).map(lower).filter(Boolean)), listed = accepted.size > 0 || rejected.size > 0;
  row.response = clip(v.response || '', 300);
  if (outcome === 'accepted') {
    // 服务器接收了正文：逐个对应接收/拒收清单；服务器未回报的收件人如实记为无法确认。两份清单都为空时按整封接收处理。
    for (const item of targets) {
      if (rejected.has(item.address)) mark(item, 'rejected', rejected.get(item.address) || '发信服务器拒收该收件人');
      else if (accepted.has(item.address) || !listed) mark(item, 'accepted', row.response || '发信服务器已接收');
      else mark(item, 'unknown', '发信服务器未回报该收件人的结果');
    }
    const ok = targets.filter(item => item.status === 'accepted'), notOk = targets.filter(item => item.status !== 'accepted');
    attempt(notOk.length ? (ok.length ? 'partial' : 'failed') : 'accepted', clip(v.message, 300), envelope);
    if (notOk.length) log(root, context, row.id, ok.length ? `部分收件人未被接收：${row.subject}（${notOk.map(item => item.address).join('、')}）` : `发送失败：${row.subject}（全部收件人被拒）`);
    else if (hadCopy) log(root, context, row.id, `补发成功（服务器已接收）：${row.subject} → ${envelope.join('、')}`);
    return done();
  }
  for (const item of targets) {
    if (outcome === 'unknown') mark(item, 'unknown', clip(v.message, 300));
    else if (rejected.has(item.address)) mark(item, 'rejected', rejected.get(item.address) || clip(v.message, 300));
    else mark(item, 'failed', clip(v.response || v.message, 300));
  }
  attempt(outcome, clip(v.message, 300), envelope);
  log(root, context, row.id, outcome === 'failed' ? `发送失败：${row.subject}（${clip(v.message, 120)}）` : `发送结果不确定：${row.subject}，请核对后再决定是否重发`);
  return done();
}

function saveAccount(root: MistState, payload: { id?: string; input: EmailAccountInput }, context: MistContext): { id: string } {
  if (!context.actorId) fail('需要登录账号才能接入邮箱', 'FORBIDDEN');
  const input = (payload?.input || {}) as EmailAccountInput;
  const address = text(input.address, '邮箱地址', true, 254).toLowerCase(); if (!EMAIL_RE.test(address)) fail('邮箱地址格式无效');
  const displayName = text(input.displayName, '显示名称', true, 80), signature = text(input.signature, '签名', false, 2000);
  const kind = input.kind === 'shared' ? 'shared' : input.kind === 'personal' ? 'personal' : fail('邮箱类型无效');
  const aliases = [...new Set((Array.isArray(input.aliases) ? input.aliases : []).map(item => text(item, '别名', false, 254).toLowerCase()).filter(item => item && item !== address))];
  if (aliases.length > 10) fail('别名最多 10 个'); for (const item of aliases) if (!EMAIL_RE.test(item)) fail(`别名格式无效：${item}`);
  const transport = transportOf(input.transport);
  const roster = Array.isArray((root as any).members) ? (root as any).members as Array<{ userId: string; name: string }> : [];
  const allowed = new Set([...(Array.isArray((root as any).memberIds) ? (root as any).memberIds : []), ...roster.map(item => item.userId)]);
  const existing = payload?.id ? root.email.accounts.find(row => row.id === payload.id) : undefined;
  const canAdminShared = existing?.kind === 'shared' && !existing.example && context.can?.('emails:admin') === true;
  if (payload?.id && (!existing || (!emailAccountAccessible(existing, context.actorId) && !canAdminShared))) fail('邮箱不存在或当前账号无权使用', 'NOT_FOUND');
  if (existing && (existing.example || (existing.ownerId !== context.actorId && !canAdminShared))) fail(existing.example ? '示例邮箱不能改为真实邮箱，请新建账号' : '只有接入该邮箱的本人可以修改账号设置', 'FORBIDDEN');
  if (root.email.accounts.some(row => row.id !== existing?.id && !row.example && !row.removed && row.address === address)) fail('该邮箱已在本公司接入', 'CONFLICT');
  let nextOwnerId = existing?.ownerId || context.actorId!;
  if (input.ownerId !== undefined && input.ownerId !== nextOwnerId) {
    if (!existing || existing.kind !== 'shared' || !canAdminShared) fail('只有邮件管理员可以移交共享邮箱接入人', 'FORBIDDEN');
    const requestedOwnerId = text(input.ownerId, '接入人', true, 200);
    if (requestedOwnerId !== context.actorId && !allowed.has(requestedOwnerId)) fail('新接入人必须是本公司的成员', 'NOT_FOUND');
    nextOwnerId = requestedOwnerId;
  }
  if (existing && existing.kind === 'shared' && kind === 'personal') {
    if (!canAdminShared) fail('只有邮件管理员可以将共享邮箱改为个人邮箱', 'FORBIDDEN');
    if (nextOwnerId !== context.actorId) fail('不能将他人的共享邮箱改为个人邮箱', 'FORBIDDEN');
  }
  const nextOwnerName = existing && nextOwnerId === existing.ownerId
    ? existing.ownerName
    : nextOwnerId === context.actorId
      ? context.actorName
      : roster.find(item => item.userId === nextOwnerId)?.name || nextOwnerId;
  const memberIds = kind === 'personal' ? [] : [...new Set((Array.isArray(input.memberIds) ? input.memberIds : []).map(String))].filter(id => id !== nextOwnerId);
  for (const id of memberIds) if (!allowed.has(id)) fail('共享成员必须是本公司的成员', 'NOT_FOUND');
  const memberNames = memberIds.map(id => roster.find(item => item.userId === id)?.name || id);
  if (existing) {
    // 先比较再写入：收信来源（地址/收信服务器/端口/加密/用户名）变化 → 新代际并清空游标；仅发信设置变化 → 只需重新校验凭据，保留收信游标与历史。
    const before = existing.transport, sourceChanged = imapSourceKey(existing.address, before) !== imapSourceKey(address, transport);
    const smtpChanged = !before || before.smtpHost !== transport.smtpHost || before.smtpPort !== transport.smtpPort || before.smtpSecure !== transport.smtpSecure;
    const ownerChanged = existing.ownerId !== nextOwnerId, oldOwnerName = existing.ownerName || existing.ownerId || '未指定';
    const adminManaged = existing.ownerId !== context.actorId && canAdminShared;
    const rebind = sourceChanged || smtpChanged, kept = root.email.messages.filter(row => row.accountId === existing.id && !row.example).length;
    Object.assign(existing, { address, displayName, kind, ownerId: nextOwnerId, ownerName: nextOwnerName, memberIds, memberNames, aliases, signature, transport });
    if (rebind) Object.assign(existing, { credentialSet: false, connection: 'not_connected', lastError: null });
    if (sourceChanged) Object.assign(existing, { sourceGeneration: (existing.sourceGeneration || 1) + 1, folders: [], failedFolders: [], lastSyncAt: null, syncStartedAt: null });
    const baseLog = sourceChanged
      ? `更换邮箱 ${address} 的收信来源，需要重新校验凭据；将从新来源重新同步，已同步的 ${kept} 封邮件保留`
      : rebind ? `修改邮箱 ${address} 的发信设置，需要重新校验凭据（收信同步进度保留）` : `更新邮箱 ${address} 的设置`;
    const auditText = ownerChanged
      ? `管理员移交共享邮箱 ${address} 管理权：${oldOwnerName}→${nextOwnerName}${rebind ? `；${baseLog}` : ''}`
      : adminManaged ? `管理员维护共享邮箱：${baseLog}` : baseLog;
    log(root, context, existing.id, auditText);
    return { id: existing.id };
  }
  const activeAccounts = root.email.accounts.filter(a => !a.removed && !a.example);
  if (activeAccounts.length >= MAX_EMAIL_ACCOUNTS_GLOBAL) fail(`公司有效邮箱账号已达上限（最多 ${MAX_EMAIL_ACCOUNTS_GLOBAL} 个），请先移除停用邮箱`, 'LIMIT_EXCEEDED');
  if (kind === 'personal' && nextOwnerId && activeAccounts.filter(a => a.kind === 'personal' && a.ownerId === nextOwnerId).length >= MAX_EMAIL_ACCOUNTS_PER_USER) {
    fail(`个人邮箱账号已达上限（最多 ${MAX_EMAIL_ACCOUNTS_PER_USER} 个），请先移除停用邮箱`, 'LIMIT_EXCEEDED');
  }
  const id = context.id();
  root.email.accounts.push({ id, address, displayName, kind, ownerId: nextOwnerId, ownerName: nextOwnerName, memberIds, memberNames, aliases, signature, transport, connection: 'not_connected', credentialSet: false, lastError: null, lastSyncAt: null, failedFolders: [], folders: [], syncStartedAt: null, sourceGeneration: 1, example: false });
  log(root, context, id, `接入${kind === 'shared' ? '共享' : '个人'}邮箱 ${address}（待校验凭据）`);
  return { id };
}

/** Only server observations enter here. Pending user intent is supplied from the protected outbox under the write lock. */
export function applyMailObservation(root: MistState, accountId: string, o: MailStateObservation, context: MistContext) {
  if (!isRecord(o) || !isRecord(o.expected)) fail('邮件远端状态格式无效');
  const row = root.email.messages.find(m => m.id === o.id && m.accountId === accountId);
  const a = root.email.accounts.find(a => a.id === accountId);
  if (!row || !a || sourceOf(row) !== (a.sourceGeneration || 1) || !row.remote || !sameRemote(row.remote, o.expected)) return;
  if (o.missing) { row.remoteMissing = true; return; }
  if (!isRecord(o.remote) || !['inbox', 'sent', 'archive', 'trash'].includes(o.folder || '') || typeof o.read !== 'boolean' || typeof o.starred !== 'boolean') fail('远端状态无效');
  validateMailRemote(o.remote!);
  const pending = ((context as MistContext & {mailPendingFields?: Record<string, MailStateField[]>}).mailPendingFields || {})[row.id] || [];
  const oldFolder = row.remoteState?.folder || row.folder;
  row.remote = { ...o.remote! }; row.remoteMissing = false;
  row.remoteState = { read: o.read!, starred: o.starred!, folder: o.folder! };
  if (!pending.includes('read')) row.read = o.read!;
  if (!pending.includes('starred')) row.starred = o.starred!;
  if (!pending.includes('folder')) {
    if (o.folder === 'trash' && oldFolder !== 'trash') row.previousFolder = oldFolder;
    else if (o.folder !== 'trash') delete row.previousFolder;
    row.folder = o.folder!;
  }
}
export const sameRemote = (a: MailRemoteRef, b: MailRemoteRef) => isRecord(a) && isRecord(b) && a.folder === b.folder && a.uid === b.uid && a.uidValidity === b.uidValidity;
function validateMailRemote(r: MailRemoteRef) {
  if (!isRecord(r)) fail('远端邮件编号无效');
  text(r.folder, '远端文件夹', true, 200);
  if (!Number.isSafeInteger(r.uid) || r.uid < 1 || !Number.isSafeInteger(r.uidValidity) || r.uidValidity < 0 || r.hash !== undefined && !/^[a-f0-9]{64}$/.test(r.hash)) fail('远端邮件编号无效');
}

function applySync(root: MistState, payload: Extract<EmailCommand, { type: 'email.server.sync' }>['payload'], context: MistContext) {
  const ownerCheck = account(root, payload?.accountId, context); if (ownerCheck.example) fail('示例邮箱不能同步', 'PRECONDITION');
  // 同步开始后邮箱改了收信来源：本次拉到的是旧来源的数据，整体作废，避免写进新代际。
  const generation = ownerCheck.sourceGeneration || 1;
  if (payload.source !== undefined && Number(payload.source) !== generation) fail('邮箱收信设置已在同步期间修改，本次同步结果作废，请重新同步', 'CONFLICT');
  if (payload.observations !== undefined && !Array.isArray(payload.observations)) fail('邮件同步状态变更格式无效');
  const prevEmail = structuredClone(root.email), prevFiles = structuredClone(root.files), prevEvents = structuredClone(root.events);
  try {
  const owner = root.email.accounts.find(a => a.id === ownerCheck.id)!;
  for (const observation of payload.observations || []) {
    if (!isRecord(observation)) fail('邮件同步状态变更格式无效');
    applyMailObservation(root, owner.id, observation as MailStateObservation, context);
  }
  const folders = Array.isArray(payload.folders) ? payload.folders : [], incoming = Array.isArray(payload.messages) ? payload.messages : [], files = Array.isArray(payload.files) ? payload.files : [];
  if (incoming.length > 500 || files.length > 1000) fail('单次同步数量超过上限');
  const fileById = new Map<string, StoredFile>();
  for (const f of files) {
    if (!isRecord(f)) fail('附件信息无效');
    text(f.id, '文件ID', true, 120); text(f.name, '文件名', true, 240); text(f.mimeType, '文件类型', true, 160);
    if (typeof f.storageKey !== 'string' || !/^[A-Za-z0-9/_-]+$/.test(f.storageKey) || f.storageKey.includes('..') || !Number.isSafeInteger(f.size) || f.size < 0 || f.size > 50 * 1024 * 1024) fail('附件信息无效');
    if (root.files.some(x => x.id === f.id) || fileById.has(f.id)) fail('附件已存在', 'CONFLICT');
    fileById.set(f.id, f);
  }
  const key = (r: { folder: string; uid: number; uidValidity: number }) => `${r.folder}\u0000${r.uidValidity}\u0000${r.uid}`;
  // 去重与 Message-ID 合并只在当前收信来源代际内进行；旧来源的邮件保留，但不会让新来源的同号 UID 被误判为重复。
  const accountTotalBase = root.email.messages.filter(row => row.accountId === owner.id).length;
  const mine = root.email.messages.filter(row => row.accountId === owner.id && sourceOf(row) === generation);
  const seen = new Set(mine.filter(row => row.remote).map(row => key(row.remote!)));
  const usedFiles = new Set<string>(); let added = 0, merged = 0, skipped = 0;
  for (const m of incoming) {
    if (!isRecord(m) || !isRecord(m.remote)) fail('远端邮件格式无效');
    const remote = { folder: text(m.remote.folder, '远端文件夹', true, 200), uid: Number(m.remote.uid), uidValidity: Number(m.remote.uidValidity) };
    if (!Number.isSafeInteger(remote.uid) || remote.uid < 1 || !Number.isSafeInteger(remote.uidValidity) || remote.uidValidity < 0) fail('远端邮件编号无效');
    if (!(['inbox', 'sent', 'archive', 'trash'] as string[]).includes(m.folder)) fail('邮件文件夹无效');
    if (seen.has(key(remote))) { skipped++; continue; }
    seen.add(key(remote));
    if (m.hash && !/^[a-f0-9]{64}$/.test(m.hash)) fail('邮件原件校验值无效');
    if (m.hash) Object.assign(remote, { hash: m.hash });
    const messageId = cleanHeaderId(m.messageId, 300);
    // 同一封邮件（Message-ID 相同）已在本邮箱同一文件夹中：补上远端身份，不重复入库（例如本系统发出后又在已发送中同步到）。
    // UIDVALIDITY 变化后同一远端文件夹重新编号：按 Message-ID 认回原记录，只更新远端身份。
    const twin = messageId ? mine.find(row => row.messageId === messageId && (row.remote ? row.remote.folder === remote.folder && row.remote.uidValidity !== remote.uidValidity && !!row.remote.hash && row.remote.hash === m.hash : row.folder === m.folder || row.previousFolder === m.folder)) : undefined;
    if (twin) { applyMailObservation(root, owner.id, {id:twin.id,expected:twin.remote || remote,remote,folder:m.folder,read:!!m.read,starred:!!m.starred},context); twin.remote=remote; twin.remoteState={folder:m.folder,read:!!m.read,starred:!!m.starred}; merged++; continue; }
    if (root.email.messages.length >= MAX_EMAIL_MESSAGES_GLOBAL) fail(`邮件总数已达上限（最多 ${MAX_EMAIL_MESSAGES_GLOBAL} 封），请先清理无用邮件`, 'LIMIT_EXCEEDED');
    if (accountTotalBase + added >= MAX_EMAIL_MESSAGES_PER_ACCOUNT) fail(`当前邮箱邮件已达上限（最多 ${MAX_EMAIL_MESSAGES_PER_ACCOUNT} 封），请先清理无用邮件`, 'LIMIT_EXCEEDED');
    const inReplyTo = cleanHeaderId(m.inReplyTo, 300);
    const refs = [inReplyTo, ...(Array.isArray(m.references) ? m.references.map(item => cleanHeaderId(item, 300)) : [])].filter(Boolean);
    const parent = refs.length ? mine.find(row => row.messageId && refs.includes(row.messageId)) : undefined;
    const id = context.id();
    const attachments: EmailAttachment[] = (Array.isArray(m.attachments) ? m.attachments : []).slice(0, 50).map(a => {
      if (!isRecord(a)) fail('同步附件格式无效');
      if (a.fileId && (!fileById.has(a.fileId) || usedFiles.has(a.fileId))) fail('同步附件与文件记录不一致');
      if (a.fileId) usedFiles.add(a.fileId);
      return { id: context.id(), name: clip(a.name, 240) || '未命名附件', size: Number.isSafeInteger(a.size) && a.size >= 0 ? a.size : 0, contentType: clip(a.contentType, 160) || 'application/octet-stream', ...(a.fileId ? { fileId: a.fileId } : {}), ...(a.omitted ? { omitted: clip(a.omitted, 120) } : {}) };
    });
    const row: EmailMessage = {
      id, accountId: owner.id, folder: m.folder, threadId: parent?.threadId || id, from: addressRow(m.from), to: (Array.isArray(m.to) ? m.to : []).slice(0, 100).map(addressRow), cc: (Array.isArray(m.cc) ? m.cc : []).slice(0, 100).map(addressRow),
      subject: clip(m.subject, 300) || '（无主题）', body: clip(m.body, 100000), at: isoAt(m.at, context.now), attachments, read: m.folder === 'sent' ? true : !!m.read, starred: !!m.starred, important: false, remoteState: {folder:m.folder,read:m.folder === 'sent' || !!m.read,starred:!!m.starred},
      category: { label: '', source: 'none', detail: '未配置分类规则' }, extracted: [], links: [], followUpTaskIds: [], submissions: [], example: false, remote, source: generation, ...(messageId ? { messageId } : {}), ...(inReplyTo ? { inReplyTo } : {}), ...(refs.length ? { references: [...new Set(refs)].slice(-20) } : {}),
    };
    root.email.messages.push(row); mine.push(row); added++;
  }
  for (const f of fileById.values()) if (usedFiles.has(f.id)) root.files.push({ ...f });
  const stored = owner.folders || (owner.folders = []);
  for (const f of folders) {
    if (!isRecord(f)) fail('远端文件夹同步状态格式无效');
    const entry: EmailFolderSync = { remote: text(f.remote, '远端文件夹', true, 200), folder: (['inbox', 'sent', 'archive', 'trash'] as string[]).includes(f.folder) ? f.folder : fail('邮件文件夹无效'), uidValidity: Number(f.uidValidity) || 0, lastUid: Math.max(0, Number(f.lastUid) || 0), lastSyncAt: f.lastSyncAt ? isoAt(f.lastSyncAt, context.now) : null, ...(f.error ? { error: clip(f.error, 300) } : {}) };
    const index = stored.findIndex(item => item.remote === entry.remote);
    if (index >= 0) stored[index] = entry.error ? { ...stored[index], error: entry.error } : entry; else stored.push(entry);
  }
  const failed = stored.filter(item => item.error);
  owner.failedFolders = [...new Set(failed.map(item => FOLDER_LABEL[item.folder] || item.remote))];
  if (payload.lastError !== undefined && payload.lastError !== null && !isRecord(payload.lastError)) fail('邮箱同步错误信息格式无效');
  owner.lastError = payload.lastError ? { code: clip(payload.lastError.code, 60), message: clip(payload.lastError.message, 300), at: isoAt(payload.lastError.at, context.now) } : null;
  const okCount = folders.filter(item => !item.error).length;
  owner.connection = owner.lastError && !okCount ? 'error' : failed.length ? (okCount || stored.length > failed.length ? 'partial' : 'error') : 'connected';
  if (okCount) owner.lastSyncAt = isoAt(payload.at, context.now);
  owner.syncStartedAt = null;
  log(root, context, owner.id, `同步邮箱 ${owner.address}：新增 ${added} 封${merged ? `，合并 ${merged} 封` : ''}${skipped ? `，跳过重复 ${skipped} 封` : ''}${failed.length ? `；${owner.failedFolders.join('、')}同步失败` : ''}`);
  return { id: owner.id, added, merged, skipped, fileIds: [...usedFiles] };
  } catch (err) {
    root.email = prevEmail;
    root.files = prevFiles;
    root.events = prevEvents;
    throw err;
  }
}

function beginSend(root: MistState, payload: Extract<EmailCommand, { type: 'email.server.send.begin' }>['payload'], context: MistContext) {
  if (!context.actorId) fail('需要登录账号才能发送', 'FORBIDDEN');
  if (payload?.mode === 'retry') {
    const row = send(root, payload.id, context), status = emailSendEffectiveStatus(row, Date.parse(context.now));
    const retryOwner = account(root, row.accountId, context);
    if (retryOwner.removed) fail('该邮箱已移除', 'PRECONDITION');
    if (retryOwner.example) fail('示例邮箱不能发送真实邮件', 'PRECONDITION');
    if (!retryOwner.credentialSet || retryOwner.connection === 'not_connected') fail('该邮箱尚未完成凭据绑定，不能发送', 'PRECONDITION');
    if (status === 'sent') fail('该邮件已发送，不能重复发送', 'PRECONDITION');
    if (row.supersededById) fail('该发送记录已由新的发送取代，不能再重发；请查看新的发送记录', 'PRECONDITION');
    if (status === 'sending') fail('该邮件正在发送，请稍后查看结果', 'PRECONDITION');
    if (status === 'unknown' && payload.confirmUnknown !== true) fail('上次发送结果不确定：请先核对对方或已发送中是否已收到，确认未送达后再重发', 'SEND_RESULT_UNCERTAIN');
    // 只重发尚未被服务器接收的收件人；已接收的收件人不会再收到第二封。
    const rows = emailSendRecipients(row).map(item => ({ ...item })), targets = rows.filter(item => item.status !== 'accepted');
    if (!targets.length) fail('所有收件人都已被服务器接收，不需要重发', 'PRECONDITION');
    if (row.attempts.length >= 100) fail('该邮件重试记录已达上限（最多 100 次），请新建发送', 'LIMIT_EXCEEDED');
    row.recipients = rows;
    for (const item of targets) Object.assign(item, { status: 'pending', reply: '', at: null });
    row.status = 'sending'; row.updatedAt = context.now;
    const only = rows.length > targets.length, list = targets.map(item => item.address);
    row.attempts.push({ at: context.now, actor: context.actorName, outcome: 'claimed', code: status === 'unknown' ? 'RETRY_CONFIRMED_UNDELIVERED' : only ? 'RETRY_REJECTED_ONLY' : 'RETRY_AFTER_FAILURE', message: `${status === 'unknown' ? '已确认未送达，重新发送' : '上次明确未送出，重新发送'}${only ? `（仅发给尚未接收的收件人：${list.join('、')}）` : ''}`, recipients: list });
    log(root, context, row.id, `重新发送：${row.subject}${only ? `（仅 ${list.join('、')}）` : ''}`);
    return { id: row.id, status: row.status, existing: false, recipients: list };
  }
  if (payload?.mode !== 'new') fail('发送方式无效');
  const requestKey = text(payload.requestKey, '发送请求编号', true, 80); if (!/^[A-Za-z0-9_-]{8,80}$/.test(requestKey)) fail('发送请求编号无效');
  const { owner, draft } = draftOf(root, payload.input || ({} as EmailDraftInput), context);
  const forwardOfId = payload.forwardOfId ? sameAccountMessage(root, String(payload.forwardOfId), owner.id, context, '转发邮件不属于当前发件邮箱').id : undefined;
  const fingerprint = emailSendFingerprint({ ...draft, accountId: owner.id, ...(forwardOfId ? { forwardOfId } : {}) }), now = Date.parse(context.now);
  // 同一发送意图重放：内容一致回到原记录（不再投递）；内容不一致明确拒绝，不能拿旧结果冒充新内容已发送。
  // 别名（aliasKeys）同样按 prior 处理：原记录变成 sent / failed / 被取代之后，用别名 key 重放也只回到原记录。
  const prior = root.email.sends.find(row => row.createdById === context.actorId && (row.requestKey === requestKey || (row.aliasKeys || []).includes(requestKey)));
  if (prior) {
    account(root, prior.accountId, context);
    if (storedFingerprint(prior) !== fingerprint) fail('这次发送请求的内容与原发送记录不一致（收件人、主题、正文或附件已变化），未发送；原记录保留在发送记录中', 'SEND_INTENT_CONFLICT');
    return { id: prior.id, status: emailSendEffectiveStatus(prior, now), existing: true, ...(prior.requestKey !== requestKey ? { recovered: true, recoveredFor: requestKey } : {}) };
  }
  // 未决的原发送（发送中 / 结果不确定 / 部分未接收）不能被新意图绕过：同一草稿或同内容一律回到原记录，由核对或显式重发处理。
  const accessibleAccount = (accountId: string) => {
    const row = root.email.accounts.find(item => item.id === accountId);
    return !!row && emailAccountAccessible(row, context.actorId);
  };
  const open = (row: EmailSend) => !row.supersededById && ['sending', 'unknown', 'partial'].includes(emailSendEffectiveStatus(row, now));
  const mineSends = root.email.sends.filter(row => row.createdById === context.actorId && accessibleAccount(row.accountId));
  const pending = mineSends.find(row => open(row) && ((payload.draftId && row.draftId === payload.draftId) || (row.accountId === owner.id && storedFingerprint(row) === fingerprint)));
  if (pending) {
    if (payload.draftId && pending.draftId === payload.draftId && storedFingerprint(pending) !== fingerprint) fail('这份草稿上次的发送尚未确认结果，请先在待发送中核对或处理原记录，再发送修改后的内容', 'SEND_PENDING_VERIFY');
    // 同主体（mineSends）、同邮箱、同内容指纹：把新 key 持久登记为原记录的别名，回执响应丢失后用该 key 核对仍回到原记录。
    if (pending.accountId === owner.id && pending.createdById === context.actorId && storedFingerprint(pending) === fingerprint) {
      pending.aliasKeys = [...new Set([...(pending.aliasKeys || []), requestKey])].slice(-50);
      log(root, context, pending.id, `新的发送请求回到未决的原发送记录（未重复投递）：${pending.subject}`);
      return { id: pending.id, status: emailSendEffectiveStatus(pending, now), existing: true, recovered: true, recoveredFor: requestKey };
    }
    return { id: pending.id, status: emailSendEffectiveStatus(pending, now), existing: true, recovered: true };
  }
  if (owner.example) fail('示例邮箱不能发送真实邮件', 'PRECONDITION');
  if (!owner.credentialSet || owner.connection === 'not_connected') fail('该邮箱尚未完成凭据绑定，不能发送', 'PRECONDITION');
  if (!draft.to && !draft.cc && !draft.bcc) fail('请填写收件人');
  if (payload.draftId) {
    const d = root.email.drafts.find(row => row.id === payload.draftId);
    if (!d || !accessibleAccount(d.accountId)) fail('草稿不存在或已删除', 'NOT_FOUND');
  }
  const messageId = text(payload.messageId, 'Message-ID', true, 300); if (!/^<[^<>\s@]{3,200}@[^<>\s@]{1,200}>$/.test(messageId)) fail('Message-ID 无效');
  if (root.email.sends.length >= MAX_EMAIL_SENDS) fail(`发件记录已达上限（最多 ${MAX_EMAIL_SENDS} 条），请联系管理员归档清理后再发送`, 'LIMIT_EXCEEDED');
  const id = context.id();
  // 明确失败（无人接收）的同草稿 / 同内容旧记录被新意图取代：保留历史，不再在待发送中重复出现。
  for (const row of mineSends) if (!row.supersededById && emailSendEffectiveStatus(row, now) === 'failed' && ((payload.draftId && row.draftId === payload.draftId) || (row.accountId === owner.id && storedFingerprint(row) === fingerprint))) { row.supersededById = id; log(root, context, row.id, `发送失败的记录已由新的发送取代：${row.subject}`); }
  root.email.sends.unshift({ id, requestKey, fingerprint, accountId: owner.id, ...(payload.draftId ? { draftId: payload.draftId } : {}), ...(draft.replyToId ? { replyToId: draft.replyToId } : {}), ...(forwardOfId ? { forwardOfId } : {}), from: draft.from, to: draft.to, cc: draft.cc, bcc: draft.bcc, subject: draft.subject || '（无主题）', body: draft.body, links: draft.links, fileIds: draft.fileIds, messageId, status: 'sending', recipients: sendRecipientRows(draft).map(item => ({ ...item, status: 'pending' as const, reply: '', at: null })), attempts: [{ at: context.now, actor: context.actorName, outcome: 'claimed', code: 'SEND_STARTED', message: '已登记，开始投递', recipients: sendRecipientRows(draft).map(item => item.address) }], response: '', createdBy: context.actorName, createdById: context.actorId!, createdAt: context.now, updatedAt: context.now });
  log(root, context, id, `开始发送：${draft.subject || '（无主题）'}`);
  return { id, status: 'sending' as EmailSendStatus, existing: false };
}

/** 演示公司的合成邮件：全部标注示例、使用 example.invalid 地址，不代表真实收信。 */
export function seedEmailExamples(root: MistState, context: MistContext) {
  const day = (offset: number, time: string) => shiftCalendarDay(mistBusinessDate(context.now), -offset) + 'T' + time + ':00Z';
  // 示例个人邮箱是业务员顾言的地址（gu.yan@），显示名与签名固定为顾言，不随建公司的人变化。
  const me = '顾言';
  root.email.accounts.push(
    { id: 'mail-personal', address: 'gu.yan@bambook.example.invalid', displayName: `${me}（示例个人邮箱）`, kind: 'personal', ownerName: me, memberNames: [], aliases: ['sales@bambook.example.invalid'], signature: `${me}\n雾织贸易 · 业务部\n示例签名`, connection: 'example', lastSyncAt: day(0, '07:40'), failedFolders: [], example: true },
    { id: 'mail-shared', address: 'orders@bambook.example.invalid', displayName: '订单共享邮箱（示例）', kind: 'shared', ownerName: '沈禾', memberNames: [me, '沈禾'], aliases: [], signature: `雾织贸易 · 订单组`, connection: 'example', lastSyncAt: day(0, '07:35'), failedFolders: ['已发送'], example: true },
  );
  const customer = root.customers[0], order = root.orders.find(row => row.code === 'SO-G-2026-018') || root.orders[0], dev = root.devs[0], invoice = root.invoices[0];
  const buyer = { name: 'Emma Clarke', address: 'emma.clarke@cedarcrown.example.invalid' }, ops = { name: 'Sophie Hale', address: 'sophie.hale@cedarcrown.example.invalid' };
  const mine = { name: me, address: 'gu.yan@bambook.example.invalid' }, shared = { name: '订单组', address: 'orders@bambook.example.invalid' };
  const base = (id: string, patch: Partial<EmailMessage>): EmailMessage => ({ id, accountId: 'mail-personal', folder: 'inbox', threadId: id, from: buyer, to: [mine], cc: [], subject: '', body: '', at: day(0, '08:00'), attachments: [], read: false, starred: false, important: false, category: { label: '', source: 'none', detail: '未配置分类规则' }, extracted: [], links: [], followUpTaskIds: [], submissions: [], example: true, ...patch });
  root.email.messages.push(
    base('mail-ex-1', { subject: `PO 确认：${order?.code || '大货订单'} 首批大衣与西装`, body: `Hi ${me},\n\n附件是我方正式 PO CC-PO-88231，请按以下内容安排：\n- 双面羊毛城市大衣 1,200 件，交期 11 月 8 日前离港\n- 雾蓝精纺羊毛西装 800 件\n单价按 10 月报价执行。请回传 PI。\n\nBest,\nEmma\n（示例邮件）`, at: day(0, '08:12'), important: true, attachments: [{ id: 'att-1', name: 'CC-PO-88231.pdf', size: 248000, contentType: 'application/pdf' }], category: { label: '订单确认', source: 'rule', detail: '规则：主题含“PO”且发件人为客户联系人' }, extracted: [{ field: 'PO 号', value: 'CC-PO-88231' }, { field: '数量', value: '大衣 1,200 件；西装 800 件' }, { field: '交期', value: '11 月 8 日前离港' }], links: [...(customer ? [{ kind: 'customer' as const, id: customer.id }] : []), ...(order ? [{ kind: 'order' as const, id: order.id }] : [])] }),
    base('mail-ex-2', { from: ops, subject: `${dev?.code || '开发案'} 二轮样品反馈`, body: `Hi,\n\n二轮样已收到。袖长偏长约 1.2cm，领口挺度可以接受。请确认三轮样寄出日期。\n\nSophie\n（示例邮件）`, at: day(1, '15:20'), read: true, starred: true, attachments: [{ id: 'att-2', name: '二轮样照片.zip', size: 5120000, contentType: 'application/zip' }], category: { label: '样品反馈', source: 'ai', detail: 'AI 结果 · 置信度中，需人工复核' }, extracted: [{ field: '修改意见', value: '袖长偏长约 1.2cm' }], links: dev ? [{ kind: 'development', id: dev.id }] : [] }),
    base('mail-ex-3', { from: { name: 'Sophie Hale', address: 'sophie@cedarcrown.co.uk' }, subject: '付款通知：本周汇出尾款', body: `Hello,\n\n我方本周五会汇出 ${invoice?.code || '发票'} 对应款项，请留意查收。\n\nSophie\n（示例邮件）`, at: day(2, '09:05'), category: { label: '付款', source: 'rule', detail: '规则：正文含“汇出 / 付款”' }, extracted: invoice ? [{ field: '发票号', value: invoice.code }] : [] }),
    base('mail-ex-4', { accountId: 'mail-shared', from: { name: '江南成衣 · 王厂长', address: 'wang@jiangnan-garment.example.invalid' }, to: [shared], subject: '面料到货延迟两天', body: '各位好：\n\n雾蓝精纺面料染厂通知延迟两天到货，西装车缝相应顺延，请业务知悉并评估是否需要告知客户。\n\n王\n（示例邮件）', at: day(0, '07:30'), category: { label: '', source: 'failed', detail: 'AI 分类失败：服务暂不可用，可手动关联' } }),
    base('mail-ex-5', { folder: 'sent', from: mine, to: [buyer], subject: `Re: ${dev?.code || '开发案'} 首样寄出`, body: `Hi Emma,\n\n首样已于今天寄出，运单 SF1234567890（示例）。\n\n${me}\n（示例邮件）`, at: day(5, '10:00'), read: true, category: { label: '样品寄出', source: 'rule', detail: '规则：已发送 · 含运单号' }, links: dev ? [{ kind: 'development', id: dev.id }] : [] }),
  );
}
