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
import { isEnglishCatalogueLoaded, ui, uiText, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import type { FulfillmentShipment } from '../../../../../server/src/shared/mistFulfillment';
import {
  readShippingPlans,
  type FulfillmentShippingPlan,
} from '../../../../../server/src/shared/mistShippingPlan';
import { isDomesticOrder } from '../../../../../server/src/shared/mistDomesticTrade';
import { isLineClosed, lineShipLimit } from '../../../../../server/src/shared/mistOrderClosure';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { useMistWorkspace } from '../../runtime/workspace';
import { FailureNotice } from '../../runtime/FailureNotice';
import { OptionInput } from '../OptionInput';
import { DISCHARGE_AIRPORTS, DISCHARGE_PORTS } from '../../runtime/tradeOptions';
import { emptyOption, today } from './fulfillmentKit';
import { useUnsavedGuard } from './useUnsavedGuard';

export type ShippingPlanConvertDraft = {
  shippingPlanId: string;
  lines: Array<{ orderId: string; lineId: string; productionId?: string; quantity: number }>;
  plannedDate: string;
  consignee: string;
  portOfDischarge: string;
  note: string;
};

type PlanStateFilter = 'planned' | 'converted' | 'cancelled' | 'all';
type EditorLine = { key: string; orderId: string; lineId: string; productionId?: string; quantity: number | ''; note: string };

const round4 = (n: number) => Math.round(n * 10000) / 10000;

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
  completionByProductionId: Map<string, number>;
  stockAvailableByLineId: Map<string, number>;
  warehouseReceiptsByPurchaseId: Map<string, number>;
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
  const completionByProductionId = new Map<string, number>();
  const stockAvailableByLineId = new Map<string, number>();
  const warehouseReceiptsByPurchaseId = new Map<string, number>();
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
      completionByProductionId,
      stockAvailableByLineId,
      warehouseReceiptsByPurchaseId,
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
      activeShippedByLineId.set(l.lineId, (activeShippedByLineId.get(l.lineId) || 0) + l.quantity);
      if (isDeparted) departedByLineId.set(l.lineId, (departedByLineId.get(l.lineId) || 0) + l.quantity);
    }
  }
  for (const plan of readShippingPlans(state)) {
    if (plan.state !== 'planned') continue;
    for (const l of plan.lines) {
      plannedByLineId.set(l.lineId, (plannedByLineId.get(l.lineId) || 0) + l.quantity);
      const plKey = `${plan.id}\0${l.lineId}`;
      plannedByPlanAndLine.set(plKey, (plannedByPlanAndLine.get(plKey) || 0) + l.quantity);
    }
  }
  for (const fact of f?.productionFacts || []) {
    if (!completionByProductionId.has(fact.productionId)) {
      completionByProductionId.set(fact.productionId, fact.completion?.quantity || 0);
    }
  }
  for (const st of f?.stock || []) {
    if (st.available > 0) {
      stockAvailableByLineId.set(st.lineId, (stockAvailableByLineId.get(st.lineId) || 0) + st.available);
    }
  }
  for (const r of f?.receipts || []) {
    if (!r.reversed && r.destination === 'warehouse') {
      warehouseReceiptsByPurchaseId.set(r.purchaseId, (warehouseReceiptsByPurchaseId.get(r.purchaseId) || 0) + r.quantity);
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
    completionByProductionId,
    stockAvailableByLineId,
    warehouseReceiptsByPurchaseId,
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
  const shipped = round4(index.activeShippedByLineId.get(lineId) || 0);
  const departed = round4(index.departedByLineId.get(lineId) || 0);
  const totalPlanned = index.plannedByLineId.get(lineId) || 0;
  const excludedPlanned = excludePlanId ? index.plannedByPlanAndLine.get(`${excludePlanId}\0${lineId}`) || 0 : 0;
  const planned = round4(Math.max(0, totalPlanned - excludedPlanned));
  const remaining = round4(Math.max(0, limit - shipped - planned));
  const remainingOrdered = round4(Math.max(0, ordered - shipped - planned));
  return { ordered, limit, shipped, departed, planned, remaining, remainingOrdered };
}

function lineAvailableQtyIndexed(index: ShippingPlanIndex, lineId: string, productionId?: string): number {
  const lineBranches = index.activeProductionsByLineId.get(lineId) || [];
  const branches = productionId ? lineBranches.filter(p => p.id === productionId) : lineBranches;
  let completedSum = 0;
  for (const branch of branches) {
    completedSum += index.completionByProductionId.get(branch.id) || 0;
  }
  const completedFromBranches = round4(completedSum);
  const stockAvailable = round4(index.stockAvailableByLineId.get(lineId) || 0);
  let directFinished = 0;
  if (!branches.length) {
    let receiptSum = 0;
    const purchases = index.activePurchasesByLineId.get(lineId);
    if (purchases) {
      for (const p of purchases) {
        if (p.kind === 'finished' && p.state === 'approved') {
          receiptSum += index.warehouseReceiptsByPurchaseId.get(p.id) || 0;
        }
      }
    }
    directFinished = round4(receiptSum);
  }
  return round4(Math.max(completedFromBranches, stockAvailable, directFinished));
}

function planReadinessIndexed(
  index: ShippingPlanIndex,
  plan: FulfillmentShippingPlan,
): { ready: boolean; readyLines: number; totalLines: number; label: string } {
  const totalLines = plan.lines.length;
  if (!totalLines) return { ready: false, readyLines: 0, totalLines: 0, label: '生产中' };
  let readyLines = 0;
  for (const line of plan.lines) {
    const avail = lineAvailableQtyIndexed(index, line.lineId, line.productionId);
    if (avail >= line.quantity && avail > 0) readyLines++;
  }
  const ready = readyLines === totalLines;
  return {
    ready,
    readyLines,
    totalLines,
    label: ready ? '已完工就绪' : readyLines > 0 ? '部分就绪' : '生产中',
  };
}

type PlanDerived = {
  factories: string[];
  factorySet: Set<string>;
  orderIds: string[];
  qtyText: string;
  poCodes: string[];
  searchText: string;
  shipment?: FulfillmentShipment;
  readiness?: ReturnType<typeof planReadinessIndexed>;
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

const PLAN_STATE_LABEL: Record<FulfillmentShippingPlan['state'], string> = {
  planned: '计划中',
  converted: '已转出运',
  cancelled: '已取消',
};

export function ShippingPlansPanel({
  domain,
  initialCustomerId,
  initialOrderLineId,
  initialProductionId,
  business,
  onConvertToShipment,
  onOpenShipment,
  onOpenOrder,
}: {
  domain: 'garment' | 'fabric';
  initialCustomerId?: string;
  initialOrderLineId?: string;
  initialProductionId?: string;
  business: boolean;
  onConvertToShipment: (draft: ShippingPlanConvertDraft) => void;
  onOpenShipment: (shipmentId: string) => void;
  onOpenOrder?: (orderId: string, customerId: string, lineId: string) => void;
}) {
  useInterfaceLanguage();
  isEnglishCatalogueLoaded();
  const { state, run, saving, pending } = useMistWorkspace();
  const toast = useToast();
  const [customerFilter, setCustomerFilter] = React.useState<string>(initialCustomerId || 'all');
  const [factoryFilter, setFactoryFilter] = React.useState<string>('all');
  const [stateFilter, setStateFilter] = React.useState<PlanStateFilter>('planned');
  const [query, setQuery] = React.useState('');
  const [selectedLineIds, setSelectedLineIds] = React.useState<string[]>([]);
  const [selectionError, setSelectionError] = React.useState('');
  const [editorState, setEditorState] = React.useState<{
    plan?: FulfillmentShippingPlan;
    presetLines?: EditorLine[];
  } | null>(null);
  const [cancelTarget, setCancelTarget] = React.useState<FulfillmentShippingPlan | null>(null);
  const [cancelReason, setCancelReason] = React.useState('');
  const [cancelBusy, setCancelBusy] = React.useState(false);
  const [cancelError, setCancelError] = React.useState('');

  React.useEffect(() => {
    if (initialCustomerId) setCustomerFilter(initialCustomerId);
  }, [initialCustomerId]);

  React.useEffect(() => {
    setSelectedLineIds([]);
    setSelectionError('');
  }, [domain]);

  const locked = saving || !!pending;
  const planIndex = React.useMemo(() => buildShippingPlanIndex(state), [state]);
  const allPlans = React.useMemo(
    () => readShippingPlans(state).filter(p => p.domain === domain),
    [state, domain],
  );
  const planMeta = React.useMemo(() => {
    const planDerivedById = new Map<string, PlanDerived>();
    let pendingCount = 0;
    let convertedCount = 0;
    if (!state) return { planDerivedById, pendingCount, convertedCount };
    for (const plan of allPlans) {
      if (plan.state === 'planned') pendingCount += 1;
      else if (plan.state === 'converted') convertedCount += 1;
      const factories = factoriesForPlanIndexed(planIndex, plan);
      const factorySet = new Set(factories);
      const orderIdSet = new Set<string>();
      const unitTotals = new Map<string, number>();
      const orderTextParts: string[] = [];
      for (const l of plan.lines) {
        orderIdSet.add(l.orderId);
        const o = planIndex.ordersById.get(l.orderId);
        const ol = planIndex.orderLinesById.get(l.lineId);
        const unit = ol?.unit || '';
        unitTotals.set(unit, round4((unitTotals.get(unit) || 0) + l.quantity));
        orderTextParts.push(`${o?.code || ''} ${orderPoNumber(o)} ${ol?.style || ''} ${ol?.name || ''}`);
      }
      const orderIds = [...orderIdSet];
      const qtyText = [...unitTotals.entries()].map(([u, q]) => `${q} ${u}`.trim()).join(' + ');
      const poCodes = orderIds
        .map(id => {
          const o = planIndex.ordersById.get(id);
          return orderPoNumber(o) || o?.code || '';
        })
        .filter(Boolean);
      const searchText = `${plan.code} ${plan.customer} ${plan.consignee || ''} ${plan.portOfDischarge || ''} ${factories.join(' ')} ${orderTextParts.join(' ')}`.toLowerCase();
      planDerivedById.set(plan.id, {
        factories,
        factorySet,
        orderIds,
        qtyText,
        poCodes,
        searchText,
        shipment: plan.shipmentId ? planIndex.shipmentsById.get(plan.shipmentId) : undefined,
        readiness: plan.state === 'planned' ? planReadinessIndexed(planIndex, plan) : undefined,
      });
    }
    return { planDerivedById, pendingCount, convertedCount };
  }, [state, allPlans, planIndex]);

  // 待发余量池：当前数据视野内、当前板块所有未排清的已批准外部订单条目
  const { allPoolRows, poolRowByLineId } = React.useMemo(() => {
    if (!state) return { allPoolRows: [] as PoolRow[], poolRowByLineId: new Map<string, PoolRow>() };
    const rows: PoolRow[] = [];
    for (const line of state.orderLines) {
      if (isLineClosed(line)) continue;
      const order = planIndex.ordersById.get(line.orderId);
      if (!order || order.type !== domain || !isApprovedOpenExternalOrder(order)) continue;
      const stats = lineStatsIndexed(planIndex, line.id);
      if (stats.remainingOrdered <= 0) continue;
      const extra = line as { due?: string; note?: string };
      const poNumber = orderPoNumber(order);
      const factories = factoriesForLineIndexed(planIndex, line.id);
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
        searchText: `${order.customer} ${order.code} ${poNumber} ${line.style} ${line.name} ${factories.join(' ')} ${note}`.toLowerCase(),
        ordered: stats.ordered,
        limit: stats.limit,
        available: lineAvailableQtyIndexed(planIndex, line.id),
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
  }, [state, domain, planIndex]);

  const customerOptions = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const p of allPlans) map.set(p.customerId, p.customer);
    for (const r of allPoolRows) map.set(r.customerId, r.customer);
    if (initialCustomerId && !map.has(initialCustomerId)) {
      const c = planIndex.customersById.get(initialCustomerId);
      if (c) map.set(c.id, c.name);
    }
    return [
      { value: 'all', label: '全部客户' },
      ...[...map.entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([value, label]) => ({ value, label })),
    ];
  }, [allPlans, allPoolRows, initialCustomerId, planIndex.customersById]);

  const factoryOptions = React.useMemo(() => {
    const names = new Set<string>();
    for (const p of allPlans) {
      const derived = planMeta.planDerivedById.get(p.id);
      if (derived) for (const f of derived.factories) names.add(f);
    }
    for (const r of allPoolRows) for (const f of r.factories) names.add(f);
    return [
      { value: 'all', label: '全部工厂' },
      ...[...names].sort().map(name => ({ value: name, label: name })),
    ];
  }, [allPlans, allPoolRows, planMeta.planDerivedById]);

  const needle = query.trim().toLowerCase();

  const filteredPlans = React.useMemo(() => {
    if (!state) return [];
    return allPlans
      .filter(plan => {
        if (stateFilter !== 'all' && plan.state !== stateFilter) return false;
        if (customerFilter !== 'all' && plan.customerId !== customerFilter) return false;
        const derived = planMeta.planDerivedById.get(plan.id);
        if (!derived) return false;
        if (factoryFilter !== 'all' && !derived.factorySet.has(factoryFilter)) return false;
        if (needle && !derived.searchText.includes(needle)) return false;
        return true;
      })
      .sort((a, b) => a.targetDate.localeCompare(b.targetDate) || a.code.localeCompare(b.code));
  }, [allPlans, stateFilter, customerFilter, factoryFilter, needle, state, planMeta.planDerivedById]);

  const filteredPool = React.useMemo(() => {
    return allPoolRows.filter(row => {
      if (customerFilter !== 'all' && row.customerId !== customerFilter) return false;
      if (factoryFilter !== 'all' && !row.factorySet.has(factoryFilter)) return false;
      if (needle && !row.searchText.includes(needle)) return false;
      return true;
    });
  }, [allPoolRows, customerFilter, factoryFilter, needle]);

  const selectedLineIdSet = React.useMemo(() => new Set(selectedLineIds), [selectedLineIds]);

  const togglePoolRow = (lineId: string, checked: boolean) => {
    setSelectionError('');
    setSelectedLineIds(prev => (checked ? [...new Set([...prev, lineId])] : prev.filter(id => id !== lineId)));
  };

  const preselectedLineRef = React.useRef('');
  React.useEffect(() => {
    if (!business || !initialOrderLineId || preselectedLineRef.current === initialOrderLineId) return;
    if (!poolRowByLineId.has(initialOrderLineId)) return;
    preselectedLineRef.current = initialOrderLineId;
    setSelectedLineIds(prev => (prev.includes(initialOrderLineId) ? prev : [...prev, initialOrderLineId]));
  }, [business, initialOrderLineId, poolRowByLineId]);

  const focusedPoolRow = initialOrderLineId ? poolRowByLineId.get(initialOrderLineId) : undefined;

  const buildPresetLine = (row: PoolRow, idx: number): EditorLine => {
    const branches = planIndex.activeProductionsByLineId.get(row.lineId) || [];
    const matchedProductionId =
      row.lineId === initialOrderLineId && initialProductionId && branches.some(b => b.id === initialProductionId)
        ? initialProductionId
        : branches.length === 1
          ? branches[0].id
          : undefined;
    return {
      key: `preset-${idx}-${row.lineId}`,
      orderId: row.orderId,
      lineId: row.lineId,
      ...(matchedProductionId ? { productionId: matchedProductionId } : {}),
      quantity: row.remainingOrdered,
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
    setEditorState({ presetLines });
  };

  const confirmCancelPlan = async () => {
    if (!cancelTarget || cancelBusy) return;
    setCancelBusy(true);
    setCancelError('');
    try {
      await run({
        type: 'fulfillment.shippingPlans.cancel',
        payload: { id: cancelTarget.id, ...(cancelReason.trim() ? { reason: cancelReason.trim() } : {}) },
      });
      toast('出运计划已取消');
      setCancelTarget(null);
      setCancelReason('');
    } catch (e) {
      setCancelError(e instanceof Error ? e.message : '取消失败');
    } finally {
      setCancelBusy(false);
    }
  };

  const firstPlannedId = filteredPlans.find(p => p.state === 'planned')?.id;
  const planColumns: Column<FulfillmentShippingPlan>[] = [
    {
      key: 'code',
      header: '计划号 / 客户',
      width: 'minmax(160px,1.4fr)',
      render: plan => (
        <div className="mist-col" style={{ gap: 2 }}>
          <Mono>{plan.code}</Mono>
          <small className="mist-muted">{plan.customer}</small>
        </div>
      ),
    },
    {
      key: 'consignee',
      header: '拟发收货方',
      width: 'minmax(130px,1.1fr)',
      render: plan => <span>{plan.consignee || uiText('待定')}</span>,
    },
    {
      key: 'targetDate',
      header: '目标船期',
      width: '112px',
      render: plan => <Mono>{plan.targetDate}</Mono>,
    },
    {
      key: 'port',
      header: '目的港',
      width: 'minmax(120px,1fr)',
      hideOnMobile: true,
      render: plan => (
        <div className="mist-col" style={{ gap: 2 }}>
          <span>{plan.portOfDischarge || uiText('FOB 待定')}</span>
          {plan.mode && <small className="mist-muted">{uiText(plan.mode === 'air' ? '空运' : '海运')}</small>}
        </div>
      ),
    },
    {
      key: 'factories',
      header: '涉及工厂',
      width: 'minmax(120px,1fr)',
      hideOnMobile: true,
      render: plan => {
        const list = planMeta.planDerivedById.get(plan.id)?.factories || [];
        return <span className="mist-muted">{list.length ? list.join('、') : '—'}</span>;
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
            {!!poCodes.length && <small className="mist-muted">{poCodes.slice(0, 3).join('、')}{poCodes.length > 3 ? '…' : ''}</small>}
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
      width: '230px',
      render: plan => (
        <span className="mist-row" style={{ justifyContent: 'flex-end', gap: 6, flexWrap: 'wrap' }}>
          {plan.state === 'planned' && business && (
            <>
              <Button size="sm" variant="quiet" icon={Pencil} disabled={locked} onClick={() => setEditorState({ plan })}>
                {uiText('编辑')}
              </Button>
              <Button size="sm" variant="quiet" icon={X} disabled={locked} onClick={() => { setCancelTarget(plan); setCancelReason(''); setCancelError(''); }}>
                {uiText('取消计划')}
              </Button>
              <Button
                size="sm"
                icon={ArrowRight}
                disabled={locked}
                data-ai-guide={plan.id === firstPlannedId ? 'shipping-plans.convert' : undefined}
                data-ai-guide-label={plan.id === firstPlannedId ? uiText('转正式出运办理') : undefined}
                onClick={() =>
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
                    note: plan.note || '',
                  })
                }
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
    ...(business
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
          <span>{row.customer}</span>
          <small className="mist-muted">
            {row.poNumber ? `${row.poNumber} · ` : ''}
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
          <span>{row.style} · {row.name}</span>
          {row.note && <small className="mist-muted">{row.note}</small>}
        </div>
      ),
    },
    {
      key: 'factory',
      header: '工厂',
      width: 'minmax(110px,1fr)',
      hideOnMobile: true,
      render: row => <span className="mist-muted">{row.factories.length ? row.factories.join('、') : '—'}</span>,
    },
    {
      key: 'ordered',
      header: '订单量',
      align: 'right',
      width: '92px',
      render: row => `${row.ordered} ${row.unit}`,
    },
    {
      key: 'available',
      header: '已完工 / 可用',
      align: 'right',
      width: '104px',
      hideOnMobile: true,
      render: row => `${row.available} ${row.unit}`,
    },
    {
      key: 'shipped',
      header: '已排正式出运',
      align: 'right',
      width: '104px',
      hideOnMobile: true,
      render: row => `${row.shipped} ${row.unit}`,
    },
    {
      key: 'planned',
      header: '已编计划',
      align: 'right',
      width: '92px',
      render: row => `${row.planned} ${row.unit}`,
    },
    {
      key: 'remaining',
      header: '剩余未排',
      align: 'right',
      width: '96px',
      render: row => <Mono>{row.remainingOrdered} {row.unit}</Mono>,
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
        <Dropdown<string> label={uiText('客户')} value={customerFilter} onChange={setCustomerFilter} options={customerOptions} />
        <Dropdown<string> label={uiText('工厂')} value={factoryFilter} onChange={setFactoryFilter} options={factoryOptions} />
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
        {business && (
          <Button variant={selectedLineIds.length > 0 ? undefined : 'primary'} icon={Plus} disabled={locked} data-ai-guide="shipping-plans.create" data-ai-guide-label={uiText('新建出运计划')} onClick={() => setEditorState({})}>
            {uiText('新建出运计划')}
          </Button>
        )}
      </Toolbar>

      {business && focusedPoolRow && (
        <Banner
          variant="status"
          tone="accent"
          title={ui`已定位待排条目 · ${focusedPoolRow.orderCode} · ${focusedPoolRow.style}（可排 ${focusedPoolRow.remainingOrdered} ${focusedPoolRow.unit}）`}
          actions={
            <Button
              size="sm"
              icon={Plus}
              disabled={locked}
              onClick={() => setEditorState({ presetLines: [buildPresetLine(focusedPoolRow, 0)] })}
            >
              {uiText('立即编入出运计划')}
            </Button>
          }
        />
      )}

      <Card>
        <CardHeader
          title={ui`已编排出运计划（${filteredPlans.length}）`}
          tools={
            <div className="mist-row" style={{ gap: 6 }}>
              <Pill tone={planMeta.pendingCount > 0 ? 'accent' : 'neutral'}>{ui`待转 ${planMeta.pendingCount}`}</Pill>
              {planMeta.convertedCount > 0 && <Pill tone="ok">{ui`已转 ${planMeta.convertedCount}`}</Pill>}
            </div>
          }
        />
        <DataTable
          ariaLabel={uiText('出运计划列表')}
          rows={filteredPlans}
          rowKey={p => p.id}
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
                title={uiText(`还没有${domain === 'fabric' ? '面料' : '成衣'}出运计划`)}
                action={business ? <Button icon={Plus} onClick={() => setEditorState({})}>{uiText('新建出运计划')}</Button> : undefined}
              />
            )
          }
        />
      </Card>

      <Card>
        <CardHeader
          title={ui`待发余量池（${filteredPool.length}）`}
          tools={
            business && selectedLineIds.length > 0 ? (
              <div className="mist-row" style={{ gap: 8 }}>
                <span className="mist-muted">{ui`已选 ${selectedLineIds.length} 项`}</span>
                <Button size="sm" variant="quiet" onClick={() => { setSelectedLineIds([]); setSelectionError(''); }}>
                  {uiText('清空勾选')}
                </Button>
                <Button size="sm" variant="primary" icon={Plus} disabled={locked} onClick={openPlanFromSelection}>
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
          plan={editorState.plan}
          presetLines={editorState.presetLines}
          defaultCustomerId={customerFilter !== 'all' ? customerFilter : undefined}
          onClose={() => setEditorState(null)}
          onSaved={() => {
            setSelectedLineIds([]);
            setEditorState(null);
            toast(editorState.plan ? '出运计划已更新' : '出运计划已创建');
          }}
        />
      )}

      <Dialog
        open={!!cancelTarget}
        title={cancelTarget ? ui`取消出运计划 ${cancelTarget.code}` : uiText('取消出运计划')}
        onClose={() => { if (!cancelBusy) setCancelTarget(null); }}
        footer={
          <>
            <Button disabled={cancelBusy} onClick={() => setCancelTarget(null)}>{uiText('返回')}</Button>
            <Button variant="danger" loading={cancelBusy} disabled={cancelBusy} onClick={() => void confirmCancelPlan()}>
              {uiText('确认取消')}
            </Button>
          </>
        }
      >
        {cancelError && <FailureNotice title="取消失败" detail={cancelError} />}
        <Field label={uiText('取消原因')}>
          <TextArea
            aria-label={uiText('取消原因')}
            value={cancelReason}
            onChange={e => setCancelReason(e.target.value)}
          />
        </Field>
      </Dialog>
    </div>
  );
}

function ShippingPlanEditorDialog({
  state,
  planIndex,
  domain,
  plan,
  presetLines,
  defaultCustomerId,
  onClose,
  onSaved,
}: {
  state: MistState;
  planIndex: ShippingPlanIndex;
  domain: 'garment' | 'fabric';
  plan?: FulfillmentShippingPlan;
  presetLines?: EditorLine[];
  defaultCustomerId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const { run, saving, pending } = useMistWorkspace();
  const [targetDate, setTargetDate] = React.useState(plan?.targetDate || today());
  const [consignee, setConsignee] = React.useState(plan?.consignee || '');
  const [portOfDischarge, setPortOfDischarge] = React.useState(plan?.portOfDischarge || '');
  const [mode, setMode] = React.useState<'sea' | 'air' | ''>(plan?.mode || '');
  const [note, setNote] = React.useState(plan?.note || '');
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

  const currentSnapshot = React.useMemo(
    () =>
      stableJson({
        targetDate,
        consignee,
        portOfDischarge,
        mode,
        note,
        lines: lines.map(row => ({
          orderId: row.orderId,
          lineId: row.lineId,
          productionId: row.productionId || '',
          quantity: row.quantity,
          note: row.note,
        })),
      }),
    [targetDate, consignee, portOfDischarge, mode, note, lines],
  );
  const initialSnapshotRef = React.useRef<string | null>(null);
  if (initialSnapshotRef.current === null) initialSnapshotRef.current = currentSnapshot;
  const unsaved = useUnsavedGuard({ dirty: currentSnapshot !== initialSnapshotRef.current });
  const requestClose = () => {
    if (!busy) unsaved.guard(onClose);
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
      const stats = lineStatsIndexed(planIndex, line.id, plan?.id);
      if (stats.remaining <= 0 && !planLineIdSet.has(line.id)) continue;
      const po = orderPoNumber(order);
      const extra = line as { due?: string; note?: string };
      const cleanNote = typeof extra.note === 'string' ? extra.note.trim().replace(/^[\s·]+|[\s·]+$/g, '') : '';
      const suffix = [
        extra.due ? ui`交期 ${extra.due}` : '',
        cleanNote ? cleanNote.slice(0, 20) : '',
        ui`可排 ${stats.remaining} ${line.unit}`,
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
            label: [order.customer, po || order.code, `${line.style} · ${line.name}`, branch.factory, suffix].filter(Boolean).join(' · '),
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
          label: [order.customer, po || order.code, `${line.style} · ${line.name}`, suffix].filter(Boolean).join(' · '),
        });
      }
    }
    return { eligibleCandidates: items, candidateByValue };
  }, [state, planIndex, domain, plan, locale, englishReady]);

  const anchorOrder = React.useMemo(() => {
    const firstOrderId = lines.find(l => l.orderId)?.orderId;
    return firstOrderId ? planIndex.ordersById.get(firstOrderId) : undefined;
  }, [lines, planIndex.ordersById]);

  const baseOptionData = React.useMemo(() => {
    const filtered = eligibleData.eligibleCandidates.filter(item => {
      if (anchorOrder) {
        return item.customerId === anchorOrder.customerId && item.domestic === isDomesticOrder(anchorOrder);
      }
      if (defaultCustomerId && !plan) return item.customerId === defaultCustomerId;
      return true;
    });
    const baseValueSet = new Set(filtered.map(item => item.value));
    const baseOptions = [emptyOption, ...filtered.map(item => ({ value: item.value, label: item.label }))];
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
          .map(item => ({ value: item.value, label: item.label })),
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
        label: [order.customer, po || order.code, `${line.style} · ${line.name}`, branch?.factory || '', ui`可排 ${stats.remaining} ${line.unit}`].filter(Boolean).join(' · '),
      },
    ];
  };

  const selectCandidate = (index: number, value: string) => {
    const item = eligibleData.candidateByValue.get(value);
    setLines(all =>
      all.map((row, i) =>
        i === index
          ? item
            ? {
                ...row,
                orderId: item.orderId,
                lineId: item.lineId,
                productionId: item.productionId,
                quantity: row.quantity || item.remaining,
              }
            : { ...row, orderId: '', lineId: '', productionId: undefined, quantity: '' }
          : row,
      ),
    );
  };

  const updateRow = (index: number, patch: Partial<EditorLine>) => {
    setLines(all => all.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const submit = async () => {
    if (busy || saving || !!pending) return;
    setFailure('');
    if (!targetDate.trim()) {
      setFailure('请填写目标船期');
      return;
    }
    const cleaned = lines
      .filter(l => l.orderId && l.lineId)
      .map(l => ({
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
    if (cleaned.some(l => !Number.isFinite(l.quantity) || l.quantity <= 0)) {
      setFailure('每条明细的计划数量须大于 0');
      return;
    }
    setBusy(true);
    unsaved.release();
    try {
      await run({
        type: 'fulfillment.shippingPlans.save',
        payload: {
          ...(plan ? { id: plan.id } : {}),
          targetDate: targetDate.trim(),
          ...(consignee.trim() ? { consignee: consignee.trim() } : {}),
          ...(portOfDischarge.trim() ? { portOfDischarge: portOfDischarge.trim() } : {}),
          ...(mode ? { mode } : {}),
          lines: cleaned,
          ...(note.trim() ? { note: note.trim() } : {}),
        },
      });
      onSaved();
    } catch (e) {
      unsaved.restore();
      setFailure(e instanceof Error ? e.message : '出运计划未保存');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog
        open={true}
        title={uiText(plan ? `编辑出运计划 ${plan.code}` : '新建出运计划')}
        width={780}
        onClose={requestClose}
        footer={
          <>
            <Button disabled={busy} onClick={requestClose}>{uiText('取消')}</Button>
            <Button variant="primary" loading={busy} disabled={busy || saving || !!pending} onClick={() => void submit()}>
              {uiText(plan ? '保存修改' : '保存计划')}
            </Button>
          </>
        }
      >
      <div className="mist-col" style={{ gap: 14 }}>
        {failure && <FailureNotice title="出运计划未保存" detail={failure} />}
        <FormGrid>
          <Field label={uiText('目标船期')} required>
            <TextInput aria-label={uiText('目标船期')} type="date" value={targetDate} onChange={e => setTargetDate(e.target.value)} />
          </Field>
          <Field label={uiText('拟发收货方 / 指定成衣厂')}>
            <TextInput aria-label={uiText('拟发收货方 / 指定成衣厂')} value={consignee} onChange={e => setConsignee(e.target.value)} />
          </Field>
          <Field label={uiText('拟发目的港')}>
            <OptionInput
              ariaLabel="拟发目的港"
              options={mode === 'air' ? DISCHARGE_AIRPORTS : DISCHARGE_PORTS}
              value={portOfDischarge}
              onChange={setPortOfDischarge}
            />
          </Field>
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
                      onChange={e => updateRow(idx, { quantity: e.target.value === '' ? '' : Number(e.target.value) })}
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
                    <Button size="sm" variant="quiet" onClick={() => setLines(all => all.filter((_, i) => i !== idx))}>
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
              onClick={() => setLines(all => [...all, { key: `add-${Date.now()}-${all.length}`, orderId: '', lineId: '', quantity: '', note: '' }])}
            >
              {uiText('增加条目')}
            </Button>
          </div>
        </div>

        <Field label={uiText('计划备注')}>
          <TextArea aria-label={uiText('计划备注')} value={note} onChange={e => setNote(e.target.value)} />
        </Field>
      </div>
      </Dialog>
      {unsaved.dialog}
    </>
  );
}
