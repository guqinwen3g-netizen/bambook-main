import { businessInputInstant, businessNow } from '../../runtime/businessClock';
import { isCalendarDay, parseStrictBusinessInstant } from '../../../../../server/src/shared/mistBusinessClock';
import { MistPresentedErrorContext } from '../../runtime/errorPresentation';
import { interfaceLocale, uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { collectHiddenTextTokens, maskQcLocation, maskSupplierLocation, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
/** QC 工作台：先选面料 / 成衣专业板块，再分样品评审 / 生产检验；任务按工厂与检查地点分组，详情承接报告、门禁与业务恢复。 */
import React from 'react';
import { ArrowRight, CalendarClock, ChevronDown, ChevronRight, ClipboardCheck, Columns3, Download, Layers, List, Plus, RefreshCw, Repeat2, SearchX, Ship, Shirt, UserRoundCheck } from 'lucide-react';
import { FormFooter, BackLink, Banner, Button, Card, CardBody, CardButton, useTabNavigation, CardHeader, DataTable, Dialog, Dropdown, EmptyState, Facts, Field, FormGrid, Icon, Kanban, MeasurementTable, MistPage, Mono, PageHeader, Pill, Pipeline, SearchField, Segmented, Select, Tabs, TextArea, TextInput, TextLink, Tile, Toolbar, UploadZone, sanitizePastedNumber, useToast, type Tone } from '../../../../../components/mist';
import { PageNavigationGuardContext, runPageNavigationGuards, type PageNavigationGuard } from '../../../../../components/mist/pageNavigation';
import { developmentDomain } from '../../../../../server/src/shared/mistDevelopmentDomain';
import {fabricQcFacts,type FabricFactDraft} from '../fabricQcFacts';
import type { MistCommand, MistQc, MistState } from '../../../../../server/src/shared/mistWorkspace';
import {stableJson} from '../../../../../server/src/shared/stableJson';
import type { FulfillmentCommand, FulfillmentQcReport, FulfillmentQcTask, FulfillmentSample, FulfillmentSampleSource } from '../../../../../server/src/shared/mistFulfillment';
import { fulfillmentBranchCode, fulfillmentProductionQcPassed, fulfillmentQcSourceBlocker, fulfillmentSampleRoleLabel, fulfillmentSourceLabel, fulfillmentSourceObjectTitle, qcCancelBlocker, qcTaskUsesFabricTool } from '../../../../../server/src/shared/mistFulfillment';
import { isDomesticOrder } from '../../../../../server/src/shared/mistDomesticTrade';
import { isLineClosed } from '../../../../../server/src/shared/mistOrderClosure';
import { isDirectIqcTaskPassed, isLineDepartedComplete, lineShipping } from '../orderLineTrack';
import { useMistWorkspace, type MistWorkspaceContext } from '../../runtime/workspace';
import { useMistSession, useOptionalMistSession } from '../../runtime/auth';
import { preferredDomain, rememberPreferredDomain } from '../../runtime/domainPreference';
import { useNav } from '../../nav';
import { memberSelectOptions, workspaceMembers } from '../../runtime/members';
import { ModuleEditorDialog, type ModuleEditorSpec } from './ModuleWorkbench';
import { emptyOption, Events, field, localNow, parseSource, RecordFiles, SourceLink, sourceOptions, text, today, useEditor } from './fulfillmentKit';
import { useRouteDraft } from './useRouteDraft';
import { useRevisionLock } from './useRevisionLock';
import { useStableKeys } from './useStableKeys';
import { isOrderWritableInScope } from './PricingPage';
import { useUnsavedGuard } from './useUnsavedGuard';
import { ActionBar, DetailBlock, DetailBody, ListDetail, ListDetailPage, PreviewSummary, RecordDisclosure, shortWhen, useListDetailRoute } from './pageKit';
import { ProductionSampleNotes } from '../ProductionSampleNotes';
import { QcDispositionPanel } from './QcDispositionPanel';
import { AqlCard, FabricInspectionCard, GARMENT_CHECK_LABEL, GarmentChecksCard, aqlFromDraft, emptyAql, emptyFabric, emptyGarmentChecks, fabricFromDraft, garmentChecksFromDraft, type AqlDraft, type FabricDraft, type GarmentChecksDraft } from './QcSampling';
import { businessWhen } from './pageKit';
import { FailureNotice } from '../../runtime/FailureNotice';
import { FileName } from '../../runtime/files';
import { currentQcDisposition } from '../../../../../server/src/shared/mistQcDisposition';
import { View as AppView } from '../../../../../types';

type Domain = FulfillmentQcTask['domain'];
type Kind = FulfillmentQcTask['kind'];
type QcState = FulfillmentQcTask['state'];
type StateFilter = 'all' | QcState;
type Owner = 'all' | 'mine' | 'unclaimed';

export const QC_STATE_LABEL: Record<QcState, string> = { pending: '待认领', working: '处理中', reported: '报告已回传', blocked: '质量阻断', awaiting_business: '待业务恢复' };
const QC_STATE_TONE: Record<QcState, Tone> = { pending: 'warn', working: 'neutral', reported: 'ok', blocked: 'bad', awaiting_business: 'warn' };
const RESULT_LABEL: Record<MistQc['result'], string> = { pass: '通过', conditional: '有保留通过', reject: '不通过' };
const RESULT_TONE: Record<MistQc['result'], Tone> = { pass: 'ok', conditional: 'warn', reject: 'bad' };
const DOMAIN_LABEL: Record<Domain, string> = { fabric: '面料QC', garment: '成衣QC' };
const KIND_LABEL: Record<Kind, string> = { sample: '样品评审', production: '生产检验', quarantine: '退料复检', incoming: '来料检验', patrol: '巡检' };
const isNok = (task: FulfillmentQcTask) => task.state === 'blocked' || task.state === 'awaiting_business';
const isOpen = (task: FulfillmentQcTask, state?: MistState) => task.state !== 'reported' && (!state || !fulfillmentQcSourceBlocker(state, task.source));
const isOverdue = (task: FulfillmentQcTask, day: string) => (task.state === 'pending' || task.state === 'working') && !!task.due && task.due < day;
const branchKey = (task: FulfillmentQcTask) => task.source.kind === 'orderLine' && task.source.productionId ? task.source.productionId : task.id;
// Incoming material is inspected in its received unit, independently of the garment order's unit.
const qcSamplingUnit = (task: FulfillmentQcTask, state?: MistState | null) => {
  const source = task.source;
  return task.incoming?.unit || (source.kind === 'orderLine' ? state?.orderLines.find(line => line.id === source.lineId && line.orderId === source.orderId)?.unit : '') || '件';
};
const qcSourceDisplayLabel = (state: MistState, source: FulfillmentSampleSource, maskText?: (raw?: string | null) => string) => {
  const label = fulfillmentSourceLabel(state, source);
  const out = source.kind === 'developmentIncoming' ? uiText(label) : label;
  return maskText ? maskText(out) : out;
};

/** Entry-card numbers per professional domain; never a mixed fabric + garment total. */
export function qcDomainMetrics(tasks: FulfillmentQcTask[], domain: Domain, state?: MistState) {
  const scoped = tasks.filter(task => task.domain === domain);
  return {
    samples: scoped.filter(task => task.kind === 'sample' && (task.state === 'pending' || task.state === 'working') && isOpen(task, state)).length,
    branches: new Set(scoped.filter(task => task.kind === 'production' && isOpen(task, state)).map(branchKey)).size,
    nok: scoped.filter(task => isNok(task) && isOpen(task, state)).length,
    total: scoped.length,
  };
}

/** What the source module may do next, derived only from the task's recorded state and decisions. */
/** 外部客户订单的样品由客户确认；内部需求由需求方确认（与生产核对同一口径）。 */
const externalCustomer = (task: FulfillmentQcTask, state?: MistState | null) => task.source.kind === 'orderLine' && state?.orders.find(order => order.id === (task.source as { orderId: string }).orderId)?.governance?.contract.kind === 'external';
function qcGate(task: FulfillmentQcTask, state?: MistState | null): { tone: Tone; title: string; text: string } {
  switch (task.state) {
    case 'pending': return { tone: 'warn', title: '待认领', text: '' };
    case 'working': return { tone: 'accent', title: '检查中', text: '' };
    case 'blocked': {
      if (task.kind === 'incoming' && task.incoming && !task.incoming.releasedAt) {
        return { tone: 'bad', title: 'QC未通过', text: uiText('待仓库拒收或复验') };
      }
      if (task.kind === 'quarantine') {
        return { tone: 'bad', title: 'QC未通过', text: uiText('待仓库退供应商或报废') };
      }
      if (task.kind === 'sample') {
        return { tone: 'bad', title: 'QC未通过', text: uiText('待重新送样或复验') };
      }
      const currentDisp = currentQcDisposition(task);
      if (currentDisp?.kind === 'rework' && currentDisp.status !== 'rejected') {
        return { tone: 'bad', title: 'QC未通过', text: uiText('已登记返工，待复验报告') };
      }
      if (currentDisp?.kind === 'concession' && currentDisp.status === 'pending') {
        return { tone: 'bad', title: 'QC未通过', text: uiText('让步接收待审批') };
      }
      return { tone: 'bad', title: 'QC未通过', text: uiText('待订单负责人处置') };
    }
    case 'awaiting_business': return { tone: 'warn', title: '待业务恢复', text: uiText('待业务员确认恢复') };
    case 'reported':
      if (task.kind === 'quarantine') return { tone: 'ok', title: task.quarantine?.disposedAt ? '已处置' : '报告已回传', text: task.quarantine?.disposedAt ? '' : uiText('待仓库处置') };
      if (task.kind === 'incoming') return { tone: task.incoming?.releasedAt ? 'ok' : 'accent', title: task.incoming?.releasedAt ? '已放行入库' : '待仓库放行', text: task.incoming?.releasedAt ? '' : uiText('待仓库确认入库放行') };
      if (task.kind === 'patrol') return { tone: 'ok', title: '报告已回传', text: '' };
      if (task.kind === 'production') return { tone: 'ok', title: task.businessContinued ? '已恢复' : '报告已回传', text: '' };
      if (task.source.kind === 'version') return { tone: 'ok', title: '报告已回传', text: '' };
      if (task.businessContinued) return { tone: 'ok', title: '业务已继续', text: '' };
      if (task.businessConfirmation?.result === 'approved') return { tone: 'accent', title: '待业务确认', text: uiText('待业务员确认继续') };
      if (task.businessConfirmation?.result === 'rejected') return { tone: 'bad', title: '未采用', text: task.businessConfirmation.note };
      return { tone: 'accent', title: externalCustomer(task, state) ? '待客户确认' : '待需求方确认', text: uiText(externalCustomer(task, state) ? '待业务员记录客户决定' : '待业务员记录需求方决定') };
  }
}
function qcTaskTone(task: FulfillmentQcTask, state?: MistState | null): Tone {
  if (task.state === 'reported') return qcGate(task, state).tone;
  return QC_STATE_TONE[task.state];
}

type TaskGroup = { key: string; factory: string; location: string; tasks: FulfillmentQcTask[]; open: number; earliest: string; contacts: string[] };
/** Reports are append-only; decisions must stay on the report and business outcome actually reviewed. */
const decisionFingerprint=(task:FulfillmentQcTask)=>stableJson({source:task.source,domain:task.domain,kind:task.kind,sampleId:task.sampleId,state:task.state,reportIds:task.reportIds,confirmation:task.businessConfirmation||null,continued:task.businessContinued||null,dispositions:task.dispositions||[]});
/** Factory × inspection site groups: open work first, earliest planned inspection first. */
export function groupTasks(tasks: FulfillmentQcTask[], state?: MistState, canReadSuppliers = true, canReadCustomers = true): TaskGroup[] {
  const hiddenTokens = state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : [];
  const maskGroupText = (raw?: string | null) => (raw && hiddenTokens.length ? replaceHiddenCounterpartyNames(raw, hiddenTokens, uiText('已隐藏')) : (raw || ''));
  const groups = new Map<string, TaskGroup>();
  for (const task of tasks) {
    const factoryKey = canReadSuppliers ? task.factory : '__masked__';
    const factoryDisplay = canReadSuppliers ? (maskGroupText(task.factory) || '工厂未记录') : uiText('已隐藏');
    const rawMaskedLoc = maskQcLocation(task.location, task, state, canReadSuppliers);
    const maskedLoc = rawMaskedLoc === uiText('已隐藏') ? rawMaskedLoc : maskGroupText(rawMaskedLoc);
    const locIsHidden = !canReadSuppliers && Boolean(task.location?.trim()) && (maskedLoc === uiText('已隐藏') || maskedLoc !== (task.location || ''));
    const locKey = locIsHidden ? '__masked_loc__' : maskedLoc;
    const key = `${factoryKey}\u0000${locKey}`;
    const group = groups.get(key) || { key, factory: factoryDisplay, location: maskedLoc || '地点未记录', tasks: [], open: 0, earliest: '', contacts: [] };
    group.tasks.push(task);
    if (isOpen(task, state)) { group.open++; if (task.due && (!group.earliest || task.due < group.earliest)) group.earliest = task.due; }
    const safeContact = canReadSuppliers && task.contact ? maskGroupText(task.contact) : '';
    if (safeContact && !group.contacts.includes(safeContact)) group.contacts.push(safeContact);
    groups.set(key, group);
  }
  for (const group of groups.values()) group.tasks.sort((a, b) => Number(isOpen(b, state)) - Number(isOpen(a, state)) || (isOpen(a, state) ? (a.due || '9').localeCompare(b.due || '9') : b.createdAt.localeCompare(a.createdAt)));
  return [...groups.values()].sort((a, b) => Number(b.open > 0) - Number(a.open > 0) || (a.earliest || '9').localeCompare(b.earliest || '9') || a.factory.localeCompare(b.factory));
}

const formatQtyUnit = (qty: string | number, unit?: string | null) => {
  const label = uiUnit(unit);
  return label ? `${qty} ${label}` : String(qty);
};

function taskSubject(state: MistState, task: FulfillmentQcTask) {
  if (task.kind === 'quarantine' && task.quarantine) return `${task.quarantine.name} · ${formatQtyUnit(task.quarantine.quantity, task.quarantine.unit)}`;
  if (task.kind === 'incoming' && task.incoming) return `${task.incoming.name} · ${formatQtyUnit(task.incoming.quantity, task.incoming.unit)}`;
  const sample = state.fulfillment.samples.find(item => item.id === task.sampleId);
  if (sample) return [sample.code, uiText(sample.role ? fulfillmentSampleRoleLabel(sample.role) : '开发样'), sample.color, sample.size].filter(Boolean).join(' · ');
  if (task.source.kind === 'version') return uiText('开发返样');
  const production = state.productions.find(item => task.source.kind === 'orderLine' && item.id === task.source.productionId);
  return production ? `${uiText('生产分支')} ${production.code}` : uiText('订单条目');
}

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
const runWithRevision = (
  runFn: MistWorkspaceContext['run'],
  command: MistCommand,
  expectedRevision: number | undefined,
) => {
  const rev = validRevision(expectedRevision);
  return rev !== undefined ? runFn(command, { expectedRevision: rev }) : runFn(command);
};

export function QcWorkbenchPage() {
  const locale = useInterfaceLanguage();
  const presentedError=React.useContext(MistPresentedErrorContext);
  const { state, run, error, refresh, loading, saving, pending, pendingCreate, workspace, getLiveRevision } = useMistWorkspace(), session = useMistSession(), { route, go } = useNav(), editor = useEditor(), toast = useToast();
  const curWorkspaceId = workspace?.id ?? '';
  const curUserId = session.user?.id ?? '';
  const curSessionKey = session.sessionKey ?? '';
  const scopeKey = `${curSessionKey}\0${curUserId}\0${curWorkspaceId}`;
  const scopeEpochRef = React.useRef(0);
  const prevScopeRef = React.useRef({ workspaceId: curWorkspaceId, userId: curUserId, sessionKey: curSessionKey });
  const liveSource=React.useRef({state,workspace,session,workspaceId:workspace?.id,revision:workspace?.revision,scopeKey});
  React.useLayoutEffect(() => {
    liveSource.current={state,workspace,session,workspaceId:workspace?.id,revision:workspace?.revision,scopeKey};
  }, [state, workspace, session, workspace?.id, workspace?.revision, scopeKey]);
  const readLiveRevision = () => {
    const g = validRevision(getLiveRevision?.());
    const p = validRevision(liveSource.current.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const revLock = useRevisionLock(scopeKey, validRevision(workspace?.revision), undefined, readLiveRevision);
  const captureActionRevision = (): { current: number | undefined } => ({ current: revLock.capture().expectedRevision });
  const [domain, setDomain] = React.useState<Domain>(() => session.hasPermission('qc:fabric_chain:write') && !session.hasPermission('qc:garment_chain:write') ? 'fabric' : (preferredDomain({ userId: session.user?.id, workspaceId: workspace?.id, state }) || 'garment')), [kind, setKind] = React.useState<Kind>('sample');
  const domainTabs = useTabNavigation(['fabric', 'garment'] as const, domain);
  const [query, setQuery] = React.useState(''), [stateFilter, setStateFilter] = React.useState<StateFilter>('all'), [owner, setOwner] = React.useState<Owner>('all'), [mode, setMode] = React.useState<'groups' | 'board'>('groups');
  const [selected, setSelected] = useRouteDraft(route.id || ''), [reportTaskId, setReportTaskId] = useRouteDraft(''), [failure, setFailure] = useRouteDraft('');
  const selectedRef = React.useRef(selected);
  React.useLayoutEffect(() => {
    selectedRef.current = selected;
  }, [selected]);
  const [dialog, setDialog] = useRouteDraft<ModuleEditorSpec | null>(null), [drawer, setDrawer] = React.useState(!!route.id), [collapsed, setCollapsed] = React.useState<string[]>([]), [busy, setBusy] = React.useState(false);
  const mountedRef = React.useRef(true);
  const actionLock = React.useRef<symbol | null>(null);
  React.useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; scopeEpochRef.current += 1; actionLock.current = null; }; }, []);
  React.useEffect(() => {
    const prev = prevScopeRef.current;
    const isColdHydrate = !prev.workspaceId && !!curWorkspaceId && prev.userId === curUserId && prev.sessionKey === curSessionKey;
    const changed = prev.workspaceId !== curWorkspaceId || prev.userId !== curUserId || prev.sessionKey !== curSessionKey;
    prevScopeRef.current = { workspaceId: curWorkspaceId, userId: curUserId, sessionKey: curSessionKey };
    if (!changed || isColdHydrate) return;
    scopeEpochRef.current += 1;
    actionLock.current = null;
    setBusy(false);
    setDialog(null);
    setReportTaskId('');
    editor.open(null);
  }, [curWorkspaceId, curUserId, curSessionKey, setDialog, setReportTaskId, editor.open]);
  const full = useListDetailRoute();
  const all = state?.fulfillment.qcTasks || [], day = today();
  React.useEffect(() => {
    const task = all.find(t => t.id === route.id);
    if (task) { setSelected(task.id); setDomain(task.domain); setKind(task.kind); return; }
    if (route.id) return;
    setSelected('');
    if (route.section === 'sample' || route.section === 'production' || route.section === 'quarantine' || route.section === 'incoming' || route.section === 'patrol') setKind(route.section);
    if (route.versionId) { const dev = state?.devs.find(d => d.id === state.versions.find(v => v.id === route.versionId)?.devId); if (dev) setDomain(developmentDomain(dev.values)); }
    else if (route.orderLineId) { const orderId = state?.orderLines.find(l => l.id === route.orderLineId)?.orderId; const order = state?.orders.find(o => o.id === orderId); if (order) setDomain(order.type); }
  }, [route.id, route.section, route.versionId, route.orderLineId, route.productionId, state?.fulfillment.qcTasks]);
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const canReadCustomers = session.hasPermission('relations:read');
  const hiddenPartyNames = React.useMemo(() => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, state ? hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms : undefined), [state, canReadCustomers, canReadSuppliers]);
  const maskQcText = React.useCallback((raw?: string | null) => (raw && hiddenPartyNames.length ? replaceHiddenCounterpartyNames(raw, hiddenPartyNames, uiText('已隐藏')) : (raw || '')), [hiddenPartyNames]);
  const maskQcPlace = React.useCallback((loc: string | undefined, task: FulfillmentQcTask) => {
    const base = maskQcLocation(loc, task, state, canReadSuppliers);
    return base === uiText('已隐藏') ? base : maskQcText(base);
  }, [state, canReadSuppliers, maskQcText]);
  const cleanQcSearch = (raw: string | undefined) => stripHiddenCounterpartyNames(raw, hiddenPartyNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers });
  const scoped = all.filter(t => t.domain === domain && t.kind === kind);
  const needle = query.trim().toLowerCase();
  const searched = scoped.filter(t => {
    if (!needle) return owner === 'all' || (owner === 'mine' ? t.assigneeId === session.user?.id : !t.assigneeId);
    const visibleLoc = maskQcLocation(t.location, t, state, canReadSuppliers);
    const searchableLoc = !canReadSuppliers && Boolean(t.location?.trim()) && visibleLoc === uiText('已隐藏') ? '' : cleanQcSearch(visibleLoc);
    return `${t.code} ${canReadSuppliers ? cleanQcSearch(t.factory) : ''} ${searchableLoc} ${canReadSuppliers ? cleanQcSearch(t.contact) : ''} ${t.requestedBy} ${t.assignee} ${state ? cleanQcSearch(fulfillmentSourceObjectTitle(state, t.source)) : ''} ${state ? cleanQcSearch(fulfillmentSourceLabel(state, t.source)) : ''} ${state ? cleanQcSearch(taskSubject(state, t)) : ''}`.toLowerCase().includes(needle)
      && (owner === 'all' || (owner === 'mine' ? t.assigneeId === session.user?.id : !t.assigneeId));
  });
  const rows = searched.filter(t => stateFilter === 'all' || t.state === stateFilter);
  const current = all.find(t => t.id === selected);
  const canFabricQc = session.hasPermission('qc:fabric_chain:write');
  const canGarmentQc = session.hasPermission('qc:garment_chain:write');
  const canQc = (d: Domain) => (d === 'fabric' ? canFabricQc : canGarmentQc);
  const canBusiness = session.hasPermission('orders:write');
  const canProductsWrite = session.hasPermission('products:write');
  const canRelease = session.hasPermission('inventory:write');
  const canInspect = session.hasPermission('qc:inspect');
  const canRequest = canBusiness || canProductsWrite;
  const canPatrol = canInspect && canQc(domain);
  const dialogPermRef = React.useRef<'business' | 'fabricQc' | 'garmentQc' | 'patrolFabric' | 'patrolGarment' | 'release' | 'cancelVersion' | 'cancelOrder' | null>(null);
  const openDialog = (perm: NonNullable<typeof dialogPermRef.current>, spec: ModuleEditorSpec) => {
    dialogPermRef.current = perm;
    setDialog(spec);
  };
  const closeDialog = () => {
    dialogPermRef.current = null;
    setDialog(null);
  };
  const locked = !state || busy || saving || !!pending || !!pendingCreate;
  const reportTask = all.find(t => t.id === reportTaskId);
  React.useEffect(() => {
    if (busy || saving) return;
    if (reportTask && !canQc(reportTask.domain)) {
      setReportTaskId('');
    }
    if (editor.spec && !canRequest) {
      editor.open(null);
    }
    const perm = dialogPermRef.current;
    if (dialog && perm) {
      const allowed = perm === 'business' ? canBusiness
        : perm === 'fabricQc' ? canFabricQc
        : perm === 'garmentQc' ? canGarmentQc
        : perm === 'patrolFabric' ? (canInspect && canFabricQc)
        : perm === 'patrolGarment' ? (canInspect && canGarmentQc)
        : perm === 'release' ? canRelease
        : perm === 'cancelVersion' ? canProductsWrite
        : canBusiness;
      if (!allowed) {
        dialogPermRef.current = null;
        setDialog(null);
      }
    }
  }, [busy, saving, reportTask, canFabricQc, canGarmentQc, editor.spec, editor.open, canRequest, dialog, canBusiness, canInspect, canRelease, canProductsWrite, setReportTaskId, setDialog]);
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
  if (reportTask) return <QcReportEditor key={`${scopeKey}:${reportTask.id}`} task={reportTask} onClose={() => setReportTaskId('')} />;
  if (editor.spec) return editor.view;

  const pick = (task: FulfillmentQcTask) => {
    const runPick = () => {
      setSelected(task.id);
      setDrawer(true);
      const productionId = task.source.kind === 'orderLine' ? task.source.productionId : route.productionId;
      const orderLineId = task.source.kind === 'orderLine' ? task.source.lineId : route.orderLineId;
      go('qc-workbench', task.id, { section: task.kind, ...(productionId ? { productionId } : {}), ...(orderLineId ? { orderLineId } : {}) }, { keepScroll: true });
    };
    if (selected === task.id && drawer) { runPick(); return; }
    guardChildLeave(runPick);
  };
  const changeDomain = (value: Domain) => { if (value === domain) return; guardChildLeave(() => { setDomain(value); rememberPreferredDomain(value, { userId: session.user?.id, workspaceId: workspace?.id }); setSelected(''); setStateFilter('all'); go('qc-workbench', undefined, { section: kind }); }); };
  const changeKind = (value: Kind) => { if (value === kind) return; guardChildLeave(() => { setKind(value); setSelected(''); setStateFilter('all'); go('qc-workbench', undefined, { section: value }); }); };
  const act = async (command: FulfillmentCommand, done?: string) => {
    if (actionLock.current) return;
    const token = Symbol('qc-workbench-action');
    const boundScopeKey = liveSource.current.scopeKey;
    const boundEpoch = scopeEpochRef.current;
    const boundSelected = selectedRef.current;
    const openedRevision = captureActionRevision();
    const isCurrent = () => mountedRef.current && liveSource.current.scopeKey === boundScopeKey && scopeEpochRef.current === boundEpoch && selectedRef.current === boundSelected;
    actionLock.current = token;
    setFailure(''); setBusy(true);
    try { await runLockedAt(command, openedRevision, boundScopeKey, boundEpoch); if (isCurrent() && done) toast(done); }
    catch (e) { if (isCurrent()) setFailure(e instanceof Error ? e.message : String(e)); }
    finally {
      const released = actionLock.current === token;
      if (released) actionLock.current = null;
      if (released && mountedRef.current) setBusy(false);
    }
  };
  const runLockedAt = async (
    command: MistCommand,
    openedRevision: number | { current: number | undefined } | undefined,
    boundScopeKey: string,
    boundEpoch: number,
  ) => {
    if (liveSource.current.scopeKey !== boundScopeKey || scopeEpochRef.current !== boundEpoch) {
      throw new Error('QC资料或工作区已切换，请重新打开后核对');
    }
    const rev = typeof openedRevision === 'object' && openedRevision !== null ? openedRevision.current : openedRevision;
    try {
      const receipt = await runWithRevision(run, command, rev);
      if (validRevision((receipt as { revision?: unknown } | undefined)?.revision) !== undefined) {
        revLock.recordReceipt(rev, receipt, boundScopeKey, boundEpoch);
        if (typeof openedRevision === 'object' && openedRevision !== null && liveSource.current.scopeKey === boundScopeKey && scopeEpochRef.current === boundEpoch) {
          openedRevision.current = revLock.capture().expectedRevision;
        }
      }
      return receipt;
    } catch (err) {
      const snap = { scope: boundScopeKey, epoch: boundEpoch, expectedRevision: rev };
      if (revLock.refreshOnConflict(snap, err, readLiveRevision()) && typeof openedRevision === 'object' && openedRevision !== null) {
        openedRevision.current = snap.expectedRevision;
      }
      throw err;
    }
  };
  const sampleDomain = (sample: FulfillmentSample): Domain | undefined => {
    const src = sample.source;
    if (src.kind === 'orderLine') return state?.orders.find(o => o.id === src.orderId)?.type;
    if (src.kind === 'version') { const dev = state?.devs.find(d => d.id === state.versions.find(v => v.id === src.versionId)?.devId); return dev ? developmentDomain(dev.values) : undefined; }
    return sample.category === '面料' ? 'fabric' : sample.category === '成衣' ? 'garment' : undefined;
  };
  const productionDomain = (productionId: string): Domain | undefined => {
    const job = state?.productions.find(p => p.id === productionId);
    return job ? state?.orders.find(o => o.id === job.orderId)?.type : undefined;
  };
  const versionDomain = (versionId: string): Domain | undefined => {
    const dev = state?.devs.find(d => d.id === state.versions.find(v => v.id === versionId)?.devId);
    return dev ? developmentDomain(dev.values) : undefined;
  };
  const qcMeId = session.user?.id || '';
  const qcAccess = workspace?.access;
  const isQcDevWritable = (devId?: string) => {
    const manageable = qcAccess?.manageableCustomerIds;
    if (!state || !Array.isArray(manageable)) return true;
    if (!devId) return false;
    const dev = state.devs.find(d => d.id === devId);
    if (!dev) return false;
    if (dev.customerId && manageable.includes(dev.customerId)) return true;
    if (qcMeId && dev.ownerId === qcMeId) return true;
    const inTeamViews = (k: string, recId?: string) =>
      Boolean(recId && Object.values(qcAccess?.teamViews ?? {}).some(refs => refs?.some(r => r.kind === k && r.id === recId)));
    if (inTeamViews('development', dev.id)) return true;
    return (state.crm?.opportunities ?? []).some(o => ((Boolean(qcMeId) && o.ownerId === qcMeId) || inTeamViews('opportunity', o.id)) && o.devIds?.includes(dev.id));
  };
  const isQcOrderWritable = (orderId?: string) => {
    if (!state || !Array.isArray(qcAccess?.manageableCustomerIds)) return true;
    if (!orderId) return false;
    return isOrderWritableInScope(state.orders.find(o => o.id === orderId), state, qcAccess, qcMeId);
  };
  const isQcTaskSourceWritable = (task?: FulfillmentQcTask) => {
    if (!task) return false;
    if (task.source.kind === 'version') return isQcDevWritable(task.source.devId);
    if (task.source.kind === 'orderLine') return isQcOrderWritable(task.source.orderId);
    return true;
  };
  const displayFactory = (raw?: string) => (!canReadSuppliers ? uiText('已隐藏') : (raw || uiText('未记录')));
  const sampleQcSources = [emptyOption, ...[...(state?.fulfillment.samples || []).filter(sample => (sample.source.kind === 'version' || sample.source.kind === 'orderLine') && (sample.source.kind === 'version' ? (session.hasPermission('products:write') && isQcDevWritable(sample.source.devId)) : (session.hasPermission('orders:write') && isQcOrderWritable(sample.source.orderId))) && !!sampleDomain(sample)).map(sample => ({ value: 'sample:' + sample.id, label: [sample.code, maskQcText(sample.name), sample.role ? fulfillmentSampleRoleLabel(sample.role) : '开发样', state ? fulfillmentBranchCode(state, sample.source.kind === 'orderLine' ? sample.source.productionId : undefined) : '', sample.color, sample.size].filter(Boolean).join(' · '), same: sampleDomain(sample) === domain })), ...sourceOptions(state, true, canReadSuppliers, canReadCustomers).filter(option => { if (!option.value.startsWith('version:') || !session.hasPermission('products:write')) return false; const vid = option.value.slice(8); const ver = state?.versions.find(v => v.id === vid); return !!versionDomain(vid) && isQcDevWritable(ver?.devId); }).map(option => ({ ...option, same: versionDomain(option.value.slice(8)) === domain }))].sort((a, b) => Number(b.same) - Number(a.same)).map(({ same: _same, ...rest }) => rest)];
  const productionQcSources = [emptyOption, ...sourceOptions(state, true, canReadSuppliers, canReadCustomers).filter(option => { if (!option.value.startsWith('production:') || !session.hasPermission('orders:write')) return false; const prod = state?.productions.find(p => p.id === option.value.slice(11)); return isQcOrderWritable(prod?.orderId); }).sort((a, b) => Number(productionDomain(b.value.slice(11)) === domain) - Number(productionDomain(a.value.slice(11)) === domain))];
  // 生产检验默认在供应商的实际生产地址；样品评审沿用样品所在位置。
  const safeFactoryText = (raw?: string) => (canReadSuppliers && raw && raw !== '已隐藏' ? raw : '');
  const productionSite = (productionId: string) => {
    if (!canReadSuppliers) return '';
    const job = state?.productions.find(p => p.id === productionId), purchase = job?.sourcePurchaseId ? state?.fulfillment?.purchases.find(p => p.id === job.sourcePurchaseId) : undefined;
    return state?.market?.suppliers.find(s => s.id === purchase?.supplierId)?.address || state?.market?.suppliers.find(s => s.name === job?.factory)?.address || '';
  };
  const deriveQcSite = (raw: string) => {
    if (!state || !raw) return {};
    const sample = raw.startsWith('sample:') ? state.fulfillment.samples.find(item => item.id === raw.slice(7)) : undefined;
    const source = sample ? sample.source : raw.startsWith('production:') ? { kind: 'orderLine' as const, productionId: raw.slice(11) } : raw.startsWith('version:') ? { kind: 'version' as const, versionId: raw.slice(8) } : undefined;
    const rawFactory = source?.kind === 'orderLine' ? state.productions.find(p => p.id === source.productionId)?.factory : source?.kind === 'version' ? state.versions.find(v => v.id === source.versionId)?.factory : undefined;
    const factory = safeFactoryText(rawFactory);
    const rawSampleSite = sample?.location
      ? maskSupplierLocation(sample.location, state, canReadSuppliers, { factory: rawFactory, isFactorySite: Boolean(rawFactory) })
      : '';
    const safeSampleSite = rawSampleSite === '已隐藏' || rawSampleSite === uiText('已隐藏') || maskQcText(rawSampleSite) !== rawSampleSite ? '' : rawSampleSite;
    const site = safeSampleSite || (source?.kind === 'orderLine' && source.productionId ? productionSite(source.productionId) : '');
    return { ...(factory ? { factory } : {}), ...(site ? { location: site } : {}) };
  };
  const request = () => {
    const openedRevision = captureActionRevision();
    const boundScopeKey = liveSource.current.scopeKey;
    const boundEpoch = scopeEpochRef.current;
    const defaultKind: 'sample' | 'production' = route.productionId ? 'production' : kind === 'production' ? 'production' : 'sample';
    const defaultProdSource = route.productionId ? 'production:' + route.productionId : '';
    const defaultSampleSource = route.versionId ? (state?.fulfillment.samples.find(item => item.source.kind === 'version' && item.source.versionId === route.versionId) ? 'sample:' + state.fulfillment.samples.find(item => item.source.kind === 'version' && item.source.versionId === route.versionId)!.id : 'version:' + route.versionId) : '';
    editor.open({
      title: '从准确来源发起QC', submitLabel: '发起QC',
      sections: [
        { id: 'source', label: '类别与来源', fields: ['kind', 'sampleSource', 'productionSource'] },
        { id: 'site', label: '现场安排', fields: ['factory', 'location', 'contact', 'due'] },
      ],
      fields: [
        field('kind', '任务类别', 'select', true, [{ value: 'sample', label: '样品评审（样品 QC）' }, { value: 'production', label: '生产检验（大货 QC）' }]),
        { ...field('sampleSource', '送检来源', 'select', true, sampleQcSources), when: { key: 'kind', values: ['sample'] } },
        { ...field('productionSource', '送检来源', 'select', true, productionQcSources), when: { key: 'kind', values: ['production'] } },
        field('factory', '工厂'), field('location', '实际检查地点'), field('contact', '现场联系人', 'text', false), field('due', '预计检查日', 'date'),
      ],
      initialValues: { kind: defaultKind, sampleSource: defaultSampleSource, productionSource: defaultProdSource, factory: safeFactoryText(state?.productions.find(p => p.id === route.productionId)?.factory || state?.versions.find(v => v.id === route.versionId)?.factory), location: route.productionId ? productionSite(route.productionId) : '', contact: '', due: today() },
      derive: (key, value) => {
        if (key === 'sampleSource' || key === 'productionSource') return deriveQcSite(String(value || ''));
        return {};
      },
      submit: async values => {
        const liveState = liveSource.current.state;
        if (!liveState) return;
        const taskKind = text(values, 'kind') as 'sample' | 'production';
        const rawSource = taskKind === 'sample' ? text(values, 'sampleSource') : text(values, 'productionSource');
        const sample = rawSource.startsWith('sample:') ? liveState.fulfillment.samples.find(item => item.id === rawSource.slice(7)) : undefined;
        const source = sample ? sample.source : parseSource(liveState, rawSource);
        if (source.kind !== 'version' && source.kind !== 'orderLine') throw new Error('请选择准确系统实物');
        const sourceDev = source.kind === 'version' ? liveState.devs.find(d => d.id === source.devId) : undefined;
        const sourceOrder = source.kind === 'orderLine' ? liveState.orders.find(o => o.id === source.orderId) : undefined;
        const taskDomain = source.kind === 'version'
          ? (sourceDev ? developmentDomain(sourceDev.values) : undefined)
          : sourceOrder?.type;
        if (!taskDomain) throw new Error('送检来源已不可见，请重新选择');
        const saved = await runLockedAt({ type: 'fulfillment.qc.request', payload: { source, ...(sample ? { sampleId: sample.id } : {}), domain: taskDomain, kind: taskKind, factory: text(values, 'factory'), location: text(values, 'location'), contact: text(values, 'contact'), due: text(values, 'due') } }, openedRevision, boundScopeKey, boundEpoch);
        if (mountedRef.current && liveSource.current.scopeKey === boundScopeKey && scopeEpochRef.current === boundEpoch) {
          setDomain(taskDomain); setKind(taskKind); setSelected(String(saved.result.id || '')); setDrawer(true); go('qc-workbench', String(saved.result.id || ''));
        }
      },
    });
  };
  const runDecision=(id:string,baseline:string,workspaceId:string|undefined,boundScopeKey:string,boundEpoch:number,revisionBox:{current:number|undefined},command:MistCommand)=>{
    const checked=liveSource.current,current=checked.state?.fulfillment.qcTasks.find(task=>task.id===id);
    if(checked.workspaceId!==workspaceId||checked.scopeKey!==boundScopeKey||scopeEpochRef.current!==boundEpoch||!current||decisionFingerprint(current)!==baseline)throw new Error('QC资料已更新，请重新打开后核对');
    const liveNow=readLiveRevision();
    revisionBox.current=revLock.resolveRevision(liveNow)??liveNow;
    return runLockedAt(command,revisionBox,boundScopeKey,boundEpoch);
  };
  const confirmSpec = (task: FulfillmentQcTask): ModuleEditorSpec => {const baseline=decisionFingerprint(task),workspaceId=workspace?.id,boundScopeKey=liveSource.current.scopeKey,boundEpoch=scopeEpochRef.current,revisionBox={current:undefined as number|undefined};return { title: externalCustomer(task, state) ? '记录客户样品确认' : '记录需求方样品确认', submitLabel: '记录确认', fields: [field('result', externalCustomer(task, state) ? '客户决定' : '需求方决定', 'select', true, [emptyOption, { value: 'approved', label: '确认采用' }, { value: 'rejected', label: '不采用' }]), field('note', externalCustomer(task, state) ? '客户确认依据' : '需求方确认依据', 'textarea')], initialValues: { result: '', note: '' }, submit: values => runDecision(task.id,baseline,workspaceId,boundScopeKey,boundEpoch,revisionBox,{ type: 'fulfillment.qc.confirm', payload: { id: task.id, result: text(values, 'result') as 'approved' | 'rejected', note: text(values, 'note') } }) };};
  const transferSpec = (task: FulfillmentQcTask): ModuleEditorSpec => {
    const openedRevision = captureActionRevision();
    const boundScopeKey = liveSource.current.scopeKey;
    const boundEpoch = scopeEpochRef.current;
    const buildAssigneeOptions = () => {
      const live = liveSource.current;
      const liveTask = live.state?.fulfillment.qcTasks.find(t => t.id === task.id) ?? task;
      return [emptyOption, ...memberSelectOptions(workspaceMembers(live.workspace, live.state, live.session.user)).filter(option => option.value !== liveTask.assigneeId)];
    };
    return { title: `转交 ${task.code}`, submitLabel: '转交', fields: [{ ...field('assigneeId', '接收QC', 'select', true, buildAssigneeOptions()), optionsOf: () => buildAssigneeOptions() }, field('reason', '转交原因', 'textarea')], initialValues: { assigneeId: '', reason: '' }, submit: values => {
      const assigneeId = text(values, 'assigneeId');
      if (!assigneeId || !buildAssigneeOptions().some(opt => opt.value === assigneeId)) {
        throw new Error('所选接收 QC 不在当前可选成员列表中，请重新选择');
      }
      return runLockedAt({ type: 'fulfillment.qc.transfer', payload: { id: task.id, domain: task.domain, assigneeId, reason: text(values, 'reason') } }, openedRevision, boundScopeKey, boundEpoch);
    } };
  };
  const rescheduleSpec = (task: FulfillmentQcTask): ModuleEditorSpec => {
    const baseline=stableJson(task),sourceWorkspaceId=workspace?.id,boundScopeKey=liveSource.current.scopeKey,boundEpoch=scopeEpochRef.current,revisionBox={current:undefined as number|undefined};
    return { title: `改期 ${task.code}`, submitLabel: '改期', description: task.due ? `原检查日 ${task.due}` : undefined, fields: [field('due', '新检查日', 'date'), field('reason', '改期原因', 'textarea')], initialValues: { due: task.due && task.due >= today() ? task.due : today(), reason: '' }, submit: values => {
      const checked=liveSource.current,current=checked.state?.fulfillment.qcTasks.find(value=>value.id===task.id);
      if(!current||checked.workspaceId!==sourceWorkspaceId||checked.scopeKey!==boundScopeKey||scopeEpochRef.current!==boundEpoch||stableJson(current)!==baseline)throw new Error('QC任务已更新，请重新打开后核对');
      const nextDue = text(values, 'due');
      if (!isCalendarDay(nextDue)) throw new Error('新检查日格式无效');
      if (nextDue < today()) throw new Error('新检查日不能早于今天');
      if (current.due && nextDue === current.due) throw new Error('新检查日与原检查日相同');
      const liveNow=readLiveRevision();
      const checkedRev=revLock.resolveRevision(liveNow)??liveNow;
      if(!checked.workspaceId||checkedRev===undefined)throw new Error('QC资料未读取，请重新打开后核对');
      revisionBox.current=checkedRev;
      const command:MistCommand={type:'fulfillment.qc.reschedule',payload:{id:task.id,domain:task.domain,due:nextDue,reason:text(values,'reason')}};
      return runLockedAt(command,revisionBox,boundScopeKey,boundEpoch);
    } };
  };
  const releaseSpec = (task: FulfillmentQcTask): ModuleEditorSpec => {
    const openedRevision = captureActionRevision();
    const boundScopeKey = liveSource.current.scopeKey;
    const boundEpoch = scopeEpochRef.current;
    const rejected = state?.fulfillment.qcReports.find(r => r.id === task.reportIds.at(-1))?.result === 'reject';
    return { title: rejected ? '登记来料拒收' : '放行入库', submitLabel: rejected ? '登记拒收' : '放行', fields: [field('evidence', rejected ? '拒收依据' : '放行依据', 'textarea')], initialValues: { evidence: '' }, submit: values => runLockedAt({ type: 'fulfillment.qc.incoming.close', payload: { id: task.id, evidence: text(values, 'evidence') } }, openedRevision, boundScopeKey, boundEpoch) };
  };
  // QC opens its own patrol / final inspection on a released branch of this business line.
  const patrolPurposes = domain === 'fabric' ? ['坯布下机检', '首缸 / 头匹检', '中期巡检', '成品出货前检', '复查整改'] : ['首件确认', '中期巡检', '尾期检验', '复查整改'];
  const patrolSpec = (): ModuleEditorSpec => {
    const openedRevision = captureActionRevision();
    const boundScopeKey = liveSource.current.scopeKey;
    const boundEpoch = scopeEpochRef.current;
    const boundDomain = domain;
    const liveEligiblePatrolProductions = () => {
      const live = liveSource.current;
      const liveState = live.state;
      if (!liveState) return [];
      const liveAccess = live.workspace?.access;
      const liveUserId = live.session.user?.id || '';
      const orderOk = (orderId?: string) => !Array.isArray(liveAccess?.manageableCustomerIds) || (Boolean(orderId) && isOrderWritableInScope(liveState.orders.find(o => o.id === orderId), liveState, liveAccess, liveUserId));
      return (liveState.productions || []).filter(job => {
        if (job.closed) return false;
        const ord = liveState.orders.find(o => o.id === job.orderId);
        if (!ord || ord.type !== boundDomain) return false;
        if (ord.state === '已取消' || ord.state === '已作废' || ord.governance?.cancellation?.status === 'pending') return false;
        if (ord.governance && ord.governance.status !== 'approved') return false;
        return orderOk(job.orderId)
          && liveState.fulfillment.productionFacts?.some(fact => fact.productionId === job.id && fact.release);
      });
    };
    const buildPatrolProductionOptions = () => {
      const liveCanReadSup = liveSource.current.session.hasPermission('suppliers:read');
      const liveFactoryText = (raw?: string) => (liveCanReadSup && raw && raw !== '已隐藏' ? raw : '');
      return [emptyOption, ...liveEligiblePatrolProductions().map(job => ({ value: job.id, label: [job.code, liveFactoryText(job.factory)].filter(Boolean).join(' · ') }))];
    };
    return { title: '新建巡检', submitLabel: '新建巡检', fields: [{ ...field('productionId', '生产分支', 'select', true, buildPatrolProductionOptions()), optionsOf: () => buildPatrolProductionOptions() }, field('purpose', '巡检目的', 'select', true, [emptyOption, ...patrolPurposes.map(value => ({ value, label: value }))]), field('location', '检查地点'), field('contact', '现场联系人', 'text', false), field('due', '预计检查日', 'date')], initialValues: { productionId: '', purpose: '', location: '', contact: '', due: today() },
      submit: async values => {
        if (!liveSource.current.session.hasPermission(`qc:${boundDomain}_chain:write`)) {
          throw new Error('当前账号没有本板块 QC 写入权限');
        }
        const dueVal = text(values, 'due');
        if (!isCalendarDay(dueVal)) throw new Error('预计检查日格式无效');
        const prodId = text(values, 'productionId');
        if (!liveEligiblePatrolProductions().some(job => job.id === prodId)) {
          throw new Error('所选生产分支已关闭、未放行或不在当前板块可维护范围内，请重新选择');
        }
        const saved = await runLockedAt({ type: 'fulfillment.qc.patrol', payload: { productionId: prodId, purpose: text(values, 'purpose'), location: text(values, 'location'), contact: text(values, 'contact'), due: dueVal } }, openedRevision, boundScopeKey, boundEpoch);
        if (mountedRef.current && liveSource.current.scopeKey === boundScopeKey && scopeEpochRef.current === boundEpoch) {
          setKind('patrol'); setSelected(String(saved.result.id || ''));
        }
      } };
  };
  const continueSpec = (task: FulfillmentQcTask): ModuleEditorSpec => {const baseline=decisionFingerprint(task),workspaceId=workspace?.id,boundScopeKey=liveSource.current.scopeKey,boundEpoch=scopeEpochRef.current,revisionBox={current:undefined as number|undefined};return { title: task.kind === 'production' ? '确认继续生产' : '业务确认继续', submitLabel: task.kind === 'production' ? '确认继续生产' : '确认继续', fields: [field('note', '业务处理与恢复依据', 'textarea')], initialValues: { note: '' }, submit: values => runDecision(task.id,baseline,workspaceId,boundScopeKey,boundEpoch,revisionBox,{ type: 'fulfillment.qc.continue', payload: { id: task.id, note: text(values, 'note') } }) };};
  const cancelSpec = (task: FulfillmentQcTask): ModuleEditorSpec => {
    const openedRevision = captureActionRevision();
    const boundScopeKey = liveSource.current.scopeKey;
    const boundEpoch = scopeEpochRef.current;
    return {
      title: ui`取消 QC 任务 · ${task.code}`,
      submitLabel: '确认取消',
      fields: [field('reason', '取消原因', 'text', false)],
      initialValues: { reason: '' },
      submit: async values => {
        await runLockedAt({ type: 'fulfillment.qc.cancel', payload: { id: task.id, reason: text(values, 'reason'), sourceKind: task.source.kind } }, openedRevision, boundScopeKey, boundEpoch);
        if (mountedRef.current && liveSource.current.scopeKey === boundScopeKey && scopeEpochRef.current === boundEpoch) {
          toast(ui`已取消 ${task.code}`);
          setSelected('');
          setDrawer(false);
        }
      },
    };
  };

  const metrics = { fabric: qcDomainMetrics(all, 'fabric', state || undefined), garment: qcDomainMetrics(all, 'garment', state || undefined) };
  const stateCount = (value: StateFilter) => value === 'all' ? searched.length : searched.filter(t => t.state === value).length;
  const groups = groupTasks(rows, state || undefined, canReadSuppliers, canReadCustomers);
  const toggleGroup = (key: string) => setCollapsed(keys => keys.includes(key) ? keys.filter(item => item !== key) : [...keys, key]);
  const clearFilters = () => { setQuery(''); setStateFilter('all'); setOwner('all'); };
  const sourceSample = current ? state?.fulfillment.samples.find(sample => sample.id === current.sampleId) : undefined;
  const empty = scoped.length
    ? <EmptyState icon={SearchX} title={uiText("没有符合条件的QC任务")} action={<Button onClick={clearFilters}>{uiText("清除筛选")}</Button>} />
    : <EmptyState icon={ClipboardCheck} title={loading ? uiText('正在读取QC任务') : ui`还没有${uiText(DOMAIN_LABEL[domain])}的${uiText(KIND_LABEL[kind])}任务`} action={canRequest ? <Button icon={Plus} onClick={request}>{uiText("从来源发起QC")}</Button> : undefined} />;

  const list = mode === 'board'
    ? (rows.length ? <Kanban columns={[
        { id: 'pending', title: uiText('待认领'), color: 'var(--mist-ink-3)', items: rows.filter(t => t.state === 'pending') },
        { id: 'working', title: uiText('处理中'), color: 'var(--mist-accent)', items: rows.filter(t => t.state === 'working') },
        { id: 'blocked', title: uiText('质量问题'), color: 'var(--mist-bad)', items: rows.filter(isNok) },
        { id: 'reported', title: uiText('报告已回传'), color: 'var(--mist-ok)', items: rows.filter(t => t.state === 'reported') },
      ]} itemKey={t => t.id} onOpen={pick} renderCard={t => <><Mono>{t.code}</Mono><div>{state ? maskQcText(fulfillmentSourceObjectTitle(state, t.source)) : t.code}</div><div>{state ? `${uiText(maskQcText(fulfillmentSourceLabel(state, t.source)))} · ${displayFactory(t.factory)}` : `${displayFactory(t.factory)} · ${maskQcPlace(t.location, t)}`}</div><div className="mist-kb-card-foot"><Pill tone={qcTaskTone(t, state)}>{uiText(QC_STATE_LABEL[t.state])}</Pill><span className="mist-spacer" />{t.due}</div></>} /> : <Card>{empty}</Card>)
    : <div className="mist-col" data-qc-groups>
        {!groups.length && <Card>{empty}</Card>}
        {groups.map(group => { const open = !collapsed.includes(group.key); const groupTitle = `${group.factory} · ${group.location}`; return <Card key={group.key} data-qc-group={group.key}>
          <CardHeader title={groupTitle} preserveTitle sub={[group.open ? ui`${group.open} 条待办` : uiText('已回传'), group.earliest ? ui`最早 ${shortWhen(group.earliest)}` : '', !canReadSuppliers ? '' : group.contacts.length ? ui`联系人 ${group.contacts.join(locale === 'en-US' ? ', ' : '、')}` : uiText('现场联系人未记录')].filter(Boolean).join(' · ')} preserveSub
            leading={<Tile icon={domain === 'fabric' ? Layers : Shirt} tone={group.open ? 'accent' : undefined} />}
            tools={<Button size="sm" variant="quiet" icon={open ? ChevronDown : ChevronRight} aria-expanded={open} aria-label={open ? ui`收起 ${groupTitle}` : ui`展开 ${groupTitle}`} onClick={() => toggleGroup(group.key)}>{group.tasks.length}{uiText(" 条")}</Button>} />
          {open && <div className="mist-tasks">{group.tasks.map(task => <button key={task.id} type="button" className="mist-task" data-workbench-item aria-pressed={task.id === current?.id} onClick={() => pick(task)}>
            <span className="mist-task-when" data-urgent={isOverdue(task, day) || undefined}>{uiText(task.due ? shortWhen(task.due) : '未排期')}</span>
            <div style={{ minWidth: 0 }}>
              <div className="mist-task-t"><Mono>{task.code}</Mono> · {state ? maskQcText(fulfillmentSourceObjectTitle(state, task.source)) : ''}</div>
              <div className="mist-task-d">{uiText(state ? [maskQcText(fulfillmentSourceLabel(state, task.source)), task.kind === 'sample' ? maskQcText(taskSubject(state, task)) : ''].filter(Boolean).join(' · ') : '')}{uiText(" · 发起 ")}{task.requestedBy}{uiText(isOverdue(task, day) ? ' · 已过预计检查日' : '')}</div>
            </div>
            <Pill tone={qcTaskTone(task, state)}>{uiText(QC_STATE_LABEL[task.state])}</Pill>
            <span className="mist-note">{task.assignee || uiText('未认领')}</span>
            <span className="mist-go"><Icon icon={ChevronRight} size="sm" /></span>
          </button>)}</div>}
        </Card>; })}
      </div>;

  const currentProductionId = current?.source.kind === 'orderLine' ? current.source.productionId : undefined;
  const currentLineId = current?.source.kind === 'orderLine' ? current.source.lineId : undefined;
  const incomingReceipt = current?.kind === 'incoming' && current.incoming ? state?.fulfillment.receipts.find(r => r.id === current.incoming!.receiptId) : undefined;
  const incomingPurchaseId = incomingReceipt?.purchaseId;
  const backTarget = (() => {
    if (sourceSample && session.canAccessView?.(AppView.Samples) !== false) {
      return {
        label: sourceSample.role === 'shipping' ? '返回本票船样' : '返回实物样品',
        onClick: () => go('samples', sourceSample.id, sourceSample.role === 'shipping' && sourceSample.shipmentId ? { section: 'shipment:' + sourceSample.shipmentId, productionId: sourceSample.source.kind === 'orderLine' ? sourceSample.source.productionId : undefined } : sourceSample.source.kind === 'orderLine' ? { productionId: sourceSample.source.productionId } : {}),
      };
    }
    if ((current?.kind === 'production' || current?.kind === 'patrol') && currentProductionId && session.canAccessView?.(AppView.ProductionBoard) !== false) {
      return {
        label: '查看生产进度',
        onClick: () => go('production-board', undefined, { productionId: currentProductionId, ...(currentLineId ? { orderLineId: currentLineId } : {}) }),
      };
    }
    if (current?.kind === 'incoming') {
      if (incomingPurchaseId && session.canAccessView?.(AppView.Procurement) !== false) {
        return {
          label: '查看来源采购',
          onClick: () => go('procurement', incomingPurchaseId, { ...(currentLineId ? { orderLineId: currentLineId } : {}), detail: 'full' }),
        };
      }
      if (session.canAccessView?.(AppView.Inventory) !== false) {
        return {
          label: '查看库存',
          onClick: () => go('inventory', undefined, incomingPurchaseId ? { section: incomingPurchaseId } : undefined),
        };
      }
    }
    return undefined;
  })();
  const canShipments = session.hasPermission('shipments:read') && session.canAccessView?.(AppView.Shipments) !== false;
  const canProcurement = session.canAccessView?.(AppView.Procurement) !== false;
  const currentSourceWritable = isQcTaskSourceWritable(current);
  const detail = current && state
    ? <QcTaskDetail task={current} state={state} me={session.user?.id || ''} canQc={canQc(current.domain)} canBusiness={canBusiness && currentSourceWritable} canReadSuppliers={canReadSuppliers} canReadCustomers={canReadCustomers} maskQcText={maskQcText} canShipments={canShipments} canProcurement={canProcurement} locked={locked}
        onClaim={() => void act({ type: 'fulfillment.qc.claim', payload: { id: current.id, domain: current.domain } }, ui`已认领 ${current.code}`)}
        onReport={() => guardChildLeave(() => setReportTaskId(current.id))}
        onConfirm={() => openDialog('business', confirmSpec(current))}
        onContinue={() => openDialog('business', continueSpec(current))}
        onTransfer={() => openDialog(current.domain === 'fabric' ? 'fabricQc' : 'garmentQc', transferSpec(current))}
        onReschedule={() => openDialog(current.domain === 'fabric' ? 'fabricQc' : 'garmentQc', rescheduleSpec(current))}
        onCancel={!qcCancelBlocker(state, current) && currentSourceWritable && (current.source.kind === 'version' ? canProductsWrite : canBusiness) ? () => openDialog(current.source.kind === 'version' ? 'cancelVersion' : 'cancelOrder', cancelSpec(current)) : undefined}
        canRelease={canRelease}
        onRelease={() => openDialog('release', releaseSpec(current))}
        onBack={backTarget?.onClick}
        backLabel={backTarget?.label || '返回实物样品'} />
    : <EmptyState icon={ClipboardCheck} title={uiText("任务详情")} compact />;

  const summary = current && state ? (() => { const gate = qcGate(current, state);
    return <PreviewSummary openLabel="打开QC任务" onOpen={() => full.open(current.id)} data={{
      code: current.code, status: <Pill tone={qcTaskTone(current, state)}>{uiText(QC_STATE_LABEL[current.state])}</Pill>,
      title: maskQcText(fulfillmentSourceObjectTitle(state, current.source)), description: [maskQcText(fulfillmentSourceLabel(state, current.source)), current.kind === 'sample' ? maskQcText(taskSubject(state, current)) : ''].filter(Boolean).join(' · '),
      facts: [
        { label: '类型', value: `${uiText(DOMAIN_LABEL[current.domain])} · ${uiText(KIND_LABEL[current.kind])}` },
        { label: '现场', value: `${displayFactory(current.factory)} · ${maskQcPlace(current.location, current)}` },
        { label: '预计检查', value: current.due ? (isOverdue(current, day) ? <span style={{ color: 'var(--mist-bad)' }}>{current.due}{uiText(" · 已过期")}</span> : current.due) : uiText('未排期') },
        { label: 'QC', value: current.assignee || uiText('未认领') }, { label: '发起人', value: current.requestedBy },
        { label: '报告', value: current.reportIds.length ? ui`${current.reportIds.length} 份` : uiText('未回传') },
      ],
      extra: <Banner variant="status" tone={gate.tone} title={uiText(gate.title)}>{gate.text ? maskQcText(gate.text) : undefined}</Banner>,
    }} />; })() : null;
  if (full.active && current && state) return <PageNavigationGuardContext.Provider value={registerChildGuard}><ListDetailPage backLabel="QC 工作台" onBack={() => guardChildLeave(full.back)} after={<ModuleEditorDialog spec={dialog} onClose={closeDialog} />}>{detail}</ListDetailPage></PageNavigationGuardContext.Provider>;
  return <PageNavigationGuardContext.Provider value={registerChildGuard}><MistPage width="wide">
    <PageHeader eyebrow={uiText("订单履约 · 专业检验")} title={uiText("QC 工作台")}
      actions={<>
        <Button icon={RefreshCw} disabled={loading} onClick={() => void refresh()}>{uiText("刷新")}</Button>
        {canPatrol && <Button icon={Plus} disabled={locked} data-ai-guide="qc.create-patrol" data-ai-guide-label={uiText('新建巡检')} onClick={() => openDialog(domain === 'fabric' ? 'patrolFabric' : 'patrolGarment', patrolSpec())}>{uiText('新建巡检')}</Button>}
        {canRequest && <Button variant="primary" icon={Plus} disabled={locked} onClick={request}>{uiText("从来源发起QC")}</Button>}
      </>} />
    {(failure || error&&error!==presentedError) && <FailureNotice title="QC操作未完成" detail={failure || error} retry={error ? () => void refresh() : undefined} />}
    {!state ? <Card><EmptyState icon={ClipboardCheck} title={uiText(loading?'正在读取QC资料':'QC资料未读取')} /></Card> : <><div className="mist-domains" role="tablist" aria-label={uiText("QC 专业板块")} {...domainTabs.listProps}>
      {(['fabric', 'garment'] as const).map(value => { const m = metrics[value]; return <CardButton key={value} role="tab" aria-selected={domain === value} className="mist-domain" {...domainTabs.tabProps(value)} onClick={() => changeDomain(value)}>
        <span className="mist-domain-h"><Tile icon={value === 'fabric' ? Layers : Shirt} tone={domain === value ? 'accent' : undefined} /><b>{uiText(DOMAIN_LABEL[value])}</b><span className="mist-spacer" /><span className="mist-note">{uiText(canQc(value) ? '可操作' : '只读')}{uiText(" · 共 ")}{m.total}{uiText(" 条")}</span></span>
        <span className="mist-domain-nums">
          <span><small>{uiText("待处理样品")}</small><b>{m.samples}</b></span>
          <span><small>{uiText("未结生产检验")}</small><b>{m.branches}</b></span>
          <span><small>{uiText("不合格待恢复")}</small><b className={m.nok ? 'mist-tone-bad' : undefined}>{m.nok}</b></span>
        </span>
      </CardButton>; })}
    </div>
    <Tabs<Kind> value={kind} onChange={changeKind} options={[{ value: 'sample', label: uiText(KIND_LABEL.sample), count: all.filter(t => t.domain === domain && t.kind === 'sample').length }, { value: 'production', label: uiText(KIND_LABEL.production), count: all.filter(t => t.domain === domain && t.kind === 'production').length }, { value: 'quarantine', label: uiText(KIND_LABEL.quarantine), count: all.filter(t => t.domain === domain && t.kind === 'quarantine').length }, { value: 'incoming', label: uiText(KIND_LABEL.incoming), count: all.filter(t => t.domain === domain && t.kind === 'incoming').length }, { value: 'patrol', label: uiText(KIND_LABEL.patrol), count: all.filter(t => t.domain === domain && t.kind === 'patrol').length }]} />
    <div data-ai-guide="qc.tab.pending" data-ai-guide-label={uiText("待认领与状态筛选")}><Pipeline<StateFilter> value={stateFilter} onChange={setStateFilter} items={[
      { value: 'all', label: uiText('全部'), count: stateCount('all'), color: 'var(--mist-ink-2)' },
      { value: 'pending', label: uiText(QC_STATE_LABEL.pending), count: stateCount('pending'), color: 'var(--mist-warn)' },
      { value: 'working', label: uiText(QC_STATE_LABEL.working), count: stateCount('working'), color: 'var(--mist-accent)' },
      { value: 'blocked', label: uiText(QC_STATE_LABEL.blocked), count: stateCount('blocked'), color: 'var(--mist-bad)' },
      { value: 'awaiting_business', label: uiText(QC_STATE_LABEL.awaiting_business), count: stateCount('awaiting_business'), color: 'var(--mist-warn)' },
      { value: 'reported', label: uiText(QC_STATE_LABEL.reported), count: stateCount('reported'), color: 'var(--mist-ok)' },
    ]} /></div>
    <Toolbar right={<Segmented ariaLabel={uiText("视图")} value={mode} onChange={value => setMode(value as 'groups' | 'board')} options={[{ value: 'groups', icon: List, ariaLabel: '按工厂分组' }, { value: 'board', icon: Columns3, ariaLabel: '看板视图' }]} />}>
      <SearchField value={query} onChange={setQuery} placeholder={uiText("搜索任务号、来源、工厂或检查地点")} />
      <Dropdown<Owner> label={uiText("负责人")} value={owner} onChange={setOwner} options={[{ value: 'all', label: uiText('全部负责人') }, { value: 'mine', label: uiText('我认领的') }, { value: 'unclaimed', label: uiText('待认领') }]} />
    </Toolbar>
    <ListDetail freezeLayout={!!dialog} list={list} detail={detail} summary={summary} drawerOpen={drawer && !!current} onDrawerClose={() => guardChildLeave(() => setDrawer(false))} drawerTitle={current ? `${current.code} · ${uiText(KIND_LABEL[current.kind])}` : uiText('QC任务')} preserveDrawerTitle={!!current} drawerSub={current ? `${displayFactory(current.factory)} · ${maskQcPlace(current.location, current)}` : undefined} preserveDrawerSub={!!current} />
    <ModuleEditorDialog spec={dialog} onClose={closeDialog} />
    </>}
  </MistPage></PageNavigationGuardContext.Provider>;
}

