import React from 'react';
import { ArrowRight, ChevronDown, FileText, PanelLeftClose, PanelLeftOpen, Paperclip, PenLine, RefreshCw, SquarePen, Trash2 } from 'lucide-react';
import { isTaskAttachment, TASK_ATTACHMENT_BYTES, TASK_ATTACHMENT_COUNT, TASK_ATTACHMENT_TOTAL_BYTES, type TaskAttachment } from '../../../../../server/src/shared/mistTaskAttachments';
import { quotationPendingLines } from '../../../../../server/src/shared/mistQuotationLineConversion';
import { AGENT_TASK_INTENT_KINDS, type AgentTaskView } from '../../../../../server/src/shared/mistAgentTasks';
import { interfaceLocale, ui, uiText, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { businessToday } from '../../runtime/businessClock';
import { shiftCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { resolveManualRole, type ManualRoleKey } from '../../runtime/manual';
import { useRouteDraft } from './useRouteDraft';
import { stableAssistantStorageScope, useAssistantConversation } from '../../runtime/assistantConversation';
import { isValidAssistantResult } from '../../runtime/assistantResponse';
import { bindSubmissionStorageScope, submissionDraftKey, submissionFingerprint } from '../../runtime/xiaozhuSubmissions';
import { ActionMenu, Banner, Button, Dialog, Drawer, EmptyState, FilePreview, IconButton, MistPage, Pill, Select, TextInput, Toolbar, useToast } from '../../../../../components/mist';
import { formatAssistantErrorMessage } from '../../../../../components/mist/ai';
import { getAuthHeaders } from '../../../../../services/authHeaders';
import { requestMistAuthRecheck } from '../../runtime/authRecheck';
import type { useMistWorkspace } from '../../runtime/workspace';
import { useNav } from '../../nav';
import { canOpenMistView } from '../../routeAccess';
import { ModuleEditorDialog, type ModuleEditorSpec } from './ModuleWorkbench';
import { XiaozhuTasks } from './XiaozhuTasks';
import { XiaozhuAutomations } from './XiaozhuAutomations';
import { DownloadOriginal, PreviewOriginal, XiaozhuResultMarkdown, XiaozhuThread, XiaozhuTurnShell, xiaozhuTaskStatusLabel } from './XiaozhuThread';
import { XiaozhuMoreHistory, TitleEditor, XiaozhuNav, XiaozhuProposalList, useAutomationRules } from './XiaozhuNav';
import { AgentProposalDialog, BatchProposalConfirmDialog, pendingProposalConfirmMatches } from '../AgentProposalDialog';
import type { AgentProposal } from '../../../../../server/src/shared/mistAgentProposals';
import { recordIndex } from '../../runtime/xiaozhuRecords';
import { XiaozhuComposer, XiaozhuEmpty, voiceInCall } from './XiaozhuShell';
import { COWORK_ACTIVE, conversationsOf, formatTaskQuestion, isCurrentTaskStatusQuestion, newConversationId, selectedTaskIntentRefs, splitRequest, SSE_IDLE_TIMEOUT_MS, TASK_INSTRUCTION_LIMIT, useConversationMeta, useXiaozhuCowork } from '../../runtime/xiaozhuCowork';
import { useOptionalSharedVoiceConversationId, useSharedPersonalAgentVoice } from '../../runtime/personalAgentVoice';
import { businessWhen } from './pageKit';
import { status as fulfillmentStatus } from './fulfillmentKit';
import { QC_STATE_LABEL } from './QcWorkbenchPage';
import { quotationStageLabel } from './QuotationsPage';
import { PLAN_STATE_LABEL } from './ShippingPlansPanel';
import { PlatformErrorNotice, platformField, platformLabel, platformMoney, platformOrderOptions, PlatformSourceOrder, platformStr, usePlatform } from './platformShared';
import { isRevisionConflictError } from './useRevisionLock';
import { isOrderWritableInScope } from './PricingPage';
import { collectHiddenTextTokens, isRiskSourceHidden, maskSupplierLocation, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

const ORDER_FINISHED_STATES = ['已出运', '履约完成', '已完成', '已取消', '已作废', '待收尾款', '内部交付完成', '已交接'];
const TASK_INTENT_KIND_SET = new Set<string>(AGENT_TASK_INTENT_KINDS);
const FLOATING_DRAWER_CARRYOVER_HEADER = '【此前悬浮对话】\n';
const FLOATING_DRAWER_CARRYOVER_MARK = '\n【本次继续要求】\n';

function composeFloatingDrawerCarryover(
  text: string,
  drawerMessages: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>,
  isFirstTask: boolean,
): string {
  const trimmed = text.trim();
  if (!isFirstTask || !drawerMessages.length || !trimmed) return trimmed;
  const recent = drawerMessages
    .filter(m => typeof m.content === 'string' && m.content.trim().length > 0)
    .slice(-6);
  if (!recent.length) return trimmed;
  const overhead = FLOATING_DRAWER_CARRYOVER_HEADER.length + FLOATING_DRAWER_CARRYOVER_MARK.length + trimmed.length;
  let remaining = TASK_INSTRUCTION_LIMIT - overhead;
  if (remaining < 16) return trimmed;
  const lines: string[] = [];
  for (const msg of [...recent].reverse()) {
    const prefix = msg.role === 'user' ? '我：' : '小竹：';
    const room = remaining - (lines.length ? 1 : 0);
    if (room <= prefix.length + 4) break;
    const bodyLimit = Math.min(260, room - prefix.length);
    const raw = msg.content.replace(/\s+/g, ' ').trim();
    const snippet = raw.length > bodyLimit ? raw.slice(0, bodyLimit - 1) + '…' : raw;
    const entry = `${prefix}${snippet}`;
    lines.unshift(entry);
    remaining = room - entry.length;
  }
  return lines.length
    ? `${FLOATING_DRAWER_CARRYOVER_HEADER}${lines.join('\n')}${FLOATING_DRAWER_CARRYOVER_MARK}${trimmed}`
    : trimmed;
}

const EXTRA_SOURCE_KIND_LABELS: Record<string, string> = {
  payableBills: '应付账单',
  paymentRequests: '付款申请',
  payableSettlements: '供应商结算',
  paymentPlans: '付款计划',
  payments: '付款凭证',
  receipts: '银行到账',
  customs: '报关单',
  exportRebate: '出口退税',
  claims: '售后索赔',
  samples: '样品申请',
  emails: '邮件',
  calendar: '日程',
};

export function partitionTaskIntentSources<T extends { id: string; label: string }>(selected: ReadonlyArray<T>): {
  intentSources: T[];
  extraContextSources: T[];
} {
  const intentSources: T[] = [];
  const extraContextSources: T[] = [];
  for (const source of selected) {
    const at = source.id.indexOf(':');
    if (at > 0 && TASK_INTENT_KIND_SET.has(source.id.slice(0, at))) {
      intentSources.push(source);
    } else {
      extraContextSources.push(source);
    }
  }
  return { intentSources, extraContextSources };
}

export function appendExtraSourceContext(
  text: string,
  extraSources: ReadonlyArray<{ id: string; label: string }>,
): string {
  const trimmed = text.trim();
  if (!trimmed || !extraSources.length) return trimmed;
  const seen = new Set<string>();
  const entries: string[] = [];
  for (const source of extraSources) {
    if (!source?.id || seen.has(source.id)) continue;
    seen.add(source.id);
    const at = source.id.indexOf(':');
    const kind = at > 0 ? source.id.slice(0, at) : '';
    const kindLabel = EXTRA_SOURCE_KIND_LABELS[kind] || kind || '业务记录';
    const rawLabel = source.label.replace(/[\r\n\t\x00-\x1F\x7F]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    const label = rawLabel || (at > 0 ? source.id.slice(at + 1) : source.id);
    entries.push(`[${kindLabel}] ${label}`);
  }
  if (!entries.length) return trimmed;
  const block = `\n【关联参考记录】\n${entries.join('\n')}`;
  if (trimmed.length + block.length <= TASK_INSTRUCTION_LIMIT) {
    return `${trimmed}${block}`;
  }
  const compact = `\n【关联参考记录】${entries.join('；')}`;
  if (trimmed.length + compact.length <= TASK_INSTRUCTION_LIMIT) {
    return `${trimmed}${compact}`;
  }
  const prefix = '\n【关联参考记录】';
  const avail = TASK_INSTRUCTION_LIMIT - trimmed.length - prefix.length;
  return avail > 8 ? `${trimmed}${prefix}${entries.join('；').slice(0, avail - 1)}…` : trimmed;
}

function filterTaskIntentSources(selected: ReadonlyArray<{ id: string; label: string }>) {
  return partitionTaskIntentSources(selected).intentSources;
}

const ROLE_XIAOZHU_PROMPTS: Record<ManualRoleKey, string[]> = {
  sales: ['哪些订单交期临近，需要优先跟进？', '帮我核算一款面料的工艺成本与建议报价', '列出待审批和待供应商确认的采购合同', '起草一段给客户的出运进度说明'],
  sales_manager: ['梳理本组待我审批的报价、订单和采购合同', '汇总本组当前高风险预警与客户冻结情况', '哪些本组订单已过交期，逐张说明原因和下一步？', '帮我整理本周团队业务进展与催办清单'],
  qc: ['列出当前待检或不合格待处置的 QC 任务', '汇总近期产前样评审和大货尾检阻塞项', '哪些生产单处于异常暂停需要复检跟进？', '帮我整理本周工厂验货排程与巡检重点'],
  logistics: ['列出本周待协同排期的出运计划和在途出运单', '哪些报关单还在草稿或待补充商品归类？', '核对即将离港出运单的装箱与单证齐套情况', '汇总待接手和被退回的出运任务'],
  finance: ['列出未收款发票，按逾期和金额从高到低', '核对未匹配的银行到账，给出核销建议', '汇总待审批的付款申请和即将到期应付账单', '梳理本月已核销收款与待办出口退税单据'],
  admin: ['汇总全公司当前高风险预警与阻塞订单', '按岗位梳理待审批事项和超期未办任务', '盘点本月订单成交、出运和回款整体进展', '检查公司审批流、基础抬头与期初配置缺口'],
};

export function xiaozhuSuggestions(state: ReturnType<typeof useMistWorkspace>['state'], role?: ManualRoleKey | null): string[] {
  const roleDefaults = role ? ROLE_XIAOZHU_PROMPTS[role] : XIAOZHU_PROMPTS;
  if (!state) return roleDefaults;
  const today = businessToday(), soon = shiftCalendarDay(today, 3);
  const due = state.orders.filter(o => o.due && o.due.slice(0, 10) <= soon && !ORDER_FINISHED_STATES.includes(o.state)).length;
  const over = state.orders.filter(o => o.due && o.due.slice(0, 10) < today && !ORDER_FINISHED_STATES.includes(o.state)).length;
  const unmatched = state.receipts.filter(r => r.state === 'unmatched').length;
  const pendingConfirmInvoices = (state.invoices ?? []).filter(inv => !inv.voidedAt && inv.financeStatus === 'pending').length;
  const unread = (state.email?.messages ?? []).filter(m => m.folder === 'inbox' && !m.read).length;
  const openQc = (state.fulfillment?.qcTasks ?? []).filter(t => t.state === 'pending' || t.state === 'blocked').length;
  const pendingAcceptShipments = (state.fulfillment?.shipments ?? []).filter(s => s.state === 'preparing' && Boolean(s.handoff) && !s.accepted && !s.returned).length;
  const activePlans = (state.fulfillment?.shippingPlans ?? []).filter(p => p.state === 'planned').length;
  const openPurchases = (state.fulfillment?.purchases ?? []).filter(p => p.state === 'draft' || p.state === 'pending' || (p.state === 'approved' && p.received < p.quantity)).length;
  const acceptedUnconvertedQuotes = (state.market?.quotations ?? []).filter(q => {
    if (q.status !== 'Accepted') return false;
    return Array.isArray(q.lines) && q.lines.length > 0 ? quotationPendingLines(q).length > 0 : !q.convertedOrderId;
  }).length;
  const openRisks = (state.platform?.risks ?? []).filter(r => r.state !== 'Resolved').length;

  const dynamic: string[] = [];
  if (role === 'finance') {
    if (pendingConfirmInvoices) dynamic.push(ui`核对 ${pendingConfirmInvoices} 张待财务确认的商业发票`);
    if (unmatched) dynamic.push(ui`核对 ${unmatched} 笔未匹配的到账，给出匹配建议`);
  } else if (role === 'qc') {
    if (openQc) dynamic.push(ui`当前有 ${openQc} 项质检待处理，列出优先顺序`);
  } else if (role === 'logistics') {
    if (pendingAcceptShipments) dynamic.push(ui`接手 ${pendingAcceptShipments} 票待物流确认的出运单并核对单证`);
    if (activePlans) dynamic.push(ui`梳理 ${activePlans} 份待排期协调的出运计划`);
  } else if (role === 'sales_manager') {
    if (openRisks) dynamic.push(ui`汇总 ${openRisks} 项未关闭风险预警并给出督办建议`);
    if (over) dynamic.push(ui`有 ${over} 张订单已过交期，逐张说明原因和下一步`);
  } else if (role === 'admin') {
    if (openRisks) dynamic.push(ui`汇总 ${openRisks} 项未关闭风险预警并给出督办建议`);
    if (over) dynamic.push(ui`有 ${over} 张订单已过交期，逐张说明原因和下一步`);
  } else {
    if (over) dynamic.push(ui`有 ${over} 张订单已过交期，逐张说明原因和下一步`);
    else if (due) dynamic.push(ui`${due} 张订单交期临近，按风险排序`);
    if (acceptedUnconvertedQuotes && role === 'sales') dynamic.push(ui`跟进 ${acceptedUnconvertedQuotes} 份客户已接受待转单的报价`);
    if (openPurchases && role === 'sales') dynamic.push(ui`跟进 ${openPurchases} 份待确认或未收齐的采购合同`);
    if (unmatched && !role) dynamic.push(ui`核对 ${unmatched} 笔未匹配的到账，给出匹配建议`);
    if (unread) dynamic.push(ui`整理 ${unread} 封未读邮件，列出要回复的`);
  }

  const merged = [...dynamic, ...roleDefaults].filter((item, idx, arr) => Boolean(item) && arr.indexOf(item) === idx);
  return merged.slice(0, 4);
}

const XIAOZHU_PROMPTS = ['哪些订单交期临近，需要优先跟进？', '总结引用订单的当前进展和风险', '列出未收款发票，按金额从高到低', '起草一段给客户的出运进度说明'];

export function formatAssistantErrorNotice(error: string): string {
  const localizedError = error.trim() ? formatAssistantErrorMessage(error, '').trim() : '';
  const rawSuffix = uiText('问题已保留，可直接重试。');
  const en = interfaceLocale() === 'en-US';
  const fallbackSuffix = en && rawSuffix === '问题已保留，可直接重试。' ? uiText('。问题已保留，可直接重试。') : undefined;
  const suffix = fallbackSuffix && fallbackSuffix !== '。问题已保留，可直接重试。' ? fallbackSuffix : rawSuffix;
  if (!localizedError) return suffix;
  const sep = en
    ? (/[.!?。！？]$/.test(localizedError) ? ' ' : '. ')
    : (/[。.!！?？]$/.test(localizedError) ? '' : '。');
  return `${localizedError}${sep}${suffix}`;
}

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

export function AssistantPage() {
  useInterfaceLanguage();
  const nav = useNav(), tasksOpen = nav.route.section === 'tasks' || nav.route.section === 'agent';
  const rulesRoute = nav.route.section === 'automations';
  const drawerExpand = nav.route.section === 'drawer';
  const originTaskId = nav.route.section === 'task-origin' ? nav.route.id : undefined;
  const w = usePlatform(), [kind, setKind] = React.useState('orders'), [query, setQuery] = React.useState(''), [editor, setEditor] = useRouteDraft<ModuleEditorSpec | null>(null);
  const scope = w.session.sessionKey + ':' + (w.workspace?.id ?? '');
  const workspaceScopeKey = JSON.stringify([w.session.sessionKey ?? '', w.session.user?.id ?? '', w.workspace?.id ?? '']);
  const workspaceRevision = validRevision(w.workspace?.revision);
  const [receiptRevState, setReceiptRevState] = React.useState<{ scopeKey: string; revision: number } | null>(null);
  const [consumedRevState, setConsumedRevState] = React.useState<{ scopeKey: string; revision: number } | null>(null);
  const workspaceRevisionRef = React.useRef<number | undefined>(workspaceRevision);
  const activeWorkspaceScopeRef = React.useRef(workspaceScopeKey);
  const scopeEpochRef = React.useRef(0);
  const lastReceiptRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const draftDialogRevisionRef = React.useRef<number | undefined>(undefined);
  const currentReceiptRev = receiptRevState?.scopeKey === workspaceScopeKey ? receiptRevState.revision : undefined;
  const currentConsumedRev = consumedRevState?.scopeKey === workspaceScopeKey ? consumedRevState.revision : undefined;
  const candidateWorkspaceRev = workspaceRevision !== undefined && currentReceiptRev !== undefined
    ? Math.max(workspaceRevision, currentReceiptRev)
    : (currentReceiptRev ?? workspaceRevision);
  const effectiveWorkspaceRevision = candidateWorkspaceRev !== undefined && currentConsumedRev !== undefined && candidateWorkspaceRev <= currentConsumedRev
    ? undefined
    : candidateWorkspaceRev;
  const computeLiveRevision = React.useCallback(() => {
    const liveGetter = validRevision(w.getLiveRevision?.());
    const fromWorkspace = workspaceRevisionRef.current !== undefined && liveGetter !== undefined
      ? Math.max(workspaceRevisionRef.current, liveGetter)
      : (liveGetter ?? workspaceRevisionRef.current);
    const fromReceipt = lastReceiptRevisionRef.current;
    const candidate = fromWorkspace !== undefined && fromReceipt !== undefined ? Math.max(fromWorkspace, fromReceipt) : (fromReceipt ?? fromWorkspace);
    const consumed = consumedRevisionRef.current;
    if (candidate !== undefined && consumed !== undefined && candidate <= consumed) return undefined;
    return candidate;
  }, [w.getLiveRevision]);
  const noteReceiptRevision = React.useCallback((receipt: unknown, usedRevision: number | undefined, boundWsScope: string) => {
    if (usedRevision === undefined && workspaceRevisionRef.current === undefined) return;
    const nextRev = validRevision((receipt as { revision?: unknown } | null)?.revision);
    if (nextRev !== undefined) {
      lastReceiptRevisionRef.current = lastReceiptRevisionRef.current === undefined ? nextRev : Math.max(lastReceiptRevisionRef.current, nextRev);
      setReceiptRevState(prev => {
        if (prev?.scopeKey === boundWsScope && prev.revision >= nextRev) return prev;
        return { scopeKey: boundWsScope, revision: nextRev };
      });
      if (consumedRevisionRef.current !== undefined && nextRev > consumedRevisionRef.current) {
        consumedRevisionRef.current = undefined;
        setConsumedRevState(prev => prev?.scopeKey === boundWsScope ? null : prev);
      }
      return;
    }
    if (usedRevision !== undefined) {
      const nextConsumed = consumedRevisionRef.current === undefined ? usedRevision : Math.max(consumedRevisionRef.current, usedRevision);
      consumedRevisionRef.current = nextConsumed;
      setConsumedRevState(prev => {
        if (prev?.scopeKey === boundWsScope && prev.revision >= nextConsumed) return prev;
        return { scopeKey: boundWsScope, revision: nextConsumed };
      });
    }
  }, []);
  const storageScope = stableAssistantStorageScope(w.session.user?.id, w.workspace?.id);
  React.useLayoutEffect(() => {
    bindSubmissionStorageScope(scope, storageScope);
    workspaceRevisionRef.current = workspaceRevision;
    if (activeWorkspaceScopeRef.current !== workspaceScopeKey) {
      activeWorkspaceScopeRef.current = workspaceScopeKey;
      scopeEpochRef.current += 1;
      lastReceiptRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      draftDialogRevisionRef.current = undefined;
      setReceiptRevState(null);
      setConsumedRevState(null);
      setEditor(null);
      setProposalId('');
      setBatchProposalIds(null);
    }
    if (workspaceRevision !== undefined && consumedRevisionRef.current !== undefined && workspaceRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
      setConsumedRevState(prev => prev?.scopeKey === workspaceScopeKey ? null : prev);
    }
  }, [scope, storageScope, workspaceScopeKey, workspaceRevision, setEditor]);
  const { question, setQuestion, selected, setSelected, messages, setMessages, files, setFiles, attachmentRefs, setAttachmentRefs, inactiveDrafts, switchDraft, clearDraft } = useAssistantConversation(scope, storageScope);
  const [configuration, setConfiguration] = React.useState<{ configured: boolean; models?: string[]; subscription?: { provider: 'chatgpt'; connected: boolean } } | null>(null), [checking, setChecking] = React.useState(false), [busy, setBusy] = React.useState(false), [error, setError] = useRouteDraft(''), [attachmentError, setAttachmentError] = React.useState('');
  const [interruptedReplies, setInterruptedReplies] = React.useState<Record<string, { question: string; sourceIds: string[]; reason: 'stopped' | 'disconnected'; detail?: string }>>({});
  const msgKeyMapRef = React.useRef(new WeakMap<object, string>());
  const msgKeySeqRef = React.useRef(0);
  const streamedMsgKeysRef = React.useRef(new Set<string>());
  const getMsgKey = (msg: object) => {
    let key = msgKeyMapRef.current.get(msg);
    if (!key) {
      key = 'msg-' + (++msgKeySeqRef.current);
      msgKeyMapRef.current.set(msg, key);
    }
    return key;
  };
  const [navOpen, setNavOpen] = React.useState(() => { try { return localStorage.getItem('mist.xiaozhu.nav') !== '0'; } catch { return true; } }), [navDrawer, setNavDrawer] = React.useState(false), [confirmOpen, setConfirmOpen] = React.useState(false), [atBottom, setAtBottom] = React.useState(true), atBottomRef = React.useRef(true), scrollRef = React.useRef<HTMLDivElement>(null);
  const [automations, setAutomations] = React.useState(false), [automationSeed, setAutomationSeed] = React.useState(''), [newRule] = React.useState(0), [proposalId, setProposalId] = React.useState(''), [batchProposalIds, setBatchProposalIds] = React.useState<string[] | null>(null), [picker, setPicker] = React.useState(false), [drafts, setDrafts] = React.useState(false);
  const rulesOpen = !tasksOpen && (rulesRoute || automations);
  React.useEffect(() => { if (tasksOpen) setAutomations(false); }, [tasksOpen]);
  const active = React.useRef<AbortController | null>(null), generation = React.useRef(0), streamGenRef = React.useRef(0), live = React.useRef(''), sendLock = React.useRef<symbol | null>(null), field = React.useRef<HTMLTextAreaElement>(null), end = React.useRef<HTMLDivElement>(null);
  const composerDock = React.useRef<HTMLDivElement>(null);
  const proposalActionRef = React.useRef<object | null>(null);
  const proposalRefreshRef = React.useRef<AbortController | null>(null);
  const removeActionRef = React.useRef<object | null>(null);
  const [mainDragging, setMainDragging] = React.useState(false);
  const originRead = React.useRef<AbortController | undefined>(undefined);
  const originHandled = React.useRef('');
  const [originStatus, setOriginStatus] = React.useState<'loading' | 'unavailable'>();
  const [originAttempt, setOriginAttempt] = React.useState(0);
  const [originFocus, setOriginFocus] = React.useState<{ conversationId: string; taskId: string }>();
  const [openedOrigin, setOpenedOrigin] = React.useState<{ scope: string; conversationId: string }>();
  live.current = scope;
  const ids = selected.map(s => s.id), canChat = w.session.hasPermission('ai:chat');
  const activeVoiceConversationId = useOptionalSharedVoiceConversationId(scope + ':' + canChat);
  const toast = useToast(), convKey = storageScope ? 'mist.xiaozhu.conversation:' + storageScope : '';
  const readConv = () => {
    const fresh = newConversationId();
    if (!convKey) return !drawerExpand && activeVoiceConversationId ? activeVoiceConversationId : fresh;
    try {
      if (drawerExpand) { sessionStorage.setItem(convKey, fresh); localStorage.setItem(convKey, fresh); return fresh; }
      const own = sessionStorage.getItem(convKey);
      if (own) return own;
      const remembered = localStorage.getItem(convKey) ?? activeVoiceConversationId ?? fresh;
      sessionStorage.setItem(convKey, remembered);
      return remembered;
    } catch { return !drawerExpand && activeVoiceConversationId ? activeVoiceConversationId : fresh; }
  };
  const [conversationId, setConversationIdState] = React.useState(readConv);
  const initializedForDrawerExpandRef = React.useRef(drawerExpand);
  const prevConvKeyRef = React.useRef(convKey);
  React.useEffect(() => {
    if (prevConvKeyRef.current === convKey) return;
    prevConvKeyRef.current = convKey;
    initializedForDrawerExpandRef.current = drawerExpand;
    // 若当前因从悬浮窗展开进入且刚完成工作区加载，保留刚分配的新会话 ID 并同步持久化，不再误从旧 storage 覆盖。
    if (drawerExpand && convKey) {
      try {
        sessionStorage.setItem(convKey, liveConversation.current);
        localStorage.setItem(convKey, liveConversation.current);
      } catch { /* 本页状态仍可切换 */ }
      return;
    }
    setConversationIdState(readConv());
  }, [convKey]);
  const abortActiveStream = () => {
    streamGenRef.current++;
    if (active.current) {
      active.current.abort();
      active.current = null;
    }
    sendLock.current = null;
    setBusy(false);
    setInterruptedReplies({});
  };
  const voiceRef = React.useRef<ReturnType<typeof useSharedPersonalAgentVoice> | null>(null);
  const openConversation = (id: string, fromTaskOrigin = false) => {
    if (originRead.current && originTaskId) originHandled.current = JSON.stringify([scope, originTaskId, originAttempt]);
    originRead.current?.abort();
    originRead.current = undefined;
    setOriginStatus(undefined);
    setOriginFocus(undefined);
    setOpenedOrigin(undefined);
    if (id !== conversationId) {
      // 用户主动点击侧栏切对话或新对话时，若当前有绑定在旧对话的活跃实时语音通话，先结束旧会话通话，避免后续语音交办写入不可见的旧对话。
      if (!fromTaskOrigin && voiceRef.current && voiceInCall(voiceRef.current)) {
        voiceRef.current.end();
      }
      abortActiveStream();
      setAttachmentError('');
      setError('');
      setRenaming(undefined);
      setProposalId('');
      if (messages.length) setMessages([]);
    }
    if (!fromTaskOrigin) {
      atBottomRef.current = true;
      setAtBottom(true);
    }
    liveConversation.current = id;
    switchDraft(conversationId, id);
    if (convKey) {
      try { sessionStorage.setItem(convKey, id); localStorage.setItem(convKey, id); } catch { /* 本页状态仍可切换 */ }
    }
    setConversationIdState(id);
    setNavDrawer(false);
    setBatchProposalIds(null);
    setStatusChoices(undefined);
    if (originTaskId && !fromTaskOrigin) nav.go('assistant');
  };
  const drawerExpandRef = React.useRef({
    convKey,
    go: nav.go,
    conversationId,
    question,
    selected,
    files,
    attachmentRefs,
    messages,
    switchDraft,
    setFiles,
    setSelected,
    setAttachmentRefs,
  });
  drawerExpandRef.current = {
    convKey,
    go: nav.go,
    conversationId,
    question,
    selected,
    files,
    attachmentRefs,
    messages,
    switchDraft,
    setFiles,
    setSelected,
    setAttachmentRefs,
  };
  const lastNonDrawerSnapshotRef = React.useRef({
    question,
    selected,
    files,
    attachmentRefs,
    messages,
  });
  React.useEffect(() => {
    if (!drawerExpand) {
      lastNonDrawerSnapshotRef.current = { question, selected, files, attachmentRefs, messages };
    }
  }, [drawerExpand, question, selected, files, attachmentRefs, messages]);
  React.useEffect(() => {
    if (!drawerExpand) {
      initializedForDrawerExpandRef.current = false;
      return;
    }
    // 若工作区尚未完成首轮加载（convKey 尚未就绪），先保留 section=drawer，待 convKey 就绪后再落盘并清理参数，避免旧 storage 覆盖刚交接的新对话。
    if (!convKey && w.loading) return;
    // 首次挂载已由 readConv() 分配独立新会话；切勿再调用 switchDraft 把悬浮窗刚带入的 files/question 切进幽灵槽。
    if (initializedForDrawerExpandRef.current) {
      initializedForDrawerExpandRef.current = false;
      if (convKey) {
        try {
          sessionStorage.setItem(convKey, liveConversation.current);
          localStorage.setItem(convKey, liveConversation.current);
        } catch { /* 本页状态仍可切换 */ }
      }
      drawerExpandRef.current.go('assistant');
      return;
    }
    const cur = drawerExpandRef.current;
    const prev = lastNonDrawerSnapshotRef.current;
    abortActiveStream();
    setAttachmentError('');
    setError('');
    setRenaming(undefined);
    setProposalId('');
    atBottomRef.current = true;
    setAtBottom(true);
    const fresh = newConversationId();
    const draftChangedFromDrawer =
      (cur.files !== prev.files && cur.files.length > 0) ||
      (cur.question !== prev.question && cur.question.length > 0) ||
      (cur.selected !== prev.selected && cur.selected.length > 0) ||
      (cur.attachmentRefs !== prev.attachmentRefs && cur.attachmentRefs.length > 0);
    if (!draftChangedFromDrawer) {
      cur.switchDraft(cur.conversationId, fresh);
    } else {
      // 无 sessionStorage 时上游未能调用 switchDraft 归档，清理引用未变化的旧草稿字段，避免跨会话残留。
      if (cur.question === prev.question && cur.question.length > 0) setQuestion('');
      if (cur.files === prev.files && cur.files.length > 0) cur.setFiles([]);
      if (cur.selected === prev.selected && cur.selected.length > 0) cur.setSelected([]);
      if (cur.attachmentRefs === prev.attachmentRefs && cur.attachmentRefs.length > 0) cur.setAttachmentRefs([]);
    }
    if (cur.messages.length > 0) {
      if (cur.messages === prev.messages) {
        setMessages([]);
      } else if (prev.messages.length > 0) {
        // 兼容 assistantConversation 的 .slice(-40) 头部截断：从 cur 末尾回找 prev 尾段的最长精确重叠。
        const lastPrev = prev.messages[prev.messages.length - 1];
        for (let idx = cur.messages.length - 1; idx >= 0; idx--) {
          if (cur.messages[idx] !== lastPrev) continue;
          const overlap = idx + 1;
          if (overlap > prev.messages.length) continue;
          const prevStart = prev.messages.length - overlap;
          let matches = true;
          for (let i = 0; i < overlap; i++) {
            if (cur.messages[i] !== prev.messages[prevStart + i]) { matches = false; break; }
          }
          if (matches) {
            setMessages(cur.messages.slice(overlap));
            break;
          }
        }
      }
    }
    if (cur.convKey) {
      try {
        sessionStorage.setItem(cur.convKey, fresh);
        localStorage.setItem(cur.convKey, fresh);
      } catch { /* 本页状态仍可切换 */ }
    }
    liveConversation.current = fresh;
    setConversationIdState(fresh);
    setNavDrawer(false);
    setBatchProposalIds(null);
    setStatusChoices(undefined);
    cur.go('assistant');
  }, [drawerExpand, convKey, w.loading]);
  const attachmentScope = scope + ':' + conversationId;
  const [taskPreview, setTaskPreview] = React.useState<{ scope: string; taskId: string; fileId: string; pdfPage?: number }>();
  React.useEffect(() => { setTaskPreview(undefined); }, [attachmentScope]);
  const liveConversation = React.useRef(conversationId); liveConversation.current = conversationId;
  const legacyTargets = React.useRef(new Map<string, string>());
  React.useEffect(() => { legacyTargets.current.clear(); }, [scope]);
  const attachmentLimitKey = '最多 6 个附件，单个不超过 8 MiB，总计不超过 24 MiB';
  const attachmentLimitMessage = uiText(attachmentLimitKey);
  const withinAttachmentLimits = (attachments: ReadonlyArray<{ size: number }>) => {
    if (attachments.length <= TASK_ATTACHMENT_COUNT && attachments.every(file => file.size > 0 && file.size <= TASK_ATTACHMENT_BYTES)
      && attachments.reduce((sum, file) => sum + file.size, 0) <= TASK_ATTACHMENT_TOTAL_BYTES) return true;
    setAttachmentError(attachmentLimitKey);
    return false;
  };
  const attachmentTypeKey = '请选择图片、PDF、Excel 或其他受支持的文档';
  const addFiles = (incoming: File[]) => {
    if (incoming.some(file => !isTaskAttachment(file.name))) { setAttachmentError(attachmentTypeKey); return; }
    const next = [...files, ...incoming];
    if (!withinAttachmentLimits([...next, ...attachmentRefs])) return;
    setAttachmentError(''); setFiles(next);
  };
  const reuseAttachment = (task: AgentTaskView, file: TaskAttachment) => {
    if (task.conversationId !== conversationId || attachmentRefs.some(ref => ref.fileId === file.id)) return;
    const next = [...attachmentRefs, { taskId: task.id, fileId: file.id, name: file.name, size: file.size }];
    if (!withinAttachmentLimits([...files, ...next])) return;
    setAttachmentError(''); setAttachmentRefs(next); if (!picker) field.current?.focus();
  };
  const cowork = useXiaozhuCowork(w.workspace?.id, scope, canChat, conversationId);
  const restrictedTaskIds = new Set(cowork.tasks.filter(task => task.contentRestricted).map(task => task.id));
  const hasRestrictedAttachment = attachmentRefs.some(ref => restrictedTaskIds.has(ref.taskId));
  const handledRecoveries = React.useRef(new Set<string>());
  const recoveredSubmission = cowork.recoveredSubmissions.filter(entry => (entry.sourceConversationId ?? entry.conversationId) === conversationId).at(-1);
  const { intentSources, extraContextSources } = React.useMemo(() => partitionTaskIntentSources(selected), [selected]);
  const taskText = appendExtraSourceContext(formatTaskQuestion(question, intentSources), extraContextSources);
  const showTaskHistory = canChat && (cowork.available || cowork.tasks.length > 0);
  const currentRole = resolveManualRole(w.session.user);
  const hiddenSections = React.useMemo(
    () => new Set((w.workspace?.access?.hidden ?? []).map(s => s.key)),
    [w.workspace?.access?.hidden],
  );
  const canOpenRecordTarget = React.useCallback(
    (view: string, id?: string, section?: string) =>
      Boolean(view) && (!w.session?.canAccessView || canOpenMistView(
        { view, id, section },
        { canAccessView: w.session.canAccessView, platformOperator: w.session.user?.platformRole === 'platform_admin', hasPermission: w.session.hasPermission, hiddenSections },
        false,
      )),
    [w.session?.canAccessView, w.session?.hasPermission, w.session?.user?.platformRole, hiddenSections],
  );
  const canReadIndexCustomers = !w.session || typeof w.session.hasPermission !== 'function' || w.session.hasPermission('relations:read');
  const canReadIndexSuppliers = !w.session || typeof w.session.hasPermission !== 'function' || w.session.hasPermission('suppliers:read');
  const index = React.useMemo(() => recordIndex(w.state, ref => canOpenRecordTarget(ref.view, ref.id, ref.section), { canReadCustomers: canReadIndexCustomers, canReadSuppliers: canReadIndexSuppliers }), [w.state, canOpenRecordTarget, canReadIndexCustomers, canReadIndexSuppliers]), automationRules = useAutomationRules(w.workspace?.id, showTaskHistory, rulesOpen), meta = useConversationMeta(w.workspace?.id, showTaskHistory), conversations = React.useMemo(() => conversationsOf(cowork.tasks, meta.items), [cowork.tasks, meta.items]), current = conversations.find(c => c.id === conversationId) ?? (openedOrigin?.scope === scope && openedOrigin.conversationId === conversationId ? conversationsOf(cowork.tasks.filter(task => task.conversationId === conversationId))[0] : undefined), visibleTasks = showTaskHistory ? (current?.tasks ?? []) : [], proposals = (w.state?.agentProposals ?? []).filter(p => p.state === 'pending'), voice = useSharedPersonalAgentVoice(scope + ':' + canChat, w.workspace?.id, cowork.track, conversationId), inCall = voiceInCall(voice);
  voiceRef.current = voice;
  React.useEffect(() => {
    for (const task of visibleTasks) {
      if (task.contentRestricted || !COWORK_ACTIVE.includes(task.state) && task.state !== 'paused') {
        voice.followTask(task);
      }
    }
  }, [visibleTasks, voice.followTask]);
  const submittedTaskText = composeFloatingDrawerCarryover(taskText, messages, visibleTasks.length === 0);
  React.useEffect(() => {
    const unhandled = cowork.recoveredSubmissions.filter(entry => (entry.sourceConversationId ?? entry.conversationId) === conversationId
      && !handledRecoveries.current.has(entry.requestId));
    if (!unhandled.length) return;
    let cancelled = false;
    void (async () => {
      try {
        const intentRefs = selectedTaskIntentRefs(filterTaskIntentSources(selected));
        const draftKey = submissionDraftKey(submittedTaskText, intentRefs);
        const candidates = unhandled.filter(entry => entry.draftKey === draftKey);
        const hasFiles = files.length || attachmentRefs.length;
        const fingerprint = candidates.some(entry => !entry.recoveredFromStorage || hasFiles)
          ? await submissionFingerprint(conversationId, submittedTaskText, intentRefs, attachmentRefs.map(({ taskId, fileId }) => ({ taskId, fileId })), files)
          : undefined;
        if (cancelled) return;
        for (const entry of unhandled) handledRecoveries.current.add(entry.requestId);
        const matched = candidates.find(entry => (entry.recoveredFromStorage && !hasFiles) || entry.fingerprint === fingerprint);
        if (!matched) return;
        clearDraft(conversationId, conversationId);
        if (matched.conversationId && matched.conversationId !== conversationId) openConversation(matched.conversationId);
      } catch { /* A changed or unverifiable draft stays in the composer. */ }
    })();
    return () => { cancelled = true; };
  }, [cowork.recoveredSubmissions, conversationId, submittedTaskText, selected, files, attachmentRefs, clearDraft]);
  const syncedProposalSig = React.useRef('');
  React.useEffect(() => {
    if (!showTaskHistory || w.loading || w.saving || !w.workspace) return;
    const waitingIds = cowork.all
      .filter(task => ['waiting_human', 'running', 'paused'].includes(task.state) && task.waitingProposalIds.length > 0)
      .flatMap(task => task.waitingProposalIds.map(id => `${task.id}:${task.state}:${id}`));
    if (!waitingIds.length) { syncedProposalSig.current = ''; return; }
    const proposalById = new Map(proposals.map(p => [p.id, p]));
    const stale = cowork.all.some(task =>
      ['waiting_human', 'running', 'paused'].includes(task.state)
      && task.waitingProposalIds.some(id => {
        const matched = proposalById.get(id);
        return !matched || !!matched.taskBlocked;
      }),
    );
    const sig = `${w.workspace.revision}:${waitingIds.join(',')}`;
    if (!stale || syncedProposalSig.current === sig) return;
    syncedProposalSig.current = sig;
    void w.refresh();
  }, [showTaskHistory, cowork.all, proposals, w]);
  const originActions = React.useRef({ refreshTask: cowork.refreshTask, track: cowork.track, openConversation, go: nav.go });
  originActions.current = { refreshTask: cowork.refreshTask, track: cowork.track, openConversation, go: nav.go };
  React.useEffect(() => {
    if (!originTaskId) { originHandled.current = ''; setOriginStatus(undefined); return; }
    const operation = JSON.stringify([scope, originTaskId, originAttempt]);
    if (!w.workspace?.id || !canChat || cowork.loading || originHandled.current === operation) return;
    const controller = new AbortController();
    originRead.current = controller;
    setOriginStatus('loading');
    void originActions.current.refreshTask(originTaskId, controller.signal).then(task => {
      if (!task || controller.signal.aborted || originRead.current !== controller) return;
      originRead.current = undefined;
      originHandled.current = operation;
      setOriginStatus(undefined);
      if (task.executor !== 'platform' || task.automationId || !task.conversationId || task.state === 'access_changed') {
        originActions.current.go('assistant', originTaskId, { section: 'tasks' });
        return;
      }
      originActions.current.track(task);
      atBottomRef.current = false;
      setAtBottom(false);
      originActions.current.openConversation(task.conversationId, true);
      setOpenedOrigin({ scope, conversationId: task.conversationId });
      setOriginFocus({ conversationId: task.conversationId, taskId: task.id });
    }).catch(() => {
      if (originRead.current === controller && !controller.signal.aborted) {
        originRead.current = undefined;
        originHandled.current = operation;
        setOriginStatus('unavailable');
      }
    });
    return () => { controller.abort(); if (originRead.current === controller) originRead.current = undefined; };
  }, [originTaskId, w.workspace?.id, scope, canChat, cowork.loading, originAttempt]);
  const newConversation = () => {
    abortActiveStream();
    setAttachmentError('');
    if (messages.length) setMessages([]);
    const unsubmitted = cowork.available
      ? [...inactiveDrafts.keys()].reverse().find(id => !conversations.some(conversation => conversation.id === id))
      : undefined;
    openConversation(unsubmitted ?? newConversationId());
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => field.current?.focus());
    else field.current?.focus();
  };
  const pickingAttachments = kind === 'attachments';
  const canReadSuppliers = typeof w.session?.hasPermission === 'function' ? w.session.hasPermission('suppliers:read') : true;
  const canReadCustomers = typeof w.session?.hasPermission === 'function' ? w.session.hasPermission('relations:read') : true;
  const pickerHiddenNames = React.useMemo(
    () => (w.state
      ? collectHiddenTextTokens(
          w.state,
          { canReadCustomers, canReadSuppliers },
          hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).hiddenTerms,
        )
      : []),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskPickerText = React.useCallback(
    (raw?: string) => (raw && pickerHiddenNames.length ? replaceHiddenCounterpartyNames(raw, pickerHiddenNames, uiText('已隐藏')) : (raw || '')),
    [pickerHiddenNames],
  );
  const stripPickerSearch = React.useCallback(
    (raw?: string) => stripHiddenCounterpartyNames(raw, pickerHiddenNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [pickerHiddenNames, canReadCustomers, canReadSuppliers],
  );
  const attachmentChoices = new Map<string, { task: AgentTaskView; file: TaskAttachment }>();
  if (picker && pickingAttachments) {
    const keyword = query.trim().toLocaleLowerCase();
    for (const task of [...visibleTasks].reverse()) {
      if (task.conversationId !== conversationId) continue;
      for (const file of task.attachments ?? []) {
        if (stripPickerSearch(file.name).toLocaleLowerCase().includes(keyword) && !attachmentChoices.has(file.id)) attachmentChoices.set(file.id, { task, file });
      }
    }
  }
  const previewTask = taskPreview?.scope === attachmentScope ? visibleTasks.find(task => task.id === taskPreview.taskId) : undefined;
  const previewTaskId = previewTask?.id ?? '';
  const loadPreviewAttachment = React.useCallback(
    (file: { id: string }, options?: { signal?: AbortSignal }) => w.readTaskAttachment(previewTaskId, file as TaskAttachment, options),
    [w.readTaskAttachment, previewTaskId],
  );
  const rawPreviewFiles = previewTask?.attachments ?? [];
  const previewFiles = React.useMemo(
    () => rawPreviewFiles.map(file => ({ ...file, name: maskPickerText(file.name) })),
    [rawPreviewFiles, maskPickerText],
  );
  const previewIndex = previewFiles.findIndex(file => file.id === taskPreview?.fileId);
  const previewFile = previewFiles[previewIndex];
  const previewAttachment = (task: AgentTaskView, file: TaskAttachment, pdfPage?: number) => {
    setTaskPreview({ scope: attachmentScope, taskId: task.id, fileId: file.id, pdfPage });
  };
  const downloadAttachment = async (task: AgentTaskView, file: TaskAttachment) => {
    try { await w.downloadTaskAttachment(task.id, { ...file, name: maskPickerText(file.name) }); }
    catch (problem) { if (live.current === scope) toast(problem instanceof Error ? problem.message : uiText('附件读取失败'), 'bad'); }
  };
  const raceAbort = <T,>(promise: Promise<T>, signal: AbortSignal): Promise<T> => new Promise<T>((resolve, reject) => {
    if (signal.aborted) { promise.catch(() => {}); reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' })); return; }
    const onAbort = () => reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      v => { signal.removeEventListener('abort', onAbort); resolve(v); },
      e => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
  const request = async (path: string, init: RequestInit = {}, timeoutMs = 15_000) => {
    const ctrl = new AbortController();
    let timedOut = false;
    const external = init.signal;
    const onExternalAbort = () => ctrl.abort(external?.reason);
    if (external) {
      if (external.aborted) ctrl.abort(external.reason);
      else external.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timer = window.setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
    try {
      const result = await raceAbort(
        fetch(path, { ...init, signal: ctrl.signal, headers: { ...getAuthHeaders(), 'X-Bambook-Locale': interfaceLocale(), ...(init.headers as Record<string, string> ?? {}) }, credentials: 'include' }),
        ctrl.signal,
      );
      if (result.status === 401 && !ctrl.signal.aborted && !external?.aborted) requestMistAuthRecheck();
      const body = await raceAbort(result.json(), ctrl.signal).catch(err => {
        if (timedOut || ctrl.signal.aborted) throw err;
        return null;
      });
      if (!result.ok) throw new Error(body && typeof body === 'object' ? ((body as { error?: { message?: string }; message?: string }).error?.message ?? (body as { message?: string }).message ?? '助手请求未完成') : '助手请求未完成');
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('助手没有返回可核对的结果');
      return body;
    } catch (err) {
      if (timedOut) throw new Error(uiText('请求响应超时，请稍后重试'));
      throw err;
    } finally {
      window.clearTimeout(timer);
      external?.removeEventListener('abort', onExternalAbort);
    }
  };
  const statusAbortRef = React.useRef<AbortController | null>(null);
  const check = React.useCallback(async () => { if (!w.workspace?.id) return; statusAbortRef.current?.abort(); const statusCtrl = new AbortController(); statusAbortRef.current = statusCtrl; const epoch = ++generation.current, bound = scope; setChecking(true); setError(''); try { const result = await request('/api/mist/workspaces/' + encodeURIComponent(w.workspace.id) + '/assistant/status', { signal: statusCtrl.signal }); const status = result.status ?? result; if (typeof status.configured !== 'boolean') throw new Error('模型配置状态响应无效'); if (live.current === bound && generation.current === epoch) setConfiguration(status); } catch (e) { if (live.current === bound && generation.current === epoch && !statusCtrl.signal.aborted) setError(e instanceof Error ? e.message : '无法读取模型配置'); } finally { if (live.current === bound && generation.current === epoch) setChecking(false); } }, [w.workspace?.id, scope]);
  React.useEffect(() => { streamGenRef.current++; active.current?.abort(); active.current = null; statusAbortRef.current?.abort(); statusAbortRef.current = null; proposalRefreshRef.current?.abort(); proposalRefreshRef.current = null; sendLock.current = null; proposalActionRef.current = null; removeActionRef.current = null; generation.current++; setConfiguration(null); setChecking(false); setError(''); setAttachmentError(''); setBusy(false); setPicker(false); setAutomations(false); setAutomationSeed(''); setConfirmOpen(false); setDrafts(false); setNavDrawer(false); setRenaming(undefined); setStatusCheck(undefined); setStatusChoices(undefined); setOriginStatus(undefined); setOriginFocus(undefined); setOpenedOrigin(undefined); setProposalId(''); setBatchProposalIds(null); setRemoving(undefined); setRemovingBusy(false); setRemoveError(''); setInterruptedReplies({}); setMainDragging(false); return () => { streamGenRef.current++; active.current?.abort(); statusAbortRef.current?.abort(); proposalRefreshRef.current?.abort(); generation.current++; }; }, [scope]);
  React.useEffect(() => {
    if (!w.workspace?.id || !canChat || cowork.checkingAvailability || cowork.available) return;
    void check();
    return () => { generation.current++; };
  }, [w.workspace?.id, canChat, cowork.checkingAvailability, cowork.available, check]);
  React.useEffect(() => { if (messages.length || busy) end.current?.scrollIntoView?.({ block: 'end', behavior: 'smooth' }); }, [messages.length, busy]);
  const SOURCE_SCOPE: Record<string, string> = {
    orders: 'orders:read',
    invoices: 'invoices:read',
    risks: 'risk:read',
    customers: 'relations:read',
    suppliers: 'suppliers:read',
    products: 'products:read',
    quotations: 'quotations:read',
    purchases: 'procurement:read',
    productions: 'production:read',
    qcTasks: 'qc:read',
    stock: 'inventory:read',
    shipments: 'shipments:read',
    shippingPlans: 'shipments:read',
    developments: 'products:read',
    fabricCostStandards: 'pricing:read',
  };
  const SOURCE_EXTRA_SCOPES: Record<string, readonly (readonly string[])[]> = {
    fabricCostStandards: [['sensitive:cost', 'pricing:admin']],
  };
  const canReadSource = w.session.hasPermission(SOURCE_SCOPE[kind] || 'risk:read')
    && (SOURCE_EXTRA_SCOPES[kind] ?? []).every(anyOf => anyOf.some(extraScope => w.session.hasPermission(extraScope)));
  const manageableCustomerIds = w.workspace?.access?.manageableCustomerIds;
  const allowedCustomerIds = React.useMemo(() => {
    if (!Array.isArray(manageableCustomerIds)) return null;
    const ids = new Set(manageableCustomerIds);
    for (const o of w.state?.crm?.opportunities ?? []) if (o.customerId) ids.add(o.customerId);
    for (const o of w.state?.orders ?? []) if ((!o.governance || o.governance.status === 'approved') && o.customerId) ids.add(o.customerId);
    for (const q of w.state?.market?.quotations ?? []) if (q.approval?.status === 'approved' && q.customerId) ids.add(q.customerId);
    return ids;
  }, [manageableCustomerIds, w.state?.crm?.opportunities, w.state?.orders, w.state?.market?.quotations]);
  const data = (
    kind === 'customers' ? (w.state?.customers ?? []).filter(c => !allowedCustomerIds || allowedCustomerIds.has(c.id)).map(c => ({ id: 'customers:' + c.id, entityId: c.id, label: c.name, detail: [c.country, c.grade].filter(Boolean).join(' · '), searchText: [c.name, c.country, c.grade].filter(Boolean).join(' '), view: 'crm' }))
      : kind === 'suppliers' ? (w.state?.market.suppliers ?? []).map(s => ({ id: 'suppliers:' + s.id, entityId: s.id, label: s.name, detail: [s.code, uiText(s.type), s.country].filter(Boolean).join(' · '), searchText: [s.name, s.code, uiText(s.type), s.country].filter(Boolean).join(' '), view: 'suppliers' }))
      : kind === 'products' ? (w.state?.market.products ?? []).map(p => ({ id: 'products:' + p.id, entityId: p.id, label: `${p.sku} · ${maskPickerText(p.name)}`, detail: [maskPickerText(p.composition), maskPickerText(p.color)].filter(Boolean).join(' · '), searchText: [p.sku, stripPickerSearch(p.name), stripPickerSearch(p.composition), stripPickerSearch(p.color)].filter(Boolean).join(' '), view: 'products' }))
      : kind === 'quotations' ? (w.state?.market.quotations ?? []).map(q => {
          const hasTotal = q.total !== null && q.total !== undefined && q.total !== '';
          const amount = hasTotal ? Number(q.total) : NaN;
          const totalText = Number.isFinite(amount) ? `${platformMoney(amount)} ${q.currency}` : '—';
          const stageLabel = uiText(quotationStageLabel(Array.isArray(q.lines) ? q : { ...q, lines: [] }));
          return { id: 'quotations:' + q.id, entityId: q.id, label: q.code, detail: `${stageLabel} · ${totalText}`, searchText: [q.code, stageLabel, totalText].join(' '), view: 'quotations' };
        })
      : kind === 'purchases' ? (w.state?.fulfillment.purchases ?? []).filter(p => p.state !== 'cancelled').map(p => {
          const supPart = canReadSuppliers && p.supplier && p.supplier !== '已隐藏' ? p.supplier : '';
          return { id: 'purchases:' + p.id, entityId: p.id, label: supPart ? p.code + ' · ' + supPart : p.code, detail: maskPickerText(p.description), searchText: [p.code, supPart, stripPickerSearch(p.description)].filter(Boolean).join(' '), view: 'procurement' };
        })
      : kind === 'productions' ? (w.state?.productions ?? []).filter(p => !p.closed).map(p => {
          const facPart = canReadSuppliers && p.factory && p.factory !== '已隐藏' ? p.factory : '';
          return { id: 'productions:' + p.id, entityId: p.id, label: p.code + ' · ' + maskPickerText(p.name), detail: facPart ? `${facPart} · ${p.pct}%` : `${p.pct}%`, searchText: [p.code, stripPickerSearch(p.name), facPart, `${p.pct}%`].filter(Boolean).join(' '), view: 'production-board' };
        })
      : kind === 'qcTasks' ? (w.state?.fulfillment.qcTasks ?? []).map(t => {
          const facPart = canReadSuppliers && t.factory && t.factory !== '已隐藏' ? t.factory : '';
          const stText = uiText(QC_STATE_LABEL[t.state] ?? t.state);
          return { id: 'qcTasks:' + t.id, entityId: t.id, label: t.code, detail: [facPart, stText, t.due].filter(Boolean).join(' · '), searchText: [t.code, facPart, stText, t.due].filter(Boolean).join(' '), view: 'qc-workbench' };
        })
      : kind === 'stock' ? (w.state?.fulfillment.stock ?? []).map(st => {
          const safeName = maskPickerText(st.name);
          const wh = st.warehouseId ? (w.state?.fulfillment.warehouses ?? []).find(row => row.id === st.warehouseId) : undefined;
          const whHidden = Boolean(wh && (wh.custodian === 'supplier' || Boolean(wh.supplierId)) && !canReadSuppliers);
          const purchase = st.purchaseId ? (w.state?.fulfillment.purchases ?? []).find(row => row.id === st.purchaseId) : undefined;
          const locMasked = whHidden ? uiText('已隐藏') : maskSupplierLocation(st.location, w.state, canReadSuppliers, { factory: purchase?.supplier });
          const locIsHidden = whHidden || locMasked === uiText('已隐藏') || locMasked === '已隐藏';
          const safeLoc = locIsHidden ? uiText('已隐藏') : maskPickerText(locMasked);
          const searchLoc = locIsHidden ? '' : stripPickerSearch(locMasked);
          return { id: 'stock:' + st.id, entityId: st.id, label: st.batchNumber ? `${st.batchNumber} · ${safeName}` : safeName, detail: `${st.available}/${st.quantity} ${uiUnit(st.unit)} · ${safeLoc}`, searchText: [st.batchNumber, stripPickerSearch(st.name), searchLoc].filter(Boolean).join(' '), view: 'inventory' };
        })
      : kind === 'shipments' ? (w.state?.fulfillment.shipments ?? []).filter(x => x.state !== 'cancelled').map(x => {
          const custPart = canReadCustomers && x.customer ? x.customer : '';
          const stText = uiText(fulfillmentStatus[x.state] ?? x.state);
          return { id: 'shipments:' + x.id, entityId: x.id, label: custPart ? x.code + ' · ' + custPart : x.code, detail: stText, searchText: [x.code, custPart, stText].filter(Boolean).join(' '), view: 'shipments' };
        })
      : kind === 'shippingPlans' ? (w.state?.fulfillment.shippingPlans ?? []).filter(p => p.state !== 'cancelled').map(p => {
          const custPart = canReadCustomers && p.customer ? p.customer : '';
          const stText = uiText(PLAN_STATE_LABEL[p.state] ?? p.state);
          return { id: 'shippingPlans:' + p.id, entityId: p.id, label: custPart ? p.code + ' · ' + custPart : p.code, detail: [p.targetDate, stText].filter(Boolean).join(' · '), searchText: [p.code, custPart, p.targetDate, stText].filter(Boolean).join(' '), view: 'shipments' };
        })
      : kind === 'developments' ? (w.state?.devs ?? []).map(d => ({ id: 'developments:' + d.id, entityId: d.id, label: d.code + ' · ' + maskPickerText(d.name), detail: uiText(d.state), searchText: [d.code, stripPickerSearch(d.name), uiText(d.state)].filter(Boolean).join(' '), view: 'development/detail' }))
      : kind === 'fabricCostStandards' ? (w.state?.platform?.fabricCostStandards ?? []).map(std => {
          const supName = canReadSuppliers && std.supplierName ? std.supplierName : '';
          const statusLabel = std.active ? uiText('已启用') : uiText('已停用');
          return { id: 'fabricCostStandards:' + std.id, entityId: std.id, label: `${supName || uiText('已隐藏')} v${std.version}`, detail: [std.effectiveFrom, statusLabel].filter(Boolean).join(' · '), searchText: [supName, `v${std.version}`, std.effectiveFrom, statusLabel].filter(Boolean).join(' '), view: 'pricing' };
        })
      : kind === 'orders' ? (w.state?.orders ?? []).map(o => {
          const custPart = canReadCustomers && o.customer ? o.customer : '';
          const detailText = uiText(o.state) + ' · ' + platformMoney(o.amount) + ' ' + o.currency;
          return { id: 'orders:' + o.id, entityId: o.id, label: custPart ? o.code + ' · ' + custPart : o.code, detail: detailText, searchText: [o.code, custPart, detailText].filter(Boolean).join(' '), view: 'orders/detail' };
        })
      : kind === 'invoices' ? (w.state?.invoices ?? []).map(i => {
          const custPart = canReadCustomers && i.customer ? i.customer : '';
          const detailText = uiText('未收') + ' ' + platformMoney(i.open) + ' ' + i.currency;
          return { id: 'invoices:' + i.id, entityId: i.id, label: custPart ? i.code + ' · ' + custPart : i.code, detail: detailText, searchText: [i.code, custPart, detailText].filter(Boolean).join(' '), view: 'invoices' };
        })
      : (w.platform?.risks ?? [])
          .filter(r => !isRiskSourceHidden(w.state, r.source, { canReadCustomers, canReadSuppliers }, r.signalKey))
          .map(r => {
            const stText = uiText(platformLabel[r.state] ?? r.state);
            return { id: 'risks:' + r.id, entityId: r.id, label: maskPickerText(r.title), detail: stText, searchText: [stripPickerSearch(r.title), stText].filter(Boolean).join(' '), view: 'risks' };
          })
  ).filter(r => canReadSource && (!query || r.searchText.toLowerCase().includes(query.toLowerCase())));
  const toggle = (r: { id: string; label: string }) => setSelected(list => list.some(s => s.id === r.id) ? list.filter(s => s.id !== r.id) : list.length >= 12 ? list : [...list, { id: r.id, label: r.label }]);
  // 早期无编号的对话继续提问时换一个新编号，避免新提问因时间间隔被归到别处而从眼前消失。
  const sendTarget = () => {
    if (!current?.legacy) return conversationId;
    const target = legacyTargets.current.get(conversationId) ?? newConversationId();
    legacyTargets.current.set(conversationId, target);
    return target;
  };
  // A stored task can still be reviewed with the worker offline. A text-only model cannot continue its task thread.
  // When messages were carried over from the quick drawer (expandAI) and no task is selected in this conversation, keep them visible instead of showing the empty welcome state.
  const useTaskThread = visibleTasks.length > 0 || (cowork.available && messages.length === 0);
  const taskThreadOffline = !cowork.checkingAvailability && !cowork.available && visibleTasks.length > 0;
  const [statusCheck, setStatusCheck] = React.useState<{ scope: string; taskId: string; named?: boolean }>();
  const [statusChoices, setStatusChoices] = React.useState<{ scope: string; ids: string[] }>();
  const unfinishedTasks = visibleTasks.filter(task => COWORK_ACTIVE.includes(task.state) || task.state === 'paused');
  const statusTarget = unfinishedTasks.length === 1 ? unfinishedTasks[0]
    : unfinishedTasks.length === 0 ? visibleTasks.filter(task => !isCurrentTaskStatusQuestion(splitRequest(task.instructions))).at(-1)
      : undefined;
  const statusQuestion = !files.length && !attachmentRefs.length && !selected.length && isCurrentTaskStatusQuestion(question);
  const statusTask = statusQuestion ? statusTarget : undefined;
  const ambiguousStatus = statusQuestion && unfinishedTasks.length > 1;
  const activeStatusChoices = statusChoices?.scope === attachmentScope ? statusChoices : undefined;
  const checkedTask = statusCheck?.scope === attachmentScope ? visibleTasks.find(task => task.id === statusCheck.taskId) : undefined;
  const canAsk = !hasRestrictedAttachment && !cowork.checkingReceipt && !cowork.checkingAvailability && (!(files.length || attachmentRefs.length) || cowork.available) && !taskThreadOffline && !cowork.error && (cowork.available || !!configuration?.configured);
  const viewBusy = busy || cowork.busy;
  const ready = !viewBusy && !cowork.loading && canChat && !!question.trim() && (!!statusTask || ambiguousStatus || canAsk);
  const checkCurrentTask = async (taskId: string, named = false) => {
    if (sendLock.current) return;
    const bound = scope, controller = new AbortController(), token = Symbol('check');
    active.current = controller; sendLock.current = token; setBusy(true); setError('');
    try {
      const checked = await cowork.refreshTask(taskId, controller.signal);
      if (checked && live.current === bound && sendLock.current === token && liveConversation.current === conversationId) {
        setStatusCheck({ scope: attachmentScope, taskId, named }); setQuestion('');
        setStatusChoices(undefined);
      }
    } catch {
      if (!controller.signal.aborted && live.current === bound && sendLock.current === token && liveConversation.current === conversationId) setError('任务暂时无法核对');
    } finally {
      if (active.current === controller) active.current = null;
      if (live.current === bound && sendLock.current === token) { sendLock.current = null; setBusy(false); }
    }
  };
  const send = async (retry?: { content: string; sourceIds: string[] }) => {
    if (!retry && (!ready || sendLock.current)) return;
    if (!retry && statusTask) { setAttachmentError(''); await checkCurrentTask(statusTask.id); return; }
    setStatusCheck(undefined);
    if (!retry && ambiguousStatus) {
      setError('');
      setAttachmentError('');
      setStatusChoices({ scope: attachmentScope, ids: unfinishedTasks.map(task => task.id) });
      return;
    }
    if (!retry && cowork.available && canChat) {
      if (sendLock.current || viewBusy || !question.trim()) return;
      setAttachmentError('');
      const boundScope = scope;
      const boundConversationId = conversationId;
      const streamGen = ++streamGenRef.current;
      const token = Symbol('cowork');
      const submittedDraft = { question, selected, files, attachmentRefs };
      const isCoworkCurrent = () =>
        live.current === boundScope
        && liveConversation.current === boundConversationId
        && streamGenRef.current === streamGen
        && sendLock.current === token;
      sendLock.current = token;
      setBusy(true);
      const trimmedQuestion = question.trim();
      const pausedControllable = visibleTasks.filter(t => t.state === 'paused' && t.canControl);
      const isShortResumeIntent = !files.length && !attachmentRefs.length && !selected.length
        && /^(?:继续|继续办理|恢复|接着来|接着办|continue|resume)[。！!.]*$/i.test(trimmedQuestion);
      if (isShortResumeIntent && pausedControllable.length === 1) {
        setError('');
        try {
          const resumed = await cowork.resume(pausedControllable[0]);
          if (isCoworkCurrent() && resumed) clearDraft(boundConversationId, liveConversation.current, submittedDraft);
        } catch (problem) {
          if (isCoworkCurrent()) setError(problem instanceof Error ? problem.message : '任务暂无法恢复，请重试');
        } finally {
          if (live.current === boundScope && streamGenRef.current === streamGen && sendLock.current === token) {
            sendLock.current = null;
            setBusy(false);
          }
        }
        return;
      }
      const text = submittedTaskText;
      const carriedMessages = visibleTasks.length === 0 && messages.length > 0 ? messages : null;
      try {
        const target = sendTarget();
        let refs = attachmentRefs.map(({ taskId, fileId }) => ({ taskId, fileId }));
        // 同一对话追问未新传文件时，自动沿用本对话最近一轮可访问附件，避免小竹丢失上文文件。
        if (!files.length && !refs.length && target === boundConversationId) {
          const priorWithFiles = [...visibleTasks].reverse().find(
            t => t.conversationId === boundConversationId && !t.contentRestricted && (t.attachments?.length ?? 0) > 0,
          );
          if (priorWithFiles?.attachments?.length) {
            refs = priorWithFiles.attachments.slice(0, TASK_ATTACHMENT_COUNT).map(file => ({ taskId: priorWithFiles.id, fileId: file.id }));
          }
        }
        atBottomRef.current = true;
        const sent = await cowork.send(text, visibleTasks, target, selectedTaskIntentRefs(filterTaskIntentSources(selected)), files, refs);
        if (sent && live.current === boundScope) {
          if (carriedMessages) setMessages(prev => (prev === carriedMessages ? [] : prev));
          if (isCoworkCurrent()) {
            if (!carriedMessages && messages.length) setMessages([]);
            setInterruptedReplies({});
            voice.followTask(sent);
            clearDraft(boundConversationId, liveConversation.current, submittedDraft);
            if (sent.conversationId && sent.conversationId !== boundConversationId) openConversation(sent.conversationId);
          } else {
            clearDraft(boundConversationId, liveConversation.current, submittedDraft);
          }
        }
      } catch (problem) {
        if (isCoworkCurrent()) setError(formatAssistantErrorMessage(problem, '任务引用格式无效'));
      } finally {
        if (live.current === boundScope && streamGenRef.current === streamGen && sendLock.current === token) {
          sendLock.current = null;
          setBusy(false);
        }
      }
      return;
    }
    const content = (retry ? retry.content : question).trim();
    const sent = retry ? retry.sourceIds : ids;
    if (sendLock.current || busy || !content || !w.workspace?.id || !configuration?.configured || !canChat) return;
    const bound = scope, boundConversationId = conversationId, streamGen = ++streamGenRef.current, controller = new AbortController(), token = Symbol('assistant');
    const isStreamAlive = () => live.current === bound && liveConversation.current === boundConversationId && streamGenRef.current === streamGen && active.current === controller;
    active.current = controller; sendLock.current = token; setBusy(true); setError(''); setAttachmentError('');
    const validAssistantResult = (result: unknown) => isValidAssistantResult(result, sent);
    let streamed = false;
    let streamedText = '';
    let invalidDonePayload = false;
    let idleTimedOut = false;
    const streamKey = 'msg-' + (++msgKeySeqRef.current);
    let headerTimedOut = false;
    const headerTimer = window.setTimeout(() => { headerTimedOut = true; controller.abort(); }, 35_000);
    try {
      let res: Response;
      try {
        res = await raceAbort(
          fetch('/api/mist/workspaces/' + encodeURIComponent(w.workspace.id) + '/assistant', { method: 'POST', signal: controller.signal, headers: { ...getAuthHeaders(), 'Content-Type': 'application/json', 'Accept': 'text/event-stream, application/json', 'X-Bambook-Locale': interfaceLocale() }, credentials: 'include', body: JSON.stringify({ message: content, history: messages.slice(-8).map(m => ({ role: m.role, content: m.content.slice(0, 2000) })), sourceIds: sent }) }),
          controller.signal,
        );
      } catch (headerErr) {
        if (headerTimedOut) throw new Error(uiText('请求响应超时，请稍后重试'));
        throw headerErr;
      }
      if (res.status === 401 && !controller.signal.aborted) requestMistAuthRecheck();
      const contentType = res.headers?.get?.('content-type') || '';
      if (res.ok && contentType.includes('text/event-stream') && res.body?.getReader) {
        window.clearTimeout(headerTimer);
        if (!isStreamAlive()) {
          if (typeof res.body.cancel === 'function') void res.body.cancel().catch(() => {});
          return;
        }
        streamed = true;
        streamedMsgKeysRef.current.add(streamKey);
        setMessages(previous => {
          const assistantPlaceholder = { role: 'assistant' as const, content: '' };
          msgKeyMapRef.current.set(assistantPlaceholder, streamKey);
          return [...previous, { role: 'user' as const, content }, assistantPlaceholder];
        });
        if (!retry) setQuestion('');
        const reader = res.body.getReader(), decoder = new TextDecoder();
        const hasRaf = typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function';
        let deltaRafId: number | null = null;
        let deltaDirty = false;
        const flushStreamed = () => {
          if (!isStreamAlive()) return;
          const snapshot = streamedText;
          setMessages(previous => {
            if (!previous.length) return previous;
            const last = previous[previous.length - 1];
            if (last.role !== 'assistant' || last.content === snapshot) return previous;
            const updated = { ...last, content: snapshot };
            msgKeyMapRef.current.set(updated, getMsgKey(last));
            return [...previous.slice(0, -1), updated];
          });
        };
        const cancelDeltaFrame = () => {
          if (deltaRafId !== null && hasRaf) cancelAnimationFrame(deltaRafId);
          deltaRafId = null;
          deltaDirty = false;
        };
        const onDeltaFrame = () => {
          deltaRafId = null;
          if (!isStreamAlive()) {
            deltaDirty = false;
            return;
          }
          if (deltaDirty) {
            deltaDirty = false;
            flushStreamed();
            deltaRafId = requestAnimationFrame(onDeltaFrame);
          }
        };
        const scheduleDeltaFlush = () => {
          if (!hasRaf) { flushStreamed(); return; }
          if (deltaRafId === null) {
            deltaDirty = false;
            flushStreamed();
            deltaRafId = requestAnimationFrame(onDeltaFrame);
          } else {
            deltaDirty = true;
          }
        };
        const cancelReader = () => { cancelDeltaFrame(); void reader.cancel?.().catch(() => {}); };
        controller.signal.addEventListener('abort', cancelReader, { once: true });
        let buf = '', donePayload: any = null, streamErr = '';
        const processBlock = (block: string) => {
          let eventName = 'message'; const dataLines: string[] = [];
          for (const rawLine of block.split('\n')) {
            const line = rawLine.replace(/\r$/, '');
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (!dataLines.length) return;
          let parsed: any; try { parsed = JSON.parse(dataLines.join('\n')); } catch { return; }
          if (eventName === 'delta' && typeof parsed?.chunk === 'string' && parsed.chunk && isStreamAlive()) {
            streamedText += parsed.chunk;
            scheduleDeltaFlush();
          } else if (eventName === 'done') {
            cancelDeltaFrame();
            donePayload = parsed;
          } else if (eventName === 'error') {
            cancelDeltaFrame();
            streamErr = typeof parsed?.message === 'string' ? parsed.message : '模型调用失败';
          }
        };
        let idleTimer: ReturnType<typeof setTimeout> | undefined;
        const clearIdleTimer = () => {
          if (idleTimer !== undefined) {
            clearTimeout(idleTimer);
            idleTimer = undefined;
          }
        };
        const resetIdleTimer = () => {
          clearIdleTimer();
          idleTimer = setTimeout(() => {
            idleTimedOut = true;
            controller.abort(new Error('连接中断，回复未完成'));
            cancelReader();
          }, SSE_IDLE_TIMEOUT_MS);
        };
        const readChunkWithAbort = () => new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
          if (controller.signal.aborted) { reject(controller.signal.reason ?? new Error('aborted')); return; }
          const onAbort = () => reject(controller.signal.reason ?? new Error('aborted'));
          controller.signal.addEventListener('abort', onAbort, { once: true });
          void reader.read().then(
            result => { controller.signal.removeEventListener('abort', onAbort); resolve(result); },
            err => { controller.signal.removeEventListener('abort', onAbort); reject(err); },
          );
        });
        try {
          resetIdleTimer();
          while (true) {
            const { done, value } = await readChunkWithAbort();
            if (!done) resetIdleTimer();
            const chunk = (value ? decoder.decode(value, { stream: !done }) : '') + (done && !value ? decoder.decode() : '');
            const combined = buf + chunk;
            const holdTrailingCr = !done && combined.endsWith('\r');
            let normalized = (holdTrailingCr ? combined.slice(0, -1) : combined).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
            let idx = normalized.indexOf('\n\n');
            while (idx >= 0) { processBlock(normalized.slice(0, idx)); normalized = normalized.slice(idx + 2); idx = normalized.indexOf('\n\n'); }
            if (done) { if (normalized.trim()) processBlock(normalized); buf = ''; break; }
            buf = holdTrailingCr ? normalized + '\r' : normalized;
          }
        } finally {
          clearIdleTimer();
          cancelDeltaFrame();
          controller.signal.removeEventListener('abort', cancelReader);
        }
        if (idleTimedOut) throw new Error('连接中断，回复未完成');
        if (controller.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        if (streamErr) throw new Error(streamErr);
        if (donePayload === null) throw new Error('连接中断，回复未完成');
        if (!validAssistantResult(donePayload)) { invalidDonePayload = true; throw new Error('助手响应格式无效'); }
        if (isStreamAlive()) {
          setMessages(previous => {
            if (!previous.length) return previous;
            const prevLast = previous[previous.length - 1];
            const updated = { role: 'assistant' as const, content: donePayload.text, sources: donePayload.sources, revision: donePayload.revision, truncated: !!donePayload.truncated };
            msgKeyMapRef.current.set(updated, prevLast ? getMsgKey(prevLast) : streamKey);
            return [...previous.slice(0, -1), updated];
          });
        }
      } else {
        const result = await raceAbort(res.json(), controller.signal).catch(bodyErr => {
          if (headerTimedOut) throw new Error(uiText('请求响应超时，请稍后重试'));
          if (controller.signal.aborted) throw bodyErr;
          return null;
        });
        window.clearTimeout(headerTimer);
        if (!res.ok) throw new Error(result?.error?.message ?? result?.message ?? '助手请求未完成');
        if (!validAssistantResult(result)) throw new Error('助手响应格式无效');
        if (isStreamAlive()) { setMessages(previous => [...previous, { role: 'user', content }, { role: 'assistant', content: result.text, sources: result.sources, revision: result.revision, truncated: !!result.truncated }]); if (!retry) setQuestion(''); }
      }
    } catch (e) {
      if (isStreamAlive()) {
        const aborted = !idleTimedOut && e instanceof Error && e.name === 'AbortError';
        if (streamed && streamedText.trim() && !invalidDonePayload) {
          setMessages(previous => {
            if (!previous.length) return previous;
            const last = previous[previous.length - 1];
            if (last.role !== 'assistant' || last.content === streamedText) return previous;
            const updated = { ...last, content: streamedText };
            msgKeyMapRef.current.set(updated, streamKey);
            return [...previous.slice(0, -1), updated];
          });
          setInterruptedReplies(prev => ({
            ...prev,
            [streamKey]: {
              question: content,
              sourceIds: sent,
              reason: aborted ? 'stopped' : 'disconnected',
              detail: aborted ? undefined : formatAssistantErrorMessage(e, '回复未完成'),
            },
          }));
        } else {
          if (streamed) {
            setMessages(previous => previous.length && previous[previous.length - 1].role === 'assistant' && (!previous[previous.length - 1].content.trim() || invalidDonePayload) ? previous.slice(0, -2) : previous);
            if (!retry && liveConversation.current === boundConversationId) setQuestion(q => q || content);
          }
          if (!aborted) setError(formatAssistantErrorMessage(e, '模型调用失败'));
        }
      }
    } finally { window.clearTimeout(headerTimer); if (active.current === controller) active.current = null; if (live.current === bound && streamGenRef.current === streamGen && sendLock.current === token) { sendLock.current = null; setBusy(false); } }
  };
  const retryBlocked = viewBusy || cowork.loading || !!cowork.error || inCall || !!(question.trim() || selected.length || files.length || attachmentRefs.length);
  const retryTask = (task: AgentTaskView) => {
    if (retryBlocked || sendLock.current || !cowork.available) return;
    if (task.attachments?.length && task.conversationId !== conversationId) return;
    const request = splitRequest(task.instructions).replace(/\n【关联参考记录】(?:\n\[[^\]]+\][^\n]*|\[[^\]]+\][^\n]*)+$/u, '');
    const refs = task.intentRefs ?? [];
    const footer = /\n（引用业务记录：([^\n]+)）$/u.exec(request);
    const sourceLabels = footer?.[1].split('、');
    const rawQuestion = footer ? request.slice(0, footer.index) : request;
    setQuestion(maskPickerText(rawQuestion));
    setSelected(refs.map((ref, i) => ({
      id: ref.kind + ':' + ref.id,
      label: maskPickerText((sourceLabels?.length === refs.length ? sourceLabels[i] : undefined) ?? index.find(record => record.id === ref.id)?.text ?? ref.id),
    })));
    setAttachmentRefs((task.attachments ?? []).map(file => ({ taskId: task.id, fileId: file.id, name: maskPickerText(file.name), size: file.size })));
    setStatusCheck(undefined);
    setError('');
    setAttachmentError('');
    field.current?.focus();
  };
  const canChatRef = React.useRef(canChat);
  canChatRef.current = canChat;
  React.useEffect(() => {
    if (!canChat && !w.saving && editor) {
      draftDialogRevisionRef.current = undefined;
      setEditor(null);
    }
  }, [canChat, w.saving, editor, setEditor]);
  const draft = (content: string) => {
    if (!canChatRef.current) return;
    const openRevision = computeLiveRevision();
    const boundWsScope = activeWorkspaceScopeRef.current;
    const boundEpoch = scopeEpochRef.current;
    draftDialogRevisionRef.current = openRevision;
    const writableOrderOptions = platformOrderOptions(w.state, w.session.hasPermission('relations:read')).filter(opt =>
      !w.state || isOrderWritableInScope(w.state.orders.find(o => o.id === opt.value), w.state, w.workspace?.access, w.session.user?.id || ''),
    );
    setEditor({
      title: '保存可审阅草稿',
      fields: [platformField('title', '标题'), platformField('orderId', '关联订单', 'select', { required: false, options: [{ value: '', label: '不关联订单' }, ...writableOrderOptions] }), platformField('content', '草稿内容', 'textarea')],
      initialValues: { title: '', orderId: '', content },
      submit: async v => {
        if (!canChatRef.current) throw new Error('当前账号没有保存助手草稿的权限');
        if (activeWorkspaceScopeRef.current !== boundWsScope || scopeEpochRef.current !== boundEpoch) {
          throw new Error('页面目标已变更，请重新打开操作');
        }
        const expectedRevision = validRevision(draftDialogRevisionRef.current);
        const cmd = { type: 'platform.assistant.saveDraft' as const, payload: { title: platformStr(v, 'title'), content: platformStr(v, 'content'), orderId: platformStr(v, 'orderId') } };
        try {
          const receipt = await (expectedRevision !== undefined ? w.command(cmd, { expectedRevision }) : w.command(cmd));
          if (activeWorkspaceScopeRef.current === boundWsScope && scopeEpochRef.current === boundEpoch) {
            noteReceiptRevision(receipt, expectedRevision, boundWsScope);
            draftDialogRevisionRef.current = undefined;
          }
          return receipt;
        } catch (err) {
          if (activeWorkspaceScopeRef.current === boundWsScope && scopeEpochRef.current === boundEpoch && isRevisionConflictError(err)) {
            const refreshed = computeLiveRevision();
            if (refreshed !== undefined) draftDialogRevisionRef.current = refreshed;
          }
          throw err;
        }
      },
    });
  };
  const saved = w.platform?.assistantDrafts ?? [];
  const status = cowork.checkingAvailability ? <Pill tone="neutral">{uiText('正在检查任务服务')}</Pill> : taskThreadOffline ? <Pill tone="warn">{uiText("任务服务暂不可用")}</Pill> : configuration?.configured ? <Pill tone="ai">{uiText(configuration.subscription?.connected ? '平台模型已连接' : '服务器模型已配置')}</Pill> : configuration ? <Pill tone="warn">{uiText("模型未连接")}</Pill> : <Pill>{uiText(checking ? '正在读取模型配置' : '尚未核实模型配置')}</Pill>;
  const hint = selected.length ? ui`已引用 ${selected.length} / 12 个来源` : '';
  const running = cowork.all.filter(t => ['queued', 'running', 'waiting_time', 'waiting_condition'].includes(t.state)).length;
  const toggleNav = () => { if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 1100px)').matches) { setNavDrawer(true); return; } setNavOpen(v => { const n = !v; try { localStorage.setItem('mist.xiaozhu.nav', n ? '1' : '0'); } catch { /* 只在本页记住 */ } return n; }); };
  const pendingCommand = w.pending?.command;
  const pendingProposalId = pendingCommand?.type === 'agent.proposal.confirm' || pendingCommand?.type === 'agent.proposal.reject'
    ? pendingCommand.payload.id : undefined;
  const pendingProposalVisible = !!pendingProposalId && proposals.some(proposal => proposal.id === pendingProposalId)
    && visibleTasks.some(task => task.waitingProposalIds.includes(pendingProposalId));
  const refreshProposalTasks = (taskIds: ReadonlyArray<string | undefined>) => {
    const valid = taskIds.filter((tid): tid is string => typeof tid === 'string' && tid.length > 0);
    if (!valid.length || valid.length !== taskIds.length) {
      void cowork.reload();
      return;
    }
    const unique = [...new Set(valid)];
    proposalRefreshRef.current?.abort();
    const controller = new AbortController();
    proposalRefreshRef.current = controller;
    void Promise.all(unique.map(tid => cowork.refreshTask(tid, controller.signal))).catch(() => {
      if (!controller.signal.aborted && live.current === scope) void cowork.reload();
    });
  };
  const decide = async (id: string, confirm: boolean) => {
    if (proposalActionRef.current || w.saving || w.pending || w.pendingCreate || !w.isCurrent()) return;
    const token = {};
    const boundWsScope = activeWorkspaceScopeRef.current;
    const boundEpoch = scopeEpochRef.current;
    const expectedRevision = computeLiveRevision();
    const targetTaskId = (w.state?.agentProposals ?? []).find(p => p.id === id)?.taskId;
    proposalActionRef.current = token;
    try {
      const cmd = { type: confirm ? 'agent.proposal.confirm' as const : 'agent.proposal.reject' as const, payload: { id } };
      const receipt = await (expectedRevision !== undefined ? w.run(cmd, { expectedRevision }) : w.run(cmd));
      if (activeWorkspaceScopeRef.current !== boundWsScope || scopeEpochRef.current !== boundEpoch) return;
      noteReceiptRevision(receipt, expectedRevision, boundWsScope);
      if (live.current !== scope || !w.isCurrent()) return;
      if (liveConversation.current === conversationId) toast(uiText(confirm ? '已确认，小竹继续办理' : '已拒绝'));
      refreshProposalTasks([targetTaskId]);
    } catch (problem) {
      if (activeWorkspaceScopeRef.current === boundWsScope && scopeEpochRef.current === boundEpoch && live.current === scope && liveConversation.current === conversationId
        && !(problem as { mistPendingCommand?: unknown })?.mistPendingCommand)
        toast(problem instanceof Error ? problem.message : '操作未完成，请重试', 'bad');
    } finally {
      if (proposalActionRef.current === token) proposalActionRef.current = null;
    }
  };
  const recoverProposal = async (id: string) => {
    const requestId = w.pending?.requestId;
    if (!requestId || id !== pendingProposalId || proposalActionRef.current || w.saving || !w.isCurrent()) return;
    const token = {};
    const targetTaskId = (w.state?.agentProposals ?? []).find(p => p.id === id)?.taskId;
    proposalActionRef.current = token;
    try {
      const receipt = await w.recover({ requestId, receiptOnly: true });
      if (live.current !== scope || !w.isCurrent()) return;
      if (receipt) refreshProposalTasks([targetTaskId]);
      else if (liveConversation.current === conversationId) setProposalId(id);
    } catch (problem) {
      if (live.current === scope && liveConversation.current === conversationId)
        toast(problem instanceof Error ? problem.message : '操作未完成，请重试', 'bad');
    } finally {
      if (proposalActionRef.current === token) proposalActionRef.current = null;
    }
  };
  const hasThread = useTaskThread ? visibleTasks.length > 0 : messages.length > 0 || busy;
  // 未读：别的对话里有已办完、还没看过的回复。只记在本机；首次载入时把现有对话都记为已看，避免一上来全是未读。
  const seenKey = storageScope ? 'mist.xiaozhu.seen:' + storageScope : '';
  const readSeen = (key: string): Record<string, string> | null => {
    if (!key) return null;
    try {
      const raw = localStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch { return null; }
  };
  const [seenState, setSeenState] = React.useState<{ key: string; map: Record<string, string> | null }>(() => ({ key: seenKey, map: null }));
  const [seenReadyKey, setSeenReadyKey] = React.useState('');
  const prevSeenKeyRef = React.useRef(seenKey);
  React.useEffect(() => { setSeenState({ key: seenKey, map: seenKey ? readSeen(seenKey) : null }); setSeenReadyKey(''); }, [seenKey]);
  React.useEffect(() => {
    if (prevSeenKeyRef.current !== seenKey) { prevSeenKeyRef.current = seenKey; setSeenReadyKey(''); return; }
    if (seenKey && !cowork.loading && showTaskHistory) setSeenReadyKey(seenKey);
  }, [seenKey, cowork.loading, showTaskHistory]);
  React.useEffect(() => {
    if (!seenKey || seenReadyKey !== seenKey || seenState.key !== seenKey || cowork.loading || !showTaskHistory) return;
    setSeenState(old => {
      if (old.key !== seenKey) return old;
      const base = old.map ?? Object.fromEntries(conversations.map(c => [c.id, c.lastAt]));
      const cur = conversations.find(c => c.id === conversationId);
      const next = cur && base[cur.id] !== cur.lastAt ? { ...base, [cur.id]: cur.lastAt } : base;
      if (old.map === null || next !== old.map) {
        try { localStorage.setItem(seenKey, JSON.stringify(Object.fromEntries(Object.entries(next).slice(-300)))); } catch { /* 只在本页记住 */ }
        return { key: seenKey, map: next };
      }
      return old;
    });
  }, [conversations, conversationId, cowork.loading, cowork.available, showTaskHistory, seenKey, seenState.key, seenReadyKey]);
  const seen = seenState.key === seenKey ? seenState.map : null;
  const unread = React.useMemo(() => new Set(seen ? conversations.filter(c => c.id !== conversationId && !c.active && (!seen[c.id] || seen[c.id] < c.lastAt)).map(c => c.id) : []), [seen, conversations, conversationId]);
  const [renaming, setRenaming] = React.useState<string | undefined>(undefined), [removing, setRemoving] = React.useState<string | undefined>(undefined), [removingBusy, setRemovingBusy] = React.useState(false), [removeError, setRemoveError] = React.useState('');
  const rename = (id: string, title: string) => { void meta.save(id, { title }).catch(e => toast(e instanceof Error ? e.message : '未能改名', 'bad')); };
  const remove = async (id: string) => {
    if (removeActionRef.current) return;
    const token = {};
    removeActionRef.current = token;
    setRemovingBusy(true);
    setRemoveError('');
    try {
      await meta.save(id, { hidden: true });
      if (live.current !== scope || removeActionRef.current !== token) return;
      setRemoving(undefined);
      clearDraft(id, liveConversation.current);
      if (id === liveConversation.current) newConversation();
      toast(uiText('已从列表移除'));
    } catch (e) {
      if (live.current === scope && removeActionRef.current === token) {
        const message = e instanceof Error ? e.message : '未能移除';
        setRemoveError(message);
        toast(message, 'bad');
      }
    } finally {
      if (removeActionRef.current === token) {
        removeActionRef.current = null;
        setRemovingBusy(false);
      }
    }
  };
  const returnToLatest = () => {
    const el = scrollRef.current;
    if (!el) return;
    if (getComputedStyle(el).overflowY === 'visible' && end.current?.scrollIntoView) {
      end.current.scrollIntoView({ block: 'start', inline: 'nearest' });
      return;
    }
    el.scrollTo?.({ top: el.scrollHeight, behavior: 'smooth' });
    field.current?.focus({ preventScroll: true });
  };
  // 执行中跟随新步骤；长回答完成后，从提问和第一行读起。
  const follow = () => { const el = scrollRef.current; if (!el) return; const turns = el.querySelectorAll('.mist-xz-turn'), last = turns[turns.length - 1] as HTMLElement | undefined; const bottom = el.scrollHeight - el.clientHeight; if (last && ['queued', 'running'].includes(last.dataset.taskState ?? '')) { el.scrollTop = Math.max(0, bottom); return; } const start = last ? last.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 16 : bottom; el.scrollTop = Math.max(0, Math.min(bottom, start)); };
  const threadKey = visibleTasks.map(t => t.id + t.updatedAt + (t.streamingResult?.length ?? 0)).join() + messages.length + busy;
  React.useEffect(() => {
    if (!originFocus || originFocus.conversationId !== conversationId) return;
    const region = scrollRef.current;
    const turn = Array.from(region?.querySelectorAll<HTMLElement>('[data-task-id]') ?? []).find(node => node.dataset.taskId === originFocus.taskId);
    if (!region || !turn) return;
    // Narrow Mist layouts scroll the document instead of the thread.
    if (getComputedStyle(region).overflowY === 'visible' && typeof turn.scrollIntoView === 'function') turn.scrollIntoView({ block: 'start', inline: 'nearest' });
    else region.scrollTop += turn.getBoundingClientRect().top - region.getBoundingClientRect().top - 16;
    setOriginFocus(undefined);
  }, [originFocus, conversationId, threadKey]);
  React.useEffect(() => { if (!atBottomRef.current) return; if (typeof requestAnimationFrame === 'function') requestAnimationFrame(follow); else follow(); }, [threadKey]);
  // 回答排版、卡片展开等会在渲染后改变高度；停在底部时跟着到底。
  React.useEffect(() => { const el = scrollRef.current, content = el?.firstElementChild; if (!el || !content || typeof ResizeObserver === 'undefined') return; const watch = new ResizeObserver(() => { if (atBottomRef.current) follow(); }); watch.observe(content); return () => watch.disconnect(); }, [hasThread]);
  React.useEffect(() => {
    const region = scrollRef.current, dock = composerDock.current, sentinel = end.current;
    if (!hasThread || !region || !dock || !sentinel || typeof window.matchMedia !== 'function') return;
    const narrow = window.matchMedia('(max-width: 760px)');
    const update = () => {
      if (!narrow.matches) return;
      const visibleEnd = Math.min(dock.getBoundingClientRect().top, window.innerHeight);
      setAtBottom(sentinel.getBoundingClientRect().top <= visibleEnd + 1);
    };
    const resizeMode = () => { if (narrow.matches) update(); else setAtBottom(atBottomRef.current); };
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
    sizes?.observe(region);
    sizes?.observe(dock);
    window.addEventListener('scroll', update, { capture: true, passive: true });
    window.addEventListener('resize', update);
    narrow.addEventListener?.('change', resizeMode);
    update();
    return () => {
      sizes?.disconnect();
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
      narrow.removeEventListener?.('change', resizeMode);
    };
  }, [hasThread]);
  const runningTasks = visibleTasks.filter(t => ['queued', 'running'].includes(t.state) && t.canControl);
  const canStartTaskVoice = canChat && cowork.available && !cowork.loading && !cowork.error && !viewBusy && !inCall;
  const acceptsMainFileDrop = canChat && cowork.available && !viewBusy && !inCall;
  const hasDraggedFiles = (event: React.DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
  React.useEffect(() => {
    if (!acceptsMainFileDrop) setMainDragging(false);
  }, [acceptsMainFileDrop]);
  React.useEffect(() => {
    const resetMainDrag = () => setMainDragging(false);
    window.addEventListener('dragend', resetMainDrag, { capture: true });
    window.addEventListener('drop', resetMainDrag, { capture: true });
    return () => {
      window.removeEventListener('dragend', resetMainDrag, { capture: true });
      window.removeEventListener('drop', resetMainDrag, { capture: true });
    };
  }, []);
  // The composer stop button is only unambiguous for one running task while the composer is idle.
  const composerStopTask = runningTasks.length === 1 && cowork.available && !viewBusy && !inCall && !question.trim() ? runningTasks[0] : undefined;
  const coworkOfflineNotice = !cowork.checkingAvailability && !cowork.available && !cowork.error
    ? (files.length > 0 || attachmentRefs.length > 0)
      ? uiText('任务服务暂不可用，暂不支持发送附件；移除附件后可继续文字提问。')
      : taskThreadOffline
        ? uiText('任务服务暂不可用，历史任务仅可查看；点击新对话可继续文字提问。')
        : configuration?.configured
          ? uiText('任务服务暂不可用，当前仅支持文字问答（附件与语音暂不可用）。')
          : ''
    : '';
  const composer = <XiaozhuComposer value={question} onChange={setQuestion} onSend={() => void send()} onLatest={hasThread && !atBottom ? returnToLatest : undefined} ready={ready} busy={viewBusy} working={!!composerStopTask} stopping={!!composerStopTask && cowork.controls[composerStopTask.id]?.busy} onStop={active.current ? () => active.current?.abort() : composerStopTask ? () => void cowork.cancel(composerStopTask) : undefined} sources={selected} onRemoveSource={toggle} onAttach={() => setPicker(true)} files={files} onAddFiles={cowork.available ? addFiles : undefined} onRemoveFile={index => { setFiles(files.filter((_, i) => i !== index)); setAttachmentError(''); }} attachmentRefs={attachmentRefs.map(ref => restrictedTaskIds.has(ref.taskId) ? { ...ref, name: uiText('原件读取权限已变化') } : { ...ref, name: maskPickerText(ref.name) })} onRemoveAttachmentRef={fileId => { setAttachmentRefs(refs => refs.filter(ref => ref.fileId !== fileId)); setAttachmentError(''); }} voice={voice} voiceAvailable={cowork.available && (!cowork.loading && !cowork.error || inCall)} field={field} placeholder={uiText(canChat ? '问小竹，或交代一件事' : '当前账号无模型助手权限')} disabled={!canChat} />;
  const leftNav = <XiaozhuNav conversations={conversations} activeId={conversationId} onSelect={openConversation} onNew={newConversation} confirmCount={proposals.length} runningCount={running} ruleCount={automationRules.rules.filter(r => r.enabled).length} draftCount={saved.length} onOpenConfirm={() => { setNavDrawer(false); setConfirmOpen(true); }} onOpenTasks={() => { setNavDrawer(false); nav.go('assistant', undefined, { section: 'tasks' }); }} onOpenRules={() => { setNavDrawer(false); setAutomations(true); }} onOpenDrafts={() => { setNavDrawer(false); setDrafts(true); }} unread={unread} renaming={renaming?.startsWith('nav:') ? renaming.slice(4) : undefined} setRenaming={id => setRenaming(id ? 'nav:' + id : undefined)} onRename={rename} onRemove={id => { setRemoveError(''); setRemoving(id); }} hasMore={cowork.hasMore} loadingMore={cowork.loadingMore} moreError={cowork.moreError} onLoadMore={() => void cowork.loadMore()} />;
  const liveBatchProposals = React.useMemo(() => {
    if (!batchProposalIds?.length) return [];
    const byId = new Map((w.state?.agentProposals ?? []).map(p => [p.id, p]));
    return batchProposalIds.map(id => byId.get(id)).filter((p): p is AgentProposal => !!p);
  }, [batchProposalIds, w.state?.agentProposals]);
  const runProposalCommand = async (command: Parameters<typeof w.run>[0], options?: Parameters<typeof w.run>[1]) => {
    const boundWsScope = activeWorkspaceScopeRef.current;
    const boundEpoch = scopeEpochRef.current;
    try {
      const receipt = await w.run(command, options);
      if (activeWorkspaceScopeRef.current === boundWsScope && scopeEpochRef.current === boundEpoch) {
        noteReceiptRevision(receipt, options?.expectedRevision, boundWsScope);
      }
      return receipt;
    } catch (err) {
      const errObj = err as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
      if (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') {
        consumedRevisionRef.current = undefined;
      }
      throw err;
    }
  };
  const activeDialogProposal = proposals.find(p => p.id === proposalId);
  const activeDialogProposalTaskIdRef = React.useRef<string | undefined>(undefined);
  if (activeDialogProposal) activeDialogProposalTaskIdRef.current = activeDialogProposal.taskId;
  else if (!proposalId) activeDialogProposalTaskIdRef.current = undefined;
  return <MistPage><PlatformErrorNotice inlinePending={pendingProposalVisible} /><XiaozhuAutomations key={scope} scopeKey={scope} storageScope={storageScope} open={rulesOpen} onClose={() => { setAutomations(false); setAutomationSeed(''); if (rulesRoute) nav.go('assistant'); }} workspaceId={w.workspace?.id} seed={automationSeed} newRule={newRule} returnRuleId={rulesRoute ? nav.route.id : undefined} canChat={canChat} /><XiaozhuTasks refreshSignal={cowork.tasks.length} open={tasksOpen} onClose={() => nav.go('assistant')} onTaskUpdate={cowork.applyTaskUpdate} /><AgentProposalDialog incomingAccess={w.workspace?.developmentIncomingAccess} referenceAccess={w.workspace?.developmentReferenceAccess} taskClosePlans={w.workspace?.developmentTaskClosePlans} commercialSampleLoanSources={w.workspace?.commercialSampleLoanSources} canConfirmShippingBasis={w.session.hasPermission('products:write')} state={w.state} scopeKey={attachmentScope} onRejection={w.dismissError} proposal={activeDialogProposal} onClose={() => setProposalId('')} revision={effectiveWorkspaceRevision} run={runProposalCommand} pendingRequestId={pendingProposalId === proposalId ? w.pending?.requestId : undefined} pendingDecision={pendingProposalId !== proposalId ? undefined : pendingCommand?.type === 'agent.proposal.reject' ? 'reject' : 'confirm'}
    onReplayOriginal={async requestId => !!await w.recover({ requestId })}
    onRecoverOriginal={async requestId => !!await w.recover({ requestId, receiptOnly: true })} onDone={message => {
      toast(uiText(message));
      const targetTaskId = activeDialogProposalTaskIdRef.current ?? (w.state?.agentProposals ?? []).find(p => p.id === proposalId)?.taskId;
      refreshProposalTasks([targetTaskId]);
    }} />
    <BatchProposalConfirmDialog
      open={!!batchProposalIds?.length}
      proposals={liveBatchProposals}
      state={w.state}
      busy={w.saving || !!w.pending || !!w.pendingCreate}
      onClose={() => setBatchProposalIds(null)}
      run={runProposalCommand}
      getRevision={computeLiveRevision}
      onDone={(message, confirmedIds) => {
        toast(uiText(message));
        window.dispatchEvent(new Event('bambook:agent-task-update'));
        const confirmedSet = new Set(confirmedIds);
        const taskIds = (w.state?.agentProposals ?? []).filter(p => confirmedSet.has(p.id)).map(p => p.taskId);
        refreshProposalTasks(taskIds);
      }}
      onPartialFailure={confirmedIds => {
        if (!confirmedIds.length) return;
        window.dispatchEvent(new Event('bambook:agent-task-update'));
        const confirmedSet = new Set(confirmedIds);
        const taskIds = (w.state?.agentProposals ?? []).filter(p => confirmedSet.has(p.id)).map(p => p.taskId);
        refreshProposalTasks(taskIds);
      }}
      onRecoverOriginal={async targetProposalId => {
        if (!pendingProposalConfirmMatches(w.pending, targetProposalId)) return false;
        const pendingRequestId = w.pending?.requestId;
        if (!pendingRequestId) return false;
        const receipt = await w.recover({ requestId: pendingRequestId, receiptOnly: true });
        return !!receipt && receipt.requestId === pendingRequestId;
      }}
    />
    <Drawer open={navDrawer} onClose={() => setNavDrawer(false)} title={uiText('对话列表')} tone="ai">{leftNav}</Drawer>
    <Drawer open={confirmOpen} onClose={() => setConfirmOpen(false)} title={uiText('待我确认')} tone="ai"><XiaozhuProposalList proposals={proposals} tasks={cowork.all} automationRules={automationRules.rules} onBatchDone={() => void cowork.reload()} onOpen={id => { setConfirmOpen(false); setProposalId(id); }} /></Drawer>
    <Dialog open={!!removing} onClose={() => { if (!removingBusy) { setRemoving(undefined); setRemoveError(''); } }} title={uiText('从列表移除这段对话？')} description={uiText('办理记录和待确认事项仍会保留。')} tone="warn" footer={<><Button variant="quiet" disabled={removingBusy} onClick={() => { setRemoving(undefined); setRemoveError(''); }}>{uiText('取消')}</Button><Button variant="danger" loading={removingBusy} disabled={removingBusy} onClick={() => removing && void remove(removing)}>{uiText('移除')}</Button></>}>
      {removeError ? <Banner tone="bad" title={uiText(removeError)} /> : undefined}
    </Dialog>
    <div className="mist-xz" data-nav={showTaskHistory && navOpen || undefined}>
      {showTaskHistory && navOpen && <aside className="mist-xz-side">{leftNav}</aside>}
      <div
        className="mist-xz-main"
        data-file-drop={mainDragging || undefined}
        onDragEnter={event => {
          if (!hasDraggedFiles(event)) return;
          event.preventDefault();
          if (acceptsMainFileDrop) setMainDragging(true);
        }}
        onDragOver={event => {
          if (!hasDraggedFiles(event)) return;
          event.preventDefault();
          if (event.dataTransfer) {
            try { event.dataTransfer.dropEffect = acceptsMainFileDrop ? 'copy' : 'none'; } catch { /* ignore */ }
          }
          if (acceptsMainFileDrop && !mainDragging) setMainDragging(true);
        }}
        onDragLeave={event => {
          if (!hasDraggedFiles(event)) return;
          const nextTarget = event.relatedTarget as Node | null;
          if (nextTarget && event.currentTarget.contains(nextTarget)) return;
          setMainDragging(false);
        }}
        onDrop={event => {
          if (!hasDraggedFiles(event)) return;
          const alreadyHandled = event.defaultPrevented;
          event.preventDefault();
          setMainDragging(false);
          if (!alreadyHandled && acceptsMainFileDrop) {
            const dropped = Array.from(event.dataTransfer?.files ?? []);
            if (dropped.length) addFiles(dropped);
          }
        }}
      >
        {mainDragging && acceptsMainFileDrop && (
          <div
            data-file-drop-overlay
            aria-hidden
            style={{
              position: 'absolute',
              inset: 12,
              zIndex: 20,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              borderRadius: 'var(--mist-r-lg)',
              background: 'var(--mist-ai-tint)',
              color: 'var(--mist-ai-ink)',
              outline: '2px dashed var(--mist-ai-ink)',
              outlineOffset: -2,
              pointerEvents: 'none',
              fontWeight: 'var(--mist-fw-medium)',
              fontSize: 'var(--mist-text-md)',
            }}
          >
            <Paperclip size={18} />
            <span>{uiText('松手添加附件')}</span>
          </div>
        )}
        <div className="mist-xz-head" style={{ flexWrap: 'wrap', rowGap: 4 }}><h1 className="mist-sr-only">{uiText('小竹')}</h1>{showTaskHistory && <IconButton className="mist-xz-navtoggle" icon={navOpen ? PanelLeftClose : PanelLeftOpen} label={uiText('对话列表')} aria-pressed={navOpen} onClick={toggleNav} />}{!cowork.available && status}{!cowork.available && <IconButton icon={RefreshCw} label={uiText("检查模型配置")} disabled={checking || busy} onClick={() => void check()} />}{cowork.available && hasThread && current && (() => {
          const maskedTitle = maskPickerText(current.title);
          const titleProtected = maskedTitle !== (current.title || '');
          return renaming === 'head:' + current.id && !titleProtected
            ? <span className="mist-xz-headtitle"><TitleEditor initial={maskedTitle} onDone={title => { setRenaming(undefined); if (title) rename(current.id, title); }} /></span>
            : <span className="mist-xz-headtitle"><span title={maskedTitle}>{maskedTitle}</span><ActionMenu icon={ChevronDown} label={uiText('对话操作')} items={[...(!titleProtected ? [{ label: '重命名', icon: PenLine, onSelect: () => setRenaming('head:' + current.id) }] : []), { label: '从列表移除', icon: Trash2, tone: 'bad', onSelect: () => { setRemoveError(''); setRemoving(current.id); } }]} /></span>;
        })()}<span className="mist-spacer" />
          {cowork.available && hasThread && <IconButton className="mist-xz-newicon" icon={SquarePen} label={uiText('新对话')} onClick={newConversation} />}
          {!showTaskHistory && <IconButton icon={FileText} label={uiText('草稿')} count={saved.length || undefined} onClick={() => setDrafts(true)} />}
          {!cowork.available && hasThread && <IconButton icon={SquarePen} label={uiText('新对话')} onClick={newConversation} />}
        </div>
        {!cowork.available && configuration && !configuration.configured && <div className="mist-xz-col mist-xz-banner"><Banner tone="warn" title={uiText("生成模型尚未连接到此公司")}>{uiText(configuration.subscription ? '请平台管理员连接平台模型。' : '服务器未配置可用模型。')}{uiText("仍可引用业务记录并保存文字草稿。")}</Banner></div>}
        {cowork.progressStale && <div className="mist-xz-col mist-xz-banner"><Banner live variant="status" tone="warn" title={uiText("进度暂未更新，正在重试")} /></div>}
        {originTaskId && originStatus && <div className="mist-xz-col mist-xz-banner">
          <Banner variant="status" tone={originStatus === 'loading' ? 'neutral' : 'warn'} title={uiText(originStatus === 'loading' ? '正在查找原对话' : '任务暂时无法核对')}
            actions={originStatus === 'unavailable' ? <><Button onClick={() => setOriginAttempt(value => value + 1)}>{uiText('重试')}</Button>
              <Button variant="quiet" onClick={() => nav.go('assistant', originTaskId, { section: 'tasks' })}>{uiText('打开任务详情')}</Button></> : undefined} />
        </div>}
        {cowork.error && <div className="mist-xz-col mist-xz-banner"><Banner tone="warn" title={uiText("小竹操作未完成")} actions={<Button disabled={cowork.loading} onClick={() => void cowork.reload()}>{uiText("重新读取任务")}</Button>}>{uiText(cowork.error)}</Banner></div>}
        {(cowork.sendError || cowork.hasPendingSubmission && !cowork.loading) && <div className="mist-xz-col mist-xz-banner"><Banner live variant="status" tone="warn" title={uiText(cowork.sendError || '提交结果待核对')} actions={(cowork.hasPendingSubmission || cowork.sendError) ? <>
          {cowork.hasPendingSubmission && <Button disabled={viewBusy || cowork.checkingReceipt} loading={cowork.checkingReceipt} onClick={() => void cowork.checkSubmission()}>{uiText('核对提交结果')}</Button>}
          {cowork.sendError && <Button variant="quiet" onClick={cowork.clearSendError}>{uiText('知道了')}</Button>}
        </> : undefined} /></div>}
        {recoveredSubmission && <div className="mist-xz-col mist-xz-banner"><Banner live variant="status" tone="ok" title={uiText('已找回提交的任务')} /></div>}
        {canChat && cowork.loading && !hasThread ? <div className="mist-xz-scroll"><div className="mist-xz-col mist-xz-loading" role="status" aria-label={uiText('正在读取对话')}><i /><i /><i /><i /></div></div> : hasThread ? <>
          <div className="mist-xz-scroll" ref={scrollRef} onScroll={e => { const el = e.currentTarget, near = el.scrollHeight - el.scrollTop - el.clientHeight < 96; atBottomRef.current = near; setAtBottom(near); }}>
            <div className="mist-xz-col">
              {useTaskThread ? <XiaozhuThread tasks={visibleTasks} currentUserId={w.session.user?.id} onVoiceTask={canStartTaskVoice ? (task, questionId) => void voice.start(task.id, questionId) : undefined} onPreviewAttachment={previewAttachment} onDownloadAttachment={downloadAttachment} controls={cowork.controls} composerStopTaskId={composerStopTask?.id} onReuseAttachment={cowork.available && !viewBusy && !inCall ? reuseAttachment : undefined} index={index} proposals={w.state?.agentProposals ?? []} onOpenFile={fileId => { const file = w.state?.files.find(f => f.id === fileId); if (!file) { toast(uiText('文件已不可见'), 'bad'); return; } void w.downloadFile({ ...file, name: maskPickerText(file.name) }).catch((e: Error) => toast(e.message, 'bad')); }} onAnswer={(t, id, text) => cowork.answer(t, id, text)} onCancel={t => void cowork.cancel(t)} onResume={t => void cowork.resume(t)} onRetry={cowork.available ? retryTask : undefined} retryBlocked={retryBlocked} onCopy={text => { void navigator.clipboard?.writeText(text).then(() => toast(uiText('已复制')), () => toast(uiText('复制失败，请手动选择文字'), 'bad')); }} onDraft={text => draft(text)} onAutomate={text => { setAutomationSeed(text); setAutomations(true); }} onOpenRecord={(view, id, target) => { if (canOpenRecordTarget(view, id, target?.section)) w.go(view, id, target); }} canOpenRecord={(view, id, target) => canOpenRecordTarget(view, id, target?.section)} onProposal={setProposalId} onBatchConfirm={list => setBatchProposalIds(list.map(item => item.id))} onDecide={decide} proposalsBlocked={w.saving || !!w.pending || !!w.pendingCreate} pendingProposalId={pendingProposalId} onRecoverProposal={recoverProposal} />
                : <div className="mist-xz-thread">{messages.map((m, msgIndex) => {
                    const msgKey = getMsgKey(m);
                    const safeContent = maskPickerText(m.content);
                    if (m.role === 'user') return <div key={msgKey} className="mist-xz-turn"><div className="mist-xz-user">{safeContent}</div></div>;
                    const interrupted = interruptedReplies[msgKey];
                    const streamingEmpty = busy && msgIndex === messages.length - 1 && !m.content;
                    const isActiveStream = busy && msgIndex === messages.length - 1;
                    const hasContent = m.content.trim().length > 0;
                    const canOpenAssistantView = (view: string, id?: string, section?: string) => !w.session?.canAccessView || canOpenMistView({ view, id, section }, { canAccessView: w.session.canAccessView, platformOperator: w.session.user?.platformRole === 'platform_admin', hasPermission: w.session.hasPermission, hiddenSections }, false);
                    return <div key={msgKey} className="mist-xz-turn"><XiaozhuTurnShell>{streamingEmpty ? <span className="mist-xz-shimmer" aria-label={uiText("小竹正在回复")}>{uiText('正在思考')}</span> : <XiaozhuResultMarkdown text={safeContent} active={isActiveStream} animate={streamedMsgKeysRef.current.has(msgKey)} index={index} onOpen={(view, id, target) => { if (canOpenAssistantView(view, id, target?.section)) w.go(view, id, target); }} />}{m.truncated && <p className="mist-xz-note">{uiText("回复较长，已截断。可缩小问题范围继续询问。")}</p>}{interrupted && <p className="mist-xz-note" role="status">{interrupted.reason === 'stopped' ? uiText('已停止生成') : `${uiText('连接中断')}：${maskPickerText(uiText(interrupted.detail || '回复未完成'))}`}</p>}
                    <div className="mist-xz-acts">{m.sources?.filter(source => canOpenAssistantView(source.view, source.entityId)).map(source => <Button key={source.id} size="sm" variant="quiet" iconRight={ArrowRight} onClick={() => w.go(source.view, source.entityId)}><span>{maskPickerText(source.label)}</span></Button>)}{interrupted && <Button size="sm" variant="quiet" disabled={busy} onClick={() => void send({ content: interrupted.question, sourceIds: interrupted.sourceIds })}>{uiText('重试此问题')}</Button>}{canChat && hasContent && <Button size="sm" variant="quiet" icon={FileText} onClick={() => draft(safeContent)}>{uiText("保存草稿")}</Button>}</div></XiaozhuTurnShell></div>;
                  })}
                  {busy && messages.at(-1)?.role !== 'assistant' && <div className="mist-xz-turn"><XiaozhuTurnShell><span className="mist-xz-shimmer" aria-label={uiText("小竹正在回复")}>{uiText('正在思考')}</span></XiaozhuTurnShell></div>}</div>}
              <div ref={end} />
            </div>
          </div>
          <div className="mist-xz-dock" ref={composerDock}><div className="mist-xz-col">{error && <Banner tone="bad" title={uiText("助手请求未完成")} actions={<Button size="sm" disabled={busy || !question.trim()} onClick={() => void send()}>{uiText('重新发送')}</Button>}>{formatAssistantErrorNotice(error)}</Banner>}{attachmentError && <Banner live variant="status" tone="warn" title={uiText(attachmentError)} />}{coworkOfflineNotice && <Banner variant="status" tone="warn" title={coworkOfflineNotice} />}{checkedTask && <p className="mist-xz-hint" role="status">{(statusCheck?.named ? maskPickerText(checkedTask.name) : uiText('当前任务')) + ' · ' + uiText(xiaozhuTaskStatusLabel(checkedTask))}</p>}{composer}{hint && <p className="mist-xz-hint">{hint}</p>}</div></div>
        </> : <div className="mist-xz-scroll"><div className="mist-xz-col">{error && <Banner tone="bad" title={uiText("助手请求未完成")} actions={<Button size="sm" disabled={busy || !question.trim()} onClick={() => void send()}>{uiText('重新发送')}</Button>}>{formatAssistantErrorNotice(error)}</Banner>}{attachmentError && <Banner live variant="status" tone="warn" title={uiText(attachmentError)} />}{coworkOfflineNotice && <Banner variant="status" tone="warn" title={coworkOfflineNotice} />}<XiaozhuEmpty name={w.session.user?.displayName} briefHeadline={w.dailyBrief?.brief?.headline} suggestions={xiaozhuSuggestions(w.state, currentRole)} onPick={p => { setQuestion(uiText(p)); field.current?.focus(); }}>{composer}{hint && <p className="mist-xz-hint">{hint}</p>}</XiaozhuEmpty></div></div>}
      </div>
    </div>
    <Drawer open={!!activeStatusChoices} onClose={() => setStatusChoices(undefined)} title={uiText('选择要核对的任务')}>
      {error && <Banner tone="warn" title={uiText(error)} />}
      <div className="mist-chat-picks">{visibleTasks.filter(task => activeStatusChoices?.ids.includes(task.id)).map(task => {
        const safeTaskName = maskPickerText(task.name);
        return (
        <div key={task.id} className="mist-chat-pick">
          <div className="mist-chat-pick-t"><b>{safeTaskName}</b><span>{businessWhen(task.createdAt)}</span></div>
          <Pill>{uiText(xiaozhuTaskStatusLabel(task))}</Pill>
          <Button size="sm" variant="quiet" aria-label={uiText('核对状态') + ' ' + safeTaskName} disabled={viewBusy}
            onClick={() => void checkCurrentTask(task.id, true)}>{uiText('核对状态')}</Button>
        </div>
        );
      })}</div>
    </Drawer>
    <Drawer open={picker} onClose={() => setPicker(false)} title={uiText("引用资料")}>
      <Toolbar>
        <Select aria-label={uiText("检索对象")} value={kind} options={[
          { value: 'attachments', label: '对话附件' },
          { value: 'orders', label: '订单' },
          { value: 'customers', label: '客户' },
          { value: 'suppliers', label: '供应商' },
          { value: 'products', label: '产品档案' },
          { value: 'quotations', label: '报价' },
          { value: 'purchases', label: '采购' },
          { value: 'productions', label: '生产' },
          { value: 'qcTasks', label: '质检任务' },
          { value: 'stock', label: '库存批次' },
          { value: 'shipments', label: '出运' },
          { value: 'shippingPlans', label: '出运计划' },
          { value: 'developments', label: '开发案' },
          { value: 'fabricCostStandards', label: '面料核价标准' },
          { value: 'invoices', label: '发票' },
          { value: 'risks', label: '风险' },
        ]} onChange={e => { setKind(e.target.value); setQuery(''); }} />
        <TextInput aria-label={uiText(pickingAttachments ? '附件文件名' : '业务关键词')} placeholder={uiText(pickingAttachments ? '附件文件名' : '编号、客户或状态')} value={query} onChange={e => setQuery(e.target.value)} />
      </Toolbar>
      {pickingAttachments && attachmentError === attachmentLimitKey && <Banner tone="warn" title={attachmentLimitMessage} />}
      {pickingAttachments ? <>{attachmentChoices.size ? <div className="mist-chat-picks">{[...attachmentChoices.values()].map(({ task, file }) => {
        const on = attachmentRefs.some(ref => ref.fileId === file.id);
        const safeFileName = maskPickerText(file.name);
        const safeTaskName = maskPickerText(task.name);
        return <div key={file.id} className="mist-chat-pick" data-on={on || undefined}>
          <div className="mist-chat-pick-t"><b>{safeFileName}</b><span>{safeTaskName}</span></div>
          <PreviewOriginal name={safeFileName} onPreview={() => previewAttachment(task, file)} />
          <DownloadOriginal name={safeFileName} onDownload={() => downloadAttachment(task, file)} />
          <Button size="sm" variant={on ? 'secondary' : 'ai'} aria-pressed={on} aria-label={`${uiText(on ? '移除附件' : '引用附件')} ${safeFileName}`} disabled={viewBusy || !on && !cowork.available}
            onClick={() => { if (on) { setAttachmentRefs(refs => refs.filter(ref => ref.fileId !== file.id)); setAttachmentError(''); } else reuseAttachment(task, file); }}>{uiText(on ? '移除附件' : '加入问题')}</Button>
        </div>;
      })}</div> : <EmptyState title={uiText(cowork.loading ? '正在读取对话' : cowork.hasMore ? '已加载的对话中没有匹配附件' : query.trim() ? '没有匹配的附件' : '此对话暂无附件')} compact />}
        {cowork.hasMore && <XiaozhuMoreHistory loading={cowork.loadingMore} error={cowork.moreError} onLoad={() => void cowork.loadMore()} />}
      </>
        : w.loading ? <EmptyState title={uiText("正在读取业务记录")} compact /> : data.length ? <div className="mist-chat-picks">{data.map(r => { const on = ids.includes(r.id); const canOpenSource = !w.session?.canAccessView || canOpenMistView({ view: r.view, id: r.entityId }, { canAccessView: w.session.canAccessView, platformOperator: w.session.user?.platformRole === 'platform_admin', hasPermission: w.session.hasPermission, hiddenSections }, false); return <div key={r.id} className="mist-chat-pick" data-on={on || undefined}><div className="mist-chat-pick-t"><b>{r.label}</b><span>{r.detail}</span></div>{canOpenSource && <Button size="sm" variant="quiet" onClick={() => w.go(r.view, r.entityId)}>{uiText("打开来源")}</Button>}<Button size="sm" variant={on ? 'secondary' : 'ai'} aria-pressed={on} aria-label={`${uiText(on ? '移除来源' : '加入问题')} ${r.label}`} disabled={viewBusy || (!on && selected.length >= 12)} onClick={() => toggle(r)}>{uiText(on ? '移除来源' : '加入问题')}</Button></div>; })}</div> : <EmptyState title={uiText(canReadSource ? '没有匹配的记录' : '无权查看此类记录')} description={uiText(canReadSource ? '调整检索对象或关键词后再试。' : '请切换检索对象，或联系管理员开通查看权限。')} compact />}
    </Drawer>
    <Drawer open={drafts} onClose={() => setDrafts(false)} title={uiText("已保存草稿")} sub={uiText("审阅后保存的回复，尚未执行任何业务操作。")} footer={canChat ? <Button icon={FileText} onClick={() => { setDrafts(false); draft(''); }}>{uiText("新建草稿")}</Button> : undefined}>
      {saved.length ? <div className="mist-chat-picks">{saved.map(d => <div key={d.id} className="mist-chat-draft"><b>{maskPickerText(d.title)}</b><p className="mist-chat-text">{maskPickerText(d.content)}</p><div className="mist-row" style={{ flexWrap: 'wrap' }}>{d.orderId && <PlatformSourceOrder id={d.orderId} />}<span className="mist-note">{d.createdAt.slice(0, 10)}{uiText(" · 尚未执行")}</span></div></div>)}</div> : <EmptyState title={uiText("尚无草稿")} description={uiText("在小竹的回复下点“保存草稿”即可留存。")} compact />}
    </Drawer>
    {previewTask && previewFile && <FilePreview key={previewTask.id} cacheScope={`${attachmentScope}|${previewTask.id}`} files={previewFiles} index={previewIndex} initialPdfPage={taskPreview?.pdfPage}
      onIndex={index => setTaskPreview({ scope: attachmentScope, taskId: previewTask.id, fileId: previewFiles[index].id })}
      onClose={() => setTaskPreview(undefined)}
      load={loadPreviewAttachment}
      onDownload={file => w.downloadTaskAttachment(previewTask.id, { ...(file as TaskAttachment), name: maskPickerText(file.name) })} />}
    <ModuleEditorDialog spec={editor} onClose={() => { draftDialogRevisionRef.current = undefined; setEditor(null); }} />
  </MistPage>;
}
