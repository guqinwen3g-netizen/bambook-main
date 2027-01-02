import { interfaceLocale, uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import {businessDate,businessNow} from '../../runtime/businessClock';
/** 报价管理：成衣 / 面料两个板块分开；阶段流水线 + 报价单详情（版本链、审批、发送与客户反馈、转订单）。所有对外事实都登记真实依据。 */
import React from 'react';
import { Ban, Building2, CheckCircle2, CopyPlus, Download, FileText, Printer, Pencil, Plus, SearchX, Send, ShoppingBag, ThumbsDown, ThumbsUp, TimerOff, Undo2 } from 'lucide-react';
import { Banner, Button, Card, Checkbox, Checklist, DataTable, Dialog, Dropdown, EmptyState, Facts, Field, FormGrid, MistPage, Mono, ObjectCell, PageHeader, Pagination, Pill, Pipeline, SearchField, Select, Tabs, TextInput, Timeline, Toolbar, UploadZone, useToast, type Column, type Tone, TextLink } from '../../../../../components/mist';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import { developmentDomain } from '../../../../../server/src/shared/mistDevelopmentDomain';
import { marketBusinessDate, quotationConversionBlockerText, quotationConversionBlockers, quotationNeedsApproval, quoteLineFamily, quotationVersions, type MarketQuotation } from '../../../../../server/src/shared/mistMarket';
import { relationHoldReason } from '../../../../../server/src/shared/mistRelationHold';
import { quoteMoqStatus, quoteSpecItems } from '../../../../../server/src/shared/mistQuotationSpecs';
import { lineBelowMarginFloor, quoteLineMarginPercent } from '../../../../../server/src/shared/mistQuotationMarginFloor';
import { quotationConversionComplete, quotationConversionStarted, quotationConvertedOrders, quotationPendingLines, quoteLineConversionStatus, quoteLineConversionText } from '../../../../../server/src/shared/mistQuotationLineConversion';
import { quotationDocumentBlocker, quotationDocuments, quotationFormalDocumentBlocker } from '../../../../../server/src/shared/mistQuotationDocument';
import { getAuthHeaders } from '../../../../../services/authHeaders';
import { useMistWorkspace } from '../../runtime/workspace';
import { useOptionalMistReviews } from '../../runtime/reviews';
import { requestMistAuthRecheck, useMistSession, useOptionalMistSession } from '../../runtime/auth';
import { withRequestDeadline } from '../../runtime/requestDeadline';
import { preferredDomain, rememberPreferredDomain } from '../../runtime/domainPreference';
import { defaultMemberId, memberSelectOptions, workspaceMembers } from '../../runtime/members';
import { useNav } from '../../nav';
import { View } from '../../../../../types';
import { composeIntentScope, setComposeIntent } from '../../runtime/composeIntent';
import { ModuleEditorDialog, downloadModuleCsv, type ModuleEditorSpec } from './ModuleWorkbench';
import { useRouteDraft } from './useRouteDraft';
import { useUnsavedGuard } from './useUnsavedGuard';
import { isRevisionConflictError, maxValidRevision } from './useRevisionLock';
import { ActionBar, DetailBlock, DetailBody, ListDetail, ListDetailPage, PreviewSummary, formatDisplayAmount, shortWhen, useListDetailRoute } from './pageKit';
import { FileName, PreviewButton } from '../../runtime/files';
import { usePdfPreviewPrint } from '../../runtime/pdfPreviewPrint';
import { businessWhen } from './pageKit';
import { FailureNotice } from '../../runtime/FailureNotice';
import { LinkedEmailsBlock } from './LinkedEmailsBlock';
import { OptionInput } from '../OptionInput';
import { ConfirmationEmailPicker } from '../ConfirmationEmailPicker';
import { seasonOptions, splitIncoterm } from '../../runtime/tradeOptions';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { FabricCostSnapshotDetailCard } from './FabricCostingPanel';

/** 报价金额是十进制字符串；只在显示时加千分位，导出与计算仍用原值。 */
const quoteMoney = (value: string) => { const n = Number(value); return value && Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : value; };
const formatQtyUnit = (qty: string | number, unit?: string | null) => {
  const label = uiUnit(unit);
  return label ? `${qty} ${label}` : String(qty);
};
const convertDraftSnapshot = (draft: {
  selectedLines: Record<string, boolean>;
  type: QuoteDomain;
  tradeScope: 'export' | 'domestic';
  season: string;
  due: string;
  ownerId: string;
  poNumber: string;
  confirmationFileIds: string[];
  confirmationEmailIds: string[];
}) => JSON.stringify({
  selectedLines: Object.keys(draft.selectedLines).sort().map(id => [id, !!draft.selectedLines[id]]),
  type: draft.type,
  tradeScope: draft.tradeScope,
  season: draft.season,
  due: draft.due,
  ownerId: draft.ownerId,
  poNumber: draft.poNumber,
  confirmationFileIds: draft.confirmationFileIds,
  confirmationEmailIds: draft.confirmationEmailIds,
});

export type QuoteDomain = 'garment' | 'fabric';
export type QuoteStage = 'draft' | 'pending' | 'sent' | 'accepted' | 'closed' | 'converted';
type StageFilter = 'all' | QuoteStage;
type FlagFilter = 'all' | 'expiring' | 'overdue' | 'belowCost' | 'returned' | 'superseded';

export const QUOTE_STAGE_LABEL: Record<QuoteStage, string> = { draft: '草稿', pending: '待审批', sent: '已发送', accepted: '客户接受', closed: '未接受 / 已失效', converted: '已转单' };
const STAGE_TONE: Record<QuoteStage, Tone> = { draft: 'neutral', pending: 'warn', sent: 'accent', accepted: 'ok', closed: 'neutral', converted: 'ok' };
const NEAR_DAYS = 7;

/** 报价所属板块：按条目引用的产品档案或开发案判断；面料条目优先归入面料板块。 */
export function quotationDomain(state: MistState | null, q: MarketQuotation): QuoteDomain {
  for (const line of q.lines) {
    const product = state?.market.products.find(p => p.id === line.productId);
    if (product?.category === 'fabric') return 'fabric';
    if (!product && line.sourceDevId) { const dev = state?.devs.find(d => d.id === line.sourceDevId); if (dev && developmentDomain(dev.values) === 'fabric') return 'fabric'; }
  }
  return 'garment';
}
export function quotationStage(q: MarketQuotation): QuoteStage {
  if (quotationConversionComplete(q)) return 'converted';
  if (q.status === 'Accepted') return 'accepted';
  if (q.status === 'Sent') return 'sent';
  if (q.status === 'Rejected' || q.status === 'Expired' || q.status === 'Voided') return 'closed';
  return q.approval?.status === 'pending' ? 'pending' : 'draft';
}
const STAGE_ORDER: Record<QuoteStage, number> = { pending: 0, draft: 1, sent: 2, accepted: 3, converted: 4, closed: 5 };
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);
function quotationFlagsWithNext(q: MarketQuotation, day: string, next: MarketQuotation | undefined, canSeeMarginSignal = true) {
  const stage = quotationStage(q), flags: Array<{ key: Exclude<FlagFilter, 'all'> | 'approvalRequired'; label: string; tone: Tone }> = [];
  const open = stage === 'draft' || stage === 'pending' || stage === 'sent';
  if (open && q.validUntil < day) flags.push({ key: 'overdue', label: '已过有效期', tone: 'bad' });
  else if (open && daysBetween(day, q.validUntil) <= NEAR_DAYS) flags.push({ key: 'expiring', label: ui`${daysBetween(day, q.validUntil)} 天后到期`, tone: 'warn' });
  const allowMarginSignal = canSeeMarginSignal && !q.costMasked && !q.lines.some(l => l.costMasked);
  if ((stage === 'draft' || stage === 'pending') && quotationNeedsApproval(q) && q.approval?.status !== 'approved') {
    flags.push(allowMarginSignal ? { key: 'belowCost', label: '低于成本或成本待核', tone: 'warn' } : { key: 'approvalRequired', label: '待业务审批', tone: 'warn' });
  }
  if (q.approval?.status === 'rejected' && stage === 'draft') flags.push({ key: 'returned', label: '审批退回', tone: 'bad' });
  if (next) flags.push({ key: 'superseded', label: `已有新版本 ${next.code}`, tone: 'neutral' });
  return flags;
}
export function quotationFlags(all: MarketQuotation[], q: MarketQuotation, day: string, canSeeMarginSignal = true) {
  return quotationFlagsWithNext(q, day, all.find(x => x.previousId === q.id && x.status !== 'Voided'), canSeeMarginSignal);
}
const margin = (price: string, cost: string) => quoteLineMarginPercent(price, cost);
const version = (q: MarketQuotation) => 'V' + (q.revision || 1);
// 审批通过后报价回到草稿等待发送；列表与详情一致标明“已批准待发送”，避免业务员误以为仍需审批。
export const quotationStageLabel = (q: MarketQuotation) => { const s = quotationStage(q); return s === 'closed' ? (q.status === 'Voided' ? '已作废' : q.status === 'Expired' ? '已失效' : '客户未接受') : s === 'draft' && q.approval?.status === 'approved' ? '已批准待发送' : QUOTE_STAGE_LABEL[s]; };

export type QuotationWorkbenchProps = {
  onCreate: () => void;
  onEdit: (q: MarketQuotation) => void;
  onRevise: (q: MarketQuotation) => void;
  attachments: (q: MarketQuotation, locked: boolean) => React.ReactNode;
  history: (id: string) => React.ReactNode;
};

const PAGE_SIZE = 20;
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

