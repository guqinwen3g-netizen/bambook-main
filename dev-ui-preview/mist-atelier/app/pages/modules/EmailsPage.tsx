import { LoadingRows } from '../../PageLoading';
import { activeCustomers } from '../../runtime/activeCustomers';
import { MailReviewPanel } from './MailReviewPanel';
import { MailStateStatus } from './MailStateStatus';
import {useMailReceiving,MailReceivingControl,MailReceivingNotice} from './MailReceiving';
import { interfaceLocale, uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** 智能邮箱：三栏收件箱（邮箱与文件夹 / 邮件列表 / 阅读区）。真实邮箱经 IMAP 增量同步、SMTP 发送；发送结果分为已接受 / 失败 / 不确定，不确定时不自动重发。示例邮箱只用合成数据。 */
import React from 'react';
import { AlertTriangle, Archive, ArchiveRestore, CalendarPlus, Download, Forward, Inbox, KeyRound, Link2, Mail, MailOpen, Paperclip, PenLine, Plus, Reply, ReplyAll, RotateCcw, SearchCheck, SearchX, Send, Settings2, Sparkles, Star, Trash2, Unlink, Upload, X } from 'lucide-react';
import { Banner, Button, Card, Checkbox, DataTable, Dialog, Drawer, Dropdown, EmptyState, Facts, Field, FormGrid, MistPage, PageHeader, Pill, SearchField, Select, TextArea, TextInput, TextLink, Toolbar, useToast, type Column, type Tone } from '../../../../../components/mist';
import { PageNavigationGuardContext, runPageNavigationGuards, type PageNavigationGuard } from '../../../../../components/mist/pageNavigation';
import type { MistCommand, MistState } from '../../../../../server/src/shared/mistWorkspace';
import { EMAIL_LINK_LABEL, fillEmailTemplate, emailAddresses, emailLinkTarget, emailSendEffectiveStatus, emailSendRecipients, emailSendRetryTargets, type EmailRecipientStatus, type EmailAccount, type EmailAccountInput, type EmailDraft, type EmailDraftInput, type EmailLink, type EmailLinkKind, type EmailMessage, type EmailSend, type EmailSendStatus } from '../../../../../server/src/shared/mistEmail';
import { useMistWorkspace, type MistMailAction, type MistMailResult } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { useNav } from '../../nav';
import { composeIntentScope, takeComposeIntent } from '../../runtime/composeIntent';
import { Events } from './fulfillmentKit';
import { ActionBar, BUSINESS_TZ, DetailBlock, DetailBody, DetailSurface, shortWhen, todayIso, useCompactLayout, type ReasonedAction } from './pageKit';
import { FileName } from '../../runtime/files';
import { FailureNotice } from '../../runtime/FailureNotice';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { useUnsavedGuard } from './useUnsavedGuard';
import { isRevisionConflictError } from './useRevisionLock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { View } from '../../../../../types';

export type MailFolder = 'inbox' | 'drafts' | 'outbox' | 'sent' | 'archive' | 'trash';
export type MailView = 'unread' | 'starred' | 'important' | 'followup' | 'unlinked';
export type MailScope = { kind: 'folder'; value: MailFolder } | { kind: 'view'; value: MailView };
type Row = { kind: 'message'; id: string; message: EmailMessage } | { kind: 'draft'; id: string; draft: EmailDraft } | { kind: 'send'; id: string; send: EmailSend };
type Mail = (action: MistMailAction) => Promise<MistMailResult>;
type Compose = { id?: string; input: EmailDraftInput; forwardOfId?: string; afterSent?: MistCommand; openedRevision?: number };
type PendingSend = { input: EmailDraftInput; requestKey: string; draftId?: string; forwardOfId?: string; source: 'compose' | 'draft'; afterSent?: MistCommand; openedRevision?: number };
type Exec = (command: MistCommand, done?: string, expectedRevision?: number) => Promise<unknown>;
type WorkspaceRun = (command: MistCommand, options?: { expectedRevision?: number }) => Promise<{ result: { id?: string; remoteQueued?: boolean }; revision?: number }>;
const validRevision = (revision: unknown): number | undefined => typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
const FOLDERS: Array<{ value: MailFolder; label: string; icon: typeof Inbox }> = [
  { value: 'inbox', label: '收件箱', icon: Inbox }, { value: 'drafts', label: '草稿', icon: PenLine }, { value: 'outbox', label: '待发送', icon: Upload },
  { value: 'sent', label: '已发送', icon: Send }, { value: 'archive', label: '已归档', icon: Archive }, { value: 'trash', label: '已删除', icon: Trash2 },
];
const VIEWS: Array<{ value: MailView; label: string }> = [{ value: 'unread', label: '未读' }, { value: 'starred', label: '星标' }, { value: 'important', label: '重要' }, { value: 'followup', label: '待跟进' }, { value: 'unlinked', label: '未关联业务' }];
const FOLDER_FOR_FAILURE: Record<string, MailFolder> = { 收件箱: 'inbox', 已发送: 'sent', 已归档: 'archive', 已删除: 'trash' };
const SEND_STATUS: Record<EmailSendStatus, { label: string; tone: Tone }> = { sending: { label: '发送中', tone: 'accent' }, sent: { label: '已发送', tone: 'ok' }, partial: { label: '部分未接收', tone: 'warn' }, failed: { label: '发送失败', tone: 'bad' }, unknown: { label: '结果不确定', tone: 'warn' } };
const ATTEMPT_LABEL: Record<EmailSend['attempts'][number]['outcome'], string> = { claimed: '开始投递', accepted: '服务器已接受', partial: '部分接受', failed: '明确失败', unknown: '结果不确定', verified: '已在本邮箱找到', copy_found: '本邮箱有副本', not_found: '本邮箱未找到' };
const RECIPIENT_STATUS: Record<EmailRecipientStatus, { label: string; tone: Tone }> = { pending: { label: '投递中', tone: 'accent' }, accepted: { label: '服务器已接受', tone: 'ok' }, rejected: { label: '被拒收', tone: 'bad' }, failed: { label: '未送出', tone: 'bad' }, unknown: { label: '无法确认', tone: 'warn' } };
const ROLE_LABEL = { to: '收件人', cc: '抄送', bcc: '密送' } as const;
const draftRequestKey = (d: EmailDraft) => `draft-${d.id.replace(/[^A-Za-z0-9]/g, '').slice(0, 40)}-${d.updatedAt.replace(/\D/g, '').slice(0, 20)}`.slice(0, 80);
/** 确认弹窗与服务端使用同一地址拆分规则；格式有误时原样列出，由服务端拒绝。 */
const parseAddresses = (value: string) => { try { return emailAddresses(value || '').map(item => item.toLowerCase()); } catch { return (value || '').split(/[,;，；\s]+/).filter(Boolean); } };
const newRequestKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`).replace(/[^A-Za-z0-9]/g, '').slice(0, 40);
/** 真实邮箱（非示例、已有服务器设置）；发送还要求已绑定凭据。 */
const isReal = (a?: EmailAccount) => !!a && !a.example && !!a.transport;
export function sendBlocked(a?: EmailAccount): string | false {
  if (!a) return '请选择发件邮箱';
  if (a.removed) return '该邮箱已移除，不能发送';
  if (a.example) return '示例邮箱只用于演示，不能发送真实邮件';
  if (!a.transport || !a.credentialSet || a.connection === 'not_connected') return '该邮箱尚未绑定凭据 · 邮箱账号中绑定后可发送';
  return false;
}
export function connectionLabel(a: EmailAccount): { label: string; tone: Tone } {
  if (a.removed) return { label: '已移除', tone: 'neutral' };
  if (a.example || a.connection === 'example') return { label: `示例 · 同步于 ${a.lastSyncAt ? when(a.lastSyncAt) : '—'}`, tone: 'neutral' };
  if (!a.credentialSet || a.connection === 'not_connected') return { label: '未绑定凭据', tone: 'neutral' };
  if (a.connection === 'syncing') return { label: '同步中', tone: 'accent' };
  if (a.connection === 'error') return { label: '连接失败', tone: 'bad' };
  if (a.connection === 'partial' || a.failedFolders.length) return { label: '部分文件夹失败', tone: 'warn' };
  return { label: a.lastSyncAt ? `已连接 · 同步于 ${when(a.lastSyncAt)}` : '已连接 · 尚未同步', tone: 'ok' };
}
const SOURCE_LABEL: Record<EmailMessage['category']['source'], { label: string; tone: Tone }> = { rule: { label: '规则分类', tone: 'accent' }, ai: { label: 'AI 分类', tone: 'ai' }, none: { label: '未分类', tone: 'neutral' }, failed: { label: '分类失败', tone: 'warn' } };
export const EMAIL_TEMPLATES: Array<{ value: string; label: string; subject: string; body: string }> = [
  { value: '询价回复', label: '询价回复', subject: '询价回复：【款号 / 品名】', body: '您好，\n\n感谢询价。【款号 / 品名】的报价如下：\n- 单价：【币种 单价 / 计价单位】\n- 起订量：【数量 单位】\n- 交期：【日期】\n报价有效期至【日期】。\n\n如有问题请随时联系。' },
  { value: '样品寄出通知', label: '样品寄出通知', subject: '样品寄出：【开发案编号】', body: '您好，\n\n【开发案编号】【版本】样品已于【日期】寄出，快递【承运商】运单号【运单号】。\n请收到后确认样品状态与修改意见。' },
  { value: 'PI 发送', label: 'PI 发送', subject: 'PI：【订单号】', body: '您好，\n\n附件为【订单号】的形式发票（PI），请核对数量、单价、贸易条款与付款条件，确认后回签。' },
  { value: '出货通知', label: '出货通知', subject: '出货通知：【出运编号】', body: '您好，\n\n【订单号】已于【日期】出运，【运输方式】【装运港 → 目的港】，预计到港【日期】。\n提单与装箱单见附件。' },
];
const isFollowUp = (state: MistState, m: EmailMessage) => m.followUpTaskIds.some(id => state.tasks.some(task => task.id === id && !task.done));
const addressText = (rows: Array<{ name: string; address: string }>, locale = interfaceLocale()) => rows.map(row => row.name ? `${row.name} <${row.address}>` : row.address).join(locale === 'en-US' ? ', ' : '，');
const initialOf = (name: string) => (name.trim().match(/[\p{L}\p{N}]/u)?.[0] || '?').toUpperCase();
const when = (at: string) => { const date = new Date(at); return Number.isFinite(date.getTime()) ? `${shortWhen(at)} ${date.toLocaleTimeString('en-GB', { timeZone: BUSINESS_TZ, hour: '2-digit', minute: '2-digit', hour12: false })}` : '—'; };
const sizeText = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
/** Server and network problems carry their reason; anything else still says what to do next. */
const problemText = (problem: unknown, fallback: string) => problem instanceof Error ? problem.message : typeof problem === 'string' && problem.trim() ? problem : problem && typeof problem === 'object' && typeof (problem as { message?: unknown }).message === 'string' ? (problem as { message: string }).message : fallback;
const linkKey = (link: EmailLink) => `${link.kind}:${link.id}`;

const EMAIL_LINK_SCOPE: Record<EmailLinkKind, string> = {
  customer: 'relations:read',
  development: 'products:read',
  order: 'orders:read',
  invoice: 'invoices:read',
  supplier: 'suppliers:read',
  purchase: 'procurement:read',
  quotation: 'quotations:read',
  rfq: 'procurement:read',
};

/** 发件人或已发送邮件收件人/抄送与已有联系人邮箱完全一致、且尚未关联该客户/供应商时，给出需人工确认的关联建议。 */
export function contactSuggestion(
  state: MistState,
  m: EmailMessage,
  scopeOpts?: { allowedCustomerIds?: ReadonlySet<string> | null; canReadCustomers?: boolean; canReadSuppliers?: boolean },
) {
  const canReadCustomers = scopeOpts?.canReadCustomers ?? true;
  const canReadSuppliers = scopeOpts?.canReadSuppliers ?? true;
  const allowedCustomerIds = scopeOpts?.allowedCustomerIds ?? null;
  const candidates: Array<{ address: string; role: '发件人' | '收件人' }> = m.folder === 'sent'
    ? [...m.to, ...m.cc].filter(r => r.address).map(r => ({ address: r.address.toLowerCase(), role: '收件人' as const }))
    : [
        ...(m.from.address ? [{ address: m.from.address.toLowerCase(), role: '发件人' as const }] : []),
        ...[...m.to, ...m.cc].filter(r => r.address).map(r => ({ address: r.address.toLowerCase(), role: '收件人' as const })),
      ];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate.address || seen.has(candidate.address)) continue;
    seen.add(candidate.address);
    if (canReadCustomers) {
      const contact = state.contacts.find(row => row.email && row.email.toLowerCase() === candidate.address);
      const customer = contact && state.customers.find(row => row.id === contact.customerId && (!allowedCustomerIds || allowedCustomerIds.has(row.id)));
      if (contact && customer && !m.links.some(link => link.kind === 'customer' && link.id === customer.id)) {
        return { contact, customer, kind: 'customer' as const, id: customer.id, name: customer.name, address: candidate.address, role: candidate.role };
      }
    }
    if (canReadSuppliers) {
      const supplier = state.market.suppliers.find(row => row.contacts.some(c => c.email && c.email.toLowerCase() === candidate.address));
      if (supplier && !m.links.some(link => link.kind === 'supplier' && link.id === supplier.id)) {
        return { contact: supplier.contacts.find(c => c.email.toLowerCase() === candidate.address)!, customer: undefined, kind: 'supplier' as const, id: supplier.id, name: supplier.name, address: candidate.address, role: candidate.role };
      }
    }
  }
  return null;
}

export type DocumentLinkSuggestion = { kind: 'order' | 'quotation' | 'development' | 'purchase' | 'invoice'; id: string; code: string; label: string };
const DOC_CODE_RE = /\b(?:SO|QT|DV|DEV|CG|PO|INV|DVI)-[A-Za-z0-9-]+\b/gi;
// 从主题与正文中识别本公司单号（SO-*、QT-*、DV-*/DEV-*、CG-*/PO-*、INV-*/DVI-*），返回尚未关联的建议单据。
export function documentLinkSuggestions(
  state: MistState,
  m: EmailMessage,
  options?: { canReadSuppliers?: boolean; canReadCustomers?: boolean },
): DocumentLinkSuggestion[] {
  const canReadSuppliers = options?.canReadSuppliers ?? true;
  const canReadCustomers = options?.canReadCustomers ?? true;
  const hiddenNames = collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers });
  const maskDevName = (raw?: string) => (raw && hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames, uiText('已隐藏')) : (raw || ''));
  const haystack = `${m.subject || ''}\n${m.body || ''}`;
  const tokens = new Set((haystack.match(DOC_CODE_RE) || []).map(token => token.toUpperCase()));
  if (!tokens.size) return [];
  const out: DocumentLinkSuggestion[] = [];
  const added = new Set<string>();
  const push = (kind: DocumentLinkSuggestion['kind'], id: string, code: string, label: string) => {
    const key = `${kind}:${id}`;
    if (added.has(key) || m.links.some(l => l.kind === kind && l.id === id)) return;
    added.add(key);
    out.push({ kind, id, code, label });
  };
  for (const row of state.orders || []) if (tokens.has(row.code.toUpperCase())) push('order', row.id, row.code, row.customer ? `${row.code} · ${canReadCustomers ? row.customer : uiText('已隐藏')}` : row.code);
  for (const row of state.market?.quotations || []) if (tokens.has(row.code.toUpperCase())) {
    const cust = state.customers.find(c => c.id === row.customerId)?.name || '';
    push('quotation', row.id, row.code, cust ? `${row.code} · ${canReadCustomers ? cust : uiText('已隐藏')}` : row.code);
  }
  for (const row of state.devs || []) if (tokens.has(row.code.toUpperCase())) push('development', row.id, row.code, `${row.code} · ${maskDevName(row.name)}`);
  for (const row of state.fulfillment?.purchases || []) if (tokens.has(row.code.toUpperCase())) push('purchase', row.id, row.code, row.supplier ? `${row.code} · ${canReadSuppliers ? row.supplier : uiText('已隐藏')}` : row.code);
  for (const row of state.invoices || []) if (!row.voidedAt && tokens.has(row.code.toUpperCase())) push('invoice', row.id, row.code, row.customer ? `${row.code} · ${canReadCustomers ? row.customer : uiText('已隐藏')}` : row.code);
  return out.slice(0, 5);
}
export function mailMatches(state: MistState, m: EmailMessage, scope: MailScope) {
  if (scope.kind === 'folder') return m.folder === scope.value;
  if (m.folder === 'trash') return false;
  if (scope.value === 'unread') return !m.read;
  if (scope.value === 'starred') return m.starred;
  if (scope.value === 'important') return m.important;
  if (scope.value === 'followup') return isFollowUp(state, m);
  return !m.links.length;
}

/** 邮箱在 901–1180 仍保留列表 + 阅读两栏，≤900 才把阅读放进抽屉。 */
const MAIL_COMPACT_QUERY = '(max-width: 900px)';

export function EmailsPage() {
  const locale = useInterfaceLanguage();
  const listSep = locale === 'en-US' ? ', ' : '、';
  const { state, workspace, run, error, refresh, recover, loading, saving, pending, pendingCreate, mail: mailAction, closeMailReview, downloadFile, getLiveRevision } = useMistWorkspace(), session = useMistSession(), { go, route } = useNav(), toast = useToast();
  const hasPending = Boolean(pending || pendingCreate);
  const can = session.hasPermission('emails:write'), canAdmin = session.hasPermission('emails:admin'), locked = saving || hasPending;
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const hiddenSide = React.useMemo(
    () => (state ? hiddenSideContactData(state, canReadCustomers, canReadSuppliers) : undefined),
    [state, canReadCustomers, canReadSuppliers],
  );
  const hiddenCounterpartyEmails = React.useMemo(() => {
    const out = new Set<string>();
    const visible = new Set<string>();
    if (!state) return out;
    if (canReadCustomers) {
      for (const c of state.contacts || []) if (c.email) visible.add(c.email.trim().toLowerCase());
      for (const r of state.market?.relations || []) {
        if (r.customerId || r.category === 'Customer' || (!r.supplierId && r.category !== 'Supplier')) {
          for (const c of r.contacts || []) if (c.email) visible.add(c.email.trim().toLowerCase());
        }
      }
    }
    if (canReadSuppliers) {
      for (const s of state.market?.suppliers || []) for (const c of s.contacts || []) if (c.email) visible.add(c.email.trim().toLowerCase());
      for (const r of state.market?.relations || []) {
        if (r.supplierId || r.category === 'Supplier') {
          for (const c of r.contacts || []) if (c.email) visible.add(c.email.trim().toLowerCase());
        }
      }
    }
    const addHidden = (em?: string) => {
      const key = (em || '').trim().toLowerCase();
      if (key && !visible.has(key)) out.add(key);
    };
    if (!canReadCustomers) {
      for (const c of state.contacts || []) addHidden(c.email);
      for (const r of state.market?.relations || []) {
        if (r.customerId || r.category === 'Customer' || (!r.supplierId && r.category !== 'Supplier')) {
          for (const c of r.contacts || []) addHidden(c.email);
        }
      }
      for (const em of hiddenSide?.customerEmails || []) addHidden(em);
    }
    if (!canReadSuppliers) {
      for (const s of state.market?.suppliers || []) for (const c of s.contacts || []) addHidden(c.email);
      for (const r of state.market?.relations || []) {
        if (r.supplierId || r.category === 'Supplier') {
          for (const c of r.contacts || []) addHidden(c.email);
        }
      }
      for (const em of hiddenSide?.supplierEmails || []) addHidden(em);
    }
    return out;
  }, [state, canReadCustomers, canReadSuppliers, hiddenSide]);
  const hiddenMailTokens = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, [...hiddenCounterpartyEmails, ...(hiddenSide?.hiddenTerms || [])]) : []),
    [state, canReadCustomers, canReadSuppliers, hiddenCounterpartyEmails, hiddenSide],
  );
  const maskMailText = React.useCallback(
    (raw?: string) => (raw && hiddenMailTokens.length ? replaceHiddenCounterpartyNames(raw, hiddenMailTokens, uiText('已隐藏')) : (raw || '')),
    [hiddenMailTokens],
  );
  const maskMailAddr = React.useCallback(
    (addr?: string) => {
      const trimmed = (addr || '').trim();
      if (!trimmed) return '';
      if (hiddenCounterpartyEmails.has(trimmed.toLowerCase())) return uiText('已隐藏');
      return maskMailText(trimmed);
    },
    [hiddenCounterpartyEmails, maskMailText],
  );
  const maskMailTextWithEmails = React.useCallback(
    (raw?: string) => maskMailText(raw),
    [maskMailText],
  );
  const stripHiddenForSearch = React.useCallback(
    (raw?: string) => stripHiddenCounterpartyNames(raw, hiddenMailTokens, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [hiddenMailTokens, canReadCustomers, canReadSuppliers],
  );
  const draftHasHiddenCounterparty = React.useCallback(
    (d: EmailDraft) => {
      if (canReadCustomers && canReadSuppliers) return false;
      const addrFields = [d.to, d.cc, d.bcc];
      for (const rawField of addrFields) {
        for (const parsed of emailAddresses(rawField || '')) {
          if (hiddenCounterpartyEmails.has(parsed.trim().toLowerCase())) return true;
        }
      }
      return [d.to, d.cc, d.bcc, d.subject, d.body].some(part => {
        const s = part || '';
        return Boolean(s) && maskMailTextWithEmails(s) !== s;
      });
    },
    [canReadCustomers, canReadSuppliers, hiddenCounterpartyEmails, maskMailTextWithEmails],
  );
  const me = session.user?.id != null ? String(session.user.id) : '';
  const wsId = workspace?.id != null ? String(workspace.id) : '';
  const intentScope = composeIntentScope(session, wsId);
  const intentScopeRef = React.useRef(intentScope);
  intentScopeRef.current = intentScope;
  const scopeEpochRef = React.useRef(0);
  const prevScopeRef = React.useRef({ userId: me, wsId });
  const retryLockRef = React.useRef<symbol | null>(null);
  const verifyLockRef = React.useRef<symbol | null>(null);
  const syncLockRef = React.useRef<symbol | null>(null);
  const deleteDraftLockRef = React.useRef<symbol | null>(null);
  const purgeLockRef = React.useRef<symbol | null>(null);
  const followUpLockRef = React.useRef<symbol | null>(null);
  const confirmSendingTokenRef = React.useRef<symbol | null>(null);
  const purgeRevisionRef = React.useRef<number | undefined>(undefined);
  const draftDeleteRevisionRef = React.useRef<number | undefined>(undefined);
  const followUpRevisionRef = React.useRef<number | undefined>(undefined);
  const lastExecFailureRef = React.useRef<{ seq: number; message: string; conflict?: boolean; refreshedRevision?: number }>({ seq: 0, message: '' });
  const getLastExecFailure = React.useCallback(() => lastExecFailureRef.current, []);
  const scopeSwitchedRef = React.useRef(false);
  const maxRev = (a?: number, b?: number) => {
    const g = validRevision(a), p = validRevision(b);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const readLiveRevision = () => maxRev(getLiveRevision?.(), workspace?.revision);
  const currentRevision = readLiveRevision();
  const email = state?.email || { accounts: [], messages: [], drafts: [], sends: [] };
  const mail: Mail = mailAction || (async () => { throw new Error('邮件收发服务不可用'); });
  const [accountId, setAccountId] = React.useState<string>('all'), [scope, setScope] = React.useState<MailScope>({ kind: 'folder', value: 'inbox' });
  const [query, setQuery] = React.useState(''), [category, setCategory] = React.useState('all');
  const [picked, setPicked] = React.useState<string | null>(route.id || null), [drawer, setDrawer] = React.useState(!!route.id);
  const [compose, setCompose] = React.useState<Compose | null>(null), [composeKey, setComposeKey] = React.useState(0), [followUp, setFollowUp] = React.useState<EmailMessage | null>(null);
  const composeGenRef = React.useRef(0);
  const composeUploadStepsRef = React.useRef(0);
  const composeGuardRef = React.useRef<{ guard: (proceed: () => void) => void; release: () => void; restore: () => void } | null>(null);
  const parentRegisterGuard = React.useContext(PageNavigationGuardContext);
  const childGuardsRef = React.useRef<PageNavigationGuard[]>([]);
  const registerChildGuard = React.useCallback((guard: PageNavigationGuard) => {
    childGuardsRef.current.push(guard);
    const unregisterParent = parentRegisterGuard?.(guard);
    return () => {
      childGuardsRef.current = childGuardsRef.current.filter(g => g !== guard);
      unregisterParent?.();
    };
  }, [parentRegisterGuard]);
  const guardChildLeave = React.useCallback((proceed: () => void) => {
    runPageNavigationGuards(childGuardsRef.current, proceed);
  }, []);
  const openCompose = (next: Compose) => {
    const runOpen = () => {
      composeGenRef.current += 1;
      composeUploadStepsRef.current = 0;
      setComposeKey(k => k + 1);
      setCompose({ ...next, openedRevision: validRevision(next.openedRevision ?? readLiveRevision()) });
    };
    if (compose) runOpen();
    else guardChildLeave(runOpen);
  };
  const closeCompose = () => { composeGenRef.current += 1; composeUploadStepsRef.current = 0; setCompose(null); };
  const [selecting, setSelecting] = React.useState(false), [chosen, setChosen] = React.useState<string[]>([]), [purging, setPurging] = React.useState(false);
  const [failure, setFailure] = React.useState(''), [notice, setNotice] = React.useState<{ tone: Tone; title: string; text: string } | null>(null);
  const [accountsOpen, setAccountsOpen] = React.useState(false), [confirmResend, setConfirmResend] = React.useState<EmailSend | null>(null);
  /** 发送确认：新建 / 回复 / 转发 / 草稿发送都先在这里核对收件人与附件，确认后才投递；取消不发送、不关闭写信、不丢草稿。 */
  const [pendingSend, setPendingSend] = React.useState<PendingSend | null>(null);
  const [sendKeyEpoch, setSendKeyEpoch] = React.useState(0);
  const pickedFromList = React.useRef<string | null>(null);
  const ready = !!state, compact = useCompactLayout(MAIL_COMPACT_QUERY);
  const accounts = email.accounts, inAccount = (id: string) => accountId === 'all' || id === accountId;
  const messages = email.messages.filter(m => inAccount(m.accountId)), drafts = email.drafts.filter(d => inAccount(d.accountId));
  // 被新发送取代的失败记录只保留在历史中，不在待发送重复出现。
  const outbox = (email.sends || []).filter(row => inAccount(row.accountId) && !row.supersededById && emailSendEffectiveStatus(row) !== 'sent');
  const count = (s: MailScope) => s.kind === 'folder' && s.value === 'drafts' ? drafts.length : s.kind === 'folder' && s.value === 'outbox' ? outbox.length : state ? messages.filter(m => mailMatches(state, m, s)).length : 0;
  const needle = query.trim().toLowerCase();
  const categories = [...new Set(messages.map(m => m.category.label).filter(Boolean))];
  const isDrafts = scope.kind === 'folder' && scope.value === 'drafts', isOutbox = scope.kind === 'folder' && scope.value === 'outbox';
  const scoped: Row[] = isDrafts ? drafts.map(d => ({ kind: 'draft' as const, id: d.id, draft: d }))
    : isOutbox ? outbox.map(row => ({ kind: 'send' as const, id: row.id, send: row })) : !state ? [] : messages.filter(m => mailMatches(state, m, scope)).map(m => ({ kind: 'message' as const, id: m.id, message: m }));
  const fileNames = (ids: string[]) => (state?.files || []).filter(file => ids.includes(file.id)).map(file => file.name).join(' ');
  const stamp = (row: Row) => row.kind === 'draft' ? row.draft.updatedAt : row.kind === 'send' ? row.send.updatedAt : row.message.at;
  const rows = scoped.filter(row => {
    if (row.kind === 'send') return !needle || stripHiddenForSearch(`${row.send.subject} ${row.send.to} ${row.send.cc} ${row.send.body} ${fileNames(row.send.fileIds)}`).toLowerCase().includes(needle);
    if (row.kind === 'draft') return !needle || stripHiddenForSearch(`${row.draft.subject} ${row.draft.to} ${row.draft.body} ${fileNames(row.draft.fileIds)}`).toLowerCase().includes(needle);
    const m = row.message;
    if (category !== 'all' && (category === 'none' ? !!m.category.label : m.category.label !== category)) return false;
    return !needle || stripHiddenForSearch(`${m.subject} ${m.from.name} ${m.from.address} ${m.to.map(r => `${r.name} ${r.address}`).join(' ')} ${m.body} ${m.attachments.map(item => item.name).join(' ')} ${m.extracted.map(item => item.value).join(' ')}`).toLowerCase().includes(needle);
  }).sort((a, b) => stamp(b).localeCompare(stamp(a)));
  const visibleMessages = rows.filter((row): row is Extract<Row, { kind: 'message' }> => row.kind === 'message');
  const visibleMessageKey = JSON.stringify(visibleMessages.map(row => row.id));
  const visibleMessageIds = React.useMemo(
    () => new Set(visibleMessages.map(row => row.id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleMessageKey],
  );
  const activeChosen = React.useMemo(() => {
    const seen = new Set<string>();
    const next: string[] = [];
    for (const id of chosen) {
      if (visibleMessageIds.has(id) && !seen.has(id)) {
        seen.add(id);
        next.push(id);
      }
    }
    return next;
  }, [chosen, visibleMessageIds]);
  const activeChosenSet = React.useMemo(() => new Set(activeChosen), [activeChosen]);
  React.useEffect(() => {
    setChosen(prev => {
      const next = prev.filter(id => visibleMessageIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [visibleMessageIds, query, category, scope.kind, scope.value, accountId]);
  React.useEffect(() => {
    if (purging && !activeChosen.length) { purgeRevisionRef.current = undefined; setPurging(false); }
  }, [purging, activeChosen.length]);
  React.useEffect(() => {
    if (!state) return;
    if (!route.id) { setPicked(null); setDrawer(false); pickedFromList.current = null; return; }
    const fromList = pickedFromList.current === route.id; pickedFromList.current = null;
    // Reading can immediately remove an unread item from its list. Keep the user's
    // mailbox/search context for an explicit list pick, including that fast read race.
    if (!fromList && !rows.some(row => row.id === route.id)) {
      const m = state.email.messages.find(row => row.id === route.id);
      if (m) { setScope({ kind: 'folder', value: m.folder }); setAccountId(current => current === 'all' || current === m.accountId ? current : m.accountId); }
      else if (state.email.drafts.some(row => row.id === route.id)) setScope({ kind: 'folder', value: 'drafts' });
      else if (state.email.sends?.some(row => row.id === route.id)) setScope({ kind: 'folder', value: 'outbox' });
    }
    setPicked(route.id); setDrawer(true);
    // The route is the trigger; live mail updates must not reset a reading context.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.id, ready]);
  const find = (id: string | null): Row | undefined => {
    if (!id) return undefined;
    const m = email.messages.find(row => row.id === id); if (m) return { kind: 'message', id: m.id, message: m };
    const d = email.drafts.find(row => row.id === id); if (d) return { kind: 'draft', id: d.id, draft: d };
    const sent = (email.sends || []).find(row => row.id === id); return sent ? { kind: 'send', id: sent.id, send: sent } : undefined;
  };
  const selected = rows.find(row => row.id === picked) || find(picked);
  const exec: Exec = async (command, done, expectedRevision) => {
    const epoch = scopeEpochRef.current;
    const rev = validRevision(expectedRevision ?? currentRevision);
    setFailure('');
    try {
      const receipt = await (rev !== undefined ? run(command, { expectedRevision: rev }) : run(command));
      if (epoch !== scopeEpochRef.current) return null;
      if (done) toast(receipt.result?.remoteQueued ? ui`${uiText(done)}，待同步原邮箱` : done);
      return receipt;
    } catch (problem) {
      if (epoch === scopeEpochRef.current) {
        const message = problemText(problem, '操作未保存，请重试');
        const conflict = isRevisionConflictError(problem);
        const refreshedRevision = conflict ? readLiveRevision() : undefined;
        lastExecFailureRef.current = { seq: lastExecFailureRef.current.seq + 1, message, conflict, refreshedRevision };
        setFailure(message);
      }
      return null;
    }
  };
  const pick = (row: Row) => {
    const runPick = () => {
      pickedFromList.current = row.id; setPicked(row.id); setDrawer(true); go('emails', row.id, undefined, { keepScroll: true });
      if (row.kind === 'message' && !row.message.read && can && !locked) void exec({ type: 'email.flag', payload: { id: row.id, flag: 'read', value: true } });
    };
    if (!compose && picked === row.id && drawer) { runPick(); return; }
    guardChildLeave(runPick);
  };
  const leaveCompose = (proceed: () => void) => {
    const finish = () => { closeCompose(); proceed(); };
    if (compose && composeGuardRef.current) composeGuardRef.current.guard(finish);
    else guardChildLeave(finish);
  };
  const applyScope = (next: MailScope) => { setScope(next); setSelecting(false); setChosen([]); purgeRevisionRef.current = undefined; setPurging(false); setPicked(null); setDrawer(false); setCategory('all'); if (route.id) go('emails', undefined, undefined, { keepScroll: true }); };
  const applyAccount = (id: string) => { setAccountId(id); setSelecting(false); setChosen([]); purgeRevisionRef.current = undefined; setPurging(false); setPicked(null); setDrawer(false); if (route.id) go('emails', undefined, undefined, { keepScroll: true }); };
  const changeScope = (next: MailScope) => leaveCompose(() => applyScope(next));
  const changeAccount = (id: string) => leaveCompose(() => applyAccount(id));
  /** 调用收发服务：服务端错误原样提示；返回结果供调用方区分已发送 / 失败 / 不确定。 */
  const callMail = async (action: MistMailAction, expectedEpoch = scopeEpochRef.current): Promise<MistMailResult | null> => {
    setFailure('');
    try {
      const result = await mail(action);
      return expectedEpoch === scopeEpochRef.current ? result : null;
    } catch (problem) {
      if (expectedEpoch === scopeEpochRef.current) setFailure(problemText(problem, '操作未完成，请重试'));
      return null;
    }
  };
  const reportSend = (result: MistMailResult | null, again = false) => {
    const sent = result?.send; if (!sent) return false;
    if (sent.replayed && sent.recoveredFor && sent.status === 'sent') {
      setNotice({ tone: 'neutral', title: '已有发送记录，未重复投递', text: uiText('服务端确认这次发送请求对应原发送记录（已发送），没有再次投递。已打开原记录。') });
      openSend(sent.id); return true;
    }
    if (sent.replayed && sent.status !== 'sent') {
      setNotice({ tone: 'warn', title: '已有发送记录，未重复投递', text: uiText(sent.recovered
        ? '这封邮件（同一草稿或相同内容）上次的发送还没有确定结果，已回到原发送记录，没有再次投递。请在待发送中核对或处理原记录。'
        : '这次发送此前已登记，已回到原发送记录，没有再次投递。请在待发送中查看结果。') });
      openSend(sent.id); return true;
    }
    if (sent.status === 'sent') { setNotice(null); toast(sent.replayed ? '该邮件此前已发送，未重复投递' : again ? '已核对：邮件已在本邮箱中找到' : '邮件已发送：发信服务器已接受全部收件人'); return true; }
    const missing = (sent.recipients || []).filter(item => item.status !== 'accepted').map(item => maskMailAddr(item.address));
    if (sent.status === 'partial') setNotice({ tone: 'warn', title: '部分收件人未被接收', text: missing.length ? ui`发信服务器接受了其余收件人，以下收件人未被接收：${missing.join(listSep)}。已接受的收件人不会再收到第二封；可在待发送中查看拒收原因，修正后仅对未接收的收件人重发。` : uiText('发信服务器接受了其余收件人，部分收件人被拒。已接受的收件人不会再收到第二封；可在待发送中查看拒收原因，修正后仅对未接收的收件人重发。') });
    else if (sent.status === 'failed') setNotice({ tone: 'bad', title: '发送失败', text: ui`${maskMailTextWithEmails(sent.message) || uiText('服务器拒绝了这封邮件')}。邮件保留在待发送，可修正后重发。` });
    else if (sent.status === 'unknown') setNotice(again && sent.found && !(sent.foundIn || []).includes('inbox')
      ? { tone: 'warn', title: '只在已发送 / 归档中找到副本', text: uiText('这封邮件只出现在本邮箱的已发送或归档中（可能是发件时保存的副本），不能证明任何收件人已收到。系统不会自动重发；请向收件人确认后再决定是否重发。') }
      : again && sent.found
      ? { tone: 'warn', title: '本邮箱有副本，其他收件人仍无法确认', text: uiText('在本邮箱中找到了这封邮件，但这只能说明本邮箱收到，不能证明其他收件人收到。系统不会自动重发；请向收件人确认后再决定是否重发。') }
      : again
      ? { tone: 'warn', title: '仍无法确认是否送达', text: uiText('本邮箱的收件箱、已发送和归档中都没有找到这封邮件。系统不会自动重发；请向收件人确认未收到后，再选择“确认未送达后重发”。') }
      : { tone: 'warn', title: '发送结果不确定', text: ui`${sent.message || uiText('连接在投递过程中中断')}。系统不会自动重发；请在待发送中核对，确认未送达后再重发。` });
    else setNotice({ tone: 'neutral', title: '正在发送', text: uiText('这封邮件正在投递，稍后在待发送或已发送中查看结果。') });
    return true;
  };
  // 不改路由：页面按路由重建，改路由会丢掉刚给出的“未重复投递”说明。
  const openSend = (id: string) => { setScope({ kind: 'folder', value: 'outbox' }); setSelecting(false); setChosen([]); purgeRevisionRef.current = undefined; setPurging(false); setCategory('all'); setPicked(id); setDrawer(true); };
  const sendInput = async (input: EmailDraftInput, requestKey: string, draftId?: string, forwardOfId?: string, expectedEpoch = scopeEpochRef.current) => {
    const result = await callMail({ kind: 'send', requestKey, ...(draftId ? { draftId } : {}), input: input as unknown as Record<string, unknown>, ...(forwardOfId ? { forwardOfId } : {}) }, expectedEpoch);
    if (!result || expectedEpoch !== scopeEpochRef.current) return null;
    reportSend(result);
    if (result.send?.status !== 'sent' && !result.send?.replayed) {
      if (result.send?.id) openSend(result.send.id);
      else applyScope({ kind: 'folder', value: 'outbox' });
    }
    return result;
  };
  /** 上次发送未收到回执时，写信抽屉保持打开；核对出结果后再关闭对应写信。 */
  const unsettledCompose = React.useRef<string | null>(null);
  const confirmSendingRef = React.useRef(false);
  const [confirmSending, setConfirmSending] = React.useState(false);
  React.useEffect(() => {
    if (!can) {
      setSelecting(false);
      setChosen([]);
      if (!confirmSending && !confirmSendingRef.current) {
        composeGuardRef.current?.release();
        setCompose(null);
        setPendingSend(null);
      }
      if (!retryLockRef.current && !saving) setConfirmResend(null);
      if (!deleteDraftLockRef.current && !saving) { draftDeleteRevisionRef.current = undefined; setDraftDeleting(null); }
      if (!purgeLockRef.current && !saving) { purgeRevisionRef.current = undefined; setPurging(false); }
      if (!followUpLockRef.current && !saving) { followUpRevisionRef.current = undefined; setFollowUp(null); }
    }
  }, [can, confirmSending, saving]);
  const confirmSend = async () => {
    const p = pendingSend; if (!can || !p || confirmSendingRef.current) return;
    const token = Symbol('confirmSend');
    const epoch = scopeEpochRef.current;
    confirmSendingRef.current = true;
    confirmSendingTokenRef.current = token;
    setConfirmSending(true);
    if (p.source === 'compose') composeGuardRef.current?.release();
    try {
      const result = await sendInput(p.input, p.requestKey, p.draftId, p.forwardOfId, epoch);
      if (epoch !== scopeEpochRef.current) return;
      setPendingSend(null);
      if (!result && p.source === 'compose') {
        unsettledCompose.current = p.requestKey;
        composeGuardRef.current?.restore();
      }
      // 服务端拒绝（如意图冲突）时保留写信内容与草稿，便于修改后再发。
      if (!result) return;
      // fin63 等：邮件被服务器接受后才做业务登记；登记失败只提示，不影响已发出的邮件。
      // 发信已推进工作区 revision（begin/finish），须优先使用发信返回的新 revision（缺省时再回退至打开写信面板前的 openedRevision），避免 409 冲突。
      const postSendRevision = typeof result.revision === 'number' && Number.isSafeInteger(result.revision) && result.revision >= 0 ? result.revision : p.openedRevision;
      if (p.afterSent && result.send?.status === 'sent') await exec(p.afterSent, '已登记', postSendRevision);
      if (epoch !== scopeEpochRef.current) return;
      if (p.source === 'compose') closeCompose();
      else if (!result.send?.replayed && (!result.send?.id || result.send?.status === 'sent')) { setPicked(null); setDrawer(false); }
    } catch (problem) {
      if (epoch === scopeEpochRef.current) {
        setPendingSend(cur => (cur === p ? null : cur));
        if (p.source === 'compose') composeGuardRef.current?.restore();
      }
      throw problem;
    } finally {
      if (confirmSendingTokenRef.current === token) {
        confirmSendingTokenRef.current = null;
        confirmSendingRef.current = false;
        setConfirmSending(false);
      }
    }
  };
  /** 草稿发送的请求编号由草稿与其最后修改时间确定：刷新或重开后再点发送仍是同一发送意图，不会另建发送记录。 */
  const sendDraft = (d: EmailDraft) => {
    if (draftHasHiddenCounterparty(d)) {
      setFailure('当前账号无权查看该草稿涉及的往来方信息，暂不可发送');
      return;
    }
    const { id, createdAt: _c, updatedAt: _u, updatedBy: _b, ...input } = d;
    setPendingSend({ input, requestKey: draftRequestKey(d), draftId: id, source: 'draft', openedRevision: currentRevision });
  };
  /** 丢失回执的发送意图：用本机保存的原 requestKey 与原内容核对；服务端已登记只回原记录，不重复投递。 */
  const mailPending = pending?.kind === 'mail-send' && pending.mail ? pending.mail : null;
  const checkPendingSend = async () => {
    const key = mailPending?.requestKey;
    const epoch = scopeEpochRef.current;
    setFailure('');
    try {
      const receipt = await recover();
      if (epoch !== scopeEpochRef.current) return;
      const sent = (receipt?.result as { send?: NonNullable<MistMailResult['send']> } | undefined)?.send;
      if (!sent) return;
      if (key && unsettledCompose.current === key) { unsettledCompose.current = null; closeCompose(); }
      reportSend({ send: sent });
      if (sent.status !== 'sent' && !sent.replayed) openSend(sent.id);
    } catch (problem) { if (epoch === scopeEpochRef.current) setFailure(problemText(problem, '发送结果仍待核对，请稍后再试')); }
  };
  /** 待人工核对的发送：只关闭本机记录，不发送；关闭前由本人在已发送 / 待发送中核对。 */
  const closeReview = async () => {
    const epoch = scopeEpochRef.current;
    setFailure('');
    try {
      await closeMailReview?.();
      if (epoch === scopeEpochRef.current) {
        // 人工核对关闭后轮换写信抽屉的 requestKey，避免修改收件人/正文重发撞 SEND_INTENT_CONFLICT 死锁。
        setSendKeyEpoch(n => n + 1);
        toast('已关闭待人工核对记录，未发送任何邮件');
      }
    } catch (problem) {
      if (epoch === scopeEpochRef.current) setFailure(problemText(problem, '记录未关闭，请重试'));
    }
  };
  const retrySend = async (row: EmailSend, confirmUnknown = false) => {
    if (!can || retryLockRef.current || locked) return;
    const token = Symbol('retrySend');
    const epoch = scopeEpochRef.current;
    retryLockRef.current = token;
    try {
      const result = await callMail({ kind: 'retry', sendId: row.id, ...(confirmUnknown ? { confirmUnknown: true } : {}) }, epoch);
      if (epoch !== scopeEpochRef.current) return;
      if (result) reportSend(result);
      setConfirmResend(null);
    } finally {
      if (retryLockRef.current === token) retryLockRef.current = null;
    }
  };
  const verifySend = async (row: EmailSend) => {
    if (verifyLockRef.current || locked) return;
    const token = Symbol('verifySend');
    const epoch = scopeEpochRef.current;
    verifyLockRef.current = token;
    try {
      const result = await callMail({ kind: 'verify', sendId: row.id }, epoch);
      if (epoch !== scopeEpochRef.current) return;
      if (result) reportSend(result, true);
    } finally {
      if (verifyLockRef.current === token) verifyLockRef.current = null;
    }
  };
  const activeAccounts = accounts.filter(a => !a.removed);
  const syncable = activeAccounts.filter(a => isReal(a) && a.credentialSet && a.connection !== 'not_connected' && inAccount(a.id));
  const syncNow = async () => {
    if (syncLockRef.current || locked || !syncable.length) return;
    const token = Symbol('syncNow');
    const epoch = scopeEpochRef.current;
    const startScope = intentScopeRef.current;
    syncLockRef.current = token;
    setFailure(''); setNotice(null); const problems: string[] = []; let remaining = 0; let succeeded = 0;
    try {
      for (const a of syncable) {
        if (epoch !== scopeEpochRef.current || intentScopeRef.current !== startScope) return;
        try {
          const result = await mail({ kind: 'sync', accountId: a.id });
          if (epoch !== scopeEpochRef.current || intentScopeRef.current !== startScope) return;
          if (result.sync?.error || result.sync?.failedFolders?.length) {
            const failedFoldersText = (result.sync.failedFolders || []).map(folder => uiText(folder)).join(listSep);
            problems.push(result.sync.error ? ui`${a.displayName}：${uiText(result.sync.error)}` : ui`${a.displayName}：${failedFoldersText}未能同步`);
          }
          else succeeded++;
          remaining += Number(result.sync?.remaining || 0);
        } catch (problem) {
          if (epoch !== scopeEpochRef.current || intentScopeRef.current !== startScope) return;
          problems.push(ui`${a.displayName}：${uiText(problemText(problem, '同步失败'))}`);
        }
      }
      if (epoch !== scopeEpochRef.current || intentScopeRef.current !== startScope) return;
      if (problems.length) setNotice({ tone: succeeded ? 'warn' : 'bad', title: succeeded ? '部分邮箱未完成同步' : '邮箱同步失败', text: problems.join(locale === 'en-US' ? '; ' : '；') });
      else toast(remaining ? ui`已同步一批，还有约 ${remaining} 封待同步，可再次同步` : uiText('同步完成'));
    } finally {
      if (syncLockRef.current === token) syncLockRef.current = null;
    }
  };
  const downloadAttachment = async (fileId: string) => {
    const file = state?.files.find(row => row.id === fileId);
    if (!file) { setFailure('附件文件不可用，请重新同步'); return; }
    const epoch = scopeEpochRef.current;
    setFailure('');
    try { await downloadFile({ ...file, name: maskMailTextWithEmails(file.name) }); }
    catch (problem) { if (epoch === scopeEpochRef.current) setFailure(problemText(problem, '附件下载失败，请重试')); }
  };
  const blankInput = (account?: EmailAccount): EmailDraftInput => ({ accountId: account?.id || '', from: account?.address || '', to: '', cc: '', bcc: '', subject: '', body: account?.signature ? `\n\n--\n${account.signature}` : '', template: '', links: [], fileIds: [] });
  const defaultAccount = activeAccounts.find(a => a.id === accountId) || activeAccounts.find(a => a.kind === 'personal') || activeAccounts[0];
  const respond = (m: EmailMessage, mode: 'reply' | 'all' | 'forward') => {
    if ((m as EmailMessage & { contentMasked?: boolean }).contentMasked) return;
    const isHiddenAddr = (addr: string) => Boolean(addr) && (hiddenCounterpartyEmails.has(addr.trim().toLowerCase()) || maskMailTextWithEmails(addr) !== addr);
    const replyTargets = mode === 'forward' ? [] : m.folder === 'sent' ? m.to.map(row => row.address) : [m.from.address];
    if (replyTargets.some(isHiddenAddr)) {
      setFailure('当前账号无权查看该往来方邮箱，暂不可直接回复');
      return;
    }
    const account = accounts.find(a => a.id === m.accountId) || defaultAccount;
    const mine = new Set([account?.address || '', ...(account?.aliases || [])].filter(Boolean).map(value => value.toLowerCase()));
    const others = [...m.to, ...m.cc].map(row => row.address).filter(address => !mine.has(address.toLowerCase()) && address !== m.from.address && !isHiddenAddr(address));
    const safeFrom = `${maskMailTextWithEmails(m.from.name)}${m.from.name ? ' ' : ''}<${maskMailAddr(m.from.address)}>`.trim();
    const safeSubject = maskMailTextWithEmails(m.subject);
    const safeBody = maskMailTextWithEmails(m.body);
    const quoted = locale === 'en-US'
      ? `\n\n--\n${account?.signature || ''}\n\n——— Original message ———\nFrom: ${safeFrom}\nDate: ${when(m.at)}\nSubject: ${safeSubject}\n\n${safeBody}`
      : `\n\n--\n${account?.signature || ''}\n\n——— 原邮件 ———\n发件人：${safeFrom}\n时间：${when(m.at)}\n主题：${safeSubject}\n\n${safeBody}`;
    const to = mode === 'forward' ? '' : replyTargets.join(', ');
    const forwarded = mode === 'forward' ? m.attachments.map(file => file.fileId).filter((id): id is string => !!id && !!state?.files.some(row => row.id === id)) : [];
    const visibleLinks = m.links.filter(l => (l.kind !== 'customer' || canReadCustomers) && (l.kind !== 'supplier' || canReadSuppliers));
    const base = { ...blankInput(account), to, cc: mode === 'all' ? others.join(', ') : '', subject: `${mode === 'forward' ? 'Fwd' : 'Re'}: ${safeSubject.replace(/^(Re|Fwd):\s*/i, '')}`, body: quoted, links: visibleLinks, fileIds: forwarded };
    openCompose(mode === 'forward' ? { input: base, forwardOfId: m.id } : { input: { ...base, replyToId: m.id } });
  };
  const failedAccounts = accounts.filter(a => a.failedFolders.length && inAccount(a.id));
  const scopeLabel = scope.kind === 'folder' ? FOLDERS.find(f => f.value === scope.value)!.label : VIEWS.find(v => v.value === scope.value)!.label;
  const scopeFailed = scope.kind === 'folder' && failedAccounts.some(a => a.failedFolders.some(name => FOLDER_FOR_FAILURE[name] === scope.value));
  const toAccounts = () => setAccountsOpen(true);

  const emptyList = isOutbox
    ? <EmptyState icon={Upload} title={uiText("没有待发送邮件")} description={uiText("发送失败或结果不确定的邮件会停留在这里，供核对与重发。")} compact />
    : !accounts.length && !loading ? <EmptyState icon={Mail} title={uiText("未接入任何邮箱")} description={!can ? uiText("当前账号仅只读，请联系业务接入邮箱") : undefined} action={can ? <Button icon={Settings2} onClick={toAccounts}>{uiText("打开邮箱账号")}</Button> : undefined} compact />
    : scoped.length ? <EmptyState icon={SearchX} title={uiText("没有符合条件的邮件")} description={uiText("换个关键词或清除分类筛选。")} action={<Button onClick={() => { setQuery(''); setCategory('all'); }}>{uiText("清除筛选")}</Button>} compact />
    : <EmptyState icon={isDrafts ? PenLine : Inbox} title={ui`${uiText(scopeLabel)}为空`} description={uiText(isDrafts ? '写邮件后保存草稿，会出现在这里。' : '当前邮箱在这里没有邮件。')} compact />;
  const itemOf = (row: Row) => {
    if (row.kind === 'send') { const status = SEND_STATUS[emailSendEffectiveStatus(row.send)]; const who = maskMailTextWithEmails(row.send.to || row.send.cc || '') || uiText('密送收件人'); return { who, avatarName: who, subject: maskMailTextWithEmails(row.send.subject) || uiText('（无主题）'), snippet: maskMailTextWithEmails(row.send.body.replace(/\s+/g, ' ').slice(0, 120)), unread: false, starred: false, tags: <Pill tone={status.tone}>{uiText(status.label)}</Pill>, files: row.send.fileIds.length }; }
    if (row.kind === 'draft') { const who = maskMailTextWithEmails(row.draft.to || '') || uiText('未填写收件人'); return { who, avatarName: who, subject: maskMailTextWithEmails(row.draft.subject) || uiText('（无主题）'), snippet: maskMailTextWithEmails(row.draft.body.replace(/\s+/g, ' ').slice(0, 120)) || uiText('正文为空'), unread: false, starred: false, tags: <Pill tone="warn">{uiText("草稿")}</Pill>, files: row.draft.fileIds.length }; }
    const m = row.message, recipient = m.to.map(item => (item.name ? maskMailTextWithEmails(item.name) : maskMailAddr(item.address))).join(listSep) || '—';
    const isSent = m.folder === 'sent', who = isSent ? ui`致 ${recipient}` : (m.from.name ? maskMailTextWithEmails(m.from.name) : maskMailAddr(m.from.address));
    const avatarName = isSent ? recipient : who;
    const category = m.category.label ? <Pill tone={SOURCE_LABEL[m.category.source].tone}>{uiText(m.category.label)}</Pill> : m.category.source === 'failed' ? <Pill tone="warn">{uiText("分类失败")}</Pill> : null;
    const follow = state && isFollowUp(state, m) ? <Pill tone="accent">{uiText("待跟进")}</Pill> : null;
    return { who, avatarName, subject: maskMailTextWithEmails(m.subject) || uiText('（无主题）'), snippet: maskMailTextWithEmails(m.body.replace(/\s+/g, ' ').slice(0, 120)), unread: !m.read, starred: m.starred, tags: <>{m.important && <Pill tone="warn">{uiText("重要")}</Pill>}{category}{follow}</>, files: m.attachments.length };
  };
  const listRef = React.useRef<HTMLDivElement>(null);
  const moveSelection = (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const index = rows.findIndex(row => row.id === selected?.id), next = rows[Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))];
    if (!next) return;
    pick(next);
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-mail-row="${CSS.escape(next.id)}"]`)?.focus());
  };
  const list = <div ref={listRef} className="mist-mail-list" role={selecting ? 'list' : 'listbox'} aria-label={ui`${uiText(scopeLabel)}邮件`} onKeyDown={selecting ? undefined : moveSelection}>
    {loading && !rows.length ? <div className="mist-mail-list-empty"><LoadingRows label="正在读取邮箱…" rows={4} /></div>
      : rows.length ? rows.map(row => { const item = itemOf(row), active = selected?.id === row.id;
        if (selecting && row.kind === 'message') return <div key={row.id} role="listitem" className="mist-mail-item" data-mail-row={row.id} data-active={activeChosenSet.has(row.id) || undefined}><Checkbox checked={activeChosenSet.has(row.id)} onChange={on => setChosen(list => on ? (list.includes(row.id) ? list : [...list, row.id]) : list.filter(x => x !== row.id))} label={<span className="mist-mail-item-main"><span className="mist-mail-item-top"><span className="mist-mail-who">{item.who}</span><time className="mist-mail-time">{when(stamp(row))}</time></span><span className="mist-mail-item-subject"><span className="mist-mail-ellipsis">{item.subject}</span></span></span>} /></div>;
        return <button key={row.id} type="button" role="option" aria-selected={active} tabIndex={active || (!selected && row === rows[0]) ? 0 : -1} className="mist-mail-item" data-mail-row={row.id} data-unread={item.unread || undefined} data-active={active || undefined} onClick={() => pick(row)}>
          <span className="mist-mail-avatar" aria-hidden="true">{initialOf(item.avatarName)}</span>
          <span className="mist-mail-item-main">
            <span className="mist-mail-item-top"><span className="mist-mail-who">{item.who}</span><time className="mist-mail-time">{when(stamp(row))}</time></span>
            <span className="mist-mail-item-subject">{item.starred && <Star size={13} aria-label={uiText("星标")} className="mist-mail-star" />}<span className="mist-mail-ellipsis">{item.subject}</span></span>
            <span className="mist-mail-item-snippet">{item.snippet}</span>
            <span className="mist-mail-item-tags">{item.tags}{item.files > 0 && <small className="mist-muted mist-mail-clip"><Paperclip size={12} />{item.files}</small>}</span>
          </span>
        </button>; })
      : <div className="mist-mail-list-empty">{emptyList}</div>}
  </div>;
  const navItem = (key: string, active: boolean, onClick: () => void, icon: React.ReactNode, label: React.ReactNode, badge?: number, title?: string) =>
    <button key={key} type="button" className="mist-mail-navitem" data-active={active || undefined} aria-current={active ? 'page' : undefined} onClick={onClick} title={uiText(title)}>{icon}<span className="mist-mail-navlabel">{uiText(label)}</span>{badge ? <b>{badge}</b> : null}</button>;
  const nav = <nav className="mist-mail-nav" aria-label={uiText("邮箱与文件夹")} data-mist-scroll="x">
    {can && <div className="mist-mail-compose"><Button variant="primary" icon={PenLine} disabled={!activeAccounts.length || locked} title={uiText(activeAccounts.length ? undefined : '尚未接入任何可用邮箱')} data-ai-guide="emails.compose" data-ai-guide-label={uiText("写邮件")} onClick={() => { const start = () => openCompose({ input: blankInput(defaultAccount) }); if (compose && composeGuardRef.current) composeGuardRef.current.guard(start); else start(); }}>{uiText("写邮件")}</Button></div>}
    <div className="mist-mail-navgroup">
      {FOLDERS.map(f => navItem(f.value, scope.kind === 'folder' && scope.value === f.value, () => changeScope({ kind: 'folder', value: f.value }), <f.icon size={15} />, f.label, f.value === 'inbox' ? messages.filter(m => m.folder === 'inbox' && !m.read).length : count({ kind: 'folder', value: f.value })))}
    </div>
    <div className="mist-mail-navgroup">
      <span className="mist-eyebrow">{uiText("视图")}</span>
      {VIEWS.map(v => navItem(v.value, scope.kind === 'view' && scope.value === v.value, () => changeScope({ kind: 'view', value: v.value }), <span className="mist-mail-dot" data-tone={v.value === 'followup' ? 'accent' : v.value === 'important' ? 'warn' : 'neutral'} />, v.label, count({ kind: 'view', value: v.value })))}
    </div>
    <div className="mist-mail-navgroup">
      <span className="mist-eyebrow">{uiText("邮箱")}</span>
      {navItem('all', accountId === 'all', () => changeAccount('all'), <Mail size={15} />, '全部邮箱', email.messages.filter(m => m.folder === 'inbox' && !m.read).length)}
      {accounts.map(a => { const c = connectionLabel(a); return navItem(a.id, accountId === a.id, () => changeAccount(a.id), <span className="mist-mail-dot" data-tone={c.tone} />,
        <span className="mist-col" style={{ gap: 0, minWidth: 0 }}><span className="mist-mail-ellipsis">{a.displayName}</span><small className="mist-muted mist-mail-ellipsis">{uiText(c.label)}</small></span>, undefined, a.address); })}
    </div>
    <div className="mist-mail-navfoot"><Button size="sm" variant="quiet" icon={Settings2} data-ai-guide="emails.accounts" data-ai-guide-label={uiText("邮箱账号")} onClick={toAccounts}>{uiText("邮箱账号")}</Button></div>
  </nav>;

  const editDraft = (d: EmailDraft) => {
    if (draftHasHiddenCounterparty(d)) {
      setFailure('当前账号无权查看该草稿涉及的往来方信息，暂不可编辑');
      return;
    }
    const { id, createdAt: _c, updatedAt: _u, updatedBy: _b, ...input } = d;
    openCompose({ id, input });
  };
  const [draftDeleting, setDraftDeleting] = React.useState<string | null>(null);
  React.useEffect(() => {
    const prev = prevScopeRef.current;
    prevScopeRef.current = { userId: me, wsId };
    // Cold start hydration (empty -> id) must not wipe an incoming deep link.
    const switched = (prev.userId && prev.userId !== me) || (prev.wsId && prev.wsId !== wsId);
    scopeSwitchedRef.current = !!switched;
    if (!switched) return;
    scopeEpochRef.current += 1;
    composeGenRef.current += 1;
    retryLockRef.current = null;
    verifyLockRef.current = null;
    syncLockRef.current = null;
    deleteDraftLockRef.current = null;
    purgeLockRef.current = null;
    followUpLockRef.current = null;
    confirmSendingTokenRef.current = null;
    confirmSendingRef.current = false;
    purgeRevisionRef.current = undefined;
    draftDeleteRevisionRef.current = undefined;
    followUpRevisionRef.current = undefined;
    pickedFromList.current = null;
    unsettledCompose.current = null;
    composeGuardRef.current = null;
    setAccountId('all');
    setScope({ kind: 'folder', value: 'inbox' });
    setQuery('');
    setCategory('all');
    setPicked(null);
    setDrawer(false);
    setCompose(null);
    setFollowUp(null);
    setSelecting(false);
    setChosen([]);
    setPurging(false);
    setFailure('');
    setNotice(null);
    setAccountsOpen(false);
    setConfirmResend(null);
    setPendingSend(null);
    setDraftDeleting(null);
    setConfirmSending(false);
  }, [me, wsId]);
  React.useEffect(() => {
    if (can) return;
    if (!saving && !mailPending && !purgeLockRef.current) {
      purgeRevisionRef.current = undefined;
      setSelecting(false);
      setChosen([]);
      setPurging(false);
    }
    if (!saving && !followUpLockRef.current) {
      followUpRevisionRef.current = undefined;
      setFollowUp(null);
    }
  }, [can, saving, mailPending]);
  React.useEffect(() => () => {
    scopeEpochRef.current += 1;
    retryLockRef.current = null;
    verifyLockRef.current = null;
    syncLockRef.current = null;
    deleteDraftLockRef.current = null;
    purgeLockRef.current = null;
    followUpLockRef.current = null;
    confirmSendingTokenRef.current = null;
    confirmSendingRef.current = false;
  }, []);
  // Run after scope reset so switching workspaces does not wipe a compose intent addressed to the target workspace.
  React.useEffect(() => {
    const justSwitched = scopeSwitchedRef.current;
    scopeSwitchedRef.current = false;
    if (!state || !can || (compose && !justSwitched)) return;
    const intent = takeComposeIntent(intentScope); if (!intent) return;
    const base = blankInput(defaultAccount);
    openCompose({
      input: {
        ...base,
        to: intent.to || '',
        bcc: intent.bcc || '',
        subject: intent.subject,
        body: (intent.body || '') + base.body,
        fileIds: (intent.fileIds || []).filter(id => state.files.some(f => f.id === id)),
        links: (intent.links || []).filter(item => session.hasPermission(EMAIL_LINK_SCOPE[item.kind]) && !!emailLinkTarget(state, item, { canReadCustomers, canReadSuppliers })),
      },
      ...(intent.afterSent ? { afterSent: intent.afterSent } : {}),
    });
  }, [!!state, can, intentScope]);
  const confirmPurge = async () => {
    if (!can || !activeChosen.length || purgeLockRef.current || locked) return;
    const token = Symbol('confirmPurge');
    const epoch = scopeEpochRef.current;
    const ids = [...activeChosen];
    const rev = validRevision(purgeRevisionRef.current ?? currentRevision);
    const seqBefore = lastExecFailureRef.current.seq;
    purgeLockRef.current = token;
    try {
      const ok = await exec({ type: 'email.purge', payload: { ids } }, '已彻底删除', rev);
      if (epoch === scopeEpochRef.current) {
        if (ok) {
          purgeRevisionRef.current = undefined;
          setPurging(false);
          setChosen([]);
        } else if (lastExecFailureRef.current.seq > seqBefore && lastExecFailureRef.current.conflict) {
          const refreshed = lastExecFailureRef.current.refreshedRevision ?? readLiveRevision();
          if (refreshed !== undefined) purgeRevisionRef.current = refreshed;
        }
      }
    } finally {
      if (purgeLockRef.current === token) purgeLockRef.current = null;
    }
  };
  const deleteDraft = async (id: string) => { draftDeleteRevisionRef.current = currentRevision; setFailure(''); setDraftDeleting(id); };
  const confirmDeleteDraft = async () => {
    const id = draftDeleting;
    if (!can || !id || deleteDraftLockRef.current || locked) return;
    const token = Symbol('confirmDeleteDraft');
    const epoch = scopeEpochRef.current;
    const rev = validRevision(draftDeleteRevisionRef.current ?? currentRevision);
    const seqBefore = lastExecFailureRef.current.seq;
    deleteDraftLockRef.current = token;
    try {
      const ok = await exec({ type: 'email.draft.delete', payload: { id } }, '草稿已删除', rev);
      if (epoch === scopeEpochRef.current) {
        if (ok) {
          draftDeleteRevisionRef.current = undefined;
          setDraftDeleting(null);
          setPicked(null);
          setDrawer(false);
        } else if (lastExecFailureRef.current.seq > seqBefore && lastExecFailureRef.current.conflict) {
          const refreshed = lastExecFailureRef.current.refreshedRevision ?? readLiveRevision();
          if (refreshed !== undefined) draftDeleteRevisionRef.current = refreshed;
        }
      }
    } finally {
      if (deleteDraftLockRef.current === token) deleteDraftLockRef.current = null;
    }
  };
  const canOpenView = (view: string) => !session.canAccessView || session.canAccessView(view.split('/')[0] as View);
  const canReadLinkKind = React.useCallback((linkKind: EmailLinkKind) => session.hasPermission(EMAIL_LINK_SCOPE[linkKind]), [session]);
  const manageableCustomerIds = workspace?.access?.manageableCustomerIds;
  const allowedCustomerIds = React.useMemo(() => {
    if (!Array.isArray(manageableCustomerIds)) return null;
    const ids = new Set(manageableCustomerIds);
    for (const o of state?.crm?.opportunities ?? []) if (o.customerId) ids.add(o.customerId);
    for (const o of state?.orders ?? []) if ((!o.governance || o.governance.status === 'approved') && o.customerId) ids.add(o.customerId);
    for (const q of state?.market?.quotations ?? []) if (q.approval?.status === 'approved' && q.customerId) ids.add(q.customerId);
    return ids;
  }, [manageableCustomerIds, state?.crm?.opportunities, state?.orders, state?.market?.quotations]);
  const detail = selected && state
    ? selected.kind === 'draft'
      ? <DraftDetail draft={selected.draft} state={state} can={can} locked={locked} canReadLinkKind={canReadLinkKind} maskMailText={maskMailTextWithEmails} onEdit={() => editDraft(selected.draft)} onDelete={() => void deleteDraft(selected.id)} onSend={() => sendDraft(selected.draft)} />
      : selected.kind === 'send'
        ? <SendDetail send={selected.send} state={state} can={can} me={me} locked={locked} maskMailText={maskMailTextWithEmails} onRetry={row => void retrySend(row)} onVerify={row => void verifySend(row)} onConfirmResend={setConfirmResend} />
        : <MessageDetail message={selected.message} state={state} can={can} locked={locked} canOpenView={canOpenView} canReadLinkKind={canReadLinkKind} allowedCustomerIds={allowedCustomerIds} maskMailText={maskMailTextWithEmails} getLastExecFailure={getLastExecFailure} exec={exec} onOpen={(view, id) => { if (canOpenView(view)) go(view, id); }} onRespond={mode => respond(selected.message, mode)} onFollowUp={() => { followUpRevisionRef.current = currentRevision; setFailure(''); setFollowUp(selected.message); }} onDownload={id => void downloadAttachment(id)} />
    : <div className="mist-mail-read-empty"><EmptyState icon={MailOpen} title={uiText(rows.length ? '选择一封邮件阅读' : '没有可阅读的邮件')} description={loading ? uiText('正在读取邮箱') : undefined} compact /></div>;
  const resolveComposeRevision = (targetCompose?: Compose | null): number | undefined => {
    const liveRev = readLiveRevision();
    const baseRev = validRevision(targetCompose?.openedRevision ?? liveRev);
    const steps = targetCompose && targetCompose === compose ? composeUploadStepsRef.current : 0;
    return baseRev !== undefined && steps > 0 && liveRev === baseRev + steps ? liveRev : baseRev;
  };
  const sendCompose = async (input: EmailDraftInput, requestKey: string) => { if (compose) setPendingSend({ input, requestKey, ...(compose.id ? { draftId: compose.id } : {}), ...(compose.forwardOfId ? { forwardOfId: compose.forwardOfId } : {}), ...(compose.afterSent ? { afterSent: compose.afterSent } : {}), source: 'compose', openedRevision: resolveComposeRevision(compose) }); };
  const saveDraft = async (input: EmailDraftInput, id?: string, expectedCompose?: Compose) => {
    const epoch = scopeEpochRef.current;
    const expectedGen = composeGenRef.current;
    const expectedId = id ?? expectedCompose?.id;
    const rev = resolveComposeRevision(expectedCompose ?? compose);
    const seqBefore = lastExecFailureRef.current.seq;
    const receipt = await exec({ type: 'email.draft.save', payload: { ...(id ? { id } : {}), input } }, '草稿已保存', rev);
    if (epoch !== scopeEpochRef.current) return false;
    if (receipt) {
      if (composeGenRef.current === expectedGen) {
        composeGenRef.current += 1;
        composeUploadStepsRef.current = 0;
        setCompose(current => (current && (!expectedCompose || current === expectedCompose) && current.id === expectedId ? null : current));
      }
      return true;
    }
    if (composeGenRef.current === expectedGen && lastExecFailureRef.current.seq > seqBefore && lastExecFailureRef.current.conflict) {
      composeUploadStepsRef.current = 0;
      const refreshed = lastExecFailureRef.current.refreshedRevision ?? readLiveRevision();
      if (refreshed !== undefined) {
        setCompose(current => (current && (!expectedCompose || current === expectedCompose) && current.id === expectedId ? { ...current, openedRevision: refreshed } : current));
      }
    }
    return false;
  };
  const createFollowUp = async (ownerId: string, due: string, note: string): Promise<boolean> => {
    if (!can || !followUp || followUpLockRef.current || locked) return false;
    const token = Symbol('createFollowUp');
    const epoch = scopeEpochRef.current;
    const messageId = followUp.id;
    const rev = validRevision(followUpRevisionRef.current ?? currentRevision);
    const seqBefore = lastExecFailureRef.current.seq;
    followUpLockRef.current = token;
    try {
      const ok = await exec({ type: 'email.followUp', payload: { id: messageId, ownerId, due, note } }, '已生成跟进待办，并写入日历', rev);
      if (epoch === scopeEpochRef.current) {
        if (ok) { followUpRevisionRef.current = undefined; setFollowUp(null); return true; }
        if (lastExecFailureRef.current.seq > seqBefore && lastExecFailureRef.current.conflict) {
          const refreshed = lastExecFailureRef.current.refreshedRevision ?? readLiveRevision();
          if (refreshed !== undefined) followUpRevisionRef.current = refreshed;
        }
      }
      return false;
    } finally {
      if (followUpLockRef.current === token) followUpLockRef.current = null;
    }
  };
  const selectedTitle = selected ? (selected.kind === 'draft' ? maskMailTextWithEmails(selected.draft.subject) || uiText('（无主题草稿）') : selected.kind === 'send' ? maskMailTextWithEmails(selected.send.subject) : maskMailTextWithEmails(selected.message.subject)) : uiText('邮件');
  const selectedSub = selected?.kind === 'message' ? maskMailTextWithEmails(addressText([selected.message.from], locale)) : selected?.kind === 'send' ? '待发送' : selected ? '草稿' : undefined;

  return <PageNavigationGuardContext.Provider value={registerChildGuard}><div className="mist-mail-page">
    <h1 className="mist-sr-only">{uiText("智能邮箱")}</h1>
    {!can && <Banner variant="status" tone="neutral" title={uiText("只读查看")}>{uiText("你的账号没有邮件编辑权限，可以阅读邮件与业务关联，不能标记、关联、跟进或写邮件。")}</Banner>}
    {error && <FailureNotice title={"邮箱未读取"} detail={error} retry={() => void refresh()} />}
    {mailPending?.review && <Banner tone="bad" icon={AlertTriangle} title={ui`发送「${maskMailTextWithEmails(String(mailPending.input.subject || '')) || uiText('（无主题）')}」待人工核对`} preserveTitle actions={<Button size="sm" data-ai-sensitive="true" loading={saving} disabled={saving || !closeMailReview} onClick={() => void closeReview()}>{uiText("已人工核对，关闭记录")}</Button>}>
      {maskMailTextWithEmails(mailPending.review)}{uiText("。系统不会自动重发，请先在待发送或已发送中核对后再关闭记录。")}</Banner>}
    {mailPending && !mailPending.review && <Banner tone="warn" icon={AlertTriangle} title={ui`上次发送「${maskMailTextWithEmails(String(mailPending.input.subject || '')) || uiText('（无主题）')}」未收到服务器回执`} preserveTitle actions={<Button size="sm" variant="primary" loading={saving} disabled={saving} onClick={() => void checkPendingSend()}>{uiText("核对发送结果")}</Button>}>{uiText("收件人：")}{[mailPending.input.to, mailPending.input.cc, mailPending.input.bcc].map(value => maskMailTextWithEmails(String(value || '').trim())).filter(Boolean).join(locale === 'en-US' ? '; ' : '；') || uiText('未填写')}{uiText("。核对沿用原请求，已登记不会重复投递；完成前暂不发起新操作。")}</Banner>}
    {failure && <FailureNotice title={"操作未完成"} detail={failure} />}
    {notice && <Banner tone={notice.tone} title={uiText(notice.title)} preserveTitle preserveText actions={<Button size="sm" onClick={() => setNotice(null)}>{uiText("知道了")}</Button>}>{uiText(notice.text)}</Banner>}
    <div className="mist-mail" data-compact={compact || undefined}>
      {nav}
      {compose && state ? <ComposePane key={`${intentScope}:${compose.id || 'new'}:${composeKey}`} state={state} initial={compose} can={can} locked={locked} hasPending={hasPending} sendKeyEpoch={sendKeyEpoch} guardRef={composeGuardRef} canReadLinkKind={canReadLinkKind} allowedCustomerIds={allowedCustomerIds} maskFileName={maskMailTextWithEmails} stripSearch={stripHiddenForSearch} onFileUploaded={() => { composeUploadStepsRef.current += 1; }} onClose={closeCompose} onSave={(input, id) => saveDraft(input, id, compose)} onSend={sendCompose} /> : <>
      <section className="mist-mail-listpane" aria-label={uiText("邮件列表")}>
        <div className="mist-mail-listhead">
          <h2 className="mist-mail-listtitle">{uiText(scopeLabel)}</h2><small className="mist-muted">{rows.length}{uiText(" 封")}</small><span className="mist-spacer" />
          {can && !isDrafts && !isOutbox && <Button size="sm" variant="quiet" onClick={() => { setSelecting(on => !on); setChosen([]); purgeRevisionRef.current = undefined; setPurging(false); }}>{uiText(selecting ? '完成' : '多选')}</Button>}
          {can && <Button size="sm" variant="quiet" icon={RotateCcw} disabled={locked || !syncable.length} title={uiText(!syncable.length ? '没有已绑定凭据的真实邮箱可同步' : '立即同步已连接的邮箱')} data-ai-guide="emails.sync" data-ai-guide-label={uiText("同步")} onClick={() => void syncNow()}>{uiText("同步")}</Button>}
        </div>
        <div className="mist-mail-search">
          <span data-ai-guide="emails.search" data-ai-guide-label={uiText("搜索邮件")} style={{ display: 'inline-flex', flex: 1, minWidth: 0, maxWidth: '100%' }}><SearchField value={query} onChange={setQuery} placeholder={uiText("搜索邮件")} style={{ width: '100%', minWidth: 0 }} /></span>
          {!isDrafts && !isOutbox && <Dropdown<string> label={uiText("分类")} value={category} onChange={setCategory} options={[{ value: 'all', label: '全部' }, ...categories.map(value => ({ value, label: value })), { value: 'none', label: '未分类' }]} />}
        </div>
        {selecting && <div className="mist-row" style={{ flexWrap: 'wrap', gap: 6 }} data-mail-bulk>
          <Checkbox checked={visibleMessages.length > 0 && activeChosen.length === visibleMessages.length} onChange={on => setChosen(on ? visibleMessages.map(r => r.id) : [])} label={ui`已选 ${activeChosen.length}`} preserveLabel />
          <span className="mist-spacer" />
          {(scope.kind !== 'folder' || scope.value !== 'trash') ? <>
            <Button size="sm" data-ai-sensitive="true" disabled={!activeChosen.length || locked} onClick={() => { if (!activeChosen.length) return; void exec({ type: 'email.bulk', payload: { ids: activeChosen, action: 'read' } }, '已标为已读').then(r => { if (r) setChosen([]); }); }}>{uiText('标为已读')}</Button>
            <Button size="sm" data-ai-sensitive="true" disabled={!activeChosen.length || locked} onClick={() => { if (!activeChosen.length) return; void exec({ type: 'email.bulk', payload: { ids: activeChosen, action: 'unread' } }, '已标为未读').then(r => { if (r) setChosen([]); }); }}>{uiText('标为未读')}</Button>
            <Button size="sm" data-ai-sensitive="true" disabled={!activeChosen.length || locked} onClick={() => { if (!activeChosen.length) return; void exec({ type: 'email.bulk', payload: { ids: activeChosen, action: 'archive' } }, '已归档').then(r => { if (r) setChosen([]); }); }}>{uiText('归档')}</Button>
            <Button size="sm" data-ai-sensitive="true" disabled={!activeChosen.length || locked} onClick={() => { if (!activeChosen.length) return; void exec({ type: 'email.bulk', payload: { ids: activeChosen, action: 'trash' } }, '已移到已删除').then(r => { if (r) setChosen([]); }); }}>{uiText('删除')}</Button>
          </> : <>
            <Button size="sm" data-ai-sensitive="true" disabled={!activeChosen.length || locked} onClick={() => { if (!activeChosen.length) return; void exec({ type: 'email.bulk', payload: { ids: activeChosen, action: 'restore' } }, '已恢复').then(r => { if (r) setChosen([]); }); }}>{uiText('恢复')}</Button>
            <Button size="sm" variant="danger" data-ai-sensitive="true" disabled={!activeChosen.length || locked} onClick={() => { if (activeChosen.length) { purgeRevisionRef.current = currentRevision; setFailure(''); setPurging(true); } }}>{uiText('彻底删除')}</Button>
          </>}
        </div>}
        {failedAccounts.length > 0 && <div className="mist-mail-inline-warn" role="status"><AlertTriangle size={14} /><span><b>{scopeFailed ? ui`${uiText(scopeLabel)}同步失败` : uiText('部分文件夹同步失败')}</b> · {failedAccounts.map(a => ui`${a.displayName}：${a.failedFolders.map(folder => uiText(folder)).join(locale === 'en-US' ? ', ' : '、')}未能同步，显示的是上次同步结果`).join(locale === 'en-US' ? '; ' : '；')}{locale === 'en-US' ? '.' : '。'}</span></div>}
        {list}
      </section>
      {!compact && <section className="mist-mail-reader" aria-label={uiText("阅读邮件")}>{detail}</section>}
      {compact && <Drawer open={drawer && !!selected} onClose={() => guardChildLeave(() => setDrawer(false))} title={selectedTitle} preserveTitle sub={selected?.kind === 'message' ? selectedSub : uiText(selectedSub)} preserveSub={selected?.kind === 'message'} size="lg"><DetailSurface.Provider value="drawer">{detail}</DetailSurface.Provider></Drawer>}
      </>}
    </div>
    {accountsOpen && state && <AccountsDrawer key={`${me}:${wsId}`} state={state} me={me} wsId={wsId} revision={currentRevision} getLiveRevision={getLiveRevision} can={can} canAdmin={canAdmin} canManageTemplates={canAdmin && !Array.isArray(workspace?.access?.manageableCustomerIds)} inFlight={saving} locked={locked} hasPending={hasPending} run={run} mail={mail} onClose={() => setAccountsOpen(false)} />}
    {confirmResend && <Dialog open onClose={() => { if (!retryLockRef.current) setConfirmResend(null); }} title={uiText("确认未送达后重发")} icon={AlertTriangle} tone="warn" description={ui`「${maskMailTextWithEmails(confirmResend.subject)}」上次发送结果不确定。`} preserveDescription
      footer={<><Button disabled={!!retryLockRef.current} onClick={() => { if (!retryLockRef.current) setConfirmResend(null); }}>{uiText("取消")}</Button><Button variant="primary" disabled={locked} onClick={() => void retrySend(confirmResend, true)}>{uiText("确认未送达，重新发送")}</Button></>}>
      <p className="mist-sub">{uiText("请先点“核对”在本邮箱的已发送中查找，或向收件人确认未收到。只会发给尚未被服务器接受的收件人（")}{emailSendRetryTargets(confirmResend).map(item => maskMailAddr(item.address)).join(listSep)}{uiText("）；若对方其实已收到，会收到两封相同邮件。")}</p>
    </Dialog>}
    <Dialog open={!!draftDeleting} title={uiText('删除草稿')} onClose={() => { if (deleteDraftLockRef.current) return; draftDeleteRevisionRef.current = undefined; setDraftDeleting(null); }} footer={<><Button onClick={() => { if (deleteDraftLockRef.current) return; draftDeleteRevisionRef.current = undefined; setDraftDeleting(null); }}>{uiText('取消')}</Button><Button variant="danger" disabled={locked} onClick={() => void confirmDeleteDraft()}>{uiText('删除')}</Button></>}>{failure && <Banner tone="bad" title={uiText('操作未完成')} preserveText>{uiText(failure)}</Banner>}{uiText('草稿删除后不能恢复。')}</Dialog>
    <Dialog open={purging && activeChosen.length > 0} title={uiText('彻底删除')} onClose={() => { if (purgeLockRef.current) return; purgeRevisionRef.current = undefined; setPurging(false); }} footer={<><Button onClick={() => { if (purgeLockRef.current) return; purgeRevisionRef.current = undefined; setPurging(false); }}>{uiText('取消')}</Button><Button variant="danger" disabled={locked || !activeChosen.length} onClick={() => void confirmPurge()}>{ui`彻底删除 ${activeChosen.length} 封`}</Button></>}>{failure && <Banner tone="bad" title={uiText('操作未完成')} preserveText>{uiText(failure)}</Banner>}{uiText('删除后不能恢复。')}</Dialog>
    {pendingSend && state && <SendConfirmDialog pending={pendingSend} state={state} locked={locked} sending={confirmSending} maskMailText={maskMailTextWithEmails} onCancel={() => setPendingSend(null)} onConfirm={() => { const epoch = scopeEpochRef.current; void confirmSend().catch(problem => { if (epoch === scopeEpochRef.current) setFailure(problemText(problem, '操作未完成，请重试')); }); }} />}
    {followUp && state && <FollowUpDialog key={`${intentScope}:${followUp.id}`} message={followUp} me={me} members={(state.members || []).filter(m => { const a = state.email.accounts.find(x => x.id === followUp.accountId); return !a?.ownerId || a.ownerId === m.userId || (a.memberIds || []).includes(m.userId); }).map(m => ({ value: m.userId, label: m.name, preserveLabel: true }))} failure={failure} can={can} locked={locked} hasPending={hasPending} maskMailText={maskMailTextWithEmails} onClose={() => { if (followUpLockRef.current) return; followUpRevisionRef.current = undefined; setFollowUp(null); }} onSubmit={createFollowUp} />}
  </div></PageNavigationGuardContext.Provider>;
}

