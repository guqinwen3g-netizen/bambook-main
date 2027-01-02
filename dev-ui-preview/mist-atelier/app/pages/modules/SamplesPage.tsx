import { addToMap } from '../../../../../server/src/shared/numericMap';
import {DevelopmentReferenceBacklinks} from '../DevelopmentReferenceBacklinks';
import {isCalendarDay} from '../../../../../server/src/shared/mistBusinessClock';
import { sampleUnitAllowsDecimal } from '../../../../../server/src/shared/mistDevelopmentDomain';
import {MistPresentedErrorContext} from '../../runtime/errorPresentation';
import {SAMPLE_SEND_PURPOSES,sampleSendPurpose} from '../../../../../server/src/shared/mistSampleSending';
import { isEnglishCatalogueLoaded, uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** 样品仓库：面料按档案汇总形态余额，成衣按每件实物；详情卡承接借出、寄出、归还、移位与送检。 */
import { breakdownSizeTotals, type OrderLineBreakdown } from '../../../../../server/src/shared/mistOrderBreakdown';
import { parseShippingSampleSizes } from '../../../../../server/src/shared/mistShippingSample';
import {shippingSampleSourceSnapshot,shippingSampleMovementBlocker,shipmentHasDeparted} from '../../../../../server/src/shared/mistShipmentSampleCustody';
import type {CommercialSampleLoanSources} from '../../../../../server/src/shared/mistCommercialSampleLoan';
import React from 'react';
import { ArrowLeftRight, Download, Layers, Package, Pencil, Plus, RefreshCw, SearchX, Send, Shirt, Undo2 } from 'lucide-react';
import { Banner, Button, Card, DataTable, Dropdown, EmptyState, Facts, Icon, MistPage, Mono, ObjectCell, PageHeader, Pagination, Pill, Pipeline, SearchField, sortTableRows, Tabs, TextLink, Thumb, Timeline, Toolbar, useToast, type Column, type DataTableSort } from '../../../../../components/mist';
import { PageNavigationGuardContext, runPageNavigationGuards, type PageNavigationGuard } from '../../../../../components/mist/pageNavigation';
import type { FulfillmentSample, SampleMovement } from '../../../../../server/src/shared/mistFulfillment';
import { fulfillmentPositions, fulfillmentSampleRoleLabel, sampleDeleteBlocker } from '../../../../../server/src/shared/mistFulfillment';
import { developmentDomain } from '../../../../../server/src/shared/mistDevelopmentDomain';
import type { MistOrderLine, MistState } from '../../../../../server/src/shared/mistWorkspace';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { preferredDomain, rememberPreferredDomain } from '../../runtime/domainPreference';
import { memberSelectOptions, workspaceMembers } from '../../runtime/members';
import { useNav } from '../../nav';
import { ModuleEditorDialog, moduleFileIds, type ModuleEditorSpec } from './ModuleWorkbench';
import { useRecordAttachment, choiceField, choices, emptyOption, exportRecords, field, number, parseSource, PositionSummary, productionOptionLabel, RecordFiles, shipmentReturnTarget, SourceLink, sourceOptions, text, today, useEditor } from './fulfillmentKit';
import { useRouteDraft } from './useRouteDraft';
import { ActionBar, DetailBlock, DetailBody, ListDetail, shortWhen, useTablePagination } from './pageKit';
import { COMMON_COLORS, FABRIC_SAMPLE_FORMS, GARMENT_SAMPLE_FORMS, GARMENT_SINGLE_SIZES, SAMPLE_FORMS, localizedUnitOptions } from '../../runtime/tradeOptions';
import { View as AppView } from '../../../../../types';
import { SampleRequests } from './SampleRequests';
import { manualLinkFields,newManualLinks,changedManualLinks,manualLinkInitial,ManualSampleLinksView,manualSampleReview } from './SampleManualLinks';
import { readSampleRequests } from '../../../../../server/src/shared/mistSampleRequests';
import { businessWhen } from './pageKit';
import { FailureNotice } from '../../runtime/FailureNotice';
import { safeBusinessDate } from '../../runtime/businessClock';
import { isOrderWritableInScope } from './PricingPage';
import { isQuotationWriteOutOfScope } from './QuotationsPage';
import { isDevWritableInScope } from '../DevListPage';
import { isRevisionConflictError, maxValidRevision, validRevision } from './useRevisionLock';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

type Shelf = 'fabric' | 'garment' | 'other';
type SampleTab = Shelf | 'requests';
type StatusFilter = 'all' | 'available' | 'lent' | 'overdue' | 'empty';
type MoveKind = 'lend' | 'return' | 'send' | 'move' | 'scrap' | 'returnFactory';
/** One ledger row: a fabric archive with its forms, or one garment / other physical sample. */
type LedgerRow = { id: string; shelf: Shelf; name: string; samples: FulfillmentSample[]; primary: FulfillmentSample };

const MOVE_LABEL: Record<SampleMovement['kind'], string> = { receive: '入库', lend: '借出', return: '归还', send: '寄出', move: '移位', scrap: '报废', returnFactory: '退还工厂' };
const shelfOf = (sample: FulfillmentSample): Shelf => sample.category === '面料' ? 'fabric' : sample.category === '成衣' ? 'garment' : 'other';
function archiveKey(sample:FulfillmentSample,byId:Map<string,FulfillmentSample>){
  const source=sample.source;
  if(source.kind==='version')return 'v:'+source.versionId;
  if(source.kind==='orderLine')return `l:${source.lineId}:${source.productionId||''}`;
  if(source.kind==='developmentIncoming')return 'incoming:'+source.receiptId;
  const root=sample.manualLinks?.archiveId?byId.get(sample.manualLinks.archiveId):sample;
  return root?.manualLinks?.productId?'p:'+root.manualLinks.productId:'m:'+(sample.manualLinks?.archiveId||sample.id);
}

function ledgerRows(samples: FulfillmentSample[]): LedgerRow[] {
  const rows: LedgerRow[] = [], archives = new Map<string, LedgerRow>(),byId=new Map(samples.map(sample=>[sample.id,sample]));
  for (const sample of samples) {
    const shelf = shelfOf(sample);
    if (shelf !== 'fabric') { rows.push({ id: sample.id, shelf, name: sample.name, samples: [sample], primary: sample }); continue; }
    const key = archiveKey(sample,byId), existing = archives.get(key);
    if (existing) { existing.samples.push(sample); continue; }
    const row: LedgerRow = { id: 'archive:' + key, shelf, name: sample.name, samples: [sample], primary: sample };
    archives.set(key, row); rows.push(row);
  }
  return rows;
}

/** Incoming business dates are distinct from immutable recording timestamps. */
function incomingMovementDay(sample:FulfillmentSample,movement:SampleMovement):string|undefined{
  if(movement.sampleId===sample.id&&isCalendarDay(movement.referenceTransfer?.occurredAt))return movement.referenceTransfer!.occurredAt;
  if(sample.source.kind!=='developmentIncoming')return;
  const day=movement.kind==='receive'?sample.incoming?.receivedAt:movement.incomingTransfer?.occurredAt;
  return isCalendarDay(day)?day:undefined;
}

type SampleFacts = {
  movements: SampleMovement[];
  openLoans: SampleMovement[];
  lent: number;
  overdue: SampleMovement[];
  sent: boolean;
  last: SampleMovement | undefined;
};
type RowStatus = { key: StatusFilter; label: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' };
type SampleIndex = {
  sampleById: Map<string, FulfillmentSample>;
  devById: Map<string, MistState['devs'][number]>;
  versionById: Map<string, MistState['versions'][number]>;
  orderById: Map<string, MistState['orders'][number]>;
  orderLineById: Map<string, MistOrderLine>;
  productionById: Map<string, MistState['productions'][number]>;
  purchaseById: Map<string, MistState['fulfillment']['purchases'][number]>;
  productById: Map<string, NonNullable<MistState['market']>['products'][number]>;
  customerById: Map<string, MistState['customers'][number]>;
  supplierById: Map<string, NonNullable<MistState['market']>['suppliers'][number]>;
  shipmentById: Map<string, MistState['fulfillment']['shipments'][number]>;
  movementsBySampleId: Map<string, SampleMovement[]>;
  loanReturnedById: Map<string, number>;
  qcTasksBySampleId: Map<string, MistState['fulfillment']['qcTasks']>;
  loanRemaining: (loan: SampleMovement) => number;
  branchCodeOf: (productionId?: string) => string;
  sourceObjectTitleOf: (s: FulfillmentSample['source']) => string;
  sourceLabelOf: (s: FulfillmentSample['source']) => string;
  manualTermsOf: (sample: FulfillmentSample) => Array<string | undefined>;
};
const EMPTY_MOVEMENTS: SampleMovement[] = [];
const EMPTY_QC_TASKS: MistState['fulfillment']['qcTasks'] = [];
const EMPTY_FACTS: SampleFacts = { movements: EMPTY_MOVEMENTS, openLoans: EMPTY_MOVEMENTS, lent: 0, overdue: EMPTY_MOVEMENTS, sent: false, last: undefined };
const DEFAULT_ROW_STATUS: RowStatus = { key: 'all', label: '', tone: 'neutral' };

function buildSampleIndex(state: MistState | null | undefined, canReadCustomers = true, canReadSuppliers = true): SampleIndex {
  const sampleById = new Map<string, FulfillmentSample>();
  const devById = new Map<string, MistState['devs'][number]>();
  const versionById = new Map<string, MistState['versions'][number]>();
  const orderById = new Map<string, MistState['orders'][number]>();
  const orderLineById = new Map<string, MistOrderLine>();
  const productionById = new Map<string, MistState['productions'][number]>();
  const purchaseById = new Map<string, MistState['fulfillment']['purchases'][number]>();
  const productById = new Map<string, NonNullable<MistState['market']>['products'][number]>();
  const customerById = new Map<string, MistState['customers'][number]>();
  const supplierById = new Map<string, NonNullable<MistState['market']>['suppliers'][number]>();
  const shipmentById = new Map<string, MistState['fulfillment']['shipments'][number]>();
  const movementsBySampleId = new Map<string, SampleMovement[]>();
  const loanReturnedUnitsById = new Map<string, number>();
  const loanReturnedById = new Map<string, number>();
  const qcTasksBySampleId = new Map<string, MistState['fulfillment']['qcTasks']>();

  if (state) {
    for (const s of state.fulfillment.samples) if (!sampleById.has(s.id)) sampleById.set(s.id, s);
    for (const d of state.devs) if (!devById.has(d.id)) devById.set(d.id, d);
    for (const v of state.versions) if (!versionById.has(v.id)) versionById.set(v.id, v);
    for (const o of state.orders) if (!orderById.has(o.id)) orderById.set(o.id, o);
    for (const l of state.orderLines) if (!orderLineById.has(l.id)) orderLineById.set(l.id, l);
    for (const p of state.productions) if (!productionById.has(p.id)) productionById.set(p.id, p);
    for (const po of state.fulfillment.purchases) if (!purchaseById.has(po.id)) purchaseById.set(po.id, po);
    for (const pr of state.market?.products ?? []) if (!productById.has(pr.id)) productById.set(pr.id, pr);
    for (const c of state.customers) if (!customerById.has(c.id)) customerById.set(c.id, c);
    for (const sup of state.market?.suppliers ?? []) if (!supplierById.has(sup.id)) supplierById.set(sup.id, sup);
    for (const sh of state.fulfillment.shipments) if (!shipmentById.has(sh.id)) shipmentById.set(sh.id, sh);
    for (const m of state.fulfillment.sampleMovements) {
      const list = movementsBySampleId.get(m.sampleId);
      if (list) list.push(m);
      else movementsBySampleId.set(m.sampleId, [m]);
      if (m.kind === 'return' && m.loanId) {
        addToMap(loanReturnedUnitsById, m.loanId, Math.round(m.quantity * 10000));
      }
    }
    for (const [loanId, units] of loanReturnedUnitsById) {
      loanReturnedById.set(loanId, Math.round(units) / 10000);
    }
    for (const t of state.fulfillment.qcTasks) {
      if (!t.sampleId) continue;
      const list = qcTasksBySampleId.get(t.sampleId);
      if (list) list.push(t);
      else qcTasksBySampleId.set(t.sampleId, [t]);
    }
  }

  const loanRemaining = (loan: SampleMovement) => {
    if (loan.kind !== 'lend') return 0;
    const returnedUnits = loanReturnedUnitsById.get(loan.id) ?? 0;
    return Math.round(Math.round(loan.quantity * 10000) - returnedUnits) / 10000;
  };
  const branchCodeOf = (productionId?: string): string => {
    if (!productionId) return '';
    const prod = productionById.get(productionId);
    if (!prod) return '';
    const po = prod.sourcePurchaseId ? purchaseById.get(prod.sourcePurchaseId) : undefined;
    return po?.code || prod.code;
  };
  const sourceObjectTitleOf = (s: FulfillmentSample['source']): string => {
    if (s.kind === 'developmentIncoming') {
      const dev = devById.get(s.devId);
      return `开发来样 · ${dev?.name || dev?.code || '开发案不可见'}`;
    }
    if (s.kind === 'manual') return s.description;
    if (s.kind === 'version') {
      const dev = devById.get(s.devId);
      const ver = versionById.get(s.versionId);
      return [dev?.name || dev?.code || s.devId, ver?.label || s.versionId].filter(Boolean).join(' · ');
    }
    const line = orderLineById.get(s.lineId);
    return line ? [line.style, line.name && line.name !== line.style ? line.name : ''].filter(Boolean).join(' · ') || s.lineId : s.lineId;
  };
  const sourceLabelOf = (s: FulfillmentSample['source']): string => {
    if (s.kind === 'developmentIncoming') return `开发来样 · ${devById.get(s.devId)?.code || '开发案不可见'}`;
    if (s.kind === 'manual') return s.description;
    if (s.kind === 'version') return `${devById.get(s.devId)?.code || s.devId} · ${versionById.get(s.versionId)?.label || s.versionId}`;
    const orderCode = orderById.get(s.orderId)?.code || s.orderId;
    const branchCode = branchCodeOf(s.productionId);
    if (branchCode) return `${orderCode} · ${branchCode}`;
    const lineStyle = orderLineById.get(s.lineId)?.style || s.lineId;
    return [orderCode, lineStyle].filter(Boolean).join(' · ');
  };
  const manualTermsOf = (sample: FulfillmentSample): Array<string | undefined> => {
    if (!sample.manualLinks) return [];
    const links = sample.manualLinks;
    const productId = links.archiveId ? sampleById.get(links.archiveId)?.manualLinks?.productId : links.productId;
    const product = productId ? productById.get(productId) : undefined;
    const customer = canReadCustomers && links.customerId ? customerById.get(links.customerId) : undefined;
    const supplier = canReadSuppliers && links.supplierId ? supplierById.get(links.supplierId) : undefined;
    return [product?.sku, product?.name, canReadSuppliers ? product?.supplierCode : undefined, customer?.name, supplier?.name];
  };

  return {
    sampleById, devById, versionById, orderById, orderLineById, productionById, purchaseById,
    productById, customerById, supplierById, shipmentById, movementsBySampleId, loanReturnedById,
    qcTasksBySampleId, loanRemaining, branchCodeOf, sourceObjectTitleOf, sourceLabelOf, manualTermsOf,
  };
}

function rowStatusFromFacts(row: LedgerRow, factsBySampleId: Map<string, SampleFacts>): RowStatus {
  let hasOverdue = false, hasOpenLoan = false, hasSent = false;
  for (const sample of row.samples) {
    const fact = factsBySampleId.get(sample.id);
    if (!fact) continue;
    if (fact.overdue.length) hasOverdue = true;
    if (fact.openLoans.length) hasOpenLoan = true;
    if (fact.sent) hasSent = true;
  }
  if (hasOverdue) return { key: 'overdue', label: '逾期未还', tone: 'bad' };
  if (hasOpenLoan) return { key: 'lent', label: row.shelf === 'fabric' ? '部分借出' : '借出中', tone: 'warn' };
  if (row.samples.some(sample => sample.available > 0)) return { key: 'available', label: row.shelf === 'fabric' ? '可用' : '在库', tone: 'ok' };
  return { key: 'empty', label: hasSent ? '已寄出' : '无可用', tone: 'neutral' };
}

const locationSummary = (row: LedgerRow) => {
  const places = [...new Set(row.samples.flatMap(sample => fulfillmentPositions(sample).filter(position => position.available > 0).map(position => position.location || '位置未记录')))];
  return places.length === 0 ? '无在库位置' : places.length === 1 ? places[0] : '多个位置';
};

const BUILTIN_SAMPLE_CATEGORIES = new Set(['面料', '成衣', '其他']);
const SAMPLE_LOCATION_SENTINELS = new Set(['无在库位置', '多个位置', '位置未记录']);
const BUILTIN_SAMPLE_FORMS = new Set([
  ...SAMPLE_FORMS.map(o => o.value),
  '大货样',
  '开发样',
  '实物',
]);
const MONEY_AMOUNT_PATTERN = /^\d{1,12}(\.\d{1,2})?$/;

const formatSampleCategoryLabel = (category: string) =>
  BUILTIN_SAMPLE_CATEGORIES.has(category) ? uiText(category) : category;
const formatSamplePositionLabel = (location: string) => {
  const raw = location.trim();
  if (!raw) return uiText('位置未记录');
  return SAMPLE_LOCATION_SENTINELS.has(raw) ? uiText(raw) : raw;
};
const formatSampleFormLabel = (form: string) =>
  BUILTIN_SAMPLE_FORMS.has(form) ? uiText(form) : form;

const SHIPPING_SAMPLE_SIZE_ERROR_EN: Record<string, string> = {
  '请登记船样实际尺码与件数': 'Please enter the actual shipping sample sizes and piece counts',
  '尺码与件数请逐行填写，如 M:1': 'Enter sizes and quantities one per line, e.g. M:1',
  '船样尺码与件数无效或重复': 'Shipping sample sizes and piece counts are invalid or duplicated',
  '船样各码件数合计必须等于总件数': 'Shipping sample piece counts must sum to the total quantity',
};

/** Parse an optional shipping fee input aligned with server mistMoneyMinor (max 12 integer digits, 2 decimal places). */
export function parseOptionalSampleFeeAmount(
  raw: string | number | boolean | null | undefined,
  locale: 'zh-CN' | 'en-US' = 'zh-CN',
): { value?: number; error?: string } {
  const invalid = () => (locale === 'en-US'
    ? 'Sample sending fee must be a valid non-negative number with up to 2 decimal places'
    : '寄样费须为最多两位小数的非负金额');
  if (raw === undefined || raw === null) return {};
  if (typeof raw === 'boolean') return { error: invalid() };
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0 || Object.is(raw, -0)) return { error: invalid() };
    const source = String(raw);
    if (!MONEY_AMOUNT_PATTERN.test(source)) return { error: invalid() };
    return { value: raw };
  }
  const trimmed = raw.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith('-') || !MONEY_AMOUNT_PATTERN.test(trimmed)) return { error: invalid() };
  const amount = Number(trimmed);
  if (!Number.isFinite(amount) || amount < 0 || Object.is(amount, -0)) return { error: invalid() };
  return { value: amount };
}