export function QuotationWorkbench({ onCreate, onEdit, onRevise, attachments, history }: QuotationWorkbenchProps) {
  useInterfaceLanguage();
  const { state, run, error, refresh, loading, saving, pending, pendingCreate, uploadFile, downloadFile, readFile, fileUrl, workspace: activeWorkspace, getLiveRevision } = useMistWorkspace(), session = useMistSession(), { go, route } = useNav(), toast = useToast();
  const quoteScopeKey = `${session.sessionKey}:${activeWorkspace?.id || ''}`;
  const quoteScopeRef = React.useRef(quoteScopeKey);
  const scopeEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const actionLockRef = React.useRef(false);
  const printAbortRef = React.useRef<Set<AbortController>>(new Set());
  const abortPendingPrints = React.useCallback(() => {
    for (const controller of printAbortRef.current) controller.abort();
    printAbortRef.current.clear();
  }, []);
  if (quoteScopeRef.current !== quoteScopeKey) {
    quoteScopeRef.current = quoteScopeKey;
    scopeEpochRef.current += 1;
    actionLockRef.current = false;
    abortPendingPrints();
  }
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scopeEpochRef.current += 1;
      actionLockRef.current = false;
      abortPendingPrints();
    };
  }, [abortPendingPrints]);
  const routeIdRef = React.useRef(route.id || '');
  routeIdRef.current = route.id || '';
  const isScopeCurrent = (boundScope: string, boundEpoch: number) =>
    mountedRef.current && quoteScopeRef.current === boundScope && scopeEpochRef.current === boundEpoch;
  const pdfPreviewScopeKey = `${quoteScopeKey}\0${route.id || ''}`;
  const pdfPreview = usePdfPreviewPrint(pdfPreviewScopeKey);
  const members = workspaceMembers(activeWorkspace, state, session.user);
  const [domainChoice, setDomainChoice] = React.useState<QuoteDomain | null>(null), [stageFilter, setStageFilter] = React.useState<StageFilter>('all'), [flagFilter, setFlagFilter] = React.useState<FlagFilter>('all'), [query, setQuery] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [picked, setPicked] = React.useState<string | null>(route.id || null), [drawer, setDrawer] = React.useState(!!route.id);
  const [dialog, setDialog] = useRouteDraft<(ModuleEditorSpec & { requiredPerm?: 'write' | 'approve' | 'order' }) | null>(null), [convertState, setConvertState] = useRouteDraft<{ quotation: MarketQuotation; revision?: number } | null>(null), [failure, setFailure] = useRouteDraft('');
  React.useEffect(() => { setDialog(null); setConvertState(null); setFailure(''); }, [quoteScopeKey]);
  type RevisionBox = { current: number | undefined };
  const renderedRevision = validRevision(activeWorkspace?.revision);
  const liveRevisionSourceRef = React.useRef({ getLiveRevision, renderedRevision });
  liveRevisionSourceRef.current = { getLiveRevision, renderedRevision };
  const readLiveRevision = () => {
    const src = liveRevisionSourceRef.current;
    const fromGetter = validRevision(src.getLiveRevision?.());
    const fromProp = src.renderedRevision;
    if (fromGetter !== undefined && fromProp !== undefined) return Math.max(fromGetter, fromProp);
    return fromGetter ?? fromProp;
  };
  const runWithRevision = async (command: Parameters<typeof run>[0], expectedRevision?: RevisionBox | number) => {
    const boundScope = quoteScopeRef.current;
    const boundEpoch = scopeEpochRef.current;
    const box: RevisionBox | null = typeof expectedRevision === 'object' && expectedRevision !== null ? expectedRevision : null;
    const rev = validRevision(box ? box.current : expectedRevision);
    try {
      return await (rev !== undefined ? run(command, { expectedRevision: rev }) : run(command));
    } catch (err) {
      if (box && isRevisionConflictError(err) && isScopeCurrent(boundScope, boundEpoch)) {
        const refreshed = readLiveRevision();
        if (refreshed !== undefined) box.current = refreshed;
      }
      throw err;
    }
  };
  const full = useListDetailRoute();
  const prevRouteIdRef = React.useRef(route.id);
  React.useEffect(() => {
    const prevId = prevRouteIdRef.current;
    prevRouteIdRef.current = route.id;
    if (prevId !== route.id) abortPendingPrints();
    if (route.id) {
      setPicked(route.id); setDrawer(true); setDomainChoice(null);
    } else if (prevId) {
      setPicked(null); setDrawer(false);
    }
  }, [route.id, abortPendingPrints]);
  const day = marketBusinessDate(businessNow());
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const canSeeMarginSignal = session.hasPermission('sensitive:profit') && session.hasPermission('sensitive:cost');
  const hiddenCounterparties = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskQuoteText = React.useCallback(
    (raw?: string) => (raw && hiddenCounterparties.length ? replaceHiddenCounterpartyNames(raw, hiddenCounterparties) : (raw || '')),
    [hiddenCounterparties],
  );
  const stripQuoteHiddenForSearch = React.useCallback(
    (raw?: string) => stripHiddenCounterpartyNames(raw, hiddenCounterparties, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [hiddenCounterparties, canReadCustomers, canReadSuppliers],
  );
  React.useEffect(() => {
    if (!canSeeMarginSignal && flagFilter === 'belowCost') setFlagFilter('all');
  }, [canSeeMarginSignal, flagFilter]);
  const all = state?.market.quotations || [];
  const quoteIndex = React.useMemo(() => {
    const quotations = state?.market.quotations || [];
    const customerNameById = new Map<string, string>();
    for (const c of state?.customers || []) {
      if (!customerNameById.has(c.id)) customerNameById.set(c.id, c.name);
    }
    const productById = new Map<string, MistState['market']['products'][number]>();
    for (const p of state?.market.products || []) {
      if (!productById.has(p.id)) productById.set(p.id, p);
    }
    const devDomainById = new Map<string, QuoteDomain>();
    for (const d of state?.devs || []) {
      if (!devDomainById.has(d.id)) devDomainById.set(d.id, developmentDomain(d.values));
    }
    const nextVersionById = new Map<string, MarketQuotation>();
    for (const q of quotations) {
      if (q.previousId && q.status !== 'Voided' && !nextVersionById.has(q.previousId)) {
        nextVersionById.set(q.previousId, q);
      }
    }
    const domainById = new Map<string, QuoteDomain>();
    const stageById = new Map<string, QuoteStage>();
    const flagsById = new Map<string, ReturnType<typeof quotationFlags>>();
    const searchTextById = new Map<string, string>();
    const quotationById = new Map<string, MarketQuotation>();
    let garmentCount = 0;
    let fabricCount = 0;
    for (const q of quotations) {
      if (!quotationById.has(q.id)) quotationById.set(q.id, q);
      let d: QuoteDomain = 'garment';
      for (const line of q.lines) {
        const product = productById.get(line.productId);
        if (product?.category === 'fabric') { d = 'fabric'; break; }
        if (!product && line.sourceDevId && devDomainById.get(line.sourceDevId) === 'fabric') { d = 'fabric'; break; }
      }
      domainById.set(q.id, d);
      if (d === 'fabric') fabricCount++; else garmentCount++;
      stageById.set(q.id, quotationStage(q));
      flagsById.set(q.id, quotationFlagsWithNext(q, day, nextVersionById.get(q.id), canSeeMarginSignal));
      const cname = canReadCustomers ? (customerNameById.get(q.customerId) || '未知客户') : '';
      searchTextById.set(q.id, `${q.code} ${cname} ${stripQuoteHiddenForSearch(q.season)} ${stripQuoteHiddenForSearch(q.deliveryTerms)} ${q.lines.map(l => stripQuoteHiddenForSearch(l.name) + ' ' + stripQuoteHiddenForSearch(l.style)).join(' ')}`.toLowerCase());
    }
    return { customerNameById, nextVersionById, domainById, stageById, flagsById, searchTextById, quotationById, garmentCount, fabricCount };
  }, [state?.market.quotations, state?.customers, state?.market.products, state?.devs, day, canReadCustomers, canSeeMarginSignal, stripQuoteHiddenForSearch]);
  const customerName = (id: string) => canReadCustomers ? (quoteIndex.customerNameById.get(id) || '未知客户') : uiText('已隐藏');
  const routed = route.id ? quoteIndex.quotationById.get(route.id) : undefined;
  const domainOf = (q: MarketQuotation) => quoteIndex.domainById.get(q.id) ?? quotationDomain(state, q);
  const domain: QuoteDomain = domainChoice || (routed ? domainOf(routed) : undefined) || preferredDomain({ userId: session.user?.id, workspaceId: activeWorkspace?.id, state }) || (quoteIndex.garmentCount > 0 || quoteIndex.fabricCount === 0 ? 'garment' : 'fabric');
  // mar23：从客户页进入时只看该客户的报价，可清除。
  const [customerOnly, setCustomerOnly] = React.useState(route.customerId || '');
  React.useEffect(() => { setCustomerOnly(route.customerId || ''); }, [route.customerId]);
  const domainRows = React.useMemo(
    () => all.filter(q => (quoteIndex.domainById.get(q.id) ?? quotationDomain(state, q)) === domain && (!customerOnly || q.customerId === customerOnly)),
    [all, state, quoteIndex, domain, customerOnly],
  );
  const needle = query.trim().toLowerCase();
  const searched = React.useMemo(
    () => domainRows.filter(q => (!needle || (quoteIndex.searchTextById.get(q.id) || '').includes(needle)) && (flagFilter === 'all' || (quoteIndex.flagsById.get(q.id) || []).some(f => f.key === flagFilter))),
    [domainRows, needle, flagFilter, quoteIndex],
  );
  const stageCounts = React.useMemo(() => {
    const counts: Record<StageFilter, number> = { all: searched.length, draft: 0, pending: 0, sent: 0, accepted: 0, converted: 0, closed: 0 };
    for (const q of searched) counts[quoteIndex.stageById.get(q.id) ?? quotationStage(q)]++;
    return counts;
  }, [searched, quoteIndex]);
  const stageCount = (s: StageFilter) => stageCounts[s];
  const rows = React.useMemo(
    () => searched.filter(q => stageFilter === 'all' || (quoteIndex.stageById.get(q.id) ?? quotationStage(q)) === stageFilter)
      .sort((a, b) => STAGE_ORDER[quoteIndex.stageById.get(a.id) ?? quotationStage(a)] - STAGE_ORDER[quoteIndex.stageById.get(b.id) ?? quotationStage(b)] || a.validUntil.localeCompare(b.validUntil) || a.code.localeCompare(b.code)),
    [searched, stageFilter, quoteIndex],
  );
  const pageFilterKey = `${quoteScopeKey}\0${domain}\0${stageFilter}\0${flagFilter}\0${query}\0${customerOnly}`;
  const prevPageFilterKeyRef = React.useRef(pageFilterKey);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE)), currentPage = Math.min(page, pages), pageRows = rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  React.useEffect(() => {
    if (prevPageFilterKeyRef.current !== pageFilterKey) {
      prevPageFilterKeyRef.current = pageFilterKey;
      setPage(1);
    } else if (page > pages) {
      setPage(pages);
    }
  }, [pageFilterKey, page, pages]);
  const selected = rows.find(q => q.id === picked) || (picked ? domainRows.find(q => q.id === picked) : undefined);
  const can = session.hasPermission('quotations:write'), canOrder = session.hasPermission('orders:write'), canConvert = canOrder && session.hasPermission('quotations:convert'), canApprove = session.hasPermission('quotations:approve'), me = session.user?.id || '';
  const liveQuoteRef = React.useRef({ state, can, canApprove, canOrder, canConvert });
  liveQuoteRef.current = { state, can, canApprove, canOrder, canConvert };
  const canOpenOrdersView = session.canAccessView?.(View.Orders) !== false;
  React.useEffect(() => {
    if (!dialog || saving) return;
    const allowed = dialog.requiredPerm === 'approve' ? canApprove : dialog.requiredPerm === 'order' ? canOrder : can;
    if (!allowed) setDialog(null);
  }, [dialog, saving, can, canApprove, canOrder, setDialog]);
  React.useEffect(() => {
    if (saving) return;
    if (!canConvert && convertState) setConvertState(null);
  }, [saving, canConvert, convertState, setConvertState]);
  const locked = saving || !!pending || !!pendingCreate;
  const pick = (q: MarketQuotation) => { setPicked(q.id); setDrawer(true); const { view, id: _id, ...target } = route; go(view, q.id, target, { keepScroll: true }); };
  const changeDomain = (value: QuoteDomain) => { setDomainChoice(value); rememberPreferredDomain(value, { userId: session.user?.id, workspaceId: activeWorkspace?.id }); setStageFilter('all'); setPicked(null); };
  const act = async (work: () => Promise<unknown>) => {
    if (!mountedRef.current || actionLockRef.current) return;
    const boundScope = quoteScopeRef.current;
    const boundEpoch = scopeEpochRef.current;
    actionLockRef.current = true;
    setFailure('');
    try {
      await work();
    } catch (e) {
      const isAbortError = typeof e === 'object' && e !== null && 'name' in e && (e as { name?: unknown }).name === 'AbortError';
      if (isScopeCurrent(boundScope, boundEpoch) && !isAbortError) {
        setFailure(e instanceof Error ? e.message : String(e));
      }
    } finally {
      if (scopeEpochRef.current === boundEpoch) actionLockRef.current = false;
    }
  };
  const evidenceSpec = (q: MarketQuotation, next: MarketQuotation['status'], initialRevision = readLiveRevision()): ModuleEditorSpec => {
    const revBox: RevisionBox = { current: initialRevision };
    return {
    title: next === 'Sent' ? `登记 ${q.code} 已发送给客户` : next === 'Accepted' ? `登记客户接受 ${q.code}` : next === 'Rejected' ? `登记客户未接受 ${q.code}` : `标记 ${q.code} 已失效`,
    submitLabel: '登记',
    // ord22：多条目报价登记客户接受时逐条勾选，未勾选的条目记为客户未接受。
    initialValues: { evidence: '', ...(next === 'Accepted' && q.lines.length > 1 ? Object.fromEntries(q.lines.map(l => ['accept:' + l.id, true])) : {}) },
    fields: [...(next === 'Accepted' && q.lines.length > 1 ? q.lines.map(l => ({ key: 'accept:' + l.id, label: `${maskQuoteText(l.name)} · ${l.qty} ${l.unit} × ${l.price}`, type: 'checkbox' as const })) : []), { key: 'evidence', label: next === 'Sent' ? '发送方式与对象' : '客户反馈或依据', type: 'textarea' as const, required: true }],
    submit: v => {
      const live = liveQuoteRef.current;
      if (!live.can) throw new Error('当前账号没有报价维护权限');
      const liveQ = live.state?.market.quotations.find(row => row.id === q.id);
      const expectedStatus = next === 'Sent' ? 'Draft' : 'Sent';
      if (live.state && (!liveQ || liveQ.status !== expectedStatus)) {
        throw new Error('报价状态已更新，请重新打开后核对');
      }
      const picked = next === 'Accepted' && q.lines.length > 1 ? q.lines.filter(l => v['accept:' + l.id] === true).map(l => l.id) : undefined;
      if (picked && !picked.length) throw new Error('请至少勾选一个客户接受的条目');
      return runWithRevision({ type: 'market.quotation.status', payload: { id: q.id, status: next, evidence: String(v.evidence ?? ''), ...(picked && picked.length < q.lines.length ? { acceptLineIds: picked } : {}) } }, revBox);
    },
    };
  };
  const decideSpec = (q: MarketQuotation, decision: 'approved' | 'rejected', initialRevision = readLiveRevision()): ModuleEditorSpec & { requiredPerm: 'approve' } => {
    const revBox: RevisionBox = { current: initialRevision };
    return {
    requiredPerm: 'approve',
    title: decision === 'approved' ? `批准报价 ${q.code}` : `退回报价 ${q.code}`, submitLabel: decision === 'approved' ? '批准' : '退回', submitVariant: decision === 'rejected' ? 'danger' : undefined,
    initialValues: { note: '' }, fields: [{ key: 'note', label: '审批意见', type: 'textarea', required: true }],
    submit: v => {
      const live = liveQuoteRef.current;
      if (!live.canApprove) throw new Error('当前账号没有报价审批权限');
      const liveQ = live.state?.market.quotations.find(row => row.id === q.id);
      if (live.state && (!liveQ || liveQ.approval?.status !== 'pending')) {
        throw new Error('报价审批状态已更新，请重新打开后核对');
      }
      return runWithRevision({ type: 'market.quotation.decide', payload: { id: q.id, decision, note: String(v.note ?? '') } }, revBox);
    },
    };
  };
  /** BB-QUO-5 按条目转单：只列未处理条目；未获认可的开发版本条目不可勾选。 */
  const lineChoices = (q: MarketQuotation) => {
    const blocked = state ? quotationConversionBlockers(state, { lines: quotationPendingLines(q) }) : [];
    return quotationPendingLines(q).map(l => {
      const b = blocked.find(x => x.lineId === l.id), family = state?.market ? quoteLineFamily(state, state.market, l) : undefined;
      return { line: l, family, blocked: b ? maskQuoteText(quotationConversionBlockerText(b)) : '' };
    });
  };
  const checkedLines = (v: Record<string, unknown>) => Object.keys(v).filter(k => k.startsWith('line:') && v[k]).map(k => k.slice(5));
  const liveConvertQuotation = convertState ? (quoteIndex.quotationById.get(convertState.quotation.id) ?? convertState.quotation) : null;
  const convertDialog = <QuotationConvertDialog quotation={liveConvertQuotation} openedRevision={convertState?.revision} currentRevision={renderedRevision} getLiveRevision={getLiveRevision} state={state} members={members} defaultOwnerId={defaultMemberId(members, session.user?.id)} domainOf={domainOf} lineChoices={lineChoices} locked={locked} canOrder={canConvert} uploadFile={uploadFile} onClose={() => setConvertState(null)} onSubmit={async (payload, release, expectedRevision) => {
    const boundScope = quoteScopeRef.current;
    const boundEpoch = scopeEpochRef.current;
    const r = await runWithRevision({ type: 'market.quotation.convert', payload }, expectedRevision);
    if (!isScopeCurrent(boundScope, boundEpoch)) return;
    release();
    setConvertState(null);
    toast('订单草稿已创建');
    if (canOpenOrdersView) go('orders/detail', String((r.result as { orderId?: string }).orderId));
  }} />;
  const skipSpec = (q: MarketQuotation, initialRevision = readLiveRevision()): ModuleEditorSpec & { requiredPerm: 'write' } => {
    const revBox: RevisionBox = { current: initialRevision };
    return {
    requiredPerm: 'write',
    title: `${q.code} 条目标记不再转`, submitLabel: '标记不再转',
    description: '标记后这些条目不能再转单。',
    initialValues: { reason: '', ...Object.fromEntries(quotationPendingLines(q).map(l => ['line:' + l.id, false])) },
    fields: [
      ...quotationPendingLines(q).map(l => ({ key: 'line:' + l.id, label: `不再转：${maskQuoteText(l.name)} · ${l.qty} ${l.unit}`, type: 'checkbox' as const })),
      { key: 'reason', label: '不再转原因', type: 'textarea', required: true },
    ],
    submit: async v => {
      const live = liveQuoteRef.current;
      if (!live.can) throw new Error('当前账号没有报价维护权限');
      const liveQ = live.state?.market.quotations.find(row => row.id === q.id);
      if (live.state && (!liveQ || liveQ.status !== 'Accepted')) {
        throw new Error('报价状态已更新，请重新打开后核对');
      }
      const lineIds = checkedLines(v);
      if (!lineIds.length) throw new Error('请至少勾选一个条目');
      await runWithRevision({ type: 'market.quotation.skipLines', payload: { id: q.id, lineIds, reason: String(v.reason ?? '') } }, revBox);
    },
    };
  };
  const generateDocument = (q: MarketQuotation, draft: boolean, expectedRevision = readLiveRevision()) => void act(() => runWithRevision({ type: 'market.quotation.document', payload: { id: q.id, draft } }, expectedRevision));
  const docFile = (fileId: string) => state?.files.find(f => f.id === fileId);
  const downloadDocument = (fileId: string) => { const file = docFile(fileId); if (!file) { setFailure('报价单文件不可用或无权读取'); return; } void act(() => downloadFile({ ...file, name: maskQuoteText(file.name) })); };
  /** 重新打印：取归档原件，新窗口预览打印；弹窗受限或桌面端自动回退应用内 PDF 预览与打印。 */
  const printDocument = (fileId: string) => {
    const file = docFile(fileId); if (!file) { setFailure('报价单文件不可用或无权读取'); return; }
    void act(async () => {
      const boundScope = quoteScopeRef.current;
      const boundEpoch = scopeEpochRef.current;
      const boundRouteId = routeIdRef.current;
      const controller = new AbortController();
      printAbortRef.current.add(controller);
      try {
        const safeDocName = maskQuoteText(file.name);
        await pdfPreview.open({
          title: safeDocName || '报价单',
          filename: safeDocName || 'quotation.pdf',
          isCurrent: () => isScopeCurrent(boundScope, boundEpoch) && routeIdRef.current === boundRouteId,
          loadBlob: async () => {
            if (typeof readFile === 'function') {
              const blob = await readFile(file, { signal: controller.signal });
              return blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
            }
            return await withRequestDeadline(controller, 60_000, '报价单文件读取超时，请重试', async signal => {
              const response = await fetch(fileUrl(file), {
                headers: getAuthHeaders(),
                credentials: 'include',
                signal,
              });
              if (response.status === 401 && !signal.aborted && !controller.signal.aborted) requestMistAuthRecheck();
              if (!response.ok) throw new Error('报价单文件读取失败');
              return new Blob([await response.arrayBuffer()], { type: 'application/pdf' });
            });
          },
        });
      } finally {
        printAbortRef.current.delete(controller);
      }
    });
  };
  const exportQuote = (q: MarketQuotation) => downloadModuleCsv(`${q.code}.csv`, ['产品', '款号', '规格', '数量', '单位', '单价', '金额', '币种'].map(uiText), q.lines.map(l => [maskQuoteText(l.name), maskQuoteText(l.style), maskQuoteText(l.specification), l.qty, uiUnit(l.unit), l.price, l.amount, q.currency]));
  const columns: Column<MarketQuotation>[] = [
    { key: 'code', header: '报价 / 客户', width: 'minmax(120px,1.1fr)', render: q => <ObjectCell name={<><Mono preserve>{q.code.replace(/-V\d+$/, '')}</Mono> <Pill tone={q.revision ? 'accent' : 'neutral'}>{version(q)}</Pill></>} meta={customerName(q.customerId)} /> },
    { key: 'lines', header: '条目', width: 'minmax(88px,1fr)', hideOnMobile: true, render: q => <span className="mist-col" style={{ gap: 2 }}><span>{maskQuoteText(q.lines[0]?.name) || '—'}</span><small className="mist-muted">{q.lines.length > 1 ? ui`等 ${q.lines.length} 项` : q.lines[0] ? formatQtyUnit(q.lines[0].qty, q.lines[0].unit) : ''}</small></span> },
    { key: 'total', header: '金额 / 术语', width: '104px', align: 'right', render: q => <span className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}><span className="mist-num" style={{ whiteSpace: 'nowrap' }}>{q.currency} {quoteMoney(q.total)}</span><small className="mist-muted">{maskQuoteText(q.deliveryTerms)}</small></span> },
    { key: 'valid', header: '有效期', width: '84px', render: q => { const f = (quoteIndex.flagsById.get(q.id) || []).find(x => x.key === 'overdue' || x.key === 'expiring'); return <span className="mist-col" style={{ gap: 2 }}><span className="mist-num">{q.validUntil}</span>{f && <small className={f.tone === 'bad' ? 'mist-tone-bad' : 'mist-tone-warn'}>{uiText(f.label)}</small>}</span>; } },
    { key: 'stage', header: '状态', width: '92px', render: q => { const s = quoteIndex.stageById.get(q.id) ?? quotationStage(q), returned = (quoteIndex.flagsById.get(q.id) || []).some(f => f.key === 'returned'), superseded = quoteIndex.nextVersionById.has(q.id); return <span className="mist-col" style={{ gap: 2, alignItems: 'flex-start' }}><Pill tone={s === 'draft' && q.approval?.status === 'approved' ? 'accent' : STAGE_TONE[s]}>{quotationStageLabel(q)}</Pill>{returned && <small className="mist-tone-bad">{uiText("审批退回")}</small>}{superseded && <small className="mist-muted">{uiText("已出新版本")}</small>}</span>; } },
  ];
  const empty = domainRows.length
    ? <EmptyState icon={SearchX} title={uiText("没有符合条件的报价")} description={uiText("换个关键词或清除筛选。")} action={<Button onClick={() => { setQuery(''); setStageFilter('all'); setFlagFilter('all'); }}>{uiText("清除筛选")}</Button>} />
    : <EmptyState icon={FileText} title={ui`还没有${uiText(domain === 'fabric' ? '面料' : '成衣')}报价`} preserveTitle description={uiText(domain === 'fabric' ? '面料报价按 米 / 码 / 公斤 计价，从数字档案的面料或面料开发版本选择条目。' : '成衣报价按 件 / 套 计价，从数字档案或准确开发版本选择条目。')} action={can ? <Button icon={Plus} onClick={onCreate}>{uiText("新建报价")}</Button> : undefined} />;
  const selectedOutOfScope = selected && state ? isQuotationWriteOutOfScope(selected, state, activeWorkspace?.access, me) : false;
  const detail = selected && state
    ? <QuotationDetail q={selected} state={state} canMaintainCompany={activeWorkspace?.access?.canManageCompany ?? activeWorkspace?.access?.role !== 'member'} all={all} day={day} me={me} can={can} canOrder={canOrder} canConvert={canConvert} canApprove={canApprove} locked={locked} customer={customerName(selected.customerId)}
        onEdit={() => onEdit(selected)} onRevise={() => onRevise(selected)} onSubmit={() => void act(() => runWithRevision({ type: 'market.quotation.submit', payload: { id: selected.id } }, readLiveRevision()))}
        onDecide={d => setDialog(decideSpec(selected, d, readLiveRevision()))} onVoid={() => { const q = selected, revBox: RevisionBox = { current: readLiveRevision() }; setDialog({ title: '作废报价草稿', submitLabel: '确认作废', submitVariant: 'danger', fields: [{ key: 'reason', label: '作废原因', type: 'textarea', required: true }], initialValues: { reason: '' }, submit: values => { const live = liveQuoteRef.current; if (!live.can) throw new Error('当前账号没有报价维护权限'); const liveQ = live.state?.market.quotations.find(row => row.id === q.id); if (live.state && (!liveQ || liveQ.status !== 'Draft' || liveQ.approval?.status === 'pending')) throw new Error('报价状态已更新，请重新打开后核对'); return runWithRevision({ type: 'market.quotation.void', payload: { id: q.id, reason: String(values.reason || '').trim() } }, revBox); } }); }} onStatus={s => setDialog(evidenceSpec(selected, s, readLiveRevision()))} onConvert={() => setConvertState({ quotation: selected, revision: readLiveRevision() })} onSkip={() => setDialog(skipSpec(selected, readLiveRevision()))} onDocument={draft => generateDocument(selected, draft, readLiveRevision())} onDownloadDocument={downloadDocument} onPrintDocument={printDocument}
        onExport={() => exportQuote(selected)} onOpen={(view, id, extra) => go(view, id, extra)} attachments={attachments(selected, !can || selectedOutOfScope || selected.status !== 'Draft' || selected.approval?.status === 'pending')} history={history(selected.id)} />
    : <EmptyState icon={FileText} title={uiText("报价单详情")} description={uiText("从左侧列表选择一份报价，查看条目、版本、审批与客户反馈。")} compact />;
  const summary = selected ? (() => {
    const stage = quoteIndex.stageById.get(selected.id) ?? quotationStage(selected), flags = quoteIndex.flagsById.get(selected.id) ?? quotationFlags(all, selected, day);
    return <PreviewSummary openLabel="打开报价单" onOpen={() => full.open(selected.id)} data={{ code: <>{selected.code} · {version(selected)}</>, status: <Pill tone={STAGE_TONE[stage]}>{quotationStageLabel(selected)}</Pill>, title: customerName(selected.customerId),
      description: selected.season ? `季节 ${maskQuoteText(selected.season)}` : undefined,
      facts: [{ label: '金额', value: <span className="mist-num">{selected.currency} {quoteMoney(selected.total)}</span> }, { label: '条目', value: ui`${selected.lines.length} 项` }, { label: '贸易术语', value: maskQuoteText(selected.deliveryTerms) || uiText('未填') }, { label: '付款条件', value: maskQuoteText(selected.paymentTerms) || uiText('未填') }, { label: '有效期至', value: selected.validUntil || uiText('未填') }],
      extra: flags.length ? <div className="mist-row" style={{ flexWrap: 'wrap' }}>{flags.map(f => <Pill key={f.key} tone={f.tone}>{uiText(f.label)}</Pill>)}</div> : undefined }} />;
  })() : null;
  if(!state)return <MistPage><PageHeader eyebrow={uiText('订单履约 · 报价')} title={uiText('报价管理')} actions={<><Button icon={Download} disabled>{uiText('导出')}</Button>{can&&<Button variant="primary" icon={Plus} disabled>{uiText('新建报价')}</Button>}</>}/><Card><EmptyState title={uiText(loading?'正在读取报价资料':'报价资料未读取')}/></Card></MistPage>;
  if (full.active && selected && state) return <ListDetailPage backLabel="报价管理" onBack={full.back} after={<><ModuleEditorDialog spec={dialog} onClose={() => setDialog(null)} />{convertDialog}{pdfPreview.dialog}</>}>{(error || failure) && <FailureNotice title={"报价操作未完成"} detail={failure || error} />}{detail}</ListDetailPage>;
  return <MistPage>
    <PageHeader eyebrow={uiText("订单履约 · 报价")} title={uiText("报价管理")}
      actions={<>
        <Button icon={Download} onClick={() => downloadModuleCsv('报价台账.csv', ['单号', '版本', '客户', '板块', '币种', '金额', '贸易术语', '付款条件', '有效期', '状态'].map(uiText), rows.map(q => [q.code, version(q), customerName(q.customerId), uiText(domainOf(q) === 'fabric' ? '面料' : '成衣'), q.currency, q.total, maskQuoteText(q.deliveryTerms), maskQuoteText(q.paymentTerms), q.validUntil, quotationStageLabel(q)]))}>{uiText("导出")}</Button>
        {can && <Button variant="primary" icon={Plus} disabled={locked} data-ai-guide="quotations.create" data-ai-guide-label={uiText("新建报价")} onClick={onCreate}>{uiText("新建报价")}</Button>}
      </>} />
    {!can && <div className="mist-section"><Banner variant="status" tone="neutral" title={uiText("只读查看")}>{uiText("你的账号没有报价写权限，可以查看报价单、版本与审批记录。")}</Banner></div>}
    {(error || failure) && <FailureNotice title="报价操作未完成" detail={failure || error} retry={error ? () => void refresh() : undefined} />}
    <Tabs<QuoteDomain> value={domain} onChange={changeDomain} options={[{ value: 'garment', label: '成衣业务', count: quoteIndex.garmentCount }, { value: 'fabric', label: '面料业务', count: quoteIndex.fabricCount }]} />
    <Pipeline<StageFilter> value={stageFilter} onChange={setStageFilter} items={[
      { value: 'all', label: '全部', count: stageCount('all'), color: 'var(--mist-ink-2)' },
      { value: 'draft', label: '草稿', count: stageCount('draft'), color: 'var(--mist-ink-3)' },
      { value: 'pending', label: '待审批', count: stageCount('pending'), color: 'var(--mist-warn)' },
      { value: 'sent', label: '已发送', count: stageCount('sent'), color: 'var(--mist-accent)' },
      { value: 'accepted', label: '客户接受', count: stageCount('accepted'), color: 'var(--mist-ok)' },
      { value: 'converted', label: '已转单', count: stageCount('converted'), color: 'var(--mist-ok)' },
      { value: 'closed', label: '未接受 / 已失效', count: stageCount('closed'), color: 'var(--mist-ink-3)' },
    ]} />
    <Toolbar>
      <span data-ai-guide="quotations.search" data-ai-guide-label={uiText("搜索报价")} style={{ display: 'inline-flex', maxWidth: '100%' }}><SearchField value={query} onChange={setQuery} placeholder={uiText("搜索报价号、客户、款号或季节")} /></span>
      {customerOnly && <Pill tone="accent">{customerName(customerOnly)} <TextLink onClick={() => setCustomerOnly('')}>{uiText('清除')}</TextLink></Pill>}
      <span data-ai-guide="quotations.flag-filter" data-ai-guide-label={uiText("提醒")} style={{ display: 'inline-flex', minWidth: 0, maxWidth: '100%' }}><Dropdown<FlagFilter> label={uiText("提醒")} value={flagFilter} onChange={setFlagFilter} options={[{ value: 'all', label: '全部' }, { value: 'expiring', label: ui`${NEAR_DAYS} 天内到期`, preserveLabel: true }, { value: 'overdue', label: '已过有效期' }, ...(canSeeMarginSignal ? [{ value: 'belowCost' as const, label: '低于成本或成本待核' }] : []), { value: 'returned', label: '审批退回' }, { value: 'superseded', label: '已有新版本' }]} /></span>
    </Toolbar>
    <ListDetail drawerOpen={drawer && !!selected} onDrawerClose={() => setDrawer(false)} drawerTitle={selected ? `${selected.code} · ${customerName(selected.customerId)}` : uiText('报价单详情')} preserveDrawerTitle drawerSub={selected ? `${selected.currency} ${quoteMoney(selected.total)}` : undefined} preserveDrawerSub
      list={<Card><DataTable ariaLabel={ui`${uiText(domain === 'fabric' ? '面料' : '成衣')}报价列表`} loading={loading} rows={pageRows} rowKey={q => q.id} selectedKey={selected?.id} density="comfy" onRowClick={pick} columns={columns} empty={empty} footer={pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined} /></Card>}
      detail={detail} summary={summary} />
    <ModuleEditorDialog spec={dialog} onClose={() => setDialog(null)} />
    {convertDialog}
    {pdfPreview.dialog}
  </MistPage>;
}

