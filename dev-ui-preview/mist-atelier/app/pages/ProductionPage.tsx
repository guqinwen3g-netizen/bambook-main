import { addToMap } from '../../../../server/src/shared/numericMap';
import { View } from '../../../../types';
import { productionQuantityBasis } from '../../../../server/src/shared/mistProductionQuantity';
import { productionName } from './businessNames';
import { RecordDisclosure, businessWhen, useTablePagination } from './modules/pageKit';
import { DraftFiles, Events, RecordFiles, choiceField, choices, field, number, text } from './modules/fulfillmentKit';
import { ProductionIntakeEditor } from './ProductionIntakeEditor';
import { observedProductionStages, productionProgressText } from '../../../../server/src/shared/mistProductionIntake';
import { interfaceLocale, isEnglishCatalogueLoaded, uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import {businessDate,businessNow,businessToday,safeBusinessDate} from '../runtime/businessClock';
/** T8 生产看板：沿用原 Mist 卡片和布局，拖动保存到公司共享数据。 */
import React from 'react';
import { ArrowRight, BadgeCheck, CalendarClock, CalendarRange, Factory, Layers, Package, Ship } from 'lucide-react';
import { Banner, Button, Card, CardHeader, Checklist, DataTable, Dialog, Drawer, Dropdown, EmptyState, Facts, Field, FormGrid, Kanban, KeyValue, Meter, MistPage, Mono, ObjectCell, PageHeader, Pagination, Pill, SearchField, Segmented, Select, SummaryBar, Tabs, TextArea, TextInput, Thumb, Toolbar, useToast, type Tone } from '../../../../components/mist';
import type { MistOrderLine, MistProduction, MistQc, MistState } from '../../../../server/src/shared/mistWorkspace';
import { platformBusinessDate } from '../../../../server/src/shared/mistPlatform';
import { stableJson } from '../../../../server/src/shared/stableJson';
import { sampleUnitAllowsDecimal } from '../../../../server/src/shared/mistDevelopmentDomain';
import { IMG, PROD_COLUMNS } from '../data';
import { useNav } from '../nav';
import { useMistWorkspace } from '../runtime/workspace';
import { useMistSession } from '../runtime/auth';
import { canOpenMistView } from '../routeAccess';
import { preferredDomain, rememberPreferredDomain } from '../runtime/domainPreference';
import { ModuleEditorPage, ModuleEditorDialog, type ModuleEditorSpec } from './modules/ModuleWorkbench';
import { maxValidRevision, useRevisionLock } from './modules/useRevisionLock';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { PRODUCTION_HOLD_CATEGORIES, fulfillmentProductionColumn, fulfillmentProductionQcPassed, productionCompletionReversalBlocker, type FulfillmentQcTask, type FulfillmentSampleRole, type FulfillmentSizeQuantity } from '../../../../server/src/shared/mistFulfillment';
import { isDomesticOrder } from '../../../../server/src/shared/mistDomesticTrade';
import { isLineDepartedComplete, lineShipping } from './orderLineTrack';
import { mistDate } from './OrderListPage';
import { productionReleaseGate, productionRiskText, type GateSampleMeta } from './productionGate';
import { productionSampleRequirements } from '../../../../server/src/shared/mistProductionSamples';
import { workspaceMembers } from '../runtime/members';
import { ProductionSampleNotes } from './ProductionSampleNotes';
import { isCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import { collectHiddenTextTokens, maskQcLocation, maskSupplierLocation, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';
import { breakdownSizeTotals, type OrderLineBreakdown } from '../../../../server/src/shared/mistOrderBreakdown';
import { useDevice } from '../runtime/devicePreferences';
import { usePageFailure } from '../runtime/errorPresentation';
import { COMMON_COLORS, FABRIC_SAMPLE_FORMS, GARMENT_SAMPLE_FORMS, GARMENT_SINGLE_SIZES } from '../runtime/tradeOptions';
import { isOrderWritableInScope } from './modules/PricingPage';

export function parseProductionSizes(value:string):FulfillmentSizeQuantity[] { if(!value.trim())return []; return value.split(/\n+/).map(line=>{ const match=line.trim().match(/^(.+?)[:：]\s*(\d+(?:\.\d{1,4})?)$/);if(!match)throw new Error('尺码数量请逐行填写，例如 M:10');return {size:match[1].trim(),quantity:Number(match[2])}; }); }
export type ProductionRange = 'week' | 'month' | 'all';
type ProductionDomainFilter = 'garment' | 'fabric';
const PAGE_SIZE = 20;
function shanghaiDayStart(isoDay: string): Date {
  return new Date(`${isoDay}T00:00:00+08:00`);
}
function shiftIsoDay(isoDay: string, deltaDays: number): string {
  const [year, month, day] = isoDay.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + deltaDays)).toISOString().slice(0, 10);
}
export function productionWindow(range: ProductionRange, now = businessNow(), items: Pick<MistProduction,'startDate'|'due'>[] = []): {start:Date;end:Date} {
  if (range === 'all') {
    const dates = items.flatMap(item => [item.startDate ? mistDate(item.startDate) : null, mistDate(item.due)]).filter((date):date is Date=>!!date);
    if (dates.length) {
      const earliestMs = dates.reduce((earliest, date) => Math.min(earliest, date.getTime()), Infinity);
      const latestMs = dates.reduce((latest, date) => Math.max(latest, date.getTime()), -Infinity);
      const startDay = businessDate(new Date(earliestMs));
      const endDay = shiftIsoDay(businessDate(new Date(latestMs)), 1);
      return { start: shanghaiDayStart(startDay), end: shanghaiDayStart(endDay) };
    }
    return productionWindow('month', now);
  }
  const todayDay = businessDate(now);
  const [year, month, dayOfMonth] = todayDay.split('-').map(Number);
  if (range === 'month') {
    const startDay = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
    const endDay = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
    return { start: shanghaiDayStart(startDay), end: shanghaiDayStart(endDay) };
  }
  const utcDay = new Date(Date.UTC(year, month - 1, dayOfMonth));
  const mondayOffset = (utcDay.getUTCDay() + 6) % 7;
  const startDay = shiftIsoDay(todayDay, -mondayOffset);
  const endDay = shiftIsoDay(startDay, 7);
  return { start: shanghaiDayStart(startDay), end: shanghaiDayStart(endDay) };
}
type ProductionFact = NonNullable<MistState['fulfillment']['productionFacts']>[number];
function isProductionInWindow(item: MistProduction, fact: ProductionFact | undefined, window: { start: Date; end: Date }): boolean {
  if (item.closed) return false;
  const intake = fact?.intakes?.at(-1), observed = fact?.observations?.at(-1);
  const releaseDay = fact?.release && Number.isFinite(Date.parse(fact.release.at)) ? platformBusinessDate(fact.release.at) : undefined;
  const firstKnownDay = observed?.startedOn || intake?.snapshot.startedOn || intake?.snapshot.asOf || item.startDate || releaseDay;
  const start = firstKnownDay ? mistDate(firstKnownDay) : null;
  // Only a resolved completed lane ends an active branch; an overdue plan or pending QC stays in hand.
  const completed = item.col === 'done' && fact?.completion ? mistDate(fact.completion.date) : null;
  if (completed) return completed.getTime() >= window.start.getTime() && (start || completed).getTime() < window.end.getTime();
  if (start) return start.getTime() < window.end.getTime();
  if (item.pct > 0) return true;
  const due = mistDate(item.due);
  return !due || due.getTime() >= window.start.getTime() && due.getTime() < window.end.getTime();
}
export function productionGanttPosition(date: string, window: { start: Date; end: Date }): number {
  const span = window.end.getTime() - window.start.getTime();
  if (!Number.isFinite(span) || span <= 0) return 0;
  const raw = ((mistDate(date)?.getTime() ?? window.start.getTime()) - window.start.getTime()) / span * 100;
  return Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 0;
}
/** Range membership is a read projection; evidence dates must never be written into a missing actual start. */
export function productionInWindow(state: Pick<MistState,'fulfillment'>|null, item: MistProduction, window: {start:Date;end:Date}): boolean {
  if(item.closed)return false;
  const fact=state?.fulfillment.productionFacts?.find(row=>row.productionId===item.id);
  return isProductionInWindow(item, fact, window);
}
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
const revisionOptions = (revision: number | undefined): { expectedRevision: number } | undefined =>
  revision !== undefined ? { expectedRevision: revision } : undefined;

export function ProductionPage() {
  const density = useDevice('density');
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const { go, route } = useNav(), toast = useToast(), session = useMistSession();
  const [operation,setOperation]=React.useState<(ModuleEditorSpec&{requiredPerm?:'plan'|'release'})|null>(null);
  const [quickDialog,setQuickDialog]=React.useState<ModuleEditorSpec|null>(null);
  const [qcReviewTaskId,setQcReviewTaskId]=React.useState<string|null>(null);
  const [acceptSpec,setAcceptSpec]=React.useState<{productionId:string;expectedRevision:number|undefined}|null>(null);
  const [acceptBusy,setAcceptBusy]=React.useState(false);
  const [intakeMode,setIntakeMode]=React.useState<'initial'|'observe'|null>(null);
  const { state, workspace, loading, saving, pending, pendingCreate, error, run, refresh, getLiveRevision } = useMistWorkspace();
  const liveStateRef = React.useRef(state);
  liveStateRef.current = state;
  const workspaceLocked = saving || !!pending || !!pendingCreate;
  const [q, setQ] = React.useState(''), [orderId, setOrderId] = React.useState('all'), [domainChoice, setDomainChoice] = React.useState<ProductionDomainFilter | null>(null);
  const [range, setRange] = React.useState<ProductionRange>('all'), [gantt, setGantt] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string | null>(route.productionId ?? route.id ?? null);
  const [draftState, setDraftState] = React.useState<{ value: { pct: number | ''; risk: string; note: string; startDate: string; due: string }; initialSnapshot: string | null }>({ value: { pct: 0, risk: '', note: '', startDate: '', due: '' }, initialSnapshot: null });
  const draft = draftState.value;
  const draftInitialSnapshot = draftState.initialSnapshot;
  const updateDraft = (updater: (value: { pct: number | ''; risk: string; note: string; startDate: string; due: string }) => { pct: number | ''; risk: string; note: string; startDate: string; due: string }) =>
    setDraftState(prev => ({ ...prev, value: updater(prev.value) }));
  const [busy, setBusy] = React.useState(false), [failure, setFailure] = React.useState('');
  const busyRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  const opEpochRef = React.useRef(0);
  const drawerRevisionRef = React.useRef<number | undefined>(undefined);
  const draftDirtyRef = React.useRef(false);
  const selectedIdRef = React.useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  const pickedFromBoardRef = React.useRef<string | null>(null);
  const syncedProdRouteIdRef = React.useRef<string | null>(null);
  const openProduction = (id: string) => {
    const apply = () => {
      pickedFromBoardRef.current = id;
      syncedProdRouteIdRef.current = id;
      setSelectedId(id);
      go('production-board', id, undefined, { keepScroll: true });
    };
    if (selectedIdRef.current && selectedIdRef.current !== id && draftDirtyRef.current) {
      unsaved.guard(apply);
      return;
    }
    apply();
  };
  const closeProduction = () => {
    pickedFromBoardRef.current = null;
    setSelectedId(null);
    if (route.id || route.productionId || syncedProdRouteIdRef.current) {
      syncedProdRouteIdRef.current = null;
      go('production-board', undefined, undefined, { keepScroll: true, replace: true });
    }
  };
  const pendingDraftSyncRef = React.useRef<{ productionId: string; epoch: number; scope: string; targetRevision?: number } | null>(null);
  const runWithRevision = (command: Parameters<typeof run>[0], expectedRevision: number | undefined) => {
    const options = revisionOptions(expectedRevision);
    return options ? run(command, options) : run(command);
  };
  const runDrawerOperation = async (
    command: Parameters<typeof run>[0],
    expectedRevision: number | undefined,
    options?: {
      productionId?: string;
      syncDraft?: boolean;
      draftPatch?: (prev: { pct: number | ''; risk: string; note: string; startDate: string; due: string }) => { pct: number | ''; risk: string; note: string; startDate: string; due: string };
    },
  ) => {
    const opEpoch = opEpochRef.current;
    const opScope = scopeRef.current;
    const opProductionId = options?.productionId ?? selectedIdRef.current;
    const wasClean = !draftDirtyRef.current;
    const receipt = await runWithRevision(command, expectedRevision);
    const sameDrawer =
      mountedRef.current
      && opEpochRef.current === opEpoch
      && scopeRef.current === opScope
      && !!opProductionId
      && selectedIdRef.current === opProductionId;
    const matchesBaseline = expectedRevision !== undefined && drawerRevisionRef.current === expectedRevision;
    if (sameDrawer && matchesBaseline && wasClean && !draftDirtyRef.current) {
      const nextRevision = validRevision(receipt?.revision);
      if (options?.syncDraft) {
        if (nextRevision !== undefined && nextRevision > expectedRevision) {
          drawerRevisionRef.current = nextRevision;
        } else if (nextRevision === undefined) {
          drawerRevisionRef.current = undefined;
        }
        if (options.draftPatch) {
          setDraftState(curr => {
            if (curr.initialSnapshot === null || stableJson(curr.value) !== curr.initialSnapshot) return curr;
            const next = options.draftPatch!(curr.value);
            return { value: next, initialSnapshot: stableJson(next) };
          });
        }
        pendingDraftSyncRef.current = {
          productionId: opProductionId,
          epoch: opEpoch,
          scope: opScope,
          targetRevision: nextRevision !== undefined && nextRevision > expectedRevision ? nextRevision : undefined,
        };
      } else if (nextRevision === expectedRevision + 1) {
        // Non-syncDraft ops may only advance the drawer lock when no concurrent commit interleaved.
        drawerRevisionRef.current = nextRevision;
      }
    }
    return receipt;
  };
  const curSessionKey = session.sessionKey ?? '';
  const curWorkspaceId = workspace?.id ?? '';
  const curUserId = session.user?.id ?? '';
  const scopeKey = JSON.stringify([curSessionKey, curWorkspaceId, curUserId]);
  const scopeRef = React.useRef(scopeKey);
  const prevScopeRef = React.useRef({ sessionKey: curSessionKey, workspaceId: curWorkspaceId, userId: curUserId });
  scopeRef.current = scopeKey;
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      opEpochRef.current += 1;
    };
  }, []);
  // Board-level failures (outside the open drawer) go to the shell's bottom-right card; the drawer shows its own.
  usePageFailure('生产记录未保存', selectedId ? '' : failure);
  const prodIndex = React.useMemo(() => {
    const orderById = new Map<string, MistState['orders'][number]>();
    const garmentOrders: MistState['orders'] = [];
    const fabricOrders: MistState['orders'] = [];
    for (const order of state?.orders ?? []) {
      if (!orderById.has(order.id)) orderById.set(order.id, order);
      if (order.type === 'garment') garmentOrders.push(order);
      else if (order.type === 'fabric') fabricOrders.push(order);
    }
    const orderLineById = new Map<string, MistOrderLine>();
    const orderLineByOrderAndId = new Map<string, MistOrderLine>();
    for (const line of state?.orderLines ?? []) {
      if (!orderLineById.has(line.id)) orderLineById.set(line.id, line);
      const key = `${line.orderId}\0${line.id}`;
      if (!orderLineByOrderAndId.has(key)) orderLineByOrderAndId.set(key, line);
    }
    const factByProductionId = new Map<string, ProductionFact>();
    for (const row of state?.fulfillment?.productionFacts ?? []) {
      if (!factByProductionId.has(row.productionId)) factByProductionId.set(row.productionId, row);
    }
    const purchaseById = new Map<string, MistState['fulfillment']['purchases'][number]>();
    for (const purchase of state?.fulfillment?.purchases ?? []) {
      if (!purchaseById.has(purchase.id)) purchaseById.set(purchase.id, purchase);
    }
    const qcReportById = new Map<string, MistState['fulfillment']['qcReports'][number]>();
    for (const report of state?.fulfillment?.qcReports ?? []) {
      if (!qcReportById.has(report.id)) qcReportById.set(report.id, report);
    }
    const qcTaskById = new Map<string, FulfillmentQcTask>();
    const prodOrPatrolNokByProductionId = new Map<string, FulfillmentQcTask>();
    const prodOrPatrolBlockedByProductionId = new Map<string, FulfillmentQcTask>();
    const sampleNokByProductionId = new Map<string, FulfillmentQcTask>();
    const awaitingBusinessByProductionId = new Map<string, FulfillmentQcTask>();
    const conditionalQcByProductionId = new Map<string, FulfillmentQcTask>();
    const pendingProdQcByProductionId = new Map<string, FulfillmentQcTask>();
    for (const task of state?.fulfillment?.qcTasks ?? []) {
      if (!qcTaskById.has(task.id)) qcTaskById.set(task.id, task);
      if (task.source.kind !== 'orderLine' || !task.source.productionId) continue;
      const pid = task.source.productionId;
      const latestId = task.reportIds.at(-1);
      const latestResult = latestId !== undefined ? qcReportById.get(latestId)?.result : undefined;
      const isProdOrPatrol = task.kind === 'production' || task.kind === 'patrol';
      if (isProdOrPatrol && task.state === 'blocked' && !prodOrPatrolBlockedByProductionId.has(pid)) {
        prodOrPatrolBlockedByProductionId.set(pid, task);
      }
      if (isProdOrPatrol && task.state === 'awaiting_business' && !awaitingBusinessByProductionId.has(pid)) {
        awaitingBusinessByProductionId.set(pid, task);
      } else if (isProdOrPatrol && (task.state === 'blocked' || (latestResult === 'reject' && !task.businessContinued)) && !prodOrPatrolNokByProductionId.has(pid)) {
        prodOrPatrolNokByProductionId.set(pid, task);
      } else if (task.kind === 'sample' && (task.state === 'blocked' || (latestResult === 'reject' && !task.businessContinued)) && !sampleNokByProductionId.has(pid)) {
        sampleNokByProductionId.set(pid, task);
      }
      if (isProdOrPatrol && (latestResult === 'conditional' || task.state === 'awaiting_business') && !conditionalQcByProductionId.has(pid)) {
        conditionalQcByProductionId.set(pid, task);
      }
      if (task.kind === 'production' && task.state !== 'reported' && !pendingProdQcByProductionId.has(pid)) {
        pendingProdQcByProductionId.set(pid, task);
      }
    }
    const nokByProductionId = new Map<string, FulfillmentQcTask>(sampleNokByProductionId);
    for (const [pid, task] of prodOrPatrolNokByProductionId) nokByProductionId.set(pid, task);
    const items: MistProduction[] = [];
    const itemById = new Map<string, MistProduction>();
    const garmentItems: MistProduction[] = [];
    const fabricItems: MistProduction[] = [];
    for (const raw of state?.productions ?? []) {
      if (raw.closed) continue;
      const item = state ? { ...raw, col: fulfillmentProductionColumn(state, raw), name: productionName(state, raw) } : raw;
      items.push(item);
      if (!itemById.has(item.id)) itemById.set(item.id, item);
      const kind = orderById.get(item.orderId)?.type;
      if (kind === 'garment') garmentItems.push(item);
      else if (kind === 'fabric') fabricItems.push(item);
    }
    return {
      orderById, orderLineById, orderLineByOrderAndId, factByProductionId, purchaseById,
      qcReportById, qcTaskById, prodOrPatrolNokByProductionId, prodOrPatrolBlockedByProductionId, sampleNokByProductionId, nokByProductionId, awaitingBusinessByProductionId, conditionalQcByProductionId, pendingProdQcByProductionId,
      items, itemById, garmentItems, fabricItems, garmentOrders, fabricOrders,
    };
  }, [state]);
  const { items } = prodIndex;
  const selected = selectedId ? prodIndex.itemById.get(selectedId) : undefined;
  const fact = selectedId ? prodIndex.factByProductionId.get(selectedId) : undefined;
  const intake = selected ? fact?.intakes?.at(-1) : undefined;
  const observed = selected ? fact?.observations?.at(-1) : undefined;
  const intakeScopeChanged=!!intake&&!!selected&&(intake.scope.factory!==selected.factory||intake.scope.quantity!==selected.qty||intake.scope.orderId!==selected.orderId||intake.scope.lineId!==selected.lineId);
  React.useEffect(()=>{setQuickDialog(null);setQcReviewTaskId(null);setAcceptSpec(null);setOperation(null);setIntakeMode(null);},[selectedId]);
  const quantityBasis=React.useMemo(()=>state&&selected?productionQuantityBasis(state,selected.orderId):null,[state,selected]);
  const selectedOrder=selected?prodIndex.orderById.get(selected.orderId):undefined;
  const selectedOrderLine=selected?(prodIndex.orderLineByOrderAndId.get(`${selected.orderId}\0${selected.lineId}`) as (MistOrderLine&{due?:string;note?:string})|undefined):undefined;
  const selectedLineDue=typeof selectedOrderLine?.due==='string'?selectedOrderLine.due.trim():'';
  const selectedLineNote=typeof selectedOrderLine?.note==='string'?selectedOrderLine.note.trim():'';
  const showLineDue=!!selectedLineDue&&selectedLineDue!==(selectedOrder?.due||'');
  const selectedDomain=selectedOrder?.type;
  const finishedSupply=!!selected&&!!selected.sourcePurchaseId&&prodIndex.purchaseById.get(selected.sourcePurchaseId)?.kind==='finished';
  const releaseLabel=finishedSupply?'放行供货':selectedDomain==='fabric'?'放行量产':'放行开产';
  const sampleChecks = React.useMemo(()=>fact?.release?.sampleChecks ?? (state && selected ? productionSampleRequirements(state, selected, selectedDomain === 'fabric' ? 'pioneer' : 'pp').flatMap(row => row.evidence ? [row.evidence] : []) : []),[fact?.release?.sampleChecks,state,selected,selectedDomain]);
  const productionUnit=(item:MistProduction)=>prodIndex.orderLineByOrderAndId.get(`${item.orderId}\0${item.lineId}`)?.unit||'单位未记录';
  const canOpenView = (view: View) => session.canAccessView ? session.canAccessView(view) : true;
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const canReadCustomers = session.hasPermission('relations:read');
  const displayFactory = (raw?: string) => (canReadSuppliers ? (raw || '') : uiText('已隐藏'));
  const prodHiddenNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskProdText = React.useCallback(
    (raw?: string | null) => (raw && prodHiddenNames.length ? replaceHiddenCounterpartyNames(raw, prodHiddenNames) : (raw || '')),
    [prodHiddenNames],
  );
  const stripProdSearch = React.useCallback(
    (raw?: string | null) => stripHiddenCounterpartyNames(raw, prodHiddenNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [prodHiddenNames, canReadCustomers, canReadSuppliers],
  );
  const rawSelectedRisk = selected ? productionRiskText(selected) : '';
  const selectedRiskHasHidden = Boolean(
    rawSelectedRisk &&
    prodHiddenNames.length > 0 &&
    replaceHiddenCounterpartyNames(rawSelectedRisk, prodHiddenNames, '__HIDDEN__') !== rawSelectedRisk,
  );
  const readLiveProdRevision = () => {
    const g = validRevision(getLiveRevision?.());
    const p = validRevision(workspace?.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const isProdOrderWritable = React.useCallback(
    (oid?: string) => !state || !oid || isOrderWritableInScope(prodIndex.orderById.get(oid), state, workspace?.access, session.user?.id || ''),
    [state, prodIndex.orderById, workspace?.access, session.user?.id],
  );
  const selectedWritable = !selected || isProdOrderWritable(selected.orderId);
  const rawCanPlan=session.hasPermission('production:write'), rawCanRelease=session.hasPermission('orders:write'), rawCanSample=session.hasPermission('products:write');
  const canPlan=rawCanPlan && selectedWritable, canRelease=rawCanRelease && selectedWritable, canSample=rawCanSample && selectedWritable, canOrders=canOpenView(View.Orders), canShipments=session.hasPermission('shipments:read')&&canOpenView(View.Shipments), canSamples=canOpenView(View.Samples), canQc=canOpenView(View.QcWorkbench), canProcurement=session.hasPermission('procurement:read')&&canOpenView(View.Procurement);
  React.useEffect(() => {
    if (!operation || saving || pending || pendingCreate) return;
    const allowed = operation.requiredPerm === 'release' ? canRelease : operation.requiredPerm === 'plan' ? canPlan : (canPlan || canRelease);
    if (!allowed) setOperation(null);
  }, [operation, canPlan, canRelease, saving, pending, pendingCreate]);
  React.useEffect(() => {
    if (!canPlan && intakeMode && !saving && !pending && !pendingCreate) setIntakeMode(null);
  }, [canPlan, intakeMode, saving, pending, pendingCreate]);
  React.useEffect(() => {
    if (!canSample && quickDialog && !saving && !pending && !pendingCreate) setQuickDialog(null);
  }, [canSample, quickDialog, saving, pending, pendingCreate]);
  React.useEffect(() => {
    if (!canRelease && acceptSpec && !acceptBusy && !saving && !pending && !pendingCreate) setAcceptSpec(null);
  }, [canRelease, acceptSpec, acceptBusy, saving, pending, pendingCreate]);
  const selectedQcPassed=React.useMemo(()=>!!state&&!!selected&&!!fact?.completion&&fulfillmentProductionQcPassed(state,selected),[state,selected,fact?.completion]);
  const pendingProdQc=selected?prodIndex.pendingProdQcByProductionId.get(selected.id):undefined;
  const selectedDomestic=isDomesticOrder(selectedOrder);
  const selectedInternal=selectedOrder?.governance?.contract.kind==='internal';
  const openQuickSample=(meta:GateSampleMeta)=>{
    if(!state||!selected)return;
    const isFabric=selectedDomain==='fabric';
    const orderLine=state.orderLines.find(line=>line.id===selected.lineId&&line.orderId===selected.orderId) as (MistOrderLine&{breakdown?:{kind?:string;rows?:Array<{color?:string}>}})|undefined;
    const orderColors=[...new Set((orderLine?.breakdown?.rows||[]).map(row=>row.color?.trim()).filter((color):color is string=>!!color))];
    const colorPresets=[...orderColors.map(color=>({value:color,label:color})),...COMMON_COLORS.filter(item=>!orderColors.includes(item.value))];
    const defaultColor=meta.color||(orderColors.length===1?orderColors[0]:'');
    const branchSizes=(fact?.sizes||[]).map(row=>row.size).filter(Boolean);
    const sizePresets=[...branchSizes.map(size=>({value:size,label:size})),...GARMENT_SINGLE_SIZES.filter(item=>!branchSizes.includes(item.value))];
    const defaultSize=!isFabric?(branchSizes[0]||''):'';
    const canReadSuppliersForLoc = session.hasPermission('suppliers:read');
    const locationPresets=[...new Set([...state.fulfillment.samples.map(s=>{const l=s.location.trim();if(!l||l==='多个位置')return '';const masked=maskSupplierLocation(l,state,canReadSuppliersForLoc);if(!masked||masked===uiText('已隐藏')||masked==='已隐藏')return '';const cleaned=maskProdText(masked);return !cleaned||cleaned!==l||cleaned.includes(uiText('已隐藏'))||cleaned.includes('已隐藏')?'':cleaned;}).filter(Boolean),'样品间 A架','样品间 B架','面料样布架','展示厅'])].slice(0,8).map(v=>({value:v,label:v}));
    const roleLabelMap:Record<'pp'|'pioneer'|'head',string>={pp:'产前样',pioneer:'先锋样',head:'匹头样'};
    const initialRole: 'pp'|'pioneer'|'head'=isFabric?(meta.role==='head'?'head':'pioneer'):'pp';
    const initialForm=roleLabelMap[initialRole];
    const baseName=orderLine?.name||selected.name;
    const fabricColorRequired=isFabric&&orderLine?.breakdown?.kind==='fabric'&&orderColors.length>0;
    const fabricUnits=['米','码','公斤','张','卡','色位','份'];
    const expectedRevision=readLiveProdRevision();
    const opProductionId=selected.id;
    setQuickDialog({
      title:`快捷登记${roleLabelMap[initialRole]}`,
      submitLabel:'登记样品',
      fields:[
        ...(isFabric?[field('role','样品用途','select',true,[{value:'pioneer',label:'面料先锋样'},{value:'head',label:'面料匹头样'}])]:[]),
        field('name','名称'),
        choiceField('form','形态',isFabric?FABRIC_SAMPLE_FORMS:GARMENT_SAMPLE_FORMS),
        ...(isFabric?[field('quantity','数量 / 长度','number'),field('unit','单位','select',true,choices(fabricUnits))]:[{...field('size','尺码','preset',true,sizePresets)}]),
        {...field('color','颜色','preset',fabricColorRequired,colorPresets)},
        field('location','存放位置','preset',false,locationPresets),
        field('note','备注','textarea',false),
      ],
      initialValues:{
        role:initialRole,
        name:`${baseName} · ${initialForm}`,
        form:initialForm,
        quantity:1,
        unit:isFabric?'米':'件',
        size:defaultSize,
        color:defaultColor,
        location:'',
        note:'',
      },
      derive:(key,value)=>{
        if(key==='role'){
          const nextForm=roleLabelMap[String(value) as 'pp'|'pioneer'|'head'];
          if(nextForm)return {form:nextForm,name:`${baseName} · ${nextForm}`};
        }
        return {};
      },
      submit:async values=>{
        const unit=isFabric?text(values,'unit'):'件';
        const quantity=isFabric?number(values,'quantity'):1;
        if(!sampleUnitAllowsDecimal(unit)&&!Number.isInteger(quantity))throw new Error(`按${unit}计的样品须按整数登记`);
        const sampleRole:(FulfillmentSampleRole)=(isFabric?text(values,'role'):'pp') as FulfillmentSampleRole;
        await runDrawerOperation({
          type:'fulfillment.samples.create',
          payload:{
            name:text(values,'name'),
            category:isFabric?'面料':'成衣',
            form:text(values,'form'),
            unit,
            quantity,
            location:text(values,'location'),
            size:isFabric?'':text(values,'size'),
            color:text(values,'color'),
            note:text(values,'note'),
            fileIds:[],
            role:sampleRole,
            source:{kind:'orderLine',orderId:selected.orderId,lineId:selected.lineId,productionId:selected.id},
          },
        },expectedRevision,{productionId:opProductionId});
      },
    });
  };
  const qcReviewTask=qcReviewTaskId?prodIndex.qcTaskById.get(qcReviewTaskId):undefined;
  const sizesText=(sizes:FulfillmentSizeQuantity[])=>sizes.map(size=>`${size.size}:${size.quantity}`).join('\n');
  const openPlan=()=>{if(!selected)return;const expectedRevision=readLiveProdRevision(),opProductionId=selected.id;setOperation({requiredPerm:'release',title:'登记生产分支尺码',fields:[{key:'sizes',label:'实际生产尺码与计划数量',type:'sizes',required:true}],initialValues:{sizes:sizesText(fact?.sizes?.length?fact.sizes:breakdownSizeTotals((prodIndex.orderLineById.get(selected.lineId) as {breakdown?:OrderLineBreakdown}|undefined)?.breakdown))},submit:values=>runDrawerOperation({type:'fulfillment.production.plan',payload:{productionId:selected.id,sizes:parseProductionSizes(String(values.sizes||''))}},expectedRevision,{productionId:opProductionId})});};
  const openRelease=()=>{if(!selected)return;const expectedRevision=readLiveProdRevision(),opProductionId=selected.id;setOperation({requiredPerm:'release',title:releaseLabel,fields:[{key:'note',label:'放行依据',type:'textarea',required:true}],initialValues:{note:''},submit:values=>runDrawerOperation({type:'fulfillment.production.release',payload:{productionId:selected.id,note:String(values.note||'')}},expectedRevision,{productionId:opProductionId,syncDraft:true})});};
  const fmtUnitQty=(qty:number|string,unit?:string|null)=>{const u=uiUnit(unit);return u?`${qty} ${u}`:`${qty}`;};
  const openComplete=()=>{if(!selected)return;const expectedRevision=readLiveProdRevision(),opProductionId=selected.id;const completeUnit=uiUnit(productionUnit(selected));const qtyLabel=completeUnit?(interfaceLocale()==='en-US'?`${uiText('最终实际完工数量')} (${completeUnit})`:`${uiText('最终实际完工数量')}（${completeUnit}）`):uiText('最终实际完工数量');setOperation({requiredPerm:'release',title:'登记最终实际完工',fields:[{key:'quantity',label:qtyLabel,type:'number',required:true,min:selectedDomain==='garment'?1:0.0001,step:selectedDomain==='garment'?'1':'0.0001'},...(quantityBasis?.scope==='size'?[{key:'sizes',label:'各实际尺码数量',type:'sizes' as const,required:true,syncQuantityKey:'quantity'}]:[]),{key:'date',label:'实际完工日',type:'date',required:true},{key:'evidence',label:'最终点数及完工依据',type:'textarea',required:true}],initialValues:{quantity:'',sizes:'',date:businessToday(),evidence:''},submit:values=>{const liveState=liveStateRef.current;const liveItem=liveState?.productions.find(p=>p.id===selected.id);const liveFact=liveState?.fulfillment?.productionFacts?.find(f=>f.productionId===selected.id);const liveOrder=liveItem?liveState?.orders.find(o=>o.id===liveItem.orderId):undefined;if(!liveItem||liveItem.closed||(liveOrder&&['cancelled','void'].includes(liveOrder.governance?.status||'')))throw new Error('该生产分支已关闭或来源订单已取消，不能登记完工');if(liveFact?.completion)throw new Error('该生产分支已登记完工，请刷新核对');if(liveFact?.hold)throw new Error('该生产分支已异常暂停，不能登记完工');const quantity=Number(values.quantity);if(!Number.isFinite(quantity)||quantity<=0)throw new Error('完工数量须为正数');if(selectedDomain==='garment'&&!Number.isSafeInteger(quantity))throw new Error('成衣完工件数须为正整数');if(selectedDomain!=='garment'&&Math.abs(quantity*10000-Math.round(quantity*10000))>=0.00001)throw new Error('完工数量最多四位小数');const dateStr=String(values.date||'');if(!isCalendarDay(dateStr))throw new Error('实际完工日须为有效日期（YYYY-MM-DD）');if(dateStr>businessToday())throw new Error('实际完工日不能晚于今日');return runDrawerOperation({type:'fulfillment.production.complete',payload:{productionId:selected.id,quantity,sizeQuantities:parseProductionSizes(String(values.sizes||'')),date:dateStr,evidence:String(values.evidence||''),fileIds:[]}},expectedRevision,{productionId:opProductionId,syncDraft:true,draftPatch:prev=>({...prev,pct:100})});}});};
  const completionReversalBlocker=React.useMemo(()=>state&&selected&&fact?.completion?productionCompletionReversalBlocker(state,selected.id):null,[state,selected,fact?.completion]);
  const openReverseComplete=()=>{if(!selected||!fact?.completion)return;const expectedRevision=readLiveProdRevision(),opProductionId=selected.id;setOperation({requiredPerm:'release',title:'撤回误登记完工',description:ui`${selected.code} · 原完工数量 ${fact.completion.quantity} ${uiUnit(productionUnit(selected))}（${fact.completion.date}）。原记录保留在撤回留痕中。`.replace(/\s{2,}/g,' ').replace(/ （/g,'（'),fields:[{key:'reason',label:'撤回原因',type:'textarea',required:true}],initialValues:{reason:''},submitLabel:'确认撤回',submit:values=>runDrawerOperation({type:'fulfillment.production.complete.reverse',payload:{productionId:selected.id,reason:String(values.reason||'').trim()}},expectedRevision,{productionId:opProductionId,syncDraft:true})});};
  const openAccept=()=>{if(!selected)return;setAcceptSpec({productionId:selected.id,expectedRevision:readLiveProdRevision()});};
  const gateMembers=React.useMemo(()=>workspaceMembers(workspace,state,session.user),[workspace,state,session.user]);
  const gate=React.useMemo(()=>state&&selected?productionReleaseGate(state,selected,{actorId:session.user?.id,actorName:session.user?.displayName||'',members:gateMembers.map(member=>({...member,active:true}))},workspace?.scopedFabricAccess?.[selected.lineId]?.blocker,workspace?.scopedFabricAccess?.[selected.lineId]?.sampleRequirements?.[selected.id]):[],[state,selected,session.user?.id,session.user?.displayName,gateMembers,workspace?.scopedFabricAccess,locale,englishReady]);
  const gateBlocked=gate.find(item=>!item.ok);
  const prodOrPatrolNok=selected?prodIndex.prodOrPatrolNokByProductionId.get(selected.id):undefined;
  const prodOrPatrolBlocked=selected?prodIndex.prodOrPatrolBlockedByProductionId.get(selected.id):undefined;
  const awaitingBusiness=selected?prodIndex.awaitingBusinessByProductionId.get(selected.id):undefined;
  const nok=selected?(prodOrPatrolNok||(!awaitingBusiness?prodIndex.sampleNokByProductionId.get(selected.id):undefined)):undefined;
  const releasePrimary=!fact?.release&&canRelease&&!gateBlocked;
  const conditionalQc=selected?prodIndex.conditionalQcByProductionId.get(selected.id):undefined;
  // Mirror server/src/shared/mistFulfillment.ts requireProductionRelease: only production/patrol tasks in blocked or awaiting_business block completion.
  const completeBlocker=fact?.hold
    ? '生产已异常暂停'
    : awaitingBusiness
      ? '当前生产分支因质量问题暂停，须复验及业务恢复'
      : prodOrPatrolBlocked
        ? '当前生产分支因质量问题阻断，须复验及业务恢复'
        : !quantityBasis
          ? '请先核对并批准订单数量口径'
          : '';
  const openHold=()=>{if(!selected)return;const expectedRevision=readLiveProdRevision(),opProductionId=selected.id;setOperation({requiredPerm:'plan',title:'异常暂停生产',description:`${selected.code} · 暂停期间不能推进进度、登记完工、出运或加工收货；QC 仍可检查。`,fields:[{key:'category',label:'暂停类别',type:'select',required:true,options:Object.entries(PRODUCTION_HOLD_CATEGORIES).map(([value,label])=>({value,label}))},{key:'reason',label:'暂停原因',type:'textarea',required:true}],initialValues:{category:'quality',reason:''},submitLabel:'确认暂停',submit:values=>{const category=String(values.category) as keyof typeof PRODUCTION_HOLD_CATEGORIES,reason=String(values.reason||'').trim(),nextRisk=`异常暂停（${PRODUCTION_HOLD_CATEGORIES[category]}）：${reason}`;return runDrawerOperation({type:'fulfillment.production.hold',payload:{productionId:selected.id,category,reason}},expectedRevision,{productionId:opProductionId,syncDraft:true,draftPatch:prev=>({...prev,risk:nextRisk})});}});};
  const openResume=()=>{if(!selected)return;const expectedRevision=readLiveProdRevision(),opProductionId=selected.id;setOperation({requiredPerm:'plan',title:'恢复生产',description:fact?.hold?`暂停于 ${safeBusinessDate(fact.hold.at)} · ${PRODUCTION_HOLD_CATEGORIES[fact.hold.category]}：${maskProdText(fact.hold.reason)}`:undefined,fields:[{key:'note',label:'恢复依据',type:'textarea',required:true}],initialValues:{note:''},submitLabel:'恢复生产',submit:values=>runDrawerOperation({type:'fulfillment.production.resume',payload:{productionId:selected.id,note:String(values.note||'').trim()}},expectedRevision,{productionId:opProductionId,syncDraft:true,draftPatch:prev=>({...prev,risk:prev.risk.startsWith('异常暂停')?'':prev.risk})})});};
  const openDelay=()=>{if(!selected)return;const expectedRevision=readLiveProdRevision(),opProductionId=selected.id;const initDue=safeBusinessDate(selected.due)||selected.due;setOperation({requiredPerm:'release',title:'登记延期',description:`${selected.code} · 原交期 ${initDue}`,fields:[{key:'due',label:'新交期',type:'date',required:true},{key:'reason',label:'延期原因',type:'textarea',required:true},{key:'informed',label:'是否已告知客户',type:'select',required:true,options:[{value:'yes',label:'已告知客户'},{value:'no',label:'尚未告知客户'}]}],initialValues:{due:'',reason:'',informed:'no'},submitLabel:'保存延期',submit:values=>{const liveItem=liveStateRef.current?.productions.find(p=>p.id===selected.id);if(!liveItem||liveItem.closed||liveItem.col==='done')throw new Error('该生产单已关闭或完工，不能登记延期');const liveDue=safeBusinessDate(liveItem.due)||liveItem.due;const due=String(values.due||''),reason=String(values.reason||'').trim();if(!due||!reason)throw new Error('请填写新交期与延期原因');if(!isCalendarDay(due))throw new Error('新交期须为有效日期（YYYY-MM-DD）');if(due<=liveDue)throw new Error('新交期须晚于原交期 '+liveDue);const nextRisk=`延期 ${liveDue} → ${due}：${reason}（${values.informed==='yes'?'已告知客户':'尚未告知客户'}）`;return runDrawerOperation({type:'production.update',payload:{id:selected.id,pct:liveItem.pct,due,risk:nextRisk}},expectedRevision,{productionId:opProductionId,syncDraft:true,draftPatch:prev=>({...prev,due,risk:nextRisk})});}});};
  const garmentCount=prodIndex.garmentItems.length, fabricCount=prodIndex.fabricItems.length;
  const routedId=route.productionId??route.id;
  const routedItem=routedId?prodIndex.itemById.get(routedId):undefined;
  const routedDomain=routedItem?prodIndex.orderById.get(routedItem.orderId)?.type:undefined;
  const domain:ProductionDomainFilter=domainChoice||routedDomain||preferredDomain({userId:session.user?.id,workspaceId:workspace?.id,state})||(garmentCount>0||fabricCount===0?'garment':'fabric');
  const changeDomain=(value:ProductionDomainFilter)=>{setDomainChoice(value);rememberPreferredDomain(value,{userId:session.user?.id,workspaceId:workspace?.id});setOrderId('all');};
  const { domainItems, units, unreleased, nokCount, activeCount, domainRiskCount, domainOrderOptions } = React.useMemo(() => {
    const domainItems = domain === 'fabric' ? prodIndex.fabricItems : prodIndex.garmentItems;
    const units = new Map<string, number>();
    let unreleased = 0, nokCount = 0, activeCount = 0, domainRiskCount = 0;
    for (const item of domainItems) {
      if (item.col !== 'done') {
        activeCount++;
        const u = prodIndex.orderLineByOrderAndId.get(`${item.orderId}\0${item.lineId}`)?.unit || '单位未记录';
        addToMap(units, u, item.qty);
      }
      if (!prodIndex.factByProductionId.get(item.id)?.release) unreleased++;
      if (prodIndex.nokByProductionId.has(item.id)) nokCount++;
      if (productionRiskText(item)) domainRiskCount++;
    }
    const domainOrders = domain === 'fabric' ? prodIndex.fabricOrders : prodIndex.garmentOrders;
    const domainOrderOptions = [{ value: 'all', label: '全部' }, ...domainOrders.map(order => ({ value: order.id, label: order.code, preserveLabel: true }))];
    return { domainItems, units, unreleased, nokCount, activeCount, domainRiskCount, domainOrderOptions };
  }, [prodIndex, domain]);
  const mainPageMounted = Boolean(state) && !intakeMode && !(operation && operation.fields.length > 3);
  const draftDirty = Boolean(mainPageMounted && selected && canRelease && !pending && !pendingCreate && draftInitialSnapshot !== null && stableJson(draft) !== draftInitialSnapshot);
  draftDirtyRef.current = draftDirty;
  const unsaved = useUnsavedGuard({ dirty: draftDirty });
  React.useEffect(() => {
    const id = route.productionId ?? route.id;
    setSelectedId(id ?? null);
    if (id) {
      if (pickedFromBoardRef.current === id) {
        pickedFromBoardRef.current = null;
      } else {
        setRange('all'); setOrderId('all'); setDomainChoice(null); setQ('');
      }
    } else {
      pickedFromBoardRef.current = null;
    }
  }, [route.productionId, route.id]);
  React.useEffect(() => {
    const prev = prevScopeRef.current;
    if (prev.sessionKey === curSessionKey && prev.workspaceId === curWorkspaceId && prev.userId === curUserId) return;
    const isColdHydrate = prev.sessionKey === curSessionKey && prev.workspaceId === '' && curWorkspaceId !== '' && prev.userId === curUserId;
    prevScopeRef.current = { sessionKey: curSessionKey, workspaceId: curWorkspaceId, userId: curUserId };
    if (isColdHydrate) return;
    opEpochRef.current += 1;
    busyRef.current = false;
    setBusy(false);
    setIntakeMode(null);
    setQuickDialog(null);
    setQcReviewTaskId(null);
    setAcceptSpec(null);
    setOperation(null);
    setSelectedId(null);
    drawerRevisionRef.current = undefined;
    pendingDraftSyncRef.current = null;
    setFailure('');
    setOrderId('all');
    setQ('');
    setDomainChoice(null);
    setDraftState({ value: { pct: 0, risk: '', note: '', startDate: '', due: '' }, initialSnapshot: null });
    unsaved.release();
  }, [curSessionKey, curWorkspaceId, curUserId, unsaved.release]);
  React.useEffect(() => {
    if (selected) {
      const nextDraft = { pct: selected.pct, risk: selectedRiskHasHidden ? '' : productionRiskText(selected), note: '', startDate: selected.startDate ?? '', due: safeBusinessDate(selected.due) || selected.due };
      setDraftState({ value: nextDraft, initialSnapshot: stableJson(nextDraft) });
      drawerRevisionRef.current = readLiveProdRevision();
      pendingDraftSyncRef.current = null;
      unsaved.restore();
    } else {
      setDraftState({ value: { pct: 0, risk: '', note: '', startDate: '', due: '' }, initialSnapshot: null });
      drawerRevisionRef.current = undefined;
      pendingDraftSyncRef.current = null;
    }
    setFailure('');
  }, [selected?.id, unsaved.restore]);
  React.useEffect(() => {
    const pending = pendingDraftSyncRef.current;
    if (!pending) return;
    if (!selected || opEpochRef.current !== pending.epoch || scopeRef.current !== pending.scope || selected.id !== pending.productionId) {
      pendingDraftSyncRef.current = null;
      return;
    }
    if (draftDirtyRef.current) {
      pendingDraftSyncRef.current = null;
      return;
    }
    const currentRev = readLiveProdRevision();
    if (pending.targetRevision !== undefined && currentRev !== undefined && currentRev < pending.targetRevision) return;
    if (pending.targetRevision !== undefined && currentRev !== undefined && currentRev > pending.targetRevision) {
      pendingDraftSyncRef.current = null;
      return;
    }
    const nextDraft = { pct: selected.pct, risk: selectedRiskHasHidden ? '' : productionRiskText(selected), note: '', startDate: selected.startDate ?? '', due: safeBusinessDate(selected.due) || selected.due };
    const nextSnap = stableJson(nextDraft);
    setDraftState(curr => {
      if (curr.initialSnapshot === null || stableJson(curr.value) !== curr.initialSnapshot) return curr;
      return curr.initialSnapshot === nextSnap ? curr : { value: nextDraft, initialSnapshot: nextSnap };
    });
    pendingDraftSyncRef.current = null;
  }, [selected?.id, selected?.pct, selected?.risk, selected?.due, selected?.startDate, workspace?.revision, selectedRiskHasHidden]);
  const previousHold = React.useRef<{ id?: string; hold?: ProductionFact['hold'] }>({ id: selected?.id, hold: fact?.hold });
  React.useEffect(() => {
    const prev = previousHold.current;
    if (prev.id === selected?.id && prev.hold && !fact?.hold && selected) {
      const nextPct = selected.pct;
      const nextRisk = selectedRiskHasHidden ? '' : productionRiskText(selected);
      setDraftState(curr => {
        const next = { ...curr.value, pct: nextPct, risk: nextRisk };
        const prevSnap = stableJson(curr.value);
        return {
          value: next,
          initialSnapshot: curr.initialSnapshot === prevSnap ? stableJson(next) : curr.initialSnapshot,
        };
      });
    }
    previousHold.current = { id: selected?.id, hold: fact?.hold };
  }, [fact?.hold, selected?.id, selected?.pct, selected?.risk, selectedRiskHasHidden]);
  const matching = React.useMemo(() => {
    const needle = q.toLowerCase();
    return domainItems.filter(item => {
      if (orderId !== 'all' && item.orderId !== orderId) return false;
      if (!needle) return true;
      const line = prodIndex.orderLineById.get(item.lineId);
      const po = item.sourcePurchaseId ? prodIndex.purchaseById.get(item.sourcePurchaseId) : undefined;
      return `${stripProdSearch(item.name)} ${item.code} ${canReadSuppliers ? item.factory : ''} ${item.order} ${stripProdSearch(line?.style)} ${po?.code || ''}`.toLowerCase().includes(needle);
    });
  }, [domainItems, orderId, q, canReadSuppliers, stripProdSearch, prodIndex.orderLineById, prodIndex.purchaseById]);
  const dayKey = businessToday();
  const { window, shown, offlineShown, normalShown, risks, doneShownCount } = React.useMemo(() => {
    const window = productionWindow(range, businessNow(), matching);
    const shown = range === 'all' ? matching : matching.filter(item => isProductionInWindow(item, prodIndex.factByProductionId.get(item.id), window));
    const offlineShown: MistProduction[] = [];
    const normalShown: MistProduction[] = [];
    const risks: MistProduction[] = [];
    let doneShownCount = 0;
    for (const item of shown) {
      const f = prodIndex.factByProductionId.get(item.id);
      if (f?.intakes?.length && !f.completion) offlineShown.push(item);
      else normalShown.push(item);
      if (productionRiskText(item)) risks.push(item);
      if (item.col === 'done') doneShownCount++;
    }
    return { window, shown, offlineShown, normalShown, risks, doneShownCount };
  }, [matching, range, prodIndex.factByProductionId, dayKey]);
  const columns = React.useMemo(() => {
    const stageTitles: Record<string, string> = domain === 'fabric'
      ? { cut: '坯布', sew: '染整', finish: '后整理', qc: '尾检', done: '已完成' }
      : { done: '已完成' };
    return PROD_COLUMNS.map(column => ({ ...column, title: uiText(stageTitles[column.id] || column.title) }));
  }, [domain, locale, englishReady]);
  const summaryItems = React.useMemo(() => [
    {
      label: '在手分支',
      value: activeCount,
      unit: '个',
      hint: [...units].map(([unit, qty]) => fmtUnitQty(qty.toLocaleString(interfaceLocale(), { maximumFractionDigits: 4 }), unit)).join(' · ') || uiText('暂无在手数量'),
    },
    { label: '待业务放行', value: unreleased, unit: '个' },
    { label: 'QC NOK', value: nokCount, unit: '个', hintTone: nokCount ? ('bad' as const) : undefined },
    { label: '生产风险', value: domainRiskCount, unit: '个' },
    { label: range === 'all' ? '已完成' : range === 'week' ? '本周完成' : '本月完成', value: doneShownCount, unit: '个' },
  ], [activeCount, units, unreleased, nokCount, domainRiskCount, range, doneShownCount, locale, englishReady]);
  const move = async (id: string, col: string) => {
    if (busy || busyRef.current || !rawCanRelease || !PROD_COLUMNS.some(column => column.id === col)) return;
    const item = prodIndex.itemById.get(id); if (!item || item.col === col || !isProdOrderWritable(item.orderId)) return;
    const itemFact = prodIndex.factByProductionId.get(item.id);
    if(itemFact?.hold)return;
    if(itemFact?.intakes?.length){setFailure('请通过登记实际进度记录线下工序');return;}
    // ord42：拖动后先确认，可填写备注；取消即不改动。
    const title = columns.find(column => column.id === col)?.title ?? '';
    const moveEpoch = opEpochRef.current;
    const expectedScope = scopeRef.current;
    let expectedRevision = readLiveProdRevision();
    setOperation({ requiredPerm: 'release', title: ui`${item.code} 移至${title}`, fields: [{ key: 'note', label: '备注', type: 'textarea', required: false }], initialValues: { note: '' }, submitLabel: '确认移动',
      submit: async values => {
        if (busyRef.current) throw new Error('正在处理其他操作，请稍候重试');
        if (opEpochRef.current !== moveEpoch || scopeRef.current !== expectedScope) {
          throw new Error('工作区已切换，请重新操作');
        }
        busyRef.current = true;
        if (mountedRef.current) setBusy(true);
        try {
          await runWithRevision({ type: 'production.move', payload: { id, col: col as MistProduction['col'], note: String(values.note || '').trim() } }, expectedRevision);
          if (mountedRef.current && opEpochRef.current === moveEpoch && scopeRef.current === expectedScope) {
            toast(ui`${item.code} 已移至${title}`);
          }
        } catch (err) {
          const errObj = err as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
          if (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') {
            const refreshed = readLiveProdRevision();
            if (refreshed !== undefined) expectedRevision = refreshed;
          }
          throw err;
        } finally {
          if (opEpochRef.current === moveEpoch) {
            busyRef.current = false;
            if (mountedRef.current) setBusy(false);
          }
        }
      } });
  };
  const position = (date: string) => productionGanttPosition(date, window);
  const listFilterKey = JSON.stringify([scopeKey, session.sessionKey ?? '', domain, range, orderId, q]);
  const ganttPagination = useTablePagination(shown.length, listFilterKey, PAGE_SIZE);
  const offlinePagination = useTablePagination(offlineShown.length, listFilterKey, PAGE_SIZE);
  const pagedShown = shown.slice(ganttPagination.start, ganttPagination.end);
  const pagedOfflineShown = offlineShown.slice(offlinePagination.start, offlinePagination.end);
  const ganttPaginationFooter = ganttPagination.pages > 1 ? <Pagination page={ganttPagination.page} pages={ganttPagination.pages} onChange={ganttPagination.setPage} /> : undefined;
  const offlinePaginationFooter = offlinePagination.pages > 1 ? <Pagination page={offlinePagination.page} pages={offlinePagination.pages} onChange={offlinePagination.setPage} /> : undefined;
  if(!state)return <MistPage width="wide"><PageHeader eyebrow={uiText('订单履约 · 生产')} title={uiText('生产进度')}/><Card>{!loading&&error?<Banner variant="status" tone="bad" title={uiText('生产资料未读取')} preserveText actions={<Button size="sm" onClick={()=>{void refresh();}}>{uiText('重试')}</Button>}>{uiText(error)}</Banner>:<EmptyState title={uiText(loading?'正在读取生产资料':'生产资料未读取')} action={!loading?<Button onClick={()=>{void refresh();}}>{uiText('重试')}</Button>:undefined}/>}</Card></MistPage>;
  if(intakeMode&&selected)return <ProductionIntakeEditor key={`${workspace?.id}|${session.user?.id}|${selected.id}|${intakeMode}`} productionId={selected.id} initial={intakeMode==='initial'} onClose={()=>setIntakeMode(null)}/>;
  if(operation&&operation.fields.length>3)return <ModuleEditorPage spec={operation} onClose={()=>setOperation(null)}/>;
  return <MistPage width="wide">
    <PageHeader eyebrow={uiText("订单履约 · 生产")} title={uiText("生产进度")}
      actions={<><Segmented<ProductionRange> ariaLabel={uiText("范围")} value={range} onChange={setRange} options={[{ value: 'week', label: '本周' }, { value: 'month', label: '本月' },{ value:'all',label:'全部' }]} /><Button icon={CalendarRange} onClick={() => setGantt(value => !value)}>{uiText(gantt ? '看板' : '甘特图')}</Button></>} />
    <Tabs<ProductionDomainFilter> value={domain} onChange={changeDomain} options={[{ value: 'garment', label: '成衣业务', count: garmentCount, guideKey: 'production.tab.garment', guideLabel: uiText('成衣业务') }, { value: 'fabric', label: '面料业务', count: fabricCount, guideKey: 'production.tab.fabric', guideLabel: uiText('面料业务') }]} />
    <SummaryBar items={summaryItems} />
    {risks.length > 0 && <div className="mist-section"><Banner variant="status" tone="warn" title={ui`${risks.length} 个生产单有风险`} preserveTitle actions={<Button size="sm" onClick={() => { openProduction(risks[0].id); }}>{uiText("查看生产单")}</Button>} /></div>}
    <Toolbar>
      <SearchField value={q} onChange={setQ} placeholder={uiText(domain === 'fabric' ? "品名/品号、生产单或染整/织造厂" : "款式、生产单或工厂")} />
      <Dropdown label={uiText("订单")} value={orderId} onChange={setOrderId} options={domainOrderOptions} />
    </Toolbar>
    {!shown.length && !loading ? <Card><EmptyState title={uiText(q || orderId !== 'all' ? '没有匹配的生产单' : range==='all'?`暂无${domain==='fabric'?'面料':'成衣'}生产单`:`本${range === 'week' ? '周' : '月'}没有计划中的${domain==='fabric'?'面料':'成衣'}生产单`)} description={!(q || orderId !== 'all') && range === 'all' ? uiText('批准加工或成品采购合同后自动生成') : undefined} action={range!=='all'||q||orderId!=='all'?<Button onClick={() => { setQ(''); setOrderId('all'); setRange('all'); }}>{uiText("查看全部生产单")}</Button>:canProcurement?<Button onClick={() => go('procurement')}>{uiText("前往采购管理")}</Button>:undefined} /></Card> : gantt ? <Card><CardHeader title={uiText("生产计划")} sub={`${window.start.toLocaleDateString(interfaceLocale(), { timeZone: 'Asia/Shanghai' })} — ${new Date(window.end.getTime() - 1).toLocaleDateString(interfaceLocale(), { timeZone: 'Asia/Shanghai' })}`} /><DataTable density={density} ariaLabel={uiText("生产甘特图")} rows={pagedShown} loading={loading} rowKey={item => item.id} onRowClick={item => openProduction(item.id)} footer={ganttPaginationFooter} columns={[
      { key: 'object', header: '生产单', width: 'minmax(180px,1fr)', render: item => <ObjectCell name={maskProdText(item.name)} meta={<Mono preserve>{item.code}</Mono>} /> },
      { key: 'factory', header: '工厂', width: '120px', render: item => <span>{displayFactory(item.factory)}</span> },
      { key: 'schedule', header: '计划时间', width: 'minmax(220px,2fr)', render: item => <><svg width="100%" height="28" viewBox="0 0 100 12" role="img" aria-label={item.startDate ? ui`${item.startDate} 至 ${item.due}` : uiText(`交期 ${item.due}，未记录开始日`)}>
        <rect x="0" y="4.5" width="100" height="3" rx="1.5" fill="var(--mist-fill)" />
        {item.startDate ? <line x1={position(item.startDate)} y1="6" x2={position(item.due)} y2="6" stroke="var(--mist-accent)" strokeWidth="3.5" strokeLinecap="round" /> : <circle cx={position(item.due)} cy="6" r="3.2" fill="var(--mist-accent)" />}</svg><span className="mist-cell-sub">{uiText(item.startDate ? `${item.startDate} → ${item.due}` : `交期 ${item.due}（未设开始日）`)}</span></> },
      { key: 'progress', header: '进度', width: '156px', render: item => {
        const itemFact = prodIndex.factByProductionId.get(item.id);
        const completedFact = itemFact?.completion;
        if (completedFact) return <Meter segments={[{ value: 100, tone: 'ok' }]} caption={`${uiText('已完工')} · ${fmtUnitQty(completedFact.quantity, productionUnit(item))}`} />;
        if (itemFact?.intakes?.length) {
          const obs = itemFact.observations?.at(-1);
          return obs?.percent !== null && obs?.percent !== undefined
            ? <Meter segments={[{ value: obs.percent, tone: obs.percent === 100 ? 'ok' : 'accent' }]} caption={uiText(`${obs.percent}%`)} />
            : <span className="mist-cell-sub">{uiText(obs ? '进度待核' : `${item.pct}%`)}</span>;
        }
        return <Meter segments={[{ value: item.pct, tone: item.pct === 100 ? 'ok' : 'accent' }]} caption={uiText(`${item.pct}%`)} />;
      } },
    ]} /></Card> : <>{normalShown.length>0&&<div className="mist-section" data-ai-guide="production.board" data-ai-guide-label={uiText("在手生产看板")}>{offlineShown.length>0&&<div className="mist-row" style={{marginBottom:8}}><b className="mist-h3">{ui`在手看板 · ${normalShown.length}`}</b></div>}<Kanban columns={columns.map(column => ({ ...column, items: normalShown.filter(item => item.col === column.id) }))} itemKey={item => item.id}
      onMove={busy||workspaceLocked||!rawCanRelease ? undefined : (id, col) => { void move(id, col); }} canMove={item=>!prodIndex.factByProductionId.get(item.id)?.hold && isProdOrderWritable(item.orderId)} onOpen={item => openProduction(item.id)} renderCard={item => {
        const displayCode = (item.sourcePurchaseId ? prodIndex.purchaseById.get(item.sourcePurchaseId)?.code : undefined) || item.code;
        const lineStyle = maskProdText(prodIndex.orderLineById.get(item.lineId)?.style) || uiText('条目不可用');
        const itemFact = prodIndex.factByProductionId.get(item.id);
        const itemObs = itemFact?.observations?.at(-1);
        const itemRisk = maskProdText(productionRiskText(item));
        const itemName = maskProdText(item.name);
        return <>
        <div className="mist-row"><Thumb src={IMG[item.img]} icon={Layers} size="sm" /><div style={{ minWidth: 0 }}><b>{itemName}</b><div className="mist-obj-meta" title={`${displayCode} · ${item.order} · ${lineStyle}`}><Mono preserve>{displayCode}</Mono> · {item.order} · {lineStyle}</div></div></div>
        {itemFact?.completion?<div className="mist-cell-sub">{uiText('已完工')} · {fmtUnitQty(itemFact.completion.quantity, productionUnit(item))}</div>:itemFact?.intakes?.length?<div className="mist-cell-sub">{uiText(itemObs ? (itemObs.percent === null ? '进度待核' : `${itemObs.percent}%`) : `${item.pct}%`)} · {uiText(itemObs?.stage?observedProductionStages(prodIndex.orderById.get(item.orderId)?.type)[itemObs.stage]: '工序待核')} · {fmtUnitQty(item.qty, productionUnit(item))}</div>:<Meter segments={[{ value: item.pct, tone: item.pct === 100 ? 'ok' : 'accent' }]} caption={`${item.pct}% · ${fmtUnitQty(item.qty.toLocaleString(interfaceLocale(), { maximumFractionDigits: 4 }), productionUnit(item))}`} />}
        <div className="mist-kb-card-foot"><Factory className="mist-icon" data-size="xs" />{displayFactory(item.factory)}<span className="mist-spacer" />{prodIndex.nokByProductionId.has(item.id) ? <Pill tone="bad">QC NOK</Pill> : prodIndex.awaitingBusinessByProductionId.has(item.id) ? <Pill tone="warn">{uiText("待业务确认")}</Pill> : prodIndex.conditionalQcByProductionId.has(item.id) ? <Pill tone="warn">{uiText("QC 有保留")}</Pill> : itemRisk ? <Pill tone="warn" preserveLabel>{itemRisk.length>14?itemRisk.slice(0,14)+'…':itemRisk}</Pill> : !itemFact?.release ? <Pill tone="neutral">{uiText("待放行")}</Pill> : <span>{item.due}</span>}</div>
      </>; }} /></div>}{offlineShown.length>0&&<Card className="mist-section"><CardHeader title={ui`线下在制 · ${offlineShown.length}`} sub={uiText('已登记线下承接、尚未完工的分支')} /><DataTable density={density} ariaLabel={uiText('线下在制生产')} rows={pagedOfflineShown} rowKey={item=>item.id} onRowClick={item=>openProduction(item.id)} footer={offlinePaginationFooter} columns={[
      {key:'object',header:'生产单',width:'minmax(140px,1fr)',render:item=><ObjectCell name={maskProdText(item.name)} meta={<><Mono preserve>{item.code}</Mono> · {fmtUnitQty(item.qty, productionUnit(item))}</>}/>},
      {key:'factory',header:'工厂',width:'140px',hideOnMobile:true,render:item=><span>{displayFactory(item.factory)}</span>},
      {key:'observed',header:'工厂进度',width:'120px',render:item=>{const row=prodIndex.factByProductionId.get(item.id)?.observations?.at(-1);return <>{uiText(row ? (row.percent === null ? '进度待核' : `${row.percent}%`) : `${item.pct}%`)}<span className="mist-cell-sub">{uiText(row?.stage?observedProductionStages(prodIndex.orderById.get(item.orderId)?.type)[row.stage]:'工序待核')}</span></>;}},
      {key:'asOf',header:'截至日',width:'110px',hideOnMobile:true,render:item=>prodIndex.factByProductionId.get(item.id)?.observations?.at(-1)?.asOf||'—'},
      {key:'status',header:'状态',width:'100px',render:item=>{const r=prodIndex.factByProductionId.get(item.id)?.intakes?.at(-1),itemNok=prodIndex.nokByProductionId.get(item.id),itemAwaiting=prodIndex.awaitingBusinessByProductionId.get(item.id),conditional=prodIndex.conditionalQcByProductionId.get(item.id);return <Pill tone={itemNok?'bad':itemAwaiting||conditional||r?.status==='rejected'?'warn':'neutral'}>{uiText(itemNok?'QC NOK':itemAwaiting?'待业务确认':conditional?conditional.state==='awaiting_business'?'待业务确认':'QC 有保留':r?.status==='pending'?'承接待确认':r?.status==='rejected'?'承接已退回':'承接已确认')}</Pill>;}},
    ]}/></Card>}</>}
    <Drawer open={!!selected} onClose={() => { if (!busy && !busyRef.current) unsaved.guard(() => closeProduction()); }} title={selected ? selected.code : uiText('生产单')} preserveTitle sub={selected ? maskProdText(selected.name) : undefined} preserveSub size="lg"
      footer={<>{canOrders&&<Button disabled={busy} data-ai-sensitive="false" onClick={() => selected && go('orders/detail', selected.orderId, { orderLineId: selected.lineId, productionId: selected.id })}>{uiText("打开关联订单")}</Button>}{canRelease&&<Button variant={releasePrimary||nok||awaitingBusiness?undefined:"primary"} loading={busy} disabled={busy || workspaceLocked} data-ai-sensitive="true" onClick={async () => {
        if (!selected || busy || busyRef.current || workspaceLocked) return;
        const liveState = liveStateRef.current;
        const liveItem = liveState?.productions.find(p => p.id === selected.id);
        const liveOrder = liveItem ? liveState?.orders.find(o => o.id === liveItem.orderId) : undefined;
        if (!liveItem || liveItem.closed || (liveOrder && ['cancelled', 'void'].includes(liveOrder.governance?.status || ''))) {
          setFailure(uiText('该生产单已关闭或来源订单已取消，不能保存'));
          return;
        }
        if (!fact?.completion && !fact?.hold && (draft.pct === '' || !Number.isFinite(draft.pct) || draft.pct < 0 || draft.pct > 100)) { setFailure(uiText('请填写 0 到 100 之间的生产进度')); return; }
        if (!isCalendarDay(draft.due)) { setFailure(uiText('计划交期须为有效日期（YYYY-MM-DD）')); return; }
        if (draft.startDate && !isCalendarDay(draft.startDate)) { setFailure(uiText('计划开始日须为有效日期（YYYY-MM-DD）')); return; }
        if (draft.startDate && draft.startDate > draft.due) { setFailure(uiText('计划开始日不能晚于计划交期')); return; }
        const epoch = opEpochRef.current;
        const expectedScope = scopeRef.current;
        busyRef.current = true; setBusy(true); setFailure('');
        const wasDirty = draftDirty;
        if (wasDirty) unsaved.release();
        const nextPct = fact?.completion ? 100 : fact?.hold ? selected.pct : draft.pct as number;
        const expectedRevision = drawerRevisionRef.current;
        try {
          await runWithRevision({ type: 'production.update', payload: { id: selected.id, pct: nextPct, ...(!fact?.hold && !selectedRiskHasHidden && { risk: draft.risk }), note: draft.note, startDate: draft.startDate || undefined, due: draft.due } }, expectedRevision);
          if (!mountedRef.current || opEpochRef.current !== epoch || scopeRef.current !== expectedScope) return;
          closeProduction(); toast('生产记录已保存');
        } catch (problem) {
          if (!mountedRef.current || opEpochRef.current !== epoch || scopeRef.current !== expectedScope) return;
          const errObj = problem as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
          if (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') {
            const refreshed = readLiveProdRevision();
            if (refreshed !== undefined) drawerRevisionRef.current = refreshed;
          }
          if (wasDirty) unsaved.restore();
          setFailure(problem instanceof Error ? problem.message : '生产记录保存失败');
        } finally {
          if (opEpochRef.current === epoch) {
            busyRef.current = false;
            if (mountedRef.current) setBusy(false);
          }
        }
      }}>{uiText(intake||fact?.completion||fact?.hold?"保存计划与跟进":"保存进度")}</Button>}</>}>
      <div className="mist-col" data-module-detail>{failure && <Banner tone="bad" title={uiText("保存失败")} preserveText>{uiText(failure)}</Banner>}
      {nok&&<Banner variant="notice" tone="bad" title={uiText(nok.kind==='sample'?"样品 QC NOK":nok.kind==='patrol'?"巡检 QC NOK":"生产 QC NOK")} actions={canQc?<Button onClick={()=>unsaved.guard(()=>go('qc-workbench',nok.id,{productionId:selected!.id,orderLineId:selected!.lineId,section:nok.kind}))}>{uiText("查看 QC 结论")}</Button>:undefined}>{nok.code}{` · ${uiText("待复验与业务确认")}`}</Banner>}
      {!nok&&awaitingBusiness&&<Banner variant="notice" tone="warn" title={uiText("复验已回传 · 待业务确认继续")} actions={(canRelease||canQc)?<>{canRelease&&<Button onClick={()=>setQcReviewTaskId(awaitingBusiness.id)}>{uiText("查看报告并继续")}</Button>}{canQc&&<Button onClick={()=>unsaved.guard(()=>go('qc-workbench',awaitingBusiness.id,{productionId:selected!.id,orderLineId:selected!.lineId,section:awaitingBusiness.kind}))}>{uiText("查看 QC 结论")}</Button>}</>:undefined}>{awaitingBusiness.code}{` · ${uiText(conditionalQc?.id===awaitingBusiness.id?'QC 有保留':'待业务确认继续')}`}</Banner>}
      {!nok&&!awaitingBusiness&&conditionalQc&&<Banner variant="notice" tone="warn" title={uiText(conditionalQc.kind==='patrol'?"巡检 QC 有保留":"生产 QC 有保留")} actions={canQc?<Button onClick={()=>unsaved.guard(()=>go('qc-workbench',conditionalQc.id,{productionId:selected!.id,orderLineId:selected!.lineId,section:conditionalQc.kind}))}>{uiText("查看 QC 结论")}</Button>:undefined}>{conditionalQc.code}{` · ${uiText('已由业务处理')}`}</Banner>}
      {fact?.hold&&<Banner variant="status" tone="warn" title={uiText("生产已异常暂停")} preserveText>{interfaceLocale()==='en-US'?`${uiText(PRODUCTION_HOLD_CATEGORIES[fact.hold.category])}: ${maskProdText(fact.hold.reason)} (${fact.hold.actor} · ${safeBusinessDate(fact.hold.at)})`:`${uiText(PRODUCTION_HOLD_CATEGORIES[fact.hold.category])}：${maskProdText(fact.hold.reason)}（${fact.hold.actor} · ${safeBusinessDate(fact.hold.at)}）`}</Banner>}
      {!nok&&!awaitingBusiness&&!conditionalQc&&!fact?.hold&&fact?.release&&fact?.completion&&!selectedQcPassed&&canQc&&<Banner variant="status" tone="accent" title={uiText('已登记完工 · 待完成尾期 QC')} actions={<Button size="sm" icon={BadgeCheck} iconRight={ArrowRight} onClick={()=>unsaved.guard(()=>go('qc-workbench',pendingProdQc?.id,{productionId:selected!.id,orderLineId:selected!.lineId,section:'production'}))}>{uiText('进入尾期 QC')}</Button>} />}
      {!nok&&!awaitingBusiness&&!fact?.hold&&fact?.release&&fact?.completion&&selectedQcPassed&&!selectedInternal&&canShipments&&selectedOrder&&(!selectedOrderLine||!isLineDepartedComplete(lineShipping(state,selectedOrderLine).departed,selectedOrderLine.qty))&&<Banner variant="status" tone="ok" title={uiText(selectedDomestic?'已完工且 QC 放行 · 可安排发货':'已完工且 QC 放行 · 可排入出运')} actions={<>{!selectedDomestic&&<Button size="sm" icon={CalendarClock} iconRight={ArrowRight} onClick={()=>unsaved.guard(()=>go('shipments',undefined,{section:'plans',customerId:selectedOrder.customerId,orderLineId:selected!.lineId,productionId:selected!.id}))}>{uiText('排入出运计划')}</Button>}<Button size="sm" variant={selectedDomestic?undefined:'quiet'} icon={Ship} onClick={()=>unsaved.guard(()=>go('shipments',undefined,{section:'order:'+selectedOrder.id,customerId:selectedOrder.customerId,orderLineId:selected!.lineId,productionId:selected!.id}))}>{uiText(selectedDomestic?'安排国内发货':'发起正式出运')}</Button></>} />}
      {!fact?.release&&<div className="mist-col" style={{gap:6}} data-release-gate><div className="mist-row" style={{justifyContent:'space-between',alignItems:'center'}}><b className="mist-h3">{uiText(finishedSupply?'供货核对':selectedDomain==='fabric'?'量产核对':'开产核对')}</b>{canRelease&&<Button variant={releasePrimary?"primary":undefined} disabled={!!gateBlocked || workspaceLocked} title={uiText(gateBlocked?`${gateBlocked.label}：${gateBlocked.detail}`:undefined)} data-ai-guide="production.release" data-ai-guide-label={uiText(releaseLabel)} data-ai-sensitive="false" onClick={openRelease}>{uiText(releaseLabel)}</Button>}</div><Checklist items={gate.map(item=>{
        const meta=item.sampleMeta;
        const canQuickRegister=!item.ok&&!!meta&&!meta.sampleId&&canSample&&!!selected&&!selected.closed;
        const task=meta?.taskId?prodIndex.qcTaskById.get(meta.taskId):undefined;
        const latestReport=task?.reportIds.length?prodIndex.qcReportById.get(task.reportIds.at(-1)!):undefined;
        const needsConfirm=!!task&&!!latestReport&&task.kind==='sample'&&task.source.kind==='orderLine'&&task.state==='reported'&&latestReport.result!=='reject'&&task.businessConfirmation?.result!=='approved';
        const needsContinue=!!task&&!!latestReport&&(task.state==='awaiting_business'||(task.kind==='sample'&&task.state==='reported'&&task.businessConfirmation?.result==='approved'&&task.businessContinued?.reportId!==latestReport.id));
        const canInlineQc=!item.ok&&!!task&&!!latestReport&&(needsConfirm||needsContinue);
        const canGoTarget=!item.ok&&!!item.target&&(session.canAccessView?.(item.target.view.split('/')[0] as View)??true);
        const hasActions=canQuickRegister||canInlineQc||canGoTarget;
        return {
          label:item.label,
          done:item.ok,
          note:hasActions?<>{item.detail}{canQuickRegister&&<> <Button variant="quiet" size="sm" data-ai-sensitive="false" onClick={()=>openQuickSample(meta!)}>{uiText('快捷登记')}</Button></>}{canInlineQc&&<> <Button variant="quiet" size="sm" data-ai-sensitive="false" onClick={()=>setQcReviewTaskId(task!.id)}>{uiText(needsConfirm?'查看报告并确认':'查看报告并继续')}</Button></>}{canGoTarget&&<> <Button variant="quiet" size="sm" data-ai-sensitive="false" onClick={()=>unsaved.guard(()=>go(item.target!.view,item.target!.id,item.target!.view==='samples'&&selected?{productionId:selected.id}:undefined))}>{uiText('去处理')}</Button></>}</>:item.detail,
          noteTone:item.ok?undefined:'bad',
        };
      })}/></div>}
      <ProductionSampleNotes key={selectedId} checks={sampleChecks} />
      {intakeScopeChanged&&<Banner variant="notice" tone="warn" title={uiText('生产范围已变更，请重新核对在制承接')}/>}
      {intake&&observed&&<><KeyValue items={[{label:'线下状态',value:uiText('已开产')},{label:'承接状态',value:uiText(intake.status==='pending'?'待确认':intake.status==='approved'?'已确认':'已退回')},{label:fact?.completion?'上次进度截至日':'进度截至日',value:observed.asOf},{label:'实际开产日',value:observed.startedOn||intake.snapshot.startedOn||uiText('待核')},{label:fact?.completion?'上次工厂工序':'实际工序',value:uiText(observed.stage?observedProductionStages(selectedDomain)[observed.stage]:'待核')},{label:fact?.completion?'上次工厂进度':'工厂进度',value:observed.percent===null?uiText('进度待核'):`${observed.percent}%`},{label:'本工序已完成数量',value:observed.quantity===null?uiText('待核'):fmtUnitQty(observed.quantity, productionUnit(selected!))}]} /><RecordDisclosure title="在制承接记录">{fact!.intakes!.map(round=><div key={round.id} className="mist-section"><KeyValue items={[{label:'登记人',value:round.snapshot.recordedBy},{label:'登记时间',value:round.snapshot.recordedAt},{label:'资料来源',value:maskProdText(round.snapshot.sourceName)},{label:'事实依据',value:maskProdText(round.snapshot.evidence)},...(round.decision?[{label:'核验人',value:round.decision.actor},{label:'核验时间',value:round.decision.at},{label:'核验意见',value:maskProdText(round.decision.note)}]:[])]}/><RecordFiles ids={round.snapshot.fileIds}/></div>)}</RecordDisclosure><RecordDisclosure title="实际进度记录">{fact!.observations!.map(row=><div key={row.id} className="mist-section"><KeyValue items={[{label:'进度截至日',value:row.asOf},{label:'工厂进度',value:row.percent===null?uiText('待核'):`${row.percent}%`},{label:'资料来源',value:maskProdText(row.sourceName)},{label:'登记人',value:row.recordedBy},{label:'登记时间',value:row.recordedAt},{label:'事实依据',value:maskProdText(row.evidence)}]}/><RecordFiles ids={row.fileIds}/></div>)}</RecordDisclosure></>}
      <KeyValue items={[{label:finishedSupply?'供货状态':'开产状态',value:uiText(fact?.hold?'已暂停':(prodOrPatrolBlocked||awaitingBusiness)?'质量阻断':fact?.release?'已放行':'待放行')},...(showLineDue?[{label:uiText('客户条目交期'),value:selectedLineDue,mono:true}]:[]),...(selectedLineNote?[{label:uiText('条目备注'),value:maskProdText(selectedLineNote)}]:[]),...(selectedDomain==='garment'?[{label:'计划尺码',value:fact?.sizes.length?sizesText(fact.sizes):uiText('未登记')}]:[]),{label:'完工状态',value:uiText(fact?.completion?'已完工':'未完工')},...(fact?.completion?[{label:'完工数量',value:selected?fmtUnitQty(fact.completion.quantity, productionUnit(selected)):`${fact.completion.quantity}`}]:[]),...(fact?.completion&&selected&&fact.completion.quantity!==selected.qty?[{label:'差异确认',value:uiText(fact.customerAcceptance?'已确认':'待确认')}]:[])]}/>
      {fact?.release && <RecordDisclosure title="放行记录"><KeyValue items={[{label:'经办人',value:fact.release.actor},{label:'时间',value:fact.release.at}]} />{maskProdText(fact.release.note)}</RecordDisclosure>}
      {fact?.completion && <RecordDisclosure title="完工记录">{maskProdText(fact.completion.evidence)}</RecordDisclosure>}
      {!!fact?.reversedCompletions?.length && <RecordDisclosure title="已撤回完工记录">{fact.reversedCompletions.map(item=><div key={item.id} className="mist-note">{item.date} · {selected?fmtUnitQty(item.quantity, productionUnit(selected)):item.quantity} · {uiText('撤回于')} {safeBusinessDate(item.reversedAt)}（{item.reversedBy}：{maskProdText(item.reason)}）</div>)}</RecordDisclosure>}
      {selected&&<RecordDisclosure title="跟进与操作记录"><Events entity="production" id={selected.id}/></RecordDisclosure>}
      {fact?.customerAcceptance && <RecordDisclosure title="差异确认记录">{maskProdText(fact.customerAcceptance.note)}{!!fact.customerAcceptance.fileIds?.length && <RecordFiles ids={fact.customerAcceptance.fileIds} />}</RecordDisclosure>}
      <div className="mist-row" style={{flexWrap:'wrap'}}>{canPlan&&!fact?.release&&(!intake||intake.status==='rejected'||intake.status==='approved'&&intakeScopeChanged)&&<Button disabled={workspaceLocked} onClick={()=>unsaved.guard(()=>setIntakeMode('initial'))}>{uiText("登记线下在制")}</Button>}{canPlan&&intake&&<Button disabled={intakeScopeChanged || workspaceLocked} title={intakeScopeChanged?uiText('生产范围已变更，请重新核对在制承接'):undefined} onClick={()=>unsaved.guard(()=>setIntakeMode('observe'))}>{uiText("登记实际进度")}</Button>}{intake&&canOpenMistView('approvals',{canAccessView:session.canAccessView??(()=>true),platformOperator:session.user?.platformRole==='platform_admin',hasPermission:session.hasPermission},false)&&<Button onClick={()=>unsaved.guard(()=>go('approvals'))}>{uiText("查看承接审批")}</Button>}{canRelease&&selectedDomain==='garment'&&!fact?.release&&<Button disabled={workspaceLocked} onClick={openPlan}>{uiText("登记生产尺码")}</Button>}{canRelease&&fact?.release&&!fact?.completion&&<Button disabled={!!completeBlocker || workspaceLocked} title={completeBlocker?uiText(completeBlocker):undefined} onClick={()=>quantityBasis?.scope==='size'?unsaved.guard(openComplete):openComplete()}>{uiText("登记最终完工数量")}</Button>}{canRelease&&fact?.completion&&selected&&<Button variant="quiet" disabled={!!completionReversalBlocker || workspaceLocked} title={completionReversalBlocker?uiText(completionReversalBlocker):undefined} onClick={openReverseComplete}>{uiText("撤回误登记完工")}</Button>}{canRelease&&fact?.completion&&selected&&fact.completion.quantity!==selected.qty&&!fact.customerAcceptance&&<Button disabled={workspaceLocked} onClick={openAccept}>{uiText("客户接受数量差异")}</Button>}{canRelease&&selected&&selected.col!=='done'&&<Button disabled={workspaceLocked} onClick={openDelay}>{uiText("登记延期")}</Button>}{canPlan&&fact?.hold&&<Button disabled={workspaceLocked} onClick={openResume}>{uiText("恢复生产")}</Button>}{canPlan&&fact?.release&&!fact.hold&&!fact.completion&&selected?.col!=='done'&&<Button disabled={workspaceLocked} onClick={openHold}>{uiText("异常暂停")}</Button>}{canSamples&&<Button onClick={()=>selected&&unsaved.guard(()=>go('samples',undefined,{productionId:selected.id}))}>{uiText("准备本分支样品")}</Button>}{canQc&&<Button onClick={()=>selected&&unsaved.guard(()=>go('qc-workbench',undefined,{productionId:selected.id,orderLineId:selected.lineId,section:'production'}))}>{uiText("本分支生产QC")}</Button>}{canShipments&&selected&&!selectedInternal&&<Button onClick={()=>unsaved.guard(()=>go('shipments',undefined,selectedDomestic&&selectedOrder?{section:'order:'+selectedOrder.id,customerId:selectedOrder.customerId,orderLineId:selected.lineId,productionId:selected.id}:{section:'plans',customerId:selectedOrder?.customerId,orderLineId:selected.lineId,productionId:selected.id}))}>{uiText(selectedDomestic?"安排国内发货":"查看出运计划")}</Button>}{canProcurement&&selected?.sourcePurchaseId&&<Button variant="quiet" icon={Package} onClick={()=>unsaved.guard(()=>go('procurement',selected.sourcePurchaseId,{orderLineId:selected.lineId,detail:'full'}))}>{uiText("来源采购合同")}</Button>}</div>{canRelease?<FormGrid>{!intake&&!fact?.completion&&<Field label={uiText("生产进度（%）")}><TextInput type="number" min={0} max={100} step="any" disabled={busy||workspaceLocked||!!fact?.hold} value={fact?.hold?selected?.pct:draft.pct} onChange={event => { const raw = event.target.value; if (raw.trim() === '') updateDraft(value => ({ ...value, pct: '' })); else { const parsed = Number(raw); if (Number.isFinite(parsed)) updateDraft(value => ({ ...value, pct: parsed })); } }} /></Field>}<Field label={uiText("计划开始日")}><TextInput type="date" disabled={busy||workspaceLocked} value={draft.startDate} onChange={event => updateDraft(value => ({ ...value, startDate: event.target.value }))} /></Field><Field label={uiText("计划交期")}><TextInput type="date" disabled={busy||workspaceLocked} value={safeBusinessDate(draft.due)} onChange={event => updateDraft(value => ({ ...value, due: event.target.value }))} /></Field><Field label={uiText("风险")}><TextInput disabled={busy||workspaceLocked||!!fact?.hold||selectedRiskHasHidden} value={(fact?.hold||selectedRiskHasHidden)?maskProdText(rawSelectedRisk):draft.risk} onChange={event => updateDraft(value => ({ ...value, risk: event.target.value }))} /></Field><Field label={uiText("跟进记录")} full><TextArea disabled={busy||workspaceLocked} value={draft.note} onChange={event => updateDraft(value => ({ ...value, note: event.target.value }))} /></Field></FormGrid>:selected?<KeyValue items={[{label:'生产进度',value:state?productionProgressText(state,selected):selected.pct+'%'},{label:'计划开始日',value:selected.startDate||'—'},{label:'计划交期',value:selected.due},{label:'风险',value:maskProdText(productionRiskText(selected))||'—'}]}/>:null}
      </div>
    </Drawer>
    <ModuleEditorDialog spec={operation} onClose={()=>setOperation(null)}/>
    <ModuleEditorDialog spec={quickDialog} onClose={()=>setQuickDialog(null)}/>
    {acceptSpec&&<AcceptCompletionDialog key={JSON.stringify([curSessionKey,curUserId,curWorkspaceId,acceptSpec.productionId])} productionId={acceptSpec.productionId} expectedRevision={acceptSpec.expectedRevision} canRelease={canRelease} onBusyChange={setAcceptBusy} onSubmit={(payload,expectedRevision)=>runDrawerOperation({type:'fulfillment.production.acceptCompletion',payload},expectedRevision,{productionId:payload.productionId})} onClose={()=>{setAcceptBusy(false);setAcceptSpec(null);}}/>}
    {qcReviewTask&&<ProductionQcReviewDialog key={JSON.stringify([curSessionKey,curUserId,curWorkspaceId,qcReviewTask.id])} task={qcReviewTask} state={state} workspaceId={workspace?.id} revision={workspace?.revision} canBusiness={canRelease} onClose={()=>setQcReviewTaskId(null)} onOpenWorkbench={canQc?()=>unsaved.guard(()=>go('qc-workbench',qcReviewTask.id,{productionId:selected?.id,orderLineId:selected?.lineId,section:qcReviewTask.kind})):undefined} />}
    {unsaved.dialog}
  </MistPage>;
}

function AcceptCompletionDialog({ productionId, expectedRevision, canRelease: parentCanRelease = true, onBusyChange, onSubmit, onClose }: {
  productionId: string;
  expectedRevision: number | undefined;
  canRelease?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onSubmit: (payload: { productionId: string; note: string; fileIds?: string[] }, expectedRevision: number | undefined) => Promise<unknown>;
  onClose: () => void;
}) {
  const session = useMistSession();
  const canRelease = parentCanRelease && session.hasPermission('orders:write');
  const { workspace, saving, pending, pendingCreate, getLiveRevision } = useMistWorkspace(), toast = useToast();
  const scopeKey = JSON.stringify([session?.sessionKey ?? '', session?.user?.id ?? '', workspace?.id ?? '', productionId]);
  const [note, setNote] = React.useState('');
  const [fileIds, setFileIds] = React.useState<string[]>([]);
  const [uploading, setUploading] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const dirty = !pending && !pendingCreate && (note.trim().length > 0 || fileIds.length > 0 || uploading);
  const unsaved = useUnsavedGuard({ dirty });
  const mountedRef = React.useRef(true);
  const lockRef = React.useRef(false);
  const dirtyRef = React.useRef(dirty);
  const activeScopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const readAcceptLiveRevision = () => {
    const g = validRevision(getLiveRevision?.());
    const p = validRevision(workspace?.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const liveRevisionRef = React.useRef<number | undefined>(readAcceptLiveRevision());
  liveRevisionRef.current = readAcceptLiveRevision();
  const baseRevisionRef = React.useRef<number | undefined>(expectedRevision);
  const selfUploadedStepsRef = React.useRef(0);
  const unsavedReleaseRef = React.useRef(unsaved.release);
  const unsavedRestoreRef = React.useRef(unsaved.restore);
  dirtyRef.current = dirty;
  unsavedReleaseRef.current = unsaved.release;
  unsavedRestoreRef.current = unsaved.restore;
  React.useEffect(() => {
    baseRevisionRef.current = expectedRevision;
    selfUploadedStepsRef.current = 0;
  }, [expectedRevision, scopeKey]);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scopeEpochRef.current += 1;
    };
  }, []);
  React.useLayoutEffect(() => {
    if (activeScopeRef.current === scopeKey) return;
    const wasDirty = dirty;
    activeScopeRef.current = scopeKey;
    scopeEpochRef.current += 1;
    lockRef.current = false;
    if (wasDirty) unsavedReleaseRef.current();
    dirtyRef.current = false;
    setNote('');
    setFileIds([]);
    setUploading(false);
    setBusy(false);
    setError('');
  }, [scopeKey]);
  const hasPending = Boolean(pending || pendingCreate);
  const formLocked = busy || saving || hasPending || !canRelease;
  const disabled = formLocked || uploading;
  React.useEffect(() => {
    onBusyChange?.(busy || uploading);
    return () => { onBusyChange?.(false); };
  }, [busy, uploading, onBusyChange]);
  React.useEffect(() => {
    if (!canRelease && !busy && !lockRef.current && !uploading) {
      unsavedReleaseRef.current();
      onClose();
    }
  }, [canRelease, busy, uploading, onClose]);
  const requestClose = () => {
    if (busy || lockRef.current || uploading) return;
    unsaved.guard(onClose);
  };
  const submit = async () => {
    if (disabled || lockRef.current || !canRelease) return;
    const trimmed = note.trim();
    if (!trimmed) { setError('请填写客户确认依据'); return; }
    const submitScope = activeScopeRef.current;
    const submitEpoch = scopeEpochRef.current;
    const isCurrent = () =>
      mountedRef.current
      && activeScopeRef.current === submitScope
      && scopeEpochRef.current === submitEpoch;
    lockRef.current = true;
    setBusy(true);
    setError('');
    try {
      const payload = fileIds.length ? { productionId, note: trimmed, fileIds } : { productionId, note: trimmed };
      const liveRev = maxValidRevision(getLiveRevision?.(), liveRevisionRef.current);
      const baseRev = baseRevisionRef.current;
      const effectiveRevision = baseRev !== undefined && selfUploadedStepsRef.current > 0 && liveRev === baseRev + selfUploadedStepsRef.current
        ? liveRev
        : baseRev;
      await onSubmit(payload, effectiveRevision);
      if (!isCurrent()) return;
      unsavedReleaseRef.current();
      dirtyRef.current = false;
      lockRef.current = false;
      setBusy(false);
      onClose();
      toast('已保存');
    } catch (problem) {
      if (!isCurrent()) return;
      const errObj = problem as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
      if (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') {
        selfUploadedStepsRef.current = 0;
        const refreshed = maxValidRevision(getLiveRevision?.(), liveRevisionRef.current);
        if (refreshed !== undefined) baseRevisionRef.current = refreshed;
      }
      unsavedRestoreRef.current();
      lockRef.current = false;
      setBusy(false);
      setError(problem instanceof Error ? problem.message : '未能保存');
    }
  };
  return <><Dialog open title={uiText('登记客户接受数量差异')} onClose={requestClose} width={640}
    footer={<><Button disabled={busy || uploading} onClick={requestClose}>{uiText(hasPending ? '关闭' : '取消')}</Button><Button variant="primary" loading={busy} disabled={disabled} data-ai-sensitive="true" onClick={() => void submit()}>{uiText('保存')}</Button></>}>
    <div className="mist-col" style={{ gap: 12 }}>
      {error && <Banner tone="bad" title={uiText('未能保存')} preserveText>{uiText(error)}</Banner>}
      <FormGrid>
        <Field label={uiText('客户明确接受最终数量的依据')} required full>
          <TextArea rows={4} aria-label={uiText('客户明确接受最终数量的依据')} value={note} disabled={formLocked} onChange={e => { setNote(e.target.value); setError(''); }} />
        </Field>
        <Field label={uiText('附件')} full>
          <DraftFiles
            key={scopeKey}
            ids={fileIds}
            onChange={ids => { if (mountedRef.current && activeScopeRef.current === scopeKey) setFileIds(ids); }}
            onFilesUploaded={count => { if (mountedRef.current && activeScopeRef.current === scopeKey && count > 0) selfUploadedStepsRef.current += count; }}
            onBusyChange={next => { if (mountedRef.current && activeScopeRef.current === scopeKey) setUploading(next); }}
            disabled={formLocked}
          />
        </Field>
      </FormGrid>
    </div>
  </Dialog>{unsaved.dialog}</>;
}

const QC_RESULT_LABEL:Record<MistQc['result'],string>={pass:'通过',conditional:'有保留通过',reject:'不通过'};
const QC_RESULT_TONE:Record<MistQc['result'],Tone>={pass:'ok',conditional:'warn',reject:'bad'};
const qcDecisionFingerprint=(task:FulfillmentQcTask)=>stableJson({source:task.source,domain:task.domain,kind:task.kind,sampleId:task.sampleId,state:task.state,reportIds:task.reportIds,confirmation:task.businessConfirmation||null,continued:task.businessContinued||null,dispositions:task.dispositions||[]});

function ProductionQcReviewDialog({ task, state, workspaceId, revision, canBusiness, onClose, onOpenWorkbench }: {
  task: FulfillmentQcTask; state: MistState; workspaceId?: string; revision?: number; canBusiness: boolean; onClose: () => void; onOpenWorkbench?: () => void;
}) {
  const session = useMistSession();
  const { run, saving, pending, pendingCreate, getLiveRevision } = useMistWorkspace(), toast = useToast();
  const revisionRef = React.useRef(revision);
  revisionRef.current = revision;
  const getLiveRevisionRef = React.useRef(getLiveRevision);
  getLiveRevisionRef.current = getLiveRevision;
  const readLiveRevision = React.useCallback((): number | undefined => {
    const g = validRevision(getLiveRevisionRef.current?.());
    const p = validRevision(revisionRef.current);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  }, []);
  const reviewSessionScope = JSON.stringify([session?.sessionKey ?? '', session?.user?.id ?? '', workspaceId ?? '', task.id]);
  const revLock = useRevisionLock(reviewSessionScope, validRevision(revision), undefined, readLiveRevision);
  const snapRef = React.useRef(revLock.capture());
  const [confirmResult, setConfirmResult] = React.useState<'approved' | 'rejected'>('approved');
  const [confirmNote, setConfirmNote] = React.useState('');
  const [continueNote, setContinueNote] = React.useState('');
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
  const [pendingConfirm, setPendingConfirm] = React.useState<{ reportId: string; note: string; prevFingerprint: string; prevReportIdsJson: string } | null>(null);
  const busyRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  const opEpochRef = React.useRef(0);
  const latestReport = state.fulfillment.qcReports.find(row => row.id === task.reportIds.at(-1));
  const baseline = React.useRef({ workspaceId, taskId: task.id, fingerprint: qcDecisionFingerprint(task) });
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      opEpochRef.current += 1;
    };
  }, []);
  React.useEffect(() => {
    opEpochRef.current += 1;
    busyRef.current = false;
    setBusy(false);
    setPendingConfirm(null);
    snapRef.current = revLock.capture();
    baseline.current = { workspaceId, taskId: task.id, fingerprint: qcDecisionFingerprint(task) };
    setConfirmResult('approved');
    setConfirmNote('');
    setContinueNote('');
    setError('');
  }, [reviewSessionScope]);
  const external = task.source.kind === 'orderLine' && state.orders.find(order => order.id === (task.source as { orderId: string }).orderId)?.governance?.contract.kind === 'external';
  const sample = task.sampleId ? state.fulfillment.samples.find(item => item.id === task.sampleId) : undefined;
  const confirmable = task.kind === 'sample' && task.source.kind === 'orderLine' && task.state === 'reported' && !!latestReport && latestReport.result !== 'reject' && task.businessConfirmation?.result !== 'approved';
  const continuable = !!latestReport && (task.state === 'awaiting_business' || (task.kind === 'sample' && task.state === 'reported' && task.businessConfirmation?.result === 'approved' && task.businessContinued?.reportId !== latestReport.id));
  const disabled = busy || saving || !!pending || !!pendingCreate;
  const lockedClose = busy;
  const dirty = !pendingConfirm && !pending && !pendingCreate && canBusiness && ((confirmable && confirmNote.trim() !== '') || (continuable && continueNote.trim() !== ''));
  const unsaved = useUnsavedGuard({ dirty });
  React.useEffect(() => {
    if (!canBusiness && !busy && !busyRef.current) unsaved.release();
  }, [canBusiness, busy, unsaved.release]);
  const requestClose = () => { if (!lockedClose) unsaved.guard(onClose); };
  const requestOpenWorkbench = () => { if (!lockedClose && onOpenWorkbench) unsaved.guard(onOpenWorkbench); };
  const runChecked = async (command: Parameters<typeof run>[0]) => {
    const current = state.fulfillment.qcTasks.find(row => row.id === task.id);
    if (!current || !workspaceId || baseline.current.workspaceId !== workspaceId || qcDecisionFingerprint(current) !== baseline.current.fingerprint) {
      throw new Error('QC资料已更新，请重新打开后核对');
    }
    let snap = snapRef.current;
    const hasRevisionTracking = validRevision(revisionRef.current) !== undefined || validRevision(readLiveRevision()) !== undefined;
    if (hasRevisionTracking && snap.expectedRevision === undefined && revLock.isCurrent(snap.scope, snap.epoch)) {
      const latest = revLock.capture();
      if (latest.expectedRevision !== undefined) {
        snapRef.current = latest;
        snap = latest;
      }
    }
    const usedRev = hasRevisionTracking ? snap.expectedRevision : undefined;
    try {
      const receipt = usedRev !== undefined ? await run(command, { expectedRevision: usedRev }) : await run(command);
      if (hasRevisionTracking) {
        revLock.recordReceipt(usedRev, receipt, snap.scope, snap.epoch);
        if (revLock.isCurrent(snap.scope, snap.epoch)) snapRef.current = revLock.capture();
      }
      return receipt;
    } catch (err) {
      if (hasRevisionTracking) {
        revLock.refreshOnConflict(snap, err);
        if (revLock.isCurrent(snap.scope, snap.epoch)) snapRef.current = revLock.capture();
      }
      throw err;
    }
  };
  const submitConfirm = async () => {
    if (disabled || busyRef.current || !!pendingConfirm) return;
    if (!canBusiness) { setError('当前账号无业务确认权限'); return; }
    const note = confirmNote.trim();
    if (!note) { setError(external ? '请填写客户确认依据' : '请填写需求方确认依据'); return; }
    const epoch = opEpochRef.current;
    const prevFingerprint = baseline.current.fingerprint;
    const prevReportIdsJson = stableJson(task.reportIds);
    const submittedReportId = latestReport?.id ?? '';
    busyRef.current = true; setBusy(true); setError('');
    try {
      await runChecked({ type: 'fulfillment.qc.confirm', payload: { id: task.id, result: confirmResult, note } });
      if (!mountedRef.current || opEpochRef.current !== epoch) return;
      if (confirmResult === 'approved') {
        setConfirmNote('');
        setPendingConfirm({ reportId: submittedReportId, note, prevFingerprint, prevReportIdsJson });
        toast(external ? '已记录客户确认采用，请完成业务继续' : '已记录需求方确认采用，请完成业务继续');
      } else {
        unsaved.release();
        toast(external ? '已记录客户不采用' : '已记录需求方不采用');
        onClose();
      }
    } catch (problem) {
      if (!mountedRef.current || opEpochRef.current !== epoch) return;
      setError(problem instanceof Error ? problem.message : '确认未保存');
    } finally {
      if (opEpochRef.current === epoch) {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    }
  };
  const submitContinue = async () => {
    if (disabled || busyRef.current || !!pendingConfirm) return;
    if (!canBusiness) { setError('当前账号无业务确认权限'); return; }
    const note = continueNote.trim();
    if (!note) { setError('请填写业务处理与恢复依据'); return; }
    const epoch = opEpochRef.current;
    busyRef.current = true; setBusy(true); setError('');
    try {
      await runChecked({ type: 'fulfillment.qc.continue', payload: { id: task.id, note } });
      if (!mountedRef.current || opEpochRef.current !== epoch) return;
      unsaved.release();
      toast(task.kind === 'production' || task.kind === 'patrol' ? '已确认继续生产' : '已确认业务继续');
      onClose();
    } catch (problem) {
      if (!mountedRef.current || opEpochRef.current !== epoch) return;
      setError(problem instanceof Error ? problem.message : '业务继续未保存');
    } finally {
      if (opEpochRef.current === epoch) {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    }
  };
  // Update baseline only when the refreshed task matches our own confirm mutation; otherwise fail closed on concurrent edits.
  const currentTaskFp = qcDecisionFingerprint(task);
  React.useEffect(() => {
    if (!pendingConfirm || !workspaceId) return;
    if (currentTaskFp === pendingConfirm.prevFingerprint) return;
    const conf = task.businessConfirmation;
    const matchesOwnConfirm =
      conf?.result === 'approved'
      && conf.reportId === pendingConfirm.reportId
      && conf.note === pendingConfirm.note
      && stableJson(task.reportIds) === pendingConfirm.prevReportIdsJson;
    if (matchesOwnConfirm) {
      if (!task.businessContinued) {
        baseline.current = { workspaceId, taskId: task.id, fingerprint: currentTaskFp };
      }
      setPendingConfirm(null);
    } else {
      setPendingConfirm(null);
      setError('QC资料已更新，请重新打开后核对');
    }
  }, [pendingConfirm, currentTaskFp, task, workspaceId]);
  return <><Dialog open title={ui`${task.code} · QC 报告与处理`} preserveTitle onClose={requestClose} width={720}
    footer={<>{onOpenWorkbench && <Button disabled={lockedClose} onClick={requestOpenWorkbench}>{uiText('前往 QC 工作台')}</Button>}<span className="mist-spacer" /><Button disabled={lockedClose} onClick={requestClose}>{uiText('关闭')}</Button></>}>
    <div className="mist-col" style={{ gap: 14 }} data-inline-qc-dialog={task.id}>
      {error && <Banner tone="bad" title={uiText('未能保存')} preserveText>{uiText(error)}</Banner>}
      {pendingConfirm && <Banner variant="status" tone="neutral" title={uiText('正在等待最新确认记录刷新')} />}
      {latestReport ? <>
        <div className="mist-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <Mono preserve>{latestReport.report}</Mono>
          <Pill tone={QC_RESULT_TONE[latestReport.result]}>{uiText(QC_RESULT_LABEL[latestReport.result])}</Pill>
          {sample && <span className="mist-note">{sample.code} · {[sample.form, sample.color, sample.size].filter(Boolean).join(' · ')}</span>}
          <span className="mist-spacer" />
          <span className="mist-note">{latestReport.reviewer} · {businessWhen(latestReport.reviewedAt)}</span>
        </div>
        <Facts items={[
          { label: '检查结论', value: uiText(QC_RESULT_LABEL[latestReport.result]) },
          { label: '检查地点', value: maskQcLocation(latestReport.location || task.location, task, state, session.hasPermission('suppliers:read')) || '—' },
          ...(latestReport.aql ? [{ label: 'AQL 抽样', value: `${uiText(latestReport.aql.outcome.result === 'pass' ? '允收' : '拒收')} · ${ui`抽检 ${latestReport.aql.inspected}/${latestReport.aql.lotSize}`}` }] : []),
          ...(latestReport.fabricInspection ? [{ label: '四分制验布', value: `${uiText(latestReport.fabricInspection.outcome.result === 'pass' ? '允收' : '拒收')} · ${ui`${latestReport.fabricInspection.outcome.pointsPer100} 分/100 平方码`}` }] : []),
        ]} />
        {latestReport.opinion && <p className="mist-sub" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{latestReport.opinion}</p>}
        {!!latestReport.sizeChecks?.length && <DataTable ariaLabel={ui`${latestReport.report} 尺码检查`} rows={latestReport.sizeChecks} rowKey={row => row.size} columns={[
          { key: 'size', header: '尺码', width: '72px', render: row => <span>{row.size}</span> },
          { key: 'inspected', header: '实检', width: '72px', align: 'right', render: row => row.inspected },
          { key: 'result', header: '结论', width: '80px', render: row => uiText(row.result === 'pass' ? '通过' : '不通过') },
          { key: 'evidence', header: '检查依据', render: row => <span>{row.evidence}</span> },
        ]} />}
        {!!latestReport.fileIds?.length && <RecordFiles key={latestReport.id} ids={latestReport.fileIds} />}
      </> : <EmptyState title={uiText('暂无 QC 报告')} compact />}
      {task.businessConfirmation && <Facts items={[
        { label: external ? '客户决定' : '需求方决定', value: uiText(task.businessConfirmation.result === 'approved' ? '确认采用' : '不采用') },
        { label: '确认依据', value: task.businessConfirmation.note },
      ]} />}
      {canBusiness && confirmable && (
        <div className="mist-col mist-section" style={{ gap: 10 }} data-inline-qc-confirm>
          <b className="mist-h3">{uiText(external ? '记录客户确认' : '记录需求方确认')}</b>
          <FormGrid>
            <Field label={uiText(external ? '客户决定' : '需求方决定')} required>
              <Select aria-label={uiText(external ? '客户决定' : '需求方决定')} value={confirmResult} disabled={disabled || !!pendingConfirm} options={[{ value: 'approved', label: '确认采用' }, { value: 'rejected', label: '不采用' }]} onChange={e => setConfirmResult(e.target.value as 'approved' | 'rejected')} />
            </Field>
            <Field label={uiText(external ? '客户确认依据' : '需求方确认依据')} required full>
              <TextArea rows={3} aria-label={uiText(external ? '客户确认依据' : '需求方确认依据')} value={confirmNote} disabled={disabled || !!pendingConfirm} onChange={e => setConfirmNote(e.target.value)} />
            </Field>
          </FormGrid>
          <div className="mist-row" style={{ justifyContent: 'flex-end' }}>
            <Button variant="primary" loading={busy} disabled={disabled || !!pendingConfirm} data-ai-sensitive="true" onClick={() => void submitConfirm()}>{uiText(external ? '记录客户确认' : '记录需求方确认')}</Button>
          </div>
        </div>
      )}
      {canBusiness && continuable && (
        <div className="mist-col mist-section" style={{ gap: 10 }} data-inline-qc-continue>
          <b className="mist-h3">{uiText(task.kind === 'production' || task.kind === 'patrol' ? '确认继续生产' : '业务确认继续')}</b>
          <Field label={uiText('业务处理与恢复依据')} required full>
            <TextArea rows={3} aria-label={uiText('业务处理与恢复依据')} value={continueNote} disabled={disabled || !!pendingConfirm} onChange={e => setContinueNote(e.target.value)} />
          </Field>
          <div className="mist-row" style={{ justifyContent: 'flex-end' }}>
            <Button variant={confirmable ? undefined : 'primary'} loading={busy} disabled={disabled || !!pendingConfirm} data-ai-sensitive="true" onClick={() => void submitContinue()}>{uiText(task.kind === 'production' || task.kind === 'patrol' ? '确认继续生产' : '业务确认继续')}</Button>
          </div>
        </div>
      )}
    </div>
  </Dialog>{unsaved.dialog}</>;
}