function QcTaskDetail({ task, state, me, canQc, canBusiness, canReadSuppliers = true, canReadCustomers = true, maskQcText: maskQcTextProp, canRelease, canShipments = false, canProcurement = true, locked, onClaim, onReport, onConfirm, onContinue, onTransfer, onReschedule, onCancel, onRelease, onBack, backLabel }: {
  task: FulfillmentQcTask; state: MistState; me: string; canQc: boolean; canBusiness: boolean; canReadSuppliers?: boolean; canReadCustomers?: boolean; maskQcText?: (raw?: string | null) => string; canRelease?: boolean; canShipments?: boolean; canProcurement?: boolean; locked: boolean; onRelease?: () => void;
  onClaim: () => void; onReport: () => void; onConfirm: () => void; onContinue: () => void; onTransfer: () => void; onReschedule: () => void; onCancel?: () => void; onBack?: () => void; backLabel: string;
}) {
  const { go } = useNav();
  const fallbackTokens = React.useMemo(
    () => (maskQcTextProp ? [] : collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms)),
    [maskQcTextProp, state, canReadCustomers, canReadSuppliers],
  );
  const maskText = maskQcTextProp ?? ((raw?: string | null) => (raw && fallbackTokens.length ? replaceHiddenCounterpartyNames(raw, fallbackTokens, uiText('已隐藏')) : (raw || '')));
  const maskedTaskLoc = (() => { const base = maskQcLocation(task.location, task, state, canReadSuppliers); return base === uiText('已隐藏') ? base : maskText(base); })();
  const reports = state.fulfillment.qcReports.filter(report => report.taskId === task.id).slice().reverse();
  const sourceBlocker = fulfillmentQcSourceBlocker(state, task.source);
  const gate = sourceBlocker ? { tone: 'neutral' as const, title: sourceBlocker, text: '' } : qcGate(task, state), mine = !!task.assigneeId && task.assigneeId === me;
  const production = task.source.kind === 'orderLine' ? state.productions.find(item => item.id === (task.source as { productionId?: string }).productionId) : undefined;
  const po = production?.sourcePurchaseId ? state.fulfillment.purchases.find(item => item.id === production.sourcePurchaseId) : undefined;
  const line = task.source.kind === 'orderLine' ? state.orderLines.find(item => item.id === (task.source as { lineId: string }).lineId) : undefined;
  const fact = production ? state.fulfillment.productionFacts?.find(item => item.productionId === production.id) : undefined;
  const sizes = fact?.completion?.sizeQuantities.length ? fact.completion.sizeQuantities : fact?.sizes || [];
  const sample = state.fulfillment.samples.find(item => item.id === task.sampleId);
  const domainPermissionMsg = uiText(task.domain === 'fabric' ? '需要面料QC权限' : '需要成衣QC权限');
  const claimReason = !canQc ? domainPermissionMsg : sourceBlocker || (task.assigneeId && !mine ? ui`已由 ${task.assignee} 认领` : false);
  const reportReason = !canQc ? domainPermissionMsg : task.quarantine?.disposedAt || task.incoming?.releasedAt ? uiText('本批已处置') : sourceBlocker || (!task.assigneeId ? uiText('请先认领任务') : !mine ? ui`仅当前QC（${task.assignee}）可提交` : false);
  const handoverReason = (verb: '转交' | '改期') => !canQc ? domainPermissionMsg : sourceBlocker || (task.state === 'reported' ? uiText(verb === '转交' ? '已出结论，不能转交；需复验请追加报告' : '已出结论，不能改期；需复验请追加报告') : task.assigneeId && !mine ? (verb === '转交' ? ui`仅当前QC（${task.assignee}）可转交` : ui`仅当前QC（${task.assignee}）可改期`) : false);
  const confirmable = task.kind === 'sample' && task.source.kind === 'orderLine' && task.state === 'reported';
  const ownerId = task.source.kind === 'orderLine' ? state.orders.find(order => order.id === (task.source as { orderId: string }).orderId)?.ownerId : undefined;
  const continuable = task.state === 'awaiting_business' || (task.kind === 'sample' && task.businessConfirmation?.result === 'approved' && !task.businessContinued);
  const downstreamShipment = (() => {
    if (!canShipments || sourceBlocker || task.source.kind !== 'orderLine') return null;
    const src = task.source;
    const order = state.orders.find(o => o.id === src.orderId);
    if (!order || order.governance?.contract?.kind === 'internal' || order.governance?.status !== 'approved') return null;
    const currentLine = state.orderLines.find(l => l.id === src.lineId && l.orderId === order.id);
    if (!currentLine || isLineClosed(currentLine) || isLineDepartedComplete(lineShipping(state, currentLine).departed, currentLine.qty)) return null;
    const latestReport = reports[0];
    const prodPassed = task.kind === 'production' && (
      production
        ? (!production.closed && !fact?.hold && !!fact?.completion && fulfillmentProductionQcPassed(state, production))
        : (task.state === 'reported' && !!latestReport && (latestReport.result === 'pass' || (latestReport.result === 'conditional' && task.businessContinued?.reportId === latestReport.id)))
    );
    const incomingPassed = task.kind === 'incoming' && !!task.incoming?.releasedAt && isDirectIqcTaskPassed(state, task);
    if (!prodPassed && !incomingPassed) return null;
    const domestic = isDomesticOrder(order);
    return {
      domestic,
      label: domestic ? '安排发货' : '排入出运计划',
      onClick: () => go('shipments', undefined, {
        section: domestic ? 'order:' + order.id : 'plans',
        customerId: order.customerId,
        orderLineId: src.lineId,
        ...(src.productionId ? { productionId: src.productionId } : {}),
      }),
    };
  })();
  return <DetailBody data-qc-detail={task.id} heading={<div>
      <span className="mist-mono mist-muted">{task.code}</span>
      <div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{maskText(fulfillmentSourceObjectTitle(state, task.source))}</div>
    </div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={qcTaskTone(task, state)}>{uiText(QC_STATE_LABEL[task.state])}</Pill><Pill>{uiText(DOMAIN_LABEL[task.domain])}</Pill><Pill tone="accent">{uiText(KIND_LABEL[task.kind])}</Pill></div>
    <Banner variant={gate.title === sourceBlocker ? 'notice' : 'status'} tone={gate.tone} title={uiText(gate.title)}>{maskText(gate.text)}</Banner>
    <DetailBlock title={uiText("来源与送审实物")}>
      <Facts items={[
        { label: '准确来源', value: <SourceLink source={task.source} /> },
        ...(po ? [{ label: '对应采购', value: canProcurement ? <TextLink onClick={() => go('procurement', po.id, { detail: 'full' })}><Mono>{po.code}</Mono></TextLink> : <Mono>{po.code}</Mono> }] : []),
        { label: task.kind === 'production' ? '生产分支' : '准确实物', value: task.kind === 'quarantine' ? maskText(taskSubject(state,task)) : sample ? maskText(taskSubject(state,task)) : production ? `${production.code} · ${formatQtyUnit(production.qty, line?.unit)}` : task.source.kind === 'version' ? uiText('开发版本返样') : uiText('订单条目') },
        { label: '业务发起人', value: task.requestedBy || uiText('未记录') },
        { label: '发起', value: shortWhen(task.createdAt) },
        ...(task.kind === 'production' && sizes.length ? [{ label: '生产尺码', value: sizes.map(size => `${size.size} ${size.quantity}`).join(' · ') }] : []),
        ...(task.businessConfirmation ? [{ label: externalCustomer(task, state) ? '客户决定' : '需求方决定', value: uiText(task.businessConfirmation.result === 'approved' ? '确认采用' : '不采用') }] : []),
      ]} />
      {task.businessConfirmation && <RecordDisclosure key={task.id+':confirmation'} title={externalCustomer(task, state) ? "客户确认" : "需求方确认"}><Facts items={[{label:'经办人',value:task.businessConfirmation.actor},{label:'时间',value:shortWhen(task.businessConfirmation.at)}]} /><p>{maskText(task.businessConfirmation.note)}</p></RecordDisclosure>}
      {task.businessContinued && <RecordDisclosure key={task.id+':continued'} title={task.kind === 'production' ? '业务恢复记录' : '业务继续记录'}><Facts items={[{label:'经办人',value:task.businessContinued.actor},{label:'时间',value:shortWhen(task.businessContinued.at)}]} /><p>{maskText(task.businessContinued.note)}</p></RecordDisclosure>}
      <QcBusinessHistory task={task} state={state} maskText={maskText} />
      {downstreamShipment && task.kind === 'production' && <Button block variant="primary" icon={downstreamShipment.domestic ? Ship : CalendarClock} iconRight={ArrowRight} onClick={downstreamShipment.onClick}>{uiText(downstreamShipment.label)}</Button>}
      {onBack && <Button block onClick={onBack}>{uiText(backLabel)}</Button>}
    </DetailBlock>
    <DetailBlock title={uiText("现场信息")}>
      <Facts items={[
        { label: '工厂', value: !canReadSuppliers ? uiText('已隐藏') : (maskText(task.factory) || uiText('未记录')) },
        { label: '检查地点', value: maskedTaskLoc || uiText('未记录') },
        { label: '现场联系人', value: !canReadSuppliers ? uiText('已隐藏') : (maskText(task.contact) || uiText('未记录')) },
        { label: '预计检查日', value: <span className={isOverdue(task, today()) ? 'mist-tone-bad' : undefined}>{task.due || uiText('未排期')}{uiText(isOverdue(task, today()) ? ' · 已过期' : '')}</span> },
        { label: '当前QC', value: task.assignee || uiText('待认领') },
      ]} />
    </DetailBlock>
    {canQc && !sourceBlocker && <DetailBlock title={uiText("QC 操作")}>
      <ActionBar busy={locked} actions={[
        { label: '认领任务', icon: UserRoundCheck, onClick: onClaim, reason: claimReason, hidden: mine, primary: task.state === 'pending', guideKey: 'qc.claim', guideLabel: '认领任务', sensitive: true },
        { label: '提交 / 追加复验报告', icon: ClipboardCheck, onClick: onReport, reason: reportReason, primary: mine && task.state !== 'reported', guideKey: 'qc.submit-report', guideLabel: '提交 / 追加复验报告' },
        { label: '转交', icon: Repeat2, onClick: onTransfer, reason: handoverReason('转交'), hidden: !canQc || task.state === 'reported' },
        { label: '改期', icon: CalendarClock, onClick: onReschedule, reason: handoverReason('改期'), hidden: !canQc || task.state === 'reported' },
      ]} />
    </DetailBlock>}
    {(canBusiness && (confirmable || continuable) || !!onCancel) && <DetailBlock title={uiText(canBusiness && (confirmable || continuable) ? "业务接续" : "任务管理")}>
      {canBusiness && (confirmable || continuable) && mine && reports.length > 0 && <Banner variant="notice" tone="warn" title={uiText("当前账号同时为本批次 QC 报告人")}>{uiText("如公司实行质检与业务放行分离，建议由其他业务人员确认。")}</Banner>}
      <ActionBar busy={locked} actions={[
        { label: externalCustomer(task, state) ? '记录客户确认' : '记录需求方确认', onClick: onConfirm, reason: canBusiness ? false : externalCustomer(task, state) ? '由业务员记录客户决定' : '由业务员记录需求方决定', hidden: !canBusiness || !confirmable },
        { label: task.kind === 'production' || task.kind === 'patrol' ? '确认继续生产' : '业务确认继续', onClick: onContinue, reason: canBusiness ? false : '由业务员确认恢复', hidden: !canBusiness || !continuable, primary: true },
        ...(onCancel ? [{ label: '取消 QC 任务', onClick: onCancel }] : []),
      ]} />
    </DetailBlock>}
    {task.kind === 'incoming' && task.incoming && <DetailBlock title={uiText('来料放行')}>
      <Facts items={[{ label: '待检批次', value: `${maskText(task.incoming.name)} · ${formatQtyUnit(task.incoming.quantity, task.incoming.unit)}` }, { label: '状态', value: task.incoming.releasedAt ? (task.incoming.rejectedQuantity ? ui`已拒收 ${task.incoming.rejectedQuantity} ${uiUnit(task.incoming.unit)}`.trim() : uiText('已放行入库')) : uiText('待检锁定') }]} />
      {canRelease && !task.incoming.releasedAt && mine && reports.length > 0 && <Banner variant="notice" tone="warn" title={uiText("当前账号同时为本批次 QC 报告人")}>{uiText("如公司实行质检与放行分离，建议由其他仓库或业务人员放行。")}</Banner>}
      {canRelease && !task.incoming.releasedAt && <ActionBar busy={locked} actions={[{ label: reports[0]?.result === 'reject' ? '登记来料拒收' : '放行入库', onClick: onRelease!, primary: true, reason: !reports.length || !['reported', 'blocked'].includes(task.state) ? '请先完成来料检验报告' : false }]} />}
      {!canRelease && !task.incoming.releasedAt && <span className="mist-note">{uiText('待仓库放行')}</span>}
      {downstreamShipment && task.kind === 'incoming' && <ActionBar busy={locked} actions={[{ label: downstreamShipment.label, icon: downstreamShipment.domestic ? Ship : CalendarClock, primary: true, onClick: downstreamShipment.onClick }]} />}
    </DetailBlock>}
    <QcDispositionPanel task={task} state={state} canDispose={canBusiness && (!ownerId || ownerId === me)} locked={locked} />
    <DetailBlock title={task.kind === 'production' ? ui`持续检查记录（${reports.length}）` : ui`评审报告（${reports.length}）`}>
      {reports.length ? reports.map((report, index) => <QcReportCard key={report.id} report={report} task={task} state={state} canReadSuppliers={canReadSuppliers} maskText={maskText} domain={task.domain} unit={qcSamplingUnit(task,state)} production={task.kind === 'production'} latest={index === 0} />) : <span className="mist-note">{uiText("暂无报告")}</span>}
    </DetailBlock>
    <DetailBlock title={uiText("处理记录")}><Events entity="qc" id={task.id} /></DetailBlock>
  </DetailBody>;
}