/** 报价转订单弹窗：除条目与交期外，支持可选贸易类型、季节、PO 号、PO 原件与已同步确认邮件，转出后即可直接提审。 */
export function QuotationConvertDialog({
  quotation,
  openedRevision,
  currentRevision,
  getLiveRevision,
  state,
  members,
  defaultOwnerId,
  domainOf,
  lineChoices,
  locked,
  canOrder = true,
  uploadFile,
  onClose,
  onSubmit,
}: {
  quotation: MarketQuotation | null;
  openedRevision?: number;
  currentRevision?: number;
  getLiveRevision?: () => number | undefined;
  state: MistState | null;
  members: ReturnType<typeof workspaceMembers>;
  defaultOwnerId: string;
  domainOf: (q: MarketQuotation) => QuoteDomain;
  lineChoices: (q: MarketQuotation) => Array<{ line: MarketQuotation['lines'][number]; family: QuoteDomain | undefined; blocked: string }>;
  locked: boolean;
  canOrder?: boolean;
  uploadFile: (file: File) => Promise<{ id: string }>;
  onClose: () => void;
  onSubmit: (payload: {
    id: string;
    type: QuoteDomain;
    due: string;
    ownerId: string;
    lineIds: string[];
    season?: string;
    tradeScope?: 'export' | 'domestic';
    poNumber?: string;
    confirmationFileIds?: string[];
    confirmationEmailIds?: string[];
  }, release: () => void, expectedRevision?: number) => Promise<void>;
}) {
  const locale = useInterfaceLanguage();
  const colon = locale === 'en-US' ? ': ' : '：';
  const [activeQuotation, setActiveQuotation] = React.useState<MarketQuotation | null>(quotation);
  const choices = React.useMemo(() => (activeQuotation ? lineChoices(activeQuotation) : []), [activeQuotation, state]);
  const [selectedLines, setSelectedLines] = React.useState<Record<string, boolean>>({});
  const [type, setType] = React.useState<QuoteDomain>('garment');
  const [tradeScope, setTradeScope] = React.useState<'export' | 'domestic'>('export');
  const [season, setSeason] = React.useState('');
  const [due, setDue] = React.useState('');
  const [ownerId, setOwnerId] = React.useState(defaultOwnerId);
  const [poNumber, setPoNumber] = React.useState('');
  const [confirmationFileIds, setConfirmationFileIds] = React.useState<string[]>([]);
  const [confirmationEmailIds, setConfirmationEmailIds] = React.useState<string[]>([]);
  const [initialSnapshot, setInitialSnapshot] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [error, setError] = React.useState('');
  const currentSnapshot = React.useMemo(
    () => convertDraftSnapshot({ selectedLines, type, tradeScope, season, due, ownerId, poNumber, confirmationFileIds, confirmationEmailIds }),
    [selectedLines, type, tradeScope, season, due, ownerId, poNumber, confirmationFileIds, confirmationEmailIds],
  );
  const dirty = Boolean(activeQuotation && !(locked && !busy) && initialSnapshot !== null && currentSnapshot !== initialSnapshot);
  const unsaved = useUnsavedGuard({ dirty });
  const mountedRef = React.useRef(true);
  const submitLockRef = React.useRef<symbol | null>(null);
  const uploadLockRef = React.useRef<symbol | null>(null);
  const loadedQuoteIdRef = React.useRef('');
  const activeQuoteIdRef = React.useRef(activeQuotation?.id || '');
  activeQuoteIdRef.current = activeQuotation?.id || '';
  const dialogRevisionRef = React.useRef<number | undefined>(validRevision(openedRevision ?? currentRevision));
  const selfUploadStepsRef = React.useRef(0);
  const currentRevisionRef = React.useRef<number | undefined>(validRevision(currentRevision));
  currentRevisionRef.current = validRevision(currentRevision);
  const getLiveRevisionRef = React.useRef(getLiveRevision);
  getLiveRevisionRef.current = getLiveRevision;
  const latestIncomingRef = React.useRef({ quotation, openedRevision });
  latestIncomingRef.current = { quotation, openedRevision };
  const snapshotRef = React.useRef(currentSnapshot);
  snapshotRef.current = currentSnapshot;
  const lineChoicesRef = React.useRef(lineChoices);
  lineChoicesRef.current = lineChoices;
  const domainOfRef = React.useRef(domainOf);
  domainOfRef.current = domainOf;
  const defaultOwnerIdRef = React.useRef(defaultOwnerId);
  defaultOwnerIdRef.current = defaultOwnerId;
  const quotationWasInStateRef = React.useRef(false);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyQuotation = (target: MarketQuotation, nextOpenedRevision?: number) => {
    submitLockRef.current = null;
    uploadLockRef.current = null;
    loadedQuoteIdRef.current = target.id;
    dialogRevisionRef.current = validRevision(nextOpenedRevision ?? currentRevisionRef.current);
    selfUploadStepsRef.current = 0;
    setActiveQuotation(target);
    const initialDomain = domainOfRef.current(target);
    const initialChoices = lineChoicesRef.current(target);
    const initialSelectedLines = Object.fromEntries(
      initialChoices.filter(c => !c.blocked).map(c => [c.line.id, !c.family || c.family === initialDomain]),
    );
    const suggestDomestic = target.currency.trim().toUpperCase() === 'CNY' && !splitIncoterm(target.deliveryTerms || '').code;
    const initialTradeScope: 'export' | 'domestic' = suggestDomestic ? 'domestic' : 'export';
    const initialSeason = target.season || '';
    quotationWasInStateRef.current = Boolean(liveConvertStateRef.current?.market?.quotations?.some(x => x.id === target.id));
    const nextOwnerId = defaultOwnerIdRef.current;
    setSelectedLines(initialSelectedLines);
    setType(initialDomain);
    setTradeScope(initialTradeScope);
    setSeason(initialSeason);
    setDue('');
    setOwnerId(nextOwnerId);
    setPoNumber('');
    setConfirmationFileIds([]);
    setConfirmationEmailIds([]);
    setInitialSnapshot(convertDraftSnapshot({
      selectedLines: initialSelectedLines,
      type: initialDomain,
      tradeScope: initialTradeScope,
      season: initialSeason,
      due: '',
      ownerId: nextOwnerId,
      poNumber: '',
      confirmationFileIds: [],
      confirmationEmailIds: [],
    }));
    unsaved.restore();
    setBusy(false);
    setUploading(false);
    setError('');
  };

  React.useEffect(() => {
    if (!quotation) {
      submitLockRef.current = null;
      uploadLockRef.current = null;
      loadedQuoteIdRef.current = '';
      dialogRevisionRef.current = undefined;
      selfUploadStepsRef.current = 0;
      setBusy(false);
      setUploading(false);
      setError('');
      setActiveQuotation(null);
      setInitialSnapshot(null);
      return;
    }
    if (!loadedQuoteIdRef.current) {
      applyQuotation(quotation, openedRevision);
      return;
    }
    if (loadedQuoteIdRef.current === quotation.id) {
      setActiveQuotation(quotation);
      return;
    }
    const nextId = quotation.id;
    unsaved.guard(() => {
      const latest = latestIncomingRef.current;
      const target = latest.quotation?.id === nextId ? latest.quotation : quotation;
      const targetRevision = latest.quotation?.id === nextId ? latest.openedRevision : openedRevision;
      applyQuotation(target, targetRevision);
    });
  }, [quotation?.id]);

  // 同一报价单后台刷新时同步更新 activeQuotation，保留当前草稿与打开时的 revision；币种非 CNY 时强制回落外贸出口并同步未改动的初始快照。
  React.useEffect(() => {
    if (quotation && loadedQuoteIdRef.current === quotation.id) {
      setActiveQuotation(quotation);
      if (quotation.currency.trim().toUpperCase() !== 'CNY') {
        setTradeScope('export');
        setInitialSnapshot(prevSnap => {
          if (!prevSnap || prevSnap !== snapshotRef.current) return prevSnap;
          try {
            const parsed = JSON.parse(prevSnap) as Record<string, unknown>;
            if (parsed.tradeScope === 'export') return prevSnap;
            return JSON.stringify({ ...parsed, tradeScope: 'export' });
          } catch {
            return prevSnap;
          }
        });
      }
    }
  }, [quotation]);

  // 同一报价单后台刷新导致条目数量或 blocked 状态变化时，剔除已失效或新 blocked 的条目，保留其余选择。
  const validChoicesSignature = choices
    .map(c => `${c.line.id}:${c.blocked ? '1' : '0'}`)
    .join('|');
  React.useEffect(() => {
    if (!activeQuotation || loadedQuoteIdRef.current !== activeQuotation.id) return;
    const validIds = new Set(choices.filter(c => !c.blocked).map(c => c.line.id));
    setSelectedLines(prev => {
      let changed = false;
      const next: Record<string, boolean> = {};
      for (const [id, checked] of Object.entries(prev)) {
        if (validIds.has(id)) next[id] = checked;
        else changed = true;
      }
      return changed ? next : prev;
    });
    setInitialSnapshot(prevSnap => {
      if (!prevSnap || prevSnap !== snapshotRef.current) return prevSnap;
      try {
        const parsed = JSON.parse(prevSnap) as { selectedLines: Array<[string, boolean]> };
        const filtered = parsed.selectedLines.filter(([id]) => validIds.has(id));
        if (filtered.length === parsed.selectedLines.length) return prevSnap;
        return JSON.stringify({ ...parsed, selectedLines: filtered });
      } catch {
        return prevSnap;
      }
    });
  }, [activeQuotation?.id, validChoicesSignature]);

  const requestClose = () => {
    if (busy || uploading || submitLockRef.current || uploadLockRef.current) return;
    unsaved.guard(onClose);
  };

  React.useEffect(() => {
    if (canOrder !== false || !activeQuotation || busy || uploading || submitLockRef.current || uploadLockRef.current) return;
    unsaved.release();
    onClose();
  }, [canOrder, activeQuotation, busy, uploading, unsaved, onClose]);

  const disabled = busy || uploading || locked || canOrder === false;
  const handleUpload = async (files: File[]) => {
    if (!activeQuotation || disabled || submitLockRef.current || uploadLockRef.current || !files.length) return;
    const token = Symbol('quotation-convert-upload');
    const boundId = activeQuotation.id;
    uploadLockRef.current = token;
    setUploading(true);
    setError('');
    try {
      for (const file of files) {
        const stored = await uploadFile(file);
        if (!mountedRef.current || activeQuoteIdRef.current !== boundId || uploadLockRef.current !== token) return;
        selfUploadStepsRef.current += 1;
        setConfirmationFileIds(prev => (prev.includes(stored.id) ? prev : [...prev, stored.id]));
      }
    } catch (cause) {
      if (mountedRef.current && activeQuoteIdRef.current === boundId && uploadLockRef.current === token) {
        setError(cause instanceof Error ? cause.message : 'PO 原件上传未完成');
      }
    } finally {
      if (uploadLockRef.current === token) {
        uploadLockRef.current = null;
        if (mountedRef.current && activeQuoteIdRef.current === boundId) setUploading(false);
      }
    }
  };

  const convertSession = useOptionalMistSession();
  const convertCanReadCustomers = !convertSession || typeof convertSession.hasPermission !== 'function' || convertSession.hasPermission('relations:read');
  const convertCanReadSuppliers = !convertSession || typeof convertSession.hasPermission !== 'function' || convertSession.hasPermission('suppliers:read');
  const convertHiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers: convertCanReadCustomers, canReadSuppliers: convertCanReadSuppliers }),
    [state, convertCanReadCustomers, convertCanReadSuppliers],
  );
  const maskConvertText = (raw?: string) => (raw && convertHiddenNames.length ? replaceHiddenCounterpartyNames(raw, convertHiddenNames) : (raw || ''));
  const liveConvertStateRef = React.useRef(state);
  liveConvertStateRef.current = state;

  const handleSubmit = async () => {
    if (!activeQuotation || disabled || submitLockRef.current || uploadLockRef.current) return;
    const selectedChoices = choices.filter(c => !c.blocked && selectedLines[c.line.id]);
    const lineIds = selectedChoices.map(c => c.line.id);
    if (!lineIds.length) { setError('请至少勾选一个条目'); return; }
    if (!due.trim()) { setError('请填写本次订单交期'); return; }
    if (!isCalendarDay(due.trim())) { setError('订单交期格式无效'); return; }
    if (!ownerId.trim()) { setError('请选择业务负责人'); return; }
    const mismatchChoice = selectedChoices.find(c => c.family && c.family !== type);
    if (mismatchChoice) {
      setError(`条目「${maskConvertText(mismatchChoice.line.name)}」为${mismatchChoice.family === 'fabric' ? '面料' : '成衣'}，与所选订单类型不一致`);
      return;
    }
    const liveState = liveConvertStateRef.current;
    if (liveState) {
      const liveQ = liveState.market.quotations.find(x => x.id === activeQuotation.id);
      if (!liveQ && quotationWasInStateRef.current) {
        setError('报价已不存在或无权查看，请刷新后核对');
        return;
      }
      const effectiveQ = liveQ ?? activeQuotation;
      if (effectiveQ.status !== 'Accepted') {
        setError('报价状态已更新，请重新打开后核对');
        return;
      }
      const newer = liveState.market.quotations.find(x => x.previousId === effectiveQ.id && x.status !== 'Voided');
      if (newer) {
        setError(`已有新版本 ${newer.code}，请基于最新版本转订单`);
        return;
      }
      if (effectiveQ.customerId) {
        if ((liveState.market?.relations || []).some(r => r.customerId === effectiveQ.customerId && r.status === 'archived')) {
          setError('客户已停用，请先恢复客户档案后再转订单');
          return;
        }
        const held = relationHoldReason(liveState, { customerId: effectiveQ.customerId }, !convertCanReadCustomers);
        if (held) {
          setError(held);
          return;
        }
      }
    }
    const token = Symbol('quotation-convert-submit');
    const boundId = activeQuotation.id;
    submitLockRef.current = token;
    setBusy(true);
    setError('');
    const effectiveTradeScope = activeQuotation.currency.trim().toUpperCase() === 'CNY' ? tradeScope : 'export';
    const baseRevision = validRevision(dialogRevisionRef.current);
    const liveRevision = maxValidRevision(getLiveRevisionRef.current?.(), currentRevisionRef.current);
    const expectedRevision = baseRevision !== undefined && selfUploadStepsRef.current > 0 && liveRevision === baseRevision + selfUploadStepsRef.current
      ? liveRevision
      : baseRevision;
    try {
      await onSubmit({
        id: activeQuotation.id,
        type,
        due: due.trim(),
        ownerId: ownerId.trim(),
        lineIds,
        ...(season.trim() ? { season: season.trim() } : {}),
        ...(effectiveTradeScope === 'domestic' ? { tradeScope: 'domestic' as const } : {}),
        ...(poNumber.trim() ? { poNumber: poNumber.trim() } : {}),
        ...(confirmationFileIds.length ? { confirmationFileIds } : {}),
        ...(confirmationEmailIds.length ? { confirmationEmailIds } : {}),
      }, unsaved.release, expectedRevision);
    } catch (cause) {
      if (mountedRef.current && activeQuoteIdRef.current === boundId && submitLockRef.current === token) {
        const errObj = cause as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
        if (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') {
          selfUploadStepsRef.current = 0;
          const refreshed = maxValidRevision(getLiveRevisionRef.current?.(), currentRevisionRef.current);
          if (refreshed !== undefined) dialogRevisionRef.current = refreshed;
        }
        setError(cause instanceof Error ? cause.message : '订单草稿未创建，请重试');
      }
    } finally {
      if (submitLockRef.current === token) {
        submitLockRef.current = null;
        if (mountedRef.current && activeQuoteIdRef.current === boundId) setBusy(false);
      }
    }
  };

  return (
    <>
    <Dialog
      open={!!activeQuotation}
      title={activeQuotation ? ui`从 ${activeQuotation.code} 创建订单` : uiText('创建订单')}
      preserveTitle
      onClose={requestClose}
      width={760}
      footer={<>
        <Button disabled={busy || uploading} onClick={requestClose}>{uiText('取消')}</Button>
        <Button variant="primary" loading={busy} disabled={disabled} onClick={() => void handleSubmit()}>{uiText('创建订单草稿')}</Button>
      </>}
    >
      {error && <Banner tone="bad" title={uiText('未能创建订单')} preserveText>{uiText(error)}</Banner>}
      <FormGrid>
        {choices.map(c => (
          <Field key={c.line.id} label={undefined} hint={uiText(c.blocked || undefined)} full>
            <Checkbox
              label={`${uiText(c.blocked ? '暂不能转' : '转入')}${colon}${maskConvertText(c.line.name)} · ${formatQtyUnit(c.line.qty, c.line.unit)} × ${c.line.price}`}
              preserveLabel
              checked={!!selectedLines[c.line.id]}
              disabled={disabled || !!c.blocked}
              onChange={checked => setSelectedLines(prev => ({ ...prev, [c.line.id]: checked }))}
            />
          </Field>
        ))}
        <Field label={uiText('订单类型')} required>
          <Select aria-label={uiText('订单类型')} value={type} disabled={disabled} options={[{ value: 'garment', label: '成衣订单' }, { value: 'fabric', label: '面料订单' }]} onChange={e => setType(e.target.value as QuoteDomain)} />
        </Field>
        <Field label={uiText('贸易类型')}>
          {(() => {
            const allowDomestic = activeQuotation?.currency?.trim().toUpperCase() === 'CNY';
            return (
              <Select
                aria-label={uiText('贸易类型')}
                value={allowDomestic ? tradeScope : 'export'}
                disabled={disabled || !allowDomestic}
                options={allowDomestic
                  ? [{ value: 'export', label: '外贸出口' }, { value: 'domestic', label: '国内贸易（内销）' }]
                  : [{ value: 'export', label: '外贸出口' }]}
                onChange={e => setTradeScope(e.target.value as 'export' | 'domestic')}
              />
            );
          })()}
        </Field>
        <Field label={uiText('本次订单交期')} required>
          <TextInput aria-label={uiText('本次订单交期')} type="date" value={due} disabled={disabled} onChange={e => setDue(e.target.value)} />
        </Field>
        <Field label={uiText('业务负责人')} required>
          <Select aria-label={uiText('业务负责人')} value={ownerId} disabled={disabled} options={memberSelectOptions(members)} onChange={e => setOwnerId(e.target.value)} />
        </Field>
        <Field label={uiText('季节')}>
          <OptionInput ariaLabel="季节" options={seasonOptions(Number(businessDate(businessNow()).slice(0, 4)), state?.market?.seasons)} value={season} disabled={disabled} onChange={setSeason} />
        </Field>
        <Field label={uiText('PO / 合同号')}>
          <TextInput aria-label={uiText('PO / 合同号')} value={poNumber} disabled={disabled} onChange={e => setPoNumber(e.target.value)} />
        </Field>
        <Field label={uiText('客户 PO 原件')} group full>
          <div className="mist-col" style={{ gap: 8 }}>
            {!disabled && <UploadZone title={uiText('上传客户 PO 原件')} onFiles={files => void handleUpload(files)} />}
            {uploading && <span className="mist-note">{uiText('上传中…')}</span>}
            {confirmationFileIds.map(id => {
              const file = state?.files.find(f => f.id === id);
              return (
                <div key={id} className="mist-row" style={{ gap: 8 }}>
                  {file ? <FileName file={file} formatName={maskConvertText} /> : <span>{uiText('附件已上传')}</span>}
                  <span className="mist-spacer" />
                  {!disabled && <Button size="sm" variant="quiet" onClick={() => setConfirmationFileIds(ids => ids.filter(item => item !== id))}>{uiText('移除')}</Button>}
                </div>
              );
            })}
          </div>
        </Field>
        <Field label={uiText('确认邮件')} group full>
          <ConfirmationEmailPicker state={state} customerId={activeQuotation?.customerId} value={confirmationEmailIds} disabled={disabled} onChange={setConfirmationEmailIds} />
        </Field>
      </FormGrid>
    </Dialog>
    {unsaved.dialog}
    </>
  );
}