function MessageDetail({ message: m, state, can, locked, canOpenView, canReadLinkKind, allowedCustomerIds, maskMailText, getLastExecFailure, exec, onOpen, onRespond, onFollowUp, onDownload }: {
  message: EmailMessage; state: MistState; can: boolean; locked: boolean; canOpenView: (view: string) => boolean; canReadLinkKind?: (kind: EmailLinkKind) => boolean; allowedCustomerIds?: ReadonlySet<string> | null; maskMailText?: (raw?: string) => string; getLastExecFailure?: () => { seq: number; message: string; conflict?: boolean; refreshedRevision?: number }; exec: Exec; onOpen: (view: string, id: string) => void; onRespond: (mode: 'reply' | 'all' | 'forward') => void; onFollowUp: () => void; onDownload: (fileId: string) => void;
}) {
  const locale = useInterfaceLanguage();
  const listSep = locale === 'en-US' ? ', ' : '、';
  const record = m.sendId ? (state.email.sends || []).find(row => row.id === m.sendId) : undefined;
  const checkKind = canReadLinkKind || (() => true);
  const account = state.email.accounts.find(a => a.id === m.accountId);
  const canReadCustomers = checkKind('customer');
  const canReadSuppliers = checkKind('supplier');
  const fallbackNames = React.useMemo(
    () => (maskMailText ? [] : collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms)),
    [maskMailText, state, canReadCustomers, canReadSuppliers],
  );
  const maskText = (raw?: string) => (maskMailText ? maskMailText(raw) : (raw && fallbackNames.length ? replaceHiddenCounterpartyNames(raw, fallbackNames, uiText('已隐藏')) : (raw || '')));
  const suggestion = contactSuggestion(state, m, {
    allowedCustomerIds,
    canReadCustomers,
    canReadSuppliers,
  });
  const docSuggestions = documentLinkSuggestions(state, m, { canReadSuppliers, canReadCustomers }).filter(s => checkKind(s.kind));
  const source = SOURCE_LABEL[m.category.source];
  const noWrite = can ? false : '需要邮件编辑权限';
  const permittedKinds = (Object.keys(EMAIL_LINK_LABEL) as EmailLinkKind[]).filter(checkKind);
  const [kind, setKind] = React.useState<EmailLinkKind>(() => permittedKinds.includes('order') ? 'order' : (permittedKinds[0] ?? 'order')), [target, setTarget] = React.useState('');
  const effectiveKind: EmailLinkKind = permittedKinds.includes(kind) ? kind : (permittedKinds[0] ?? kind);
  React.useEffect(() => { setTarget(''); }, [m.id]);
  React.useEffect(() => {
    if (permittedKinds.length > 0 && !permittedKinds.includes(kind)) {
      setKind(permittedKinds[0]);
      setTarget('');
    }
  }, [kind, permittedKinds.join('|')]);
  const options: Record<EmailLinkKind, Array<{ value: string; label: string; preserveLabel: true }>> = {
    customer: activeCustomers(state).filter(row => !allowedCustomerIds || allowedCustomerIds.has(row.id)).map(row => ({ value: row.id, label: row.name, preserveLabel: true })), development: state.devs.map(row => ({ value: row.id, label: `${row.code} · ${maskText(row.name)}`, preserveLabel: true })),
    order: state.orders.map(row => ({ value: row.id, label: row.customer ? `${row.code} · ${canReadCustomers ? row.customer : uiText('已隐藏')}` : row.code, preserveLabel: true })), invoice: state.invoices.filter(row => !row.voidedAt).map(row => ({ value: row.id, label: row.customer ? `${row.code} · ${canReadCustomers ? row.customer : uiText('已隐藏')}` : row.code, preserveLabel: true })),
    supplier: state.market.suppliers.map(row => ({ value: row.id, label: row.name, preserveLabel: true })), purchase: state.fulfillment.purchases.map(row => ({ value: row.id, label: row.supplier ? `${row.code} · ${canReadSuppliers ? row.supplier : uiText('已隐藏')}` : row.code, preserveLabel: true })),
    quotation: state.market.quotations.map(row => { const cust = state.customers.find(c => c.id === row.customerId)?.name || ''; return { value: row.id, label: cust ? `${row.code} · ${canReadCustomers ? cust : uiText('已隐藏')}` : row.code, preserveLabel: true }; }), rfq: ((state as MistState & { rfqs?: Array<{ id: string; code: string; description: string }> }).rfqs || []).map(row => ({ value: row.id, label: `${row.code} · ${maskText(row.description)}`, preserveLabel: true })),
  };

  const contentMasked = Boolean((m as EmailMessage & { contentMasked?: boolean }).contentMasked);
  const replyReason = contentMasked ? '该邮件含受限成本或价格信息，暂不可回复或转发' : noWrite;
  const tasks = m.followUpTaskIds.map(id => state.tasks.find(task => task.id === id)).filter((task): task is MistState['tasks'][number] => !!task);
  const actions: ReasonedAction[] = [
    { label: '回复', icon: Reply, onClick: () => onRespond('reply'), reason: replyReason, hidden: m.folder === 'trash' },
    { label: '全部回复', icon: ReplyAll, onClick: () => onRespond('all'), reason: replyReason, hidden: m.folder === 'trash' || m.folder === 'sent' },
    { label: '转发', icon: Forward, onClick: () => onRespond('forward'), reason: replyReason, hidden: m.folder === 'trash' },
    { label: '归档', icon: Archive, sensitive: true, onClick: () => void exec({ type: 'email.move', payload: { id: m.id, folder: 'archive' } }, '已归档'), reason: noWrite, hidden: m.folder !== 'inbox' && m.folder !== 'sent' },
    { label: '移回收件箱', icon: ArchiveRestore, sensitive: true, onClick: () => void exec({ type: 'email.move', payload: { id: m.id, folder: 'inbox' } }, '已移回收件箱'), reason: noWrite, hidden: m.folder !== 'archive' },
    { label: '删除', icon: Trash2, danger: true, sensitive: true, onClick: () => void exec({ type: 'email.move', payload: { id: m.id, folder: 'trash' } }, '已移到已删除'), reason: noWrite, hidden: m.folder === 'trash' },
    { label: '恢复', icon: RotateCcw, sensitive: true, onClick: () => void exec({ type: 'email.move', payload: { id: m.id, folder: 'restore' } }, '邮件已恢复'), reason: noWrite, hidden: m.folder !== 'trash' },
  ];
  const link = async (value: EmailLink, done: string) => { if (await exec({ type: 'email.link', payload: { id: m.id, link: value } }, done)) setTarget(''); };

  const sender = maskText(m.from.name || m.from.address);
  return <DetailBody data-email-detail={m.id}>
    {can && <div className="mist-mail-tools">
      <ActionBar busy={locked} actions={actions} />
      <div className="mist-row mist-mail-flags" aria-label={uiText("邮件标记")}>
        <Button size="sm" variant="quiet" icon={MailOpen} data-ai-sensitive="true" disabled={locked} aria-label={uiText(m.read ? '标为未读' : '标为已读')} title={uiText(m.read ? '标为未读' : '标为已读')} onClick={() => void exec({ type: 'email.flag', payload: { id: m.id, flag: 'read', value: !m.read } })} />
        <Button size="sm" variant="quiet" icon={Star} data-ai-sensitive="true" disabled={locked} aria-pressed={m.starred} aria-label={uiText(m.starred ? '取消星标' : '标记星标')} title={uiText(m.starred ? '取消星标' : '标记星标')} onClick={() => void exec({ type: 'email.flag', payload: { id: m.id, flag: 'starred', value: !m.starred } })} />
        <Button size="sm" variant="quiet" icon={AlertTriangle} data-ai-sensitive="true" disabled={locked} aria-pressed={m.important} aria-label={uiText(m.important ? '取消重要' : '标为重要')} title={uiText(m.important ? '取消重要（仅本系统）' : '标为重要（仅本系统）')} onClick={() => void exec({ type: 'email.flag', payload: { id: m.id, flag: 'important', value: !m.important } })} />
      </div>
    </div>}
    <MailStateStatus message={m} locked={locked} retry={acceptRemote => exec({type:'email.state.retry',payload:{id:m.id,acceptRemote}})} />
    <header className="mist-mail-read-head">
      <h2 className="mist-mail-read-subject">{maskText(m.subject) || uiText('（无主题）')}</h2>
      <div className="mist-row" style={{ flexWrap: 'wrap', gap: 6 }}>
        {m.example && <Pill>{uiText("示例邮件")}</Pill>}{m.important && <Pill tone="warn">{uiText("重要")}</Pill>}{m.starred && <Pill tone="accent">{uiText("星标")}</Pill>}
        {m.folder === 'trash' && <Pill tone="neutral">{uiText("已删除")}</Pill>}{m.folder === 'archive' && <Pill tone="neutral">{uiText("已归档")}</Pill>}{m.folder === 'sent' && <Pill tone="neutral">{uiText("已发送")}</Pill>}
        {m.category.label && <Pill tone={source.tone}>{uiText(m.category.label)}</Pill>}
        <span className="mist-muted mist-mail-boxname">{account?.displayName || uiText('邮箱不可用')}</span>
      </div>
      <div className="mist-mail-sender">
        <span className="mist-mail-avatar" data-size="lg" aria-hidden="true">{initialOf(sender)}</span>
        <div className="mist-mail-sender-main">
          <div className="mist-mail-sender-line"><strong>{sender}</strong>{m.from.name && <small className="mist-muted">&lt;{maskText(m.from.address)}&gt;</small>}</div>
          <small className="mist-muted mist-mail-recipients">{uiText("发给 ")}{m.to.length ? m.to.map(row => maskText(row.name || row.address)).join(listSep) : '—'}{m.cc.length ? <> {ui`· 抄送 ${m.cc.map(row => maskText(row.name || row.address)).join(listSep)}`}</> : ''}</small>
        </div>
        <time className="mist-muted mist-mail-time">{when(m.at)}</time>
      </div>
      <details className="mist-mail-addrs"><summary>{uiText("地址详情")}</summary><Facts items={[
        { label: '发件人', value: <Addresses rows={[{ name: maskText(m.from.name), address: maskText(m.from.address) }]} /> }, { label: '收件人', value: m.to.length ? <Addresses rows={m.to.map(row => ({ name: maskText(row.name), address: maskText(row.address) }))} /> : '—' },
        ...(m.cc.length ? [{ label: '抄送', value: <Addresses rows={m.cc.map(row => ({ name: maskText(row.name), address: maskText(row.address) }))} /> }] : []), { label: '时间', value: when(m.at) },
      ]} /></details>
    </header>
    {contentMasked && <Banner variant="status" tone="neutral" title={uiText("部分内容已隐藏")}>{uiText("该共享邮件包含受限成本或价格信息，已脱敏展示，暂不可回复或转发。")}</Banner>}
    {m.folder === 'sent' && <Banner variant="status" tone={record ? (emailSendEffectiveStatus(record) === 'sent' ? 'ok' : 'warn') : 'neutral'} title={uiText("发送记录")} preserveText>{m.example ? uiText('示例已发送邮件，没有真实投递或回执记录。')
      : record && emailSendEffectiveStatus(record) !== 'sent' ? maskText(sentPartialText(record, locale))
      : record ? ui`${record.createdBy} 于 ${when(record.updatedAt)} 发送，发件服务器已接受全部收件人${record.response ? (locale === 'en-US' ? ` (${maskText(record.response)})` : `（${maskText(record.response)}）`) : ''}。`
      : uiText('从邮箱服务器的已发送文件夹同步，不是经本系统发出，没有投递回执。')}</Banner>}
    <div className="mist-mail-body">{maskText(m.body)}</div>
    {m.attachments.length > 0 && <DetailBlock title={ui`附件（${m.attachments.length}）`}>
      {m.attachments.map(file => { const stored = !!file.fileId && state.files.some(row => row.id === file.fileId); const safeFileName = maskText(file.name);
        return <div key={file.id} className="mist-row mist-mail-attachment"><Paperclip size={14} />{stored ? <FileName file={state.files.find(row => row.id === file.fileId)!} files={m.attachments.map(a => a.fileId ? state.files.find(row => row.id === a.fileId) : undefined)} label={safeFileName} formatName={maskText} /> : <span className="mist-mail-ellipsis">{safeFileName}</span>}<small className="mist-muted">{sizeText(file.size)}</small><span className="mist-spacer" />
          <Button size="sm" icon={Download} disabled={!stored} title={uiText(stored ? undefined : m.example ? '示例附件没有文件内容' : file.omitted || '附件内容未保存，请重新同步')} onClick={() => stored && onDownload(file.fileId!)}>{uiText("下载")}</Button></div>; })}
      {m.example ? <span className="mist-note">{uiText("示例附件无文件，不能下载。")}</span> : m.attachments.filter(file => file.omitted).map(file => <span key={file.id} className="mist-note">{locale === 'en-US' ? `${maskText(file.name)}: ${uiText(file.omitted)}` : `${maskText(file.name)}：${uiText(file.omitted)}`}</span>)}
    </DetailBlock>}
    <div className="mist-mail-assist-title"><Sparkles size={14} />{uiText("业务关联与智能整理")}</div>
    <DetailBlock title={uiText("业务关联")}>
      {suggestion && <Banner tone="accent" icon={Link2} title={ui`建议关联${uiText(EMAIL_LINK_LABEL[suggestion.kind])}`} preserveTitle actions={can ? <Button size="sm" disabled={locked} onClick={() => void link({ kind: suggestion.kind, id: suggestion.id }, ui`已关联${uiText(EMAIL_LINK_LABEL[suggestion.kind])} ${suggestion.name}`)}>{uiText("确认关联")}</Button> : undefined}>{ui`${uiText(suggestion.role)} `}{suggestion.address}{uiText(" 是 ")}{suggestion.name}{uiText(" 的联系人 ")}{suggestion.contact.name}</Banner>}
      {can && docSuggestions.length > 0 && <div className="mist-row" style={{ flexWrap: 'wrap', gap: 6 }} data-doc-suggestions>{docSuggestions.map(s => (
        <Button key={`${s.kind}:${s.id}`} size="sm" variant="quiet" icon={Link2} data-ai-sensitive="true" disabled={locked} onClick={() => void link({ kind: s.kind, id: s.id }, ui`已关联${uiText(EMAIL_LINK_LABEL[s.kind])} ${s.code}`)}>{ui`关联 ${uiText(EMAIL_LINK_LABEL[s.kind])} ${s.code}`}</Button>
      ))}</div>}
      {m.links.length ? <div className="mist-col" style={{ gap: 6 }}>{m.links.map(row => {
        const t = emailLinkTarget(state, row, { canReadCustomers, canReadSuppliers }), submitted = m.submissions.some(s => linkKey(s.link) === linkKey(row));
        const canOpenLink = Boolean(t && (!canReadLinkKind || canReadLinkKind(row.kind)) && canOpenView(t.view));
        return <div key={linkKey(row)} className="mist-row mist-mail-link">
          <Pill>{uiText(EMAIL_LINK_LABEL[row.kind])}</Pill>{t ? (canOpenLink ? <TextLink onClick={() => onOpen(t.view, t.id)}><span>{maskText(t.label)}</span></TextLink> : <span>{maskText(t.label)}</span>) : <span className="mist-muted">{uiText("对象已不可用")}</span>}<span className="mist-spacer" />
          {can && <Button size="sm" icon={Unlink} data-ai-sensitive="true" disabled={locked || submitted} title={uiText(submitted ? '已向该对象提交过资料，关联不能移除' : undefined)} onClick={() => void exec({ type: 'email.unlink', payload: { id: m.id, link: row } }, '已移除关联')}>{uiText("移除")}</Button>}
        </div>;
      })}</div> : <span className="mist-note">{uiText("尚未关联业务对象。")}</span>}
      {can && permittedKinds.length > 0 && <div className="mist-row mist-mail-picker">
        <Select aria-label={uiText("关联类型")} value={effectiveKind} onChange={event => { setKind(event.target.value as EmailLinkKind); setTarget(''); }} options={permittedKinds.map(value => ({ value, label: EMAIL_LINK_LABEL[value] }))} />
        <Select aria-label={uiText("关联对象")} value={target} onChange={event => setTarget(event.target.value)} placeholder={options[effectiveKind].length ? ui`选择${uiText(EMAIL_LINK_LABEL[effectiveKind])}` : ui`没有可关联的${uiText(EMAIL_LINK_LABEL[effectiveKind])}`} options={options[effectiveKind].filter(option => !m.links.some(row => row.kind === effectiveKind && row.id === option.value))} />
        <Button icon={Link2} data-ai-sensitive="true" disabled={locked || !target} onClick={() => void link({ kind: effectiveKind, id: target }, '已关联')}>{uiText("关联")}</Button>
      </div>}
    </DetailBlock>
    <MailReviewPanel key={m.id} message={m} state={state} can={can} locked={locked} canOpenLinkTarget={(kind, view) => (!canReadLinkKind || canReadLinkKind(kind)) && canOpenView(view)} getLastExecFailure={getLastExecFailure} exec={exec} onOpen={onOpen} />
    <DetailBlock title={uiText("跟进")} aside={can ? <Button size="sm" icon={CalendarPlus} disabled={locked || m.folder === 'trash'} title={uiText(m.folder === 'trash' ? '已删除的邮件不能生成跟进' : undefined)} onClick={onFollowUp}>{uiText("生成跟进")}</Button> : undefined}>
      {tasks.length ? tasks.map(task => <div key={task.id} className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={task.done ? 'ok' : 'accent'}>{uiText(task.done ? '已完成' : '待跟进')}</Pill><span>{maskText(task.title)}</span><span className="mist-spacer" /><small className="mist-muted">{uiText("截止 ")}{task.due}</small></div>) : <span className="mist-note">{uiText("还没有跟进待办。")}</span>}
    </DetailBlock>
    <DetailBlock title={uiText("处理记录")}><Events entity="email" id={m.id} /></DetailBlock>
  </DetailBody>;
}