const BUSINESS_HISTORY_REASON:Record<NonNullable<FulfillmentQcTask['businessHistory']>[number]['reason'],string>={sample_changed:'实物资料变更',new_report:'新增报告',confirmation_changed:'确认变更',continuation_changed:'继续依据变更'};
function QcBusinessHistory({task,state,maskText=(raw?:string|null)=>raw||''}:{task:FulfillmentQcTask;state:MistState;maskText?:(raw?:string|null)=>string}){
  if(!task.businessHistory?.length)return null;
  return <RecordDisclosure key={task.id+':business-history'} title="业务接续历史">
    {task.businessHistory.slice().reverse().map(entry=>{const report=state.fulfillment.qcReports.find(row=>row.id===entry.reportId&&row.taskId===task.id);return <div className="mist-section" key={entry.id} data-qc-business-history={entry.id}>
      <Facts items={[{label:'所据报告',value:<Mono>{report?.report||'未记录'}</Mono>},...(entry.qualityRevision!==undefined?[{label:'实物版次',value:`V${entry.qualityRevision}`}]:[]),{label:'归档原因',value:uiText(BUSINESS_HISTORY_REASON[entry.reason])},{label:'归档人',value:entry.archivedBy},{label:'归档时间',value:businessWhen(entry.archivedAt)}]} />
      {entry.confirmation&&<><Facts items={[{label:'确认结果',value:uiText(entry.confirmation.result==='approved'?'确认采用':'不采用')},{label:'确认人',value:entry.confirmation.actor},{label:'确认时间',value:businessWhen(entry.confirmation.at)}]} /><p>{maskText(entry.confirmation.note)}</p></>}
      {entry.continued&&<><Facts items={[{label:'继续经办人',value:entry.continued.actor},{label:'继续时间',value:businessWhen(entry.continued.at)}]} /><p>{maskText(entry.continued.note)}</p></>}
    </div>;})}
  </RecordDisclosure>;
}