export function isQuotationWriteOutOfScope(
  q: MarketQuotation,
  state: MistState,
  access: { manageableCustomerIds?: string[]; teamViews?: Record<string, Array<{ kind: string; id: string }>> } | null | undefined,
  me: string,
): boolean {
  const manageableIds = access?.manageableCustomerIds;
  if (!Array.isArray(manageableIds) || !q.customerId || manageableIds.includes(q.customerId)) return false;
  const collabOpps = new Set<string>();
  const collabDevs = new Set<string>();
  const collabQuotes = new Set<string>();
  for (const refs of Object.values(access?.teamViews ?? {})) {
    for (const ref of refs ?? []) {
      if (ref.kind === 'opportunity') collabOpps.add(ref.id);
      else if (ref.kind === 'development') collabDevs.add(ref.id);
      else if (ref.kind === 'quotation') collabQuotes.add(ref.id);
    }
  }
  for (const o of state.crm?.opportunities ?? []) {
    if ((me && o.ownerId === me) || collabOpps.has(o.id)) {
      collabOpps.add(o.id);
      for (const id of o.devIds ?? []) collabDevs.add(id);
      for (const id of o.quotationIds ?? []) collabQuotes.add(id);
    }
  }
  for (const d of state.devs ?? []) {
    if (me && d.ownerId === me) collabDevs.add(d.id);
  }
  const byId = new Map((state.market?.quotations ?? []).map(item => [item.id, item]));
  let cur: MarketQuotation | undefined = q;
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (collabQuotes.has(cur.id)) return false;
    if ((cur.lines ?? []).some(l => Boolean(l?.sourceDevId && !l.productId && collabDevs.has(l.sourceDevId)))) return false;
    cur = cur.previousId ? byId.get(cur.previousId) : undefined;
  }
  return true;
}