function Addresses({ rows }: { rows: Array<{ name: string; address: string }> }) {
  return <span className="mist-col" style={{ gap: 2 }}>{rows.map(row => <span key={row.address} className="mist-mail-addr">{row.name && <span>{row.name}</span>}<small className="mist-muted">{row.address}</small></span>)}</span>;
}

function DraftDetail({ draft: d, state, can, locked, canReadLinkKind, maskMailText, onEdit, onDelete, onSend }: { draft: EmailDraft; state: MistState; can: boolean; locked: boolean; canReadLinkKind?: (kind: EmailLinkKind) => boolean; maskMailText?: (raw?: string) => string; onEdit: () => void; onDelete: () => void; onSend: () => void }) {
  const account = state.email.accounts.find(a => a.id === d.accountId), noWrite = can ? false : '需要邮件编辑权限', blocked = sendBlocked(account);
  const canReadCustomers = !canReadLinkKind || canReadLinkKind('customer');
  const canReadSuppliers = !canReadLinkKind || canReadLinkKind('supplier');
  const maskText = (raw?: string) => (maskMailText ? maskMailText(raw) : (raw || ''));
  return <DetailBody data-email-draft={d.id} heading={<div><span className="mist-mono mist-muted">{uiText("草稿 · ")}{account?.displayName || uiText('邮箱不可用')}</span><div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{maskText(d.subject) || uiText('（无主题）')}</div></div>}>
    {can && <ActionBar busy={locked} actions={[
      { label: '继续编辑', icon: PenLine, onClick: onEdit, reason: noWrite },
      { label: '发送', icon: Send, onClick: onSend, reason: noWrite || blocked || (!d.to.trim() && !d.cc.trim() && !d.bcc.trim() ? '请先填写收件人' : false) },
      { label: '删除草稿', icon: Trash2, danger: true, onClick: onDelete, reason: noWrite },
    ]} />}
    <Facts items={[{ label: '发件身份', value: d.from }, { label: '收件人', value: maskText(d.to) || uiText('未填写') }, ...(d.cc ? [{ label: '抄送', value: maskText(d.cc) }] : []), ...(d.bcc ? [{ label: '密送', value: maskText(d.bcc) }] : []), { label: '模板', value: d.template || uiText('未使用') }, { label: '最后保存', value: `${d.updatedBy} · ${when(d.updatedAt)}` }]} />
    <div className="mist-mail-body">{maskText(d.body) || uiText('正文为空')}</div>
    {(d.links.length > 0 || d.fileIds.length > 0) && <DetailBlock title={uiText("关联与附件")}>
      {d.links.map(row => { const targetLabel = emailLinkTarget(state, row, { canReadCustomers, canReadSuppliers })?.label; return <span key={linkKey(row)} className="mist-sub">{uiText(EMAIL_LINK_LABEL[row.kind])} · {targetLabel ? maskText(targetLabel) : uiText('对象已不可用')}</span>; })}
      {d.fileIds.map(id => { const f = state.files.find(file => file.id === id); return f ? <FileName key={id} file={f} label={maskText(f.name)} formatName={maskText} files={d.fileIds.map(x => state.files.find(file => file.id === x))} /> : <span key={id} className="mist-sub mist-row" style={{ gap: 4 }}><Paperclip size={12} />{uiText("文件不可用")}</span>; })}
    </DetailBlock>}
  </DetailBody>;
}

