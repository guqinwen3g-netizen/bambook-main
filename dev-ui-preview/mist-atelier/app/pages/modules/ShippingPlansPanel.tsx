import React from 'react';
import { ArrowRight, CalendarClock, Pencil, Plus, SearchX, Ship, X } from 'lucide-react';
import {
  Banner,
  Button,
  Card,
  CardHeader,
  Checkbox,
  DataTable,
  Dialog,
  Dropdown,
  EmptyState,
  Field,
  FormGrid,
  Mono,
  Pill,
  SearchField,
  Select,
  TextArea,
  TextInput,
  TextLink,
  Toolbar,
  useToast,
  type Column,
} from '../../../../../components/mist';
import { addToMap, addToMapRounded, mapNumber } from '../../../../../server/src/shared/numericMap';
import { isEnglishCatalogueLoaded, ui, uiText, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import type { FulfillmentShipment } from '../../../../../server/src/shared/mistFulfillment';
import {
  createShippingPlanAvailabilityIndex,
  readShippingPlans,
  shippingPlanLineAvailableQty,
  shippingPlanLineStats,
  shippingPlanReadiness,
  type FulfillmentShippingPlan,
  type ShippingPlanAvailabilityIndex,
} from '../../../../../server/src/shared/mistShippingPlan';
import { isDomesticOrder, shipmentTradeScopeConflict } from '../../../../../server/src/shared/mistDomesticTrade';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { relationHoldReason } from '../../../../../server/src/shared/mistRelationHold';
import { isLineClosed, lineShipLimit } from '../../../../../server/src/shared/mistOrderClosure';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { useMistWorkspace } from '../../runtime/workspace';
import { useOptionalMistSession } from '../../runtime/auth';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
import { FailureNotice } from '../../runtime/FailureNotice';
import { OptionInput } from '../OptionInput';
import { DISCHARGE_AIRPORTS, DISCHARGE_PORTS } from '../../runtime/tradeOptions';
import { emptyOption, today } from './fulfillmentKit';
import { useUnsavedGuard } from './useUnsavedGuard';
import { isRevisionConflictError } from './useRevisionLock';
import { isOrderWritableInScope } from './PricingPage';

export type ShippingPlanConvertDraft = {
  shippingPlanId: string;
  lines: Array<{ orderId: string; lineId: string; productionId?: string; quantity: number }>;
  plannedDate: string;
  consignee: string;
  portOfDischarge: string;
  mode?: 'sea' | 'air';
  note: string;
};

type PlanStateFilter = 'planned' | 'converted' | 'cancelled' | 'all';
type EditorLine = { key: string; orderId: string; lineId: string; productionId?: string; quantity: number | string; note: string };

const round4 = (n: number) => Math.round(n * 10000) / 10000;
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

const CONTINUOUS_PLAN_UNITS = new Set(['米', '码', '公斤']);
function requiresIntegerGarmentQty(type: 'garment' | 'fabric' | undefined, unit: string | undefined): boolean {
  const u = (unit || '').trim();
  if (type === 'garment') return u !== '打';
  return !CONTINUOUS_PLAN_UNITS.has(u);
}

export function hasMoreThan4Decimals(raw: number | string): boolean {
  const s = String(raw).trim();
  if (!s) return false;
  const num = Number(s);
  if (!Number.isFinite(num) || Math.round(num * 10000) <= 0) return true;
  const m = /^[+-]?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(s);
  if (!m) return true;
  const intPart = m[1] || '';
  const fracPart = m[2] ?? m[3] ?? '';
  const exp = m[4] ? Number(m[4]) : 0;
  if (!Number.isSafeInteger(exp)) return true;
  const digits = `${intPart}${fracPart}`;
  const trimmed = digits.replace(/0+$/, '');
  if (!trimmed) return true;
  const removedRight = digits.length - trimmed.length;
  return Math.max(0, fracPart.length - removedRight - exp) > 4;
}

type ShippingPlanIndex = {
  ordersById: Map<string, MistState['orders'][number]>;
  orderLinesById: Map<string, MistState['orderLines'][number]>;
  customersById: Map<string, MistState['customers'][number]>;
  productionsById: Map<string, MistState['productions'][number]>;
  activeProductionsByLineId: Map<string, MistState['productions'][number][]>;
  activePurchasesByLineId: Map<string, MistState['fulfillment']['purchases'][number][]>;
  shipmentsById: Map<string, FulfillmentShipment>;
  activeShippedByLineId: Map<string, number>;
  departedByLineId: Map<string, number>;
  plannedByLineId: Map<string, number>;
  plannedByPlanAndLine: Map<string, number>;
  availability: ShippingPlanAvailabilityIndex | null;
};

function buildShippingPlanIndex(state: MistState | null): ShippingPlanIndex {
  const ordersById = new Map<string, MistState['orders'][number]>();
  const orderLinesById = new Map<string, MistState['orderLines'][number]>();
  const customersById = new Map<string, MistState['customers'][number]>();
  const productionsById = new Map<string, MistState['productions'][number]>();
  const activeProductionsByLineId = new Map<string, MistState['productions'][number][]>();
  const activePurchasesByLineId = new Map<string, MistState['fulfillment']['purchases'][number][]>();
  const shipmentsById = new Map<string, FulfillmentShipment>();
  const activeShippedByLineId = new Map<string, number>();
  const departedByLineId = new Map<string, number>();
  const plannedByLineId = new Map<string, number>();
  const plannedByPlanAndLine = new Map<string, number>();
  if (!state) {
    return {
      ordersById,
      orderLinesById,
      customersById,
      productionsById,
      activeProductionsByLineId,
      activePurchasesByLineId,
      shipmentsById,
      activeShippedByLineId,
      departedByLineId,
      plannedByLineId,
      plannedByPlanAndLine,
      availability: null,
    };
  }
  for (const o of state.orders) {
    if (!ordersById.has(o.id)) ordersById.set(o.id, o);
  }
  for (const l of state.orderLines) {
    if (!orderLinesById.has(l.id)) orderLinesById.set(l.id, l);
  }
  for (const c of state.customers) {
    if (!customersById.has(c.id)) customersById.set(c.id, c);
  }
  for (const p of state.productions) {
    if (!productionsById.has(p.id)) productionsById.set(p.id, p);
    if (!p.closed) {
      const list = activeProductionsByLineId.get(p.lineId);
      if (list) list.push(p);
      else activeProductionsByLineId.set(p.lineId, [p]);
    }
  }
  const f = state.fulfillment;
  for (const po of f?.purchases || []) {
    if (po.state === 'cancelled') continue;
    const list = activePurchasesByLineId.get(po.lineId);
    if (list) list.push(po);
    else activePurchasesByLineId.set(po.lineId, [po]);
  }
  for (const s of f?.shipments || []) {
    if (!shipmentsById.has(s.id)) shipmentsById.set(s.id, s);
    if (s.state === 'cancelled') continue;
    const isDeparted = s.state === 'departed';
    for (const l of s.lines) {
      addToMap(activeShippedByLineId, l.lineId, l.quantity);
      if (isDeparted) addToMap(departedByLineId, l.lineId, l.quantity);
    }
  }
  for (const plan of readShippingPlans(state)) {
    if (plan.state !== 'planned') continue;
    for (const l of plan.lines) {
      addToMap(plannedByLineId, l.lineId, l.quantity);
      const plKey = `${plan.id}\0${l.lineId}`;
      addToMap(plannedByPlanAndLine, plKey, l.quantity);
    }
  }
  return {
    ordersById,
    orderLinesById,
    customersById,
    productionsById,
    activeProductionsByLineId,
    activePurchasesByLineId,
    shipmentsById,
    activeShippedByLineId,
    departedByLineId,
    plannedByLineId,
    plannedByPlanAndLine,
    availability: createShippingPlanAvailabilityIndex(state),
  };
}

function factoriesForLineIndexed(index: ShippingPlanIndex, lineId: string, productionId?: string): string[] {
  const names = new Set<string>();
  const branches = index.activeProductionsByLineId.get(lineId);
  if (branches) {
    for (const prod of branches) {
      if ((!productionId || prod.id === productionId) && prod.factory) {
        names.add(prod.factory);
      }
    }
  }
  if (!productionId) {
    const purchases = index.activePurchasesByLineId.get(lineId);
    if (purchases) {
      for (const po of purchases) {
        if (po.supplier) names.add(po.supplier);
      }
    }
  }
  return [...names];
}

function factoriesForPlanIndexed(index: ShippingPlanIndex, plan: FulfillmentShippingPlan): string[] {
  const names = new Set<string>();
  for (const line of plan.lines) {
    for (const f of factoriesForLineIndexed(index, line.lineId, line.productionId)) names.add(f);
  }
  return [...names];
}

function lineStatsIndexed(index: ShippingPlanIndex, lineId: string, excludePlanId?: string) {
  const line = index.orderLinesById.get(lineId);
  const order = line ? index.ordersById.get(line.orderId) : undefined;
  const ordered = line ? round4(line.qty) : 0;
  const limit = line ? round4(lineShipLimit(line, order?.governance?.contract).limit) : 0;
  const shipped = round4(mapNumber(index.activeShippedByLineId, lineId));
  const departed = round4(mapNumber(index.departedByLineId, lineId));
  const totalPlanned = mapNumber(index.plannedByLineId, lineId);
  const excludedPlanned = excludePlanId ? mapNumber(index.plannedByPlanAndLine, `${excludePlanId}\0${lineId}`) : 0;
  const planned = round4(Math.max(0, totalPlanned - excludedPlanned));
  const remaining = round4(Math.max(0, limit - shipped - planned));
  const remainingOrdered = round4(Math.max(0, ordered - shipped - planned));
  return { ordered, limit, shipped, departed, planned, remaining, remainingOrdered };
}

type PlanDerived = {
  factories: string[];
  factorySet: Set<string>;
  orderIds: string[];
  domestic: boolean;
  qtyText: string;
  poCodes: string[];
  searchText: string;
  shipment?: FulfillmentShipment;
  readiness?: ReturnType<typeof shippingPlanReadiness>;
};

function orderPoNumber(order: MistState['orders'][number] | undefined): string {
  const contract = order?.governance?.contract;
  return contract?.kind === 'external' && contract.poNumber ? contract.poNumber : '';
}

function isApprovedOpenExternalOrder(order: MistState['orders'][number]): boolean {
  if (order.governance?.contract?.kind === 'internal') return false;
  if (order.governance?.status !== 'approved') return false;
  if (['已取消', '已作废'].includes(order.state)) return false;
  if ((order.governance as { cancellation?: { status?: string } } | undefined)?.cancellation?.status === 'approved') return false;
  return true;
}

type PoolRow = {
  lineId: string;
  orderId: string;
  orderCode: string;
  poNumber: string;
  customerId: string;
  customer: string;
  domestic: boolean;
  style: string;
  name: string;
  unit: string;
  due: string;
  note: string;
  factories: string[];
  factorySet: Set<string>;
  searchText: string;
  ordered: number;
  limit: number;
  available: number;
  shipped: number;
  planned: number;
  remaining: number;
  remainingOrdered: number;
};

export const PLAN_STATE_LABEL: Record<FulfillmentShippingPlan['state'], string> = {
  planned: '计划中',
  converted: '已转出运',
  cancelled: '已取消',
};

export function ShippingPlansPanel({
  domain,
  initialPlanId,
  initialCustomerId,
  initialOrderLineId,
  initialProductionId,
  business,
  canLogistics = false,
  onConvertToShipment,
  onOpenShipment,
  onOpenOrder,
}: {
  domain: 'garment' | 'fabric';
  initialPlanId?: string;
  initialCustomerId?: string;
  initialOrderLineId?: string;
  initialProductionId?: string;
  business: boolean;
  canLogistics?: boolean;
  onConvertToShipment: (draft: ShippingPlanConvertDraft) => void;
  onOpenShipment: (shipmentId: string) => void;
  onOpenOrder?: (orderId: string, customerId: string, lineId: string) => void;
}) {
  const locale = useInterfaceLanguage();
  isEnglishCatalogueLoaded();
  const canPlan = business || canLogistics;
  const canConvertToShipment = business;
  const { state, workspace, run, saving, pending, pendingCreate, getLiveRevision } = useMistWorkspace();
  const session = useOptionalMistSession();
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const toast = useToast();
  const scopeKey = `${workspace?.id || ''}:${(workspace as { ownerId?: string } | null)?.ownerId || ''}:${session?.sessionKey || ''}:${session?.user?.id || ''}`;
  const [customerFilter, setCustomerFilter] = React.useState<string>(canReadCustomers && initialCustomerId ? initialCustomerId : 'all');
  const [factoryFilter, setFactoryFilter] = React.useState<string>('all');
  const [stateFilter, setStateFilter] = React.useState<PlanStateFilter>('planned');
  const [query, setQuery] = React.useState('');
  const [selectedLineIds, setSelectedLineIds] = React.useState<string[]>([]);
  const [selectionError, setSelectionError] = React.useState('');
  const [editorState, setEditorState] = React.useState<{
    plan?: FulfillmentShippingPlan;
    presetLines?: EditorLine[];
    openedRevision?: number;
  } | null>(null);
  const [cancelTarget, setCancelTarget] = React.useState<FulfillmentShippingPlan | null>(null);
  const [cancelReason, setCancelReason] = React.useState('');
  const [cancelBusy, setCancelBusy] = React.useState(false);
  const [cancelError, setCancelError] = React.useState('');
  const cancelBusyRef = React.useRef(false);
  const opEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const preselectedLineRef = React.useRef('');
  const appliedInitialPlanRef = React.useRef('');
  const renderedRevision = validRevision(workspace?.revision);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const activeScopeRef = React.useRef(scopeKey);
  const lastReceiptRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const cancelRevisionRef = React.useRef<number | undefined>(undefined);
  const prevLayoutScopeRef = React.useRef(scopeKey);

  React.useLayoutEffect(() => {
    renderedRevisionRef.current = renderedRevision;
    if (activeScopeRef.current !== scopeKey) {
      activeScopeRef.current = scopeKey;
      opEpochRef.current += 1;
      cancelBusyRef.current = false;
      cancelRevisionRef.current = undefined;
      lastReceiptRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
    }
    if (
      renderedRevision !== undefined &&
      consumedRevisionRef.current !== undefined &&
      renderedRevision > consumedRevisionRef.current
    ) {
      consumedRevisionRef.current = undefined;
    }
  }, [scopeKey, renderedRevision]);
  const computeLiveRevision = () => {
    const liveGetter = validRevision(getLiveRevision?.());
    const fromWorkspace = renderedRevisionRef.current !== undefined && liveGetter !== undefined
      ? Math.max(renderedRevisionRef.current, liveGetter)
      : (liveGetter ?? renderedRevisionRef.current);
    const fromReceipt = lastReceiptRevisionRef.current;
    const candidate = fromWorkspace !== undefined && fromReceipt !== undefined
      ? Math.max(fromWorkspace, fromReceipt)
      : (fromReceipt ?? fromWorkspace);
    const consumed = consumedRevisionRef.current;
    if (candidate !== undefined && consumed !== undefined && candidate <= consumed) return undefined;
    return candidate;
  };
  const noteReceiptRevision = (result: unknown, usedRevision: number | undefined) => {
    const rev = validRevision((result as { revision?: unknown } | null | undefined)?.revision);
    if (rev !== undefined) {
      if (consumedRevisionRef.current !== undefined && rev > consumedRevisionRef.current) {
        consumedRevisionRef.current = undefined;
      }
      lastReceiptRevisionRef.current = lastReceiptRevisionRef.current === undefined
        ? rev
        : Math.max(lastReceiptRevisionRef.current, rev);
      return;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined
        ? usedRevision
        : Math.max(consumedRevisionRef.current, usedRevision);
    }
  };
  const openEditor = (next: { plan?: FulfillmentShippingPlan; presetLines?: EditorLine[] }) => {
    setEditorState({ ...next, openedRevision: computeLiveRevision() });
  };
  const openCancelDialog = (plan: FulfillmentShippingPlan) => {
    cancelRevisionRef.current = computeLiveRevision();
    setCancelTarget(plan);
    setCancelReason('');
    setCancelError('');
  };

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  React.useLayoutEffect(() => {
    if (prevLayoutScopeRef.current === scopeKey) return;
    prevLayoutScopeRef.current = scopeKey;
    cancelBusyRef.current = false;
    cancelRevisionRef.current = undefined;
    setCancelBusy(false);
    setCustomerFilter(canReadCustomers && initialCustomerId ? initialCustomerId : 'all');
    setFactoryFilter('all');
    setStateFilter('planned');
    setQuery('');
    setSelectedLineIds([]);
    setSelectionError('');
    setEditorState(null);
    setCancelTarget(null);
    setCancelReason('');
    setCancelError('');
    preselectedLineRef.current = '';
    appliedInitialPlanRef.current = '';
  }, [scopeKey, initialCustomerId]);

  React.useEffect(() => {
    if (canReadCustomers && initialCustomerId && !initialPlanId) setCustomerFilter(initialCustomerId);
  }, [canReadCustomers, initialCustomerId, initialPlanId]);
  React.useEffect(() => {
    if (!canReadCustomers && customerFilter !== 'all') setCustomerFilter('all');
  }, [canReadCustomers, customerFilter]);
  React.useEffect(() => {
    if (!canReadSuppliers && factoryFilter !== 'all') setFactoryFilter('all');
  }, [canReadSuppliers, factoryFilter]);

  React.useEffect(() => {
    setSelectedLineIds([]);
    setSelectionError('');
  }, [domain]);

  const hasPending = Boolean(pending || pendingCreate);
  const locked = saving || hasPending;
  const planIndex = React.useMemo(() => buildShippingPlanIndex(state), [state]);
  const allPlans = React.useMemo(
    () => readShippingPlans(state).filter(p => p.domain === domain),
    [state, domain],
  );
  React.useEffect(() => {
    if (!initialPlanId) {
      appliedInitialPlanRef.current = '';
      return;
    }
    if (appliedInitialPlanRef.current === initialPlanId) return;
    const targetPlan = allPlans.find(p => p.id === initialPlanId);
    if (!targetPlan) return;
    appliedInitialPlanRef.current = initialPlanId;
    setStateFilter(targetPlan.state);
    setCustomerFilter('all');
    setFactoryFilter('all');
    setQuery('');
  }, [initialPlanId, allPlans]);
  const displayCustomer = (name?: string) => canReadCustomers ? (name || '') : (name ? uiText('已隐藏') : '');
  const hiddenCounterparties = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskPlanText = React.useCallback(
    (raw?: string) => (raw && hiddenCounterparties.length ? replaceHiddenCounterpartyNames(raw, hiddenCounterparties) : (raw || '')),
    [hiddenCounterparties],
  );
  const stripHiddenForSearch = React.useCallback(
    (raw?: string) => stripHiddenCounterpartyNames(raw, hiddenCounterparties, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [hiddenCounterparties, canReadCustomers, canReadSuppliers],
  );
  const maskConsignee = React.useCallback((raw?: string) => {
    if (!raw) return '';
    if (!canReadCustomers) return uiText('已隐藏');
    const locMasked = maskSupplierLocation(raw, state, canReadSuppliers);
    return locMasked === uiText('已隐藏') ? locMasked : maskPlanText(locMasked);
  }, [canReadCustomers, canReadSuppliers, state, maskPlanText]);
  const maskPort = React.useCallback((raw?: string) => {
    if (!raw) return '';
    const locMasked = maskSupplierLocation(raw, state, canReadSuppliers);
    return locMasked === uiText('已隐藏') ? locMasked : maskPlanText(locMasked);
  }, [canReadSuppliers, state, maskPlanText]);
  const meId = session?.user?.id || '';
  const access = workspace?.access;
  const planMeta = React.useMemo(() => {
    const planDerivedById = new Map<string, PlanDerived>();
    let pendingCount = 0;
    let convertedCount = 0;
    if (!state) return { planDerivedById, pendingCount, convertedCount };
    for (const plan of allPlans) {
      if (plan.state === 'planned') pendingCount += 1;
      else if (plan.state === 'converted') convertedCount += 1;
      const factories = canReadSuppliers ? factoriesForPlanIndexed(planIndex, plan) : [];
      const factorySet = new Set(factories);
      const orderIdSet = new Set<string>();
      const unitTotals = new Map<string, number>();
      const orderTextParts: string[] = [];
      for (const l of plan.lines) {
        orderIdSet.add(l.orderId);
        const o = planIndex.ordersById.get(l.orderId);
        const ol = planIndex.orderLinesById.get(l.lineId);
        const unit = ol?.unit || '';
        addToMapRounded(unitTotals, unit, l.quantity, 4);
        orderTextParts.push(`${o?.code || ''} ${orderPoNumber(o)} ${ol?.style || ''} ${ol?.name || ''}`);
      }
      const orderIds = [...orderIdSet];
      const qtyText = [...unitTotals.entries()].map(([u, q]) => `${q} ${uiUnit(u)}`.trim()).join(' + ');
      const poCodes = orderIds
        .map(id => {
          const o = planIndex.ordersById.get(id);
          return orderPoNumber(o) || o?.code || '';
        })
        .filter(Boolean);
      const maskedSearchConsignee = canReadCustomers && plan.consignee ? maskSupplierLocation(plan.consignee, state, canReadSuppliers) : '';
      const searchConsignee = maskedSearchConsignee && maskedSearchConsignee !== uiText('已隐藏') && maskedSearchConsignee !== '已隐藏'
        ? stripHiddenForSearch(maskedSearchConsignee)
        : '';
      const maskedSearchPort = plan.portOfDischarge ? maskSupplierLocation(plan.portOfDischarge, state, canReadSuppliers) : '';
      const searchPort = maskedSearchPort && maskedSearchPort !== uiText('已隐藏') && maskedSearchPort !== '已隐藏'
        ? stripHiddenForSearch(maskedSearchPort)
        : '';
      const searchText = `${plan.code} ${canReadCustomers ? plan.customer : ''} ${searchConsignee} ${searchPort} ${factories.join(' ')} ${stripHiddenForSearch(orderTextParts.join(' '))} ${stripHiddenForSearch(plan.note || '')}`.toLowerCase();
      const domestic = plan.lines.some(l => isDomesticOrder(planIndex.ordersById.get(l.orderId)));
      planDerivedById.set(plan.id, {
        factories,
        factorySet,
        orderIds,
        domestic,
        qtyText,
        poCodes,
        searchText,
        shipment: plan.shipmentId ? planIndex.shipmentsById.get(plan.shipmentId) : undefined,
        readiness: plan.state === 'planned' ? shippingPlanReadiness(state, plan, planIndex.availability ?? undefined) : undefined,
      });
    }
      return { planDerivedById, pendingCount, convertedCount };
  }, [state, allPlans, planIndex, canReadSuppliers, canReadCustomers, stripHiddenForSearch]);

  // 待发余量池：当前数据视野内、当前板块所有未排清的已批准外部订单条目
  const { allPoolRows, poolRowByLineId } = React.useMemo(() => {
    if (!state) return { allPoolRows: [] as PoolRow[], poolRowByLineId: new Map<string, PoolRow>() };
    const rows: PoolRow[] = [];
    for (const line of state.orderLines) {
      if (isLineClosed(line)) continue;
      const order = planIndex.ordersById.get(line.orderId);
      if (!order || order.type !== domain || !isApprovedOpenExternalOrder(order)) continue;
      if (canPlan && !isOrderWritableInScope(order, state, access, meId)) continue;
      const stats = lineStatsIndexed(planIndex, line.id);
      if (stats.remainingOrdered <= 0) continue;
      const extra = line as { due?: string; note?: string };
      const poNumber = orderPoNumber(order);
      const factories = canReadSuppliers ? factoriesForLineIndexed(planIndex, line.id) : [];
      const note = extra.note || '';
      rows.push({
        lineId: line.id,
        orderId: order.id,
        orderCode: order.code,
        poNumber,
        customerId: order.customerId,
        customer: order.customer,
        domestic: isDomesticOrder(order),
        style: line.style,
        name: line.name,
        unit: line.unit || '',
        due: extra.due || order.due || '',
        note,
        factories,
        factorySet: new Set(factories),
        searchText: `${canReadCustomers ? order.customer : ''} ${order.code} ${stripHiddenForSearch(poNumber)} ${stripHiddenForSearch(line.style)} ${stripHiddenForSearch(line.name)} ${factories.join(' ')} ${stripHiddenForSearch(note)}`.toLowerCase(),
        ordered: stats.ordered,
        limit: stats.limit,
        available: shippingPlanLineAvailableQty(state, line.id, undefined, planIndex.availability ?? undefined),
        shipped: stats.shipped,
        planned: stats.planned,
        remaining: stats.remaining,
        remainingOrdered: stats.remainingOrdered,
      });
    }
    rows.sort((a, b) => (a.due || '9999-12-31').localeCompare(b.due || '9999-12-31') || a.orderCode.localeCompare(b.orderCode));
    const byLineId = new Map<string, PoolRow>();
    for (const row of rows) byLineId.set(row.lineId, row);
      return { allPoolRows: rows, poolRowByLineId: byLineId };
  }, [state, domain, planIndex, canPlan, access, meId, canReadSuppliers, canReadCustomers, stripHiddenForSearch]);

  const customerOptions = React.useMemo(() => {
    if (!canReadCustomers) return [{ value: 'all', label: '全部客户' }];
    const map = new Map<string, string>();
    for (const p of allPlans) map.set(p.customerId, p.customer);
    for (const r of allPoolRows) map.set(r.customerId, r.customer);
    if (initialCustomerId && !map.has(initialCustomerId)) {
      const c = planIndex.customersById.get(initialCustomerId);
      if (c) map.set(c.id, c.name);
    }
    return [
      { value: 'all', label: '全部客户' },
      ...[...map.entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([value, label]) => ({ value, label, preserveLabel: true })),
    ];
  }, [allPlans, allPoolRows, initialCustomerId, planIndex.customersById, canReadCustomers]);

  const factoryOptions = React.useMemo(() => {
    if (!canReadSuppliers) return [{ value: 'all', label: '全部工厂' }];
    const names = new Set<string>();
    for (const p of allPlans) {
      const derived = planMeta.planDerivedById.get(p.id);
      if (derived) for (const f of derived.factories) names.add(f);
    }
    for (const r of allPoolRows) for (const f of r.factories) names.add(f);
    return [
      { value: 'all', label: '全部工厂' },
      ...[...names].sort().map(name => ({ value: name, label: name, preserveLabel: true })),
    ];
  }, [allPlans, allPoolRows, planMeta.planDerivedById, canReadSuppliers]);

  const needle = query.trim().toLowerCase();

  const filteredPlans = React.useMemo(() => {
    if (!state) return [];
    return allPlans
      .filter(plan => {
        if (stateFilter !== 'all' && plan.state !== stateFilter) return false;
        if (canReadCustomers && customerFilter !== 'all' && plan.customerId !== customerFilter) return false;
        const derived = planMeta.planDerivedById.get(plan.id);
        if (!derived) return false;
        if (canReadSuppliers && factoryFilter !== 'all' && !derived.factorySet.has(factoryFilter)) return false;
        if (needle && !derived.searchText.includes(needle)) return false;
        return true;
      })
      .sort((a, b) => a.targetDate.localeCompare(b.targetDate) || a.code.localeCompare(b.code));
  }, [allPlans, stateFilter, customerFilter, factoryFilter, canReadCustomers, canReadSuppliers, needle, state, planMeta.planDerivedById]);

  const filteredPool = React.useMemo(() => {
    return allPoolRows.filter(row => {
      if (canReadCustomers && customerFilter !== 'all' && row.customerId !== customerFilter) return false;
      if (canReadSuppliers && factoryFilter !== 'all' && !row.factorySet.has(factoryFilter)) return false;
      if (needle && !row.searchText.includes(needle)) return false;
      return true;
    });
  }, [allPoolRows, customerFilter, factoryFilter, canReadCustomers, canReadSuppliers, needle]);

  const selectedLineIdSet = React.useMemo(() => new Set(selectedLineIds), [selectedLineIds]);

  const togglePoolRow = (lineId: string, checked: boolean) => {
    setSelectionError('');
    setSelectedLineIds(prev => (checked ? [...new Set([...prev, lineId])] : prev.filter(id => id !== lineId)));
  };

  React.useEffect(() => {
    if (!business || !initialOrderLineId || preselectedLineRef.current === initialOrderLineId) return;
    if (!poolRowByLineId.has(initialOrderLineId)) return;
    preselectedLineRef.current = initialOrderLineId;
    setSelectedLineIds(prev => (prev.includes(initialOrderLineId) ? prev : [...prev, initialOrderLineId]));
  }, [business, initialOrderLineId, poolRowByLineId]);

  const focusedPoolRow = initialOrderLineId ? poolRowByLineId.get(initialOrderLineId) : undefined;
  const focusedLine = initialOrderLineId ? planIndex.orderLinesById.get(initialOrderLineId) : undefined;
  const focusedOrder = focusedLine ? planIndex.ordersById.get(focusedLine.orderId) : undefined;
  const focusedLineStats = initialOrderLineId && focusedLine ? lineStatsIndexed(planIndex, initialOrderLineId) : undefined;
  const focusedExistingPlans = React.useMemo(() => {
    if (!initialOrderLineId) return [];
    return allPlans.filter(p => p.state !== 'cancelled' && p.lines.some(l => l.lineId === initialOrderLineId));
  }, [allPlans, initialOrderLineId]);
  const focusedPlanIdSet = React.useMemo(() => new Set(focusedExistingPlans.map(p => p.id)), [focusedExistingPlans]);

  const buildPresetLine = (row: PoolRow, idx: number): EditorLine => {
    const branches = planIndex.activeProductionsByLineId.get(row.lineId) || [];
    const matchedProductionId =
      row.lineId === initialOrderLineId && initialProductionId && branches.some(b => b.id === initialProductionId)
        ? initialProductionId
        : branches.length === 1
          ? branches[0].id
          : undefined;
    const orderType = planIndex.ordersById.get(row.orderId)?.type ?? domain;
    const presetQty = requiresIntegerGarmentQty(orderType, row.unit)
      ? Math.floor(row.remainingOrdered)
      : row.remainingOrdered;
    return {
      key: `preset-${idx}-${row.lineId}`,
      orderId: row.orderId,
      lineId: row.lineId,
      ...(matchedProductionId ? { productionId: matchedProductionId } : {}),
      quantity: presetQty,
      note: '',
    };
  };

  const openPlanFromSelection = () => {
    const picked = allPoolRows.filter(row => selectedLineIdSet.has(row.lineId));
    if (!picked.length) return;
    if (new Set(picked.map(r => r.customerId)).size > 1) {
      setSelectionError('不同客户的订单不能合并到同一出运计划，请先按单一客户勾选');
      return;
    }
    if (new Set(picked.map(r => r.domestic)).size > 1) {
      setSelectionError('外贸出口与国内贸易订单不能合并到同一出运计划');
      return;
    }
    setSelectionError('');
    const presetLines: EditorLine[] = picked.map((row, idx) => buildPresetLine(row, idx));
    openEditor({ presetLines });
  };

  const cancelUnsaved = useUnsavedGuard({ dirty: Boolean(state) && canPlan && !hasPending && !!cancelTarget && cancelReason.trim().length > 0 });
  React.useEffect(() => {
    if (canPlan || cancelBusy || cancelBusyRef.current || saving || hasPending) return;
    cancelUnsaved.release();
    cancelRevisionRef.current = undefined;
    setEditorState(null);
    setCancelTarget(null);
    setCancelReason('');
    setCancelError('');
  }, [canPlan, cancelBusy, saving, hasPending]);
  React.useEffect(() => {
    if (state || cancelBusy || cancelBusyRef.current || saving) return;
    cancelUnsaved.release();
    cancelRevisionRef.current = undefined;
    setEditorState(null);
    setCancelTarget(null);
    setCancelReason('');
    setCancelError('');
  }, [state, cancelBusy, saving]);
  const requestCloseCancel = () => {
    if (cancelBusy || cancelBusyRef.current) return;
    cancelUnsaved.guard(() => {
      cancelRevisionRef.current = undefined;
      setCancelTarget(null);
      setCancelReason('');
      setCancelError('');
    });
  };
  const confirmCancelPlan = async () => {
    if (!cancelTarget || cancelBusy || cancelBusyRef.current || locked) return;
    if (!canPlan) {
      setCancelError('没有取消出运计划的权限');
      return;
    }
    if (!cancelReason.trim()) {
      setCancelError('请填写取消原因');
      return;
    }
    const epoch = opEpochRef.current;
    const capturedScope = activeScopeRef.current;
    const expectedRevision = validRevision(cancelRevisionRef.current);
    const isCurrent = () => mountedRef.current && opEpochRef.current === epoch && activeScopeRef.current === capturedScope;
    cancelBusyRef.current = true;
    setCancelBusy(true);
    setCancelError('');
    cancelUnsaved.release();
    try {
      const command = {
        type: 'fulfillment.shippingPlans.cancel' as const,
        payload: { id: cancelTarget.id, reason: cancelReason.trim() },
      };
      const receipt = await (expectedRevision !== undefined ? run(command, { expectedRevision }) : run(command));
      if (!isCurrent()) return;
      noteReceiptRevision(receipt, expectedRevision);
      cancelRevisionRef.current = undefined;
      toast(uiText('出运计划已取消'));
      setCancelTarget(null);
      setCancelReason('');
    } catch (e) {
      if (!isCurrent()) return;
      if (isRevisionConflictError(e)) {
        consumedRevisionRef.current = undefined;
        const refreshed = computeLiveRevision();
        if (refreshed !== undefined) cancelRevisionRef.current = refreshed;
      }
      cancelUnsaved.restore();
      setCancelError(e instanceof Error ? e.message : '取消失败');
    } finally {
      if (opEpochRef.current === epoch && activeScopeRef.current === capturedScope) {
        cancelBusyRef.current = false;
      }
      if (isCurrent()) {
        setCancelBusy(false);
      }
    }
  };

  const firstPlannedId = filteredPlans.find(p => p.state === 'planned')?.id;
  const allFilteredDomestic = filteredPlans.length > 0 && filteredPlans.every(p => !!planMeta.planDerivedById.get(p.id)?.domestic);
  const hasDomesticPlan = filteredPlans.some(p => !!planMeta.planDerivedById.get(p.id)?.domestic);
  const planColumns: Column<FulfillmentShippingPlan>[] = [
    {
      key: 'code',
      header: '计划号 / 客户',
      width: 'minmax(160px,1.4fr)',
      render: plan => (
        <div className="mist-col" style={{ gap: 2 }}>
          <Mono>{plan.code}</Mono>
          <small className="mist-muted">{displayCustomer(plan.customer)}</small>
        </div>
      ),
    },
    {
      key: 'consignee',
      header: '拟发收货方',
      width: 'minmax(130px,1.1fr)',
      render: plan => <span>{plan.consignee ? maskConsignee(plan.consignee) : uiText('待定')}</span>,
    },
    {
      key: 'targetDate',
      header: allFilteredDomestic ? '目标发货日' : hasDomesticPlan ? '目标发货 / 船期' : '目标船期',
      width: '112px',
      render: plan => <Mono>{plan.targetDate}</Mono>,
    },
    {
      key: 'port',
      header: allFilteredDomestic ? '目的地' : hasDomesticPlan ? '目的地 / 目的港' : '目的港',
      width: 'minmax(120px,1fr)',
      hideOnMobile: true,
      render: plan => {
        const isDom = !!planMeta.planDerivedById.get(plan.id)?.domestic;
        return (
          <div className="mist-col" style={{ gap: 2 }}>
            <span>{plan.portOfDischarge ? maskPort(plan.portOfDischarge) : uiText(isDom ? '待定' : 'FOB 待定')}</span>
            {isDom
              ? <small className="mist-muted">{uiText('国内物流')}</small>
              : plan.mode && <small className="mist-muted">{uiText(plan.mode === 'air' ? '空运' : '海运')}</small>}
          </div>
        );
      },
    },
    {
      key: 'factories',
      header: '涉及工厂',
      width: 'minmax(120px,1fr)',
      hideOnMobile: true,
      render: plan => {
        if (!canReadSuppliers) return <span className="mist-muted">{uiText('已隐藏')}</span>;
        const list = planMeta.planDerivedById.get(plan.id)?.factories || [];
        return <span className="mist-muted">{list.length ? list.join(locale === 'en-US' ? ', ' : '、') : '—'}</span>;
      },
    },
    {
      key: 'summary',
      header: '明细与总量',
      width: 'minmax(150px,1.3fr)',
      render: plan => {
        const derived = planMeta.planDerivedById.get(plan.id);
        const orderCount = derived?.orderIds.length ?? 0;
        const qtyText = derived?.qtyText || '';
        const poCodes = derived?.poCodes || [];
        return (
          <div className="mist-col" style={{ gap: 2 }}>
            <span>{ui`${orderCount} 单 · ${plan.lines.length} 行 · ${qtyText}`}</span>
            {!!poCodes.length && <small className="mist-muted">{poCodes.slice(0, 3).join(locale === 'en-US' ? ', ' : '、')}{poCodes.length > 3 ? '…' : ''}</small>}
          </div>
        );
      },
    },
    {
      key: 'readiness',
      header: '状态与就绪度',
      width: '132px',
      render: plan => {
        const derived = planMeta.planDerivedById.get(plan.id);
        if (!derived) return null;
        if (plan.state !== 'planned') {
          const shp = derived.shipment;
          return (
            <div className="mist-col" style={{ gap: 4, alignItems: 'flex-start' }}>
              <Pill tone={plan.state === 'converted' ? 'ok' : 'neutral'}>{uiText(PLAN_STATE_LABEL[plan.state])}</Pill>
              {shp && <TextLink onClick={() => onOpenShipment(shp.id)}>{shp.code}</TextLink>}
            </div>
          );
        }
        const ready = derived.readiness ?? { ready: false, readyLines: 0, totalLines: 0, label: '生产中' };
        return (
          <div className="mist-col" style={{ gap: 2, alignItems: 'flex-start' }}>
            <Pill tone={ready.ready ? 'ok' : ready.readyLines > 0 ? 'accent' : 'warn'}>{uiText(ready.label)}</Pill>
            <small className="mist-muted">{ui`${ready.readyLines}/${ready.totalLines} 行就绪`}</small>
          </div>
        );
      },
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      width: '280px',
      render: plan => (
        <span className="mist-row" style={{ justifyContent: 'flex-end', gap: 6, flexWrap: 'wrap' }}>
          {plan.state === 'planned' && canPlan && (
            <>
              <Button size="sm" variant="quiet" icon={Pencil} disabled={locked} title={locked ? uiText('正在保存，请稍候') : undefined} onClick={() => openEditor({ plan })}>
                {uiText('编辑')}
              </Button>
              <Button size="sm" variant="quiet" icon={X} disabled={locked} title={locked ? uiText('正在保存，请稍候') : undefined} onClick={() => openCancelDialog(plan)}>
                {uiText('取消计划')}
              </Button>
              <Button
                size="sm"
                icon={ArrowRight}
                disabled={locked || !canConvertToShipment}
                title={locked ? uiText('正在保存，请稍候') : !canConvertToShipment ? uiText('由业务员发起转正式出运') : undefined}
                data-ai-guide={canConvertToShipment && plan.id === firstPlannedId ? 'shipping-plans.convert' : undefined}
                data-ai-guide-label={canConvertToShipment && plan.id === firstPlannedId ? uiText('转正式出运办理') : undefined}
                onClick={() => {
                  if (!canConvertToShipment) return;
                  onConvertToShipment({
                    shippingPlanId: plan.id,
                    lines: plan.lines.map(l => ({
                      orderId: l.orderId,
                      lineId: l.lineId,
                      ...(l.productionId ? { productionId: l.productionId } : {}),
                      quantity: l.quantity,
                    })),
                    plannedDate: plan.targetDate,
                    consignee: plan.consignee || '',
                    portOfDischarge: plan.portOfDischarge || '',
                    ...(plan.mode ? { mode: plan.mode } : {}),
                    note: plan.note || '',
                  });
                }}
              >
                {uiText('转正式出运办理')}
              </Button>
            </>
          )}
          {plan.state === 'converted' && plan.shipmentId && (
            <Button size="sm" variant="quiet" icon={Ship} onClick={() => onOpenShipment(plan.shipmentId!)}>
              {uiText('查看出运单')}
            </Button>
          )}
        </span>
      ),
    },
  ];

  const poolColumns: Column<PoolRow>[] = [
    ...(canPlan
      ? [
          {
            key: 'select',
            header: '',
            width: '40px',
            render: (row: PoolRow) => (
              <Checkbox
                label={<span className="mist-sr-only">{ui`勾选 ${row.orderCode} ${row.style}`}</span>}
                checked={selectedLineIdSet.has(row.lineId)}
                onChange={checked => togglePoolRow(row.lineId, checked)}
              />
            ),
          },
        ]
      : []),
    {
      key: 'order',
      header: '客户 / PO / 订单',
      width: 'minmax(160px,1.4fr)',
      render: row => (
        <div className="mist-col" style={{ gap: 2 }}>
          <span>{displayCustomer(row.customer)}</span>
          <small className="mist-muted">
            {row.poNumber ? `${maskPlanText(row.poNumber)} · ` : ''}
            {onOpenOrder ? (
              <TextLink onClick={() => onOpenOrder(row.orderId, row.customerId, row.lineId)}>
                <Mono>{row.orderCode}</Mono>
              </TextLink>
            ) : (
              <Mono>{row.orderCode}</Mono>
            )}
          </small>
        </div>
      ),
    },
    {
      key: 'item',
      header: '款号与品名',
      width: 'minmax(150px,1.4fr)',
      render: row => (
        <div className="mist-col" style={{ gap: 2 }}>
          <span>{maskPlanText(row.style)} · {maskPlanText(row.name)}</span>
          {row.note && <small className="mist-muted">{maskPlanText(row.note)}</small>}
        </div>
      ),
    },
    {
      key: 'factory',
      header: '工厂',
      width: 'minmax(110px,1fr)',
      hideOnMobile: true,
      render: row => <span className="mist-muted">{!canReadSuppliers ? uiText('已隐藏') : (row.factories.length ? row.factories.join(locale === 'en-US' ? ', ' : '、') : '—')}</span>,
    },
    {
      key: 'ordered',
      header: '订单量',
      align: 'right',
      width: '92px',
      render: row => `${row.ordered} ${uiUnit(row.unit)}`.trim(),
    },
    {
      key: 'available',
      header: '已完工 / 可用',
      align: 'right',
      width: '104px',
      hideOnMobile: true,
      render: row => `${row.available} ${uiUnit(row.unit)}`.trim(),
    },
    {
      key: 'shipped',
      header: '已排正式出运',
      align: 'right',
      width: '104px',
      hideOnMobile: true,
      render: row => `${row.shipped} ${uiUnit(row.unit)}`.trim(),
    },
    {
      key: 'planned',
      header: '已编计划',
      align: 'right',
      width: '92px',
      render: row => `${row.planned} ${uiUnit(row.unit)}`.trim(),
    },
    {
      key: 'remaining',
      header: '剩余未排',
      align: 'right',
      width: '96px',
      render: row => <Mono>{row.remainingOrdered} {uiUnit(row.unit)}</Mono>,
    },
    {
      key: 'due',
      header: '条目交期',
      width: '108px',
      render: row => <Mono>{row.due || '—'}</Mono>,
    },
  ];

  const resetFilters = () => {
    setCustomerFilter('all');
    setFactoryFilter('all');
    setStateFilter('all');
    setQuery('');
  };

  if (!state) return null;

  return (
    <div className="mist-col" style={{ gap: 16 }}>
      <Toolbar>
        <SearchField value={query} onChange={setQuery} placeholder={uiText('搜索计划号、客户、PO 或款号')} />
        {canReadCustomers && <Dropdown<string> label={uiText('客户')} value={customerFilter} onChange={setCustomerFilter} options={customerOptions} />}
        {canReadSuppliers && <Dropdown<string> label={uiText('工厂')} value={factoryFilter} onChange={setFactoryFilter} options={factoryOptions} />}
        <Dropdown<PlanStateFilter>
          label={uiText('状态')}
          value={stateFilter}
          onChange={setStateFilter}
          options={[
            { value: 'planned', label: '计划中' },
            { value: 'converted', label: '已转出运' },
            { value: 'cancelled', label: '已取消' },
            { value: 'all', label: '全部' },
          ]}
        />
        {canPlan && (
          <Button variant={selectedLineIds.length > 0 ? undefined : 'primary'} icon={Plus} disabled={locked} title={locked ? uiText('正在保存，请稍候') : undefined} data-ai-guide="shipping-plans.create" data-ai-guide-label={uiText('新建出运计划')} onClick={() => openEditor({})}>
            {uiText('新建出运计划')}
          </Button>
        )}
      </Toolbar>

      {canPlan && focusedPoolRow && (
        <Banner
          variant="status"
          tone="accent"
          title={ui`已定位待排条目 · ${focusedPoolRow.orderCode} · ${maskPlanText(focusedPoolRow.style)}（可排 ${focusedPoolRow.remainingOrdered} ${uiUnit(focusedPoolRow.unit)}）`}
          preserveTitle
          actions={
            <Button
              size="sm"
              icon={Plus}
              disabled={locked}
              title={locked ? uiText('正在保存，请稍候') : undefined}
              onClick={() => openEditor({ presetLines: [buildPresetLine(focusedPoolRow, 0)] })}
            >
              {uiText('立即编入出运计划')}
            </Button>
          }
        />
      )}
      {initialOrderLineId && focusedLine && !focusedPoolRow && (
        <Banner
          variant="status"
          tone={focusedLineStats && focusedLineStats.remainingOrdered <= 0 ? 'ok' : 'neutral'}
          title={
            focusedLineStats && focusedLineStats.remainingOrdered <= 0
              ? ui`条目已全部排完 · ${focusedOrder?.code || ''} · ${maskPlanText(focusedLine.style)}`
              : ui`已定位条目 · ${focusedOrder?.code || ''} · ${maskPlanText(focusedLine.style)}`
          }
          preserveTitle
          preserveText
          actions={
            focusedExistingPlans.length > 0 && stateFilter !== 'all' && focusedExistingPlans.some(p => p.state !== stateFilter) ? (
              <Button size="sm" variant="quiet" onClick={() => setStateFilter('all')}>
                {uiText('查看关联计划')}
              </Button>
            ) : undefined
          }
        >
          {focusedExistingPlans.length > 0
            ? ui`关联计划：${focusedExistingPlans.map(p => p.code).join(locale === 'en-US' ? ', ' : '、')}`
            : uiText('当前没有未取消的出运计划')}
        </Banner>
      )}

      <Card>
        <CardHeader
          title={ui`已编排出运计划（${filteredPlans.length}）`}
          tools={
            <div className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <Pill tone={planMeta.pendingCount > 0 ? 'accent' : 'neutral'}>{ui`待转 ${planMeta.pendingCount}`}</Pill>
              {planMeta.convertedCount > 0 && <Pill tone="ok">{ui`已转 ${planMeta.convertedCount}`}</Pill>}
            </div>
          }
        />
        <DataTable
          ariaLabel={uiText('出运计划列表')}
          rows={filteredPlans}
          rowKey={p => p.id}
          selectedKey={
            (initialPlanId && filteredPlans.some(p => p.id === initialPlanId) ? initialPlanId : undefined)
            ?? (focusedPlanIdSet.size ? filteredPlans.find(p => focusedPlanIdSet.has(p.id))?.id : undefined)
          }
          columns={planColumns}
          density="comfy"
          minWidth={1280}
          empty={
            allPlans.length ? (
              <EmptyState
                icon={SearchX}
                title={uiText('没有符合条件的出运计划')}
                action={<Button onClick={resetFilters}>{uiText('清除筛选')}</Button>}
              />
            ) : (
              <EmptyState
                icon={CalendarClock}
                title={ui`还没有${uiText(domain === 'fabric' ? '面料' : '成衣')}出运计划`}
                action={canPlan ? <Button icon={Plus} disabled={locked} title={locked ? uiText('正在保存，请稍候') : undefined} onClick={() => openEditor({})}>{uiText('新建出运计划')}</Button> : undefined}
              />
            )
          }
        />
      </Card>

      <Card>
        <CardHeader
          title={ui`待发余量池（${filteredPool.length}）`}
          tools={
            canPlan && selectedLineIds.length > 0 ? (
              <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <span className="mist-muted">{ui`已选 ${selectedLineIds.length} 项`}</span>
                <Button size="sm" variant="quiet" onClick={() => { setSelectedLineIds([]); setSelectionError(''); }}>
                  {uiText('清空勾选')}
                </Button>
                <Button size="sm" variant="primary" icon={Plus} disabled={locked} title={locked ? uiText('正在保存，请稍候') : undefined} data-ai-guide="shipping-plans.create-selected" data-ai-guide-label={uiText('按已选条目新建出运计划')} onClick={openPlanFromSelection}>
                  {uiText('编入出运计划')}
                </Button>
              </div>
            ) : undefined
          }
        />
        {selectionError && (
          <div style={{ padding: '0 16px 12px' }}>
            <Banner tone="warn" title={uiText(selectionError)} />
          </div>
        )}
        <DataTable
          ariaLabel={uiText('待发余量池')}
          rows={filteredPool}
          rowKey={r => r.lineId}
          columns={poolColumns}
          density="comfy"
          minWidth={1220}
          empty={
            <EmptyState
              icon={SearchX}
              title={uiText('当前无未排清的已批准订单条目')}
            />
          }
        />
      </Card>

      {editorState && (
        <ShippingPlanEditorDialog
          state={state}
          planIndex={planIndex}
          domain={domain}
          canPlan={canPlan}
          plan={editorState.plan}
          presetLines={editorState.presetLines}
          openedRevision={editorState.openedRevision}
          scopeKey={scopeKey}
          onReceiptRevision={noteReceiptRevision}
          onConflictRefresh={() => {
            consumedRevisionRef.current = undefined;
            return computeLiveRevision();
          }}
          defaultCustomerId={canReadCustomers && customerFilter !== 'all' ? customerFilter : undefined}
          onClose={() => setEditorState(null)}
          onSaved={() => {
            if (!mountedRef.current) return;
            setSelectedLineIds([]);
            setEditorState(null);
            toast(uiText(editorState.plan ? '出运计划已更新' : '出运计划已创建'));
          }}
        />
      )}

      <Dialog
        open={!!cancelTarget}
        title={cancelTarget ? ui`取消出运计划 ${cancelTarget.code}` : uiText('取消出运计划')}
        preserveTitle
        onClose={requestCloseCancel}
        footer={
          <>
            <Button disabled={cancelBusy} onClick={requestCloseCancel}>{uiText('返回')}</Button>
            <Button variant="danger" loading={cancelBusy} disabled={cancelBusy || locked || !canPlan || !cancelReason.trim()} title={locked ? uiText('正在保存，请稍候') : undefined} onClick={() => void confirmCancelPlan()}>
              {uiText('确认取消')}
            </Button>
          </>
        }
      >
        <fieldset className="mist-form-lock" disabled={cancelBusy || locked || !canPlan}>
          {cancelError && <FailureNotice title="取消失败" detail={cancelError} />}
          <Field label={uiText('取消原因')} required>
            <TextArea
              aria-label={uiText('取消原因')}
              value={cancelReason}
              onChange={e => setCancelReason(e.target.value)}
            />
          </Field>
        </fieldset>
      </Dialog>
      {cancelUnsaved.dialog}
    </div>
  );
}

function ShippingPlanEditorDialog({
  state,
  planIndex,
  domain,
  canPlan = true,
  plan,
  presetLines,
  openedRevision,
  scopeKey = '',
  onReceiptRevision,
  onConflictRefresh,
  defaultCustomerId,
  onClose,
  onSaved,
}: {
  state: MistState;
  planIndex: ShippingPlanIndex;
  domain: 'garment' | 'fabric';
  canPlan?: boolean;
  plan?: FulfillmentShippingPlan;
  presetLines?: EditorLine[];
  openedRevision?: number;
  scopeKey?: string;
  onReceiptRevision?: (result: unknown, usedRevision: number | undefined) => void;
  onConflictRefresh?: () => number | undefined;
  defaultCustomerId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const { state: liveWsState, workspace, run, saving, pending, pendingCreate, getLiveRevision } = useMistWorkspace();
  const liveStateRef = React.useRef(liveWsState ?? state);
  liveStateRef.current = liveWsState ?? state;
  const dialogSession = useOptionalMistSession();
  const canReadSuppliers = !dialogSession || typeof dialogSession.hasPermission !== 'function' || dialogSession.hasPermission('suppliers:read');
  const canReadCustomers = !dialogSession || typeof dialogSession.hasPermission !== 'function' || dialogSession.hasPermission('relations:read');
  const meId = dialogSession?.user?.id || '';
  const access = workspace?.access;
  const hasPending = Boolean(pending || pendingCreate);
  const hiddenEditorNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const initialConsignee = plan?.consignee || '';
  const consigneeProtected = Boolean(
    initialConsignee && (
      !canReadCustomers
      || (!canReadSuppliers && maskSupplierLocation(initialConsignee, state, false) !== initialConsignee)
      || (hiddenEditorNames.length > 0 && replaceHiddenCounterpartyNames(initialConsignee, hiddenEditorNames) !== initialConsignee)
    ),
  );
  const initialPort = plan?.portOfDischarge || '';
  const portProtected = Boolean(
    initialPort && (
      (!canReadSuppliers && maskSupplierLocation(initialPort, state, false) !== initialPort)
      || (hiddenEditorNames.length > 0 && replaceHiddenCounterpartyNames(initialPort, hiddenEditorNames) !== initialPort)
    ),
  );
  const initialNote = plan?.note || '';
  const noteProtected = Boolean(
    initialNote && hiddenEditorNames.length > 0 && replaceHiddenCounterpartyNames(initialNote, hiddenEditorNames) !== initialNote,
  );
  const [targetDate, setTargetDate] = React.useState(plan?.targetDate || today());
  const [consignee, setConsignee] = React.useState(consigneeProtected ? '' : initialConsignee);
  const [consigneeTouched, setConsigneeTouched] = React.useState(false);
  const prevConsigneeProtectedRef = React.useRef(consigneeProtected);
  React.useEffect(() => {
    const prev = prevConsigneeProtectedRef.current;
    prevConsigneeProtectedRef.current = consigneeProtected;
    if (!prev && consigneeProtected) {
      if (consignee !== '') setConsignee('');
      if (consigneeTouched) setConsigneeTouched(false);
    } else if (prev && !consigneeProtected && !consigneeTouched) {
      setConsignee(initialConsignee);
    }
  }, [consigneeProtected, consigneeTouched, consignee, initialConsignee]);
  const effectiveConsignee = consigneeProtected && !consigneeTouched ? initialConsignee : consignee;
  const [portOfDischarge, setPortOfDischarge] = React.useState(portProtected ? '' : initialPort);
  const [portTouched, setPortTouched] = React.useState(false);
  const prevPortProtectedRef = React.useRef(portProtected);
  React.useEffect(() => {
    const prev = prevPortProtectedRef.current;
    prevPortProtectedRef.current = portProtected;
    if (!prev && portProtected) {
      if (portOfDischarge !== '') setPortOfDischarge('');
      if (portTouched) setPortTouched(false);
    } else if (prev && !portProtected && !portTouched) {
      setPortOfDischarge(initialPort);
    }
  }, [portProtected, portTouched, portOfDischarge, initialPort]);
  const effectivePort = portProtected && !portTouched ? initialPort : portOfDischarge;
  const [mode, setMode] = React.useState<'sea' | 'air' | ''>(plan?.mode || '');
  const [note, setNote] = React.useState(noteProtected ? '' : initialNote);
  const [noteTouched, setNoteTouched] = React.useState(false);
  const prevNoteProtectedRef = React.useRef(noteProtected);
  React.useEffect(() => {
    const prev = prevNoteProtectedRef.current;
    prevNoteProtectedRef.current = noteProtected;
    if (!prev && noteProtected) {
      if (note !== '') setNote('');
      if (noteTouched) setNoteTouched(false);
    } else if (prev && !noteProtected && !noteTouched) {
      setNote(initialNote);
    }
  }, [noteProtected, noteTouched, note, initialNote]);
  const effectiveNote = noteProtected && !noteTouched ? initialNote : note;
  const [lines, setLines] = React.useState<EditorLine[]>(() => {
    if (plan) {
      return plan.lines.map((l, i) => {
        const activeBranches = planIndex.activeProductionsByLineId.get(l.lineId) || [];
        const normalizedProductionId = l.productionId || (activeBranches.length === 1 ? activeBranches[0].id : undefined);
        return {
          key: `edit-${i}-${l.lineId}`,
          orderId: l.orderId,
          lineId: l.lineId,
          ...(normalizedProductionId ? { productionId: normalizedProductionId } : {}),
          quantity: l.quantity,
          note: l.note || '',
        };
      });
    }
    if (presetLines?.length) return presetLines;
    return [{ key: 'new-0', orderId: '', lineId: '', quantity: '', note: '' }];
  });
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState('');
  const busyRef = React.useRef(false);
  const opEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const activeScopeRef = React.useRef(scopeKey);
  const capturedRevisionRef = React.useRef<number | undefined>(validRevision(openedRevision));
  const prevDialogScopeRef = React.useRef(scopeKey);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  React.useLayoutEffect(() => {
    if (activeScopeRef.current !== scopeKey) {
      activeScopeRef.current = scopeKey;
      opEpochRef.current += 1;
      busyRef.current = false;
      capturedRevisionRef.current = undefined;
    }
    if (prevDialogScopeRef.current === scopeKey) return;
    prevDialogScopeRef.current = scopeKey;
    busyRef.current = false;
    capturedRevisionRef.current = undefined;
    setBusy(false);
    setFailure('');
    onClose();
  }, [scopeKey, onClose]);

  const currentSnapshot = React.useMemo(
    () =>
      stableJson({
        targetDate,
        consignee: effectiveConsignee,
        portOfDischarge: effectivePort,
        mode,
        note: effectiveNote,
        lines: lines.map(row => ({
          orderId: row.orderId,
          lineId: row.lineId,
          productionId: row.productionId || '',
          quantity: row.quantity,
          note: row.note,
        })),
      }),
    [targetDate, effectiveConsignee, effectivePort, mode, effectiveNote, lines],
  );
  const initialSnapshotRef = React.useRef<string | null>(null);
  if (initialSnapshotRef.current === null) initialSnapshotRef.current = currentSnapshot;
  const unsaved = useUnsavedGuard({ dirty: canPlan && !hasPending && currentSnapshot !== initialSnapshotRef.current });
  const formLocked = busy || saving || hasPending || !canPlan;
  React.useEffect(() => {
    if (canPlan || busy || busyRef.current || saving || hasPending) return;
    unsaved.release();
    onClose();
  }, [canPlan, busy, saving, hasPending, onClose, unsaved.release]);
  const requestClose = () => {
    if (!busy && !busyRef.current) unsaved.guard(onClose);
  };

  const eligibleData = React.useMemo(() => {
    const planLineIdSet = new Set(plan?.lines.map(pl => pl.lineId));
    const items: Array<{
      value: string;
      orderId: string;
      lineId: string;
      productionId?: string;
      customerId: string;
      domestic: boolean;
      remaining: number;
      unit: string;
      label: string;
    }> = [];
    const candidateByValue = new Map<string, (typeof items)[number]>();
    const pushUnique = (item: (typeof items)[number]) => {
      if (candidateByValue.has(item.value)) return;
      candidateByValue.set(item.value, item);
      items.push(item);
    };
    for (const line of state.orderLines) {
      if (isLineClosed(line)) continue;
      const order = planIndex.ordersById.get(line.orderId);
      if (!order || order.type !== domain || !isApprovedOpenExternalOrder(order)) continue;
      if (!planLineIdSet.has(line.id) && !isOrderWritableInScope(order, state, access, meId)) continue;
      const stats = lineStatsIndexed(planIndex, line.id, plan?.id);
      if (stats.remaining <= 0 && !planLineIdSet.has(line.id)) continue;
      const po = orderPoNumber(order);
      const extra = line as { due?: string; note?: string };
      const cleanNote = typeof extra.note === 'string' ? extra.note.trim().replace(/^[\s·]+|[\s·]+$/g, '') : '';
      const suffix = [
        extra.due ? ui`交期 ${extra.due}` : '',
        cleanNote ? cleanNote.slice(0, 20) : '',
        ui`可排 ${stats.remaining} ${uiUnit(line.unit)}`,
      ].filter(Boolean).join(' · ');
      const branches = planIndex.activeProductionsByLineId.get(line.id) || [];
      if (branches.length > 0) {
        for (const branch of branches) {
          pushUnique({
            value: `prod:${order.id}:${line.id}:${branch.id}`,
            orderId: order.id,
            lineId: line.id,
            productionId: branch.id,
            customerId: order.customerId,
            domestic: isDomesticOrder(order),
            remaining: stats.remaining,
            unit: line.unit || '',
            label: [canReadCustomers ? order.customer : uiText('已隐藏'), po || order.code, `${line.style} · ${line.name}`, canReadSuppliers && branch.factory && branch.factory !== '已隐藏' ? branch.factory : '', suffix].filter(Boolean).join(' · '),
          });
        }
      } else {
        pushUnique({
          value: `line:${order.id}:${line.id}`,
          orderId: order.id,
          lineId: line.id,
          customerId: order.customerId,
          domestic: isDomesticOrder(order),
          remaining: stats.remaining,
          unit: line.unit || '',
          label: [canReadCustomers ? order.customer : uiText('已隐藏'), po || order.code, `${line.style} · ${line.name}`, suffix].filter(Boolean).join(' · '),
        });
      }
    }
    return { eligibleCandidates: items, candidateByValue };
  }, [state, planIndex, domain, plan, locale, englishReady, access, meId, canReadSuppliers, canReadCustomers]);

  const anchorOrder = React.useMemo(() => {
    const firstOrderId = lines.find(l => l.orderId)?.orderId;
    return firstOrderId ? planIndex.ordersById.get(firstOrderId) : undefined;
  }, [lines, planIndex.ordersById]);
  const domesticPlan = !!anchorOrder && isDomesticOrder(anchorOrder);

  const baseOptionData = React.useMemo(() => {
    const filtered = eligibleData.eligibleCandidates.filter(item => {
      if (anchorOrder) {
        return item.customerId === anchorOrder.customerId && item.domestic === isDomesticOrder(anchorOrder);
      }
      if (defaultCustomerId && !plan) return item.customerId === defaultCustomerId;
      return true;
    });
    const baseValueSet = new Set(filtered.map(item => item.value));
    const baseOptions = [emptyOption, ...filtered.map(item => ({ value: item.value, label: item.label, preserveLabel: true }))];
    return { baseValueSet, baseOptions };
  }, [eligibleData.eligibleCandidates, anchorOrder, defaultCustomerId, plan]);

  const optionsForRow = (row: EditorLine) => {
    const currentValue = row.lineId
      ? row.productionId
        ? `prod:${row.orderId}:${row.lineId}:${row.productionId}`
        : `line:${row.orderId}:${row.lineId}`
      : '';
    if (!currentValue || baseOptionData.baseValueSet.has(currentValue)) {
      return baseOptionData.baseOptions;
    }
    const existingCandidate = eligibleData.candidateByValue.get(currentValue);
    if (existingCandidate) {
      return [
        emptyOption,
        ...eligibleData.eligibleCandidates
          .filter(item => item.value === currentValue || baseOptionData.baseValueSet.has(item.value))
          .map(item => ({ value: item.value, label: item.label, preserveLabel: true })),
      ];
    }
    // 兼容历史计划：同一订单条目存在多个活跃生产分支且原计划行未绑定 productionId 时，保留当前值以便回显，但不向其它行重复扩散
    const order = planIndex.ordersById.get(row.orderId);
    const line = planIndex.orderLinesById.get(row.lineId);
    if (!order || !line) return baseOptionData.baseOptions;
    const stats = lineStatsIndexed(planIndex, line.id, plan?.id);
    const po = orderPoNumber(order);
    const branch = row.productionId ? planIndex.productionsById.get(row.productionId) : undefined;
    return [
      ...baseOptionData.baseOptions,
      {
        value: currentValue,
        label: [canReadCustomers ? order.customer : uiText('已隐藏'), po || order.code, `${line.style} · ${line.name}`, canReadSuppliers && branch?.factory && branch.factory !== '已隐藏' ? branch.factory : '', ui`可排 ${stats.remaining} ${uiUnit(line.unit)}`].filter(Boolean).join(' · '),
        preserveLabel: true,
      },
    ];
  };

  const selectCandidate = (index: number, value: string) => {
    const item = eligibleData.candidateByValue.get(value);
    setLines(all =>
      all.map((row, i) => {
        if (i !== index) return row;
        if (!item) return { ...row, orderId: '', lineId: '', productionId: undefined, quantity: '' };
        const hasPositiveQty = typeof row.quantity === 'number'
          ? Number.isFinite(row.quantity) && row.quantity > 0
          : row.quantity.trim() !== '' && Number.isFinite(Number(row.quantity)) && Number(row.quantity) > 0;
        const orderType = planIndex.ordersById.get(item.orderId)?.type ?? domain;
        const defaultQty = requiresIntegerGarmentQty(orderType, item.unit)
          ? Math.floor(item.remaining)
          : item.remaining;
        return {
          ...row,
          orderId: item.orderId,
          lineId: item.lineId,
          productionId: item.productionId,
          quantity: hasPositiveQty ? row.quantity : defaultQty,
        };
      }),
    );
  };

  const updateRow = (index: number, patch: Partial<EditorLine>) => {
    setLines(all => all.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const submit = async () => {
    if (busy || busyRef.current || saving || hasPending) return;
    if (!canPlan) {
      setFailure('没有保存出运计划的权限');
      return;
    }
    setFailure('');
    const trimmedTargetDate = targetDate.trim();
    if (!trimmedTargetDate) {
      setFailure(domesticPlan ? '请填写目标发货日' : '请填写目标船期');
      return;
    }
    if (!isCalendarDay(trimmedTargetDate)) {
      setFailure(domesticPlan ? '目标发货日格式无效' : '目标船期格式无效');
      return;
    }
    const partialRows = lines
      .map((l, idx) => ({ l, idx }))
      .filter(({ l }) => (!l.orderId || !l.lineId) && (String(l.quantity).trim() !== '' || l.note.trim() !== ''));
    if (partialRows.length > 0) {
      setFailure(ui`第 ${partialRows.map(r => r.idx + 1).join(locale === 'en-US' ? ', ' : '、')} 条明细已填写数量或备注，请先选择订单条目或移除该行`);
      return;
    }
    const selectedRows = lines.filter(l => l.orderId && l.lineId);
    const cleaned = selectedRows.map(l => ({
      orderId: l.orderId,
      lineId: l.lineId,
      ...(l.productionId ? { productionId: l.productionId } : {}),
      quantity: Number(l.quantity),
      ...(l.note.trim() ? { note: l.note.trim() } : {}),
    }));
    if (!cleaned.length) {
      setFailure('请至少选择一条订单条目');
      return;
    }
    const seenLineKeys = new Set<string>();
    const hasDuplicateLine = cleaned.some(l => {
      const key = `${l.orderId}\0${l.lineId}\0${l.productionId || ''}`;
      if (seenLineKeys.has(key)) return true;
      seenLineKeys.add(key);
      return false;
    });
    if (hasDuplicateLine) {
      setFailure('存在重复的订单条目，请合并或移除重复行');
      return;
    }
    if (cleaned.some(l => !Number.isFinite(l.quantity) || l.quantity <= 0)) {
      setFailure('每条明细的计划数量须大于 0');
      return;
    }
    if (selectedRows.some(l => hasMoreThan4Decimals(l.quantity))) {
      setFailure('计划数量最多支持 4 位小数');
      return;
    }
    const liveState = liveStateRef.current;
    const liveOrdersById = new Map(liveState.orders.map(o => [o.id, o]));
    const liveOrderLinesById = new Map(liveState.orderLines.map(ol => [ol.id, ol]));
    const badIntegerLine = cleaned.find(l => {
      const ord = liveOrdersById.get(l.orderId) ?? planIndex.ordersById.get(l.orderId);
      const ol = liveOrderLinesById.get(l.lineId) ?? planIndex.orderLinesById.get(l.lineId);
      return requiresIntegerGarmentQty(ord?.type ?? domain, ol?.unit) && !Number.isInteger(l.quantity);
    });
    if (badIntegerLine) {
      const ord = liveOrdersById.get(badIntegerLine.orderId) ?? planIndex.ordersById.get(badIntegerLine.orderId);
      const ol = liveOrderLinesById.get(badIntegerLine.lineId) ?? planIndex.orderLinesById.get(badIntegerLine.lineId);
      setFailure((ord?.type ?? domain) === 'garment' ? '成衣计划数量须为整数' : `条目「${ol?.style || ''}」按${ol?.unit || '件'}计，计划数量须为整数`);
      return;
    }
    const cleanedOrderIds = cleaned.map(l => l.orderId);
    const scopeConflict = shipmentTradeScopeConflict(liveState, cleanedOrderIds);
    if (scopeConflict) {
      setFailure(scopeConflict);
      return;
    }
    if (new Set(cleanedOrderIds.map(id => Boolean(liveOrdersById.get(id)?.replacementSource))).size > 1) {
      setFailure('补发货物与销售货物请分开排期');
      return;
    }
    const firstOrder = liveOrdersById.get(cleaned[0].orderId) ?? planIndex.ordersById.get(cleaned[0].orderId);
    if (firstOrder && cleaned.some(l => {
      const ord = liveOrdersById.get(l.orderId) ?? planIndex.ordersById.get(l.orderId);
      return Boolean(ord && (ord.customerId !== firstOrder.customerId || ord.type !== firstOrder.type));
    })) {
      setFailure('不同客户或不同业务板块的订单不能合并到同一出运计划');
      return;
    }
    const requestedByLine = new Map<string, number>();
    for (const l of cleaned) {
      addToMapRounded(requestedByLine, l.lineId, l.quantity, 4);
    }
    for (const [lineId, requested] of requestedByLine.entries()) {
      const stats = shippingPlanLineStats(liveState, lineId, plan?.id);
      if (Math.round(requested * 10000) > Math.round(stats.remaining * 10000)) {
        const ol = liveOrderLinesById.get(lineId) ?? planIndex.orderLinesById.get(lineId);
        setFailure(`条目「${ol?.style || lineId}」本次计划 ${requested} 超过剩余可排量 ${stats.remaining} ${ol?.unit || ''}`.trim());
        return;
      }
    }
    let livePlan = plan;
    if (plan) {
      const foundLive = (liveState.fulfillment.shippingPlans || []).find(p => p.id === plan.id);
      if (!foundLive || foundLive.state !== 'planned') {
        setFailure('出运计划状态已更新，请刷新后核对');
        return;
      }
      livePlan = foundLive;
    }
    const exposureIncreased =
      !livePlan
      || Boolean(firstOrder && firstOrder.customerId !== livePlan.customerId)
      || cleaned.some(nl => {
        const oldMatchedQty = livePlan!.lines
          .filter(ol => ol.orderId === nl.orderId && ol.lineId === nl.lineId && (ol.productionId || '') === (nl.productionId || ''))
          .reduce((acc, ol) => acc + ol.quantity, 0);
        return Math.round(nl.quantity * 10000) > Math.round(oldMatchedQty * 10000);
      });
    if (exposureIncreased && firstOrder?.customerId) {
      if ((liveState.market?.relations || []).some(r => r.status === 'archived' && r.customerId === firstOrder.customerId)) {
        setFailure('客户已停用，不能新建或调增出运计划');
        return;
      }
      const held = relationHoldReason(liveState, { customerId: firstOrder.customerId }, !canReadCustomers);
      if (held) {
        setFailure(held);
        return;
      }
    }
    const epoch = opEpochRef.current;
    const capturedScope = activeScopeRef.current;
    const expectedRevision = validRevision(capturedRevisionRef.current);
    const isCurrent = () => mountedRef.current && opEpochRef.current === epoch && activeScopeRef.current === capturedScope;
    busyRef.current = true;
    setBusy(true);
    unsaved.release();
    try {
      const command = {
        type: 'fulfillment.shippingPlans.save' as const,
        payload: {
          ...(plan ? { id: plan.id } : {}),
          targetDate: trimmedTargetDate,
          ...(effectiveConsignee.trim() ? { consignee: effectiveConsignee.trim() } : {}),
          ...(effectivePort.trim() ? { portOfDischarge: effectivePort.trim() } : {}),
          ...(!domesticPlan && mode ? { mode } : {}),
          lines: cleaned,
          ...(effectiveNote.trim() ? { note: effectiveNote.trim() } : {}),
        },
      };
      const receipt = await (expectedRevision !== undefined ? run(command, { expectedRevision }) : run(command));
      if (!isCurrent()) return;
      onReceiptRevision?.(receipt, expectedRevision);
      onSaved();
    } catch (e) {
      if (!isCurrent()) return;
      if (isRevisionConflictError(e)) {
        const refreshed = onConflictRefresh?.() ?? validRevision(getLiveRevision?.());
        if (refreshed !== undefined) capturedRevisionRef.current = refreshed;
      }
      unsaved.restore();
      setFailure(e instanceof Error ? e.message : '出运计划未保存');
    } finally {
      if (opEpochRef.current === epoch && activeScopeRef.current === capturedScope) {
        busyRef.current = false;
      }
      if (isCurrent()) {
        setBusy(false);
      }
    }
  };

  return (
    <>
      <Dialog
        open={true}
        title={plan ? ui`编辑出运计划 ${plan.code}` : uiText('新建出运计划')}
        preserveTitle
        width={780}
        onClose={requestClose}
        footer={
          <>
            <Button disabled={busy} onClick={requestClose}>{uiText('取消')}</Button>
            <Button variant="primary" loading={busy} disabled={formLocked} title={saving || hasPending ? uiText('正在保存，请稍候') : undefined} data-ai-guide="shipping-plans.submit" data-ai-guide-label={uiText(plan ? '保存修改' : '保存计划')} onClick={() => void submit()}>
              {uiText(plan ? '保存修改' : '保存计划')}
            </Button>
          </>
        }
      >
      <fieldset className="mist-form-lock" disabled={formLocked}>
      <div className="mist-col" style={{ gap: 14 }}>
        {failure && <FailureNotice title="出运计划未保存" detail={failure} />}
        <FormGrid>
          <Field label={uiText(domesticPlan ? '目标发货日' : '目标船期')} required>
            <TextInput aria-label={uiText(domesticPlan ? '目标发货日' : '目标船期')} data-ai-guide="shipping-plans.target-date" data-ai-guide-label={uiText(domesticPlan ? '目标发货日' : '目标船期')} type="date" value={targetDate} onChange={e => setTargetDate(e.target.value)} />
          </Field>
          <Field label={uiText(domesticPlan ? '收货方 / 送达地址' : '拟发收货方 / 指定成衣厂')}>
            <TextInput aria-label={uiText(domesticPlan ? '收货方 / 送达地址' : '拟发收货方 / 指定成衣厂')} data-ai-guide="shipping-plans.consignee" data-ai-guide-label={uiText(domesticPlan ? '收货方 / 送达地址' : '拟发收货方')} placeholder={consigneeProtected && !consigneeTouched ? uiText('已隐藏') : undefined} value={consignee} onChange={e => { setConsignee(e.target.value); setConsigneeTouched(true); }} />
          </Field>
          <Field label={uiText(domesticPlan ? '目的地' : '拟发目的港')}>
            {domesticPlan ? (
              <TextInput aria-label={uiText('目的地')} data-ai-guide="shipping-plans.port" data-ai-guide-label={uiText('目的地')} placeholder={portProtected && !portTouched ? uiText('已隐藏') : undefined} value={portOfDischarge} onChange={e => { setPortOfDischarge(e.target.value); setPortTouched(true); }} />
            ) : (
              <div data-ai-guide="shipping-plans.port" data-ai-guide-label={uiText('拟发目的港')}>
                <OptionInput
                  ariaLabel="拟发目的港"
                  options={mode === 'air' ? DISCHARGE_AIRPORTS : DISCHARGE_PORTS}
                  placeholder={portProtected && !portTouched ? uiText('已隐藏') : undefined}
                  value={portOfDischarge}
                  onChange={v => { setPortOfDischarge(v); setPortTouched(true); }}
                />
              </div>
            )}
          </Field>
          {!domesticPlan && (
            <Field label={uiText('运输方式')}>
              <Select
                aria-label={uiText('运输方式')}
                value={mode}
                options={[
                  { value: '', label: '待定' },
                  { value: 'sea', label: '海运' },
                  { value: 'air', label: '空运' },
                ]}
                onChange={e => setMode(e.target.value as 'sea' | 'air' | '')}
              />
            </Field>
          )}
        </FormGrid>

        <div className="mist-col" style={{ gap: 10 }}>
          {lines.map((row, idx) => {
            const selectedValue = row.lineId
              ? row.productionId
                ? `prod:${row.orderId}:${row.lineId}:${row.productionId}`
                : `line:${row.orderId}:${row.lineId}`
              : '';
            return (
              <div key={row.key} className="mist-col" style={{ gap: 6 }}>
                <FormGrid>
                  <Field label={ui`计划条目 ${idx + 1}`} required>
                    <Select
                      aria-label={ui`计划条目 ${idx + 1}`}
                      value={selectedValue}
                      options={optionsForRow(row)}
                      onChange={e => selectCandidate(idx, e.target.value)}
                    />
                  </Field>
                  <Field label={uiText('计划数量')} required>
                    <TextInput
                      aria-label={ui`计划数量 ${idx + 1}`}
                      type="number"
                      min={0.0001}
                      step="0.0001"
                      value={row.quantity}
                      onChange={e => updateRow(idx, { quantity: e.target.value })}
                    />
                  </Field>
                  <Field label={uiText('条目备注')}>
                    <TextInput
                      aria-label={ui`条目备注 ${idx + 1}`}
                      value={row.note}
                      onChange={e => updateRow(idx, { note: e.target.value })}
                    />
                  </Field>
                </FormGrid>
                {lines.length > 1 && (
                  <div>
                    <Button size="sm" variant="quiet" disabled={formLocked} aria-label={ui`移除第 ${idx + 1} 条`} onClick={() => setLines(all => all.filter((_, i) => i !== idx))}>
                      {uiText('移除条目')}
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
          <div>
            <Button
              size="sm"
              icon={Plus}
              disabled={formLocked}
              onClick={() => setLines(all => [...all, { key: crypto.randomUUID(), orderId: '', lineId: '', quantity: '', note: '' }])}
            >
              {uiText('增加条目')}
            </Button>
          </div>
        </div>

        <Field label={uiText('计划备注')}>
          <TextArea aria-label={uiText('计划备注')} placeholder={noteProtected && !noteTouched ? uiText('已隐藏') : undefined} value={note} onChange={e => { setNote(e.target.value); setNoteTouched(true); }} />
        </Field>
      </div>
      </fieldset>
      </Dialog>
      {unsaved.dialog}
    </>
  );
}