function QuotationDetail({ q, state, canMaintainCompany, all, day, me, can, canOrder, canConvert, canApprove, locked, customer, onEdit, onRevise, onSubmit, onDecide, onVoid, onStatus, onConvert, onSkip, onDocument, onDownloadDocument, onPrintDocument, onExport, onOpen, attachments, history }: {
  q: MarketQuotation; state: MistState; canMaintainCompany: boolean; all: MarketQuotation[]; day: string; me: string; can: boolean; canOrder: boolean; canConvert: boolean; canApprove: boolean; locked: boolean; customer: string;
  onEdit: () => void; onRevise: () => void; onSubmit: () => void; onDecide: (d: 'approved' | 'rejected') => void; onVoid: () => void; onStatus: (s: MarketQuotation['status']) => void; onConvert: () => void; onSkip: () => void; onExport: () => void;
  onDocument: (draft: boolean) => void; onDownloadDocument: (fileId: string) => void; onPrintDocument: (fileId: string) => void;
  onOpen: (view: string, id?: string, extra?: Record<string, string | undefined>) => void; attachments: React.ReactNode; history: React.ReactNode;
}) {
  const { go } = useNav(), session = useMistSession(), { workspace } = useMistWorkspace(), reviews = useOptionalMistReviews();
  const canSeeMarginSignal = session.hasPermission('sensitive:profit') && session.hasPermission('sensitive:cost') && !q.costMasked && !q.lines.some(l => l.costMasked);
  const stage = quotationStage(q), flags = quotationFlags(all, q, day, canSeeMarginSignal), versions = quotationVersions(state.market, q), next = all.find(x => x.previousId === q.id && x.status !== 'Voided');
  const needsApproval = quotationNeedsApproval(q), approved = q.approval?.status === 'approved', expired = q.validUntil < day;
  const customerOutOfScope = isQuotationWriteOutOfScope(q, state, workspace?.access, me);
  const scopeReason = customerOutOfScope ? ('关联客户不在当前账号可维护范围内' as const) : (false as const);
  const writeReason = !can ? '没有报价写权限' : scopeReason;
  const customerArchived = (state.market?.relations || []).some(r => r.customerId === q.customerId && r.status === 'archived');
  const canReadCustomers = typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canReadSuppliers = typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const detailHiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskDetailText = React.useCallback(
    (raw?: string) => (raw && detailHiddenNames.length ? replaceHiddenCounterpartyNames(raw, detailHiddenNames) : (raw || '')),
    [detailHiddenNames],
  );
  const draftContainsHidden = React.useMemo(() => {
    if (!detailHiddenNames.length) return false;
    const hasHidden = (val?: string | null) => Boolean(val && replaceHiddenCounterpartyNames(val, detailHiddenNames, '__HIDDEN__') !== val);
    if ([q.note, q.season, q.deliveryTerms, q.paymentTerms].some(hasHidden)) return true;
    return (q.lines || []).some(l => [l.name, l.style, l.specification, l.specs?.mainFabric, l.specs?.composition, l.specs?.sizeRange, l.specs?.weight, l.specs?.width].some(hasHidden));
  }, [q, detailHiddenNames]);
  const customerHold = relationHoldReason(state, { customerId: q.customerId }, !canReadCustomers);
  const customerBlockedReason = customerArchived ? '客户已停用，请先恢复客户档案' : customerHold || false;
  const sendReason = writeReason || (q.approval?.status === 'pending' ? '审批中，等待业务负责人决定' : q.approval?.status === 'rejected' ? '审批已退回，请修订并重提审批' : needsApproval && !approved ? (canSeeMarginSignal ? '低于成本、低于最低毛利率或成本待核，须先取得业务审批' : '须先取得业务审批') : expired ? '已过有效期，请修改有效期后再发送' : customerBlockedReason);
  const reviewTask = q.approval?.status === 'pending' && reviews?.loaded && !reviews.readError
    ? reviews.rows.find(r => r.kind === 'quotation' && !r.local && r.status === 'pending' && (!workspace?.id || r.workspaceId === workspace.id) && r.id === q.approval!.id && r.entityId === q.id)
    : undefined;
  const fallbackReviewer = q.approval?.status === 'pending' && (q.approval.reviewerIds?.length ? q.approval.reviewerIds.includes(me) : q.approval.reviewerId === me);
  const reviewer = q.approval?.status === 'pending' && q.approval.requesterId !== me && (reviewTask ? !!reviewTask.canDecide : fallbackReviewer);
  const pending = quotationPendingLines(q), started = quotationConversionStarted(q), orders = quotationConvertedOrders(q, state.orders);
  const blockers = stage === 'accepted' ? quotationConversionBlockers(state, { lines: pending }) : [];
  const allBlocked = blockers.length > 0 && blockers.length >= pending.length;
  const convertReason = !canOrder ? '没有订单写权限' : !canConvert ? '没有报价转订单权限' : scopeReason || customerBlockedReason || (next ? `已有新版本 ${next.code}，请基于最新版本转订单` : allBlocked ? `${maskDetailText(quotationConversionBlockerText(blockers[0]))}${blockers.length > 1 ? `，另有 ${blockers.length - 1} 个条目同样未认可` : ''}` : false);
  const decideReason = !canApprove ? '没有审批权限' : !reviewer ? '仅本次指定的业务审批人可决定，可在审批中心处理' : false;
  const approveReason = decideReason || customerBlockedReason;
  const canOpenView = (v: View) => session.canAccessView ? session.canAccessView(v) : true;
  const canOpenEmails = canOpenView(View.Emails), canOpenOrders = canOpenView(View.Orders), canOpenProducts = canOpenView(View.Products), canOpenDevelopment = canOpenView(View.Development), canOpenSettings = canOpenView(View.Settings);
  const docBase = writeReason || quotationDocumentBlocker({ issuer: state.settings.companyProfile, customerFound: canReadCustomers ? state.customers.some(c => c.id === q.customerId) : Boolean(q.customerId && !customerArchived), lineCount: q.lines.length }) || false;
  /** 缺公司抬头时给出维护入口：所有者直达设置，成员说明由所有者维护；不改变生成门禁。 */
  const missingIssuer = !state.settings.companyProfile?.legalName;
  const formalDocReason = docBase || quotationFormalDocumentBlocker(q, needsApproval) || false;
  const documents = quotationDocuments(q);
  const reviseReason = writeReason || customerBlockedReason || (draftContainsHidden ? '当前账号无权查看该报价包含的保密信息，暂不可新建版本' : next ? `已有新版本 ${next.code}，请在最新版本上修改` : started && !pending.length ? '条目已全部处理，不再出新版本' : false);
  const banner: { tone: Tone; title: string; text?: string } =
    stage === 'pending' ? { tone: 'warn', title: '待业务审批' }
    : stage === 'draft' ? (q.approval?.status === 'rejected' ? { tone: 'bad', title: '审批已退回', text: q.approval.note ? maskDetailText(q.approval.note) : undefined }
      : needsApproval && !approved ? { tone: 'warn', title: '草稿 · 须先审批' }
      : { tone: 'neutral', title: approved ? '草稿 · 审批已通过' : '草稿' })
    : stage === 'sent' ? { tone: expired ? 'bad' : 'accent', title: expired ? '已过有效期 · 待处理' : '已发送 · 等待客户反馈' }
    : stage === 'accepted' ? { tone: started ? 'accent' : 'ok', title: started ? ui`部分已转订单 · ${pending.length} 个条目待处理` : uiText('客户已接受 · 待转订单') }
    : stage === 'converted' ? { tone: 'ok', title: '已转订单' }
    : { tone: 'neutral', title: q.status === 'Voided' ? '已作废' : q.status === 'Expired' ? '已失效' : '客户未接受' };
  const listSep = interfaceLocale() === 'en-US' ? ', ' : '、';
  const track = [
    { label: '保存草稿', done: true, note: shortWhen(q.createdAt) },
    { label: '业务审批', done: approved || (!needsApproval && stage !== 'draft' && stage !== 'pending'), note: q.approval ? `${uiText(q.approval.status === 'approved' ? '已批准' : q.approval.status === 'rejected' ? '已退回' : '审批中')} · ${shortWhen(q.approval.decidedAt || q.approval.submittedAt)}` : uiText(needsApproval ? '须审批' : '无需审批'), noteTone: q.approval?.status === 'rejected' ? 'bad' as const : undefined },
    { label: '发送给客户', done: !!q.deliveryEvidence, note: q.deliveryEvidence ? maskDetailText(q.deliveryEvidence) : uiText('未登记') },
    { label: '客户反馈', done: !!q.responseEvidence, note: q.responseEvidence ? maskDetailText(q.responseEvidence) : uiText('未登记'), noteTone: q.status === 'Rejected' || q.status === 'Expired' ? 'bad' as const : undefined },
    { label: '转订单', done: stage === 'converted', note: orders.length ? `${orders.map(o => o.code || uiText('订单不可用')).join(listSep)}${pending.length ? ` · ${ui`${pending.length} 个条目待处理`}` : ''}` : q.status === 'Accepted' ? uiText('待转单') : '—' },
  ];
  return <DetailBody data-quotation-detail={q.id} heading={<div><span className="mist-mono mist-muted">{q.code}</span><div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{customer}</div></div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}>
      <Pill tone={STAGE_TONE[stage]}>{quotationStageLabel(q)}</Pill>
      <Pill tone="accent">{version(q)}</Pill>
      <Pill>{uiText(quotationDomain(state, q) === 'fabric' ? '面料业务' : '成衣业务')}</Pill>
      {flags.filter(f => f.key !== 'superseded').map(f => <Pill key={f.key} tone={f.tone}>{uiText(f.label)}</Pill>)}
    </div>
    {stage === 'draft' && q.approval?.status === 'rejected'
      ? <div data-ai-guide="quotations.returned-banner" data-ai-guide-label={uiText("审批已退回")}><Banner variant="status" tone={banner.tone} title={uiText(banner.title)} preserveTitle preserveText>{banner.text}</Banner></div>
      : <Banner variant="status" tone={banner.tone} title={uiText(banner.title)} preserveTitle preserveText>{banner.text}</Banner>}
    {blockers.length > 0 && <Banner tone="warn" title={uiText(allBlocked ? '开发版本未获需求方认可 · 暂不能转订单' : '部分条目的开发版本未获需求方认可 · 这些条目暂不能转')}><span data-convert-blockers>{blockers.map(b => <span key={b.lineId} style={{ display: 'block' }}>{maskDetailText(quotationConversionBlockerText(b))}</span>)}{uiText("请先在开发模块记录需求方认可后再转单；没有开发来源的产品档案条目不受此限制。")}</span></Banner>}
    <ActionBar busy={locked} actions={[
      { label: '编辑草稿', icon: Pencil, onClick: onEdit, reason: writeReason || (draftContainsHidden ? '当前账号无权查看该报价包含的保密信息，暂不可编辑' : false), hidden: stage !== 'draft', guideKey: 'quotations.edit', guideLabel: '编辑草稿' },
      { label: '作废草稿', icon: Ban, danger: true, onClick: onVoid, reason: writeReason, hidden: stage !== 'draft' },
      { label: '提交业务审批', icon: Send, onClick: onSubmit, primary: needsApproval && !approved, reason: writeReason || customerBlockedReason, hidden: stage !== 'draft' || approved, guideKey: 'quotations.submit-approval', guideLabel: '提交业务审批' },
      { label: '批准', icon: CheckCircle2, onClick: () => onDecide('approved'), primary: true, reason: approveReason, hidden: stage !== 'pending', guideKey: 'quotations.approve', guideLabel: '批准' },
      { label: '退回修改', icon: Undo2, danger: true, onClick: () => onDecide('rejected'), reason: decideReason, hidden: stage !== 'pending', guideKey: 'quotations.return', guideLabel: '退回修改' },
      { label: '用邮箱发送', icon: Send, onClick: () => { if (!canOpenEmails) return; const canReadEmailCustomer = session.hasPermission('relations:read'), formal = documents.filter(d => !d.draft).at(-1), contact = canReadEmailCustomer ? state.contacts.find(c => c.customerId === q.customerId && c.email) : undefined; setComposeIntent({ to: contact?.email || '', subject: `Quotation ${q.code}${canReadEmailCustomer && customer ? ' · ' + customer : ''}`, fileIds: formal ? [formal.fileId] : [], links: [{ kind: 'quotation', id: q.id }, ...(q.customerId ? [{ kind: 'customer' as const, id: q.customerId }] : [])] }, composeIntentScope(session, workspace?.id)); go('emails'); }, primary: stage === 'draft' && (!needsApproval || approved), reason: sendReason || (!session.hasPermission('emails:write') || !canOpenEmails ? '需要邮件权限' : !documents.some(d => !d.draft) ? '请先生成正式报价单' : false), hidden: stage !== 'draft' && stage !== 'sent' },
      { label: '登记已发送', icon: Send, onClick: () => onStatus('Sent'), reason: sendReason, hidden: stage !== 'draft' },
      { label: '客户接受', icon: ThumbsUp, onClick: () => onStatus('Accepted'), primary: true, reason: writeReason || customerBlockedReason || (next ? `已有新版本 ${next.code}，请基于最新版本确认接受` : expired ? '报价已过有效期，请新建版本后重新确认' : false), hidden: stage !== 'sent' },
      { label: '客户未接受', icon: ThumbsDown, onClick: () => onStatus('Rejected'), reason: writeReason, hidden: stage !== 'sent' },
      { label: '标记已失效', icon: TimerOff, onClick: () => onStatus('Expired'), reason: writeReason || (!expired ? `有效期至 ${q.validUntil}，到期后才能标记` : false), hidden: stage !== 'sent' },
      { label: started ? '转剩余条目' : '核对并转订单', icon: ShoppingBag, onClick: onConvert, primary: true, reason: convertReason, hidden: stage !== 'accepted', guideKey: 'quotations.convert', guideLabel: started ? '转剩余条目' : '核对并转订单' },
      { label: '标记条目不再转', icon: Ban, onClick: onSkip, reason: writeReason, hidden: stage !== 'accepted' },
      ...(canOpenOrders ? orders.map((order, index) => ({ label: orders.length > 1 ? `打开订单 ${order.code || order.id}` : '打开订单', icon: ShoppingBag, onClick: () => onOpen('orders/detail', order.id), primary: stage === 'converted' && index === 0 })) : []),
      { label: '新建版本', icon: CopyPlus, onClick: onRevise, reason: reviseReason, hidden: stage === 'draft' || stage === 'pending' || stage === 'converted' },
      { label: '生成正式报价单', icon: FileText, onClick: () => onDocument(false), reason: formalDocReason, sensitive: true },
      { label: '生成草稿水印版', icon: FileText, onClick: () => onDocument(true), reason: docBase, sensitive: true },
      { label: '导出条目', icon: Download, onClick: onExport },
    ]} />
    <Facts items={[
      { label: '金额', value: <span className="mist-num">{q.currency} {quoteMoney(q.total)}</span> },
      { label: '有效期', value: <span className={flags.some(f => f.key === 'overdue') ? 'mist-tone-bad' : undefined}>{q.validUntil}</span> },
      { label: '贸易术语', value: maskDetailText(q.deliveryTerms) },
      { label: '付款条件', value: maskDetailText(q.paymentTerms) },
      ...(q.currency !== 'CNY' ? [{ label: '报价汇率', value: q.fxRate ? `1 ${q.currency} = ${q.fxRate} CNY` : uiText('未填') }] : []),
      { label: '季节', value: q.season ? maskDetailText(q.season) : uiText('未填') },
      { label: '条目', value: ui`${q.lines.length} 项` },
    ]} />
    {q.note && <p className="mist-sub">{maskDetailText(q.note)}</p>}
    <DetailBlock title={uiText("报价条目")}>
      <div className="mist-col" style={{ gap: 0 }} role="list" aria-label={ui`${q.code} 报价条目`}>{q.lines.map(l => { const m = margin(l.price, l.cost), family = state.market ? quoteLineFamily(state, state.market, l) : undefined, specItems = quoteSpecItems(family, l.specs), moq = quoteMoqStatus(family, l); return <div key={l.id} role="listitem" className="mist-col mist-quote-line" style={{ gap: 4, padding: '10px 0' }}>
        <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}><strong>{maskDetailText(l.name)}</strong><span className="mist-spacer" />{(l.productId ? canOpenProducts : canOpenDevelopment) && <Button variant="quiet" onClick={() => l.productId ? onOpen('products', l.productId) : onOpen('development/detail', l.sourceDevId, { versionId: l.sourceVersionId })}>{uiText(l.productId ? '档案' : '开发版本')}</Button>}<Button onClick={()=>onOpen('quotations',q.id,{section:'costing:'+l.id})}>{uiText("条目核算")}</Button><Button onClick={()=>onOpen('quotations',q.id,{section:'compare:'+l.id})}>{uiText("历史条件对照")}</Button></div>
        <small className="mist-muted"><Mono preserve>{maskDetailText(l.style)}</Mono>{l.specification ? ' · ' + maskDetailText(l.specification) : ''}</small>
        {specItems.length > 0 && <small className="mist-muted" data-quote-specs>{specItems.map((it, k) => <span key={it.label}>{uiText(k ? ' · ' : '')}{uiText(it.label)} <span className={it.missing ? 'mist-tone-warn' : undefined}>{it.missing ? it.value : maskDetailText(it.value)}</span></span>)}</small>}
        {(q.status === 'Accepted' || q.convertedOrderId) && (() => { const c = quoteLineConversionStatus(q, l, state.orders); return <div className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }} data-line-conversion={c.state}><Pill tone={c.state === 'converted' ? 'ok' : c.state === 'skipped' ? 'neutral' : 'accent'}>{uiText(c.state === 'converted' ? '已转' : c.state === 'skipped' ? '不再转' : '未转')}</Pill><small className="mist-muted">{c.state === 'converted' ? `${ui`订单 ${c.orderCode || uiText('不可用')}`}${c.legacy ? ` · ${uiText('历史整单转单')}` : ''}` : c.state === 'skipped' ? `${maskDetailText(quoteLineConversionText(c).slice(4))} · ${c.by} ${shortWhen(c.at)}` : uiText('尚未转单')}</small>{c.state === 'converted' && canOpenOrders && <Button variant="quiet" onClick={() => onOpen('orders/detail', c.orderId)}>{uiText("打开订单")}</Button>}</div>; })()}
        {moq.state !== 'none' && moq.state !== 'met' && <div className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }} data-quote-moq={moq.state}>{moq.state === 'below' && <Pill tone="warn">{uiText("低于 MOQ")}</Pill>}<small className="mist-muted">{moq.text}</small></div>}
        <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}><span className="mist-num">{formatQtyUnit(l.qty, l.unit)} × {l.price} = {q.currency} {formatDisplayAmount(l.amount)}</span><span className="mist-spacer" />{session.hasPermission('sensitive:profit') && !l.costMasked && lineBelowMarginFloor(l) && <span data-margin-floor-breach><Pill tone="warn">{ui`低于最低毛利率 ${l.marginFloor!.minMarginPercent}%（V${l.marginFloor!.version}）`}</Pill></span>}{l.costMasked || !session.hasPermission('sensitive:profit') ? <span className="mist-muted">{uiText("已隐藏")}</span> : m === null ? <span className="mist-muted">{uiText("成本待核")}</span> : <span className={Number(m) < 0 ? 'mist-tone-bad mist-num' : 'mist-num mist-muted'}>{uiText("毛利 ")}{m}%</span>}</div>
      </div>; })}</div>
    </DetailBlock>
    {!!q.costingSnapshots?.length&&<DetailBlock title={uiText("核算历史")}><div className="mist-row" style={{ alignItems: 'center', gap: 12, flexWrap: 'wrap' }}><span>{q.costingSnapshots.length} {uiText("份")}</span><Button onClick={()=>onOpen('quotations',q.id,{section:'cost-history'})}>{uiText("查看全部核算历史")}</Button></div></DetailBlock>}
    {session.hasPermission('pricing:read') && (session.hasPermission('sensitive:cost') || session.hasPermission('pricing:admin')) && session.hasPermission('sensitive:profit') && (() => {
      const pricingRows = state.platform?.pricing || [];
      const fabricSnapshots = state.platform?.fabricCostSnapshots || [];
      const linkedItems = q.lines.flatMap(l => {
        if (l.costMasked) return [];
        const trial = (l.pricingTrialId ? pricingRows.find(r => r.id === l.pricingTrialId) : undefined)
          || pricingRows.find(r => r.quotationId === q.id && r.lineId === l.id && !!r.fabricCostSnapshotId);
        if (!trial || trial.costMasked || trial.profitMasked) return [];
        const snap = trial.fabricCostSnapshotId ? fabricSnapshots.find(s => s.id === trial.fabricCostSnapshotId) : undefined;
        return snap ? [{ line: l, snapshot: snap }] : [];
      });
      if (!linkedItems.length) return null;
      return (
        <DetailBlock title={uiText('内部面料核价依据')}>
          <div className="mist-col" style={{ gap: 8 }} data-quotation-fabric-cost-basis>
            {linkedItems.map(({ line, snapshot }) => (
              <div key={`${line.id}:${snapshot.id}`} className="mist-col" style={{ gap: 4 }}>
                <small className="mist-muted">{maskDetailText(line.name)}{line.style ? ` · ${maskDetailText(line.style)}` : ''}</small>
                <FabricCostSnapshotDetailCard snapshot={snapshot} collapsible />
              </div>
            ))}
          </div>
        </DetailBlock>
      );
    })()}
    {versions.length > 1 && <DetailBlock title={uiText("版本")}>
      <div className="mist-col" style={{ gap: 6 }} data-quotation-versions>{versions.map(v => <Button key={v.id} variant={v.id === q.id ? 'secondary' : 'quiet'} aria-current={v.id === q.id || undefined} onClick={() => onOpen('quotations', v.id)}>
        <span className="mist-row" data-wrap style={{ gap: 8, rowGap: 4, width: '100%' }}><Pill tone={v.id === q.id ? 'accent' : 'neutral'}>{version(v)}</Pill><span className="mist-num">{v.currency} {quoteMoney(v.total)}</span><span className="mist-muted">{uiText("至 ")}{v.validUntil.slice(5)}</span><span className="mist-spacer" /><span>{uiText(quotationStageLabel(v))}</span></span>
      </Button>)}</div>
    </DetailBlock>}
    <DetailBlock title={uiText("客户反馈记录")}><div className="mist-row" style={{ alignItems: 'center', gap: 12, flexWrap: 'wrap' }}><span>{q.feedback?.length||0} {uiText("条")}</span><Button onClick={()=>onOpen('quotations',q.id,{section:'feedback'})}>{uiText("查看客户反馈")}</Button></div></DetailBlock>
    <DetailBlock title={uiText("进度")}><Checklist items={track} /></DetailBlock>
    {!!(q.approvalHistory?.length || q.approval) && <div data-ai-guide="quotations.approval-history" data-ai-guide-label={uiText("审批记录")}><DetailBlock title={uiText("审批记录")}>
      <Timeline events={[...(q.approvalHistory || []), ...(q.approval ? [q.approval] : [])].reverse().map(a => { const statusLabel = uiText(a.status === 'pending' ? '等待审批' : a.status === 'approved' ? '已批准' : '已退回'), decidedByName = a.decidedByName?.trim(), requesterName = a.status === 'pending' ? state.members?.find(m => m.userId === a.requesterId)?.name?.trim() : '', tone: Tone = a.status === 'approved' ? 'ok' : a.status === 'rejected' ? 'bad' : 'accent'; return { who: decidedByName ? `${statusLabel} · ${decidedByName}` : statusLabel, avatar: decidedByName || requesterName || statusLabel, tone, when: businessWhen(a.decidedAt || a.submittedAt), text: <>{(a.note ? maskDetailText(a.note) : '') || (a.status === 'pending' ? '已提交，待指定审批人决定' : '—')}<br /><span className="mist-note">{a.details.filter(d => d.label === '金额' || d.label === '有效期').map(d => d.label + ' ' + (d.label === '金额' ? formatDisplayAmount(d.value) : d.value)).join(' · ')}</span></> }; })} />
    </DetailBlock></div>}
    <DetailBlock title={uiText("报价单文件")}>
      {missingIssuer && <div className="mist-col" style={{ gap: 8 }} data-quote-company-missing><Banner tone="warn" title={uiText("缺少公司抬头，暂不能生成报价单")}>{uiText(canMaintainCompany ? '在系统设置 → 公司资料中填写公司中文抬头并保存，回到本报价后即可生成；已生成的报价单不受影响。' : '公司资料由公司所有者维护，请联系所有者在系统设置 → 公司资料中补全。')}</Banner>{canMaintainCompany && canOpenSettings && <div className="mist-row"><Button size="sm" icon={Building2} onClick={() => onOpen('settings', q.id, { section: 'company' })}>{uiText("去维护公司资料")}</Button></div>}</div>}
      <div className="mist-col" style={{ gap: 0 }} data-quote-documents role="list" aria-label={ui`${q.code} 报价单文件`}>{documents.length ? documents.map(d => <div key={d.id} role="listitem" className="mist-row" style={{ gap: 8, flexWrap: 'wrap', padding: '8px 0' }} data-quote-document={d.draft ? 'draft' : 'formal'}>
        <Pill tone={d.draft ? 'warn' : 'ok'}>{uiText(d.draft ? '草稿水印版' : '正式版')}</Pill><Pill tone="accent">{'V' + d.revision}</Pill>
        <span className="mist-col" style={{ gap: 0, minWidth: 0 }}>{state.files.find(f => f.id === d.fileId) ? <FileName file={state.files.find(f => f.id === d.fileId)!} label={maskDetailText(d.fileName)} formatName={maskDetailText} /> : <span style={{ overflowWrap: 'anywhere' }}>{maskDetailText(d.fileName)}</span>}<small className="mist-muted">{d.generatedBy} · {shortWhen(d.generatedAt)}</small></span>
        <span className="mist-spacer" />
        <PreviewButton size="md" file={state.files.find(f => f.id === d.fileId)} formatName={maskDetailText} />
        <Button variant="quiet" icon={Download} onClick={() => onDownloadDocument(d.fileId)}>{uiText("下载")}</Button>
        <Button variant="quiet" icon={Printer} onClick={() => onPrintDocument(d.fileId)}>{uiText("打印")}</Button>
      </div>) : <span className="mist-muted">{uiText("尚未生成报价单。")}</span>}</div>
    </DetailBlock>
    <DetailBlock title={uiText("附件")}>{attachments}</DetailBlock>
    <LinkedEmailsBlock state={state} link={{ kind: 'quotation', id: q.id }} defaultTo={session.hasPermission('relations:read') ? ((state.contacts || []).find(c => c.customerId === q.customerId && c.email)?.email || '') : ''} defaultSubject={`${q.code}${session.hasPermission('relations:read') && customer ? ' · ' + customer : ''}`} extraLinks={q.customerId ? [{ kind: 'customer', id: q.customerId }] : []} />
    <DetailBlock title={uiText("处理记录")}>{history}</DetailBlock>
  </DetailBody>;
}