/** 已发送副本如实说明：只有部分收件人被服务器接受时，列出未接收者并指向待发送。 */
function sentPartialText(record: EmailSend, locale = interfaceLocale()) {
  const sep = locale === 'en-US' ? ', ' : '、';
  const rows = emailSendRecipients(record), ok = rows.filter(item => item.status === 'accepted').map(item => item.address), open = rows.filter(item => item.status !== 'accepted');
  const okText = ok.join(sep) || uiText('无');
  const openText = open.map(item => locale === 'en-US' ? `${item.address} (${uiText(RECIPIENT_STATUS[item.status].label)})` : `${item.address}（${uiText(RECIPIENT_STATUS[item.status].label)}）`).join(sep);
  return ui`${record.createdBy} 于 ${when(record.updatedAt)} 发送。发件服务器已接受：${okText}；未接收或无法确认：${openText}。未接收的收件人可在待发送中处理。`;
}

function SendDetail({ send: row, state, can, me, locked, maskMailText, onRetry, onVerify, onConfirmResend }: { send: EmailSend; state: MistState; can: boolean; me: string; locked: boolean; maskMailText?: (raw?: string) => string; onRetry: (row: EmailSend) => void; onVerify: (row: EmailSend) => void; onConfirmResend: (row: EmailSend) => void }) {
  const account = state.email.accounts.find(a => a.id === row.accountId), status = emailSendEffectiveStatus(row), tone = SEND_STATUS[status];
  const maskText = (raw?: string) => (maskMailText ? maskMailText(raw) : (raw || ''));
  const recipients = emailSendRecipients(row), accepted = recipients.filter(item => item.status === 'accepted'), open = recipients.filter(item => item.status !== 'accepted');
  const mine = !!me && row.createdById === me, noWrite = !can ? '需要邮件编辑权限' : !mine ? '只有发起人可以重发或核对' : false;
  const actions: ReasonedAction[] = [
    { label: '重发', icon: Send, sensitive: true, onClick: () => onRetry(row), primary: true, reason: noWrite, hidden: status !== 'failed' },
    { label: '仅重发未接收的收件人', icon: Send, sensitive: true, onClick: () => onRetry(row), primary: true, reason: noWrite, hidden: status !== 'partial' },
    { label: '核对是否已发出', icon: SearchCheck, onClick: () => onVerify(row), primary: true, reason: noWrite, hidden: status !== 'unknown' },
    { label: '确认未送达后重发', icon: RotateCcw, sensitive: true, onClick: () => onConfirmResend(row), reason: noWrite, hidden: status !== 'unknown' },
  ];
  return <DetailBody data-email-send={row.id} heading={<div><span className="mist-mono mist-muted">{uiText("待发送 · ")}{account?.displayName || uiText('邮箱不可用')}</span><div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{maskText(row.subject)}</div></div>}>
    <div className="mist-row"><Pill tone={tone.tone}>{uiText(tone.label)}</Pill></div>
    {status !== 'sending' && <ActionBar busy={locked} actions={actions} />}
    {status === 'unknown' && <Banner tone="warn" title={uiText("不会自动重发")}>{uiText("投递连接中断，请先核对已发送或向收件人确认后再重发。")}</Banner>}
    {status === 'partial' && <Banner tone="warn" title={uiText("部分收件人未被接收")} preserveText>{ui`已接受 ${accepted.length} 位，未接收 ${open.length} 位；重发仅发给未接收收件人。`}</Banner>}
    {status === 'failed' && <Banner tone="bad" title={uiText("服务器明确拒绝或未能连接")}>{maskText(row.response || row.attempts[row.attempts.length - 1]?.message || '') || uiText('发送失败')}{uiText("。修正邮箱设置或收件人后可重发。")}</Banner>}
    {status === 'sending' && <Banner variant="status" tone="neutral" title={uiText("正在发送")}>{uiText("稍后刷新查看结果；超过 5 分钟仍无结果会转为“结果不确定”。")}</Banner>}
    <Facts items={[{ label: '发件身份', value: row.from }, { label: '发起人', value: `${row.createdBy} · ${when(row.createdAt)}` }]} />
    <DetailBlock title={ui`收件人结果（${recipients.length}）`}>{recipients.map(item => { const safeAddr = maskText(item.address); return <div key={item.address} className="mist-row" data-recipient={safeAddr === item.address ? item.address : undefined} style={{ flexWrap: 'wrap' }}><Pill tone={RECIPIENT_STATUS[item.status].tone}>{uiText(RECIPIENT_STATUS[item.status].label)}</Pill><span className="mist-sub">{safeAddr}</span><small className="mist-muted">{uiText(ROLE_LABEL[item.role])}</small>{item.reply && <small className="mist-muted" style={{ flexBasis: '100%', overflowWrap: 'anywhere' }}>{maskText(item.reply)}</small>}</div>; })}</DetailBlock>
    <div className="mist-mail-body">{maskText(row.body) || uiText('正文为空')}</div>
    {row.fileIds.length > 0 && <DetailBlock title={ui`附件（${row.fileIds.length}）`}>{row.fileIds.map(id => { const f = state.files.find(file => file.id === id); return f ? <FileName key={id} file={f} files={row.fileIds.map(x => state.files.find(file => file.id === x))} label={maskText(f.name)} formatName={maskText} /> : <span key={id} className="mist-sub mist-row" style={{ gap: 4 }}><Paperclip size={12} />{uiText("文件不可用")}</span>; })}</DetailBlock>}
    <DetailBlock title={uiText("投递记录")}>{row.attempts.map((attempt, index) => <div key={index} className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={attempt.outcome === 'accepted' || attempt.outcome === 'verified' ? 'ok' : attempt.outcome === 'failed' ? 'bad' : attempt.outcome === 'unknown' || attempt.outcome === 'not_found' || attempt.outcome === 'partial' || attempt.outcome === 'copy_found' ? 'warn' : 'neutral'}>{uiText(ATTEMPT_LABEL[attempt.outcome])}</Pill><span className="mist-sub">{maskText(attempt.message)}</span><span className="mist-spacer" /><small className="mist-muted">{attempt.actor} · {when(attempt.at)}</small></div>)}</DetailBlock>
  </DetailBody>;
}