export function SamplesPage() {
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  void locale; void englishReady;
  const presentedError = React.useContext(MistPresentedErrorContext);
  const { state, loading, error, run, saving, pending, pendingCreate, workspace, getLiveRevision } = useMistWorkspace(), session = useMistSession(), { go, route } = useNav(), editor = useEditor(), toast = useToast();
  const sessionRef = React.useRef(session);
  sessionRef.current = session;
  const attachFiles=useRecordAttachment();
  const members = workspaceMembers(workspace, state, session.user);
  const [dialog, setDialog] = useRouteDraft<ModuleEditorSpec | null>(null);
  const dialogPermRef = React.useRef<'can' | 'canRoom' | null>(null);
  const editorPermRef = React.useRef<'can' | 'qcVersion' | 'qcOrder' | null>(null);
  const openDialog = (perm: NonNullable<typeof dialogPermRef.current>, spec: ModuleEditorSpec) => {
    dialogPermRef.current = perm;
    setDialog(spec);
  };
  const closeDialog = () => {
    dialogPermRef.current = null;
    setDialog(null);
  };
  const openEditor = (perm: NonNullable<typeof editorPermRef.current>, spec: ModuleEditorSpec) => {
    editorPermRef.current = perm;
    editor.open(spec);
  };
  const [syncError, setSyncError] = useRouteDraft(''), [syncing, setSyncing] = React.useState(false);
  const curSessionKey = session.sessionKey ?? '';
  const curUserId = session.user?.id ?? '';
  const curWorkspaceId = workspace?.id ?? '';
  const scopeKey = `${curSessionKey}\0${curUserId}\0${curWorkspaceId}`;
  const liveRef = React.useRef(true);
  const syncBusyRef = React.useRef<symbol | null>(null);
  const activeScopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const prevScopeRef = React.useRef({ sessionKey: curSessionKey, userId: curUserId, workspaceId: workspace?.id });
  const currentWorkspaceRef = React.useRef(workspace?.id);
  const computeMaxLiveRevision = () => {
    const g = validRevision(getLiveRevision?.());
    const p = validRevision(workspace?.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const liveRevisionRef = React.useRef<number | undefined>(computeMaxLiveRevision());
  liveRevisionRef.current = computeMaxLiveRevision();
  React.useEffect(() => {
    liveRef.current = true;
    return () => {
      liveRef.current = false;
      scopeEpochRef.current += 1;
      syncBusyRef.current = null;
    };
  }, []);
  const [basisError,setBasisError]=useRouteDraft('');
  const [query, setQuery] = React.useState(''), [form, setForm] = React.useState('all'), [origin, setOrigin] = React.useState('all'), [statusFilter, setStatusFilter] = React.useState<StatusFilter>('all');
  const [sort, setSort] = React.useState<DataTableSort | null>(null), [picked, setPicked] = React.useState<string | null>(route.id || null), [drawer, setDrawer] = React.useState(!!route.id);
  const [shelfChoice, setShelf] = React.useState<Shelf | null>(null);
  const pickedRef = React.useRef(picked);
  React.useLayoutEffect(() => {
    currentWorkspaceRef.current = workspace?.id;
    pickedRef.current = picked;
    activeScopeRef.current = scopeKey;
  }, [workspace?.id, picked, scopeKey]);
  React.useLayoutEffect(() => {
    const prev = prevScopeRef.current;
    prevScopeRef.current = { sessionKey: curSessionKey, userId: curUserId, workspaceId: workspace?.id };
    const isColdHydrate = prev.workspaceId === undefined && workspace?.id !== undefined && prev.userId === curUserId && prev.sessionKey === curSessionKey;
    const changed = prev.workspaceId !== workspace?.id || prev.userId !== curUserId || prev.sessionKey !== curSessionKey;
    if (!changed || isColdHydrate) return;
    scopeEpochRef.current += 1;
    syncBusyRef.current = null;
    setSyncing(false);
    setSyncError('');
    setBasisError('');
    dialogPermRef.current = null;
    editorPermRef.current = null;
    setDialog(null);
    editor.open(null);
    setQuery(''); setForm('all'); setOrigin('all'); setStatusFilter('all'); setSort(null); setShelf(null); setPicked(null); setDrawer(false);
  }, [curSessionKey, curUserId, workspace?.id, setSyncError, setBasisError, setDialog, editor.open]);
  React.useEffect(() => { setPicked(route.id || null); setDrawer(!!route.id); }, [route.id]);
  const day = today(), can = session.hasPermission('products:write'), canRoom = can && session.hasPermission('sample:room:write'), canOrdersWrite = session.hasPermission('orders:write'), locked = saving || !!pending || !!pendingCreate || loading || !state;
  React.useEffect(() => {
    if (saving) return;
    if (editor.spec && editorPermRef.current) {
      const allowed = editorPermRef.current === 'qcOrder' ? canOrdersWrite : can;
      if (!allowed) {
        editorPermRef.current = null;
        editor.open(null);
      }
    }
    if (dialog && dialogPermRef.current) {
      const allowed = dialogPermRef.current === 'canRoom' ? canRoom : can;
      if (!allowed) {
        dialogPermRef.current = null;
        setDialog(null);
      }
    }
  }, [saving, editor.spec, editor.open, dialog, can, canRoom, canOrdersWrite, setDialog]);

  const canLinkCustomers = session.hasPermission('relations:read'), canLinkSuppliers = session.hasPermission('suppliers:read');
  const sampleIndex = React.useMemo(() => buildSampleIndex(state, canLinkCustomers, canLinkSuppliers), [
    state,
    canLinkCustomers,
    canLinkSuppliers,
    state?.fulfillment.samples, state?.fulfillment.samples.length,
    state?.fulfillment.sampleMovements, state?.fulfillment.sampleMovements.length,
    state?.fulfillment.qcTasks, state?.fulfillment.qcTasks.length,
    state?.fulfillment.shipments, state?.fulfillment.shipments.length,
    state?.fulfillment.purchases, state?.fulfillment.purchases.length,
    state?.devs, state?.devs.length,
    state?.versions, state?.versions.length,
    state?.orders, state?.orders.length,
    state?.orderLines, state?.orderLines.length,
    state?.productions, state?.productions.length,
    state?.customers, state?.customers.length,
    state?.market?.products, state?.market?.products.length,
    state?.market?.suppliers, state?.market?.suppliers.length,
  ]);
  const factsBySampleId = React.useMemo(() => {
    const out = new Map<string, SampleFacts>();
    if (!state) return out;
    for (const sample of state.fulfillment.samples) {
      const movements = sampleIndex.movementsBySampleId.get(sample.id) ?? EMPTY_MOVEMENTS;
      const openLoans: SampleMovement[] = [];
      let lentUnits = 0;
      const overdue: SampleMovement[] = [];
      let sent = false;
      let last: SampleMovement | undefined;
      for (const m of movements) {
        if (m.kind === 'send') sent = true;
        if (!last || m.at.localeCompare(last.at) >= 0) last = m;
        if (m.kind === 'lend') {
          const rem = sampleIndex.loanRemaining(m);
          if (rem > 0) {
            openLoans.push(m);
            lentUnits += Math.round(rem * 10000);
            if (m.expectedReturn && m.expectedReturn < day) overdue.push(m);
          }
        }
      }
      out.set(sample.id, { movements, openLoans, lent: Math.round(lentUnits) / 10000, overdue, sent, last });
    }
    return out;
  }, [state, sampleIndex, day]);

  // Shipment context: only this shipment's shipping samples, bound to its exact production branch.
  const hasShipmentContext = route.section?.startsWith('shipment:') === true, shipmentId = hasShipmentContext ? route.section!.slice(9) : undefined;
  const incomingShipment = shipmentId ? sampleIndex.shipmentById.get(shipmentId) : undefined;
  const sourceShipment = incomingShipment && incomingShipment.state !== 'cancelled' && (!route.customerId || incomingShipment.customerId === route.customerId) ? incomingShipment : undefined;
  const shipmentProductions = React.useMemo(
    () => (state?.productions || []).filter(branch => sourceShipment?.lines.some(line => line.productionId === branch.id && line.orderId === branch.orderId && line.lineId === branch.lineId)),
    [state?.productions, sourceShipment],
  );
  const uniqueProduction = shipmentProductions.length === 1 ? shipmentProductions[0] : undefined;
  const sourceProduction = route.productionId ? shipmentProductions.find(branch => branch.id === route.productionId) : uniqueProduction;
  const contextProduction = hasShipmentContext ? sourceProduction : (route.productionId ? sampleIndex.productionById.get(route.productionId) : undefined);
  const hasProductionContext = !!route.productionId && !hasShipmentContext;
  const hasOrderLineContext = !!route.orderLineId && !hasShipmentContext && !hasProductionContext;
  const contextOrderLine = hasOrderLineContext && route.orderLineId ? sampleIndex.orderLineById.get(route.orderLineId) : undefined;
  const contextOrder = contextOrderLine ? sampleIndex.orderById.get(contextOrderLine.orderId) : undefined;
  const orderLineProductions = React.useMemo(
    () => contextOrderLine ? (state?.productions || []).filter(branch => branch.lineId === contextOrderLine.id && branch.orderId === contextOrderLine.orderId && !branch.closed) : [],
    [state?.productions, contextOrderLine],
  );
  const requestsTab = route.section === 'requests' && !hasShipmentContext && !hasProductionContext && !hasOrderLineContext;
  const openRequests = React.useMemo(() => state ? readSampleRequests(state).filter(r => r.state === 'open').length : 0, [state]);
  const invalidProduction = hasProductionContext && !!state && !contextProduction;
  const canCreate = can && !invalidProduction && !(hasProductionContext && contextProduction?.closed) && !(hasShipmentContext&&shipmentHasDeparted(sourceShipment));
  const contextLine = contextOrderLine || (contextProduction ? state?.orderLines.find(line => line.id === contextProduction.lineId && line.orderId === contextProduction.orderId) : undefined);
  const contextDomain = sourceShipment?.domain || contextOrder?.type || (contextProduction ? sampleIndex.orderById.get(contextProduction.orderId)?.type : undefined);
  const contextShelf: Shelf | undefined = contextDomain === 'fabric' || contextDomain === 'garment' ? contextDomain : undefined;
  const invalidShipment = hasShipmentContext && !!state && (!sourceShipment || !shipmentProductions.length);
  const sourceHint = invalidProduction ? '生产单已不可用' : hasProductionContext && contextProduction?.closed ? '生产单已关闭' : invalidShipment ? '本票出运或生产来源已不可用' : hasShipmentContext && route.productionId && !sourceProduction ? '请选择本票生产来源' : hasShipmentContext && shipmentProductions.length > 1 ? '请选择本次船样的生产来源' : undefined;

  // Filter physical samples before grouping or selecting a row; a stale selected ID cannot escape the branch.
  const allRows = React.useMemo(() => {
    const inShipment = (sample: FulfillmentSample) => !hasShipmentContext || !!sourceShipment && sample.role === 'shipping' && sample.shipmentId === sourceShipment.id && sample.source.kind === 'orderLine'
      && shipmentProductions.some(branch => sample.source.kind === 'orderLine' && branch.id === sample.source.productionId && branch.orderId === sample.source.orderId && branch.lineId === sample.source.lineId);
    const inProduction = (sample: FulfillmentSample) => !hasProductionContext || !!contextProduction && sample.source.kind === 'orderLine'
      && sample.source.productionId === contextProduction.id && sample.source.orderId === contextProduction.orderId && sample.source.lineId === contextProduction.lineId;
    const inOrderLine = (sample: FulfillmentSample) => !hasOrderLineContext || !!contextOrderLine && sample.source.kind === 'orderLine'
      && sample.source.lineId === contextOrderLine.id && sample.source.orderId === contextOrderLine.orderId;
    return ledgerRows((state?.fulfillment.samples || []).filter(sample => inShipment(sample) && inProduction(sample) && inOrderLine(sample)));
  }, [state?.fulfillment.samples, state?.fulfillment.samples.length, hasShipmentContext, sourceShipment, shipmentProductions, hasProductionContext, contextProduction, hasOrderLineContext, contextOrderLine]);

  const routedRow = React.useMemo(
    () => picked ? allRows.find(row => row.samples.some(sample => sample.id === picked) || row.id === picked) : undefined,
    [allRows, picked],
  );
  const counts = React.useMemo(() => {
    const next: Record<Shelf, number> = { fabric: 0, garment: 0, other: 0 };
    for (const row of allRows) next[row.shelf]++;
    return next;
  }, [allRows]);
  React.useEffect(() => { setShelf(null); }, [route.productionId, route.section]);
  const shelf: Shelf = shelfChoice || routedRow?.shelf || contextShelf || preferredDomain({ userId: session.user?.id, workspaceId: workspace?.id, state }) || (counts.fabric || !counts.garment ? (counts.fabric || counts.other === 0 ? 'fabric' : 'other') : 'garment');
  const shelfRows = React.useMemo(() => allRows.filter(row => row.shelf === shelf), [allRows, shelf]);
  const forms = React.useMemo(() => [...new Set(shelfRows.flatMap(row => row.samples.map(sample => sample.form)))], [shelfRows]);
  const rowStatusById = React.useMemo(() => {
    const out = new Map<string, RowStatus>();
    if (!state) return out;
    for (const row of allRows) out.set(row.id, rowStatusFromFacts(row, factsBySampleId));
    return out;
  }, [state, allRows, factsBySampleId]);
  const statusOf = (row: LedgerRow) => rowStatusById.get(row.id) ?? DEFAULT_ROW_STATUS;
  const hiddenCounterpartyNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers: canLinkCustomers, canReadSuppliers: canLinkSuppliers }, hiddenSideContactData(state, canLinkCustomers, canLinkSuppliers).hiddenTerms) : []),
    [state, canLinkCustomers, canLinkSuppliers],
  );
  const maskSampleText = React.useCallback(
    (raw?: string) => (raw && hiddenCounterpartyNames.length ? replaceHiddenCounterpartyNames(raw, hiddenCounterpartyNames) : raw || ''),
    [hiddenCounterpartyNames],
  );
  const stripSampleSearch = React.useCallback(
    (raw?: string) => stripHiddenCounterpartyNames(raw, hiddenCounterpartyNames, { stripPlaceholders: !canLinkCustomers || !canLinkSuppliers }),
    [hiddenCounterpartyNames, canLinkCustomers, canLinkSuppliers],
  );
  const maskSampleLocation = React.useCallback(
    (raw?: string | null, sample?: FulfillmentSample) => {
      if (!raw) return '';
      if (SAMPLE_LOCATION_SENTINELS.has(raw.trim())) return raw;
      const rawFactory = sample?.source.kind === 'orderLine'
        ? sampleIndex.productionById.get(sample.source.productionId || '')?.factory
        : sample?.source.kind === 'version'
          ? sampleIndex.versionById.get(sample.source.versionId)?.factory
          : undefined;
      const masked = maskSupplierLocation(raw, state, canLinkSuppliers, {
        factory: rawFactory,
      });
      return masked === uiText('已隐藏') ? masked : maskSampleText(masked);
    },
    [state, canLinkSuppliers, sampleIndex, maskSampleText],
  );
  const searchTextByRowId = React.useMemo(() => {
    const out = new Map<string, string>();
    const hiddenLit = uiText('已隐藏');
    const searchableSampleLoc = (loc: string | undefined, sample: FulfillmentSample) => {
      if (!loc) return '';
      if (SAMPLE_LOCATION_SENTINELS.has(loc.trim())) return loc;
      const rawFactory = sample?.source.kind === 'orderLine'
        ? sampleIndex.productionById.get(sample.source.productionId || '')?.factory
        : sample?.source.kind === 'version'
          ? sampleIndex.versionById.get(sample.source.versionId)?.factory
          : undefined;
      const m = maskSupplierLocation(loc, state, canLinkSuppliers, { factory: rawFactory });
      return !m || m === hiddenLit || m === '已隐藏' ? '' : stripSampleSearch(m);
    };
    for (const row of shelfRows) {
      out.set(row.id, [
        stripSampleSearch(row.name),
        ...row.samples.flatMap(sample => [
          sample.code, sample.form, sample.size, sample.color, searchableSampleLoc(sample.location, sample), stripSampleSearch(sample.note),
          ...(state ? [stripSampleSearch(sampleIndex.sourceObjectTitleOf(sample.source)), stripSampleSearch(sampleIndex.sourceLabelOf(sample.source)), ...sampleIndex.manualTermsOf(sample).map(stripSampleSearch)] : []),
          ...fulfillmentPositions(sample).map(position => searchableSampleLoc(position.location, sample)),
        ]),
        state ? stripSampleSearch(sampleIndex.sourceLabelOf(row.primary.source)) : '',
      ].join(' ').toLocaleLowerCase());
    }
    return out;
  }, [shelfRows, state, sampleIndex, canLinkSuppliers, stripSampleSearch]);
  const statusCountMap = React.useMemo(() => {
    const out: Record<StatusFilter, number> = { all: shelfRows.length, available: 0, lent: 0, overdue: 0, empty: 0 };
    for (const row of shelfRows) {
      const k = (rowStatusById.get(row.id) ?? DEFAULT_ROW_STATUS).key;
      if (k === 'available') out.available++;
      else if (k === 'lent') out.lent++;
      else if (k === 'overdue') { out.overdue++; out.lent++; }
      else if (k === 'empty') out.empty++;
    }
    return out;
  }, [shelfRows, rowStatusById]);
  const filtered = React.useMemo(() => {
    const lowerQuery = query.toLocaleLowerCase();
    return shelfRows.filter(row =>
      (form === 'all' || row.samples.some(sample => sample.form === form))
      && (origin === 'all' || row.primary.source.kind === origin)
      && (statusFilter === 'all' || (rowStatusById.get(row.id) ?? DEFAULT_ROW_STATUS).key === statusFilter || (statusFilter === 'lent' && (rowStatusById.get(row.id) ?? DEFAULT_ROW_STATUS).key === 'overdue'))
      && (!lowerQuery || (searchTextByRowId.get(row.id) ?? '').includes(lowerQuery)),
    );
  }, [shelfRows, form, origin, statusFilter, rowStatusById, query, searchTextByRowId]);
  const sampleSortColumns = React.useMemo<readonly Pick<Column<LedgerRow>, 'key' | 'sortValue'>[]>(
    () => [{ key: shelf === 'fabric' ? 'archive' : 'piece', sortValue: row => maskSampleText(row.name) }],
    [shelf, maskSampleText],
  );
  const sortedFiltered = React.useMemo(
    () => sortTableRows(filtered, sampleSortColumns, sort),
    [filtered, sampleSortColumns, sort],
  );
  const samplePageFilterKey = JSON.stringify([scopeKey, shelf, query, form, origin, statusFilter]);
  const { page: currentPage, pages, start: pageStart, end: pageEnd, setPage } = useTablePagination(sortedFiltered.length, samplePageFilterKey, 10);
  const visible = sortedFiltered.slice(pageStart, pageEnd);
  const selected = routedRow && routedRow.shelf === shelf ? routedRow : visible[0];
  React.useEffect(() => { setSort(null); }, [shelf]);
  const overdueLoans = React.useMemo(
    () => state ? allRows.flatMap(row => row.samples.flatMap(sample => (factsBySampleId.get(sample.id) ?? EMPTY_FACTS).overdue.map(loan => ({ loan, sample })))) : [],
    [state, allRows, factsBySampleId],
  );

  const isScopeCurrent = (boundScope: string, boundEpoch: number) =>
    liveRef.current && activeScopeRef.current === boundScope && scopeEpochRef.current === boundEpoch;
  const synchronize = async () => {
    if (syncBusyRef.current || syncing || locked) return;
    const token = Symbol('samples-sync');
    const boundScope = scopeKey;
    const boundEpoch = scopeEpochRef.current;
    syncBusyRef.current = token;
    setSyncing(true);
    setSyncError('');
    const expectedRevision = computeMaxLiveRevision();
    try {
      const command = { type: 'fulfillment.samples.sync' as const, payload: {} };
      await (expectedRevision !== undefined ? run(command, { expectedRevision }) : run(command));
    } catch (problem) {
      if (isScopeCurrent(boundScope, boundEpoch)) {
        setSyncError(problem instanceof Error && problem.message.trim() ? problem.message.trim() : uiText('来源实物同步失败'));
      }
    } finally {
      if (syncBusyRef.current === token && scopeEpochRef.current === boundEpoch) syncBusyRef.current = null;
      if (isScopeCurrent(boundScope, boundEpoch)) setSyncing(false);
    }
  };
  const pick = (row: LedgerRow) => { setPicked(row.primary.id); setDrawer(true); const { view, id: _id, detail: _detail, ...target } = route; go(view, row.primary.id, target, { keepScroll: true }); };
  const changeShelf = (next: Shelf) => { setShelf(next); setSort(null); if (next === 'fabric' || next === 'garment') rememberPreferredDomain(next, { userId: session.user?.id, workspaceId: workspace?.id }); setForm('all'); setStatusFilter('all'); setPicked(null); };

  const orderLineSourceOption = contextOrderLine ? { value: 'line:' + contextOrderLine.id, label: `${contextOrder?.code || '订单'} · ${contextOrderLine.style} · ${contextOrderLine.name}` } : null;
  const branchLabel = (branch: MistState['productions'][number]) => state ? productionOptionLabel(state, branch, canLinkSuppliers) : [branch.order, branch.code, canLinkSuppliers && branch.factory && branch.factory !== '已隐藏' ? branch.factory : ''].filter(Boolean).join(' · ');
  const sourceMatchesShelf = (value: string) => {
    if (shelf === 'other') return true;
    if (value.startsWith('production:')) {
      const prod = state?.productions.find(p => p.id === value.slice(11));
      const order = prod ? state?.orders.find(o => o.id === prod.orderId) : undefined;
      return !order || order.type === shelf;
    }
    if (value.startsWith('version:')) {
      const ver = state?.versions.find(v => v.id === value.slice(8));
      const dev = ver ? state?.devs.find(d => d.id === ver.devId) : undefined;
      return !dev || developmentDomain(dev.values) === shelf;
    }
    return true;
  };
  const sampleMeId = session.user?.id || '';
  const sampleAccess = workspace?.access;
  const isSampleRowScoped = Array.isArray(sampleAccess?.manageableCustomerIds);
  const isSampleShipmentWritable = (sh: MistState['fulfillment']['shipments'][number] | undefined): boolean =>
    Boolean(sh && !sh.hiddenCount && (!isSampleRowScoped || ((sh.lines?.length ?? 0) > 0 && sh.lines.every(l => Boolean(l.orderId) && isOrderWritableInScope(state?.orders.find(o => o.id === l.orderId), state!, sampleAccess, sampleMeId)))));
  const isSampleSourceWritable = (optValue: string): boolean => {
    const manageable = sampleAccess?.manageableCustomerIds;
    if (!state || !Array.isArray(manageable)) return true;
    if (optValue.startsWith('production:')) {
      const prod = state.productions.find(p => p.id === optValue.slice(11));
      return Boolean(prod && isOrderWritableInScope(state.orders.find(o => o.id === prod.orderId), state, sampleAccess, sampleMeId));
    }
    if (optValue.startsWith('version:')) {
      const ver = state.versions.find(v => v.id === optValue.slice(8));
      const dev = ver ? state.devs.find(d => d.id === ver.devId) : undefined;
      if (!dev) return false;
      if (dev.customerId && manageable.includes(dev.customerId)) return true;
      if (sampleMeId && dev.ownerId === sampleMeId) return true;
      const inTeamViews = (k: string, recId?: string) =>
        Boolean(recId && Object.values(sampleAccess?.teamViews ?? {}).some(refs => refs?.some(r => r.kind === k && r.id === recId)));
      if (inTeamViews('development', dev.id)) return true;
      return (state.crm?.opportunities ?? []).some(o => ((Boolean(sampleMeId) && o.ownerId === sampleMeId) || inTeamViews('opportunity', o.id)) && o.devIds?.includes(dev.id));
    }
    return true;
  };
  const sampleSources = hasShipmentContext ? [emptyOption, ...shipmentProductions.filter(branch => isSampleSourceWritable('production:' + branch.id)).map(branch => ({ value: 'production:' + branch.id, label: branchLabel(branch) }))]
    : hasProductionContext ? (contextProduction && isSampleSourceWritable('production:' + contextProduction.id) ? [{ value: 'production:' + contextProduction.id, label: branchLabel(contextProduction) }] : [emptyOption])
    : hasOrderLineContext && orderLineSourceOption ? [...orderLineProductions.filter(branch => isSampleSourceWritable('production:' + branch.id)).map(branch => ({ value: 'production:' + branch.id, label: branchLabel(branch) })), ...(isSampleSourceWritable(orderLineSourceOption.value) ? [orderLineSourceOption] : [])]
    : [{ value: 'manual', label: '手工 / 无系统来源' }, ...sourceOptions(state, true, canLinkSuppliers).filter(option => option.value && !option.value.startsWith('line:') && isSampleSourceWritable(option.value)).sort((a, b) => Number(sourceMatchesShelf(b.value)) - Number(sourceMatchesShelf(a.value)))];
  const defaultOrderLineSource = hasOrderLineContext ? (orderLineProductions.length === 1 ? 'production:' + orderLineProductions[0].id : orderLineSourceOption ? orderLineSourceOption.value : 'manual') : 'manual';
  const contextRole = hasShipmentContext ? 'shipping' : route.productionId ? (state?.orders.find(order => order.id === state.productions.find(branch => branch.id === route.productionId)?.orderId)?.type === 'fabric' ? 'pioneer' : 'pp') : hasOrderLineContext && orderLineProductions.length === 1 ? (contextOrder?.type === 'fabric' ? 'pioneer' : 'pp') : '';
  const productionSources = sampleSources.filter(option => option.value.startsWith('production:')).map(option => option.value);
  const roleOptions = hasShipmentContext ? [{ value: 'shipping', label: '船样' }] : [emptyOption, ...(!contextShelf || contextShelf==='garment' ? [{ value: 'pp', label: '成衣产前样' }] : []), ...(!contextShelf || contextShelf==='fabric' ? [{ value: 'pioneer', label: '面料先锋样' }, { value: 'head', label: '面料匹头样' }] : []), { value: 'shipping', label: '船样' }];
  const shipmentOptions = hasShipmentContext
    ? (sourceShipment && isSampleShipmentWritable(sourceShipment) ? [{ value: sourceShipment.id, label: sourceShipment.code }] : [emptyOption])
    : [emptyOption, ...(state?.fulfillment.shipments || []).filter(shipment => shipment.state !== 'cancelled' && !shipmentHasDeparted(shipment) && isSampleShipmentWritable(shipment)).map(shipment => ({ value: shipment.id, label: shipment.code }))];
  const defaultCategory = contextShelf ? (contextShelf === 'fabric' ? '面料' : '成衣') : shelf === 'garment' ? '成衣' : shelf === 'other' ? '其他' : '面料';
  const shippingGarment=hasShipmentContext&&sourceShipment?.domain==='garment';
  const manageableCustomerIds=workspace?.access?.manageableCustomerIds;
  const allowedCustomerIds=React.useMemo(()=>{
    if(!manageableCustomerIds)return undefined;
    const ids=new Set<string>(manageableCustomerIds);
    const inTeamViews=(k:string,recId?:string)=>Boolean(recId&&Object.values(sampleAccess?.teamViews??{}).some(refs=>refs?.some(r=>r.kind===k&&r.id===recId)));
    for(const o of state?.orders||[])if((!o.governance||o.governance.status==='approved')&&o.customerId&&isOrderWritableInScope(o,state,sampleAccess,sampleMeId))ids.add(o.customerId);
    for(const q of state?.market?.quotations||[])if(q.approval?.status==='approved'&&q.customerId&&(!state||!isQuotationWriteOutOfScope(q,state,sampleAccess,sampleMeId)))ids.add(q.customerId);
    for(const op of state?.crm?.opportunities||[])if(op.customerId&&((Boolean(sampleMeId)&&op.ownerId===sampleMeId)||inTeamViews('opportunity',op.id)))ids.add(op.customerId);
    return [...ids];
  },[manageableCustomerIds,sampleAccess,sampleMeId,state]);
  const scopedRouteCustomerId=route.customerId&&(!allowedCustomerIds||allowedCustomerIds.includes(route.customerId))?route.customerId:undefined;
  const manualFields=manualLinkFields(state,canLinkCustomers,canLinkSuppliers,undefined,undefined,allowedCustomerIds);
  const formOptionsForShelf = defaultCategory === '面料' ? FABRIC_SAMPLE_FORMS : defaultCategory === '成衣' ? GARMENT_SAMPLE_FORMS : SAMPLE_FORMS;
  const unitOptionsForShelf = contextShelf === 'fabric' ? ['米', '码', '公斤', '张', '卡', '色位', '份'] : contextShelf === 'garment' ? ['件', '套', '个', '份'] : ['米', '码', '公斤', '份', '张', '个', '色位', '卡', '件', '套'];
  const sampleLocationPresets = [...new Set([
    ...(state?.fulfillment.samples || []).map(s => {
      const loc = s.location.trim();
      if (!loc || loc === '多个位置') return '';
      const masked = maskSampleLocation(loc, s);
      return !masked || masked === uiText('已隐藏') || masked === '已隐藏' ? '' : masked;
    }).filter(Boolean),
    '样品间 A架', '样品间 B架', '面料样布架', '展示厅',
  ])].slice(0, 8).map(v => ({ value: v, label: v }));
  const sampleColorPresetsOf = (sourceVal: string) => {
    const orderColors: string[] = [];
    if (state) {
      let lineId = '';
      if (sourceVal.startsWith('production:')) lineId = state.productions.find(p => p.id === sourceVal.slice(11))?.lineId || '';
      else if (sourceVal.startsWith('line:')) lineId = sourceVal.slice(5);
      const line = lineId ? state.orderLines.find(l => l.id === lineId) as (MistOrderLine & { breakdown?: { rows?: Array<{ color?: string }> } }) | undefined : undefined;
      for (const r of line?.breakdown?.rows || []) if (r.color?.trim() && !orderColors.includes(r.color.trim())) orderColors.push(r.color.trim());
    }
    return [...orderColors.map(c => ({ value: c, label: c })), ...COMMON_COLORS.filter(c => !orderColors.includes(c.value))];
  };
  const sampleBranchSizesOf = (sourceVal: string): string[] => {
    if (!state) return [];
    const raw = sourceVal.trim();
    const dedupe = (list: string[]) => {
      const out: string[] = [];
      for (const item of list) {
        const s = item.trim();
        if (s && !out.some(x => x.toLowerCase() === s.toLowerCase())) out.push(s);
      }
      return out;
    };
    let lineId = '';
    if (raw.startsWith('production:')) {
      const prodId = raw.slice(11);
      const fact = state.fulfillment.productionFacts?.find(f => f.productionId === prodId);
      const factSizes = fact?.sizes?.filter(r => r.size?.trim() && r.quantity > 0).map(r => r.size.trim())
        || fact?.sizes?.map(r => r.size?.trim() || '')
        || [];
      const prod = state.productions.find(p => p.id === prodId) as (MistState['productions'][number] & { sizeQuantities?: Array<{ size?: string; quantity?: number }> }) | undefined;
      const directSizes = (prod?.sizeQuantities || []).filter(r => r.size?.trim() && (r.quantity === undefined || r.quantity > 0)).map(r => r.size!.trim());
      const fromBranch = dedupe([...factSizes, ...directSizes]);
      if (fromBranch.length) return fromBranch;
      lineId = prod?.lineId || '';
    } else if (raw.startsWith('line:')) {
      lineId = raw.slice(5);
    }
    if (!lineId) return [];
    const line = state.orderLines.find(l => l.id === lineId) as (MistOrderLine & { breakdown?: OrderLineBreakdown }) | undefined;
    const bd = line?.breakdown;
    if (bd?.kind === 'garment') {
      const totals = breakdownSizeTotals(bd);
      const nonZero = totals.filter(t => t.quantity > 0).map(t => t.size);
      return dedupe(nonZero.length ? nonZero : bd.sizes);
    }
    return [];
  };
  const validateSampleSizes = (val: string | number | boolean | undefined, values: Record<string, string | number | boolean>) => {
    const raw = String(val ?? '').trim();
    if (!raw) return undefined;
    let parsed: ReturnType<typeof parseShippingSampleSizes>;
    try {
      parsed = parseShippingSampleSizes(raw);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (locale === 'en-US') {
        return Object.hasOwn(SHIPPING_SAMPLE_SIZE_ERROR_EN, msg)
          ? SHIPPING_SAMPLE_SIZE_ERROR_EN[msg]
          : 'Enter sizes and quantities one per line, e.g. M:1';
      }
      return msg || '尺码与件数请逐行填写，如 M:1';
    }
    const sourceVal = String(values.source || '');
    if ((shippingGarment || values.role === 'shipping') && sourceVal.startsWith('production:') && state) {
      const prodId = sourceVal.slice(11);
      const planSizes = state.fulfillment.productionFacts?.find(f => f.productionId === prodId)?.sizes?.map(s => s.size).filter(Boolean) || [];
      if (planSizes.length && parsed.some(row => !planSizes.includes(row.size))) {
        const sizeList = planSizes.join(' / ');
        return locale === 'en-US'
          ? `Shipping sample sizes do not belong to this factory production branch (available: ${sizeList})`
          : `船样尺码不属于本工厂生产分支（可选：${sizeList}）`;
      }
    }
    return undefined;
  };
  const isSampleRecordWritable = (sample: FulfillmentSample): boolean => {
    const manageable = sampleAccess?.manageableCustomerIds;
    if (!state || !Array.isArray(manageable)) return true;
    const src = sample.source;
    if (src.kind === 'orderLine') {
      return isOrderWritableInScope(state.orders.find(o => o.id === src.orderId), state, sampleAccess, sampleMeId);
    }
    if (src.kind === 'version' || src.kind === 'developmentIncoming') {
      return isDevWritableInScope(state.devs.find(d => d.id === src.devId), state, sampleAccess, sampleMeId);
    }
    if (sample.manualLinks?.customerId && allowedCustomerIds) {
      return allowedCustomerIds.includes(sample.manualLinks.customerId);
    }
    return true;
  };
  const buildCreateSpec = (initialRevision?: number): ModuleEditorSpec => {
    let expectedRevision = maxValidRevision(getLiveRevision?.(), initialRevision, workspace?.revision);
    const boundScope = scopeKey;
    const boundEpoch = scopeEpochRef.current;
    return ({
    title: shippingGarment?'登记船样':'新建样品',
    sections: [
      { id: 'identity', label: '类别与来源', fields: ['category', 'categoryCustom', 'name', 'source', 'sourceText', ...manualFields.map(f=>f.key), 'role', 'shipmentId', 'shippingQuantityBasisKind'] },
      { id: 'form', label: '形态与数量', fields: shippingGarment?['form','sizeQuantities','unit']:['form', 'quantity', 'sizeQuantities', 'unit'] },
      { id: 'place', label: '规格与位置', fields: shippingGarment?['color','location','note']:['size', 'color', 'location', 'note'] },
    ],
    fields: [{...field('category', '大类', 'select', true, choices(['面料', '成衣', '其他'])),readonly:!!contextShelf}, {...field('categoryCustom', '其他类别', 'text', false),when:{key:'category',values:['其他']}}, field('name', '名称'),
      { ...field('source', '来源', 'select', true, sampleSources), readonly:hasProductionContext, hint: sourceHint }, {...field('sourceText', '来源说明', 'text', false),when:{key:'source',values:['manual']}}, ...manualFields,
      { ...field('role', '样品用途', 'select', true, roleOptions), readonly: hasShipmentContext, when:{key:'source',values:productionSources} },
      { ...field('shipmentId', '对应出运批次（选填）', 'select', false, shipmentOptions), readonly: hasShipmentContext, when:[{key:'source',values:productionSources},{key:'role',values:['shipping']}] },
      { ...field('shippingQuantityBasisKind', '数量口径', 'radio', true, [{ value: 'independent', label: '另做/额外样品，不扣大货' }, { value: 'included', label: '大货内随货出运' }]), when:[{key:'source',values:productionSources},{key:'role',values:['shipping']},{key:'shipmentId',values:shipmentOptions.filter(o=>o.value).map(o=>o.value)}] },
      choiceField('form', '形态', formOptionsForShelf), ...(shippingGarment?[{ ...field('sizeQuantities','尺码与件数','sizes'), optionsOf: v => sampleBranchSizesOf(String(v.source || '')).map(s => ({ value: s, label: s })), defaultQuantity: '1', validate: validateSampleSizes }]:[field('quantity', '数量 / 长度', 'number'), { ...field('sizeQuantities', '多件按尺码', 'sizes', false), syncQuantityKey: 'quantity', optionsOf: v => sampleBranchSizesOf(String(v.source || '')).map(s => ({ value: s, label: s })), defaultQuantity: '1', validate: validateSampleSizes, when: { key: 'category', values: ['成衣'] } }]), {...field('unit', '单位', 'select', true, localizedUnitOptions(unitOptionsForShelf.map(value => ({ value, label: value })))),readonly:shippingGarment},
      ...(!shippingGarment?[{ ...field('size', '尺码', 'preset', false, GARMENT_SINGLE_SIZES), when: { key: 'category', values: ['成衣', '其他'] }, requiredIf: v => productionSources.includes(String(v.source || '')) && v.category === '成衣' && v.role === 'pp' }]:[]), { ...field('color', '颜色', 'preset', false), optionsOf: v => sampleColorPresetsOf(String(v.source || '')), requiredIf: v => { if (v.category !== '面料' || !['pioneer', 'head'].includes(String(v.role || ''))) return false; const raw = String(v.source || ''); if (!raw.startsWith('production:')) return false; const prod = state?.productions.find(p => p.id === raw.slice(11)); const line = prod ? state?.orderLines.find(l => l.id === prod.lineId && l.orderId === prod.orderId) as (MistOrderLine & { breakdown?: { kind?: string; rows?: unknown[] } }) | undefined : undefined; return line?.breakdown?.kind === 'fabric' && Array.isArray(line.breakdown.rows) && line.breakdown.rows.length > 0; } }, field('location', '存放位置', 'preset', false, sampleLocationPresets), field('note', '备注', 'textarea', false)],
    // The operator records the actual specimen members; a production size plan does not identify these physical samples.
    initialValues: { category: defaultCategory, categoryCustom: '', name: contextLine?.name || '', source: hasShipmentContext ? (sourceProduction ? 'production:' + sourceProduction.id : '') : contextProduction ? 'production:' + contextProduction.id : defaultOrderLineSource, sourceText: '',
      role: contextRole,
      shipmentId: sourceShipment?.id || '', shippingQuantityBasisKind: 'independent', form: hasShipmentContext ? '船样' : contextRole === 'pp' ? '产前样' : contextRole === 'pioneer' ? '先锋样' : '', quantity: 1,sizeQuantities:'',unit: defaultCategory === '面料' ? '米' : '件', size: '', color: '', location: '', note: '' },
    derive: (key, value, all) => {
      if (key === 'category' && value === '面料') {
        return { size: '', sizeQuantities: '', unit: '米' };
      }
      if (key === 'category' && value === '成衣') {
        return { unit: '件' };
      }
      if (key === 'role') {
        const formMap: Record<string, string> = { pp: '产前样', pioneer: '先锋样', head: '匹头样', shipping: '船样' };
        const roleKey = String(value || '');
        const roleForm = Object.hasOwn(formMap, roleKey) ? formMap[roleKey] : undefined;
        const rawSource = String(all?.source || '');
        const prod = rawSource.startsWith('production:') ? state?.productions.find(p => p.id === rawSource.slice(11)) : undefined;
        const line = prod ? state?.orderLines.find(l => l.id === prod.lineId && l.orderId === prod.orderId) : undefined;
        const baseName = line?.name || prod?.name || '';
        return { ...(roleForm ? { form: roleForm } : {}), ...(baseName && roleForm ? { name: `${baseName} · ${roleForm}` } : {}) };
      }
      if (key === 'source' && state) {
        const raw = String(value || '');
        if (raw.startsWith('production:')) {
          const prod = state.productions.find(p => p.id === raw.slice(11));
          const order = prod ? state.orders.find(o => o.id === prod.orderId) : undefined;
          const line = prod ? state.orderLines.find(l => l.id === prod.lineId && l.orderId === prod.orderId) as (MistState['orderLines'][number] & { breakdown?: { kind: string; rows?: Array<{ color: string }> } }) | undefined : undefined;
          const isFabric = order?.type === 'fabric';
          const singleColor = line?.breakdown?.rows?.length === 1 ? line.breakdown.rows[0].color : '';
          const defaultRole = hasShipmentContext ? 'shipping' : (isFabric ? 'pioneer' : 'pp');
          const roleForm = defaultRole === 'shipping' ? '船样' : isFabric ? '先锋样' : '产前样';
          return {
            category: isFabric ? '面料' : '成衣',
            unit: isFabric ? '米' : '件',
            role: defaultRole,
            form: roleForm,
            ...(isFabric ? { size: '', sizeQuantities: '' } : {}),
            ...(line?.name ? { name: `${line.name} · ${roleForm}` } : {}),
            ...(singleColor ? { color: singleColor } : {}),
          };
        }
      }
      return {};
    },
    review:manualSampleReview,
    openRecoveredRecord:id=>go('samples',id,{section:route.section,productionId:route.productionId,customerId:scopedRouteCustomerId,detail:'full'}),
    submitLabel: '登记样品',
    submit: async values => {
      if (!state) return; if (!sessionRef.current.hasPermission('products:write')) throw new Error('没有维护样品的权限'); if (invalidShipment || invalidProduction || hasProductionContext && contextProduction?.closed) throw new Error('生产来源已不可用');
      const category = text(values, 'category') === '其他' ? text(values, 'categoryCustom') : text(values, 'category');
      if (!category) throw new Error('请填写其他类别');
      const grouped=shippingGarment||(category==='成衣'&&!!text(values,'sizeQuantities').trim());
      const sizeQuantities=grouped?parseShippingSampleSizes(text(values,'sizeQuantities')):undefined,actualQuantity=sizeQuantities?sizeQuantities.reduce((total,row)=>total+row.quantity,0):number(values,'quantity');
      const unitValue = text(values, 'unit');
      if (!sampleUnitAllowsDecimal(unitValue) && !Number.isInteger(actualQuantity)) {
        const unitLabel = uiUnit(unitValue);
        throw new Error(locale === 'en-US'
          ? `Samples measured in ${unitLabel || unitValue} must be registered as whole numbers`
          : `按${unitValue}计的样品须按整数登记`);
      }
      const manualLinks=newManualLinks(values);
      const command = { type: 'fulfillment.samples.create' as const, payload: { name: text(values, 'name'), category, form: text(values, 'form'), unit: text(values, 'unit'), quantity: actualQuantity,...(sizeQuantities?{sizeQuantities}:{}),location: text(values, 'location'), size: category === '面料' ? '' : text(values, 'size'), color: text(values, 'color'), note: text(values, 'note'), fileIds: [],
        ...(text(values, 'role') ? { role: text(values, 'role') as FulfillmentSample['role'] } : {}), ...(text(values, 'shipmentId') ? { shipmentId: text(values, 'shipmentId') } : {}),
        ...(text(values, 'role') === 'shipping' && text(values, 'shipmentId') ? { shippingQuantityBasisKind: (text(values, 'shippingQuantityBasisKind') || 'independent') as 'included' | 'independent' } : {}),
        ...(manualLinks?{manualLinks}:{}),
        source: text(values, 'source') === 'manual' ? { kind: 'manual' as const, description: text(values, 'sourceText') } : parseSource(state, text(values, 'source')) } };
      if (!isScopeCurrent(boundScope, boundEpoch)) throw new Error(uiText('当前上下文已切换，请重新操作'));
      let result: Awaited<ReturnType<typeof run>>;
      try {
        result = await (expectedRevision !== undefined ? run(command, { expectedRevision }) : run(command));
      } catch (err) {
        if (isScopeCurrent(boundScope, boundEpoch) && isRevisionConflictError(err)) {
          const refreshed = maxValidRevision(getLiveRevision?.(), liveRevisionRef.current);
          if (refreshed !== undefined) expectedRevision = refreshed;
        }
        throw err;
      }
      if (isScopeCurrent(boundScope, boundEpoch) && values.source==='manual'&&typeof result?.result?.id==='string') go('samples',result.result.id,{detail:'full'});
    },
  });
  };
  const editSpec = (sample: FulfillmentSample): ModuleEditorSpec => {
    const hideSize = sample.category === '面料' && !sample.size;
    let baseRevision = maxValidRevision(getLiveRevision?.(), workspace?.revision);
    const boundScope = scopeKey;
    const boundEpoch = scopeEpochRef.current;
    let selfUploaded = 0;
    return {
      title: '编辑样品资料',
      onFilesUploaded: count => { if (isScopeCurrent(boundScope, boundEpoch) && count > 0) selfUploaded += count; },
      fields: [field('name', '样品名称'), choiceField('form', '样品形态', SAMPLE_FORMS), ...(hideSize ? [] : [field('size', '尺码', 'preset', false, GARMENT_SINGLE_SIZES)]), field('color', '颜色', 'preset', false, COMMON_COLORS), field('note', '备注', 'textarea', false),field('files','附件','files',false),...(sample.source.kind==='manual'?manualLinkFields(state,canLinkCustomers,canLinkSuppliers,sample,undefined,allowedCustomerIds):[])],
      initialValues: { ...manualLinkInitial(sample),name: sample.name, form: sample.form, size: sample.size, color: sample.color, note: sample.note, files:sample.fileIds.join(',') },
      submit: async values => {
        if (!sessionRef.current.hasPermission('products:write') || !isSampleRecordWritable(sample)) throw new Error('没有维护样品的权限');
        if (!isScopeCurrent(boundScope, boundEpoch)) throw new Error(uiText('当前上下文已切换，请重新操作'));
        const manualLinks=changedManualLinks(sample,values);
        const command={type:'fulfillment.samples.edit' as const,payload:{id:sample.id,location:sample.location,name:text(values,'name'),form:text(values,'form'),size:hideSize ? '' : text(values,'size'),color:text(values,'color'),note:text(values,'note'),fileIds:moduleFileIds(values.files),...(manualLinks?{manualLinks}:{})}};
        const liveRevision=maxValidRevision(getLiveRevision?.(), liveRevisionRef.current);
        const expectedRevision=baseRevision!==undefined&&selfUploaded>0&&liveRevision===baseRevision+selfUploaded
          ?liveRevision
          :baseRevision;
        try {
          return await (expectedRevision!==undefined?run(command,{expectedRevision}):run(command));
        } catch (err) {
          const errObj = err as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
          if (isScopeCurrent(boundScope, boundEpoch) && (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT')) {
            selfUploaded = 0;
            const refreshed = maxValidRevision(getLiveRevision?.(), liveRevisionRef.current);
            if (refreshed !== undefined) baseRevision = refreshed;
          }
          throw err;
        }
      },
    };
  };
  const parseOptionalFeeAmount = (raw: string | number | boolean | undefined) => parseOptionalSampleFeeAmount(raw, locale);
  const confirmQuantityBasis=(sample:FulfillmentSample)=>{
    if(!state||!isSampleRecordWritable(sample))return;setBasisError('');
    let expectedRevision=maxValidRevision(getLiveRevision?.(),workspace?.revision);
    const boundScope=scopeKey;
    const boundEpoch=scopeEpochRef.current;
    let snapshot:ReturnType<typeof shippingSampleSourceSnapshot>;
    try{snapshot=shippingSampleSourceSnapshot(state,sample);}catch(error){setBasisError(error instanceof Error?error.message:String(error));return;}
    const shipment=state.fulfillment.shipments.find(s=>s.id===sample.shipmentId);
    if(!shipment){setBasisError('出运批次不存在或已不可用');return;}
    const basisUnit = uiUnit(sample.unit);
    openDialog('can', {title:shipmentHasDeparted(shipment)?'补记样品数量口径':'确认样品数量口径',fields:[
      {...field('batch','出运批次','text',false),readonly:true},{...field('quantity','实物数量','text',false),readonly:true},
      field('kind','数量口径','select',true,[{value:'included',label:'大货内随本批出运'},{value:'independent',label:'独立实物（不占本批大货）'}]),
      {...field('independentSource','独立实物来源与保管依据','textarea'),when:{key:'kind',values:['independent']}},field('evidence','确认依据','textarea'),
    ],initialValues:{batch:shipment.code,quantity:locale==='en-US'?`${sample.quantity}${basisUnit?` ${basisUnit}`:''}`:`${sample.quantity} ${sample.unit}`,kind:sample.shippingQuantityBasis?.kind||'',independentSource:sample.shippingQuantityBasis?.independentSource||'',evidence:''},submitLabel:shipmentHasDeparted(shipment)?'确认并补记':'确认口径',
    submit:async values=>{
      if(!sessionRef.current.hasPermission('products:write')||!isSampleRecordWritable(sample))throw new Error('没有确认样品数量口径的权限');
      if(!isScopeCurrent(boundScope,boundEpoch))throw new Error(uiText('当前上下文已切换，请重新操作'));
      const command={type:'fulfillment.samples.shippingBasis' as const,payload:{id:sample.id,kind:text(values,'kind') as 'included'|'independent',sourceSnapshot:snapshot,evidence:text(values,'evidence'),independentSource:text(values,'independentSource'),fileIds:[...sample.fileIds],...(shipmentHasDeparted(shipment)?{reconcileDeparted:true}:{})}};
      try {
        return await (expectedRevision!==undefined?run(command,{expectedRevision}):run(command));
      } catch (err) {
        if (isScopeCurrent(boundScope, boundEpoch) && isRevisionConflictError(err)) {
          const refreshed = maxValidRevision(getLiveRevision?.(), liveRevisionRef.current);
          if (refreshed !== undefined) expectedRevision = refreshed;
        }
        throw err;
      }
    }});
  };
  const movement = (sample: FulfillmentSample, kind: MoveKind) => {
    if (!state || !canRoom || !isSampleRecordWritable(sample)) return;
    let expectedRevision = maxValidRevision(getLiveRevision?.(), workspace?.revision);
    const boundScope = scopeKey;
    const boundEpoch = scopeEpochRef.current;
    const commercial=kind==='lend'&&sample.shippingQuantityBasis?.kind==='included';
    const sources=workspace?.commercialSampleLoanSources?.[sample.id];
    if(commercial&&sources?.status!=='available'){setBasisError(sources?sources.reason:'商业借样来源未读取，请刷新后重试');return;}
    const options=commercial&&sources?.status==='available'&&sources.kind==='warehouse'?sources.options:[];
    const loans = (factsBySampleId.get(sample.id) ?? EMPTY_FACTS).openLoans;
    const originalReturn=(loan:SampleMovement|undefined)=>loan?.commercialReturn||(loan?.commercialLoan?{location:loan.commercialLoan.sampleLocation,quantity:loan.commercialLoan.quantity,unit:loan.commercialLoan.unit}:undefined);
    const returnFacts=loans.length===1?originalReturn(loans[0]):undefined;
    const singleReturn=returnFacts?{...returnFacts,quantity:sampleIndex.loanRemaining(loans[0])}:undefined;
    const positions = fulfillmentPositions(sample);
    const singleSampleLocation = (() => {
      const raw = ((positions.length === 1 ? positions[0].location : positions.length === 0 ? sample.location : '') || '').trim();
      return raw && raw !== '多个位置' && raw !== '位置未记录' ? raw : '';
    })();
    const sampleUnitLabel = uiUnit(sample.unit);
    const formatQty = (qty: number, unit: string, translatedUnit: string) =>
      locale === 'en-US'
        ? `${qty}${translatedUnit ? ` ${translatedUnit}` : ''}`
        : `${qty}${unit}`;
    const formatCommercialLabel = (option: { label: string; maxQuantity: number; unit: string }) => {
      const optUnit = uiUnit(option.unit);
      return locale === 'en-US'
        ? `${uiText('商业来源')} · ${option.label} (maximum ${option.maxQuantity}${optUnit ? ` ${optUnit}` : ''})`
        : `商业来源 · ${option.label}（最多${option.maxQuantity}${option.unit}）`;
    };
    openDialog('canRoom', { title: `${uiText(({ lend: '登记借出', return: sample.sizeQuantities?'登记整组归还':'登记分次归还', send: '登记永久寄出', move: '登记移位', scrap: '登记报废', returnFactory: '登记退还工厂' })[kind])} · ${formatSampleFormLabel(sample.form)}`,
      fields: [...options.map((option,index)=>({...field('commercial'+index,formatCommercialLabel(option),'number'),min:0,max:option.maxQuantity})),...(kind==='send'?[field('sendPurpose','寄送用途','select',true,Object.entries(SAMPLE_SEND_PURPOSES).map(([value,label])=>({value,label:uiText(label)})))]:[]),...(kind !== 'return' && positions.length > 1 ? [field('sourceLocation', '本次出库位置', 'select', true, [{ value: '__choose__', label: uiText('请选择位置') }, ...positions.map(position => ({ value: position.location, label: `${formatSamplePositionLabel(maskSampleLocation(position.location, sample))} · ${formatQty(position.available, sample.unit, sampleUnitLabel)}`, preserveLabel: true }))])] : []),
        ...(kind === 'return' ? [field('loanId', '原借出', 'select', true, [emptyOption, ...loans.map(loan => ({ value: loan.id, label: locale === 'en-US' ? `${maskSampleText(loan.person)} · ${uiText('未还')} ${formatQty(sampleIndex.loanRemaining(loan), sample.unit, sampleUnitLabel)} · ${incomingMovementDay(sample,loan)||safeBusinessDate(loan.at)}` : `${maskSampleText(loan.person)} · 未还 ${sampleIndex.loanRemaining(loan)}${sample.unit} · ${incomingMovementDay(sample,loan)||safeBusinessDate(loan.at)}`, preserveLabel: true }))])] : []),
        ...(kind !== 'move' ? [{...field('quantity', sampleUnitLabel ? ui`本次数量（${sampleUnitLabel}）` : uiText('本次数量'), 'number'),readonly:!!sample.sizeQuantities}] : []),
        ...(kind === 'lend' ? [field('borrowerId', '借用人', 'select', true, [emptyOption, ...memberSelectOptions(members)])] : kind !== 'scrap' ? [field('person', kind === 'send' ? '收件人 / 公司' : kind === 'returnFactory' ? '退回工厂' : '经手人', 'text', kind === 'send' || kind === 'returnFactory')] : []),
        ...(kind === 'send' ? [field('destination', '寄送去向', 'text', false), field('carrier', '快递公司', 'text', false), field('trackingNo', '运单号', 'text', false), { ...field('feeAmount', '寄样费', 'number', false), min: 0, step: '0.01', validate: val => parseOptionalFeeAmount(val).error }, field('feeCurrency', '寄样费币种', 'select', false, ['CNY', 'USD', 'EUR'].map(c => ({ value: c, label: c })))] : kind === 'move' ? [field('location','新位置','text',false)] : kind==='return' ? [
          {...field('location','新位置','text',false),hint:singleSampleLocation?ui`留空将归还至 ${formatSamplePositionLabel(maskSampleLocation(singleSampleLocation, sample))}`:uiText('留空将记为位置未记录'),when:{key:'loanId',values:loans.filter(loan=>!originalReturn(loan)).map(loan=>loan.id)}},
          ...loans.flatMap((loan,index)=>{const source=originalReturn(loan);return source?[{...field('returnLocation'+index,'原归还位置','text',false),readonly:true,when:{key:'loanId',values:[loan.id]}}]:[];})
        ] : []),
        ...(kind === 'lend' ? [field('expectedReturn', '预计归还日', 'date', false)] : []), field('note', kind === 'scrap' || kind === 'returnFactory' ? '原因' : '交接说明', 'textarea', kind === 'scrap' || kind === 'returnFactory')],
      initialValues: {...Object.fromEntries(options.map((option,index)=>['commercial'+index,options.length===1?sample.available:0])),...Object.fromEntries(loans.map((loan,index)=>['returnLocation'+index,maskSampleLocation(originalReturn(loan)?.location||'', sample)])),sendPurpose:sample.source.kind==='manual'||sample.source.kind==='developmentIncoming'?'other':'confirmation',quantity: kind === 'return' ? sample.sizeQuantities?sample.quantity:singleReturn?.quantity??0 : sample.available, person: '', borrowerId: '', destination: '', carrier: '', trackingNo: '', feeAmount: '', feeCurrency: 'CNY', location: kind === 'send' ? '' : (() => { const m = maskSampleLocation(singleSampleLocation, sample); return !m || m === uiText('已隐藏') || m === '已隐藏' ? '' : m; })(), note: '', loanId: loans.length===1?loans[0].id:'', expectedReturn: '', sourceLocation: '__choose__' },
      submitLabel: '保存流转',
      submitVariant: kind === 'scrap' ? 'danger' : undefined,
      submit: async values => {
        if (!sessionRef.current.hasPermission('products:write') || !sessionRef.current.hasPermission('sample:room:write') || !isSampleRecordWritable(sample)) throw new Error('没有操作样品间流转的权限');
        if (!isScopeCurrent(boundScope, boundEpoch)) throw new Error(uiText('当前上下文已切换，请重新操作'));
        if (kind !== 'move' && !sample.sizeQuantities) {
          const rawQty = String(values.quantity ?? '').trim();
          if (!/^(?:\d{1,9}(?:\.\d{1,4})?|0?\.\d{1,4})$/.test(rawQty)) throw new Error('本次数量须为正数且最多四位小数');
          const qty = Number(rawQty);
          if (!Number.isFinite(qty) || qty <= 0) throw new Error('本次数量须大于 0');
          if (sample.unit && !sampleUnitAllowsDecimal(sample.unit) && !Number.isInteger(qty)) throw new Error('按件计量的样品数量须为正整数');
          if (kind === 'return') {
            const loan = loans.find(l => l.id === text(values, 'loanId'));
            if (loan && Math.round(qty * 10000) > Math.round(sampleIndex.loanRemaining(loan) * 10000)) {
              throw new Error('本次归还数量不能超过当前未归还数量');
            }
          } else {
            if (Math.round(qty * 10000) > Math.round(sample.available * 10000)) {
              throw new Error('本次数量不能超过当前可用数量');
            }
            const srcLoc = text(values, 'sourceLocation');
            if (srcLoc && srcLoc !== '__choose__') {
              const pos = positions.find(p => p.location === srcLoc);
              if (pos && Math.round(qty * 10000) > Math.round(pos.available * 10000)) {
                throw new Error('本次数量不能超过所选位置可用数量');
              }
            }
          }
        }
        if (kind === 'lend') {
          const expectedRet = text(values, 'expectedReturn').trim();
          if (expectedRet && (!isCalendarDay(expectedRet) || expectedRet < today())) {
            throw new Error('预计归还日不能早于今天');
          }
        }
        const parsedFee = kind === 'send' ? parseOptionalFeeAmount(values.feeAmount) : {};
        if (parsedFee.error) throw new Error(parsedFee.error);
        const command = { type: 'fulfillment.samples.move' as const, payload: { id: sample.id, kind,...(kind==='send'?{sendPurpose:sampleSendPurpose(text(values,'sendPurpose'),sample)}:{}),quantity: kind === 'move' ? 0 : number(values, 'quantity'), ...(kind === 'lend' ? { borrowerId: text(values, 'borrowerId'), person: members.find(m => m.id === text(values, 'borrowerId'))?.name || '' } : { person: text(values, 'person') }), location: kind==='return'?originalReturn(loans.find(loan=>loan.id===text(values,'loanId')))?.location??(text(values,'location').trim()||singleSampleLocation):text(values, 'location'), note: text(values, 'note'),
          ...(options.length?{commercialSources:options.flatMap((option,index)=>number(values,'commercial'+index)>0?[{stockId:option.stockId,location:option.location,quantity:number(values,'commercial'+index)}]:[])}:{}),
          ...(kind === 'send' ? { destination: text(values, 'destination'), carrier: text(values, 'carrier'), trackingNo: text(values, 'trackingNo'), ...(parsedFee.value !== undefined && parsedFee.value > 0 ? { fee: { amount: parsedFee.value, currency: text(values, 'feeCurrency') || 'CNY' } } : {}) } : {}),
          ...(text(values, 'loanId') ? { loanId: text(values, 'loanId') } : {}), ...(text(values, 'expectedReturn') ? { expectedReturn: text(values, 'expectedReturn') } : {}), ...(text(values, 'sourceLocation') !== '__choose__' ? { sourceLocation: text(values, 'sourceLocation') } : {}) } };
        try {
          return await (expectedRevision !== undefined ? run(command, { expectedRevision }) : run(command));
        } catch (err) {
          if (isScopeCurrent(boundScope, boundEpoch) && isRevisionConflictError(err)) {
            const refreshed = maxValidRevision(getLiveRevision?.(), liveRevisionRef.current);
            if (refreshed !== undefined) expectedRevision = refreshed;
          }
          throw err;
        }
      } });
  };
  const removeSample = (sample: FulfillmentSample) => {
    if (!canRoom || !isSampleRecordWritable(sample)) return;
    const startWorkspaceId = currentWorkspaceRef.current;
    const boundScope = scopeKey;
    const boundEpoch = scopeEpochRef.current;
    let expectedRevision = maxValidRevision(getLiveRevision?.(), workspace?.revision);
    openDialog('canRoom', {
      title: locale === 'en-US' ? `Delete sample · ${sample.code}` : `删除样品 · ${sample.code}`,
      fields: [field('reason', '删除原因', 'text', false)],
      initialValues: { reason: '' },
      submitLabel: '确认删除',
      submitVariant: 'danger',
      submit: async values => {
        if (!sessionRef.current.hasPermission('products:write') || !sessionRef.current.hasPermission('sample:room:write') || !isSampleRecordWritable(sample)) throw new Error('没有删除样品的权限');
        if (!isScopeCurrent(boundScope, boundEpoch)) throw new Error(uiText('当前上下文已切换，请重新操作'));
        const command = { type: 'fulfillment.samples.delete' as const, payload: { id: sample.id, reason: text(values, 'reason') } };
        try {
          await (expectedRevision !== undefined ? run(command, { expectedRevision }) : run(command));
        } catch (err) {
          if (isScopeCurrent(boundScope, boundEpoch) && isRevisionConflictError(err)) {
            const refreshed = maxValidRevision(getLiveRevision?.(), liveRevisionRef.current);
            if (refreshed !== undefined) expectedRevision = refreshed;
          }
          throw err;
        }
        if (isScopeCurrent(boundScope, boundEpoch) && currentWorkspaceRef.current === startWorkspaceId && pickedRef.current === sample.id) { setPicked(null); setDrawer(false); }
      },
    });
  };
  const openSampleQc = (sample: FulfillmentSample) => {
    const source = sample.source; if (source.kind !== 'version' && source.kind !== 'orderLine' || !state) return;
    const existing = state.fulfillment.qcTasks.find(task => task.sampleId === sample.id);
    const qcTarget = sample.role === 'shipping' && sample.shipmentId ? { section: 'shipment:' + sample.shipmentId, productionId: source.kind === 'orderLine' ? source.productionId : undefined } : { section: 'sample', ...(source.kind === 'orderLine' ? { orderLineId: source.lineId, productionId: source.productionId } : { versionId: source.versionId }) };
    if (existing) { if (session.canAccessView && !session.canAccessView(AppView.QcWorkbench)) return; go('qc-workbench', existing.id, qcTarget); return; }
    if (!isSampleRecordWritable(sample)) return;
    let expectedRevision = maxValidRevision(getLiveRevision?.(), workspace?.revision);
    const boundScope = scopeKey;
    const boundEpoch = scopeEpochRef.current;
    const canReadSuppliers = session.hasPermission('suppliers:read');
    const rawFactory = source.kind === 'orderLine'
      ? state.productions.find(branch => branch.id === source.productionId)?.factory || ''
      : state.versions.find(version => version.id === source.versionId)?.factory || '';
    const initialFactory = canReadSuppliers && rawFactory && rawFactory !== '已隐藏' ? rawFactory : '';
    const maskedQcLoc = maskSampleLocation(sample.location, sample);
    const initialQcLocation = !maskedQcLoc || maskedQcLoc === uiText('已隐藏') || maskedQcLoc === '已隐藏' ? '' : maskedQcLoc;
    openEditor(source.kind === 'orderLine' ? 'qcOrder' : 'qcVersion', { title: locale === 'en-US' ? `Send ${sample.code} for QC` : `送检 ${sample.code}`,
      fields: [field('factory', '工厂'), field('location', '实际检查地点'), field('contact', '现场联系人', 'text', false), field('due', '预计检查日', 'date')],
      initialValues: { factory: initialFactory, location: initialQcLocation, contact: '', due: today() },
      submitLabel: '发起送检',
      submit: async values => {
        const requiredPerm = source.kind === 'orderLine' ? 'orders:write' : 'products:write';
        if (!sessionRef.current.hasPermission(requiredPerm) || !isSampleRecordWritable(sample)) throw new Error('没有发起送检的权限');
        if (!isScopeCurrent(boundScope, boundEpoch)) throw new Error(uiText('当前上下文已切换，请重新操作'));
        let domain: 'garment' | 'fabric' | undefined;
        if (source.kind === 'orderLine') {
          domain = state.orders.find(order => order.id === source.orderId)?.type;
        } else {
          const sourceDev = state.devs.find(dev => dev.id === source.devId);
          if (!sourceDev) throw new Error('来源开发案不可用或无权读取，无法发起送检');
          domain = developmentDomain(sourceDev.values);
        }
        const command = { type: 'fulfillment.qc.request' as const, payload: { source, sampleId: sample.id, domain: domain || 'garment', kind: 'sample' as const, factory: text(values, 'factory'), location: text(values, 'location'), contact: text(values, 'contact'), due: text(values, 'due') } };
        let saved: Awaited<ReturnType<typeof run>>;
        try {
          saved = await (expectedRevision !== undefined ? run(command, { expectedRevision }) : run(command));
        } catch (err) {
          const errObj = err as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
          if (isScopeCurrent(boundScope, boundEpoch) && (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT')) {
            const refreshed = maxValidRevision(getLiveRevision?.(), liveRevisionRef.current);
            if (refreshed !== undefined) expectedRevision = refreshed;
          }
          throw err;
        }
        if (isScopeCurrent(boundScope, boundEpoch)) {
          if (sessionRef.current.canAccessView?.(AppView.QcWorkbench) !== false) {
            go('qc-workbench', String(saved.result.id || ''), qcTarget);
          } else {
            toast(uiText('已发起送检'));
          }
        }
      } });
  };

  const parentRegisterGuard = React.useContext(PageNavigationGuardContext);
  const requestChildGuardsRef = React.useRef<PageNavigationGuard[]>([]);
  const registerRequestChildGuard = React.useCallback((guard: PageNavigationGuard) => {
    requestChildGuardsRef.current.push(guard);
    const unregisterParent = parentRegisterGuard?.(guard);
    return () => {
      requestChildGuardsRef.current = requestChildGuardsRef.current.filter(g => g !== guard);
      unregisterParent?.();
    };
  }, [parentRegisterGuard]);
  const guardRequestChildLeave = React.useCallback((proceed: () => void) => {
    runPageNavigationGuards(requestChildGuardsRef.current, proceed);
  }, []);

  if (editor.spec) return <div data-samples-wizard="">{editor.view}</div>;

  const balanceLines = (row: LedgerRow) => row.samples.map(sample => { const unit = uiUnit(sample.unit); return <span key={sample.id} className="mist-cell-sub">{[formatSampleFormLabel(sample.form),sample.color].filter(Boolean).join(' · ')} · <b className="mist-num">{sample.available}</b>{unit ? ` ${unit}` : ''}{uiText(" 可用")}</span>; });
  const renderSourceCell = (source: FulfillmentSample['source']) => {
    if (!state) return null;
    const branchCode = source.kind === 'orderLine' ? sampleIndex.branchCodeOf(source.productionId) : '';
    const orderCode = source.kind === 'orderLine' ? sampleIndex.orderById.get(source.orderId)?.code || source.orderId : '';
    return branchCode
      ? <div className="mist-col" style={{ gap: 2 }}><span className="mist-cell-sub">{orderCode}</span><span className="mist-cell-sub"><Mono>{branchCode}</Mono></span></div>
      : <span className="mist-cell-sub">{maskSampleText(sampleIndex.sourceLabelOf(source))}</span>;
  };
  const maskedLocationSummary = (row: LedgerRow) => {
    const places = [...new Set(row.samples.flatMap(sample => fulfillmentPositions(sample).filter(position => position.available > 0).map(position => formatSamplePositionLabel(maskSampleLocation(position.location, sample)))))];
    return places.length === 0 ? uiText('无在库位置') : places.length === 1 ? places[0] : uiText('多个位置');
  };
  const fabricColumns: Column<LedgerRow>[] = [
    { key: 'archive', header: '面料档案', width: 'minmax(190px,1.6fr)', render: row => <ObjectCell thumb={<Thumb icon={Layers} />} name={maskSampleText(row.name)} meta={<><Mono>{row.primary.code}</Mono>{row.samples.length > 1 ? <> {ui`· ${row.samples.length}份样品`}</> : null}</>} />, sortValue: row => maskSampleText(row.name) },
    { key: 'balance', header: '形态与余额', width: 'minmax(150px,1.2fr)', render: row => <div className="mist-col">{balanceLines(row)}</div> },
    { key: 'source', header: '来源', width: 'minmax(140px,1fr)', hideOnMobile: true, render: row => renderSourceCell(row.primary.source) },
    { key: 'location', header: '位置', width: '110px', hideOnMobile: true, render: row => <span>{maskedLocationSummary(row)}</span> },
    { key: 'status', header: '状态', width: '96px', render: row => { const status = statusOf(row); return <Pill tone={status.tone}>{uiText(status.label)}</Pill>; } },
  ];
  const pieceColumns: Column<LedgerRow>[] = [
    { key: 'piece', header: shelf === 'garment' ? '实物' : '样品', width: 'minmax(190px,1.6fr)', render: row => <ObjectCell thumb={<Thumb icon={shelf === 'garment' ? Shirt : Package} />} name={maskSampleText(row.name)} meta={<><Mono>{row.primary.code}</Mono> · {formatSampleFormLabel(row.primary.form)}</>} />, sortValue: row => maskSampleText(row.name) },
    { key: 'spec', header: '规格', width: '120px', hideOnMobile: true, render: row => { const spec = [row.primary.size, row.primary.color].filter(Boolean).join(' · '); return spec ? <span>{spec}</span> : uiText('未记录'); } },
    { key: 'source', header: '来源', width: 'minmax(140px,1fr)', hideOnMobile: true, render: row => renderSourceCell(row.primary.source) },
    { key: 'location', header: '位置', width: '110px', hideOnMobile: true, render: row => row.primary.available > 0 ? <span>{maskedLocationSummary(row)}</span> : '—' },
    { key: 'status', header: '状态', width: '96px', render: row => { const status = statusOf(row); return <Pill tone={status.tone}>{uiText(status.label)}</Pill>; } },
  ];
  const statusCounts = (key: StatusFilter) => statusCountMap[key];

  const detail = selected && state ? <SampleDetail row={selected} state={state} sampleIndex={sampleIndex} factsBySampleId={factsBySampleId} rowStatusById={rowStatusById} can={can} canRoom={canRoom} isSampleWritable={isSampleRecordWritable} locked={locked} commercialSources={workspace?.commercialSampleLoanSources}
    onMove={movement} onBasis={confirmQuantityBasis} onEdit={sample => { if (!isSampleRecordWritable(sample)) return; openEditor('can', editSpec(sample)); }} onDelete={removeSample} onQc={openSampleQc}
    onAttach={(sample,added) => { if (!isSampleRecordWritable(sample)) return Promise.reject(new Error('没有维护样品的权限')); return attachFiles(root=>root.fulfillment.samples.find(row=>row.id===sample.id),(current,fileIds)=>({type:'fulfillment.samples.edit',payload:{id:current.id,location:current.location,note:current.note,fileIds}}),added); }} />
    : <EmptyState icon={shelf === 'garment' ? Shirt : Layers} title={uiText("样品详情")} description={uiText(loading ? '正在读取样品' : '从列表选择一条样品记录')} compact />;

  return <MistPage>
    <PageHeader description={sourceHint ? uiText(sourceHint) : (sourceShipment?.code || (hasProductionContext && contextProduction ? `${contextProduction.code}${contextProduction.factory ? ` · ${canLinkSuppliers && contextProduction.factory !== '已隐藏' ? contextProduction.factory : uiText('已隐藏')}` : ''}` : hasOrderLineContext && contextOrderLine ? `${contextOrder?.code || uiText('订单')} · ${maskSampleText(contextOrderLine.style)} · ${maskSampleText(contextOrderLine.name)}` : undefined))} preserveDescription eyebrow={uiText("订单履约 · 实体样品")} title={uiText("样品仓库")}
      actions={<>
        {sourceShipment && session.canAccessView?.(AppView.Shipments) !== false && <Button onClick={() => go('shipments', sourceShipment.id, shipmentReturnTarget(state, sourceShipment))}>{uiText("返回本票出运")}</Button>}
        {hasProductionContext && contextProduction && session.canAccessView?.(AppView.ProductionBoard) !== false && <Button onClick={() => go('production-board', undefined, {productionId:contextProduction.id,orderLineId:contextProduction.lineId})}>{uiText("返回生产单")}</Button>}
        {hasOrderLineContext && contextOrder && contextOrderLine && session.canAccessView?.(AppView.Orders) !== false && <Button onClick={() => go('orders/detail', contextOrder.id, { section: contextOrder.type, orderLineId: contextOrderLine.id })}>{uiText("返回来源订单")}</Button>}
        {(hasShipmentContext || hasProductionContext || hasOrderLineContext) && <Button onClick={() => go('samples')}>{uiText("查看全部样品")}</Button>}
        {can && !hasShipmentContext && !hasProductionContext && !hasOrderLineContext && <Button icon={RefreshCw} loading={syncing} disabled={syncing || locked} data-ai-guide="samples.sync" data-ai-guide-label={uiText("同步已返样版本")} data-ai-sensitive="true" onClick={() => void synchronize()}>{uiText("同步已返样版本")}</Button>}
        {!requestsTab && <Button icon={Download} disabled={!sortedFiltered.length} onClick={() => exportRecords('样品仓库', ['编号', '名称', '来源', '形态', '总量', '可用', '单位', '位置'], sortedFiltered.flatMap(row => row.samples).map(sample => [sample.code, maskSampleText(sample.name), state ? maskSampleText(sampleIndex.sourceLabelOf(sample.source)) : '', sample.form, sample.quantity, sample.available, sample.unit, fulfillmentPositions(sample).map(position => `${formatSamplePositionLabel(maskSampleLocation(position.location, sample))} ${position.available}${sample.unit}`).join('；')]))}>{uiText("导出")}</Button>}
        {canCreate && !invalidShipment && <Button variant="primary" icon={Plus} disabled={locked} data-ai-guide="samples.create" data-ai-guide-label={uiText("新建样品")} onClick={() => openEditor('can', buildCreateSpec(workspace?.revision))}>{uiText("新建样品")}</Button>}
      </>} />
    {syncError && <FailureNotice title={"来源实物同步失败"} detail={syncError} />}
    {basisError && <FailureNotice title={"数量口径未确认"} detail={basisError} />}
    {error && error !== presentedError && <FailureNotice title={state ? "样品操作未完成" : "读取失败"} detail={error} />}
    {overdueLoans.length > 0 && <div className="mist-section"><Banner tone="warn" title={ui`${overdueLoans.length} 笔借出已超过预计归还日`} actions={<Button onClick={() => {
      const first = overdueLoans[0];
      const applyOverdue = () => { if (requestsTab) go('samples'); changeShelf(shelfOf(first.sample)); setStatusFilter('overdue'); };
      if (requestsTab) guardRequestChildLeave(applyOverdue);
      else applyOverdue();
    }}>{uiText("只看逾期")}</Button>}>
      {overdueLoans.slice(0, 3).map(({ loan, sample }) => ui`${maskSampleText(sample.name)} · ${maskSampleText(loan.person)} · 应还 ${loan.expectedReturn}`).join(locale === 'en-US' ? '; ' : '；')}{uiText(overdueLoans.length > 3 ? ' …' : '')}</Banner></div>}
    <Tabs<SampleTab> value={requestsTab ? 'requests' : shelf} onChange={value => {
      if (value === 'requests') { if (!requestsTab) go('samples', undefined, { section: 'requests' }); return; }
      if (requestsTab) { guardRequestChildLeave(() => { changeShelf(value); go('samples'); }); return; }
      changeShelf(value);
    }} options={[{ value: 'fabric', label: '面料', count: state ? counts.fabric : undefined }, { value: 'garment', label: '成衣', count: state ? counts.garment : undefined }, { value: 'other', label: '其他类别', count: state ? counts.other : undefined }, ...(hasShipmentContext || hasProductionContext ? [] : [{ value: 'requests' as const, label: '索样申请', count: state ? openRequests : undefined, guideKey: 'samples.tab.requests', guideLabel: uiText('索样申请') }])]} />
    {!state ? <EmptyState title={uiText(error?'读取失败':'正在读取记录')} compact/> : requestsTab ? <PageNavigationGuardContext.Provider value={registerRequestChildGuard}><SampleRequests /></PageNavigationGuardContext.Provider> : <>
    <Pipeline value={statusFilter} onChange={value => setStatusFilter(value as StatusFilter)} items={[
      { value: 'all', label: '全部', count: statusCounts('all'), color: 'var(--mist-ink-2)' },
      { value: 'available', label: shelf === 'fabric' ? '可用' : '在库', count: statusCounts('available'), color: 'var(--mist-ok)' },
      { value: 'lent', label: '借出未还', count: statusCounts('lent'), color: 'var(--mist-warn)' },
      { value: 'overdue', label: '逾期未还', count: statusCounts('overdue'), color: 'var(--mist-bad)' },
      { value: 'empty', label: '已寄出 / 无可用', count: statusCounts('empty'), color: 'var(--mist-ink-3)' },
    ]} />
    <Toolbar>
      <span data-ai-guide="samples.search" data-ai-guide-label={uiText("搜索样品")} style={{ display: 'inline-flex', minWidth: 0, maxWidth: '100%' }}><SearchField value={query} onChange={setQuery} placeholder={uiText("搜索档案号、名称、来源或位置")} /></span>
      <Dropdown label={uiText("形态")} value={form} onChange={setForm} options={[{ value: 'all', label: '全部形态' }, ...forms.map(value => ({ value, label: formatSampleFormLabel(value), preserveLabel: true }))]} />
      <Dropdown label={uiText("来源")} value={origin} onChange={setOrigin} options={[{ value: 'all', label: '全部来源' }, { value: 'version', label: '开发版本' }, { value: 'orderLine', label: '订单条目' }, { value: 'manual', label: '手工登记' }, {value:'developmentIncoming',label:'开发来样'}]} />
    </Toolbar>
    <ListDetail freezeLayout={!!dialog} drawerOpen={drawer && !!selected} onDrawerClose={() => setDrawer(false)} drawerTitle={selected ? maskSampleText(selected.name) : '样品详情'} preserveDrawerTitle={!!selected} drawerSub={selected&&selected.samples.length>1?ui`${selected.samples.length}份样品`:selected?.primary.code} preserveDrawerSub={!!selected}
      list={<Card data-samples-list=""><DataTable ariaLabel={uiText("样品台账")} loading={loading} rows={visible} rowKey={row => row.id} sort={sort} onSortChange={next => { setSort(next); setPage(1); }} sortRowsExternally selectedKey={selected?.id} density="comfy" onRowClick={pick}
        columns={shelf === 'fabric' ? fabricColumns : pieceColumns}
        empty={shelfRows.length ? <EmptyState icon={SearchX} title={uiText("没有符合条件的样品")} description={uiText("换个关键词或清除筛选。")} action={<TextLink onClick={() => { setQuery(''); setForm('all'); setOrigin('all'); setStatusFilter('all'); }}>{uiText("清除筛选")}</TextLink>} />
          : <EmptyState icon={shelf === 'garment' ? Shirt : Layers} title={uiText(hasShipmentContext ? '本票还没有船样' : '还没有样品档案')}  action={canCreate && !invalidShipment ? <Button icon={Plus} disabled={locked} onClick={() => openEditor('can', buildCreateSpec(workspace?.revision))}>{uiText("新建样品")}</Button> : undefined} />}
        footer={pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined} /></Card>}
      detail={detail} />
    </>}
    <ModuleEditorDialog spec={dialog} onClose={closeDialog} />
  </MistPage>;
}

function SampleDetail({ row, state, sampleIndex, factsBySampleId, rowStatusById, can, canRoom, isSampleWritable, locked, commercialSources, onMove, onBasis, onEdit, onDelete, onQc, onAttach }: {
  row: LedgerRow; state: MistState; sampleIndex: SampleIndex; factsBySampleId: Map<string, SampleFacts>; rowStatusById: Map<string, RowStatus>; can: boolean; canRoom: boolean; isSampleWritable: (sample: FulfillmentSample) => boolean; locked: boolean;
  commercialSources?:Record<string,CommercialSampleLoanSources>;
  onMove: (sample: FulfillmentSample, kind: MoveKind) => void; onBasis:(sample:FulfillmentSample)=>void; onEdit: (sample: FulfillmentSample) => void; onDelete: (sample: FulfillmentSample) => void; onQc: (sample: FulfillmentSample) => void; onAttach: (sample: FulfillmentSample, ids: string[]) => Promise<unknown>;
}) {
  const locale = useInterfaceLanguage();
  const { go } = useNav(), session = useMistSession();
  const canOpenView = (view: AppView) => session.canAccessView ? session.canAccessView(view) : true;
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const canReadCustomers = session.hasPermission('relations:read');
  const hiddenCounterpartyNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskCounterparty = (raw?: string) => (raw ? replaceHiddenCounterpartyNames(raw, hiddenCounterpartyNames) : '');
  const maskDetailLocation = (raw?: string | null, sample?: FulfillmentSample) => {
    if (!raw) return '';
    if (SAMPLE_LOCATION_SENTINELS.has(raw.trim())) return raw;
    const rawFactory = sample?.source.kind === 'orderLine'
      ? sampleIndex.productionById.get(sample.source.productionId || '')?.factory
      : sample?.source.kind === 'version'
        ? sampleIndex.versionById.get(sample.source.versionId)?.factory
        : undefined;
    const masked = maskSupplierLocation(raw, state, canReadSuppliers, {
      factory: rawFactory,
    });
    return masked === uiText('已隐藏') ? masked : maskCounterparty(masked);
  };
  const canProduction = canOpenView(AppView.ProductionBoard), canProcurement = canOpenView(AppView.Procurement), canShipments = canOpenView(AppView.Shipments), canQcView = canOpenView(AppView.QcWorkbench), canDevelopment = canOpenView(AppView.Development);
  const primary = row.primary, status = rowStatusById.get(row.id) ?? rowStatusFromFacts(row, factsBySampleId);
  const shipment = primary.shipmentId ? sampleIndex.shipmentById.get(primary.shipmentId) : undefined;
  const sourceProductionId = primary.source.kind === 'orderLine' ? primary.source.productionId : undefined;
  const prod = sourceProductionId ? sampleIndex.productionById.get(sourceProductionId) : undefined;
  const po = prod?.sourcePurchaseId ? sampleIndex.purchaseById.get(prod.sourcePurchaseId) : undefined;
  const events = React.useMemo(
    () => row.samples.flatMap(sample => (factsBySampleId.get(sample.id) ?? EMPTY_FACTS).movements.map(movement => ({ movement, sample })))
      .sort((a, b) => (incomingMovementDay(b.sample,b.movement)||b.movement.at).localeCompare(incomingMovementDay(a.sample,a.movement)||a.movement.at)||b.movement.at.localeCompare(a.movement.at)),
    [row.samples, factsBySampleId],
  );
  const moveBlocker = (sample: FulfillmentSample, kind: MoveKind): string | false => {
    const custody=shippingSampleMovementBlocker(state,sample,kind);if(custody)return custody;
    if(sample.source.kind==='developmentIncoming'&&kind!=='move'&&kind!=='scrap')return '请从开发案办理寄厂与原样退回';
    if(kind==='lend'&&sample.shippingQuantityBasis?.kind==='included'){const caps=commercialSources?.[sample.id];if(caps?.status!=='available')return caps?caps.reason:'商业借样来源未读取，请刷新后重试';}
    const facts = factsBySampleId.get(sample.id) ?? EMPTY_FACTS;
    if (kind === 'return') return facts.openLoans.length ? false : '没有未归还的借出';
    if (kind === 'scrap' && (sampleIndex.qcTasksBySampleId.get(sample.id) ?? EMPTY_QC_TASKS).some(t => ['pending', 'working'].includes(t.state)))
      return '该样品尚有未完成的 QC 任务，请先取消 QC 任务后再报废';
    return sample.available > 0 ? false : '当前没有可用数量';
  };
  const why = (sample: FulfillmentSample, kind: MoveKind): string | false => {
    if (!can || !isSampleWritable(sample)) return '没有样品写权限';
    if (!canRoom) return '需要样品间权限';
    return moveBlocker(sample, kind);
  };
  return <DetailBody data-sample-detail={row.id} heading={<div>
      <span className="mist-mono mist-muted">{row.samples.map(sample => sample.code).join(' · ')}</span>
      <div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{maskCounterparty(row.name)}</div>
    </div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill>{formatSampleCategoryLabel(primary.category)}</Pill><Pill tone={status.tone}>{uiText(status.label)}</Pill>{primary.role && <Pill tone="accent">{uiText(fulfillmentSampleRoleLabel(primary.role))}</Pill>}</div>
    <Facts items={[
      { label: '来源', value: <SourceLink source={primary.source.kind === 'manual' ? { ...primary.source, description: maskCounterparty(primary.source.description) } : primary.source} sampleId={primary.id} /> },
      ...(prod ? [{ label: '生产单', value: (() => { const factorySuffix = prod.factory ? ` · ${canReadSuppliers && prod.factory !== '已隐藏' ? prod.factory : uiText('已隐藏')}` : ''; return canProduction ? <TextLink preserveLabel onClick={() => go('production-board', undefined, { productionId: prod.id, orderLineId: prod.lineId })}><Mono>{prod.code}</Mono>{factorySuffix}</TextLink> : <span><Mono>{prod.code}</Mono>{factorySuffix}</span>; })() }] : []),
      ...(po ? [{ label: '对应采购', value: canProcurement ? <TextLink onClick={() => go('procurement', po.id, { detail: 'full' })}><Mono>{po.code}</Mono></TextLink> : <Mono>{po.code}</Mono> }] : []),
      ...(primary.source.kind==='developmentIncoming'&&primary.incoming?[{label:'实际收样日',value:primary.incoming.receivedAt}]:[]),
      { label: row.shelf === 'fabric' ? '样品数' : '规格', value: row.shelf === 'fabric' ? `${row.samples.length}` : [primary.size, primary.color].filter(Boolean).join(' · ') || uiText('未记录') },
      ...(shipment ? [{ label: '出运批次', value: canShipments ? <TextLink onClick={()=>go('shipments',shipment.id,{detail:'full'})}><Mono>{shipment.code}</Mono></TextLink> : <Mono>{shipment.code}</Mono> }] : []),
      ...(row.samples.length===1?[{ label: '登记', value: shortWhen(primary.createdAt) }]:[]),
    ]} />
    <DevelopmentReferenceBacklinks state={state} sampleIds={row.samples.map(sample=>sample.id)}/>
    <DetailBlock title={uiText(row.shelf === 'fabric' ? '形态与余额' : '数量与位置')}>
      {row.samples.map(sample => { const facts = factsBySampleId.get(sample.id) ?? EMPTY_FACTS; const sampleQcTasks = sampleIndex.qcTasksBySampleId.get(sample.id) ?? EMPTY_QC_TASKS; const unit = uiUnit(sample.unit); const sampleWritable = isSampleWritable(sample); const sampleCan = can && sampleWritable; const sampleCanRoom = canRoom && sampleWritable; return <div key={sample.id} className="mist-col" data-sample-form={sample.id} role="group" aria-label={sample.code}>
        {row.samples.length>1&&<div className="mist-row"><span className="mist-mono">{sample.code}</span><span className="mist-spacer"/><small className="mist-muted">{shortWhen(sample.createdAt)}</small></div>}
        <div className="mist-row"><b>{[formatSampleFormLabel(sample.form), sample.color, sample.size].filter(Boolean).join(' · ')}</b><span className="mist-spacer" /><span className="mist-num">{`${sample.available} / ${sample.quantity}${unit ? ` ${unit}` : ''}`}</span></div>
        <span className="mist-note">{uiText("可用 ")}{sample.available}{unit ? ` ${unit}` : ''}{uiText(" · 借出未还 ")}{facts.lent}{unit ? ` ${unit}` : ''} · {sample.available > 0 ? (fulfillmentPositions(sample).length > 1 ? uiText('多个位置') : formatSamplePositionLabel(maskDetailLocation(sample.location, sample))) : uiText('无在库位置')}</span>
        {facts.overdue.map(loan => <span key={loan.id} className="mist-note"><Icon icon={Undo2} size="xs" />{maskCounterparty(loan.person)}{uiText(" 应于 ")}{loan.expectedReturn}{uiText(" 归还，已逾期")}</span>)}
        <ManualSampleLinksView state={state} sample={sample}/>
        <PositionSummary row={sample} formatLocation={loc => formatSamplePositionLabel(maskDetailLocation(loc, sample))} />
        {sample.role==='shipping'&&<div className="mist-col" data-sample-quantity-basis={sample.id}>
          <div className="mist-row"><span>{uiText('数量口径')}</span><Pill tone={sample.shippingQuantityBasis?'neutral':'warn'}>{uiText(sample.shippingQuantityBasis?.consumption?'已随货出运':sample.shippingQuantityBasis?.kind==='included'?'大货内随本批出运':sample.shippingQuantityBasis?.kind==='independent'?'独立实物（不占本批大货）':'未确认')}</Pill><span className="mist-spacer"/>{sampleCan&&!sample.shippingQuantityBasis?.consumption&&<Button variant="quiet" disabled={locked} onClick={()=>onBasis(sample)}>{uiText(sample.shippingQuantityBasis?'更正口径':'确认数量口径')}</Button>}</div>
          {sample.shippingQuantityBasis&&<Timeline events={[...(sample.shippingQuantityBasisHistory||[]),sample.shippingQuantityBasis].map(b=>({who:b.actor,when:businessWhen(b.at),text:<>{uiText(b.kind==='included'?'大货内随本批出运':'独立实物（不占本批大货）')} · {b.independentSource?maskCounterparty(b.independentSource)+' · ':''}{maskCounterparty(b.evidence)}{b.consumption&&<> · {uiText(b.consumption.retrospective?'补记随货':'随货出运')} · {shipment?.code}</>}</>}))}/>}
        </div>}
        {sampleCan && (() => {
          const scrapBlocker = moveBlocker(sample, 'scrap');
          const scrapReason = why(sample, 'scrap');
          const scrapBlockedByQc = sample.available > 0 && sampleQcTasks.some(t => ['pending', 'working'].includes(t.state));
          return <ActionBar busy={locked} groupReasons={!sampleCanRoom} actions={[
            { label: locale === 'en-US' ? uiText('借出样品') : '借出', icon: ArrowLeftRight, onClick: () => onMove(sample, 'lend'), reason: why(sample,'lend'), hidden: !sampleCan||sample.available<=0||sample.source.kind==='developmentIncoming'||!!shippingSampleMovementBlocker(state,sample,'lend') },
            { label: locale === 'en-US' ? uiText('寄出样品') : '寄出', icon: Send, onClick: () => onMove(sample, 'send'), reason: why(sample, 'send'), hidden: !!moveBlocker(sample, 'send') },
            { label: locale === 'en-US' ? uiText('归还样品') : '归还', icon: Undo2, onClick: () => onMove(sample, 'return'), reason: why(sample, 'return'), hidden: !!moveBlocker(sample, 'return') },
            { label: locale === 'en-US' ? uiText('移位样品') : '移位', onClick: () => onMove(sample, 'move'), reason: why(sample, 'move'), hidden: !!moveBlocker(sample, 'move') },
            { label: '退还工厂', onClick: () => onMove(sample, 'returnFactory'), reason: why(sample, 'returnFactory'), hidden: !!moveBlocker(sample, 'returnFactory') },
            { label: '报废', danger: true, onClick: () => onMove(sample, 'scrap'), reason: scrapReason, hidden: !scrapBlockedByQc && !!scrapBlocker, hoverOnly: true },
            { label: '删除', danger: true, onClick: () => onDelete(sample), reason: !sampleCanRoom ? '需要样品间权限' : sampleDeleteBlocker(state, sample) || false, hoverOnly: true },
          ]} />;
        })()}
        {(() => {
          const showQc = (sample.source.kind === 'version'||sample.source.kind==='orderLine') && ((sampleQcTasks.length > 0 && canQcView) || (sampleWritable && session.hasPermission(sample.source.kind==='version'?'products:write':'orders:write')));
          const showEdit = row.samples.length>1&&sampleCan;
          return (showQc || showEdit) ? <div className="mist-row" style={{ flexWrap: 'wrap' }}>
            {showQc && <Button disabled={locked && !sampleQcTasks.length} onClick={() => onQc(sample)}>{uiText("查看 / 发起本样品QC")}</Button>}
            {showEdit && <Button icon={Pencil} disabled={locked} onClick={()=>onEdit(sample)}>{uiText('编辑资料')}</Button>}
          </div> : null;
        })()}
        {row.samples.length>1&&sample.note&&<p className="mist-sub">{maskCounterparty(sample.note)}</p>}
      </div>; })}
    </DetailBlock>
    {row.samples.length===1&&<div className="mist-row mist-module-actions">
      {can && isSampleWritable(primary) && <Button icon={Pencil} disabled={locked} onClick={() => onEdit(primary)}>{uiText("编辑资料")}</Button>}
    </div>}
    {row.samples.length===1&&primary.note && <p className="mist-sub">{maskCounterparty(primary.note)}</p>}
    <DetailBlock title={uiText("实物照片与附件")}>
      {row.samples.map(sample=><div key={sample.id} className="mist-col" data-sample-files={sample.id} role="group" aria-label={sample.code+' · '+uiText('附件')}>{row.samples.length>1&&<span className="mist-mono">{sample.code}</span>}<RecordFiles ids={sample.fileIds} onAttach={can&&isSampleWritable(sample)?ids=>onAttach(sample,ids):undefined}/></div>)}
    </DetailBlock>
    <DetailBlock title={uiText("流转记录")}>
      {events.length ? <Timeline events={events.map(({ movement, sample }) => { const unit = uiUnit(sample.unit); const moveLabel = Object.hasOwn(MOVE_LABEL, movement.kind) ? MOVE_LABEL[movement.kind] : movement.kind; const sendPurposeLabel = movement.sendPurpose && Object.hasOwn(SAMPLE_SEND_PURPOSES, movement.sendPurpose) ? SAMPLE_SEND_PURPOSES[movement.sendPurpose] : movement.sendPurpose; const isSupMove = movement.kind === 'returnFactory' || String(movement.kind) === 'incomingTransfer'; const isCustMove = movement.kind === 'send'; const displayPerson = !movement.person ? '' : isSupMove ? (canReadSuppliers ? movement.person : uiText('已隐藏')) : isCustMove ? (canReadCustomers ? movement.person : uiText('已隐藏')) : maskCounterparty(movement.person); const displayDest = !movement.destination ? '' : isSupMove ? (canReadSuppliers ? movement.destination : uiText('已隐藏')) : isCustMove ? (canReadCustomers ? movement.destination : uiText('已隐藏')) : maskCounterparty(movement.destination); const displayLoc = movement.location ? formatSamplePositionLabel(maskDetailLocation(movement.location, sample)) : ''; const displayNote = movement.note ? maskCounterparty(movement.note) : ''; const line = `${movement.shipmentLink ? uiText(movement.shipmentLink.retrospective ? '补记随货' : '随货出运') + ' · ' + movement.shipmentLink.shipmentCode : uiText(moveLabel)}${row.samples.length > 1 ? ' · ' + formatSampleFormLabel(sample.form) : ''}${movement.quantity ? ` ${movement.quantity}${unit ? `${locale === 'en-US' ? ' ' : ''}${unit}` : ''}` : ''}${sendPurposeLabel && !movement.shipmentLink ? ' · ' + uiText(sendPurposeLabel) : ''}${movement.shipmentLink ? ' · ATD ' + businessWhen(movement.shipmentLink.departureAt) : ''}${displayPerson ? ' · ' + displayPerson : ''}${displayLoc ? ' · ' + displayLoc : ''}${displayDest ? ' · ' + displayDest : ''}${movement.carrier || movement.trackingNo ? ` · ${[movement.carrier, movement.trackingNo].filter(Boolean).join(' ')}` : ''}${movement.fee ? ` · ${ui`寄样费 ${movement.fee.amount} ${movement.fee.currency}`}` : ''}${movement.expectedReturn ? ` ${ui`· 预计 ${movement.expectedReturn} 归还`}` : ''}${displayNote ? ' · ' + displayNote : ''}${incomingMovementDay(sample, movement) ? ' · ' + uiText('登记') + ' ' + businessWhen(movement.at) : ''}`, link = movement.development; return ({ who: movement.actor, when: incomingMovementDay(sample, movement) || businessWhen(movement.at), text: link && canDevelopment ? <>{line} <TextLink onClick={() => go('development/detail', link.devId, { versionId: link.versionId })}>{uiText("查看开发案 ")}{sampleIndex.devById.get(link.devId)?.code || ''}</TextLink></> : line }); })} />
        : <span className="mist-note">{uiText("还没有流转记录")}</span>}
    </DetailBlock>
  </DetailBody>;
}