function QcReportCard({ report, task, state, canReadSuppliers = true, maskText = (raw?: string | null) => raw || '', domain, unit, production, latest }: { report: FulfillmentQcReport; task?: FulfillmentQcTask; state?: MistState; canReadSuppliers?: boolean; maskText?: (raw?: string | null) => string; domain: Domain; unit: string; production: boolean; latest: boolean }) {
  const locale = useInterfaceLanguage();
  const displayUnit = uiUnit(unit);
  const qtyUnit = (n: number | string) => displayUnit ? `${n} ${displayUnit}` : String(n);
  const listSep = locale === 'en-US' ? ', ' : '、';
  const visibleLocation = report.location ? (() => { const base = maskQcLocation(report.location, task, state, canReadSuppliers); return base === uiText('已隐藏') ? base : maskText(base); })() : '';
  return <div className="mist-col" data-qc-report={report.id}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><b>{report.report}</b><Pill tone={RESULT_TONE[report.result]}>{uiText(RESULT_LABEL[report.result])}</Pill>{report.previousReportId && <span className="mist-note">{uiText("复验")}</span>}{latest && <span className="mist-note">{uiText("当前")}</span>}<span className="mist-spacer" /><span className="mist-note">{report.reviewer} · {businessWhen(report.reviewedAt)}</span></div>
    {visibleLocation && <div className="mist-row"><span>{uiText("检查地点")}</span><span>{visibleLocation}</span></div>}
    {report.opinion && <p className="mist-sub">{maskText(report.opinion)}</p>}
    {(production||!!report.sizeChecks?.length) && domain === 'garment' && <DataTable ariaLabel={ui`${report.report} · 生产尺码检查`} rows={(report.sizeChecks || []).map((check, index) => ({ ...check, key: `${check.size}:${index}` }))} rowKey={check => check.key} columns={[{ key: 'size', width: '96px', header: '实际尺码', render: check => <span style={{ whiteSpace: 'nowrap' }}>{check.size}</span> }, { key: 'inspected', width: '112px', header: '实际检查件数', align: 'right', render: check => check.inspected }, { key: 'result', width: '96px', header: '各码结论', render: check => uiText(check.result === 'pass' ? '通过' : '不通过') }, { key: 'basis', width: 'minmax(180px,1fr)', header: '检查依据', preserveCell: true, render: check => maskText(check.evidence) }]} empty={<EmptyState title={uiText("未记录本次实际尺码检查")} compact />} />}
    {report.aql && <Facts cols={2} items={[{ label: 'AQL 抽样', value: ui`批量 ${qtyUnit(report.aql.lotSize)} · 抽检 ${qtyUnit(report.aql.inspected)}（应抽 ${qtyUnit(report.aql.outcome.sampleSize)}）` }, { label: '缺陷', value: ui`致命 ${report.aql.critical} · 严重 ${report.aql.major}（Ac ${report.aql.outcome.major.accept}）· 轻微 ${report.aql.minor}（Ac ${report.aql.outcome.minor.accept}）` }, { label: '抽样判定', value: uiText(report.aql.outcome.result === 'pass' ? '允收' : '拒收') }, ...(report.aql.defects ? [{ label: '缺陷内容', value: maskText(report.aql.defects) }] : [])]} />}
    {report.fabricInspection && <Facts cols={2} items={[{ label: '四分制', value: locale === 'en-US' ? `${report.fabricInspection.rolls.length} ${report.fabricInspection.rolls.length === 1 ? 'roll' : 'rolls'} · ${report.fabricInspection.outcome.totalYards} yd · ${report.fabricInspection.outcome.pointsPer100} pts/100 sq yd (limit ${report.fabricInspection.limit})` : `${report.fabricInspection.rolls.length} 卷 · ${report.fabricInspection.outcome.totalYards} 码 · ${report.fabricInspection.outcome.pointsPer100} 分/100 平方码（允收 ${report.fabricInspection.limit}）` }, { label: '验布判定', value: report.fabricInspection.outcome.result === 'pass' ? uiText('允收') : `${uiText('拒收')}${report.fabricInspection.outcome.rejectedRolls.length ? ` · ${uiText('超分卷')} ` + report.fabricInspection.outcome.rejectedRolls.join(listSep) : ''}` }, ...(() => { const lots = [...new Set(report.fabricInspection.rolls.map(r => r.dyeLot).filter(Boolean))]; return lots.length ? [{ label: '验布缸号', value: lots.join(listSep) }] : []; })(), ...Object.entries({ 色差: report.fabricInspection.lab.shade, 经向缩率: report.fabricInspection.lab.shrinkageWarp !== undefined ? report.fabricInspection.lab.shrinkageWarp + '%' : undefined, 纬向缩率: report.fabricInspection.lab.shrinkageWeft !== undefined ? report.fabricInspection.lab.shrinkageWeft + '%' : undefined, 色牢度: report.fabricInspection.lab.colourfastness }).filter(([, v]) => v !== undefined).map(([label, v]) => ({ label, value: String(v) }))]} />}
    {report.garmentChecks && <Facts cols={2} items={[
      ...(report.garmentChecks.packaging ? [{ label: '包装与正侧唛', value: uiText(GARMENT_CHECK_LABEL[report.garmentChecks.packaging]) }] : []),
      ...(report.garmentChecks.labelling ? [{ label: '洗水标 / 吊牌', value: uiText(GARMENT_CHECK_LABEL[report.garmentChecks.labelling]) }] : []),
      ...(report.garmentChecks.needleDetection ? [{ label: '检针 / 金属检测', value: uiText(GARMENT_CHECK_LABEL[report.garmentChecks.needleDetection]) }] : []),
      ...(report.garmentChecks.note ? [{ label: '核查备注', value: maskText(report.garmentChecks.note) }] : []),
    ]} />}
    {!!report.fabricMeasurements?.length && <DataTable ariaLabel={ui`${report.report} · 面料实测`} rows={report.fabricMeasurements.map((fact,index)=>({...fact,key:String(index)}))} rowKey={row=>row.key} columns={[{key:'property',header:'实测项目',preserveCell:true,render:row=>row.property},{key:'actual',header:'实测值',align:'right',preserveCell:true,render:row=>row.actual},{key:'unit',header:'原单位',render:row=>row.unit}]} />}
    {report.measurements.length > 0 && <MeasurementTable rows={report.measurements} unit={domain === 'fabric' ? '' : 'cm'} />}
    <RecordFiles key={report.id} ids={report.fileIds} />
  </div>;
}