const QUOTE_MARKER = '\n\n——— 原邮件';
const QUOTE_MARKER_EN = '\n\n——— Original message';
const findQuoteIndex = (body: string): number => {
  const markers = [QUOTE_MARKER, QUOTE_MARKER_EN];
  let best = -1;
  for (const marker of markers) {
    const idx = body.indexOf(marker);
    if (idx >= 0 && (best < 0 || idx < best)) best = idx;
  }
  return best;
};

function stripTrailingDefaultSignature(text: string, signature?: string): string {
  const sig = signature?.trim() || '';
  if (sig) {
    const exact = `\n\n--\n${signature}`;
    if (text.endsWith(exact)) return text.slice(0, -exact.length);
    if (text.trim() === `--\n${sig}`) return '';
  }
  if (text.endsWith('\n\n--\n')) return text.slice(0, -'\n\n--\n'.length);
  if (text.trim() === '--') return '';
  return text;
}

/** 套用模板时保留用户已输入的自定义正文与原邮件引文；仅当正文为空、仅为默认签名或未改动的前一模板时直接替换。 */
export function applyEmailTemplateBody(currentBody: string, templateBody: string, signature?: string, previousTemplateBody?: string): string {
  const quoteIndex = findQuoteIndex(currentBody);
  const quotePart = quoteIndex >= 0 ? currentBody.slice(quoteIndex) : '';
  const beforeQuote = quoteIndex >= 0 ? currentBody.slice(0, quoteIndex) : currentBody;
  const sigBlock = signature ? `\n\n--\n${signature}` : '';
  const userContent = stripTrailingDefaultSignature(beforeQuote, signature).trim();
  const isUneditedPreviousTemplate = !!previousTemplateBody && userContent === previousTemplateBody.trim();
  const nextBody = !userContent || isUneditedPreviousTemplate ? templateBody : `${userContent}\n\n${templateBody}`;
  return `${nextBody}${sigBlock}${quotePart}`;
}

