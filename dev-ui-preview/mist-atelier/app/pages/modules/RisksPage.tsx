import { interfaceLocale, isEnglishCatalogueLoaded, uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import {businessNow} from '../../runtime/businessClock';
/**
 * 风险管理与合规：预警只从真实记录推出、回到原记录处置；登记后单一负责人推进 接手 → 处置方案 → 审批申请 → 关闭回读。
 * 风险分级权限：持风险写权限者不限来源；业务员只处理本人负责的客户 / 订单上的风险（服务端同口径核验），可直接关闭提示 / 警告；
 * 严重风险的关闭、豁免、带风险放行与其他受控授权提交申请，由申请人所在部门主管在审批中心答复，结果回到本风险。
 */
import React from 'react';
import { AlertTriangle, ArrowUpRight, Download, FileText, Gavel, Plus, ShieldAlert, Undo2, ShieldCheck, UserCheck } from 'lucide-react';
import { Banner, Button, Card, Checklist, DataTable, EmptyState, Facts, MistPage, ObjectCell, PageHeader, Pill, Segmented, SummaryBar, Tabs, Timeline, Toolbar, type Column, type Tone } from '../../../../../components/mist';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import { platformBusinessDate } from '../../../../../server/src/shared/mistPlatform';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { RISK_ACTIONS, RISK_ACTION_LABEL, RISK_STATE_LABEL, isHighRisk, isReviewedEscalation, pendingEscalation, riskBusinessOwner, riskEffectiveLevel, riskHandleBlocker, riskOwnRefusal, riskSignals, riskSource, riskType, type RiskEscalation, type RiskRecord, type RiskRequestAction, type RiskSignal, type RiskSourceKind, type RiskType } from '../../../../../server/src/shared/mistRisk';
import { View } from '../../../../../types';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { canOpenMistView } from '../../routeAccess';
import { useNav } from '../../nav';
import { ModuleEditorDialog, downloadModuleCsv, type ModuleEditorSpec } from './ModuleWorkbench';
import { useRouteDraft } from './useRouteDraft';
import { ActionBar, DetailBlock, DetailBody, ListDetail, ListDetailPage, PreviewSummary, useListDetailRoute, businessDay, businessWhen, shortWhen } from './pageKit';
import { FailureNotice } from '../../runtime/FailureNotice';
import { useRevisionLock, validRevision, type RevisionLockSnapshot as LockSnapshot } from './useRevisionLock';
import { isOrderWritableInScope } from './PricingPage';
import { isQuotationWriteOutOfScope } from './QuotationsPage';
import { collectHiddenTextTokens, isRiskSourceHidden, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

type Tab = 'signals' | 'ledger';
type LedgerFilter = 'open' | 'escalated' | 'closed' | 'all';
type TypeFilter = 'all' | RiskType;
export const RISK_TYPE_LABEL: Record<RiskType, string> = { credit: '信用', compliance: '合规', quality: '质量', delivery: '交期', other: '其他' };
const LEVEL: Record<RiskRecord['level'], { label: string; tone: Tone }> = { critical: { label: '严重', tone: 'bad' }, warning: { label: '警告', tone: 'warn' }, info: { label: '提示', tone: 'neutral' } };
const riskLevelMeta = (level: string): { label: string; tone: Tone } => LEVEL[level as RiskRecord['level']] ?? { label: level || '未知等级', tone: 'neutral' };
const STATE_TONE: Record<RiskRecord['state'], Tone> = { Open: 'warn', Acknowledged: 'accent', InProgress: 'accent', Escalated: 'warn', Resolved: 'ok' };
const SOURCE_LABEL: Record<RiskSourceKind, string> = { order: '订单', invoice: '发票', customer: '客户', supplier: '供应商', production: '生产分支', relation: '组织' };
const levelRank = { critical: 0, warning: 1, info: 2 } as const;
const DECISION_LABEL: Record<RiskEscalation['decision'], string> = { pending: '待审批', approved: '已批准', rejected: '已驳回', withdrawn: '已撤回' };
const EMPTY_RISKS: RiskRecord[] = [];
const RISK_SOURCE_VIEW: Record<RiskSourceKind, View> = { order: View.Orders, invoice: View.Invoices, customer: View.CRM, supplier: View.Suppliers, relation: View.Relations, production: View.ProductionBoard };

export type RiskDisplayVisibility = {
  canReadCustomers: boolean;
  canReadSuppliers: boolean;
};

export function collectHiddenRiskNames(state: MistState | null, vis: RiskDisplayVisibility): string[] {
  if (!state || (vis.canReadCustomers && vis.canReadSuppliers)) return [];
  const hiddenSide = hiddenSideContactData(state, vis.canReadCustomers, vis.canReadSuppliers);
  return collectHiddenTextTokens(state, vis, hiddenSide.hiddenTerms);
}

const replaceHiddenRiskNames = (raw: string, names: readonly string[], hidden: string): string =>
  replaceHiddenCounterpartyNames(raw, names, hidden);

export function maskRiskSourceView(
  src: { kind: RiskSourceKind; id: string; label: string } | null | undefined,
  state: MistState | null,
  vis: RiskDisplayVisibility,
  hiddenNames: readonly string[],
  signalKey?: string,
): { kind: RiskSourceKind; id: string; label: string } | null {
  if (!src) return null;
  if (vis.canReadCustomers && vis.canReadSuppliers) return src;
  const hidden = uiText('已隐藏');
  if (isRiskSourceHidden(state, src, vis, signalKey)) return { ...src, label: hidden };
  if ((src.kind === 'order' || src.kind === 'invoice') && !vis.canReadCustomers) {
    const sepIdx = src.label.indexOf(' · ');
    const base = sepIdx >= 0 ? `${src.label.slice(0, sepIdx)} · ${hidden}` : replaceHiddenRiskNames(src.label, hiddenNames, hidden);
    return { ...src, label: replaceHiddenRiskNames(base, hiddenNames, hidden) };
  }
  return { ...src, label: replaceHiddenRiskNames(src.label, hiddenNames, hidden) };
}

export function sanitizeRiskSignalForDisplay(
  s: RiskSignal,
  state: MistState | null,
  vis: RiskDisplayVisibility,
  hiddenNames: readonly string[] = collectHiddenRiskNames(state, vis),
): RiskSignal {
  if (vis.canReadCustomers && vis.canReadSuppliers) return s;
  const hidden = uiText('已隐藏');
  const maskedSource = maskRiskSourceView(s.source, state, vis, hiddenNames, s.key) ?? s.source;
  const sourceHidden = isRiskSourceHidden(state, s.source, vis, s.key);
  const maskLead = (text: string) => {
    let out = replaceHiddenRiskNames(text, hiddenNames, hidden);
    if (sourceHidden && s.source.label && s.source.label !== hidden && out.includes(s.source.label)) {
      out = out.split(s.source.label).join(hidden);
    }
    return out;
  };
  return {
    ...s,
    title: maskLead(s.title),
    basis: maskLead(s.basis),
    source: maskedSource,
  };
}

export function sanitizeRiskRecordForDisplay(
  r: RiskRecord,
  state: MistState | null,
  vis: RiskDisplayVisibility,
  hiddenNames: readonly string[] = collectHiddenRiskNames(state, vis),
): RiskRecord {
  if (vis.canReadCustomers && vis.canReadSuppliers) return r;
  const hidden = uiText('已隐藏');
  const rawSrc = riskSource(state, r);
  const srcHiddenLabel = rawSrc && isRiskSourceHidden(state, rawSrc, vis, r.signalKey)
    ? rawSrc.label
    : '';
  const maskStr = (raw: string) => {
    let out = replaceHiddenRiskNames(raw, hiddenNames, hidden);
    if (srcHiddenLabel && srcHiddenLabel !== hidden && out.includes(srcHiddenLabel)) {
      out = out.split(srcHiddenLabel).join(hidden);
    }
    return out;
  };
  return {
    ...r,
    title: maskStr(r.title),
    basis: maskStr(r.basis),
    ...(r.plan ? { plan: maskStr(r.plan) } : {}),
    ...(r.resolution ? { resolution: maskStr(r.resolution) } : {}),
    ...(r.release ? { release: { ...r.release, note: maskStr(r.release.note) } } : {}),
    ...(r.escalations?.length
      ? {
          escalations: r.escalations.map(e => ({
            ...e,
            reason: maskStr(e.reason),
            ...(e.decisionNote ? { decisionNote: maskStr(e.decisionNote) } : {}),
          })),
        }
      : {}),
  };
}
type RiskDialogGuard =
  | { kind: 'manual' }
  | { kind: 'signal'; sourceKind: RiskSourceKind; sourceId: string }
  | { kind: 'risk'; riskId: string; withdrawOnly?: boolean };
type RiskEditorSpec = ModuleEditorSpec & { guard?: RiskDialogGuard };
type Go = (view: string, id?: string, extra?: Record<string, string | undefined>) => void;

/** 原记录直达：风险模块不替原模块办理业务。 */
export function openRiskSource(go: Go, kind: RiskSourceKind, id: string) {
  if (kind === 'order') go('orders/detail', id);
  else if (kind === 'invoice') go('invoices', id);
  else if (kind === 'customer') go('crm', id, { customerId: id });
  else if (kind === 'supplier') go('suppliers', id);
  else if (kind === 'relation') go('relations', id);
  else go('production-board', undefined, { productionId: id });
}

export function RisksPage() {
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const work = useMistWorkspace(), { state, error, refresh, loading, saving, pending, pendingCreate } = work, session = useMistSession(), { go, route } = useNav();
  const day = platformBusinessDate(businessNow());
  const riskAccess = work.workspace?.access;
  const manageableCustomerIds = riskAccess?.manageableCustomerIds;
  const me = session.user?.displayName || '', meId = session.user?.id || '';
  const inRiskTeamViews = React.useCallback(
    (kind: string, recId?: string) =>
      Boolean(recId && Object.values(riskAccess?.teamViews ?? {}).some(refs => refs?.some(r => r.kind === kind && r.id === recId))),
    [riskAccess?.teamViews],
  );
  const allowedCustomerIds = React.useMemo(() => {
    if (!manageableCustomerIds) return null;
    const ids = new Set(manageableCustomerIds);
    for (const o of state?.crm?.opportunities ?? []) {
      if (o.customerId && ((Boolean(meId) && o.ownerId === meId) || inRiskTeamViews('opportunity', o.id))) {
        ids.add(o.customerId);
      }
    }
    for (const o of state?.orders ?? []) {
      if ((!o.governance || o.governance.status === 'approved') && o.customerId && !!state && isOrderWritableInScope(o, state, riskAccess, meId)) {
        ids.add(o.customerId);
      }
    }
    for (const q of state?.market?.quotations ?? []) {
      if (q.approval?.status === 'approved' && q.customerId && !!state && !isQuotationWriteOutOfScope(q, state, riskAccess, meId)) {
        ids.add(q.customerId);
      }
    }
    return ids;
  }, [manageableCustomerIds, meId, inRiskTeamViews, riskAccess, state, state?.crm?.opportunities, state?.orders, state?.market?.quotations]);
  const readAllowedCustomerIds = React.useMemo(() => {
    if (!manageableCustomerIds) return null;
    const ids = new Set(manageableCustomerIds);
    for (const o of state?.crm?.opportunities ?? []) if (o.customerId) ids.add(o.customerId);
    for (const o of state?.orders ?? []) if ((!o.governance || o.governance.status === 'approved') && o.customerId) ids.add(o.customerId);
    for (const q of state?.market?.quotations ?? []) if (q.approval?.status === 'approved' && q.customerId) ids.add(q.customerId);
    const approvedOrderIds = new Set(
      (state?.orders ?? [])
        .filter(o => !o.governance || o.governance.status === 'approved')
        .map(o => o.id),
    );
    if (approvedOrderIds.size > 0) {
      const referencedDevIds = new Set<string>();
      for (const o of state?.orders ?? []) {
        const orderDevId = (o as { sourceDevId?: unknown }).sourceDevId;
        if (approvedOrderIds.has(o.id) && typeof orderDevId === 'string' && orderDevId) referencedDevIds.add(orderDevId);
      }
      for (const line of state?.orderLines ?? []) {
        const lineDevId = (line as { sourceDevId?: unknown }).sourceDevId;
        if (approvedOrderIds.has(line.orderId) && typeof lineDevId === 'string' && lineDevId) referencedDevIds.add(lineDevId);
      }
      for (const dev of state?.devs ?? []) {
        if (referencedDevIds.has(dev.id) && dev.customerId) ids.add(dev.customerId);
      }
    }
    return ids;
  }, [manageableCustomerIds, state?.crm?.opportunities, state?.orders, state?.market?.quotations, state?.orderLines, state?.devs]);
  const isRowScoped = allowedCustomerIds !== null;
  const inScopedRiskSource = React.useCallback((kind: RiskSourceKind, id: string, orderId?: string): boolean => {
    if (!readAllowedCustomerIds) return true;
    const visibleOrders = state?.orders ?? [];
    if (orderId && visibleOrders.some(o => o.id === orderId)) return true;
    if (kind === 'supplier') return false;
    if (kind === 'customer') return readAllowedCustomerIds.has(id);
    if (kind === 'relation') {
      const cid = state?.market?.relations?.find(rel => rel.id === id)?.customerId;
      return Boolean(cid && readAllowedCustomerIds.has(cid));
    }
    if (kind === 'order') return visibleOrders.some(o => o.id === id);
    if (kind === 'invoice') return (state?.invoices ?? []).some(inv => inv.id === id);
    if (kind === 'production') return (state?.productions ?? []).some(prod => prod.id === id);
    return false;
  }, [readAllowedCustomerIds, state?.orders, state?.market?.relations, state?.invoices, state?.productions]);
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const riskDisplayVis = React.useMemo<RiskDisplayVisibility>(
    () => ({ canReadCustomers, canReadSuppliers }),
    [canReadCustomers, canReadSuppliers],
  );
  const risks = React.useMemo(() => {
    const raw = state?.platform?.risks ?? EMPTY_RISKS;
    if (!readAllowedCustomerIds) return raw;
    return raw.filter(r => {
      if (r.orderId && (state?.orders ?? []).some(o => o.id === r.orderId)) return true;
      const src = riskSource(state, r);
      return src ? inScopedRiskSource(src.kind, src.id, r.orderId) : false;
    });
  }, [state, readAllowedCustomerIds, inScopedRiskSource]);
  const signals = React.useMemo(
    () => riskSignals(state, day).filter(s => inScopedRiskSource(s.source.kind, s.source.id, s.orderId)),
    [state, day, locale, englishReady, inScopedRiskSource],
  );
  const openByKey = new Map(risks.filter(r => r.signalKey && r.state !== 'Resolved').map(r => [r.signalKey!, r]));
  const routeTab = (): Tab => route.section === 'ledger' || (route.section !== 'signals' && !!route.id && risks.some(r => r.id === route.id)) ? 'ledger' : 'signals';
  const [tab, setTab] = React.useState<Tab>(routeTab);
  const [picked, setPicked] = React.useState<string | null>(route.id || null), [drawer, setDrawer] = React.useState(!!route.id);
  React.useEffect(() => { setTab(routeTab()); }, [route.section, route.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [ledgerFilter, setLedgerFilter] = React.useState<LedgerFilter>(() => risks.find(r => r.id === route.id)?.state === 'Resolved' ? 'all' : 'open'), [typeFilter, setTypeFilter] = React.useState<TypeFilter>('all');
  const hydratedRouteIdRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!route.id) {
      hydratedRouteIdRef.current = null;
      return;
    }
    if (route.section === 'signals' || hydratedRouteIdRef.current === route.id) return;
    const target = risks.find(r => r.id === route.id);
    if (!target) return;
    hydratedRouteIdRef.current = route.id;
    setTab('ledger');
    if (target.state === 'Resolved') setLedgerFilter('all');
  }, [route.section, route.id, risks]);
  const [dialog, setDialog] = useRouteDraft<RiskEditorSpec | null>(null);
  const scopeKey = `${session.sessionKey ?? session.user?.id ?? ''}\0${work.workspace?.id ?? ''}`;
  const liveWorkRef = React.useRef(work);
  const liveNavRef = React.useRef({ go });
  React.useLayoutEffect(() => {
    liveWorkRef.current = work;
    liveNavRef.current = { go };
  }, [work, go]);
  const lock = useRevisionLock(scopeKey, validRevision(work.workspace?.revision), () => { setDialog(null); }, () => {
    const g = validRevision(liveWorkRef.current.getLiveRevision?.());
    const p = validRevision(liveWorkRef.current.workspace?.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  });
  const guardCheckRef = React.useRef<(g: RiskDialogGuard) => boolean>(() => false);
  const dialogSubmittingRef = React.useRef(false);
  const runWithLock = async (command: Parameters<typeof work.run>[0], snap: LockSnapshot, guard?: RiskDialogGuard) => {
    if (!lock.isCurrent(snap.scope, snap.epoch)) throw new Error('当前上下文已切换，请重新操作');
    if (guard && !guardCheckRef.current(guard)) throw new Error('当前账号没有该风险的处理权限');
    dialogSubmittingRef.current = true;
    try {
      const runFn = liveWorkRef.current.run;
      const receipt = snap.expectedRevision !== undefined
        ? await runFn(command, { expectedRevision: snap.expectedRevision })
        : await runFn(command);
      if (!lock.isCurrent(snap.scope, snap.epoch)) return undefined;
      lock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
      return receipt;
    } catch (err) {
      lock.refreshOnConflict(snap, err);
      throw err;
    } finally {
      dialogSubmittingRef.current = false;
    }
  };
  const full = useListDetailRoute();
  React.useEffect(() => { if (route.id) { setPicked(route.id); setDrawer(true); } else { setPicked(null); setDrawer(false); } }, [route.id]);
  const canAll = session.hasPermission('risk:write'), canOrders = session.hasPermission('orders:write'), canCustomers = session.hasPermission('relations:write');
  const can = canAll || canOrders || canCustomers;
  const locked = saving || !!pending || !!pendingCreate;
  const isRiskSourceWritableInScope = (kind: RiskSourceKind, id: string, orderId?: string): boolean => {
    if (!isRowScoped || !state) return true;
    if (orderId) return isOrderWritableInScope(state.orders.find(o => o.id === orderId), state, riskAccess, meId);
    if (kind === 'order') return isOrderWritableInScope(state.orders.find(o => o.id === id), state, riskAccess, meId);
    if (kind === 'production') {
      const prod = state.productions.find(p => p.id === id);
      return Boolean(prod && isOrderWritableInScope(state.orders.find(o => o.id === prod.orderId), state, riskAccess, meId));
    }
    if (kind === 'invoice') {
      const inv = state.invoices.find(i => i.id === id);
      if (!inv) return false;
      if (inv.orderId) return isOrderWritableInScope(state.orders.find(o => o.id === inv.orderId), state, riskAccess, meId);
      if (inv.devId) {
        const dev = state.devs.find(d => d.id === inv.devId);
        const collabDev = (state.crm?.opportunities ?? []).some(
          o => ((Boolean(meId) && o.ownerId === meId) || inRiskTeamViews('opportunity', o.id)) && (o.devIds ?? []).includes(inv.devId!),
        );
        return Boolean(dev && ((Boolean(dev.customerId) && manageableCustomerIds!.includes(dev.customerId)) || (meId && dev.ownerId === meId) || inRiskTeamViews('development', dev.id) || collabDev));
      }
      if (inv.sampleRequestId) {
        const sr = (state.sampleRequests ?? []).find(s => s.id === inv.sampleRequestId);
        return Boolean(sr && (manageableCustomerIds!.includes(sr.customerId) || (meId && sr.requesterId === meId) || (sr.orderId && isOrderWritableInScope(state.orders.find(o => o.id === sr.orderId), state, riskAccess, meId))));
      }
      return Boolean(inv.customerId && manageableCustomerIds!.includes(inv.customerId));
    }
    return true;
  };
  /** 处理权（与服务端同口径的前端提示；以服务端核验为准）：风险写权限不限来源，否则须是来源负责人且持对应岗位写权限；受限行级范围账号不得跨越可管理客户边界或登记供应商风险。 */
  const handleReason = (kind: RiskSourceKind, id: string): string | false => {
    if (isRowScoped) {
      if (kind === 'supplier') return '受限数据范围账号不能登记供应商风险';
      if (kind === 'customer' && !allowedCustomerIds.has(id)) return '超出当前账号可管理的客户范围';
      if (kind === 'relation') {
        const cid = state?.market?.relations?.find(r => r.id === id)?.customerId;
        if (!cid || !allowedCustomerIds.has(cid)) return '超出当前账号可管理的客户范围';
      }
      if ((kind === 'order' || kind === 'production' || kind === 'invoice') && !isRiskSourceWritableInScope(kind, id)) {
        return '超出当前账号可管理的客户范围';
      }
    }
    if (canAll) return false;
    const b = riskBusinessOwner(state, kind, id);
    if (!b.domain) return '供应商来源的风险需要风险处理权限';
    // 只认来源负责人的绑定账号，不按显示姓名判断本人（重名、改名都不能获得处理权）。
    return riskOwnRefusal(b, meId, { orders: canOrders, customers: canCustomers });
  };
  const riskReason = (r: RiskRecord) => {
    const src = riskSource(state, r);
    if (isRowScoped) {
      if (r.orderId && !isRiskSourceWritableInScope('order', r.orderId, r.orderId)) return '超出当前账号可管理的客户范围';
      if (src) {
        if (src.kind === 'supplier') return '受限数据范围账号不能处理供应商风险';
        if (src.kind === 'customer' && !allowedCustomerIds.has(src.id)) return '超出当前账号可管理的客户范围';
        if (src.kind === 'relation') {
          const cid = state?.market?.relations?.find(rel => rel.id === src.id)?.customerId;
          if (!cid || !allowedCustomerIds.has(cid)) return '超出当前账号可管理的客户范围';
        }
        if ((src.kind === 'order' || src.kind === 'production' || src.kind === 'invoice') && !isRiskSourceWritableInScope(src.kind, src.id, r.orderId)) {
          return '超出当前账号可管理的客户范围';
        }
      }
    }
    return riskHandleBlocker(state, r, meId, { all: canAll, orders: canOrders, customers: canCustomers });
  };
  const hiddenRiskNames = React.useMemo(
    () => collectHiddenRiskNames(state, riskDisplayVis),
    [state, riskDisplayVis],
  );
  const displayRiskSource = React.useCallback(
    (r: RiskRecord) => maskRiskSourceView(riskSource(state, r), state, riskDisplayVis, hiddenRiskNames, r.signalKey),
    [state, riskDisplayVis, hiddenRiskNames],
  );
  const displayRisks = React.useMemo(
    () => risks.map(r => sanitizeRiskRecordForDisplay(r, state, riskDisplayVis, hiddenRiskNames)),
    [risks, state, riskDisplayVis, hiddenRiskNames],
  );
  const displaySignals = React.useMemo(
    () => signals.map(s => sanitizeRiskSignalForDisplay(s, state, riskDisplayVis, hiddenRiskNames)),
    [signals, state, riskDisplayVis, hiddenRiskNames],
  );
  const ownOrders = (state?.orders || []).filter(o => (!isRowScoped || !state || isOrderWritableInScope(o, state, riskAccess, meId)) && (canAll || (canOrders && !!meId && o.ownerId === meId)));
  const ownCustomers = canReadCustomers ? (state?.customers || []).filter(c => (!allowedCustomerIds || allowedCustomerIds.has(c.id)) && (canAll || (canCustomers && !!meId && c.ownerId === meId))) : [];
  const ownSuppliers = canAll && canReadSuppliers && !isRowScoped ? (state?.market?.suppliers || []) : [];
  const hasManualSource = ownOrders.length > 0 || ownCustomers.length > 0 || ownSuppliers.length > 0;
  const manualKindOptions = [
    ...(canAll || canOrders ? [{ value: 'order', label: '订单' }] : []),
    ...((canAll || canCustomers) && canReadCustomers ? [{ value: 'customer', label: '客户' }] : []),
    ...(canAll && canReadSuppliers && !isRowScoped ? [{ value: 'supplier', label: '供应商' }] : []),
  ];
  const manualOptionsRef = React.useRef({
    canAll,
    me,
    manualKindOptions,
    orderOptions: [] as Array<{ value: string; label: string; preserveLabel: boolean }>,
    customerOptions: [] as Array<{ value: string; label: string; preserveLabel: boolean }>,
    supplierOptions: [] as Array<{ value: string; label: string; preserveLabel: boolean }>,
  });
  manualOptionsRef.current = {
    canAll,
    me,
    manualKindOptions,
    orderOptions: ownOrders.map(o => ({ value: o.id, label: canReadCustomers && o.customer ? `${o.code} · ${o.customer}` : o.code, preserveLabel: true })),
    customerOptions: ownCustomers.map(c => ({ value: c.id, label: c.name, preserveLabel: true })),
    supplierOptions: ownSuppliers.map(x => ({ value: x.id, label: x.name, preserveLabel: true })),
  };
  const isGuardAllowed = (g: RiskDialogGuard): boolean => {
    if (g.kind === 'manual') return can && (!state || hasManualSource);
    if (g.kind === 'signal') return !handleReason(g.sourceKind, g.sourceId);
    const target = risks.find(item => item.id === g.riskId);
    if (!target || riskReason(target)) return false;
    if (g.withdrawOnly) {
      const esc = pendingEscalation(target);
      const isReq = !!esc && (esc.requesterId ? esc.requesterId === meId : esc.requestedBy === me);
      const isOwn = Boolean(target.ownerId && meId && target.ownerId === meId);
      return isReq || isOwn;
    }
    return true;
  };
  guardCheckRef.current = isGuardAllowed;
  React.useEffect(() => {
    if (!dialog?.guard || dialogSubmittingRef.current) return;
    if (!isGuardAllowed(dialog.guard)) setDialog(null);
  }, [dialog, saving, can, hasManualSource, canAll, canOrders, canCustomers, meId, me, risks, state, allowedCustomerIds, setDialog]);
  const prevRiskReadRef = React.useRef({ canReadCustomers, canReadSuppliers });
  React.useEffect(() => {
    if (saving || dialogSubmittingRef.current) return;
    const prev = prevRiskReadRef.current;
    prevRiskReadRef.current = { canReadCustomers, canReadSuppliers };
    if (dialog && ((prev.canReadCustomers && !canReadCustomers) || (prev.canReadSuppliers && !canReadSuppliers))) {
      setDialog(null);
    }
  }, [saving, dialog, canReadCustomers, canReadSuppliers, setDialog]);
  const defaultManualKind = ownOrders.length ? 'order' : ownCustomers.length ? 'customer' : ownSuppliers.length ? 'supplier' : (manualKindOptions[0]?.value || 'order');
  const switchTab = (t: Tab) => { setTab(t); setPicked(null); setDrawer(false); go('risks', undefined, { section: t }); };
  const openRisk = (id: string) => { setTab('ledger'); if (risks.find(r => r.id === id)?.state === 'Resolved') setLedgerFilter('all'); setPicked(id); setDrawer(true); go('risks', id, { section: 'ledger' }); };
  const pick = (id: string) => { setPicked(id); setDrawer(true); go('risks', id, { section: tab }, { keepScroll: true }); };

  const unregistered = displaySignals.filter(s => !openByKey.has(s.key));
  const open = displayRisks.filter(r => r.state !== 'Resolved'), escalated = displayRisks.filter(r => pendingEscalation(r));
  // 关闭时间是 UTC 时间戳，按上海业务日归月（与 day 同口径），不能直接截取 UTC 字符串。
  const monthClosed = displayRisks.filter(r => r.state === 'Resolved' && !!r.closedAt && businessDay(r.closedAt).slice(0, 7) === day.slice(0, 7));
  const signalRows = displaySignals.filter(s => typeFilter === 'all' || s.type === typeFilter);
  const ledgerRows = displayRisks.filter(r => (typeFilter === 'all' || riskType(r) === typeFilter) && (ledgerFilter === 'all' || (ledgerFilter === 'open' ? r.state !== 'Resolved' : ledgerFilter === 'closed' ? r.state === 'Resolved' : !!pendingEscalation(r))))
    .sort((a, b) => Number(a.state === 'Resolved') - Number(b.state === 'Resolved') || Number(!pendingEscalation(a)) - Number(!pendingEscalation(b)) || levelRank[a.level] - levelRank[b.level] || (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
  const typeCounts = (list: Array<{ type: RiskType }>) => (['credit', 'compliance', 'quality', 'delivery'] as RiskType[]).map(t => ({ value: t, label: `${uiText(RISK_TYPE_LABEL[t])} ${list.filter(x => x.type === t).length}` }));

  const registerSpec = (s: RiskSignal | undefined, snap: LockSnapshot, maskedSource = false): RiskEditorSpec => {
    const guard: RiskDialogGuard = s ? { kind: 'signal', sourceKind: s.source.kind, sourceId: s.source.id } : { kind: 'manual' };
    return ({
    guard,
    title: s ? '登记风险' : '手工登记风险', submitLabel: '登记',
    description: s ? `来源：${SOURCE_LABEL[s.source.kind]} ${s.source.label}。登记后由负责人接手推进；预警本身不会冻结付款、删单或修改原记录。` : undefined,
    initialValues: s ? { title: maskedSource ? '' : s.title, level: s.level, owner: me, basis: maskedSource ? '' : s.basis } : { sourceKind: defaultManualKind, orderId: ownOrders[0]?.id || '', customerId: ownCustomers[0]?.id || '', supplierId: ownSuppliers[0]?.id || '', type: 'delivery', title: '', level: 'warning', owner: me, basis: '' },
    // fin39：手工登记可挂订单、客户或供应商。
    fields: [...(s ? [] : [{ key: 'sourceKind', label: '来源类型', type: 'select' as const, required: true, options: manualKindOptions, optionsOf: () => manualOptionsRef.current.manualKindOptions },
      { key: 'orderId', label: '来源订单', type: 'select' as const, required: true, when: { key: 'sourceKind', values: ['order'] }, hint: canAll ? undefined : '只能选择你负责的订单', options: manualOptionsRef.current.orderOptions, optionsOf: () => manualOptionsRef.current.orderOptions },
      { key: 'customerId', label: '来源客户', type: 'select' as const, required: true, when: { key: 'sourceKind', values: ['customer'] }, options: manualOptionsRef.current.customerOptions, optionsOf: () => manualOptionsRef.current.customerOptions },
      { key: 'supplierId', label: '来源供应商', type: 'select' as const, required: true, when: { key: 'sourceKind', values: ['supplier'] }, options: manualOptionsRef.current.supplierOptions, optionsOf: () => manualOptionsRef.current.supplierOptions }, { key: 'type', label: '风险类型', type: 'select' as const, options: (Object.keys(RISK_TYPE_LABEL) as RiskType[]).map(t => ({ value: t, label: RISK_TYPE_LABEL[t] })) }]),
      { key: 'title', label: '风险标题', required: true }, { key: 'level', label: '风险等级', type: 'select', hint: s ? '不能低于预警等级；严重为高风险，关闭须经部门主管审批' : '严重为高风险，关闭须经部门主管审批', options: (['critical', 'warning', 'info'] as const).filter(l => !s || levelRank[l] <= levelRank[s.level]).map(l => ({ value: l, label: LEVEL[l].label })) },
      { key: 'owner', label: '负责人', required: true, readonly: !canAll, hint: canAll ? '单一主负责人，统筹各岗位处理' : '登记本人客户或订单的风险，负责人为本人；需转交请联系主管' }, { key: 'basis', label: '事实与依据', type: 'textarea', required: true }],
    submit: async v => {
      const opts = manualOptionsRef.current;
      const base = { title: String(v.title ?? ''), level: String(v.level) as RiskRecord['level'], owner: opts.canAll ? String(v.owner ?? '') : opts.me, basis: String(v.basis ?? '') };
      let manualSource: { kind: 'order' | 'customer' | 'supplier'; id: string } | undefined;
      if (!s) {
        const sourceKind = String(v.sourceKind || 'order') as 'order' | 'customer' | 'supplier';
        const sourceId = String((sourceKind === 'customer' ? v.customerId : sourceKind === 'supplier' ? v.supplierId : v.orderId) ?? '').trim();
        const kindAllowed = opts.manualKindOptions.some(item => item.value === sourceKind);
        const list = sourceKind === 'customer' ? opts.customerOptions : sourceKind === 'supplier' ? opts.supplierOptions : opts.orderOptions;
        if (!kindAllowed || !sourceId || !list.some(item => item.value === sourceId)) {
          throw new Error('所选风险来源已不可用，请重新选择');
        }
        manualSource = { kind: sourceKind, id: sourceId };
      }
      const r = await runWithLock(s ? { type: 'platform.risk.save', payload: { ...base, type: s.type, source: { kind: s.source.kind, id: s.source.id }, signalKey: s.key } } : { type: 'platform.risk.save', payload: { ...base, type: String(v.type) as RiskType, source: manualSource! } }, snap, guard);
      if (!lock.isCurrent(snap.scope, snap.epoch)) return;
      const id = (r as { result?: { id?: unknown } } | undefined)?.result?.id;
      if (typeof id === 'string' && id) {
        setTab('ledger');
        if (liveWorkRef.current.state?.platform?.risks?.find(x => x.id === id)?.state === 'Resolved') setLedgerFilter('all');
        setPicked(id);
        setDrawer(true);
        liveNavRef.current.go('risks', id, { section: 'ledger' });
      }
    },
  }); };
  const ackSpec = (r: RiskRecord, snap: LockSnapshot): RiskEditorSpec => { const guard: RiskDialogGuard = { kind: 'risk', riskId: r.id }; return { guard, title: '接手风险', submitLabel: '确认接手', description: r.owner === me ? r.title : `${r.title} · ${r.owner} → ${me}`, preserveDescription: true, initialValues: { note: '' }, fields: [{ key: 'note', label: '接手说明', type: 'textarea' }], submit: v => runWithLock({ type: 'platform.risk.transition', payload: { id: r.id, state: 'Acknowledged', resolution: String(v.note ?? '') } }, snap, guard) }; };
  const planSpec = (r: RiskRecord, snap: LockSnapshot, maskedPlan = false): RiskEditorSpec => { const guard: RiskDialogGuard = { kind: 'risk', riskId: r.id }; return { guard, title: r.plan ? '更新处置方案' : '制定处置方案', submitLabel: '保存', description: r.title, preserveDescription: true, initialValues: { plan: maskedPlan ? '' : (r.plan || ''), planDue: r.planDue || '' }, fields: [{ key: 'plan', label: '处置方案', type: 'textarea', required: true }, { key: 'planDue', label: '计划完成日', type: 'date' }], submit: v => { const planDue = String(v.planDue ?? '').trim(); if (planDue && !isCalendarDay(planDue)) throw new Error('计划完成日无效'); return runWithLock({ type: 'platform.risk.plan', payload: { id: r.id, plan: String(v.plan ?? ''), planDue } }, snap, guard); } }; };
  const escalateSpec = (r: RiskRecord, action: RiskRequestAction = 'waive', snap: LockSnapshot): RiskEditorSpec => { const guard: RiskDialogGuard = { kind: 'risk', riskId: r.id }; return ({
    guard,
    title: action === 'close' ? '申请关闭风险' : '申请审批', submitLabel: '提交审批',
    description: r.title,
    preserveDescription: true,
    initialValues: { action, reason: '' },
    fields: [{ key: 'action', label: '申请事项', type: 'select', required: true, options: RISK_ACTIONS.map(a => ({ value: a, label: RISK_ACTION_LABEL[a] })) }, { key: 'reason', label: '依据与申请范围', type: 'textarea', required: true }],
    submit: v => runWithLock({ type: 'platform.risk.escalate', payload: { id: r.id, action: String(v.action) as RiskRequestAction, reason: String(v.reason ?? '') } }, snap, guard),
  }); };
  const withdrawSpec = (r: RiskRecord, snap: LockSnapshot): RiskEditorSpec => { const e = pendingEscalation(r)!; const guard: RiskDialogGuard = { kind: 'risk', riskId: r.id, withdrawOnly: true }; return { guard, title: '撤回申请', submitLabel: '撤回', description: r.title, preserveDescription: true, initialValues: { reason: '' }, fields: [{ key: 'reason', label: '撤回原因', type: 'textarea' }], submit: v => runWithLock({ type: 'platform.risk.withdraw', payload: { id: r.id, escalationId: e.id, reason: String(v.reason ?? '') } }, snap, guard) }; };
  const closeSpec = (r: RiskRecord, snap: LockSnapshot): RiskEditorSpec => { const guard: RiskDialogGuard = { kind: 'risk', riskId: r.id }; return { guard, title: '关闭风险', submitLabel: '确认关闭', description: r.title, preserveDescription: true, initialValues: { resolution: '' }, fields: [{ key: 'resolution', label: '关闭依据', type: 'textarea', required: true }], submit: v => runWithLock({ type: 'platform.risk.transition', payload: { id: r.id, state: 'Resolved', resolution: String(v.resolution ?? '') } }, snap, guard) }; };

  const levelMeta = riskLevelMeta;
  const signalCols: Column<RiskSignal>[] = [
    { key: 'title', header: '预警', width: 'minmax(220px,1.6fr)', render: s => <ObjectCell name={s.title} meta={`${uiText(SOURCE_LABEL[s.source.kind])} · ${s.source.label}`} /> },
    { key: 'type', header: '类型', width: '64px', render: s => <Pill>{uiText(RISK_TYPE_LABEL[s.type])}</Pill> },
    { key: 'level', header: '等级', width: '64px', render: s => { const lm = levelMeta(s.level); return <Pill tone={lm.tone}>{uiText(lm.label)}</Pill>; } },
    { key: 'risk', header: '处理', width: 'minmax(96px,0.7fr)', hideOnMobile: true, render: s => { const r = openByKey.get(s.key); return r ? <span className="mist-col" style={{ gap: 2 }}><span>{r.owner}</span><small className="mist-muted">{uiText(RISK_STATE_LABEL[r.state])}</small></span> : <span className="mist-tone-warn">{uiText("未登记")}</span>; } },
  ];
  const ledgerCols: Column<RiskRecord>[] = [
    { key: 'title', header: '风险', width: 'minmax(220px,1.6fr)', render: r => { const src = displayRiskSource(r); return <ObjectCell name={r.title} meta={src ? `${uiText(SOURCE_LABEL[src.kind])} · ${src.label}` : uiText('来源未记录')} />; } },
    { key: 'type', header: '类型', width: '64px', render: r => <Pill>{uiText(RISK_TYPE_LABEL[riskType(r)])}</Pill> },
    { key: 'owner', header: '负责人', width: '84px', hideOnMobile: true, render: r => <span>{r.owner}</span> },
    { key: 'state', header: '状态', width: 'minmax(96px,0.7fr)', render: r => { const late = r.state !== 'Resolved' && r.planDue && r.planDue < day, lv = riskEffectiveLevel(state, r, day), lm = levelMeta(lv); return <span className="mist-col" style={{ gap: 4 }}><span className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}><Pill tone={STATE_TONE[r.state]}>{uiText(r.disposition === 'waived' ? '已豁免' : RISK_STATE_LABEL[r.state])}</Pill><Pill tone={lm.tone}>{uiText(lm.label)}</Pill></span>{late && <small className="mist-tone-warn">{uiText("方案逾期 · ")}<span className="mist-num">{r.planDue}</span></small>}</span>; } },
  ];

  const selSignal = tab === 'signals' ? displaySignals.find(s => s.key === picked) : undefined, selRisk = tab === 'ledger' ? displayRisks.find(r => r.id === picked) : undefined;
  const rawSelSignal = tab === 'signals' ? signals.find(s => s.key === picked) : undefined, rawSelRisk = tab === 'ledger' ? risks.find(r => r.id === picked) : undefined;
  const selSignalMasked = Boolean(rawSelSignal && selSignal && (rawSelSignal.title !== selSignal.title || rawSelSignal.basis !== selSignal.basis || rawSelSignal.source.label !== selSignal.source.label));
  const selRiskPlanMasked = Boolean(rawSelRisk && selRisk && (rawSelRisk.plan || '') !== (selRisk.plan || ''));
  const canOpenView = (view: View) => (session.canAccessView ? session.canAccessView(view) : true);
  const canOpenSource = (kind: RiskSourceKind, id?: string, signalKey?: string) => {
    if (!canOpenView(RISK_SOURCE_VIEW[kind])) return false;
    if (isRiskSourceHidden(state, id ? { kind, id } : { kind }, riskDisplayVis, signalKey)) return false;
    if (kind === 'customer' || kind === 'relation') return canReadCustomers;
    if (kind === 'supplier') return canReadSuppliers;
    return true;
  };
  const canShipments = canOpenView(View.Shipments);
  const detail = selSignal ? <SignalDetail s={selSignal} risk={openByKey.get(selSignal.key)} registerReason={handleReason(selSignal.source.kind, selSignal.source.id)} locked={locked} onRegister={() => setDialog(registerSpec(selSignal, lock.capture(), selSignalMasked))} onOpenRisk={openRisk} onSource={canOpenSource(selSignal.source.kind, selSignal.source.id, selSignal.key) ? () => openRiskSource(go, selSignal.source.kind, selSignal.source.id) : undefined} />
    : selRisk ? <RiskDetail r={selRisk} state={state} day={day} me={me} meId={meId} locked={locked} writeReason={riskReason(selRisk)} displaySource={displayRiskSource(selRisk)} hiddenNames={hiddenRiskNames}
      onAck={() => setDialog(ackSpec(selRisk, lock.capture()))} onPlan={() => setDialog(planSpec(selRisk, lock.capture(), selRiskPlanMasked))} onEscalate={a => setDialog(escalateSpec(selRisk, a, lock.capture()))} onWithdraw={() => setDialog(withdrawSpec(selRisk, lock.capture()))} onClose={() => setDialog(closeSpec(selRisk, lock.capture()))} onSource={(k, id) => openRiskSource(go, k, id)} canSource={canOpenSource} onApprovals={canOpenMistView('approvals', { canAccessView: session.canAccessView ?? (() => true), platformOperator: session.user?.platformRole === 'platform_admin', hasPermission: session.hasPermission }, false) ? () => go('approvals') : undefined} onShipment={canShipments ? (id => go('shipments', id || undefined)) : undefined} /> : null;
  const placeholder = <EmptyState icon={tab === 'signals' ? ShieldAlert : ShieldCheck} title={uiText(tab === 'signals' ? '预警详情' : '风险详情')} description={uiText(tab === 'signals' ? '选择一条预警，查看依据与原记录；需要统筹处理时登记为风险。' : '选择一条风险，查看处置进度、升级审批与关闭依据。')} />;
  const exportRows = () => tab === 'signals'
    ? downloadModuleCsv('风险预警.csv', ['预警', '类型', '等级', '来源', '依据', '登记状态'], signalRows.map(s => [s.title, RISK_TYPE_LABEL[s.type], levelMeta(s.level).label, `${SOURCE_LABEL[s.source.kind]} ${s.source.label}`, s.basis, openByKey.get(s.key) ? RISK_STATE_LABEL[openByKey.get(s.key)!.state] : '未登记']))
    : downloadModuleCsv('风险台账.csv', ['风险', '类型', '等级', '来源', '负责人', '状态', '依据', '处置方案', '计划完成日', '审批申请', '关闭依据', '登记时间', '关闭时间'], ledgerRows.map(r => { const src = displayRiskSource(r); return [r.title, RISK_TYPE_LABEL[riskType(r)], levelMeta(r.level).label, src ? `${SOURCE_LABEL[src.kind]} ${src.label}` : '', r.owner, RISK_STATE_LABEL[r.state], r.basis, r.plan || '', r.planDue || '', (r.escalations || []).map(e => `${RISK_ACTION_LABEL[e.action || 'authorize']}:${e.decidedBy || e.approver}:${DECISION_LABEL[e.decision]}`).join('; '), r.resolution, r.createdAt, r.closedAt || '']; }));

  const summary = selSignal ? <PreviewSummary openLabel="打开预警详情" onOpen={() => full.open(selSignal.key)} data={{
      status: <Pill tone={levelMeta(selSignal.level).tone}>{uiText(levelMeta(selSignal.level).label)}</Pill>, title: selSignal.title, description: selSignal.basis,
      facts: [
        { label: '类型', value: uiText(RISK_TYPE_LABEL[selSignal.type]) }, { label: '来源', value: `${uiText(SOURCE_LABEL[selSignal.source.kind])} · ${selSignal.source.label}` },
        { label: '登记状态', value: openByKey.get(selSignal.key) ? `${uiText(RISK_STATE_LABEL[openByKey.get(selSignal.key)!.state])} · ${openByKey.get(selSignal.key)!.owner}` : uiText('未登记') },
      ] }} />
    : selRisk ? (() => { const src = displayRiskSource(selRisk), lv = riskEffectiveLevel(state, selRisk, day), lm = levelMeta(lv), e = pendingEscalation(selRisk), late = selRisk.state !== 'Resolved' && selRisk.planDue && selRisk.planDue < day;
      return <PreviewSummary openLabel="打开风险详情" onOpen={() => full.open(selRisk.id)} data={{
        status: <Pill tone={selRisk.state === 'Resolved' ? 'ok' : lm.tone}>{uiText(RISK_STATE_LABEL[selRisk.state])}</Pill>, title: selRisk.title, description: selRisk.basis,
        facts: [
          { label: '等级', value: uiText(lm.label) }, { label: '类型', value: uiText(RISK_TYPE_LABEL[riskType(selRisk)]) }, { label: '负责人', value: selRisk.owner || uiText('未指定') },
          { label: '来源', value: src ? `${uiText(SOURCE_LABEL[src.kind])} · ${src.label}` : uiText('来源未记录') },
          { label: '计划完成', value: selRisk.planDue ? (late ? <span className="mist-tone-bad"><span className="mist-num">{selRisk.planDue}</span>{uiText(" · 已逾期")}</span> : <span className="mist-num">{selRisk.planDue}</span>) : uiText('未制定方案') },
          ...(e ? [{ label: '审批中', value: uiText(RISK_ACTION_LABEL[e.action || 'authorize']) }] : []),
        ] }} />; })()
    : null;
  const roleBanner = !can ? <div className="mist-section"><Banner variant="status" tone="neutral" title={uiText("只读查看")}/></div> : null;
  if(!state)return <MistPage><PageHeader eyebrow={uiText('财务与成本 · 风险')} title={uiText('风险管理与合规')} actions={<Button disabled={loading||saving} onClick={()=>void refresh()}>{uiText('刷新')}</Button>}/>{error&&<FailureNotice title={'数据未加载'} detail={error} retry={()=>void refresh()}/>}<EmptyState title={uiText(loading?'正在读取风险数据':'风险数据未读取')} compact/></MistPage>;
  const visibleDialog = dialog && (!dialog.guard || isGuardAllowed(dialog.guard) || dialogSubmittingRef.current) ? dialog : null;
  if (full.active && detail) return <ListDetailPage backLabel={tab === 'signals' ? '风险预警' : '风险台账'} onBack={full.back} before={roleBanner} after={<ModuleEditorDialog spec={visibleDialog} onClose={() => setDialog(null)} />}>{detail}</ListDetailPage>;
  return <MistPage>
    <PageHeader eyebrow={uiText("财务与成本 · 风险")} title={uiText("风险管理与合规")}
      actions={<><Button icon={Download} data-ai-guide="risks.export" data-ai-guide-label={uiText("导出")} onClick={exportRows}>{uiText("导出")}</Button>{can && <Button variant="primary" icon={Plus} disabled={locked || !hasManualSource} title={uiText(hasManualSource ? undefined : canAll ? '还没有可登记的订单、客户或供应商' : '没有负责人绑定为你账号的订单或客户')} data-ai-guide="risks.create" data-ai-guide-label={uiText("手工登记")} data-ai-sensitive="false" onClick={() => setDialog(registerSpec(undefined, lock.capture()))}>{uiText("手工登记")}</Button>}</>} />
    {roleBanner}
    {error && <FailureNotice title={"数据未加载"} detail={error} retry={() => void refresh()} />}
    <Tabs<Tab> value={tab} onChange={switchTab} options={[{ value: 'signals', label: '预警', count: signals.length, guideKey: 'risks.tab.signals', guideLabel: uiText('预警') }, { value: 'ledger', label: '风险台账', count: risks.length, guideKey: 'risks.tab.ledger', guideLabel: uiText('风险台账') }]} />
    <div className="mist-section" data-risk-summary><SummaryBar items={[
      { label: '未登记预警', value: unregistered.length, hint: unregistered.filter(s => s.level === 'critical').length ? `其中严重 ${unregistered.filter(s => s.level === 'critical').length}` : undefined, hintTone: 'bad' },
      { label: '未关闭风险', value: open.length, hint: open.filter(r => r.planDue && r.planDue < day).length ? `方案逾期 ${open.filter(r => r.planDue && r.planDue < day).length}` : undefined, hintTone: 'warn' },
      { label: '待审批申请', value: escalated.length, hint: escalated.some(r => { const e = pendingEscalation(r)!; return isReviewedEscalation(e) && e.reviewerIds!.includes(meId); }) ? '需要你答复' : undefined, hintTone: 'warn' },
      { label: '本月关闭', value: monthClosed.length },
    ]} /></div>
    <Toolbar>
      <Segmented<TypeFilter> ariaLabel={uiText("风险类型")} value={typeFilter} onChange={setTypeFilter} options={[{ value: 'all', label: '全部类型' }, ...typeCounts(tab === 'signals' ? signals : risks.map(r => ({ type: riskType(r) })))]} />
      {tab === 'ledger' && <Segmented<LedgerFilter> ariaLabel={uiText("状态")} value={ledgerFilter} onChange={setLedgerFilter} options={[{ value: 'open', label: `未关闭 ${open.length}` }, { value: 'escalated', label: `待审批 ${escalated.length}` }, { value: 'closed', label: `已关闭 ${risks.length - open.length}` }, { value: 'all', label: '全部' }]} />}
    </Toolbar>
    <ListDetail freezeLayout={!!dialog} drawerOpen={drawer && !!detail} onDrawerClose={() => setDrawer(false)} drawerTitle={selSignal?.title || selRisk?.title || ''} preserveDrawerTitle={!!(selSignal || selRisk)}
      list={<Card>{tab === 'signals'
        ? <DataTable ariaLabel={uiText("风险预警")} loading={loading} rows={signalRows} rowKey={s => s.key} selectedKey={selSignal?.key} density="comfy" onRowClick={s => pick(s.key)} columns={signalCols} empty={<EmptyState icon={ShieldCheck} title={uiText(signals.length && typeFilter !== 'all' ? '没有符合筛选的预警' : '当前没有预警')} description={signals.length && typeFilter !== 'all' ? uiText('换一个类型筛选。') : undefined} action={signals.length && typeFilter !== 'all' ? <Button onClick={() => setTypeFilter('all')}>{uiText("清除筛选")}</Button> : undefined} />} />
        : <DataTable ariaLabel={uiText("风险台账")} loading={loading} rows={ledgerRows} rowKey={r => r.id} selectedKey={selRisk?.id} density="comfy" onRowClick={r => pick(r.id)} columns={ledgerCols} empty={<EmptyState icon={ShieldCheck} title={uiText(risks.length ? '没有符合筛选的风险' : '还没有登记风险')} description={uiText(risks.length ? '换一个状态或类型筛选。' : '从预警登记，或手工登记订单风险。')} action={risks.length && (typeFilter !== 'all' || ledgerFilter !== 'all') ? <Button onClick={() => { setTypeFilter('all'); setLedgerFilter('all'); }}>{uiText("清除筛选")}</Button> : undefined} />} />}</Card>}
      detail={detail || placeholder} summary={summary ?? placeholder} />
    <ModuleEditorDialog spec={visibleDialog} onClose={() => setDialog(null)} />
  </MistPage>;
}

function SignalDetail({ s, risk, registerReason, locked, onRegister, onOpenRisk, onSource }: { s: RiskSignal; risk?: RiskRecord; registerReason: string | false; locked: boolean; onRegister: () => void; onOpenRisk: (id: string) => void; onSource?: () => void }) {
  const lm = riskLevelMeta(s.level);
  return <DetailBody data-signal-detail={s.key} heading={<div><span className="mist-muted">{ui`${uiText(RISK_TYPE_LABEL[s.type])}预警`} · {uiText(SOURCE_LABEL[s.source.kind])}</span><div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{s.title}</div></div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={lm.tone}>{uiText(lm.label)}</Pill><Pill>{uiText(RISK_TYPE_LABEL[s.type])}</Pill>{risk ? <Pill tone={STATE_TONE[risk.state]}>{uiText("已登记 · ")}{uiText(RISK_STATE_LABEL[risk.state])}</Pill> : <Pill tone="warn">{uiText("未登记")}</Pill>}</div>
    <DetailBlock title={uiText("依据")}><p className="mist-sub">{s.basis}</p></DetailBlock>
    <Facts items={[{ label: '来源', value: `${uiText(SOURCE_LABEL[s.source.kind])} · ${s.source.label}` }, { label: '起始', value: <span className="mist-num">{s.since}</span> }]} />
    <ActionBar busy={locked} actions={[
      ...(onSource ? [{ label: '打开原记录', icon: ArrowUpRight, sensitive: false, onClick: onSource, primary: !!risk }] : []),
      risk ? { label: `查看风险（${risk.owner}）`, icon: FileText, sensitive: false, onClick: () => onOpenRisk(risk.id) } : { label: '登记风险', icon: Plus, guideKey: 'risks.register-signal', sensitive: false, onClick: onRegister, primary: true, hidden: !!registerReason },
    ]} />
    <p className="mist-note">{uiText("预警只读：来源记录改变后自动消失或更新。它不冻结付款、不删单、不改 QC / 账务 / 审批；实际处理在原记录完成。")}</p>
  </DetailBody>;
}

function RiskDetail({ r, state, day, me, meId, locked, writeReason, displaySource, hiddenNames = [], onAck, onPlan, onEscalate, onWithdraw, onClose, onSource, canSource, onApprovals, onShipment }: { r: RiskRecord; state: MistState | null; day: string; me: string; meId: string; locked: boolean; writeReason: string | false; displaySource?: { kind: RiskSourceKind; id: string; label: string } | null; hiddenNames?: readonly string[]; onAck: () => void; onPlan: () => void; onEscalate: (action?: RiskRequestAction) => void; onWithdraw: () => void; onClose: () => void; onSource: (k: RiskSourceKind, id: string) => void; canSource?: (k: RiskSourceKind, id?: string, signalKey?: string) => boolean; onApprovals?: () => void; onShipment?: (shipmentId?: string) => void }) {
  const rawSrc = riskSource(state, r);
  const src = displaySource !== undefined ? displaySource : rawSrc, esc = pendingEscalation(r), done = r.state === 'Resolved';
  const level = riskEffectiveLevel(state, r, day), high = isHighRisk(level), raised = level !== r.level;
  const decided = (r.escalations || []).filter(e => e.decision !== 'pending');
  const eventHiddenNames = rawSrc?.label && src && rawSrc.label !== src.label
    ? [...new Set([...hiddenNames, rawSrc.label])].sort((a, b) => b.length - a.length)
    : hiddenNames;
  const events = (state?.events || []).filter(e => e.entityId === r.id).map(e => eventHiddenNames.length ? { ...e, text: replaceHiddenRiskNames(e.text, eventHiddenNames, uiText('已隐藏')) } : e);
  const isRequester = !!esc && (esc.requesterId ? esc.requesterId === meId : esc.requestedBy === me);
  const isCurrentOwner = Boolean(r.ownerId && meId && r.ownerId === meId);
  const canWithdraw = isRequester || isCurrentOwner;
  const listSep = interfaceLocale() === 'en-US' ? ', ' : '、';
  const decisionText = (e: RiskEscalation) => e.decision === 'withdrawn' ? ui`${e.decidedBy}撤回` : e.decision === 'approved' ? ui`${e.decidedBy}批准` : ui`${e.decidedBy}驳回`;
  const steps = [
    { label: '登记', done: true, note: `${r.createdBy || '—'} · ${shortWhen(r.createdAt)}` },
    { label: '接手', done: r.state !== 'Open', note: r.acknowledgedAt ? `${r.owner} · ${shortWhen(r.acknowledgedAt)}` : uiText('等待负责人接手') },
    { label: '制定方案', done: !!r.plan, note: r.plan ? (r.planDue ? `${ui`计划 ${r.planDue}`}${!done && r.planDue < day ? uiText('（已逾期）') : ''}` : uiText('未设计划完成日')) : uiText('未制定'), noteTone: !done && r.planDue && r.planDue < day ? 'bad' as const : undefined },
    ...(r.escalations?.length ? [{ label: '审批申请', done: !esc, note: esc ? `${uiText(RISK_ACTION_LABEL[esc.action || 'authorize'])} · ${ui`待 ${esc.approver} 答复`}` : decided.map(decisionText).join(listSep) }] : []),
    { label: '关闭', done, note: done ? `${r.closedBy || '—'} · ${shortWhen(r.closedAt || '')}${r.disposition === 'waived' ? ` · ${uiText('豁免')}` : r.disposition === 'closed' ? ` · ${uiText('经审批关闭')}` : ''}` : uiText(high ? '严重风险关闭须经部门主管审批' : '未关闭') },
  ];
  const stepReason = writeReason || (r.state !== 'InProgress' ? '先制定处置方案' : false);
  return <DetailBody data-risk-detail={r.id} heading={<div><span className="mist-muted">{uiText(RISK_TYPE_LABEL[riskType(r)])} · {src ? `${uiText(SOURCE_LABEL[src.kind])} ${src.label}` : uiText('来源未记录')}</span><div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{r.title}</div></div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={STATE_TONE[r.state]}>{uiText(r.disposition === 'waived' ? '已豁免' : RISK_STATE_LABEL[r.state])}</Pill><Pill tone={riskLevelMeta(level).tone}>{uiText(riskLevelMeta(level).label)}{uiText(high && !done ? ' · 高风险' : '')}</Pill><Pill>{uiText("负责人 ")}{r.owner}</Pill>{r.release && !done && <Pill tone="warn">{uiText(r.release.shipmentId ? `带风险放行已用于 ${r.release.shipmentCode || '一票出运'}` : '已获准带风险放行（可放行一票）')}</Pill>}</div>
    {raised && !done && <p className="mist-note">{uiText("登记时为")}{uiText(riskLevelMeta(r.level).label)}{uiText("，来源预警当前已升为")}{uiText(riskLevelMeta(level).label)}{uiText("，按当前等级处理。")}</p>}
    {esc && <div className="mist-col" data-risk-escalation>
      <Banner variant="status" tone="warn" title={ui`待部门主管审批 · ${uiText(RISK_ACTION_LABEL[esc.action || 'authorize'])}`} preserveTitle>{esc.requestedBy} · {shortWhen(esc.requestedAt)}：{esc.reason}</Banner>
      <ActionBar busy={locked} actions={[...(onApprovals ? [{ label: '到审批中心', icon: ArrowUpRight, sensitive: false, onClick: onApprovals }] : []), { label: '撤回申请', icon: Undo2, sensitive: false, onClick: onWithdraw, hidden: !canWithdraw || !!writeReason }]} />
    </div>}
    {!done && !writeReason && <ActionBar busy={locked} groupReasons actions={[
      { label: '接手', icon: UserCheck, guideKey: 'risks.ack', sensitive: false, onClick: onAck, primary: true, hidden: r.state !== 'Open', reason: writeReason },
      { label: r.plan ? '更新处置方案' : '制定处置方案', icon: FileText, guideKey: 'risks.plan', sensitive: false, onClick: onPlan, primary: r.state === 'Acknowledged', hidden: r.state === 'Open' || !!esc, reason: writeReason },
      { label: '申请审批', icon: Gavel, sensitive: false, onClick: () => onEscalate(high ? 'waive' : 'release'), hidden: r.state === 'Open' || !!esc, reason: stepReason },
      high
        ? { label: '申请关闭', icon: ShieldCheck, guideKey: 'risks.close', sensitive: false, onClick: () => onEscalate('close'), primary: r.state === 'InProgress' && !esc, hidden: r.state === 'Open' || !!esc, reason: stepReason }
        : { label: '关闭风险', icon: ShieldCheck, guideKey: 'risks.close', sensitive: false, onClick: onClose, primary: r.state === 'InProgress' && !esc, hidden: r.state === 'Open', reason: writeReason || (esc ? '审批申请尚未答复' : false) },
    ]} />}
    <DetailBlock title={uiText("进度")}><Checklist items={steps.map(s => ({ label: s.label, done: s.done, note: s.note, noteTone: s.noteTone }))} /></DetailBlock>
    <DetailBlock title={uiText("事实与依据")} aside={src && (!canSource || canSource(src.kind, src.id, r.signalKey)) && <Button variant="quiet" icon={ArrowUpRight} data-ai-sensitive="false" onClick={() => onSource(src.kind, src.id)}>{uiText("打开原记录")}</Button>}><p className="mist-sub" style={{ whiteSpace: 'pre-line' }}>{r.basis}</p></DetailBlock>
    {r.plan && <DetailBlock title={uiText("处置方案")}><p className="mist-sub" style={{ whiteSpace: 'pre-line' }}>{r.plan}</p></DetailBlock>}
    {r.release && <DetailBlock title={uiText("带风险放行")} aside={onShipment && <Button variant="quiet" icon={ArrowUpRight} data-ai-sensitive="false" onClick={() => onShipment(r.release!.shipmentId)}>{uiText(r.release.shipmentId ? '打开出运单' : '前往出运办理')}</Button>}><p className="mist-sub">{r.release.approvedBy} · {shortWhen(r.release.at)}{uiText(" 批准：")}{r.release.note}</p><p className="mist-note">{uiText("放行只记在本风险上，原记录的冻结、出运等仍在原模块办理；风险继续跟进到关闭。")}</p></DetailBlock>}
    {decided.length > 0 && <DetailBlock title={uiText("审批记录")}><div className="mist-col" style={{ gap: 0 }}>{decided.map(e => <div key={e.id} className="mist-col mist-quote-line" style={{ gap: 4, padding: '8px 0' }}>
      <div className="mist-row" style={{ gap: 8 }}><Pill tone={e.decision === 'approved' ? 'ok' : 'neutral'}>{uiText(isReviewedEscalation(e) ? DECISION_LABEL[e.decision] : e.decision === 'approved' ? '已授权' : DECISION_LABEL[e.decision])}</Pill>{e.action && <Pill>{uiText(RISK_ACTION_LABEL[e.action])}</Pill>}<span className="mist-muted">{e.requestedBy} → {e.decidedBy} · {shortWhen(e.decidedAt)}</span></div>
      <small className="mist-muted">{uiText("申请：")}{e.reason}</small>{e.decisionNote && <small>{uiText(e.decision === 'withdrawn' ? '撤回原因' : '意见')}：{e.decisionNote}</small>}</div>)}</div></DetailBlock>}
    {done && <DetailBlock title={uiText(r.disposition === 'waived' ? '豁免依据' : '关闭依据')}><p className="mist-sub" style={{ whiteSpace: 'pre-line' }}>{r.resolution}</p></DetailBlock>}
    <DetailBlock title={uiText("操作记录")}>{events.length ? <Timeline events={events.map(e => ({ who: e.actor, when: businessWhen(e.at), text: e.text }))} /> : <span className="mist-muted">{uiText("暂无记录。")}</span>}</DetailBlock>
    {!r.type && <span className="mist-note"><AlertTriangle size={12} />{uiText(" 早期登记的风险，未记录类型与来源类别，按订单来源显示。")}</span>}
  </DetailBody>;
}