type SizeCheck = { size: string; inspected: string; result: string; evidence: string };
type MeasurementDraft = { point: string; standard: string; actual: string; tolerance: string };
const parseMeasurementNumber = (raw: string): number => {
  const trimmed = raw.trim();
  if (!trimmed) return Number.NaN;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : Number.NaN;
};
function qcReportSource(state:MistState|null,taskId:string){
  const task=state?.fulfillment.qcTasks.find(row=>row.id===taskId);if(!state||!task)return null;
  const subject=task.source;
  const sample=task.sampleId?state.fulfillment.samples.find(row=>row.id===task.sampleId):undefined;
  if(task.sampleId&&!sample)return null;
  const physical=sample?{id:sample.id,source:sample.source,revision:sample.qualityRevision||1,form:sample.form,size:sample.size,color:sample.color,quantity:sample.quantity,unit:sample.unit,role:sample.role,shipmentId:sample.shipmentId,sizeQuantities:sample.sizeQuantities,materialPlan:sample.materialPlan}
    :subject.kind==='version'?state.versions.find(row=>row.id===subject.versionId)
    :subject.kind==='orderLine'&&subject.productionId?{production:state.productions.find(row=>row.id===subject.productionId),fact:state.fulfillment.productionFacts.find(row=>row.productionId===subject.productionId)}
    :subject.kind==='orderLine'?state.orderLines.find(row=>row.id===subject.lineId):subject;
  return stableJson({task:{source:task.source,sampleId:task.sampleId,domain:task.domain,kind:task.kind,state:task.state,assigneeId:task.assigneeId,reportIds:task.reportIds,incoming:task.incoming,quarantine:task.quarantine},physical});
}