function ComposePane({ state, initial, can = true, locked, hasPending = false, sendKeyEpoch = 0, guardRef, canReadLinkKind, allowedCustomerIds, maskFileName, stripSearch, onFileUploaded, onClose, onSave, onSend }: { state: MistState; initial: Compose; can?: boolean; locked: boolean; hasPending?: boolean; sendKeyEpoch?: number; guardRef?: React.MutableRefObject<{ guard: (proceed: () => void) => void; release: () => void; restore: () => void } | null>; canReadLinkKind?: (kind: EmailLinkKind) => boolean; allowedCustomerIds?: ReadonlySet<string> | null; maskFileName?: (raw?: string) => string; stripSearch?: (raw?: string) => string; onFileUploaded?: () => void; onClose: () => void; onSave: (input: EmailDraftInput, id?: string) => Promise<boolean>; onSend: (input: EmailDraftInput, requestKey: string) => Promise<void> }) {
  const locale = useInterfaceLanguage();
  const [v, setV] = React.useState<EmailDraftInput>(initial.input), [showCc, setShowCc] = React.useState(!!(initial.input.cc || initial.input.bcc)), [picking, setPicking] = React.useState(false);
  /** 同一次编辑的发送请求编号保持不变：网络中断后再点发送，服务端按编号识别为同一封，不会重复投递；人工核对关闭后自动轮换。 */
  const [requestKey, setRequestKey] = React.useState(newRequestKey);
  const lastEpochRef = React.useRef(sendKeyEpoch);
  React.useEffect(() => {
    if (sendKeyEpoch !== lastEpochRef.current) {
      lastEpochRef.current = sendKeyEpoch;
      setRequestKey(newRequestKey());
    }
  }, [sendKeyEpoch]);
  const currentSnapshot = React.useMemo(() => stableJson(v), [v]);
  const initialSnapshotRef = React.useRef<string | null>(null);
  if (initialSnapshotRef.current === null) initialSnapshotRef.current = currentSnapshot;
  const unsaved = useUnsavedGuard({ dirty: can && !hasPending && currentSnapshot !== initialSnapshotRef.current });
  React.useLayoutEffect(() => {
    if (!guardRef) return;
    guardRef.current = { guard: unsaved.guard, release: unsaved.release, restore: unsaved.restore };
    return () => { guardRef.current = null; };
  }, [guardRef, unsaved.guard, unsaved.release, unsaved.restore]);
  const saveDraftLockRef = React.useRef<symbol | null>(null);
  const composeAliveRef = React.useRef(true);
  const [savingDraft, setSavingDraft] = React.useState(false);
  const uploadEpochRef = React.useRef(0);
  React.useEffect(() => {
    composeAliveRef.current = true;
    return () => {
      composeAliveRef.current = false;
      uploadEpochRef.current += 1;
      uploadingRef.current = false;
      saveDraftLockRef.current = null;
    };
  }, []);
  const handleSaveDraft = async () => {
    if (!can || uploadingRef.current || saveDraftLockRef.current || locked) return false;
    const token = Symbol('saveDraft');
    saveDraftLockRef.current = token;
    setSavingDraft(true);
    unsaved.release();
    try {
      const ok = await onSave(v, initial.id);
      if (!ok && composeAliveRef.current) unsaved.restore();
      return ok;
    } catch (problem) {
      if (composeAliveRef.current) unsaved.restore();
      throw problem;
    } finally {
      if (saveDraftLockRef.current === token) {
        saveDraftLockRef.current = null;
        if (composeAliveRef.current) setSavingDraft(false);
      }
    }
  };
  const set = <K extends keyof EmailDraftInput>(key: K, value: EmailDraftInput[K]) => setV(prev => ({ ...prev, [key]: value }));
  const account = state.email.accounts.find(a => a.id === v.accountId);
  const senders = state.email.accounts.filter(a => !a.removed).flatMap(a => [a.address, ...a.aliases].map(address => ({ value: `${a.id}\n${address}`, label: `${a.displayName} <${address}>`, preserveLabel: true as const })));
  const activeComposeCustomers = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const row of activeCustomers(state)) {
      if (!allowedCustomerIds || allowedCustomerIds.has(row.id)) map.set(row.id, row.name);
    }
    return map;
  }, [state, allowedCustomerIds]);
  const canReadCustContacts = !canReadLinkKind || canReadLinkKind('customer');
  const canReadSupContacts = !canReadLinkKind || canReadLinkKind('supplier');
  const contacts = [
    ...(canReadCustContacts
      ? state.contacts
          .filter(c => c.email && activeComposeCustomers.has(c.customerId))
          .map(c => ({ email: c.email, label: `${c.name} · ${activeComposeCustomers.get(c.customerId) || ''}` }))
      : []),
    ...(canReadSupContacts
      ? state.market.suppliers.flatMap(sup => sup.contacts.filter(c => c.email).map(c => ({ email: c.email, label: `${c.name} · ${sup.name}` })))
      : []),
  ].filter((c, i, all) => all.findIndex(x => x.email.toLowerCase() === c.email.toLowerCase()) === i);
  const templates = [...(state.email.templates || []).filter(t => !t.archived).map(t => ({ value: 'c:' + t.id, label: t.name, custom: true, subject: fillEmailTemplate(state, t.subject, v.links, { canReadCustomers: canReadCustContacts }), body: fillEmailTemplate(state, t.body, v.links, { canReadCustomers: canReadCustContacts }) })), ...EMAIL_TEMPLATES.map(t => ({ ...t, custom: false }))];
  const { uploadFile } = useMistWorkspace(), [uploading, setUploading] = React.useState(''), uploadingRef = React.useRef(false), uploadRef = React.useRef<HTMLInputElement>(null);
  const isUploading = uploading === '…';
  React.useEffect(() => {
    if (!can && !locked && !uploadingRef.current && !saveDraftLockRef.current && !isUploading && !savingDraft) {
      unsaved.release();
      onClose();
    }
  }, [can, locked, isUploading, savingDraft, unsaved.release, onClose]);
  const requestCloseCompose = () => { if (!uploadingRef.current && !saveDraftLockRef.current) unsaved.guard(onClose); };
  const upload = async (list: FileList | null) => {
    if (!list?.length || uploadingRef.current || locked) return;
    const epoch = ++uploadEpochRef.current;
    uploadingRef.current = true;
    setUploading('…');
    const added: string[] = [];
    try {
      for (const file of Array.from(list)) {
        if (!composeAliveRef.current || uploadEpochRef.current !== epoch) return;
        const stored = await uploadFile(file);
        if (!composeAliveRef.current || uploadEpochRef.current !== epoch) return;
        onFileUploaded?.();
        added.push(stored.id);
        setV(prev => ({ ...prev, fileIds: [...new Set([...prev.fileIds, stored.id])] }));
      }
      if (composeAliveRef.current && uploadEpochRef.current === epoch) setUploading('');
    } catch (problem) {
      if (composeAliveRef.current && uploadEpochRef.current === epoch) setUploading(problemText(problem, '附件上传未完成'));
    } finally {
      if (uploadEpochRef.current === epoch) {
        uploadingRef.current = false;
        if (composeAliveRef.current && uploadRef.current) uploadRef.current.value = '';
      }
    }
  };
  const applyTemplate = (value: string) => {
    if (locked || savingDraft || isUploading) return;
    const t = templates.find(row => row.value === value);
    if (!t) { set('template', ''); return; }
    setV(prev => {
      const prevTemplateBody = prev.template ? templates.find(row => row.value === prev.template)?.body : undefined;
      return {
        ...prev,
        template: value,
        subject: prev.subject || t.subject,
        body: applyEmailTemplateBody(prev.body, t.body, account?.signature, prevTemplateBody),
      };
    });
  };
  const toggleFile = (id: string, on: boolean) => set('fileIds', on ? [...v.fileIds, id] : v.fileIds.filter(row => row !== id));
  const crossMailboxDraft = Boolean(initial.id && v.accountId !== initial.input.accountId);
  const title = initial.id ? '编辑草稿' : initial.forwardOfId ? '转发' : v.replyToId ? '回复' : '写邮件';
  const blocked = sendBlocked(account) || (!v.to.trim() && !v.cc.trim() && !v.bcc.trim() ? '请填写收件人' : false);
  const [fileQuery, setFileQuery] = React.useState('');
  const fileNeedle = fileQuery.trim().toLowerCase();
  const safeFileName = (raw: string) => (maskFileName ? maskFileName(raw) : raw);
  const cleanFileSearch = (raw: string) => (stripSearch ? stripSearch(raw) : raw);
  const matchedFiles = state.files.filter(file => !v.fileIds.includes(file.id) && (!fileNeedle || cleanFileSearch(file.name).toLowerCase().includes(fileNeedle)));
  const files = [...state.files.filter(file => v.fileIds.includes(file.id)), ...matchedFiles.slice(0, 60)];
  const filesTruncated = matchedFiles.length > 60;
  return <section className="mist-mail-composer" aria-label={uiText(title)}>
    <header className="mist-mail-composer-head"><h2 className="mist-mail-listtitle">{uiText(title)}</h2>{account && <small className="mist-muted">{account.displayName}</small>}<span className="mist-spacer" /><Button size="sm" variant="quiet" disabled={isUploading || savingDraft} onClick={requestCloseCompose}>{uiText("关闭")}</Button></header>
    <div className="mist-mail-composer-body">
    <fieldset className="mist-form-lock" disabled={locked || savingDraft || isUploading}><div className="mist-mail-cform">
      <div className="mist-mail-crow"><span className="mist-mail-clabel">{uiText("发件人")}</span><Select aria-label={uiText("发件人")} disabled={locked || savingDraft || isUploading} value={`${v.accountId}\n${v.from}`} onChange={event => { const [accountId, from] = event.target.value.split('\n'); setV(prev => ({ ...prev, accountId, from })); }} options={senders} /></div>
      <div className="mist-mail-crow" title={uiText("多个地址用逗号、分号或空格分隔；可从已有联系人中选择")}><span className="mist-mail-clabel">{uiText("收件人")}</span><TextInput aria-label={uiText("收件人")} disabled={locked || savingDraft || isUploading} list="mist-mail-contacts" value={v.to} onChange={event => set('to', event.target.value)} placeholder="name@example.com" />{!showCc && <TextLink disabled={locked || savingDraft || isUploading} data-ai-guide="email-compose.toggle-cc" data-ai-guide-label={uiText("抄送 / 密送")} onClick={() => setShowCc(true)}>{uiText("抄送 / 密送")}</TextLink>}</div>
      {showCc && <>
        <div className="mist-mail-crow"><span className="mist-mail-clabel">{uiText("抄送")}</span><TextInput aria-label={uiText("抄送")} disabled={locked || savingDraft || isUploading} list="mist-mail-contacts" value={v.cc} onChange={event => set('cc', event.target.value)} /></div>
        <div className="mist-mail-crow"><span className="mist-mail-clabel">{uiText("密送")}</span><TextInput aria-label={uiText("密送")} disabled={locked || savingDraft || isUploading} value={v.bcc} onChange={event => set('bcc', event.target.value)} /></div>
      </>}
      <div className="mist-mail-crow"><span className="mist-mail-clabel">{uiText("主题")}</span><TextInput aria-label={uiText("主题")} disabled={locked || savingDraft || isUploading} value={v.subject} onChange={event => set('subject', event.target.value)} /></div>
      <div className="mist-mail-cbody"><TextArea aria-label={uiText("正文")} disabled={locked || savingDraft || isUploading} rows={14} value={v.body} onChange={event => set('body', event.target.value)} /></div>
    </div></fieldset>
    <datalist id="mist-mail-contacts">{contacts.map(c => <option key={c.email} value={c.email}>{c.label}</option>)}</datalist>
    {v.fileIds.length > 0 && <div className="mist-mail-cchips" aria-label={uiText("已添加的附件")}>{state.files.filter(file => v.fileIds.includes(file.id)).map((file, idx) => { const displayName = safeFileName(file.name); return <span key={file.id} className="mist-mail-cchip"><Paperclip size={13} aria-hidden="true" /><span>{displayName}</span><button type="button" disabled={locked || savingDraft || isUploading} data-ai-guide={`email-compose.remove-file.${idx}`} data-ai-guide-label={ui`移除附件 ${displayName}`} aria-label={ui`移除附件 ${displayName}`} onClick={() => toggleFile(file.id, false)}><X size={13} /></button></span>; })}</div>}
    {picking && <div className="mist-mail-cpicker mist-mail-cfiles">
      <div className="mist-row"><span className="mist-eyebrow">{uiText("从公司文件添加附件")}{v.fileIds.length ? <> {ui`· 已选 ${v.fileIds.length}`}</> : ''}</span><span className="mist-spacer" /><TextLink onClick={() => setPicking(false)}>{uiText("完成")}</TextLink></div>
      <SearchField value={fileQuery} onChange={setFileQuery} placeholder={uiText('搜索文件名')} />
      {files.length ? <div className="mist-col mist-mail-files">{files.map(file => <Checkbox key={file.id} disabled={locked || savingDraft || isUploading} checked={v.fileIds.includes(file.id)} onChange={on => toggleFile(file.id, on)} label={<span>{safeFileName(file.name)}</span>} />)}</div> : <span className="mist-note">{uiText("公司还没有文件；请先在业务对象中上传。")}</span>}
      {filesTruncated && <span className="mist-note">{locale === 'en-US' ? `Showing first 60 / ${matchedFiles.length}` : `仅显示前 60 / ${matchedFiles.length}`}</span>}
    </div>}
    {v.links.length > 0 && <div className="mist-col" style={{ gap: 6, marginTop: 16 }}>
      <span className="mist-eyebrow">{uiText("关联业务（随原邮件）")}</span>
      {v.links.map(row => <span key={linkKey(row)} className="mist-sub">{uiText(EMAIL_LINK_LABEL[row.kind])} · {emailLinkTarget(state, row, { canReadCustomers: canReadCustContacts, canReadSuppliers: canReadSupContacts })?.label || uiText('对象已不可用')}</span>)}
    </div>}
    </div>
    <footer className="mist-mail-composer-foot">
      <div className="mist-mail-cbar"><Button variant="primary" icon={Send} disabled={locked || isUploading || savingDraft || !!blocked} title={uiText(isUploading ? '附件上传中，请稍候' : blocked || undefined)} onClick={() => { if (!uploadingRef.current && !saveDraftLockRef.current) void onSend(v, requestKey); }}>{uiText("发送")}</Button><Button icon={PenLine} loading={savingDraft} disabled={locked || isUploading || savingDraft || !account || crossMailboxDraft} title={uiText(isUploading ? '附件上传中，请稍候' : crossMailboxDraft ? '已切换发件邮箱，可直接发送或切回原邮箱保存草稿' : undefined)} onClick={() => { if (!crossMailboxDraft) void handleSaveDraft(); }}>{uiText("保存草稿")}</Button>
        <Button variant="quiet" icon={Paperclip} aria-expanded={picking} onClick={() => setPicking(open => !open)}>{v.fileIds.length ? ui`附件 ${v.fileIds.length}` : uiText('公司文件')}</Button>
        <Button variant="quiet" icon={Upload} disabled={locked || isUploading || savingDraft} onClick={() => uploadRef.current?.click()}>{uiText('上传附件')}</Button><input ref={uploadRef} type="file" multiple hidden aria-label={uiText('上传附件')} onChange={event => void upload(event.target.files)} />
        <Select aria-label={uiText("模板")} disabled={locked || savingDraft || isUploading} title={uiText("【】处替换为实际内容；签名取自邮箱账号设置")} value={v.template} onChange={event => applyTemplate(event.target.value)} placeholder={uiText("不使用模板")} options={templates.map(t => ({ value: t.value, label: t.label, ...(t.custom ? { preserveLabel: true as const } : {}) }))} />
        <span className="mist-spacer" /><Button variant="quiet" disabled={isUploading || savingDraft} onClick={requestCloseCompose}>{uiText("取消")}</Button></div>
      {uploading && uploading !== '…' && <span className="mist-note mist-tone-bad">{uiText(uploading)}</span>}
      <span className="mist-note">{blocked ? ui`发送：${uiText(blocked)}` : uiText('发送后由发件服务器投递；结果不确定时会留在待发送，不会自动重发。')}</span>
    </footer>
    {unsaved.dialog}
  </section>;
}

const PORT_ROW: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'minmax(64px, 96px) minmax(0, 1fr)', gap: 8, minWidth: 0 };
type MailProviderId = 'aliyun' | 'gmail' | 'tencent' | 'netease' | 'outlook' | 'custom';
type MailProviderPreset = { id: MailProviderId; label: string; passwordHint: string; domains: string[]; transport: Omit<AccountForm['transport'], 'username'> };
const MAIL_PROVIDERS: MailProviderPreset[] = [
  { id: 'aliyun', label: '阿里企业邮', passwordHint: '使用邮箱密码或客户端授权码', domains: ['aliyun.com', 'alibaba-inc.com'], transport: { imapHost: 'imap.qiye.aliyun.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.qiye.aliyun.com', smtpPort: 465, smtpSecure: true } },
  { id: 'gmail', label: 'Gmail', passwordHint: '需使用 Google 16 位应用专用密码', domains: ['gmail.com', 'googlemail.com'], transport: { imapHost: 'imap.gmail.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.gmail.com', smtpPort: 465, smtpSecure: true } },
  { id: 'tencent', label: '腾讯企业邮', passwordHint: '使用企业邮客户端专用密码', domains: ['exmail.qq.com'], transport: { imapHost: 'imap.exmail.qq.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.exmail.qq.com', smtpPort: 465, smtpSecure: true } },
  { id: 'netease', label: '网易企业邮', passwordHint: '使用客户端授权密码', domains: ['ym.163.com'], transport: { imapHost: 'imap.ym.163.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.ym.163.com', smtpPort: 465, smtpSecure: true } },
  { id: 'outlook', label: 'Outlook / 365', passwordHint: '使用账号密码或应用密码', domains: ['outlook.com', 'hotmail.com', 'live.com', 'office365.com'], transport: { imapHost: 'outlook.office365.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.office365.com', smtpPort: 587, smtpSecure: false } },
  { id: 'custom', label: '其他邮箱', passwordHint: '保存时先真实登录验证，不会回显', domains: [], transport: { imapHost: '', imapPort: 993, imapSecure: true, smtpHost: '', smtpPort: 587, smtpSecure: false } },
];
const detectProviderByAddress = (address: string): MailProviderId | null => {
  const domain = address.trim().toLowerCase().split('@')[1] || '';
  if (!domain) return null;
  const hit = MAIL_PROVIDERS.find(p => p.domains.includes(domain));
  return hit ? hit.id : null;
};
const detectProviderByTransport = (transport?: EmailAccountInput['transport']): MailProviderId => {
  const host = (transport?.imapHost || '').trim().toLowerCase();
  if (!host) return 'custom';
  const hit = MAIL_PROVIDERS.find(p => p.id !== 'custom' && p.transport.imapHost === host);
  return hit ? hit.id : 'custom';
};
const EMAIL_ADDR_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const parsePort = (raw: string | number): number | null => {
  const value = String(raw ?? '').trim();
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
};
type AccountForm = EmailAccountInput & { password: string; aliasText: string; imapPortText: string; smtpPortText: string };
const blankAccount = (): AccountForm => ({ address: '', displayName: '', kind: 'personal', memberIds: [], aliases: [], aliasText: '', signature: '', password: '', imapPortText: '993', smtpPortText: '587', transport: { imapHost: '', imapPort: 993, imapSecure: true, smtpHost: '', smtpPort: 587, smtpSecure: false, username: '' } });
const accountForm = (a: EmailAccount): AccountForm => {
  const transport = a.transport || blankAccount().transport;
  return { address: a.address, displayName: a.displayName, kind: a.kind, ...(a.ownerId ? { ownerId: a.ownerId } : {}), memberIds: a.memberIds || [], aliases: a.aliases, aliasText: a.aliases.join(', '), signature: a.signature, password: '', imapPortText: String(transport.imapPort), smtpPortText: String(transport.smtpPort), transport };
};

/** 邮箱账号：本人接入个人邮箱、有权限者接入共享邮箱并选择成员；密码只提交给服务端校验并加密保存，不回显、不进入公司数据。 */
function AccountsDrawer({ state, me, wsId, revision, getLiveRevision, can, canAdmin, canManageTemplates = canAdmin, inFlight, locked, hasPending = false, run, mail, onClose }: { state: MistState; me: string; wsId: string; revision?: number; getLiveRevision?: () => number | undefined; can: boolean; canAdmin: boolean; canManageTemplates?: boolean; inFlight: boolean; locked: boolean; hasPending?: boolean; run: WorkspaceRun; mail: Mail; onClose: () => void }) {
  const locale = useInterfaceLanguage();
  const toast = useToast(), [editing, setEditing] = React.useState<{ id?: string; form: AccountForm; openedRevision?: number | null } | null>(null), [problem, setProblem] = React.useState(''), [binding, setBinding] = React.useState<{ id: string; password: string } | null>(null);
  const [provider, setProvider] = React.useState<MailProviderId>('custom'), [showAdvanced, setShowAdvanced] = React.useState(false), [nameTouched, setNameTouched] = React.useState(false);
  const [confirming, setConfirming] = React.useState<{ kind: 'disconnect' | 'remove'; id: string; name: string; openedRevision?: number } | null>(null), [removeReason, setRemoveReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [templateSaving, setTemplateSaving] = React.useState(false);
  const busyRef = React.useRef<symbol | null>(null);
  const templateSavingRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  const epochRef = React.useRef(0);
  const prevScopeRef = React.useRef({ me, wsId });
  const templateGuardRef = React.useRef<{ guard: (proceed: () => void) => void; release: () => void; restore: () => void } | null>(null);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      epochRef.current += 1;
      busyRef.current = null;
      templateSavingRef.current = false;
    };
  }, []);
  React.useEffect(() => {
    const prev = prevScopeRef.current;
    prevScopeRef.current = { me, wsId };
    if (prev.me !== me || prev.wsId !== wsId) {
      epochRef.current += 1;
      busyRef.current = null;
      templateSavingRef.current = false;
      initialFormRef.current = null;
      setBusy(false);
      setTemplateSaving(false);
      setProblem('');
      setEditing(null);
      setBinding(null);
      setConfirming(null);
      setRemoveReason('');
    }
  }, [me, wsId]);
  const inFlightNow = inFlight || busy || templateSaving;
  const savingNow = locked || busy || templateSaving;
  const initialFormRef = React.useRef<string | null>(null);
  const editingSnapshot = React.useMemo(() => (editing ? stableJson(editing.form) : null), [editing]);
  const editingDirty = can && !hasPending && !!editing && initialFormRef.current !== null && editingSnapshot !== initialFormRef.current;
  const unsaved = useUnsavedGuard({ dirty: editingDirty });
  React.useEffect(() => {
    if (!can && !inFlightNow && !busyRef.current) {
      initialFormRef.current = null;
      unsaved.release();
      setEditing(null);
      setBinding(null);
      setConfirming(null);
      setRemoveReason('');
    }
  }, [can, inFlightNow, unsaved.release]);
  const receiving=useMailReceiving(state.email.accounts);
  const allMembers = ((state as MistState & { members?: Array<{ userId: string; name: string }> }).members || []);
  const activeOwnerId = editing?.form.ownerId || me;
  const members = allMembers.filter(row => row.userId !== activeOwnerId);
  const attemptConflictRef = React.useRef(false);
  const attempt = async (work: (isAlive: () => boolean) => Promise<unknown>, done: string) => {
    if (busyRef.current) return false;
    const token = Symbol('attempt');
    const epoch = epochRef.current;
    const isAlive = () => mountedRef.current && epochRef.current === epoch;
    busyRef.current = token;
    attemptConflictRef.current = false;
    setBusy(true);
    setProblem('');
    try {
      await work(isAlive);
      if (!isAlive()) return false;
      toast(done);
      return true;
    } catch (failure) {
      if (isAlive()) {
        attemptConflictRef.current = isRevisionConflictError(failure);
        setProblem(problemText(failure, '操作未完成，请重试'));
      }
      return false;
    } finally {
      if (busyRef.current === token) {
        busyRef.current = null;
        if (isAlive()) setBusy(false);
      }
    }
  };
  const guardAll = (proceed: () => void) => {
    if (busyRef.current || templateSavingRef.current) return;
    const next = () => {
      if (templateGuardRef.current) templateGuardRef.current.guard(proceed);
      else proceed();
    };
    unsaved.guard(next);
  };
  const closeConfirm = () => { if (inFlightNow || busyRef.current) return; setConfirming(null); setRemoveReason(''); };
  const requestCloseDrawer = () => { if (inFlightNow || busyRef.current || templateSavingRef.current) return; guardAll(onClose); };
  const requestCancelEdit = () => { if (inFlightNow || busyRef.current) return; unsaved.guard(() => { initialFormRef.current = null; setEditing(null); }); };
  const chooseProvider = (id: MailProviderId) => {
    const preset = MAIL_PROVIDERS.find(p => p.id === id)!;
    setProvider(id);
    setShowAdvanced(id === 'custom');
    setEditing(prev => {
      if (!prev) return prev;
      const wasPreset = MAIL_PROVIDERS.some(p => p.id !== 'custom' && p.transport.imapHost === prev.form.transport.imapHost);
      const usePrev = id === 'custom' && !wasPreset;
      return {
        ...prev,
        form: {
          ...prev.form,
          imapPortText: usePrev ? prev.form.imapPortText : String(preset.transport.imapPort),
          smtpPortText: usePrev ? prev.form.smtpPortText : String(preset.transport.smtpPort),
          transport: usePrev
            ? { ...prev.form.transport }
            : { ...preset.transport, username: prev.form.transport.username },
        },
      };
    });
  };
  const onAddressChange = (value: string) => {
    const detected = detectProviderByAddress(value);
    const localPart = value.trim().split('@')[0] || '';
    if (detected) {
      const preset = MAIL_PROVIDERS.find(p => p.id === detected)!;
      setProvider(detected);
      setShowAdvanced(false);
      setEditing(prev => prev ? {
        ...prev,
        form: {
          ...prev.form,
          address: value,
          displayName: nameTouched ? prev.form.displayName : (localPart || prev.form.displayName),
          imapPortText: String(preset.transport.imapPort),
          smtpPortText: String(preset.transport.smtpPort),
          transport: { ...preset.transport, username: prev.form.transport.username },
        },
      } : prev);
      return;
    }
    setEditing(prev => prev ? {
      ...prev,
      form: {
        ...prev.form,
        address: value,
        displayName: nameTouched ? prev.form.displayName : (localPart || prev.form.displayName),
      },
    } : prev);
  };
  const readLiveRev = () => {
    const g = validRevision(getLiveRevision?.()), p = validRevision(revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const openNew = () => {
    guardAll(() => {
      setProblem('');
      setProvider('aliyun');
      setShowAdvanced(false);
      setNameTouched(false);
      const aliyun = MAIL_PROVIDERS[0];
      const form: AccountForm = {
        ...blankAccount(),
        imapPortText: String(aliyun.transport.imapPort),
        smtpPortText: String(aliyun.transport.smtpPort),
        transport: { ...aliyun.transport, username: '' },
      };
      initialFormRef.current = stableJson(form);
      setEditing({ form, openedRevision: readLiveRev() });
    });
  };
  const openEdit = (a: EmailAccount) => {
    guardAll(() => {
      setProblem('');
      const p = detectProviderByTransport(a.transport);
      setProvider(p);
      setShowAdvanced(p === 'custom');
      setNameTouched(true);
      const form = accountForm(a);
      initialFormRef.current = stableJson(form);
      setEditing({ id: a.id, form, openedRevision: readLiveRev() });
    });
  };
  React.useEffect(() => {
    if (inFlightNow || busyRef.current) return;
    if (!can) {
      unsaved.release();
      initialFormRef.current = null;
      setEditing(null);
      setBinding(null);
      setConfirming(null);
      setRemoveReason('');
      return;
    }
    if (!canAdmin && editing?.form.kind === 'shared') {
      if (editing.id) {
        unsaved.release();
        initialFormRef.current = null;
        setEditing(null);
        setProblem('邮件账户管理权限已撤销，已退出共享邮箱编辑');
      } else {
        setEditing(prev => prev && prev.form.kind === 'shared' ? { ...prev, form: { ...prev.form, kind: 'personal', memberIds: [] } } : prev);
      }
    }
  }, [can, canAdmin, inFlightNow, editing?.id, editing?.form.kind, unsaved.release]);
  const save = async () => {
    if (!can || !editing || busyRef.current || locked) return;
    if (editing.form.kind === 'shared' && !canAdmin) { setProblem('接入或修改共享邮箱需要邮件账户管理权限'); return; }
    const { password, aliasText, ownerId, imapPortText, smtpPortText, ...input } = editing.form;
    const trimmedAddress = input.address.trim();
    if (!EMAIL_ADDR_RE.test(trimmedAddress)) { setProblem('邮箱地址格式无效'); return; }
    const imapPort = parsePort(imapPortText);
    const smtpPort = parsePort(smtpPortText);
    if (imapPort === null) { setProblem('收信端口无效（1–65535）'); return; }
    if (smtpPort === null) { setProblem('发信端口无效（1–65535）'); return; }
    const displayName = input.displayName.trim() || trimmedAddress.split('@')[0] || trimmedAddress;
    const transport = { ...input.transport, imapPort, smtpPort, username: input.transport.username.trim() || trimmedAddress };
    const payload = {
      ...input,
      displayName,
      aliases: aliasText.split(/[,，\s]+/).map(item => item.trim()).filter(Boolean),
      memberIds: input.kind === 'shared' ? input.memberIds.filter(mid => mid !== (ownerId || me)) : [],
      ...(editing.id && input.kind === 'shared' && canAdmin && ownerId ? { ownerId } : {}),
      transport,
    };
    let id = editing.id;
    const existing = editing.id ? state.email.accounts.find(a => a.id === editing.id) : undefined;
    const imapChanged = !!existing && (
      existing.address.toLowerCase() !== payload.address.trim().toLowerCase() ||
      existing.transport?.imapHost?.toLowerCase() !== transport.imapHost.trim().toLowerCase() ||
      existing.transport?.imapPort !== transport.imapPort ||
      existing.transport?.imapSecure !== transport.imapSecure ||
      existing.transport?.username?.toLowerCase() !== transport.username.toLowerCase()
    );
    const nextSourceGeneration = existing ? (existing.sourceGeneration || 1) + (imapChanged ? 1 : 0) : 1;
    const epoch = epochRef.current;
    const rev = editing.openedRevision === null ? undefined : validRevision(editing.openedRevision ?? readLiveRev());
    let saveCommitted = false;
    let ackRev: number | undefined;
    unsaved.release();
    const saved = await attempt(async isAlive => {
      const cmd = { type: 'email.account.save', payload: { ...(id ? { id } : {}), input: payload } } as MistCommand;
      const receipt = await (rev !== undefined ? run(cmd, { expectedRevision: rev }) : run(cmd));
      saveCommitted = true;
      ackRev = validRevision(receipt?.revision);
      id = String(receipt.result.id || id || '');
      if (!isAlive()) return;
      if (password) {
        await mail({ kind: 'bind', accountId: id, password });
        if (!isAlive()) return;
        // 先刷新自动收件状态并开启自动收件，再触发首次同步，避免新账号未入列表或与立即同步抢锁撞 MAIL_BUSY
        await receiving.ensureEnabled({ id, displayName, sourceGeneration: nextSourceGeneration }).catch(() => false);
        if (!isAlive()) return;
        void mail({ kind: 'sync', accountId: id }).catch(() => {});
      }
    }, password ? '邮箱已连接，正在同步邮件' : '邮箱设置已保存');
    if (!mountedRef.current || epochRef.current !== epoch) return;
    if (saved) { initialFormRef.current = null; setEditing(null); }
    else {
      unsaved.restore();
      if (saveCommitted) {
        setEditing(prev => prev ? { ...prev, ...(id ? { id } : {}), openedRevision: ackRev !== undefined ? ackRev : null } : prev);
      } else {
        const refreshed = attemptConflictRef.current ? readLiveRev() : undefined;
        if (refreshed !== undefined || (id && !editing.id)) {
          setEditing(prev => prev ? { ...prev, ...(id && !editing.id ? { id } : {}), ...(refreshed !== undefined ? { openedRevision: refreshed } : {}) } : prev);
        }
      }
    }
  };
  const set = <K extends keyof AccountForm>(key: K, value: AccountForm[K]) => setEditing(prev => prev ? { ...prev, form: { ...prev.form, [key]: value } } : prev);
  const setT = <K extends keyof AccountForm['transport']>(key: K, value: AccountForm['transport'][K]) => setEditing(prev => prev ? { ...prev, form: { ...prev.form, transport: { ...prev.form.transport, [key]: value } } } : prev);
  const f = editing?.form;
  const activePreset = MAIL_PROVIDERS.find(p => p.id === provider) || MAIL_PROVIDERS[MAIL_PROVIDERS.length - 1];
  const resolvedName = (f?.displayName || '').trim() || (f?.address || '').trim().split('@')[0] || '';
  const validAddress = !!f && EMAIL_ADDR_RE.test(f.address.trim());
  const validImapPort = f ? parsePort(f.imapPortText) : null;
  const validSmtpPort = f ? parsePort(f.smtpPortText) : null;
  const addressError = f && f.address.trim() && !validAddress ? uiText('邮箱地址格式无效') : undefined;
  const imapPortError = f && validImapPort === null ? uiText('端口无效（1–65535）') : undefined;
  const smtpPortError = f && validSmtpPort === null ? uiText('端口无效（1–65535）') : undefined;
  const canSubmit = !!f && validAddress && !!resolvedName && !!f.transport.imapHost.trim() && !!f.transport.smtpHost.trim() && validImapPort !== null && validSmtpPort !== null && (!!editing?.id || !!f.password);
  return <Drawer open onClose={requestCloseDrawer} title={uiText(editing ? (editing.id ? '修改邮箱设置' : '接入邮箱') : '邮箱账号')} sub={uiText(editing ? undefined : '个人邮箱仅本人可见；共享邮箱对接入人与所选成员可见')} size="lg"
    footer={editing ? <div className="mist-row" style={{ width: '100%' }}><span className="mist-spacer" /><Button disabled={inFlightNow} onClick={requestCancelEdit}>{uiText("返回")}</Button><Button variant="primary" disabled={savingNow || !canSubmit} onClick={() => void save()}>{uiText(f!.password ? '保存并验证登录' : '保存设置')}</Button></div>
      : <div className="mist-row" style={{ width: '100%' }}><span className="mist-spacer" /><Button disabled={inFlightNow} onClick={requestCloseDrawer}>{uiText("关闭")}</Button>{can && <Button variant="primary" icon={Plus} disabled={savingNow} onClick={openNew}>{uiText("接入邮箱")}</Button>}</div>}>
    <MailReceivingNotice control={receiving}/>
    {problem && <Banner tone="bad" title={uiText("未完成")} preserveText>{uiText(problem)}</Banner>}
    {editing && f ? <FormGrid>
      <Field label={uiText("邮箱服务商")} full>
        <div className="mist-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {MAIL_PROVIDERS.map(item => (
            <Button key={item.id} size="sm" disabled={savingNow} variant={provider === item.id ? undefined : 'quiet'} aria-pressed={provider === item.id} onClick={() => chooseProvider(item.id)}>{uiText(item.label)}</Button>
          ))}
        </div>
      </Field>
      <Field label={uiText("邮箱地址")} required error={addressError} full={provider !== 'custom' && !showAdvanced}><TextInput aria-label={uiText("邮箱地址")} type="email" disabled={savingNow} value={f.address} onChange={event => onAddressChange(event.target.value)} placeholder="name@company.com" /></Field>
      <Field label={uiText(editing.id ? '密码 / 授权码（重新绑定时填写）' : '密码 / 授权码')} required={!editing.id} full={provider !== 'custom' && !showAdvanced} hint={uiText(activePreset.passwordHint)}><TextInput aria-label={uiText("密码或授权码")} type="password" disabled={savingNow} value={f.password} onChange={event => set('password', event.target.value)} autoComplete="new-password" /></Field>
      {provider !== 'custom' && (
        <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <small className="mist-muted">{ui`已自动匹配 ${uiText(activePreset.label)} 安全连接`}</small>
          <Button size="sm" variant="quiet" disabled={savingNow} onClick={() => setShowAdvanced(v => !v)}>{uiText(showAdvanced ? '收起更多设置' : '更多设置')}</Button>
        </div>
      )}
      {(provider === 'custom' || showAdvanced) && <>
        <Field label={uiText("显示名称")} required><TextInput aria-label={uiText("显示名称")} disabled={savingNow} value={f.displayName} onChange={event => { setNameTouched(true); set('displayName', event.target.value); }} /></Field>
        <Field label={uiText("类型")} required hint={uiText(canAdmin ? '共享邮箱对所选成员可见' : '接入共享邮箱需要邮件账户管理权限')}><Select aria-label={uiText("邮箱类型")} disabled={savingNow} value={f.kind} onChange={event => set('kind', event.target.value as AccountForm['kind'])} options={[{ value: 'personal', label: '个人邮箱' }, ...(canAdmin || f.kind === 'shared' ? [{ value: 'shared', label: '共享邮箱' }] : [])]} /></Field>
        <Field label={uiText("别名")} hint={uiText("可用作发件身份的其他地址，逗号分隔")}><TextInput aria-label={uiText("别名")} disabled={savingNow} value={f.aliasText} onChange={event => set('aliasText', event.target.value)} /></Field>
        {editing.id && f.kind === 'shared' && canAdmin && allMembers.length > 0 && <Field label={uiText("接入人")} full><Select aria-label={uiText("接入人")} disabled={savingNow} value={f.ownerId || me} onChange={event => { const nextOwner = event.target.value; setEditing(prev => prev ? { ...prev, form: { ...prev.form, ownerId: nextOwner, memberIds: prev.form.memberIds.filter(mid => mid !== nextOwner) } } : prev); }} options={[...(f.ownerId && !allMembers.some(m => m.userId === f.ownerId) ? [{ value: f.ownerId, label: state.email.accounts.find(a => a.id === editing.id)?.ownerName || f.ownerId, preserveLabel: true }] : []), ...allMembers.map(row => ({ value: row.userId, label: row.name, preserveLabel: true }))]} /></Field>}
        {f.kind === 'shared' && <Field label={uiText("共享成员")} full group hint={uiText("只能选择本公司已授权的账号")}>{members.length ? <div className="mist-col">{members.map(row => <Checkbox key={row.userId} disabled={savingNow} checked={f.memberIds.includes(row.userId)} onChange={on => set('memberIds', on ? [...f.memberIds, row.userId] : f.memberIds.filter(id => id !== row.userId))} label={row.name} preserveLabel />)}</div> : <span className="mist-note">{uiText("本公司还没有其他成员。")}</span>}</Field>}
        <Field label={uiText("收信服务器（IMAP）")} required><TextInput aria-label={uiText("IMAP 服务器")} disabled={savingNow} value={f.transport.imapHost} onChange={event => setT('imapHost', event.target.value)} placeholder="imap.company.com" /></Field>
        <Field label={uiText("IMAP 端口与加密")} group error={imapPortError}><span style={PORT_ROW}><TextInput aria-label={uiText("IMAP 端口")} type="number" min={1} max={65535} step={1} disabled={savingNow} value={f.imapPortText} onChange={event => { const raw = event.target.value; setEditing(prev => prev ? { ...prev, form: { ...prev.form, imapPortText: raw, transport: { ...prev.form.transport, imapPort: parsePort(raw) ?? 0 } } } : prev); }} /><Select aria-label={uiText("IMAP 加密")} disabled={savingNow} value={f.transport.imapSecure ? 'ssl' : 'starttls'} onChange={event => setT('imapSecure', event.target.value === 'ssl')} options={[{ value: 'ssl', label: 'SSL/TLS' }, { value: 'starttls', label: 'STARTTLS' }]} /></span></Field>
        <Field label={uiText("发信服务器（SMTP）")} required><TextInput aria-label={uiText("SMTP 服务器")} disabled={savingNow} value={f.transport.smtpHost} onChange={event => setT('smtpHost', event.target.value)} placeholder="smtp.company.com" /></Field>
        <Field label={uiText("SMTP 端口与加密")} group error={smtpPortError}><span style={PORT_ROW}><TextInput aria-label={uiText("SMTP 端口")} type="number" min={1} max={65535} step={1} disabled={savingNow} value={f.smtpPortText} onChange={event => { const raw = event.target.value; setEditing(prev => prev ? { ...prev, form: { ...prev.form, smtpPortText: raw, transport: { ...prev.form.transport, smtpPort: parsePort(raw) ?? 0 } } } : prev); }} /><Select aria-label={uiText("SMTP 加密")} disabled={savingNow} value={f.transport.smtpSecure ? 'ssl' : 'starttls'} onChange={event => setT('smtpSecure', event.target.value === 'ssl')} options={[{ value: 'starttls', label: 'STARTTLS' }, { value: 'ssl', label: 'SSL/TLS' }]} /></span></Field>
        <Field label={uiText("登录用户名")} hint={uiText("留空则使用邮箱地址")}><TextInput aria-label={uiText("登录用户名")} disabled={savingNow} value={f.transport.username} onChange={event => setT('username', event.target.value)} autoComplete="off" /></Field>
        <Field label={uiText("签名")} full><TextArea aria-label={uiText("签名")} rows={3} disabled={savingNow} value={f.signature} onChange={event => set('signature', event.target.value)} /></Field>
      </>}
    </FormGrid>
    : state.email.accounts.length ? <div className="mist-col" style={{ gap: 12 }}>{state.email.accounts.map(a => {
      const c = connectionLabel(a), isOwner = !a.example && !!me && a.ownerId === me, canManage = !a.example && !a.removed && (isOwner || (a.kind === 'shared' && canAdmin));
      return <Card key={a.id} className="mist-col" style={{ gap: 8 }} data-email-account={a.id}>
        <div className="mist-row" style={{ flexWrap: 'wrap' }}><b>{a.displayName}</b><small className="mist-muted">{a.address}</small><span className="mist-spacer" /><Pill>{uiText(a.kind === 'shared' ? '共享邮箱' : '个人邮箱')}</Pill><Pill tone={c.tone}>{uiText(c.label)}</Pill></div>
        {a.lastError && <span className="mist-note" data-tone="bad">{locale === 'en-US' ? `${uiText(a.lastError.message)} (${when(a.lastError.at)})` : `${uiText(a.lastError.message)}（${when(a.lastError.at)}）`}</span>}
        {(a.folders || []).filter(row => row.error).map(row => <span key={row.remote} className="mist-note">{locale === 'en-US' ? `${row.remote}: ${uiText(row.error)}` : `${row.remote}：${uiText(row.error)}`}</span>)}
        <small className="mist-muted">{a.example ? uiText('演示公司合成数据，不连接服务器') : <>{ui`接入人 ${a.ownerName}`}{a.kind === 'shared' ? <> {ui`· 成员 ${a.memberNames.join(locale === 'en-US' ? ', ' : '、') || uiText('无')}`}</> : null}{a.transport ? ` · ${a.transport.imapHost}:${a.transport.imapPort} / ${a.transport.smtpHost}:${a.transport.smtpPort}` : ''}</>}</small>
        {a.removed ? <span className="mist-note">{ui`已移除：${a.removed.reason}`}</span> : <MailReceivingControl account={a} control={receiving} locked={savingNow}/>}
        {canManage && can && (binding?.id === a.id
          ? <div className="mist-row" style={{ flexWrap: 'wrap' }}><TextInput aria-label={ui`${a.displayName} 密码或授权码`} type="password" autoComplete="new-password" disabled={savingNow} value={binding.password} onChange={event => setBinding({ id: a.id, password: event.target.value })} /><Button disabled={inFlightNow} onClick={() => setBinding(null)}>{uiText(locked && !inFlightNow ? '关闭' : '取消')}</Button><Button variant="primary" data-ai-sensitive="true" disabled={savingNow || !binding.password} onClick={() => { const epoch = epochRef.current; void attempt(() => mail({ kind: 'bind', accountId: a.id, password: binding.password }), '凭据验证通过，已绑定').then(ok => { if (ok && mountedRef.current && epochRef.current === epoch) { setBinding(null); void receiving.refresh(); } }); }}>{uiText("验证并绑定")}</Button></div>
          : <div className="mist-row" style={{ flexWrap: 'wrap' }}>
            <Button size="sm" icon={Settings2} disabled={savingNow||a.kind==='shared'&&!canAdmin} title={uiText(a.kind==='shared'&&!canAdmin?'需要邮件账户管理权限':undefined)} onClick={() => openEdit(a)}>{uiText("修改设置")}</Button>
            <Button size="sm" icon={KeyRound} disabled={savingNow || !a.transport} onClick={() => setBinding({ id: a.id, password: '' })}>{uiText(a.credentialSet ? '重新绑定凭据' : '绑定凭据')}</Button>
            {a.credentialSet && <Button size="sm" icon={Unlink} disabled={savingNow} onClick={() => { setProblem(''); setRemoveReason(''); setConfirming({ kind: 'disconnect', id: a.id, name: a.address, openedRevision: readLiveRev() }); }}>{uiText("断开")}</Button>}
            {!a.credentialSet && !a.example && <Button size="sm" variant="quiet" disabled={savingNow} onClick={() => { setProblem(''); setRemoveReason(''); setConfirming({ kind: 'remove', id: a.id, name: a.address, openedRevision: readLiveRev() }); }}>{uiText("移除邮箱")}</Button>}
          </div>)}
        {!canManage && !a.example && !a.removed && <span className="mist-note">{uiText("由 ")}{a.ownerName}{uiText(" 接入；只有接入人可以修改设置或凭据。")}</span>}
      </Card>; })}</div>
    : <EmptyState icon={Mail} title={uiText("还没有邮箱")} description={can ? undefined : uiText('你的账号没有邮件编辑权限，不能接入邮箱。')} compact />}
    {(canManageTemplates || templateSaving) && !editing && <TemplateManager state={state} revision={revision} getLiveRevision={getLiveRevision} canAdmin={canManageTemplates} locked={savingNow} hasPending={hasPending} run={run} guardRef={templateGuardRef} savingRef={templateSavingRef} onSavingChange={setTemplateSaving} />}
    <Dialog open={!!confirming} title={uiText(confirming?.kind === 'remove' ? '移除邮箱' : '断开邮箱')} onClose={closeConfirm} footer={<><Button disabled={inFlightNow} onClick={closeConfirm}>{uiText(locked && !inFlightNow ? '关闭' : '取消')}</Button><Button variant="danger" disabled={savingNow || confirming?.kind === 'remove' && !removeReason.trim()} onClick={() => { const c = confirming; if (!c || busyRef.current || locked) return; const epoch = epochRef.current; const reason = removeReason.trim(); const rev = validRevision(c.openedRevision ?? readLiveRev()); const work = () => c.kind === 'disconnect' ? mail({ kind: 'disconnect', accountId: c.id }) : (() => { const cmd: MistCommand = { type: 'email.account.remove', payload: { id: c.id, reason } }; return rev !== undefined ? run(cmd, { expectedRevision: rev }) : run(cmd); })(); void attempt(work, c.kind === 'disconnect' ? '已断开，凭据已删除' : '邮箱已移除').then(ok => { if (!mountedRef.current || epochRef.current !== epoch) return; if (ok) { setConfirming(null); setRemoveReason(''); } else if (c.kind === 'remove' && attemptConflictRef.current) { const refreshed = readLiveRev(); if (refreshed !== undefined) setConfirming(prev => (prev && prev.id === c.id ? { ...prev, openedRevision: refreshed } : prev)); } }); }}>{uiText(confirming?.kind === 'remove' ? '移除' : '断开')}</Button></>}>
      {problem && <Banner tone="bad" title={uiText("未完成")} preserveText>{uiText(problem)}</Banner>}
      {confirming?.kind === 'remove' ? <><p className="mist-sub">{ui`${confirming.name} 移除后不再收发，已有邮件保留。`}</p><Field label={uiText('移除原因')} required><TextInput aria-label={uiText('移除原因')} disabled={savingNow} value={removeReason} onChange={e => setRemoveReason(e.target.value)} /></Field></> : <p className="mist-sub">{ui`${confirming?.name || ''} 断开后立即停止同步与发信，需重新绑定凭据。`}</p>}
    </Dialog>
    {unsaved.dialog}
  </Drawer>;
}