/** Full-page report form with a side guide; submission is confirmed because the conclusion is appended permanently to the source. */
export function QcReportEditor({ task, onClose }: { task: FulfillmentQcTask; onClose: () => void }) {
  useInterfaceLanguage();
  const { state, workspace, run, uploadFile, downloadFile, pending, pendingCreate, saving, getLiveRevision } = useMistWorkspace();
  const session = useOptionalMistSession();
  const hasPending = Boolean(pending || pendingCreate);
  const canWriteQc = session ? session.hasPermission(`qc:${task.domain}_chain:write`) : true;
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const hiddenReportTokens = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, state ? hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms : undefined),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskReportText = React.useCallback(
    (raw?: string | null) => (raw && hiddenReportTokens.length ? replaceHiddenCounterpartyNames(raw, hiddenReportTokens) : (raw || '')),
    [hiddenReportTokens],
  );
  const editorScopeKey = `${session?.sessionKey ?? ''}\0${session?.user?.id ?? ''}\0${workspace?.id ?? ''}\0${task.id}`;
  const [source, setSource]=React.useState(()=>({scopeKey:editorScopeKey,workspaceId:workspace?.id,basis:qcReportSource(state,task.id)}));
  const liveSource=React.useRef({state,workspaceId:workspace?.id,revision:workspace?.revision,scopeKey:editorScopeKey});
  React.useLayoutEffect(() => {
    liveSource.current={state,workspaceId:workspace?.id,revision:workspace?.revision,scopeKey:editorScopeKey};
  }, [state, workspace?.id, workspace?.revision, editorScopeKey]);
  const checkedSource=()=>{
    const checked=liveSource.current;
    const liveG=validRevision(getLiveRevision?.());
    const propR=validRevision(checked.revision);
    const checkedRevision=liveG!==undefined&&propR!==undefined?Math.max(liveG,propR):(liveG??propR);
    if(!checked.state||!checked.workspaceId||checkedRevision===undefined)throw new Error(uiText('QC资料未读取，请重新打开后核对'));
    if(!source.basis||source.scopeKey!==checked.scopeKey||source.workspaceId!==checked.workspaceId||source.basis!==qcReportSource(checked.state,task.id))throw new Error(uiText('实物或QC任务已更新，请重新打开后核对'));
    return {...checked,revision:checkedRevision};
  };
  const initialLotQty = (t: FulfillmentQcTask) => {
    const qty = t.source.kind === 'orderLine' ? state?.productions.find(job => job.id === (t.source as { productionId?: string }).productionId)?.qty : undefined;
    return t.incoming?.quantity || qty || 0;
  };
  const initialSizeChecks = (t: FulfillmentQcTask): SizeCheck[] => {
    const currentFact = state?.fulfillment.productionFacts?.find(item => t.source.kind === 'orderLine' && item.productionId === t.source.productionId);
    const currentShippingSet = state?.fulfillment.samples.find(sample => sample.id === t.sampleId)?.sizeQuantities;
    return (currentShippingSet || (currentFact?.completion?.sizeQuantities.length ? currentFact.completion.sizeQuantities : currentFact?.sizes || [])).map(size => ({ size: size.size, inspected: '0', result: '', evidence: '' }));
  };
  const reportDraftSnapshot = (draft: {
    location: string;
    result: MistQc['result'] | '';
    report: string;
    opinion: string;
    at: string;
    aql: AqlDraft;
    fabricCheck: FabricDraft;
    garmentChecks: GarmentChecksDraft;
    sizeChecks: SizeCheck[];
    measurements: MeasurementDraft[];
    fabricMeasurements: FabricFactDraft[];
    ids: string[];
  }) =>
    stableJson({
      ...draft,
      fabricMeasurements: draft.fabricMeasurements.map(({ property, actual, unit }) => ({ property, actual, unit })),
    });
  const prefillReportLocation = (t: FulfillmentQcTask) => {
    const masked = maskQcLocation(t.location, t, state, canReadSuppliers);
    return masked === '已隐藏' || masked === uiText('已隐藏') || maskReportText(masked) !== masked ? '' : masked;
  };
  const [location, setLocation] = React.useState(() => prefillReportLocation(task));
  const [result, setResult] = React.useState<MistQc['result'] | ''>(''), [report, setReport] = React.useState(''), [opinion, setOpinion] = React.useState(''), [at, setAt] = React.useState(() => localNow());
  const sampling = task.kind === 'production' || task.kind === 'patrol' || task.kind === 'incoming';
  const [aql, setAql] = React.useState<AqlDraft>(() => emptyAql(initialLotQty(task))), [fabricCheck, setFabricCheck] = React.useState<FabricDraft>(emptyFabric), [garmentChecks, setGarmentChecks] = React.useState<GarmentChecksDraft>(emptyGarmentChecks);
  const useFabric = sampling && qcTaskUsesFabricTool(state, task), useAql = sampling && !useFabric;
  const useGarmentChecks = task.domain === 'garment' && (task.kind === 'production' || task.kind === 'patrol');
  const fabricQc = task.domain === 'fabric';
  const [fabricMeasurements,setFabricMeasurements] = React.useState<FabricFactDraft[]>([]);
  const [measurements, setMeasurements] = React.useState<MeasurementDraft[]>([]), [ids, setIds] = React.useState<string[]>([]), [failure, setFailure] = useRouteDraft(''), [busy, setBusy] = React.useState(false), [confirming, setConfirming] = React.useState(false);
  const measurementKeys = useStableKeys(measurements.length);
  const mountedRef = React.useRef(true);
  const activeScopeRef = React.useRef(editorScopeKey);
  const scopeEpochRef = React.useRef(0);
  const submitLock = React.useRef<symbol | null>(null);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scopeEpochRef.current += 1;
      submitLock.current = null;
    };
  }, []);
  const fact = state?.fulfillment.productionFacts?.find(item => task.source.kind === 'orderLine' && item.productionId === task.source.productionId);
  const sampleConcerns = task.kind === 'production' ? fact?.release?.sampleChecks?.filter(sample => sample.result === 'conditional') || [] : [];
  const shippingSet=state?.fulfillment.samples.find(sample=>sample.id===task.sampleId)?.sizeQuantities;
  const garmentProduction = (task.kind === 'production'||!!shippingSet?.length) && task.domain === 'garment';
  const [sizeChecks, setSizeChecks] = React.useState<SizeCheck[]>(() => initialSizeChecks(task));
  const currentSnapshot = React.useMemo(
    () => reportDraftSnapshot({ location, result, report, opinion, at, aql, fabricCheck, garmentChecks, sizeChecks, measurements, fabricMeasurements, ids }),
    [location, result, report, opinion, at, aql, fabricCheck, garmentChecks, sizeChecks, measurements, fabricMeasurements, ids],
  );
  const [baseline, setBaseline] = React.useState<{ scopeKey: string; snapshot: string }>(() => ({ scopeKey: editorScopeKey, snapshot: currentSnapshot }));
  const dirty = canWriteQc && !hasPending && baseline.scopeKey === editorScopeKey && currentSnapshot !== baseline.snapshot;
  const unsaved = useUnsavedGuard({ dirty });
  React.useEffect(() => {
    if (!canWriteQc && !busy && !saving) {
      unsaved.release();
      onClose();
    }
  }, [canWriteQc, busy, saving, unsaved.release, onClose]);
  React.useLayoutEffect(() => {
    if (activeScopeRef.current === editorScopeKey) return;
    activeScopeRef.current = editorScopeKey;
    scopeEpochRef.current += 1;
    const nextLocation = prefillReportLocation(task);
    const nextAt = localNow();
    const nextAql = emptyAql(initialLotQty(task));
    const nextFabricCheck = emptyFabric();
    const nextGarmentChecks = emptyGarmentChecks();
    const nextSizeChecks = initialSizeChecks(task);
    setLocation(nextLocation);
    setResult('');
    setReport('');
    setOpinion('');
    setAt(nextAt);
    setAql(nextAql);
    setFabricCheck(nextFabricCheck);
    setGarmentChecks(nextGarmentChecks);
    setSizeChecks(nextSizeChecks);
    measurementKeys.reset(0);
    setMeasurements([]);
    setFabricMeasurements([]);
    setIds([]);
    setFailure('');
    setConfirming(false);
    submitLock.current = null;
    setBusy(false);
    setSource({ scopeKey: editorScopeKey, workspaceId: workspace?.id, basis: qcReportSource(state, task.id) });
    setBaseline({
      scopeKey: editorScopeKey,
      snapshot: reportDraftSnapshot({
        location: nextLocation,
        result: '',
        report: '',
        opinion: '',
        at: nextAt,
        aql: nextAql,
        fabricCheck: nextFabricCheck,
        garmentChecks: nextGarmentChecks,
        sizeChecks: nextSizeChecks,
        measurements: [],
        fabricMeasurements: [],
        ids: [],
      }),
    });
    unsaved.release();
    if (!dirty) unsaved.restore();
  }, [editorScopeKey]);
  // Garment production QC checks real sizes; without the branch's size plan there is nothing to inspect against.
  const missingSizes = garmentProduction && !sizeChecks.length, productionId = task.source.kind === 'orderLine' ? (task.source as { productionId?: string }).productionId : undefined, { go } = useNav();
  const canOpenProductionBoard = session?.canAccessView?.(AppView.ProductionBoard) !== false;
  const blocked = busy || saving || hasPending || !canWriteQc;
  const previous = state?.fulfillment.qcReports.filter(item => item.taskId === task.id) || [];
  const resultOptions = task.kind === 'production'
    ? [emptyOption, { value: 'pass', label: '通过' }, { value: 'conditional', label: '有保留通过 · 待业务确认' }, { value: 'reject', label: '不通过' }]
    : [emptyOption, { value: 'pass', label: '通过' }, { value: 'conditional', label: '有保留通过' }, { value: 'reject', label: '不通过' }];
  const validate = () => {
    const sourceBlocker = state && fulfillmentQcSourceBlocker(state, task.source); if (sourceBlocker) return uiText(sourceBlocker);
    if (!result) return uiText('请选择本次专业结论');
    if (!report.trim()) return uiText('请填写报告编号');
    if (!location.trim()) return uiText('请填写实际检查地点');
    const reviewedMs = parseStrictBusinessInstant(businessInputInstant(at));
    if (reviewedMs === null) return uiText('实际检查时间格式无效');
    if (reviewedMs > businessNow().getTime() + 1000) return uiText('实际检查时间不能晚于当前时间');
    if (!opinion.trim()) return uiText('请填写专业意见与影响范围');
    const checked = sizeChecks.filter(check => check.result);
    if(shippingSet&&result!=='reject'&&shippingSet.some(size=>!checked.some(check=>check.size===size.size&&check.inspected.trim()!==''&&Number(check.inspected)===size.quantity)))return uiText('请完成本组船样全部尺码与件数的QC');
    if (garmentProduction && !checked.length) return uiText('请至少记录一个本次实际检查尺码');
    for (const check of checked) {
      const inspectedQty = check.inspected.trim() === '' ? Number.NaN : Number(check.inspected);
      if (!(inspectedQty > 0) || !check.evidence.trim()) return ui`尺码 ${check.size} 需填写实际检查件数和检查依据`;
    }
    if (checked.some(check => check.result === 'reject') && result !== 'reject') return uiText('存在尺码不通过时，总结论必须选择不通过');
    if (fabricQc) { try { fabricQcFacts(fabricMeasurements); } catch (error) { return error instanceof Error && error.message.trim() ? uiText(error.message.trim()) : uiText('面料实测尚未完整'); } }
    if (useAql) {
      const initialLot = initialLotQty(task) ? String(initialLotQty(task)) : '';
      const hasDefectCount = (raw: string) => {
        const trimmed = raw.trim();
        if (!trimmed) return false;
        const parsed = Number(trimmed);
        return !Number.isFinite(parsed) || parsed !== 0;
      };
      const hasAnyAqlInput = !!(
        aql.inspected.trim() ||
        hasDefectCount(aql.critical) ||
        hasDefectCount(aql.major) ||
        hasDefectCount(aql.minor) ||
        aql.defects.trim() ||
        aql.majorAql !== '2.5' ||
        aql.minorAql !== '4.0' ||
        (aql.lotSize.trim() && aql.lotSize.trim() !== initialLot)
      );
      if (hasAnyAqlInput && (!aql.lotSize.trim() || !aql.inspected.trim() || !aqlFromDraft(aql))) {
        const missingFields = [
          ...(!aql.lotSize.trim() ? [uiText('批量')] : []),
          ...(!aql.inspected.trim() ? [uiText(qcSamplingUnit(task, state) === '件' ? '实际抽检件数' : '实际抽检数量')] : []),
        ];
        if (missingFields.length) return ui`已填写 AQL 抽样或缺陷记录，请补全${missingFields.join(interfaceLocale() === 'en-US' ? ' and ' : '和')}`;
        return uiText('AQL 抽样数值无效：批量须为大于等于 2 的整数，抽检数须为 0 到批量之间的整数，致命/严重/轻微缺陷须为非负整数');
      }
    }
    if (useFabric) {
      const hasAnyRollInput = fabricCheck.rolls.some(r => r.roll.trim() || r.dyeLot.trim() || r.yards.trim() || r.points.trim());
      const hasAnyFabricInput = !!(
        fabricCheck.widthInches.trim() ||
        fabricCheck.limit.trim() !== '40' ||
        fabricCheck.shade.trim() ||
        fabricCheck.shrinkageWarp.trim() ||
        fabricCheck.shrinkageWeft.trim() ||
        fabricCheck.colourfastness.trim() ||
        hasAnyRollInput
      );
      if (hasAnyFabricInput && !fabricFromDraft(fabricCheck)) {
        if (!fabricCheck.widthInches.trim() || !hasAnyRollInput) {
          return uiText('已填写四分制验布或色差/缩水率/色牢度记录，请补全有效门幅（英寸）和至少一条验布卷号记录');
        }
        return uiText('四分制验布数值无效：有效门幅、允收分数、每卷验布长度须为大于零的有限数，扣分须为非负整数，缩率须为有限数');
      }
    }
    if (measurements.some(item => !item.point.trim())) return uiText('请填写每个测量点的名称，或移除空白测量点');
    for (const item of measurements) {
      if (Number.isNaN(parseMeasurementNumber(item.standard)) || Number.isNaN(parseMeasurementNumber(item.actual)) || Number.isNaN(parseMeasurementNumber(item.tolerance))) {
        return ui`测量点「${item.point.trim()}」的标准、实测与容差须为非负有限数值`;
      }
    }
    return '';
  };
  const review = () => {
    if (blocked || submitLock.current) return;
    try { checkedSource(); const problem = validate(); setFailure(problem); if (!problem) setConfirming(true); }
    catch (error) { setFailure(error instanceof Error && error.message.trim() ? error.message.trim() : uiText('QC来源不可用')); }
  };
  const save = async () => {
    if (!result || blocked || submitLock.current) return;
    const token = Symbol('qc-report-save');
    const boundScope = editorScopeKey;
    const boundEpoch = scopeEpochRef.current;
    const isCurrent = () => mountedRef.current && activeScopeRef.current === boundScope && scopeEpochRef.current === boundEpoch;
    submitLock.current = token;
    setBusy(true); setFailure('');
    unsaved.release();
    try {
      const checked = checkedSource(), problem = validate(); if (problem) throw new Error(problem);
      const aqlInput = useAql && aql.lotSize.trim() && aql.inspected.trim() ? aqlFromDraft(aql) : null, fabricInput = useFabric ? fabricFromDraft(fabricCheck) : null, garmentChecksInput = useGarmentChecks ? garmentChecksFromDraft(garmentChecks) : null;
      const normalizedMeasurements = fabricQc ? [] : measurements.map(item => ({ point: item.point.trim(), standard: parseMeasurementNumber(item.standard), actual: parseMeasurementNumber(item.actual), tolerance: parseMeasurementNumber(item.tolerance) }));
      await run({ type: 'fulfillment.qc.report', payload: { id: task.id, domain: task.domain, result, report, opinion, location, reviewedAt: businessInputInstant(at), measurements: normalizedMeasurements, ...(fabricQc ? {fabricMeasurements:fabricQcFacts(fabricMeasurements)} : {}), fileIds: ids, sizeChecks: sizeChecks.filter(check => check.result).map(check => ({ ...check, inspected: Number(check.inspected), result: check.result as 'pass' | 'reject' })), ...(aqlInput ? { aql: aqlInput } : {}), ...(fabricInput ? { fabricInspection: fabricInput } : {}), ...(garmentChecksInput ? { garmentChecks: garmentChecksInput } : {}) } }, { expectedRevision: checked.revision });
      if (isCurrent()) onClose();
    } catch (e) {
      if (isCurrent()) {
        unsaved.restore();
        setFailure(e instanceof Error && e.message.trim() ? e.message.trim() : uiText('报告未保存'));
        setConfirming(false);
      }
    } finally {
      if (submitLock.current === token && scopeEpochRef.current === boundEpoch) submitLock.current = null;
      if (isCurrent()) setBusy(false);
    }
  };
  const uploadEvidence = (files: File[]) => {
    if (blocked || submitLock.current || !files.length) return;
    const token = Symbol('qc-report-upload');
    const boundScope = editorScopeKey;
    const boundEpoch = scopeEpochRef.current;
    const isCurrent = () => mountedRef.current && activeScopeRef.current === boundScope && scopeEpochRef.current === boundEpoch;
    submitLock.current = token;
    setBusy(true);
    void (async () => {
      try {
        for (const file of files) {
          const added = await uploadFile(file);
          if (!isCurrent()) return;
          setIds(old => [...old, added.id]);
        }
      } catch (e) {
        if (isCurrent()) {
          const msg = e instanceof Error ? e.message.trim() : '';
          const technical = !msg || e instanceof TypeError || /Failed to fetch|NetworkError|Load failed|AbortError|HTTP \d+/i.test(msg);
          setFailure(technical ? uiText('上传证据失败，请检查网络或文件格式后重试') : msg);
        }
      } finally {
        if (submitLock.current === token && scopeEpochRef.current === boundEpoch) submitLock.current = null;
        if (isCurrent()) setBusy(false);
      }
    })();
  };
  const updateSize = (index: number, patch: Partial<SizeCheck>) => setSizeChecks(rows => rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  const requestClose = () => { if (!busy && !submitLock.current) unsaved.guard(onClose); };
  const consequence = result === 'reject' ? (task.kind === 'production' ? '不通过将阻断生产，需复验。' : task.kind === 'quarantine' ? '退料继续隔离。' : '样品未通过，待复验。') : result === 'conditional' ? '有保留项待确认。' : '';
  return <MistPage>
    <BackLink onClick={requestClose}>{uiText("返回QC工作台")}</BackLink>
    <PageHeader description={<span>{state ? `${task.code} · ${qcSourceDisplayLabel(state, task.source, maskReportText)}` : task.code}</span>} eyebrow={ui`${uiText(DOMAIN_LABEL[task.domain])} · ${uiText(KIND_LABEL[task.kind])}`} title={uiText("提交专业QC报告")} />
    {failure && <FailureNotice title={"报告未保存"} detail={failure} />}
    {missingSizes && <div className="mist-section"><Banner variant="notice" tone="warn" title={uiText("生产尺码未登记")} actions={productionId && canOpenProductionBoard ? <Button onClick={() => unsaved.guard(() => go('production-board', productionId))}>{uiText("查看生产单")}</Button> : undefined}>{uiText("由业务员在生产进度登记尺码与数量后再提交报告。")}</Banner></div>}
    {sampleConcerns.length > 0 && <div className="mist-section"><ProductionSampleNotes checks={sampleConcerns} /></div>}
    <div className="mist-detail" data-layout="main-rail" data-ai-guide-form="true" data-ai-guide-label={uiText("提交专业QC报告")}>
      <div>
        <Card>
          <CardHeader title={uiText("结论与报告")} />
          <CardBody><FormGrid>
            <Field label={uiText("本次结论")} required><Select aria-label={uiText("本次结论")} value={result} disabled={blocked} onChange={e => setResult(e.target.value as MistQc['result'])} options={resultOptions} /></Field>
            <Field label={uiText("报告编号")} required><TextInput aria-label={uiText("报告编号")} value={report} disabled={blocked} onChange={e => setReport(e.target.value)} /></Field>
            <Field label={uiText("实际检查地点")} required><TextInput aria-label={uiText("实际检查地点")} value={location} disabled={blocked} onChange={e => setLocation(e.target.value)} /></Field>
            <Field label={uiText("实际检查时间")} required><TextInput aria-label={uiText("实际检查时间")} type="datetime-local" value={at} disabled={blocked} onChange={e => setAt(e.target.value)} /></Field>
            <Field label={uiText("专业意见与影响范围")} full required><TextArea aria-label={uiText("专业意见与影响范围")} value={opinion} disabled={blocked} onChange={e => setOpinion(e.target.value)} /></Field>
          </FormGrid></CardBody>
        </Card>
        {useAql && <AqlCard value={aql} onChange={setAql} unit={qcSamplingUnit(task,state)} disabled={blocked} />}
        {useFabric && <FabricInspectionCard value={fabricCheck} onChange={setFabricCheck} disabled={blocked} />}
        {useGarmentChecks && <GarmentChecksCard value={garmentChecks} onChange={setGarmentChecks} disabled={blocked} />}
        {garmentProduction && sizeChecks.length > 0 && <Card>
          <CardHeader title={uiText("本次实际尺码检查")} />
          <CardBody><div className="mist-col">{sizeChecks.map((check, index) => <FormGrid key={`${check.size}:${index}`}>
            <Field label={ui`尺码 ${check.size} · 本次结论`}><Select name={`size-check-${index}-result`} aria-label={ui`尺码 ${check.size} · 本次结论`} value={check.result} disabled={blocked} onChange={event => updateSize(index, { result: event.target.value })} options={[{ value: '', label: '本次未检' }, { value: 'pass', label: '通过' }, { value: 'reject', label: '不通过' }]} /></Field>
            <Field label={uiText("实际检查件数")}><TextInput name={`size-check-${index}-inspected`} aria-label={ui`尺码 ${check.size} · 实际检查件数`} type="number" min={0} step={1} value={check.inspected} disabled={blocked || !check.result} onChange={event => updateSize(index, { inspected: event.target.value })} /></Field>
            <Field label={uiText("尺码检查依据")} full><TextInput name={`size-check-${index}-evidence`} aria-label={ui`尺码 ${check.size} · 检查依据`} value={check.evidence} disabled={blocked || !check.result} onChange={event => updateSize(index, { evidence: event.target.value })} /></Field>
          </FormGrid>)}</div></CardBody>
        </Card>}
        {!fabricQc && <Card>
          <CardHeader title={uiText("测量记录")} tools={<Button size="sm" icon={Plus} disabled={blocked} onClick={() => setMeasurements(rows => [...rows, { point: '', standard: '0', actual: '0', tolerance: '0' }])}>{uiText("增加测量点")}</Button>} />
          <CardBody>{measurements.length ? <div className="mist-col">{measurements.map((item, i) => <FormGrid key={measurementKeys.keys[i]}>
            {(['point', 'standard', 'actual', 'tolerance'] as const).map((key, j) => { const label = uiText(['测量点', '标准', '实测', '容差'][j]); return <Field key={key} label={label}><TextInput name={`measurement-${i}-${key}`} aria-label={ui`${label} ${i + 1}`} disabled={blocked} type={key === 'point' ? 'text' : 'number'} min={key === 'point' ? undefined : 0} step={key === 'point' ? undefined : '0.0001'} value={item[key]} onChange={e => setMeasurements(rows => rows.map((row, n) => n === i ? { ...row, [key]: e.target.value } : row))} /></Field>; })}
            <Button size="sm" variant="quiet" disabled={blocked} data-ai-sensitive="false" onClick={() => { measurementKeys.removeAt(i); setMeasurements(rows => rows.filter((_, n) => n !== i)); }}>{uiText("移除本点")}</Button>
          </FormGrid>)}</div> : <span className="mist-note">{uiText("还没有测量点")}</span>}</CardBody>
        </Card>}
        {fabricQc && <Card>
          <CardHeader title={uiText("面料实测")} tools={<Button size="sm" icon={Plus} disabled={blocked||fabricMeasurements.length>=200} onClick={()=>setFabricMeasurements(rows=>[...rows,{key:crypto.randomUUID(),property:'',actual:'',unit:''}])}>{uiText("添加面料实测")}</Button>} />
          <CardBody>{fabricMeasurements.map((row,index)=><FormGrid key={row.key}>
            <Field label={ui`实测项目 ${index+1}`} required><TextInput aria-label={ui`实测项目 ${index+1}`} value={row.property} disabled={blocked} maxLength={120} onChange={e=>setFabricMeasurements(rows=>rows.map(item=>item.key===row.key?{...item,property:e.target.value}:item))}/></Field>
            <Field label={ui`实测值 ${index+1}`} required><TextInput aria-label={ui`实测值 ${index+1}`} inputMode="decimal" value={row.actual} disabled={blocked} onChange={e=>{const raw=e.target.value;const next=sanitizePastedNumber(raw)??raw;setFabricMeasurements(rows=>rows.map(item=>item.key===row.key?{...item,actual:next}:item));}}/></Field>
            <Field label={ui`原单位 ${index+1}`} required><TextInput aria-label={ui`原单位 ${index+1}`} value={row.unit} disabled={blocked} maxLength={120} onChange={e=>setFabricMeasurements(rows=>rows.map(item=>item.key===row.key?{...item,unit:e.target.value}:item))}/></Field>
            <Button size="sm" variant="quiet" aria-label={ui`移除面料实测 ${index+1}`} disabled={blocked} data-ai-sensitive="false" onClick={()=>setFabricMeasurements(rows=>rows.filter(item=>item.key!==row.key))}>{uiText("移除此项")}</Button>
          </FormGrid>)}</CardBody>
        </Card>}
        <Card>
          <CardHeader title={uiText("现场照片与完整报告")} />
          <CardBody>
            <UploadZone hint={uiText("上传现场照片或完整报告")} disabled={blocked} onFiles={uploadEvidence} />
            {ids.length > 0 && <div className="mist-col" style={{ gap: 6 }}>
              {ids.map((id, i) => {
                const f = state?.files.find(file => file.id === id);
                return <div className="mist-row" key={`${id}:${i}`}>
                  {f ? <FileName file={f} files={ids.map(x => state?.files.find(y => y.id === x))} formatName={maskReportText} /> : <span>{uiText('附件已不可见')}</span>}
                  {f && <TextLink icon={Download} onClick={() => { const boundScope = editorScopeKey; const boundEpoch = scopeEpochRef.current; void downloadFile({ ...f, name: maskReportText(f.name) }).catch(e => { if (mountedRef.current && activeScopeRef.current === boundScope && scopeEpochRef.current === boundEpoch) setFailure(e instanceof Error && e.message.trim() ? e.message.trim() : uiText('附件下载失败')); }); }}>{uiText('下载')}</TextLink>}
                  <TextLink aria-label={ui`移除 ${maskReportText(f?.name) || id}`} disabled={blocked} onClick={() => setIds(old => old.filter((_, idx) => idx !== i))}>{uiText('移除')}</TextLink>
                </div>;
              })}
            </div>}
          </CardBody>
          <FormFooter><span className="mist-spacer" /><Button disabled={busy} onClick={requestClose}>{uiText(hasPending ? "关闭" : "取消")}</Button><Button variant="primary" disabled={blocked || missingSizes} onClick={review}>{uiText("提交报告")}</Button></FormFooter>
        </Card>
      </div>
      <div>
        <Card>
          <CardHeader title={uiText("本次检查")} sub={ui`${canReadSuppliers ? (maskReportText(task.factory) || uiText('未记录')) : uiText('已隐藏')} · ${(() => { const loc = maskQcLocation(task.location, task, state, canReadSuppliers); return loc === uiText('已隐藏') ? loc : maskReportText(loc); })()}`} />
          <CardBody><div className="mist-col">
            <Facts cols={2} items={[{ label: '任务', value: <Mono>{task.code}</Mono> }, { label: '预计检查日', value: task.due || uiText('未排期') }, { label: '现场联系人', value: canReadSuppliers ? (maskReportText(task.contact) || uiText('未记录')) : uiText('已隐藏') }, { label: '已有报告', value: ui`${previous.length} 份` }]} />
            <span className="mist-note">{uiText("来源：")}{state ? qcSourceDisplayLabel(state, task.source, maskReportText) : ''}</span>
          </div></CardBody>
        </Card>
      </div>
    </div>
    <Dialog open={confirming} title={uiText("确认提交QC报告")} tone={result === 'reject' ? 'bad' : 'accent'} onClose={() => { if (!busy && !submitLock.current) setConfirming(false); }}
      footer={<><Button disabled={busy} onClick={() => setConfirming(false)}>{uiText("返回修改")}</Button><Button variant={result === 'reject' ? 'danger' : 'primary'} loading={busy} disabled={blocked} onClick={() => void save()}>{uiText("确认提交")}</Button></>}>
      <div className="mist-col">
        <Facts cols={2} items={[{ label: '结论', value: result ? uiText(RESULT_LABEL[result]) : '' }, { label: '报告编号', value: report }, { label: '检查时间', value: at.replace('T', ' ') }, ...(task.domain === 'garment' ? [{ label: '本次检查尺码', value: sizeChecks.filter(check => check.result).map(check => interfaceLocale() === 'en-US' ? `${check.size} ${Number(check.inspected) || 0} ${uiUnit('件')}` : `${check.size} ${Number(check.inspected) || 0}件`).join(' · ') || (task.sampleId?state?.fulfillment.samples.find(sample=>sample.id===task.sampleId)?.size:'') || '—' }] : [])]} />
        {consequence && <span className="mist-note">{uiText(consequence)}</span>}
        <span className="mist-note">{uiText("提交后报告不可改写")}</span>
      </div>
    </Dialog>
    {unsaved.dialog}
  </MistPage>;
}