/** Company mail templates (emails:admin). Placeholders: {客户} {订单号} {款号} {交期} {报价号} {出运号}. */
function TemplateManager({ state, revision, getLiveRevision, canAdmin = true, locked, hasPending = false, run, guardRef, savingRef, onSavingChange }: { state: MistState; revision?: number; getLiveRevision?: () => number | undefined; canAdmin?: boolean; locked: boolean; hasPending?: boolean; run: WorkspaceRun; guardRef?: React.MutableRefObject<{ guard: (proceed: () => void) => void; release: () => void; restore: () => void } | null>; savingRef?: React.MutableRefObject<boolean>; onSavingChange?: (saving: boolean) => void }) {
  const toast = useToast(), [edit, setEdit] = React.useState<{ id?: string; name: string; subject: string; body: string; openedRevision?: number } | null>(null), [problem, setProblem] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const saveLockRef = React.useRef<symbol | null>(null);
  const aliveRef = React.useRef(true);
  const initialEditRef = React.useRef<string | null>(null);
  const editSnapshot = React.useMemo(() => edit ? stableJson({ name: edit.name, subject: edit.subject, body: edit.body }) : null, [edit]);
  const dirty = canAdmin && !hasPending && !!edit && initialEditRef.current !== null && editSnapshot !== initialEditRef.current;
  const unsaved = useUnsavedGuard({ dirty });
  React.useEffect(() => {
    if (!canAdmin && !saveLockRef.current && !submitting) {
      initialEditRef.current = null;
      unsaved.release();
      setEdit(null);
    }
  }, [canAdmin, submitting, unsaved.release]);
  React.useLayoutEffect(() => {
    if (!guardRef) return;
    guardRef.current = { guard: unsaved.guard, release: unsaved.release, restore: unsaved.restore };
    return () => { guardRef.current = null; };
  }, [guardRef, unsaved.guard, unsaved.release, unsaved.restore]);
  React.useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      saveLockRef.current = null;
      if (savingRef) savingRef.current = false;
      onSavingChange?.(false);
    };
  }, [savingRef, onSavingChange]);
  const list = (state.email.templates || []).filter(t => !t.archived);
  const readLiveTemplateRev = () => {
    const g = validRevision(getLiveRevision?.());
    const p = validRevision(revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const openCreate = () => {
    const init = { name: '', subject: '', body: '' };
    initialEditRef.current = stableJson(init);
    setProblem('');
    setEdit({ ...init, openedRevision: readLiveTemplateRev() });
  };
  const openEdit = (t: NonNullable<MistState['email']['templates']>[number]) => {
    const init = { name: t.name, subject: t.subject, body: t.body };
    initialEditRef.current = stableJson(init);
    setProblem('');
    setEdit({ id: t.id, ...init, openedRevision: readLiveTemplateRev() });
  };
  const cancelEdit = () => { if (saveLockRef.current || submitting) return; unsaved.guard(() => { initialEditRef.current = null; setProblem(''); setEdit(null); }); };
  const save = async (archived = false) => {
    if (!edit || saveLockRef.current || locked || submitting) return;
    if (!canAdmin) { setProblem('当前账号无邮件模板管理权限'); return; }
    const token = Symbol('templateSave');
    const rev = validRevision(edit.openedRevision ?? readLiveTemplateRev());
    const cmd: MistCommand = { type: 'email.template.save', payload: { ...(edit.id ? { id: edit.id } : {}), name: edit.name, subject: edit.subject, body: edit.body, ...(archived ? { archived: true } : {}) } };
    saveLockRef.current = token;
    if (savingRef) savingRef.current = true;
    setSubmitting(true);
    onSavingChange?.(true);
    setProblem('');
    unsaved.release();
    try {
      await (rev !== undefined ? run(cmd, { expectedRevision: rev }) : run(cmd));
      if (!aliveRef.current) return;
      toast(archived ? '模板已停用' : '模板已保存');
      initialEditRef.current = null;
      setEdit(null);
    } catch (e) {
      if (aliveRef.current) {
        if (isRevisionConflictError(e)) {
          const refreshed = readLiveTemplateRev();
          if (refreshed !== undefined) setEdit(prev => (prev ? { ...prev, openedRevision: refreshed } : prev));
        }
        unsaved.restore();
        setProblem(problemText(e, '模板未保存'));
      }
    } finally {
      if (saveLockRef.current === token) {
        saveLockRef.current = null;
        if (savingRef) savingRef.current = false;
        if (aliveRef.current) {
          setSubmitting(false);
          onSavingChange?.(false);
        }
      }
    }
  };
  return <Card className="mist-col" style={{ gap: 8, marginTop: 12 }} data-mail-templates>
    <div className="mist-row"><b>{uiText('公司邮件模板')}</b><span className="mist-spacer" />{!edit && <Button size="sm" icon={Plus} disabled={locked} onClick={openCreate}>{uiText('新增模板')}</Button>}</div>
    {problem && <FailureNotice title={'未能保存'} detail={problem} />}
    {edit ? <FormGrid cols={1}>
      <fieldset className="mist-form-lock mist-col" disabled={locked || submitting}>
      <Field label={uiText('模板名称')} required><TextInput aria-label={uiText('模板名称')} disabled={locked || submitting} value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} /></Field>
      <Field label={uiText('主题')}><TextInput aria-label={uiText('模板主题')} disabled={locked || submitting} value={edit.subject} onChange={e => setEdit({ ...edit, subject: e.target.value })} /></Field>
      <Field label={uiText('正文')} required hint={uiText('{客户} {订单号} {款号} {交期} {报价号} {出运号}')}><TextArea aria-label={uiText('模板正文')} disabled={locked || submitting} rows={8} value={edit.body} onChange={e => setEdit({ ...edit, body: e.target.value })} /></Field>
      </fieldset>
      <div className="mist-row" data-wrap=""><Button disabled={submitting} onClick={cancelEdit}>{uiText('取消')}</Button>{edit.id && <Button variant="quiet" disabled={locked || submitting} onClick={() => void save(true)}>{uiText('停用')}</Button>}<span className="mist-spacer" /><Button variant="primary" disabled={locked || submitting || !edit.name.trim() || !edit.body.trim()} onClick={() => void save()}>{uiText('保存')}</Button></div>
    </FormGrid> : list.length ? list.map(t => <div key={t.id} className="mist-row" data-wrap=""><span>{t.name}</span><small className="mist-muted">{t.updatedBy}</small><span className="mist-spacer" /><Button size="sm" variant="quiet" disabled={locked} onClick={() => openEdit(t)}>{uiText('编辑')}</Button></div>) : <span className="mist-muted">{uiText('还没有公司模板。')}</span>}
    {unsaved.dialog}
  </Card>;
}
function FollowUpDialog({ message: m, me, members, failure, can = true, locked, hasPending = false, maskMailText, onClose, onSubmit }: { message: EmailMessage; me: string; members: Array<{ value: string; label: string; preserveLabel?: boolean }>; failure?: string; can?: boolean; locked: boolean; hasPending?: boolean; maskMailText?: (raw?: string) => string; onClose: () => void; onSubmit: (ownerId: string, due: string, note: string) => Promise<boolean> }) {
  const options = members.some(x => x.value === me) || !me ? members : [{ value: me, label: '我' }, ...members];
  const [owner, setOwner] = React.useState(me || options[0]?.value || ''), [due, setDue] = React.useState(todayIso()), [note, setNote] = React.useState('');
  const [localError, setLocalError] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const submittingRef = React.useRef<symbol | null>(null);
  const aliveRef = React.useRef(true);
  React.useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; submittingRef.current = null; }; }, []);
  const currentSnapshot = React.useMemo(() => stableJson({ owner, due, note }), [owner, due, note]);
  const initialSnapshotRef = React.useRef<string | null>(null);
  if (initialSnapshotRef.current === null) initialSnapshotRef.current = currentSnapshot;
  const unsaved = useUnsavedGuard({ dirty: can && !hasPending && currentSnapshot !== initialSnapshotRef.current });
  const requestClose = () => { if (submittingRef.current) return; unsaved.guard(onClose); };
  const handleSubmit = async () => {
    if (!can || submittingRef.current || locked || !owner.trim() || !due) return;
    if (!isCalendarDay(due.trim())) {
      setLocalError('截止日格式无效');
      return;
    }
    setLocalError('');
    const token = Symbol('followUpSubmit');
    submittingRef.current = token;
    setSubmitting(true);
    unsaved.release();
    try {
      const ok = await onSubmit(owner.trim(), due.trim(), note.trim());
      if (!ok && aliveRef.current) unsaved.restore();
    } catch (problem) {
      if (aliveRef.current) unsaved.restore();
      throw problem;
    } finally {
      if (submittingRef.current === token) {
        submittingRef.current = null;
        if (aliveRef.current) setSubmitting(false);
      }
    }
  };
  const safeSubject = maskMailText ? maskMailText(m.subject) : m.subject;
  return <><Dialog open onClose={requestClose} title={uiText("生成跟进")} description={ui`为「${safeSubject}」建立待办，同时写入日历。`} preserveDescription icon={CalendarPlus}
    footer={<><Button disabled={submitting} onClick={requestClose}>{uiText("取消")}</Button><Button variant="primary" disabled={!can || locked || submitting || !owner.trim() || !due} onClick={() => void handleSubmit()}>{uiText("生成跟进")}</Button></>}>
    {(localError || failure) && <Banner tone="bad" title={uiText('操作未完成')} preserveText>{uiText(localError || failure)}</Banner>}
    <fieldset className="mist-form-lock" disabled={!can || locked || submitting}><FormGrid cols={1}>
      <Field label={uiText("负责人")} required><Select aria-label={uiText("负责人")} disabled={!can || locked || submitting} value={owner} options={options} onChange={event => setOwner(event.target.value)} /></Field>
      <Field label={uiText("截止日")} required><TextInput aria-label={uiText("截止日")} disabled={!can || locked || submitting} type="date" value={due} onChange={event => setDue(event.target.value)} /></Field>
      <Field label={uiText("说明")}><TextArea aria-label={uiText("说明")} disabled={!can || locked || submitting} value={note} onChange={event => setNote(event.target.value)} placeholder={uiText("例如：确认三轮样寄出日期")} /></Field>
    </FormGrid></fieldset>
  </Dialog>{unsaved.dialog}</>;
}
function SendConfirmDialog({ pending, state, locked, sending, maskMailText, onCancel, onConfirm }: { pending: PendingSend; state: MistState; locked: boolean; sending: boolean; maskMailText?: (raw?: string) => string; onCancel: () => void; onConfirm: () => void }) {
  const locale = useInterfaceLanguage();
  const sep = locale === 'en-US' ? ', ' : '、';
  const maskText = (raw?: string) => (maskMailText ? maskMailText(raw) : (raw || ''));
  const v = pending.input, account = state.email.accounts.find(a => a.id === v.accountId);
  const files = v.fileIds.map(id => state.files.find(file => file.id === id)).filter((file): file is NonNullable<typeof file> => !!file);
  const groups = ([['收件人', v.to], ['抄送', v.cc], ['密送', v.bcc]] as const).map(([label, value]) => [label, parseAddresses(value)] as const).filter(([, list]) => list.length);
  const total = groups.reduce((sum, [, list]) => sum + list.length, 0), size = files.reduce((sum, file) => sum + (file.size === undefined ? 0 : file.size), 0);
  return <Dialog open onClose={() => { if (!sending) onCancel(); }} title={uiText("确认发送")} icon={Send} width={560} description={ui`「${maskText(v.subject) || uiText('（无主题）')}」将由发件服务器投递给 ${total} 位收件人。发出后无法撤回。`} preserveDescription
    footer={<><Button disabled={sending} onClick={onCancel}>{uiText("取消")}</Button><Button variant="primary" icon={Send} loading={sending} disabled={locked || sending} onClick={onConfirm}>{uiText("确认发送")}</Button></>}>
    <Facts items={[
      { label: '发件邮箱', value: account ? `${account.displayName} · ${account.address}` : uiText('邮箱不可用') },
      { label: '发件身份', value: v.from },
      ...groups.map(([label, list]) => ({ label: locale === 'en-US' ? `${uiText(label)} (${list.length})` : `${label}（${list.length}）`, value: list.map(addr => maskText(addr)).join(sep) })),
      { label: ui`附件（${files.length}）`, value: files.length ? (() => { const summary = files.map(file => locale === 'en-US' ? `${maskText(file.name)} (${sizeText(file.size || 0)})` : `${maskText(file.name)}（${sizeText(file.size || 0)}）`).join(sep); const totalText = sizeText(size); return locale === 'en-US' ? `${summary}, total ${totalText}` : `${summary}，共 ${totalText}`; })() : uiText('无附件') },
    ]} />
    <p className="mist-note" style={{ marginTop: 10 }}>{uiText("结果不确定时留待发送，不自动重发；取消不丢失草稿。")}</p>
  </Dialog>;
}
