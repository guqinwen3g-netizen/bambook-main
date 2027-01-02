import {ClaimRepairWork,repairRecordSpec,repairHandbackSpec,repairDispatchSpec,repairReturnSpec} from './ClaimRepairWork';
import {MistPresentedErrorContext} from '../../runtime/errorPresentation';
import {latestClaimRepair,pendingRepairDispatch,unrecordedRepairDispatch,warehouseIdOfStockPosition} from '../../../../../server/src/shared/mistClaimInventory';
import { materialDeliveryRequired, materialDeliveryRows, materialDeliveryTargets } from '../../../../../server/src/shared/mistInternalFabric';
import { stockName } from '../businessNames';
import { interfaceLocale, uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** 库存与仓储：面料 / 成衣业务组各自的实物台账；按单位分开汇总，详情为“事实 → 可做的动作 → 流水”。 */
import React from 'react';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { ArrowRightLeft, Bookmark, Boxes, ClipboardCheck, Download, Layers, PackageMinus, PackagePlus, Plus, SearchX, Shirt, Trash2, Truck, Undo2, Warehouse } from 'lucide-react';
import { Banner, Button, Card, CardButton, useTabNavigation, DataTable, Dropdown, EmptyState, Facts, KeyValue, MistPage, Mono, PageHeader, Pagination, Pill, Pipeline, SearchField, Select, TextLink, Tile, Timeline, Toolbar, type Column, type Tone } from '../../../../../components/mist';
import type { MistCommand, MistState } from '../../../../../server/src/shared/mistWorkspace';
import type { FulfillmentPurchase, FulfillmentShipment, FulfillmentStock } from '../../../../../server/src/shared/mistFulfillment';
import { addToMap, addToMapRounded, mapNumber } from '../../../../../server/src/shared/numericMap';
import { mistMoneyMinor, purchaseLineAmountMinor } from '../../../../../server/src/shared/mistWorkspacePure';
import { relationHoldReason, supplierRelationArchivedReason } from '../../../../../server/src/shared/mistRelationHold';
import { supplierUnavailableReason } from '../../../../../server/src/shared/mistSupplierStatus';
import { freeQuantity, fulfillmentPositions, fulfillmentSourceLabel, OTHER_RECEIPT_REASONS, reservationOpen, stockIssueRemaining, stockReservedQuantity } from '../../../../../server/src/shared/mistFulfillment';
import { stockAgeDays, stockInTransit, stockUnitCost } from '../../../../../server/src/shared/mistStockOperations';
import { isLineClosed } from '../../../../../server/src/shared/mistOrderClosure';
import { unresolvedCommercialLoanSource } from '../../../../../server/src/shared/mistCommercialSampleLoan';
import {isSampleLoanHold,stockSampleLoanQuantity,stockLoanAdjustedValuationQuantity} from '../../../../../server/src/shared/mistStockSampleLoan';
import { CURRENCIES, UNITS, localizedUnitOptions } from '../../runtime/tradeOptions';
import { businessDate, businessNow } from '../../runtime/businessClock';
import type { ClaimInventoryWarehouse } from '../../../../../server/src/shared/mistClaimInventory';
import { View } from '../../../../../types';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { preferredDomain, rememberPreferredDomain } from '../../runtime/domainPreference';
import { Nav, useNav } from '../../nav';
import { ModuleEditorDialog, ModuleWorkbench, type ModuleEditorSpec } from './ModuleWorkbench';
import { choiceField, deliveryTargetPayload, emptyOption, exportRecords, field, number, parseRolls, PositionSummary, RecordFiles, SourceLink, text, today, useEditor } from './fulfillmentKit';
import { useRouteDraft } from './useRouteDraft';
import { ActionBar, DetailBlock, DetailBody, ListDetail, shortWhen, useTablePagination } from './pageKit';
import { businessWhen } from './pageKit';
import { FailureNotice } from '../../runtime/FailureNotice';
import { InlineReviewBar } from '../InlineReviewBar';
import { useRevisionLock, validRevision, type RevisionLockSnapshot as LockSnapshot } from './useRevisionLock';
import { isOrderWritableInScope } from './PricingPage';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
const DISCRETE_COUNT_UNITS = new Set(['件', '套', '条', '双', '个', '粒', '对', '张', '箱', '份', 'pcs', 'pc', 'pair', 'pairs', 'set', 'sets', 'ctn', 'carton', 'box']);

type Domain = 'fabric' | 'garment';
type StateFilter = 'all' | 'available' | 'inspecting' | 'isolated' | 'lent' | 'cleared';
type SourceFilter = 'all' | 'purchase' | 'claimReturn' | 'other';
// Split by business group, not by material: the garment group's stock also holds trims and fabric for its orders.
const DOMAIN_LABEL: Record<Domain, string> = { fabric: '面料业务', garment: '成衣业务' };
const MOVE_LABEL: Record<string, string> = { receive: '实际入库', issue: '出库', return: '按原出库退回', move: '移位', lock: '隔离锁定', unlock: '批准解锁', scrap: '报废出库', reject: '转为拒收', adjust: '盘点调整', transferOut: '调拨出仓', transferIn: '调拨到仓', reserve: '预留', release: '释放预留', reverse: '冲回入库' };
/** Lots older than this with goods still available are flagged as slow-moving. */
const SLOW_DAYS = 90;
const PAGE_SIZE = 20;
const sourceKindOf = (stock: FulfillmentStock): Exclude<SourceFilter, 'all'> => stock.sourceKind === 'claimReturn' ? 'claimReturn' : stock.sourceKind === 'other' ? 'other' : 'purchase';
const confirmField = (label: string) => field('confirm', label, 'checkbox', false);
const confirmed = (v: Record<string, unknown>): true => { if (v.confirm !== true) throw new Error('请勾选确认'); return true; };
const round = (value: number) => Math.round(value * 10000) / 10000;
function parseDecimalParts(value: number): { sign: bigint; digits: bigint; scale: number } | null {
  if (!Number.isFinite(value)) return null;
  if (value === 0) return { sign: BigInt(1), digits: BigInt(0), scale: 0 };
  const sign = value < 0 ? BigInt(-1) : BigInt(1);
  const [mantissa, expPart] = String(Math.abs(value)).toLowerCase().split('e');
  const exp = expPart ? Number(expPart) : 0;
  if (!Number.isSafeInteger(exp) || Math.abs(exp) > 320) return null;
  const dot = mantissa.indexOf('.');
  const rawDigits = dot === -1 ? mantissa : mantissa.slice(0, dot) + mantissa.slice(dot + 1);
  if (!/^\d+$/.test(rawDigits)) return null;
  const fracLen = dot === -1 ? 0 : mantissa.length - dot - 1;
  const netScale = fracLen - exp;
  if (netScale >= 0) {
    return { sign, digits: BigInt(rawDigits), scale: netScale };
  }
  return { sign, digits: BigInt(rawDigits) * (BigInt(10) ** BigInt(-netScale)), scale: 0 };
}
function toScaledTicks(value: number, scale: number): number | null {
  if (!Number.isFinite(value)) return null;
  if (value === 0) return 0;
  const maxAbs = Number.MAX_SAFE_INTEGER / (10 ** scale);
  if (Math.abs(value) > maxAbs) return null;
  const parts = parseDecimalParts(value);
  if (!parts) return null;
  const shift = scale - parts.scale;
  let ticks: bigint;
  if (shift >= 0) {
    ticks = parts.digits * (BigInt(10) ** BigInt(shift));
  } else {
    const divisor = BigInt(10) ** BigInt(-shift);
    ticks = (parts.digits + divisor / BigInt(2)) / divisor;
  }
  if (ticks > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const num = Number(ticks);
  return num === 0 ? 0 : Number(parts.sign) * num;
}
/** 按双方实际十进制系数与小数位数精确相乘后再 half-up 到分；超界或异常值返回 null（绝不抛异常）。 */
export function exactProductMinor(qty: number, price: number): number | null {
  if (!Number.isFinite(qty) || !Number.isFinite(price)) return null;
  if (qty >= 0 && price >= 0) {
    try {
      return purchaseLineAmountMinor(qty, price);
    } catch {
      // 超出 purchaseLineAmountMinor 约束（如 >4 位小数或超界）时继续按实际十进制精度精确乘法。
    }
  }
  const q = parseDecimalParts(qty);
  const p = parseDecimalParts(price);
  if (!q || !p) return null;
  // 数量或单价超出安全 4 位定点范围时视为超界，避免 1e12 * 1 等非法大数通过。
  const maxQty = BigInt(Number.MAX_SAFE_INTEGER) / BigInt(10000);
  if (q.digits > BigInt(0) && (q.scale === 0 ? q.digits > maxQty : q.digits / (BigInt(10) ** BigInt(q.scale)) > maxQty)) return null;
  if (p.digits > BigInt(0) && (p.scale === 0 ? p.digits > maxQty : p.digits / (BigInt(10) ** BigInt(p.scale)) > maxQty)) return null;
  const product = q.digits * p.digits;
  if (product === BigInt(0)) return 0;
  const shift = 2 - (q.scale + p.scale);
  let cents: bigint;
  if (shift >= 0) {
    cents = product * (BigInt(10) ** BigInt(shift));
  } else {
    const divisor = BigInt(10) ** BigInt(-shift);
    cents = (product + divisor / BigInt(2)) / divisor;
  }
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const out = Number(cents);
  return out === 0 ? 0 : Number(q.sign * p.sign) * out;
}
const isReturn = (stock: FulfillmentStock) => stock.sourceKind === 'claimReturn';
/** Physical receipt dates drive both aging and export; registration timestamps are only a fallback. */
const stockReceiptDay = (state:MistState,stock:FulfillmentStock) => {
  const received=stock.sourceKind==='claimReturn'?state.fulfillment.receivedRecords.find(row=>row.stockId===stock.id)?.receivedAt:state.fulfillment.receipts.find(row=>row.id===stock.receiptId)?.date;
  const instant=received&&Number.isFinite(Date.parse(received))?received:stock.createdAt;
  return Number.isFinite(Date.parse(instant))?businessDate(instant):'';
};
const inventoryAgeDays = (state:MistState,stock:FulfillmentStock,now:string) => stockAgeDays({createdAt:stockReceiptDay(state,stock)},now);
const stockCountSource = (state:MistState,stock:FulfillmentStock) => stableJson({stock,pending:(state.fulfillment.stockCounts||[]).filter(row=>row.state==='pending'&&row.lines.some(line=>line.stockId===stock.id)).map(row=>row.id).sort()});
/** Same basis as the finance projection's referenceAmount: isolated quantity × contract price. */
const recoveryReference = (root: MistState, returnId: string, canCost = true) => {
  const f = root.fulfillment, row = f.stockMovements.find(m => m.id === returnId), stock = row && f.stock.find(x => x.id === row.stockId), purchase = stock && f.purchases.find(x => x.id === stock.purchaseId);
  if (!canCost || purchase?.priceMasked) return { amount: null, currency: purchase?.currency || '' };
  const qty = row?.quarantinedQuantity, price = purchase?.price;
  const minor = typeof qty === 'number' && typeof price === 'number' ? exactProductMinor(qty, price) : null;
  const amount = minor !== null ? minor / 100 : null;
  return { amount, currency: purchase?.currency || '' };
};

/** Net quantity issued from this batch (issues minus returns recorded against them). */
export function stockOutstanding(root: MistState, stock: FulfillmentStock) {
  return round(root.fulfillment.stockMovements.filter(movement => movement.stockId === stock.id && movement.kind === 'issue').reduce((sum, movement) => sum + stockIssueRemaining(root, movement.id), 0));
}
/** Quality / availability state from recorded quantities only. */
/** Lot held by an open incoming inspection (IQC), not a failed lot. */
export const stockAwaitingIqc = (root: MistState, stock: FulfillmentStock) => root.fulfillment.qcTasks.some(task => task.kind === 'incoming' && task.incoming?.stockId === stock.id && !task.incoming.releasedAt);
export function stockState(root: MistState, stock: FulfillmentStock): Exclude<StateFilter, 'all'> {
  if ((stock.locked || 0) > 0) return stockAwaitingIqc(root, stock) ? 'inspecting' : 'isolated';
  return stock.available > 0 ? 'available' : stockSampleLoanQuantity(stock)>0?'lent':'cleared';
}
const STATE_LABEL: Record<Exclude<StateFilter, 'all'>, string> = { available: '可用', inspecting: '待来料检验', isolated: '隔离待处置', lent:'借样在外', cleared: '已出清' };
const STATE_PILL: Record<Exclude<StateFilter, 'all'>, string> = { available: '可用', inspecting: '待检', isolated: '隔离中', lent:'借样在外', cleared: '已出清' };
const STATE_TONE: Record<Exclude<StateFilter, 'all'>, Tone> = { available: 'ok', inspecting: 'accent', isolated: 'warn', lent:'warn', cleared: 'neutral' };
const STATE_PRIORITY: Record<Exclude<StateFilter, 'all'>, number> = { isolated: 0, inspecting: 1, available: 2, lent: 3, cleared: 4 };
type StockDerived = {
  domain: Domain | undefined;
  state: Exclude<StateFilter, 'all'>;
  sourceKind: Exclude<SourceFilter, 'all'>;
  outstanding: number;
  inTransit: number;
  receiptDay: string;
  ageDays: number;
  displayName: string;
  purchase: FulfillmentPurchase | undefined;
  returnCode: string | undefined;
  warehouseName: string;
  positions: ReturnType<typeof fulfillmentPositions>;
  searchText: string;
};
const domainOf = (root: MistState, stock: FulfillmentStock): Domain | undefined => root.orders.find(order => order.id === stock.orderId)?.type as Domain | undefined || root.fulfillment.purchases.find(purchase => purchase.id === stock.purchaseId)?.domain;
/** Per-unit totals; different units are never added together. */
function byUnit(rows: FulfillmentStock[], value: (stock: FulfillmentStock) => number) {
  const totals = new Map<string, number>();
  for (const stock of rows) { const amount = value(stock); if (amount > 0) addToMapRounded(totals, stock.unit, amount, 4); }
  return [...totals.entries()].sort((a, b) => b[1] - a[1]);
}
function UnitLines({ totals, tone }: { totals: Array<[string, number]>; tone?: Tone }) {
  if (!totals.length) return <b>0</b>;
  return <b className={`mist-unit-lines${tone ? ` mist-tone-${tone}` : ''}`}>{totals.slice(0, 2).map(([unit, amount]) => { const label = uiUnit(unit); return <span key={unit}>{amount}{label ? <small>{label}</small> : null}</span>; })}{totals.length > 2 && <small>{uiText("另 ")}{uiText(totals.length - 2)}{uiText(" 种单位")}</small>}</b>;
}
const unitSuffix = (unit?: string | null) => {
  const u = uiUnit(unit);
  return u ? (interfaceLocale() === 'en-US' ? ` ${u}` : u) : '';
};

export function InventoryPage() {
  useInterfaceLanguage();
  const presentedError=React.useContext(MistPresentedErrorContext);
  const { state, workspace, run, error, refresh, loading, saving, pending, pendingCreate, getLiveRevision } = useMistWorkspace(), session = useMistSession(), editor = useEditor(), nav = useNav(), { route, go } = nav;
  const curWorkspaceId = workspace?.id ?? '';
  const curAuthKey = `${session.sessionKey || ''}\0${session.user?.id || ''}`;
  const scopeKey = `${curWorkspaceId}\0${curAuthKey}`;
  const maxLiveRev = (a?: number, b?: number) => {
    const g = validRevision(a), p = validRevision(b);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const liveSource = React.useRef({ state, revision: maxLiveRev(getLiveRevision?.(), workspace?.revision), getLiveRevision, access: workspace?.access, userId: session.user?.id || '' });
  const prevScopeRef = React.useRef({ workspaceId: curWorkspaceId, authKey: curAuthKey });
  React.useLayoutEffect(() => {
    liveSource.current = { state, revision: maxLiveRev(getLiveRevision?.(), workspace?.revision), getLiveRevision, access: workspace?.access, userId: session.user?.id || '' };
  }, [state, workspace?.revision, workspace?.access, session.user?.id, getLiveRevision]);
  const stripExpectedRevision = (options?: Parameters<typeof run>[1]) => {
    if (!options || !('expectedRevision' in options)) return options;
    const { expectedRevision: _drop, ...rest } = options;
    return Object.keys(rest).length ? rest : undefined;
  };
  const todayDay = businessDate(businessNow());
  const f = state?.fulfillment;
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const canReadCustomers = session.hasPermission('relations:read');
  const isSupplierHostedWarehouse = (w?: { supplierId?: string; custodian?: string } | null) =>
    Boolean(w && (w.supplierId || w.custodian === 'supplier'));
  const hiddenCounterpartyNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskInvText = React.useCallback(
    (raw?: string) => (raw && hiddenCounterpartyNames.length ? replaceHiddenCounterpartyNames(raw, hiddenCounterpartyNames) : raw || ''),
    [hiddenCounterpartyNames],
  );
  const maskWarehouseName = (w?: { name: string; supplierId?: string; custodian?: string } | null) =>
    !w ? '仓库不可用' : (isSupplierHostedWarehouse(w) && !canReadSuppliers ? uiText('已隐藏') : maskInvText(w.name));
  const maskWarehouseAddress = (w?: { address: string; supplierId?: string; custodian?: string } | null) =>
    !w ? '' : (isSupplierHostedWarehouse(w) && !canReadSuppliers ? uiText('已隐藏') : maskInvText(w.address));
  const maskInvLocation = React.useCallback(
    (loc?: string | null, wh?: { name?: string; supplierId?: string; custodian?: string } | null, extraFactory?: string | null) => {
      if (!loc) return '';
      if (wh && isSupplierHostedWarehouse(wh) && !canReadSuppliers) return uiText('已隐藏');
      const masked = maskSupplierLocation(loc, state, canReadSuppliers, { factory: extraFactory });
      return masked === uiText('已隐藏') ? masked : maskInvText(masked);
    },
    [state, canReadSuppliers, maskInvText],
  );
  const safeInitialWarehouseLocation = (whId?: string) => {
    const w = f?.warehouses.find(row => row.id === whId);
    if (!w) return '';
    if (isSupplierHostedWarehouse(w) && !canReadSuppliers) return '';
    return maskInvText(w.name) !== w.name ? '' : w.name;
  };
  const supplierWarehouseBlocker = (liveState: MistState | null | undefined, supplierId: string, day: string): string => {
    if (!supplierId) return '';
    const supplier = liveState?.market.suppliers.find(s => s.id === supplierId);
    if (!supplier) return '所选保管单位不存在';
    const unavailable = supplierUnavailableReason(supplier, day);
    if (unavailable) return unavailable;
    const archived = liveState ? supplierRelationArchivedReason(liveState, supplier.id) : '';
    if (archived) return archived;
    const held = liveState ? relationHoldReason(liveState, { supplierId: supplier.id }) : '';
    if (held) return held;
    return '';
  };
  const isTransferTargetWarehouseAvailable = (w: ClaimInventoryWarehouse | undefined, liveState: MistState | null | undefined, day: string): boolean => {
    if (!w || !w.active) return false;
    if (!isSupplierHostedWarehouse(w)) return true;
    const matched = w.supplierId
      ? liveState?.market.suppliers.find(s => s.id === w.supplierId)
      : liveState?.market.suppliers.find(s => s.name === w.name);
    if (w.supplierId && !matched) return false;
    if (matched && supplierUnavailableReason(matched, day)) return false;
    const sid = w.supplierId || matched?.id || '';
    if (sid && liveState && (supplierRelationArchivedReason(liveState, sid) || relationHoldReason(liveState, { supplierId: sid }))) return false;
    return true;
  };
  const inventoryIndex = React.useMemo(() => {
    const orderById = new Map<string, MistState['orders'][number]>();
    const orderLineByOrderAndId = new Map<string, MistState['orderLines'][number]>();
    const productBySku = new Map<string, MistState['market']['products'][number]>();
    const purchaseById = new Map<string, FulfillmentPurchase>();
    const returnReceiptById = new Map<string, MistState['fulfillment']['returnReceipts'][number]>();
    const warehouseById = new Map<string, ClaimInventoryWarehouse>();
    const receivedAtByStockId = new Map<string, string>();
    const receiptDateById = new Map<string, string>();
    const awaitingIqcStockIds = new Set<string>();
    const outstandingByStockId = new Map<string, number>();
    const inTransitByStockId = new Map<string, number>();
    const receiptUsedByTransferKey = new Map<string, number>();
    const stockDerivedById = new Map<string, StockDerived>();
    const activeWarehouses: Array<{ value: string; label: string; preserveLabel?: boolean }> = [];
    const fabricLineIds: string[] = [];
    let lineOptions: Array<{ value: string; label: string; preserveLabel?: boolean }> = [emptyOption];
    if (!state) {
      return {
        orderById, purchaseById, returnReceiptById, warehouseById, receiptUsedByTransferKey,
        stockDerivedById, activeWarehouses, fabricLineIds, lineOptions,
      };
    }
    for (const o of state.orders) {
      if (!orderById.has(o.id)) orderById.set(o.id, o);
    }
    const isOrderOpenForStock = (o: MistState['orders'][number] | undefined) =>
      !!o && !['cancelled', 'void'].includes(o.governance?.status || '') && o.governance?.cancellation?.status !== 'pending';
    const rawLines: Array<{ value: string; label: string; preserveLabel?: boolean; unit: string; customerId: string }> = [];
    const labelCounts = new Map<string, number>();
    for (const line of state.orderLines) {
      const key = `${line.orderId}\0${line.id}`;
        if (!orderLineByOrderAndId.has(key)) orderLineByOrderAndId.set(key, line);
      const order = orderById.get(line.orderId);
      if (order?.type === 'fabric') fabricLineIds.push(line.id);
      if (!isOrderOpenForStock(order) || isLineClosed(line as Parameters<typeof isLineClosed>[0]) || !isOrderWritableInScope(order, state, workspace?.access, session.user?.id || '')) continue;
      const label = `${order?.code || ''} · ${maskInvText(line.style)} · ${maskInvText(line.name)}`;
      rawLines.push({ value: line.id, label, preserveLabel: true, unit: line.unit, customerId: order?.customerId || '' });
      addToMap(labelCounts, label, 1);
    }
    const seenLabels = new Map<string, number>();
    lineOptions = [emptyOption, ...rawLines.map(r => {
      if (mapNumber(labelCounts, r.label) <= 1) return { value: r.value, label: r.label, preserveLabel: true };
      const idx = addToMap(seenLabels, r.label, 1);
      return { value: r.value, label: `${r.label} (#${idx})`, preserveLabel: true };
    })];
    for (const product of state.market.products) {
      if (!productBySku.has(product.sku)) productBySku.set(product.sku, product);
    }
    const ff = state.fulfillment;
    for (const p of ff.purchases) {
      if (!purchaseById.has(p.id)) purchaseById.set(p.id, p);
    }
    for (const rt of ff.returnReceipts || []) {
      if (!returnReceiptById.has(rt.id)) returnReceiptById.set(rt.id, rt);
    }
    for (const w of ff.warehouses || []) {
      if (!warehouseById.has(w.id)) warehouseById.set(w.id, w);
      if (w.active) activeWarehouses.push({ value: w.id, label: `${w.code} · ${isSupplierHostedWarehouse(w) && !canReadSuppliers ? uiText('已隐藏') : maskInvText(w.name)}`, preserveLabel: true });
    }
    for (const rec of ff.receivedRecords || []) {
      if (!receivedAtByStockId.has(rec.stockId)) receivedAtByStockId.set(rec.stockId, rec.receivedAt);
    }
    for (const r of ff.receipts || []) {
      if (!receiptDateById.has(r.id)) receiptDateById.set(r.id, r.date);
      if (!r.reversed && r.factoryTransferId) {
        const tKey = `${r.purchaseId}\0${r.factoryTransferId}`;
        addToMapRounded(receiptUsedByTransferKey, tKey, r.quantity + r.rejected, 4);
      }
    }
    for (const task of ff.qcTasks || []) {
      if (task.kind === 'incoming' && task.incoming?.stockId && !task.incoming.releasedAt) {
        awaitingIqcStockIds.add(task.incoming.stockId);
      }
    }
    const returnedTicksByIssueId = new Map<string, number>();
    for (const m of ff.stockMovements || []) {
      if (m.kind === 'return' && m.issueId) {
        const ticks = toScaledTicks(m.quantity, 4);
        if (ticks !== null) addToMap(returnedTicksByIssueId, m.issueId, ticks);
      }
    }
    for (const m of ff.stockMovements || []) {
      if (m.kind === 'issue') {
        const issueTicks = toScaledTicks(m.quantity, 4);
        if (issueTicks === null) continue;
        const retTicks = mapNumber(returnedTicksByIssueId, m.id);
        const remaining = (issueTicks - retTicks) / 10000;
        addToMap(outstandingByStockId, m.stockId, remaining);
      }
    }
    for (const [stockId, total] of outstandingByStockId) {
      outstandingByStockId.set(stockId, round(total));
    }
    const inTransitTicksByStockId = new Map<string, number>();
    for (const t of ff.stockTransfers || []) {
      if (t.state === 'inTransit') {
        const ticks = toScaledTicks(t.quantity, 4);
        if (ticks !== null) addToMap(inTransitTicksByStockId, t.stockId, ticks);
      }
    }
    for (const [stockId, ticks] of inTransitTicksByStockId) {
      inTransitByStockId.set(stockId, Math.round(ticks) / 10000);
    }
    const itemNameOf = (orderId: string, lineId: string): string | undefined => {
      const line = orderLineByOrderAndId.get(`${orderId}\0${lineId}`);
      if (!line) return undefined;
      return productBySku.get(line.style)?.name || line.name;
    };
    const nowRef = `${todayDay}T12:00:00+08:00`;
    for (const stock of ff.stock || []) {
      const purchase = stock.purchaseId ? purchaseById.get(stock.purchaseId) : undefined;
      const stockDomain = (orderById.get(stock.orderId)?.type as Domain | undefined) || purchase?.domain;
      const st: Exclude<StateFilter, 'all'> = (stock.locked || 0) > 0
        ? (awaitingIqcStockIds.has(stock.id) ? 'inspecting' : 'isolated')
        : stock.available > 0 ? 'available' : stockSampleLoanQuantity(stock) > 0 ? 'lent' : 'cleared';
      const sourceKind = sourceKindOf(stock);
      const outstanding = outstandingByStockId.get(stock.id) || 0;
      const inTransit = inTransitByStockId.get(stock.id) || 0;
      const received = stock.sourceKind === 'claimReturn'
        ? receivedAtByStockId.get(stock.id)
        : (stock.receiptId ? receiptDateById.get(stock.receiptId) : undefined);
      const instant = received && Number.isFinite(Date.parse(received)) ? received : stock.createdAt;
      const receiptDay = Number.isFinite(Date.parse(instant)) ? businessDate(instant) : '';
      const ageDays = stockAgeDays({ createdAt: receiptDay }, nowRef);
      const rawDisplayName = purchase?.kind === 'processing' && !purchase.stageTerms?.intermediate
        ? itemNameOf(purchase.orderId, purchase.lineId) || stock.name
        : (purchase ? (purchase.kind === 'finished' ? itemNameOf(purchase.orderId, purchase.lineId) || purchase.description : purchase.description) : undefined) || stock.name;
      const displayName = maskInvText(rawDisplayName);
      const retCode = stock.returnReceiptId ? returnReceiptById.get(stock.returnReceiptId)?.code : undefined;
      const whObj = stock.warehouseId ? warehouseById.get(stock.warehouseId) : undefined;
      const whHidden = Boolean(whObj && isSupplierHostedWarehouse(whObj) && !canReadSuppliers);
      const whName = stock.warehouseId ? (whObj ? (whHidden ? uiText('已隐藏') : maskInvText(whObj.name)) : '仓库不可用') : '';
      const searchWhName = whObj && !whHidden ? stripHiddenCounterpartyNames(whObj.name, hiddenCounterpartyNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }) : '';
      const positions = fulfillmentPositions(stock);
      const hiddenLit = uiText('已隐藏');
      const searchableLoc = (loc?: string | null, isPosition = false) => {
        if (!loc) return '';
        const posWhId = isPosition ? warehouseIdOfStockPosition(ff.warehouses || [], stock, loc) : stock.warehouseId;
        const posWh = posWhId ? warehouseById.get(posWhId) : undefined;
        const posWhHidden = Boolean(posWh && isSupplierHostedWarehouse(posWh) && !canReadSuppliers);
        if (posWhHidden) return '';
        const masked = maskSupplierLocation(loc, state, canReadSuppliers, { factory: purchase?.supplier });
        if (!masked || masked === hiddenLit || masked === '已隐藏') return '';
        return stripHiddenCounterpartyNames(masked, hiddenCounterpartyNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers });
      };
      const searchableOtherSource = stripHiddenCounterpartyNames(stock.otherReceipt?.source, hiddenCounterpartyNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers });
      const searchableName = stripHiddenCounterpartyNames(stock.name, hiddenCounterpartyNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers });
      const searchText = `${searchableName} ${stock.batchNumber || ''} ${stock.dyeLot || ''} ${searchableOtherSource} ${searchableLoc(stock.location)} ${stock.owner} ${positions.map(position => searchableLoc(position.location, true)).join(' ')} ${purchase?.code || ''} ${canReadSuppliers ? (purchase?.supplier || '') : ''} ${retCode || ''} ${searchWhName}`.toLowerCase();
      stockDerivedById.set(stock.id, {
        domain: stockDomain, state: st, sourceKind, outstanding, inTransit, receiptDay, ageDays,
        displayName, purchase, returnCode: retCode, warehouseName: whName, positions, searchText,
      });
    }
    return {
      orderById, purchaseById, returnReceiptById, warehouseById, receiptUsedByTransferKey,
      stockDerivedById, activeWarehouses, fabricLineIds, lineOptions,
    };
  }, [state, todayDay, workspace?.access, session, canReadSuppliers, canReadCustomers, hiddenCounterpartyNames, maskInvText]);
  const receipt=route.id?inventoryIndex.returnReceiptById.get(route.id):undefined;
  const explicitClaim=route.section?.startsWith('claim:')===true,hasClaim=explicitClaim||!!receipt,claimId=explicitClaim?route.section!.slice(6):receipt?.claimId;
  const claim=state?.platform.claims.find(row=>row.id===claimId),incomingStock=f?.stock.find(row=>row.id===route.id);
  const invalidSource = hasClaim && !!state && (!claim || !!route.id && !receipt && !incomingStock || !!receipt && receipt.claimId !== claim?.id || !!incomingStock && incomingStock.claimId !== claim?.id);
  const [warehouseFilter, setWarehouseFilter] = React.useState(''); React.useEffect(() => { setWarehouseFilter(''); }, [route.section, receipt?.id, session.sessionKey]);
  const [domainChoice, setDomainChoice] = React.useState<Domain | null>(null), [stateFilter, setStateFilter] = React.useState<StateFilter>('all'), [sourceFilter, setSourceFilter] = React.useState<SourceFilter>('all'), [query, setQuery] = React.useState('');
  const [picked, setPicked] = React.useState<string | null>(incomingStock ? incomingStock.id : null), [drawer, setDrawer] = React.useState(!!incomingStock);
  const pickedFromListRef = React.useRef<string | null>(null);
  const syncedStockRouteIdRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (incomingStock) {
      setPicked(incomingStock.id);
      setDrawer(true);
      if (pickedFromListRef.current === incomingStock.id) {
        pickedFromListRef.current = null;
      } else {
        setDomainChoice(null);
      }
    } else {
      pickedFromListRef.current = null;
      setPicked(null);
      setDrawer(false);
    }
  }, [incomingStock?.id, route.id]);
  const can = session.hasPermission('inventory:write'), canReserve = session.hasPermission('orders:write'), canDecideRecovery = session.hasPermission('aftersales:approve'), canReceivePurchase = session.hasPermission('procurement:write'), canOpenProcurement = session.canAccessView?.(View.Procurement) !== false;
  const [catalog, setCatalog] = useRouteDraft(false), [catalogId, setCatalogId] = useRouteDraft<string | undefined>(undefined), [selectedGoods, setSelectedGoods] = useRouteDraft('');
  const [dialog, setDialog] = useRouteDraft<ModuleEditorSpec | null>(null);
  type InvDialogPerm = 'inventory' | 'reserve' | 'recovery' | 'purchase';
  const [dialogPerm, setDialogPerm] = React.useState<InvDialogPerm | null>(null);
  const dialogPermRef = React.useRef<InvDialogPerm | null>(null);
  const openDialog = (perm: InvDialogPerm, spec: ModuleEditorSpec | null) => {
    if (!spec) { dialogPermRef.current = null; setDialogPerm(null); setDialog(null); return; }
    dialogPermRef.current = perm;
    setDialogPerm(perm);
    setDialog(spec);
  };
  const closeDialog = () => {
    dialogPermRef.current = null;
    setDialogPerm(null);
    setDialog(null);
  };
  const isPermAllowed = React.useCallback((perm: InvDialogPerm | null): boolean => {
    if (!perm) return true;
    return perm === 'inventory' ? can
      : perm === 'reserve' ? canReserve
      : perm === 'recovery' ? canDecideRecovery
      : canReceivePurchase;
  }, [can, canReserve, canDecideRecovery, canReceivePurchase]);
  const permAllowedRef = React.useRef(isPermAllowed);
  permAllowedRef.current = isPermAllowed;
  const activeSurfacePermRef = React.useRef<InvDialogPerm | null>(null);
  activeSurfacePermRef.current = editor.spec ? 'inventory' : (dialogPerm ?? dialogPermRef.current);
  const canReadSuppliersRef = React.useRef(canReadSuppliers);
  canReadSuppliersRef.current = canReadSuppliers;
  const ownSubmitRef = React.useRef(false);
  React.useEffect(() => {
    if (ownSubmitRef.current) return;
    const editorReqSup = Boolean((editor.spec as (ModuleEditorSpec & { requiresSuppliersRead?: boolean }) | null)?.requiresSuppliersRead);
    if (editor.spec && (!can || (editorReqSup && !canReadSuppliers))) {
      editor.open(null);
    }
    const perm = dialogPerm ?? dialogPermRef.current;
    const dialogReqSup = Boolean((dialog as (ModuleEditorSpec & { requiresSuppliersRead?: boolean }) | null)?.requiresSuppliersRead);
    if (dialog && ((perm && !isPermAllowed(perm)) || (dialogReqSup && !canReadSuppliers))) {
      dialogPermRef.current = null;
      setDialogPerm(null);
      setDialog(null);
    }
  }, [saving, editor.spec, editor.open, dialog, dialogPerm, can, canReadSuppliers, isPermAllowed, setDialog]);
  const readInventoryLiveRevision = () => {
    const g = validRevision(getLiveRevision?.());
    const p = validRevision(workspace?.revision);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const revLock = useRevisionLock(scopeKey, workspace?.revision, () => {
    const prev = prevScopeRef.current;
    const isColdHydrate = prev.workspaceId === '' && curWorkspaceId !== '' && prev.authKey === curAuthKey;
    prevScopeRef.current = { workspaceId: curWorkspaceId, authKey: curAuthKey };
    if (isColdHydrate) return;
    dialogPermRef.current = null;
    setDialogPerm(null);
    setDialog(null);
    editor.open(null);
    setCatalog(false);
    setCatalogId(undefined);
    setSelectedGoods('');
    setPicked(incomingStock?.id || null);
    setDrawer(!!incomingStock);
  }, readInventoryLiveRevision);
  const runWithLock = async (command: MistCommand, snap: LockSnapshot, options?: Parameters<typeof run>[1]) => {
    if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('页面状态已切换，请重新打开后操作');
    const reqPerm = activeSurfacePermRef.current;
    if (reqPerm && !permAllowedRef.current(reqPerm)) throw new Error('当前账号没有该库存操作权限');
    ownSubmitRef.current = true;
    try {
      const baseOptions = stripExpectedRevision(options);
      const sendOptions = snap.expectedRevision !== undefined
        ? { ...baseOptions, expectedRevision: snap.expectedRevision }
        : baseOptions;
      const receipt = sendOptions ? await run(command, sendOptions) : await run(command);
      revLock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
      return receipt;
    } catch (err) {
      revLock.refreshOnConflict(snap, err);
      throw err;
    } finally {
      ownSubmitRef.current = false;
    }
  };
  const runWithChecked = async (command: MistCommand, checkedRevision: unknown, snap: LockSnapshot, options?: Parameters<typeof run>[1]) => {
    if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('页面状态已切换，请重新打开后操作');
    const reqPerm = activeSurfacePermRef.current;
    if (reqPerm && !permAllowedRef.current(reqPerm)) throw new Error('当前账号没有该库存操作权限');
    ownSubmitRef.current = true;
    try {
      const liveG = validRevision(getLiveRevision?.());
      const checkedV = validRevision(checkedRevision);
      const expectedRevision = revLock.resolveRevision(
        liveG !== undefined && checkedV !== undefined ? Math.max(liveG, checkedV) : (liveG ?? checkedV),
      );
      const baseOptions = stripExpectedRevision(options);
      const sendOptions = expectedRevision !== undefined
        ? { ...baseOptions, expectedRevision }
        : baseOptions;
      const receipt = sendOptions ? await run(command, sendOptions) : await run(command);
      revLock.recordReceipt(expectedRevision, receipt, snap.scope, snap.epoch);
      return receipt;
    } catch (err) {
      revLock.refreshOnConflict(snap, err);
      throw err;
    } finally {
      ownSubmitRef.current = false;
    }
  };
  const claimGoods = (state?.platform.claimGoods || []).filter(goods => goods.source && goods.returnReceiptId && (!hasClaim || goods.claimId === claim?.id) && (!receipt || goods.returnReceiptId === receipt.id));
  const sourceGoods = claimGoods.find(goods => goods.id === selectedGoods), terminal = !!claim && ['Closed', 'Cancelled'].includes(claim.state);
  const scoped = React.useMemo(
    () => (invalidSource ? [] : (f?.stock || []).filter(stock => { if (hasClaim) return !!claim && stock.claimId === claim.id && (!receipt || stock.returnReceiptId === receipt.id); if(!route.section)return true;return stock.purchaseId === route.section; })),
    [invalidSource, f?.stock, hasClaim, claim, receipt, route.section],
  );
  const sourceMode = !!route.section||!!receipt;
  const domainMetrics = React.useMemo(() => {
    const empty = { count: 0, available: [] as Array<[string, number]>, isolated: [] as Array<[string, number]>, out: [] as Array<[string, number]> };
    if (!state) return { fabric: empty, garment: empty } as Record<Domain, typeof empty>;
    const lists: Record<Domain, FulfillmentStock[]> = { fabric: [], garment: [] };
    for (const stock of scoped) {
      const d = inventoryIndex.stockDerivedById.get(stock.id)?.domain;
      if (d === 'fabric' || d === 'garment') lists[d].push(stock);
    }
    const build = (list: FulfillmentStock[]) => ({
      count: list.length,
      available: byUnit(list, stock => stock.available),
      isolated: byUnit(list, stock => stock.locked || 0),
      out: byUnit(list, stock => inventoryIndex.stockDerivedById.get(stock.id)?.outstanding ?? 0),
    });
    return { fabric: build(lists.fabric), garment: build(lists.garment) } as Record<Domain, typeof empty>;
  }, [state, scoped, inventoryIndex]);
  const routedDomain = state && incomingStock ? (inventoryIndex.stockDerivedById.get(incomingStock.id)?.domain ?? domainOf(state, incomingStock)) : undefined;
  const domain: Domain = domainChoice || routedDomain || preferredDomain({ userId: session.user?.id, workspaceId: workspace?.id, state }) || (!state || domainMetrics.garment.count > 0 || domainMetrics.fabric.count === 0 ? 'garment' : 'fabric');
  const domainTabs = useTabNavigation(['fabric', 'garment'] as const, domain);
  const domainRows = React.useMemo(
    () => (sourceMode || !state ? scoped : scoped.filter(stock => { const value = inventoryIndex.stockDerivedById.get(stock.id)?.domain; return !value || value === domain; })),
    [sourceMode, state, scoped, domain, inventoryIndex],
  );
  const needle = query.trim().toLowerCase();
  const purchaseOf = (stock: FulfillmentStock) => stock.purchaseId ? inventoryIndex.purchaseById.get(stock.purchaseId) : undefined;
  const returnCode = (stock: FulfillmentStock) => stock.returnReceiptId ? inventoryIndex.returnReceiptById.get(stock.returnReceiptId)?.code : undefined;
  const warehouseName = (id?: string) => id ? maskWarehouseName(inventoryIndex.warehouseById.get(id)) : '';
  const searched = React.useMemo(
    () => domainRows.filter(stock => {
      if (warehouseFilter && stock.warehouseId !== warehouseFilter) return false;
      const derived = inventoryIndex.stockDerivedById.get(stock.id);
      if (sourceFilter !== 'all' && sourceFilter !== (derived?.sourceKind ?? sourceKindOf(stock))) return false;
      if (needle && !(derived?.searchText || '').includes(needle)) return false;
      return true;
    }),
    [domainRows, warehouseFilter, sourceFilter, needle, inventoryIndex],
  );
  const stateCounts = React.useMemo(() => {
    const counts: Record<StateFilter, number> = { all: state ? searched.length : 0, available: 0, inspecting: 0, isolated: 0, lent: 0, cleared: 0 };
    if (!state) return counts;
    for (const stock of searched) {
      const st = inventoryIndex.stockDerivedById.get(stock.id)?.state ?? stockState(state, stock);
      counts[st]++;
    }
    return counts;
  }, [state, searched, inventoryIndex]);
  const rows = React.useMemo(
    () => (!state ? [] : searched
      .filter(stock => stateFilter === 'all' || (inventoryIndex.stockDerivedById.get(stock.id)?.state ?? stockState(state, stock)) === stateFilter)
      .sort((a, b) => {
        const sa = inventoryIndex.stockDerivedById.get(a.id)?.state ?? stockState(state, a);
        const sb = inventoryIndex.stockDerivedById.get(b.id)?.state ?? stockState(state, b);
        return STATE_PRIORITY[sa] - STATE_PRIORITY[sb] || b.createdAt.localeCompare(a.createdAt);
      })),
    [state, searched, stateFilter, inventoryIndex],
  );
  const inTransitTransfers = React.useMemo(() => {
    if (!state || hasClaim) return [];
    const result: Array<{ purchase: FulfillmentPurchase; transfer: NonNullable<FulfillmentPurchase['warehouseTransfers']>[number]; remaining: number }> = [];
    for (const p of state.fulfillment.purchases || []) {
      if (!sourceMode && p.domain !== domain) continue;
      if (route.section && p.id !== route.section) continue;
      for (const t of p.warehouseTransfers || []) {
        if (warehouseFilter && t.warehouseId !== warehouseFilter) continue;
        const used = inventoryIndex.receiptUsedByTransferKey.get(`${p.id}\0${t.id}`) || 0;
        const remaining = round(t.quantity - used);
        if (remaining > 0) result.push({ purchase: p, transfer: t, remaining });
      }
    }
    return result;
  }, [state, hasClaim, sourceMode, domain, route.section, warehouseFilter, inventoryIndex]);
  const selected = rows.find(stock => stock.id === picked) || (picked ? scoped.find(stock => stock.id === picked) : undefined);
  const [page, setPage] = React.useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const pageFilterKey = JSON.stringify([domain, stateFilter, sourceFilter, warehouseFilter, query, route.section ?? '', receipt?.id ?? '', session.sessionKey ?? '', workspace?.id ?? '']);
  const prevPageFilterKeyRef = React.useRef(pageFilterKey);
  React.useEffect(() => {
    if (prevPageFilterKeyRef.current !== pageFilterKey) {
      prevPageFilterKeyRef.current = pageFilterKey;
      setPage(1);
    } else if (page > pages) {
      setPage(pages);
    }
  }, [pageFilterKey, page, pages]);
  const currentPage = Math.min(page, pages);
  const pagedRows = React.useMemo(() => rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE), [rows, currentPage]);
  const transfersFilterKey = JSON.stringify([domain, sourceMode, route.section ?? '', warehouseFilter, hasClaim, session.sessionKey ?? '', workspace?.id ?? '']);
  const transfersPagination = useTablePagination(inTransitTransfers.length, transfersFilterKey, PAGE_SIZE);
  const pagedInTransitTransfers = React.useMemo(() => inTransitTransfers.slice(transfersPagination.start, transfersPagination.end), [inTransitTransfers, transfersPagination.start, transfersPagination.end]);
  const locked = !state || saving || !!pending || !!pendingCreate;
  const canCost = session.hasPermission('procurement:write') || session.hasPermission('reports:admin');

  const isRowScoped = Array.isArray(workspace?.access?.manageableCustomerIds);
  const warehouseSpec = (row?: ClaimInventoryWarehouse): ModuleEditorSpec & { requiresSuppliersRead?: boolean } => {
    const snap = revLock.capture();
    const baseline=row?stableJson(row):'';
    const buildSupplierChoices = () => {
      const liveState = liveSource.current.state || state;
      const day = today();
      return [
        { value: '', label: '请选择' },
        ...(canReadSuppliersRef.current
          ? (liveState?.market.suppliers || [])
              .filter(s => s.id === row?.supplierId || !supplierWarehouseBlocker(liveState, s.id, day))
              .map(s => ({ value: s.id, label: s.name, preserveLabel: true }))
          : (row?.supplierId ? [{ value: row.supplierId, label: uiText('合作方'), preserveLabel: true }] : [])),
      ];
    };
    const buildCustodianOptions = () => [
      { value: '', label: '请选择' },
      { value: 'company', label: '公司' },
      ...(canReadSuppliersRef.current || row?.supplierId || row?.custodian === 'supplier' ? [{ value: 'supplier', label: '合作方' }] : []),
    ];
    const hiddenRow = Boolean(row && isSupplierHostedWarehouse(row) && !canReadSuppliersRef.current);
    return { requiresSuppliersRead: canReadSuppliers || Boolean(row?.supplierId || row?.custodian === 'supplier'), title: row ? '更新真实仓库' : '新增仓库', fields: [field('code', '仓库代码'), field('name', '仓库名称'), field('address', '仓库地址'), { ...field('custodian','保管方','select',true,buildCustodianOptions()), optionsOf: () => buildCustodianOptions() }, { ...field('supplierId','保管单位','select',true,buildSupplierChoices()), optionsOf: () => buildSupplierChoices(), when:{key:'custodian',values:['supplier']} }, field('active', '当前启用', 'checkbox', false)], initialValues: { code: row?.code || '', name: hiddenRow ? '' : (row?.name || ''), address: hiddenRow ? '' : (row?.address || ''),custodian:row?(row.supplierId?'supplier':row.custodian||''):'company',supplierId:row?.supplierId||'', active: row?.active ?? true }, submit: v => {
      if (isRowScoped) throw new Error('当前账号受行级范围约束，不能维护公司级仓库');
      const nextCustodian = text(v, 'custodian');
      const nextSupplierId = nextCustodian === 'supplier' ? text(v, 'supplierId') : '';
      const nextActive = !!v.active;
      if (nextCustodian === 'supplier' && !canReadSuppliersRef.current && (!row || nextSupplierId !== (row.supplierId || ''))) {
        throw new Error('需要供应商档案查看权限');
      }
      const checked=liveSource.current,current=checked.state?.fulfillment.warehouses.find(value=>value.id===row?.id);
      if(row&&(!current||stableJson(current)!==baseline))throw new Error('仓库资料已更新，请重新打开后核对');
      const retainingExistingSupplier = Boolean(row && nextSupplierId === (row.supplierId || ''));
      if (nextCustodian === 'supplier' && nextActive && !retainingExistingSupplier) {
        const blocker = supplierWarehouseBlocker(checked.state, nextSupplierId, today());
        if (blocker) throw new Error(blocker);
      }
      const command:MistCommand={ type: 'fulfillment.claimInventory.warehouse.save', payload: { ...(row ? { id: row.id } : {}), code: text(v, 'code'), name: text(v, 'name'), address: text(v, 'address'),custodian:nextCustodian as 'company'|'supplier',supplierId:nextSupplierId, active: nextActive } };
      return row ? runWithChecked(command, checked.revision, snap) : runWithLock(command, snap);
    } };
  };
  const receive = () => {
    if (!sourceGoods || !sourceGoods.source || !state || !f) return;
    const goods = sourceGoods;
    const source = sourceGoods.source;
    const rt = f.returnReceipts.find(row => row.id === goods.returnReceiptId);
    if (!rt) return;
    const snap = revLock.capture();
    editor.open({ title: '退货收货', fields: [{ ...field('warehouseId', '收货仓库', 'select', true, (f?.warehouses || []).map(row => ({ value: row.id, label: row.code + ' · ' + maskWarehouseName(row), preserveLabel: true }))), readonly: true }, { ...field('quantity', uiUnit(source.unit) ? `本次实收数量（${uiUnit(source.unit)}）` : '本次实收数量', 'number'), min: 0.0001, step: 'any' }, field('location', '库位'), field('batchNumber', '退货批号'), field('ownership', '货权', 'select', true, [emptyOption, ...(claim?.dispositions.find(row=>row.id===goods.dispositionId)?.kind==='Repair'?[]:[{ value: 'Owned', label: '我方货权' }]), { value: 'Transferred', label: '客户货权' }]), field('ownershipDate', '货权确认日期', 'date'), { ...field('ownershipEvidence', '货权依据', 'textarea') }, field('receivedAt', '收货日期', 'date'), { ...field('basis', '收货依据', 'textarea'), hint: `${maskInvText(source.style)} · 批准 ${source.quantity}${unitSuffix(source.unit)}，已收 ${goods.receivedQuantity || 0}${unitSuffix(source.unit)}` }, field('fileId', '收货凭据', 'select', false, [emptyOption, ...state.files.map(file => ({ value: file.id, label: file.name, preserveLabel: true }))])], initialValues: { warehouseId: rt.warehouseId, quantity: '', location: '', batchNumber: '', ownership: '', ownershipDate: today(), ownershipEvidence: '', receivedAt: today(), basis: '', fileId: '' }, submit: v => {
      const receivedAt = text(v, 'receivedAt');
      if (!isCalendarDay(receivedAt)) throw new Error('收货日期须为有效日期（YYYY-MM-DD）');
      if (receivedAt > today()) throw new Error('收货日期不能晚于今日');
      const ownershipDate = text(v, 'ownershipDate');
      if (!isCalendarDay(ownershipDate)) throw new Error('货权确认日期须为有效日期（YYYY-MM-DD）');
      if (ownershipDate > today()) throw new Error('货权确认日期不能晚于今日');
      const rawQty = String(v.quantity ?? '').trim();
      if (!/^(?:\d{1,9}(?:\.\d{1,4})?|0?\.\d{1,4})$/.test(rawQty)) throw new Error('实收数量须为大于 0 的有效数字（最多四位小数）');
      const qty = Number(rawQty);
      if (!Number.isFinite(qty) || qty <= 0) throw new Error('实收数量须大于 0');
      const unitTrimmed = (source.unit || '').trim();
      if (DISCRETE_COUNT_UNITS.has(unitTrimmed.toLowerCase()) && !Number.isInteger(qty)) {
        throw new Error(`单位「${unitTrimmed}」的实收数量须为正整数`);
      }
      const liveGoods = liveSource.current.state?.platform.claimGoods.find(row => row.id === goods.id) ?? goods;
      const approvedQty = typeof liveGoods.quantity === 'number' && Number.isFinite(liveGoods.quantity) ? liveGoods.quantity : source.quantity;
      const alreadyReceived = typeof liveGoods.receivedQuantity === 'number' && Number.isFinite(liveGoods.receivedQuantity) ? liveGoods.receivedQuantity : 0;
      const remaining = round(approvedQty - alreadyReceived);
      if (remaining <= 0 || Math.round(qty * 10000) > Math.round(remaining * 10000)) {
        throw new Error(`本次实收数量超过剩余待收数量 ${Math.max(0, remaining)}`);
      }
      return runWithLock({ type: 'fulfillment.claimInventory.receive', payload: { goodsId: goods.id, quantity: qty, unit: source.unit, warehouseId: rt.warehouseId, location: text(v, 'location'), batchNumber: text(v, 'batchNumber'), ownership: text(v, 'ownership') as 'Owned' | 'Transferred', ownershipDate, ownershipEvidence: text(v, 'ownershipEvidence'), receivedAt, basis: text(v, 'basis'), fileIds: text(v, 'fileId') ? [text(v, 'fileId')] : [] } }, snap);
    } });
  };
  const scrapSpec = (stock: FulfillmentStock): ModuleEditorSpec | null => {
    const record = f?.receivedRecords.find(row => row.stockId === stock.id);
    if (!record) return null;
    const snap = revLock.capture();
    const recUnit = uiUnit(record.unit);
    return { title: '报废登记', submitVariant: 'danger', fields: [{ ...field('batch', '收货批次'), readonly: true }, field('basis', '报废依据', 'textarea'), confirmField('报废后不可撤销')], initialValues: { batch: `${stock.batchNumber} · ${record.quantity}${recUnit ? ` ${recUnit}` : ''}`, basis: '', confirm: false }, submit: v => confirmed(v) && runWithLock({ type: 'fulfillment.claimInventory.scrap', payload: { goodsId: record.goodsId, receivedEventId: record.id, basis: text(v, 'basis'), fileIds: [] } }, snap) };
  };
  const repairSpec = (stock:FulfillmentStock,handback=false):(ModuleEditorSpec & { requiresSuppliersRead?: boolean })|null => {
    const record=f?.receivedRecords.find(row=>row.stockId===stock.id),goods=state?.platform.claimGoods.find(row=>row.id===stock.goodsId);
    if(!state||!record||!goods)return null;const job=latestClaimRepair(goods,record.id);
    const hasExternal=Boolean(unrecordedRepairDispatch(goods,record.id));
    if(!handback&&!hasExternal&&!canReadSuppliers)return null;
    const snap=revLock.capture();
    const boundRun=(cmd:MistCommand,opts?:Parameters<typeof run>[1])=>runWithLock(cmd,snap,opts);
    if(handback&&job)return repairHandbackSpec(state,goods,job,boundRun,snap.expectedRevision,session.hasPermission('relations:read'));
    const spec=repairRecordSpec(state,goods,record,boundRun,snap.expectedRevision,canReadSuppliers,()=>canReadSuppliersRef.current,()=>liveSource.current.state ?? undefined);
    return hasExternal?spec:{...spec,requiresSuppliersRead:true};
  };
  const custodySpec=(stock:FulfillmentStock,returning=false):(ModuleEditorSpec & { requiresSuppliersRead?: boolean })|null=>{
    const record=f?.receivedRecords.find(row=>row.stockId===stock.id),goods=state?.platform.claimGoods.find(row=>row.id===stock.goodsId);
    if(!state||!record||!goods)return null;const trip=pendingRepairDispatch(goods,record.id);
    if(!returning&&!canReadSuppliers)return null;
    const snap=revLock.capture();
    const boundRun=(cmd:MistCommand,opts?:Parameters<typeof run>[1])=>runWithLock(cmd,snap,opts);
    if(returning)return trip?repairReturnSpec(state,goods,record,trip,boundRun,snap.expectedRevision,canReadSuppliers):null;
    return {...repairDispatchSpec(state,goods,record,boundRun,snap.expectedRevision,canReadSuppliers,()=>canReadSuppliersRef.current,()=>liveSource.current.state ?? undefined),requiresSuppliersRead:true};
  };
  const isInvOrderWritable = (orderId?: string): boolean => {
    if (!orderId) return true;
    const order = inventoryIndex.orderById.get(orderId) ?? state?.orders.find(o => o.id === orderId);
    return isOrderWritableInScope(order, state, workspace?.access, session.user?.id || '');
  };
  const isPurchaseGroupWritable = (purchaseId?: string): boolean => {
    if (!purchaseId) return true;
    if (!Array.isArray(workspace?.access?.manageableCustomerIds)) return true;
    const p = inventoryIndex.purchaseById.get(purchaseId) ?? state?.fulfillment.purchases.find(x => x.id === purchaseId);
    if (!p || !isInvOrderWritable(p.orderId)) return false;
    const members = p.groupId ? (state?.fulfillment.purchases || []).filter(x => x.groupId === p.groupId && x.state !== 'cancelled') : [p];
    return members.every(m => isInvOrderWritable(m.orderId));
  };
  const isStockScopeWritable = (stock: FulfillmentStock): boolean =>
    isInvOrderWritable(stock.orderId) && isPurchaseGroupWritable(stock.purchaseId);
  const isShipmentWritable = (s?: FulfillmentShipment): boolean => {
    if (!s) return false;
    if (!isRowScoped) return true;
    return !Boolean((s as { hiddenCount?: number }).hiddenCount)
      && Boolean(s.lines?.length)
      && s.lines.every(l => Boolean(l.orderId) && isInvOrderWritable(l.orderId));
  };
  const canStockWrite = (stock: FulfillmentStock): boolean => can && isStockScopeWritable(stock);
  const issueTargets = (stock: FulfillmentStock) => !!state && materialDeliveryRequired(state, stock.purchaseId || '') ? workspace?.materialIssueTargets?.[stock.id] ?? materialDeliveryTargets(state, stock.purchaseId || '', stock.id) : null;
  // When every receiving contract is blocked by the source's quality state, say why before the form is opened.
  // An empty target list means no processing contract can receive yet; say so rather than opening a form with nothing to pick.
  const issueBlocker = (stock: FulfillmentStock) => { const targets = issueTargets(stock); if (targets && !targets.length) return '本订单条目还没有已发出并经供应商确认的加工合同'; return targets?.length && targets.every(target => target.blocker) ? targets[0].blocker! : ''; };
  const moveSpec = (stock: FulfillmentStock, kind: 'issue' | 'return' | 'move'): ModuleEditorSpec => {
    const snap = revLock.capture();
    const linked = kind === 'issue' && !!state && materialDeliveryRequired(state, stock.purchaseId || '');
    const targets = (linked ? issueTargets(stock) ?? [] : []).map(target => target.blocker ? { ...target, label: `${target.label} · ${uiText(target.blocker)}`, preserveLabel: true } : { ...target, preserveLabel: true });
    const hasRemaining = targets.length === 1 && targets[0].remaining !== undefined && targets[0].remaining !== '';
    const parsedRemaining = hasRemaining ? Number(targets[0].remaining) : NaN;
    const quantity = hasRemaining
      ? (Number.isFinite(parsedRemaining) && parsedRemaining >= 0 ? Math.min(stock.available, parsedRemaining) : 0)
      : linked && targets.length !== 1 ? 0 : stock.available;
    const rawInitialQuantity = Math.min(quantity, kind === 'move' ? stock.available : freeQuantity(stock) + (linked ? stockReservedQuantity(stock) : 0));
    const initialQuantity = Number.isFinite(rawInitialQuantity) ? rawInitialQuantity : 0;
    const whObj = stock.warehouseId ? inventoryIndex.warehouseById.get(stock.warehouseId) : undefined;
    const purchase = stock.purchaseId ? inventoryIndex.purchaseById.get(stock.purchaseId) : undefined;
    const hiddenLit = uiText('已隐藏');
    const maskedInitLoc = maskInvLocation(stock.location, whObj, purchase?.supplier);
    const safeInitialLoc = !maskedInitLoc || maskedInitLoc === hiddenLit || maskedInitLoc === '已隐藏' ? '' : maskedInitLoc;
    return {
      title: ({ issue: linked ? '登记发料' : '登记出库', return: '按原出库退回', move: '登记库存移位' })[kind],
      ...(kind === 'return' && state && materialDeliveryRows(state).some(row => row.kind === 'issue' && state.fulfillment.stockMovements.some(movement => movement.id === row.id && movement.stockId === stock.id) && Number(row.rejected) > Number(row.returned)) ? { description: '拒收料优先退回并隔离，待处置。' } : {}),
      submitLabel: ({ issue: linked ? '登记发料' : '登记出库', return: '登记退回', move: '登记移位' })[kind],
      fields: [
        ...(linked ? [field('targetProductionId', '接收加工单', 'select', true, [emptyOption, ...targets])] : []),
        ...(kind !== 'return' && fulfillmentPositions(stock).length > 1 ? [field('sourceLocation', kind === 'move' ? '移出位置' : '本次出库位置', 'select', true, [{ value: '__choose__', label: '请选择位置' }, ...fulfillmentPositions(stock).map(position => { const posWhId = warehouseIdOfStockPosition(f?.warehouses || [], stock, position.location); const posWh = posWhId ? inventoryIndex.warehouseById.get(posWhId) : undefined; return { value: position.location, label: `${maskInvLocation(position.location, posWh, purchase?.supplier) || uiText('位置未记录')} · ${position.available}${unitSuffix(stock.unit)}`, preserveLabel: true }; })])] : []),
        ...(kind === 'return' ? [field('issueId', '原出库', 'select', true, [emptyOption, ...(f?.stockMovements || []).filter(movement => movement.stockId === stock.id && movement.kind === 'issue' && !movement.shipmentLink && !movement.shipmentCorrectionHold && stockIssueRemaining(state!, movement.id) > 0).map(movement => ({ value: movement.id, label: `${maskInvText(movement.person)} · ${uiText('可退回')} ${stockIssueRemaining(state!, movement.id)}${unitSuffix(stock.unit)} · ${maskInvLocation(movement.location, movement.location === stock.location ? whObj : undefined, purchase?.supplier)} · ${businessWhen(movement.at)} · ${maskInvText(movement.note)}`, preserveLabel: true }))])] : []),
        { ...field('quantity', uiUnit(stock.unit) ? `数量（${uiUnit(stock.unit)}）` : '数量', 'number'), min: 0.0001, step: 'any' },
        field('location', kind === 'move' ? '移入位置' : '交接地点'), field('person', linked ? '交接联系人' : kind === 'issue' ? '接收方（工厂 / 出运 / 人员）' : '接收 / 交付方'), field('note', '交接依据', 'textarea'),
        ...(kind === 'issue' ? [confirmField('出库后不能撤销，只能按原出库退回')] : []),
      ],
      initialValues: { confirm: false, quantity: kind === 'return' ? '' : kind === 'move' && fulfillmentPositions(stock).length > 1 ? '' : initialQuantity, location: kind === 'return' || stock.location === '多个位置' ? '' : safeInitialLoc, person: '', note: '', issueId: '', sourceLocation: '__choose__', targetProductionId: targets.length === 1 ? targets[0].value : '' },
      submit: v => {
        if (kind === 'issue') confirmed(v);
        const payload = { id: stock.id, quantity: number(v, 'quantity'), location: text(v, 'location'), person: text(v, 'person'), note: text(v, 'note'), ...(text(v, 'sourceLocation') !== '__choose__' ? { sourceLocation: text(v, 'sourceLocation') } : {}) };
        return linked ? runWithLock({ type: 'fulfillment.materials.issue', payload: { ...payload, ...deliveryTargetPayload(text(v, 'targetProductionId')) } }, snap) : runWithLock({ type: 'fulfillment.inventory.move', payload: { ...payload, kind, ...(text(v, 'issueId') ? { issueId: text(v, 'issueId') } : {}) } }, snap);
      },
    };
  };
  const { lineOptions, activeWarehouses } = inventoryIndex;
  const otherReceiptSpec = (): ModuleEditorSpec => {
    const snap = revLock.capture();
    const isOrderLiveOpen = (o: MistState['orders'][number] | undefined) =>
      !!o && !['cancelled', 'void'].includes(o.governance?.status || '') && o.governance?.cancellation?.status !== 'pending';
    const isLiveFabricLine = (lineId: string) => {
      const liveState = liveSource.current.state;
      if (!liveState || !lineId) return false;
      const ln = liveState.orderLines.find(r => r.id === lineId);
      return !!ln && liveState.orders.find(o => o.id === ln.orderId)?.type === 'fabric';
    };
    const hasLiveActiveWarehouses = () =>
      (liveSource.current.state?.fulfillment.warehouses || []).some(w => w.active);
    const buildLiveLineOptions = () => {
      const { state: liveState, access: liveAccess, userId: liveUserId } = liveSource.current;
      if (!liveState) return [emptyOption];
      const ordMap = new Map(liveState.orders.map(o => [o.id, o]));
      const raw: Array<{ value: string; label: string }> = [];
      const counts = new Map<string, number>();
      for (const line of liveState.orderLines) {
        const ord = ordMap.get(line.orderId);
        if (!isOrderLiveOpen(ord) || isLineClosed(line as Parameters<typeof isLineClosed>[0]) || !isOrderWritableInScope(ord, liveState, liveAccess, liveUserId)) continue;
        const label = `${ord?.code || ''} · ${maskInvText(line.style)} · ${maskInvText(line.name)}`;
        raw.push({ value: line.id, label });
        addToMap(counts, label, 1);
      }
      const seen = new Map<string, number>();
      return [emptyOption, ...raw.map(r => {
        if (mapNumber(counts, r.label) <= 1) return { value: r.value, label: r.label, preserveLabel: true };
        const idx = addToMap(seen, r.label, 1);
        return { value: r.value, label: `${r.label} (#${idx})`, preserveLabel: true };
      })];
    };
    const buildLiveWarehouses = () => {
      const liveState = liveSource.current.state;
      const liveCanReadSup = canReadSuppliersRef.current;
      return [emptyOption, ...(liveState?.fulfillment.warehouses || []).filter(w => w.active).map(w => ({ value: w.id, label: `${w.code} · ${isSupplierHostedWarehouse(w) && !liveCanReadSup ? uiText('已隐藏') : w.name}`, preserveLabel: true }))];
    };
    return {
    title: '其他入库', submitLabel: '登记入库',
    sections: [{ id: 'source', label: '来源', fields: ['reason', 'lineId', 'source', 'evidence'] }, { id: 'goods', label: '货物', fields: ['name', 'unit', 'quantity', 'warehouseId', 'location', 'dyeLot', 'shade', 'rolls'] }, { id: 'cost', label: '成本', fields: ['unitCost', 'currency'] }],
    fields: [field('reason', '来源类型', 'select', true, [emptyOption, ...Object.entries(OTHER_RECEIPT_REASONS).map(([value, label]) => ({ value, label }))]), { ...field('lineId', '订单条目', 'select', true, lineOptions), optionsOf: buildLiveLineOptions }, field('source', '来源单位 / 单号'), field('evidence', '入库依据', 'textarea'),
      field('name', '物料名称'), { ...choiceField('unit', '单位', undefined), optionsOf: () => localizedUnitOptions(UNITS) }, { ...field('quantity', '入库数量', 'number'), min: 0.0001, step: 'any' }, { ...field('warehouseId', '仓库', 'select', false, [emptyOption, ...activeWarehouses]), requiredIf: hasLiveActiveWarehouses, when: { key: 'warehouseId', match: hasLiveActiveWarehouses }, optionsOf: buildLiveWarehouses }, field('location', '库位'), { ...field('dyeLot', '缸号', 'text', false), when: { key: 'lineId', match: isLiveFabricLine } }, { ...field('shade', '色号', 'text', false), when: { key: 'lineId', match: isLiveFabricLine } }, { ...field('rolls', '码单（逐卷明细）', 'rolls', false), syncQuantityKey: 'quantity', when: { key: 'lineId', match: isLiveFabricLine } },
      { ...field('unitCost', '单位成本', 'number', false), min: 0, step: 'any' }, { ...choiceField('currency', '币种', CURRENCIES, false, true) }],
    initialValues: { reason: '', lineId: '', source: '', evidence: '', name: '', unit: '', quantity: '', warehouseId: activeWarehouses.length === 1 ? activeWarehouses[0].value : '', location: activeWarehouses.length === 1 ? safeInitialWarehouseLocation(activeWarehouses[0].value) : '', dyeLot: '', shade: '', rolls: '', unitCost: '', currency: '' },
    derive: (key, value) => key === 'warehouseId' ? { location: safeInitialWarehouseLocation(String(value || '')) } : {},
    submit: v => {
      const { state: liveState, access: liveAccess, userId: liveUserId } = liveSource.current;
      if (!liveState) throw new Error('库存资料不可用，请重新打开后核对');
      const line = liveState.orderLines.find(row => row.id === text(v, 'lineId'));
      const order = line ? liveState.orders.find(o => o.id === line.orderId) : undefined;
      if (!line || !order || !isOrderLiveOpen(order) || isLineClosed(line as Parameters<typeof isLineClosed>[0]) || !isOrderWritableInScope(order, liveState, liveAccess, liveUserId)) {
        throw new Error('所选订单条目已终止、关闭或超出可操作范围，请重新选择');
      }
      const whId = text(v, 'warehouseId');
      const liveActiveWhs = (liveState.fulfillment.warehouses || []).filter(w => w.active);
      if (whId) {
        const chosenWh = liveState.fulfillment.warehouses.find(w => w.id === whId);
        if (!chosenWh || !chosenWh.active) throw new Error('所选仓库已停用或不存在，请重新选择');
      } else if (liveActiveWhs.length > 0) {
        throw new Error('请选择启用仓库');
      }
      const rolls = parseRolls(text(v, 'rolls')), cost = v.unitCost === '' || v.unitCost === undefined ? undefined : number(v, 'unitCost');
      if (cost !== undefined && !text(v, 'currency')) throw new Error('请选择成本币种');
      return runWithLock({ type: 'fulfillment.stock.receiveOther', payload: { orderId: line.orderId, lineId: line.id, reason: text(v, 'reason') as keyof typeof OTHER_RECEIPT_REASONS, source: text(v, 'source'), name: text(v, 'name'), unit: text(v, 'unit'), quantity: number(v, 'quantity'), ...(whId ? { warehouseId: whId } : {}), location: text(v, 'location'), evidence: text(v, 'evidence'), ...(cost !== undefined ? { unitCost: cost, currency: text(v, 'currency') } : {}), ...(text(v, 'dyeLot').trim() ? { dyeLot: text(v, 'dyeLot').trim() } : {}), ...(text(v, 'shade').trim() ? { shade: text(v, 'shade').trim() } : {}), ...(rolls ? { rolls } : {}) } }, snap);
    },
    };
  };
  const reserveSpec = (stock: FulfillmentStock): ModuleEditorSpec => {
    const snap = revLock.capture();
    const reserveLineOptions = [emptyOption, ...lineOptions.slice(1).filter(opt => {
      const line = state?.orderLines.find(row => row.id === opt.value);
      if (!line || line.unit !== stock.unit) return false;
      if (stock.ownership === 'Transferred' || stock.ownerCustomerId) {
        const order = inventoryIndex.orderById.get(line.orderId);
        if (!order || order.customerId !== stock.ownerCustomerId) return false;
      }
      return true;
    })];
    return {
    title: '预留库存', submitLabel: '确认预留',
    fields: [field('lineId', '预留给订单条目', 'select', true, reserveLineOptions), { ...field('quantity', uiUnit(stock.unit) ? `数量（${uiUnit(stock.unit)}）` : '数量', 'number'), min: 0.0001, step: 'any' }, field('purpose', '用途 / 单号')],
    initialValues: { lineId: '', quantity: freeQuantity(stock), purpose: '' },
    issue: () => reserveLineOptions.length <= 1 ? '当前没有同单位、同货权的可预留订单条目' : '',
    submit: v => { const line = state?.orderLines.find(row => row.id === text(v, 'lineId')); if (!line) throw new Error('请选择订单条目'); return runWithLock({ type: 'fulfillment.stock.reserve', payload: { stockId: stock.id, orderId: line.orderId, lineId: line.id, quantity: number(v, 'quantity'), purpose: text(v, 'purpose') } }, snap); },
    };
  };
  const releaseSpec = (stock: FulfillmentStock, reservationId: string): ModuleEditorSpec => {
    const snap = revLock.capture();
    return { title: '释放预留', submitLabel: '确认释放', fields: [field('reason', '释放原因', 'textarea')], initialValues: { reason: '' }, submit: v => runWithLock({ type: 'fulfillment.stock.release', payload: { stockId: stock.id, reservationId, reason: text(v, 'reason') } }, snap) };
  };
  const stockPositions = (stock: FulfillmentStock) => fulfillmentPositions(stock).filter(pos => pos.available > 0);
  const transferTargetsFor = (stock: FulfillmentStock, sourceLocation?: string) => {
    const liveState = liveSource.current.state || state;
    const warehouses = liveState?.fulfillment.warehouses || f?.warehouses || [];
    const day = today();
    const positions = stockPositions(stock);
    const sourceWh = sourceLocation
      ? warehouseIdOfStockPosition(warehouses, stock, sourceLocation)
      : positions.length === 1
        ? warehouseIdOfStockPosition(warehouses, stock, positions[0].location)
        : (() => {
            const whIds = new Set(positions.map(pos => warehouseIdOfStockPosition(warehouses, stock, pos.location)));
            return whIds.size === 1 ? [...whIds][0] : undefined;
          })();
    return activeWarehouses.filter(opt => {
      if (sourceWh && opt.value === sourceWh) return false;
      const wh = warehouses.find(item => item.id === opt.value);
      return isTransferTargetWarehouseAvailable(wh, liveState, day);
    });
  };
  const canTransferStock = (stock: FulfillmentStock) => {
    const liveState = liveSource.current.state || state;
    const warehouses = liveState?.fulfillment.warehouses || f?.warehouses || [];
    const day = today();
    const validTargets = activeWarehouses.filter(opt => isTransferTargetWarehouseAvailable(warehouses.find(item => item.id === opt.value), liveState, day));
    const positions = stockPositions(stock);
    if (!positions.length) return validTargets.some(w => w.value !== stock.warehouseId);
    return positions.some(pos => {
      const posWh = warehouseIdOfStockPosition(warehouses, stock, pos.location);
      return validTargets.some(w => w.value !== posWh);
    });
  };
  const transferSpec = (stock: FulfillmentStock): ModuleEditorSpec => {
    const snap = revLock.capture();
    const positions = stockPositions(stock);
    const initialTargets = transferTargetsFor(stock);
    return { title: '仓库调拨', submitLabel: '登记调出',
      fields: [
        ...(positions.length > 1 ? [field('sourceLocation', '调出位置', 'select', true, [emptyOption, ...positions.map(pos => ({ value: pos.location, label: `${pos.location} · ${pos.available}${unitSuffix(stock.unit)}`, preserveLabel: true }))])] : []),
        { ...field('quantity', uiUnit(stock.unit) ? `数量（${uiUnit(stock.unit)}）` : '数量', 'number'), min: 0.0001, step: 'any' },
        { ...field('toWarehouseId', '调入仓库', 'select', true, [emptyOption, ...initialTargets]), optionsOf: v => [emptyOption, ...transferTargetsFor(stock, text(v, 'sourceLocation'))] },
        field('toLocation', '调入库位'), field('carrier', '承运 / 经手'), field('note', '调拨依据', 'textarea'),
      ],
      initialValues: { sourceLocation: '', quantity: positions.length > 1 ? '' : (freeQuantity(stock) > 0 ? freeQuantity(stock) : ''), toWarehouseId: initialTargets.length === 1 ? initialTargets[0].value : '', toLocation: '', carrier: '', note: '' },
      derive: (key, value, values) => {
        if (key !== 'sourceLocation') return {};
        const nextTargets = transferTargetsFor(stock, String(value || ''));
        const currentTo = text(values, 'toWarehouseId');
        if (currentTo && nextTargets.some(w => w.value === currentTo)) return {};
        return { toWarehouseId: nextTargets.length === 1 ? nextTargets[0].value : '' };
      },
      submit: v => {
        const toWarehouseId = text(v, 'toWarehouseId');
        const liveState = liveSource.current.state || state;
        const targetWh = liveState?.fulfillment.warehouses.find(item => item.id === toWarehouseId);
        if (targetWh && !isTransferTargetWarehouseAvailable(targetWh, liveState, today())) {
          throw new Error('调入外协仓库关联供应商已暂停、停用、归档或冻结，不能调入');
        }
        return runWithLock({ type: 'fulfillment.stock.transfer', payload: { stockId: stock.id, quantity: number(v, 'quantity'), ...(text(v, 'sourceLocation') ? { sourceLocation: text(v, 'sourceLocation') } : {}), toWarehouseId, toLocation: text(v, 'toLocation'), carrier: text(v, 'carrier'), note: text(v, 'note') } }, snap);
      } };
  };
  const transferReceiveSpec = (id: string): ModuleEditorSpec => {
    const snap = revLock.capture();
    return { title: '调拨到仓', submitLabel: '确认到仓', fields: [field('note', '点收依据', 'textarea')], initialValues: { note: '' }, submit: v => runWithLock({ type: 'fulfillment.stock.transfer.receive', payload: { id, note: text(v, 'note') } }, snap) };
  };
  const countSpec = (stock: FulfillmentStock): ModuleEditorSpec => {
    const snap = revLock.capture();
    const baseline=state?stockCountSource(state,stock):'';
    const positions = fulfillmentPositions(stock).filter(pos => pos.available > 0);
    const stockWh = stock.warehouseId ? inventoryIndex.warehouseById.get(stock.warehouseId) : undefined;
    const purchaseSup = purchaseOf(stock)?.supplier;
    const discreteUnit = DISCRETE_COUNT_UNITS.has((stock.unit || '').trim().toLowerCase());
    return { title: '库存盘点', submitLabel: '提交盘点',
      fields: [...positions.map((pos, i) => {
        const posWhId = warehouseIdOfStockPosition(f?.warehouses || [], stock, pos.location);
        const posWh = posWhId ? inventoryIndex.warehouseById.get(posWhId) : stockWh;
        const posLabel = maskInvLocation(pos.location, posWh, purchaseSup) || '位置未记录';
        return { ...field(`count${i}`, `${posLabel} 实盘（账面 ${pos.available}${unitSuffix(stock.unit)}）`, 'number'), min: 0, step: discreteUnit ? 1 : 'any' };
      }), field('note', '盘点说明', 'textarea')],
      initialValues: { ...Object.fromEntries(positions.map((pos, i) => [`count${i}`, pos.available])), note: '' },
      submit: v => {
        const checked=liveSource.current,current=checked.state?.fulfillment.stock.find(row=>row.id===stock.id);
        if(!current||!checked.state||stockCountSource(checked.state,current)!==baseline)throw new Error('库存已更新，请重新打开后复点');
        const lines = positions.map((pos, i) => {
          const rawStr = String(v[`count${i}`] ?? '').trim();
          if (!rawStr || !/^\d{1,10}(\.\d{1,4})?$/.test(rawStr)) {
            throw new Error('实盘数量须为非负有效数字（最多四位小数）');
          }
          const counted = Number(rawStr);
          if (!Number.isFinite(counted) || counted < 0 || counted > 1e9) {
            throw new Error('实盘数量须在 0 至 10 亿之间');
          }
          if (discreteUnit && !Number.isInteger(counted)) {
            throw new Error('按件计量的库存实盘数量须为非负整数');
          }
          return { stockId: stock.id, location: pos.location, counted };
        });
        const command:MistCommand={type:'fulfillment.stock.count',payload:{lines,note:text(v,'note')}};
        return runWithChecked(command,checked.revision,snap);
      } };
  };
  const editorBlockedBySuppliers = Boolean((editor.spec as { requiresSuppliersRead?: boolean } | null)?.requiresSuppliersRead) && !canReadSuppliers;
  if (editor.spec && state && (can || ownSubmitRef.current) && !editorBlockedBySuppliers) return editor.view;
  const back = <>{hasClaim && claim && session.canAccessView(View.Claims) && <Button onClick={() => go('claims', claim.id)}>{uiText("返回来源案件")}</Button>}{hasClaim && <Button onClick={() => go('inventory')}>{uiText("查看全部库存")}</Button>}{!hasClaim && route.section && canOpenProcurement && <Button onClick={() => go('procurement', route.section)}>{uiText("返回来源采购")}</Button>}</>;
  if (catalog && state) return <Nav.Provider value={{ ...nav, route: { ...route, id: catalogId }, go: (view, id, target) => { if (view === 'inventory') setCatalogId(id); else go(view, id, target); } }}><ModuleWorkbench title="仓库目录" detailDescription={row => <span>{maskWarehouseName(row)}</span>} rows={f?.warehouses || []} searchText={row => [row.code, isSupplierHostedWarehouse(row) && !canReadSuppliers ? '' : row.name, isSupplierHostedWarehouse(row) && !canReadSuppliers ? '' : row.address, row.supplierId ? (canReadSuppliers ? (state?.market.suppliers.find(s => s.id === row.supplierId)?.name || '合作方') : '合作方') : row.custodian === 'company' ? '公司' : ''].filter(Boolean).join(' ')} columns={[{ key: 'code', header: '仓库', render: row => <><Mono>{row.code}</Mono><div>{maskWarehouseName(row)}</div></> }, { key: 'address', header: '实际地址', render: row => <span>{maskWarehouseAddress(row)}</span> }, {key:'custodian',header:'保管方',render:row=>row.supplierId?<span>{canReadSuppliers?(state?.market.suppliers.find(s=>s.id===row.supplierId)?.name||uiText('合作方')):uiText('合作方')}</span>:row.custodian==='company'?uiText('公司'):uiText('未登记')}, { key: 'active', header: '状态', render: row => <Pill tone={row.active ? 'ok' : 'neutral'}>{uiText(row.active ? '已启用' : '已停用')}</Pill> }]} headerActions={can && !isRowScoped ? <Button variant="primary" icon={Plus} disabled={locked} onClick={() => editor.open(warehouseSpec())}>{uiText('新建')}</Button> : undefined} rowActions={can && !isRowScoped ? [{ label: '编辑', disabled: row => isSupplierHostedWarehouse(row) && !canReadSuppliers, disabledReason: row => isSupplierHostedWarehouse(row) && !canReadSuppliers ? '需要供应商档案查看权限' : undefined, run: row => { if (isSupplierHostedWarehouse(row) && !canReadSuppliers) return; editor.open(warehouseSpec(row)); } }] : []} detail={row => <KeyValue items={[{ label: '仓库代码', value: row.code }, { label: '仓库名称', value: maskWarehouseName(row) }, { label: '实际地址', value: maskWarehouseAddress(row) },{label:'保管方',value:row.supplierId?(canReadSuppliers?(state?.market.suppliers.find(s=>s.id===row.supplierId)?.name||uiText('合作方')):uiText('合作方')):row.custodian==='company'?uiText('公司'):uiText('未登记')}, { label: '当前状态', value: uiText(row.active ? '已启用' : '已停用') }]} />} toolbar={<>{back}<Button onClick={() => { setCatalog(false); setCatalogId(undefined); }}>{uiText("返回库存台账")}</Button></>} /></Nav.Provider>;
  const receivedQtyInvalid = !!sourceGoods && sourceGoods.receivedQuantity !== undefined && (typeof sourceGoods.receivedQuantity !== 'number' || !Number.isFinite(sourceGoods.receivedQuantity) || sourceGoods.receivedQuantity < 0);
  const receivedQty = !sourceGoods || receivedQtyInvalid ? undefined : (sourceGoods.receivedQuantity === undefined ? 0 : sourceGoods.receivedQuantity);
  const receivingBlocked = locked || !sourceGoods || terminal || invalidSource || receivedQtyInvalid || receivedQty === undefined || receivedQty >= sourceGoods.quantity || !f?.warehouses.some(row => row.id === f.returnReceipts.find(rt => rt.id === sourceGoods.returnReceiptId)?.warehouseId && row.active);
  const receivingReason = !sourceGoods ? '请先选择退货条目' : terminal ? '来源案件已结束' : receivedQtyInvalid || receivedQty === undefined ? '已收数量资料无效，请刷新核对' : receivedQty >= sourceGoods.quantity ? '本条目已全部收货' : locked ? (saving || !!pending || !!pendingCreate ? '正在保存' : '库存资料尚未读取') : receivingBlocked ? '退货单仓库未启用' : '';

  const routeTarget = route.section ? { section: route.section } : receipt ? { section: 'claim:' + receipt.claimId } : undefined;
  const pick = (stock: FulfillmentStock) => {
    pickedFromListRef.current = stock.id;
    setPicked(stock.id);
    setDrawer(true);
    if (!receipt) {
      syncedStockRouteIdRef.current = stock.id;
      go('inventory', stock.id, routeTarget, { keepScroll: true });
    }
  };
  const closeDrawer = () => {
    pickedFromListRef.current = null;
    setDrawer(false);
    setPicked(null);
    if (!receipt && (route.id || syncedStockRouteIdRef.current)) {
      syncedStockRouteIdRef.current = null;
      go('inventory', undefined, routeTarget, { keepScroll: true });
    }
  };
  const changeDomain = (value: Domain) => { setDomainChoice(value); rememberPreferredDomain(value, { userId: session.user?.id, workspaceId: workspace?.id }); setStateFilter('all'); setPicked(null); setDrawer(false); if (route.id && !receipt) go('inventory', undefined, routeTarget, { keepScroll: true }); };
  const stateCount = (value: StateFilter) => stateCounts[value];
  const metrics = (value: Domain) => domainMetrics[value];
  const columns: Column<FulfillmentStock>[] = [
    { key: 'name', header: '物料 / 产品 · 来源批次', width: 'minmax(170px,1.6fr)', render: stock => { const d = inventoryIndex.stockDerivedById.get(stock.id); return <div className="mist-col" style={{ gap: 2 }}><span>{d ? d.displayName : maskInvText(state ? stockName(state, stock) : stock.name)}</span><small className="mist-muted">{isReturn(stock) ? `${d?.returnCode || uiText('退货单不可用')} · ${stock.batchNumber}` : stock.sourceKind === 'other' ? (stock.otherReceipt ? `${uiText(OTHER_RECEIPT_REASONS[stock.otherReceipt.reason] ?? stock.otherReceipt.reason)} · ${maskInvText(stock.otherReceipt.source)}` : uiText('其他入库')) : `${d?.purchase?.code || uiText('来源采购不可用')}${stock.batchNumber ? ` · ${stock.batchNumber}` : ''}`}{stock.dyeLot ? ` ${ui`· 缸号 ${stock.dyeLot}`}` : ''}</small></div>; } },
    { key: 'source', header: '订单条目', width: 'minmax(120px,1fr)', hideOnMobile: true, render: stock => <SourceLink source={{ kind: 'orderLine', orderId: stock.orderId, lineId: stock.lineId }} /> },
    { key: 'location', header: '位置 / 货权', width: 'minmax(120px,1fr)', hideOnMobile: true, render: stock => { const d = inventoryIndex.stockDerivedById.get(stock.id), positions = d?.positions ?? fulfillmentPositions(stock), whObj = stock.warehouseId ? inventoryIndex.warehouseById.get(stock.warehouseId) : undefined, whHidden = Boolean(whObj && isSupplierHostedWarehouse(whObj) && !canReadSuppliers), wh = stock.warehouseId ? (d?.warehouseName || warehouseName(stock.warehouseId)) : '', displayLoc = maskInvLocation(stock.location, whObj, d?.purchase?.supplier); return <div className="mist-col" style={{ gap: 2 }}><span>{whHidden ? uiText('已隐藏') : <>{wh ? <>{wh === '仓库不可用' ? uiText(wh) : wh} · </> : null}{positions.length > 1 ? ui`${positions.length} 个位置` : displayLoc || uiText('位置未记录')}</>}</span><small className="mist-muted">{stock.owner}</small></div>; } },
    { key: 'quantity', header: '数量', width: '188px', align: 'right', render: stock => { const d = inventoryIndex.stockDerivedById.get(stock.id), out = d ? d.outstanding : state ? stockOutstanding(state, stock) : 0, inTransit = d ? d.inTransit : state ? stockInTransit(state, stock.id) : 0, res = stockReservedQuantity(stock), free = freeQuantity(stock), unitLabel = uiUnit(stock.unit); return <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}><span className="mist-num" style={{ whiteSpace: 'normal', overflowWrap: 'break-word' }}>{(isReturn(stock) ? ui`可用 ${stock.available} / 现存 ${stock.onHand} / 隔离 ${stock.locked} ${unitLabel}` : res > 0 ? ui`可分配 ${free} / 在库 ${stock.available} ${unitLabel}` : ui`可用 ${stock.available} / 累计入库 ${stock.quantity} ${unitLabel}`).trim()}</span>{out > 0 && <small className="mist-muted">{uiText("已出库 ")}{out}{unitLabel ? ` ${unitLabel}` : ''}</small>}{res > 0 && <small className="mist-muted">{uiText("已预留 ")}{res}{unitLabel ? ` ${unitLabel}` : ''}</small>}{inTransit > 0 && <small className="mist-muted">{uiText("在途 ")}{inTransit}{unitLabel ? ` ${unitLabel}` : ''}</small>}</div>; } },
    { key: 'age', header: '库龄', width: '72px', align: 'right', hideOnMobile: true, render: stock => { const days = inventoryIndex.stockDerivedById.get(stock.id)?.ageDays ?? inventoryAgeDays(state!, stock, businessNow().toISOString()); return stock.available > 0 ? <span className="mist-num">{days}{uiText(" 天")}</span> : <span className="mist-muted">—</span>; } },
    { key: 'state', header: '状态', width: '80px', render: stock => { if (!state) return null; const d = inventoryIndex.stockDerivedById.get(stock.id), st = d?.state ?? stockState(state, stock), ageDays = d?.ageDays ?? inventoryAgeDays(state, stock, businessNow().toISOString()); return st === 'available' && ageDays > SLOW_DAYS ? <Pill tone="warn">{uiText('呆滞')}</Pill> : <Pill tone={STATE_TONE[st]}>{uiText(STATE_PILL[st])}</Pill>; } },
  ];
  const exportRows = () => { const now = businessNow().toISOString(); exportRecords('库存来源台账', ['名称', '来源', '批号', '缸号', '订单条目', '累计入库', '在库数量', '隔离', '可用', '已预留', '借样在外', '在途', '已出库（净）', '单位', '入库日期', '库龄（天）', ...(canCost ? ['单位成本', '库存金额', '币种'] : []), '仓库', '位置', '货权'], rows.map(stock => { const d = inventoryIndex.stockDerivedById.get(stock.id); const cost = canCost ? stockUnitCost(state!, stock) : undefined; const valMinor = cost ? exactProductMinor(stockLoanAdjustedValuationQuantity(stock), cost.unitCost) : null; const whObj = stock.warehouseId ? inventoryIndex.warehouseById.get(stock.warehouseId) : undefined; return [d ? d.displayName : maskInvText(stock.name), isReturn(stock) ? returnCode(stock) : stock.sourceKind === 'other' ? maskInvText(stock.otherReceipt?.source) : purchaseOf(stock)?.code || stock.receiptId, stock.batchNumber || '', stock.dyeLot || '', maskInvText(fulfillmentSourceLabel(state!, { kind: 'orderLine', orderId: stock.orderId, lineId: stock.lineId })), stock.quantity, stock.onHand ?? stock.available, stock.locked ?? '', stock.available, stockReservedQuantity(stock), stockSampleLoanQuantity(stock), stockInTransit(state!, stock.id), stockOutstanding(state!, stock), stock.unit, stockReceiptDay(state!,stock), inventoryAgeDays(state!, stock, now), ...(canCost ? [cost?.unitCost ?? '', valMinor === null ? '' : (valMinor / 100).toFixed(2), cost?.currency ?? ''] : []), warehouseName(stock.warehouseId), maskInvLocation(stock.location, whObj, purchaseOf(stock)?.supplier), stock.owner]; })); };
  const filtersOn = !!needle || stateFilter !== 'all' || sourceFilter !== 'all' || !!warehouseFilter;
  const empty = filtersOn && domainRows.length
    ? <EmptyState icon={SearchX} title={uiText("没有符合条件的库存")} description={uiText("换个关键词或清除筛选。")} action={<Button onClick={() => { setQuery(''); setStateFilter('all'); setSourceFilter('all'); setWarehouseFilter(''); }}>{uiText("清除筛选")}</Button>} />
    : <EmptyState icon={Boxes} title={invalidSource ? uiText('来源不匹配') : sourceMode ? uiText('本来源还没有入库批次') : ui`${uiText(DOMAIN_LABEL[domain])}还没有库存`} description={uiText(invalidSource ? '请返回来源案件重新选择准确退货单。' : '')} action={!sourceMode && session.canAccessView(View.Procurement) ? <Button onClick={() => go('procurement')}>{uiText("前往采购管理")}</Button> : undefined} />;
  const detail = selected && state
    ? <StockDetail stock={selected} issueBlocker={issueBlocker(selected)} state={state} can={canStockWrite(selected)} canReadSuppliers={canReadSuppliers} canReadCustomers={canReadCustomers} canFinance={session.hasPermission('invoices:read')&&session.hasPermission('vouchers:read')} locked={locked}
        onMove={kind => openDialog('inventory', moveSpec(selected, kind))} onScrap={() => openDialog('inventory', scrapSpec(selected))} onRepair={() => {const spec=repairSpec(selected);if(spec)editor.open(spec);}} onHandback={() => {const spec=repairSpec(selected,true);if(spec)editor.open(spec);}} onDispatch={()=>{const spec=custodySpec(selected);if(spec)editor.open(spec);}} onRepairReturn={()=>{const spec=custodySpec(selected,true);if(spec)editor.open(spec);}}
        onInspect={returnId => { const snap = revLock.capture(); openDialog('inventory', {title:'隔离料送复检',submitLabel:'发起复检',fields:[field('due','预计检查日','date')],initialValues:{due:today()},submit:v=>{const due=text(v,'due');if(!isCalendarDay(due))throw new Error('预计检查日无效');return runWithLock({type:'fulfillment.inventory.quarantine.request',payload:{returnId,due}},snap);}}); }}
        onRelease={returnId => { const snap = revLock.capture(); openDialog('inventory', {title:'恢复可用库存',submitLabel:'确认恢复',fields:[field('evidence','处置依据','textarea')],initialValues:{evidence:''},submit:v=>runWithLock({type:'fulfillment.inventory.quarantine.dispose',payload:{returnId,decision:'release',evidence:text(v,'evidence')}},snap)}); }}
        onDispose={(returnId,decision) => { const snap = revLock.capture(); openDialog('inventory', {title:decision==='scrap'?'登记隔离料报废':'登记退供应商',submitLabel:'确认登记',submitVariant:'danger',fields:[{...field('evidence',decision==='scrap'?'报废依据':'供应商接收依据','textarea'),hint:'采购结算需另行核对'},confirmField(decision==='scrap'?'报废后不可撤销':'退回后不可撤销')],initialValues:{evidence:'',confirm:false},submit:v=>confirmed(v) && runWithLock({type:'fulfillment.inventory.quarantine.dispose',payload:{returnId,decision,evidence:text(v,'evidence')}},snap)}); }}
        canDecideRecovery={canDecideRecovery && isStockScopeWritable(selected)}
        onDecideRecovery={returnId=>{const snap=revLock.capture();const reference=recoveryReference(state,returnId,canCost);openDialog('recovery', {title:'追偿决定',submitLabel:'确认决定',fields:[field('decision','决定','select',true,[{value:'recovery',label:'向供应商追偿'},{value:'noRecovery',label:'不追偿'}]),{...field('amount',`追偿金额（${reference.currency}）`,'number'),min:0.01,step:'0.01',when:{key:'decision',values:['recovery']}},field('evidence','决定依据','textarea')],initialValues:{decision:'recovery',amount:reference.amount??'',evidence:''},submit:v=>{if(text(v,'decision')!=='recovery')return runWithLock({type:'fulfillment.inventory.quarantine.noRecovery',payload:{returnId,evidence:text(v,'evidence')}},snap);const rawAmount=String(v.amount??'').trim();if(!/^\d{1,12}(\.\d{1,2})?$/.test(rawAmount))throw new Error('追偿金额须为大于 0 的有效数字（最多两位小数）');const minor=mistMoneyMinor(Number(rawAmount));if(!(minor>0))throw new Error('追偿金额须大于 0');return runWithLock({type:'fulfillment.inventory.quarantine.recovery',payload:{returnId,amount:minor/100,reason:text(v,'evidence')}},snap);}});}}
        onRevokeRecovery={(returnId,recovery)=>{const snap=revLock.capture();openDialog('recovery', {title:recovery?'撤回追偿决定':'撤回不追偿决定',submitLabel:'确认撤回',fields:[field('reason','撤回原因','textarea')],initialValues:{reason:''},submit:v=>runWithLock(recovery?{type:'fulfillment.inventory.quarantine.recovery.revoke',payload:{returnId,reason:text(v,'reason')}}:{type:'fulfillment.inventory.quarantine.noRecovery.revoke',payload:{returnId,reason:text(v,'reason')}},snap)});}}
        onLinkShipment={issueId => { const snap = revLock.capture(); const buildShipmentOptions = () => { const cur = liveSource.current.state || state; const access = liveSource.current.access; const uid = liveSource.current.userId; const scoped = Array.isArray(access?.manageableCustomerIds); const writable = (s: FulfillmentShipment) => !scoped || (!Boolean((s as { hiddenCount?: number }).hiddenCount) && Boolean(s.lines?.length) && s.lines.every(l => Boolean(l.orderId) && isOrderWritableInScope(cur.orders.find(o => o.id === l.orderId), cur, access, uid))); const branch = cur.productions.find(p => p.sourcePurchaseId === selected.purchaseId && p.orderId === selected.orderId && p.lineId === selected.lineId); const held = cur.fulfillment.stockMovements.find(m => m.id === issueId)?.shipmentCorrectionHold; return cur.fulfillment.shipments.filter(s => s.state !== 'cancelled' && (!held || s.state === 'departed') && writable(s) && s.lines.some(l => l.orderId === selected.orderId && l.lineId === selected.lineId && l.productionId === branch?.id)).map(s => ({ value: s.id, label: s.code, preserveLabel: true })); }; const options = buildShipmentOptions(); const issueUnit = uiUnit(selected.unit); const safeIssueName = inventoryIndex.stockDerivedById.get(selected.id)?.displayName || maskInvText(selected.name); openDialog('inventory', {title:'关联出运',submitLabel:'确认关联',fields:[{...field('issue','本次出库'),readonly:true},{...field('shipmentId','出运单','select',true,[emptyOption,...options]),optionsOf:()=>[emptyOption,...buildShipmentOptions()]},field('evidence','核对依据','textarea')],initialValues:{issue:`${safeIssueName} · ${stockIssueRemaining(state,issueId)}${issueUnit?` ${issueUnit}`:''}`,shipmentId:options.length===1?options[0].value:'',evidence:''},submit:v=>{const shipmentId=text(v,'shipmentId');if(!shipmentId||!buildShipmentOptions().some(o=>o.value===shipmentId))throw new Error('所选出运单已不可关联，请重新选择');return runWithLock({type:'fulfillment.inventory.shipment.link',payload:{issueId,shipmentId,evidence:text(v,'evidence')}},snap);}}); }}
        onUnlinkShipment={issueId => { const snap = revLock.capture(); openDialog('inventory', {title:'解除出运关联',submitLabel:'确认解除',fields:[field('reason','解除原因','textarea')],initialValues:{reason:''},submit:v=>runWithLock({type:'fulfillment.inventory.shipment.unlink',payload:{issueId,reason:text(v,'reason')}},snap)}); }}
        onCorrectShipment={issueId => {const snap=revLock.capture();const issue=f?.stockMovements.find(m=>m.id===issueId);if(!issue||!f)return;const buildCorrectOptions=()=>{const cur=liveSource.current.state||state;const access=liveSource.current.access;const uid=liveSource.current.userId;const scoped=Array.isArray(access?.manageableCustomerIds);const writable=(s:FulfillmentShipment)=>!scoped||(!Boolean((s as {hiddenCount?:number}).hiddenCount)&&Boolean(s.lines?.length)&&s.lines.every(l=>Boolean(l.orderId)&&isOrderWritableInScope(cur.orders.find(o=>o.id===l.orderId),cur,access,uid)));const branch=cur.productions.find(p=>p.sourcePurchaseId===selected.purchaseId&&p.orderId===selected.orderId&&p.lineId===selected.lineId);return cur.fulfillment.shipments.filter(s=>s.state==='departed'&&writable(s)&&s.lines.some(l=>l.orderId===selected.orderId&&l.lineId===selected.lineId&&l.productionId===branch?.id)).map(s=>({value:s.id,label:s.code,preserveLabel:true}));};const options=buildCorrectOptions();openDialog('inventory', {title:'更正已离港关联',submitLabel:'确认更正',fields:[{...field('shipmentId','准确出运单','select',false,[{value:'',label:'暂未确认'},...options]),optionsOf:()=>[{value:'',label:'暂未确认'},...buildCorrectOptions()],hint:'暂未确认时保留待核对，不能普通退库'},field('reason','更正原因','textarea'),field('evidence','核对依据','textarea')],initialValues:{shipmentId:issue.shipmentLink?.shipmentId||'',reason:'',evidence:''},submit:v=>{const shipmentId=text(v,'shipmentId');if(shipmentId&&!buildCorrectOptions().some(o=>o.value===shipmentId))throw new Error('所选出运单已不可更正，请重新选择');return runWithLock({type:'fulfillment.inventory.shipment.correct',payload:{issueId,shipmentId,reason:text(v,'reason'),evidence:text(v,'evidence')}},snap);}});}}
        isShipmentWritable={isShipmentWritable}
        onQc={id=>go('qc-workbench',id,{section:'quarantine'})} canQc={session.canAccessView(View.QcWorkbench)}
        canReserve={canReserve && isStockScopeWritable(selected)} canCost={canCost} canTransfer={canTransferStock(selected)}
        onTransfer={() => openDialog('inventory', transferSpec(selected))} onTransferReceive={id => openDialog('inventory', transferReceiveSpec(id))} onCount={() => openDialog('inventory', countSpec(selected))} onReserve={() => openDialog('reserve', reserveSpec(selected))} onReleaseReservation={id => openDialog('reserve', releaseSpec(selected, id))}
        onPurchase={canOpenProcurement ? id => go('procurement', id) : undefined} onClaim={(id, section) => section ? go('claims', id, { section }) : go('claims', id)} canClaims={session.canAccessView(View.Claims)} />
    : <EmptyState icon={Boxes} title={uiText(loading ? '正在读取库存' : '未选择批次')} compact />;

  return <Nav.Provider value={{ ...nav, route: { ...route, id: receipt || invalidSource ? undefined : route.id } }}><MistPage width="wide">
    <PageHeader description={hasClaim ? (invalidSource ? uiText('退货来源不匹配') : claim?.code) : (route.section ? f?.purchases.find(purchase => purchase.id === route.section)?.code : undefined)} preserveDescription eyebrow={uiText("订单履约 · 库存")} title={uiText("库存与仓储")}
      actions={<>{back}<Button icon={Download} disabled={!state || !rows.length} title={uiText(!state ? '库存资料尚未读取' : !rows.length ? '当前筛选下没有可导出的批次' : undefined)} onClick={exportRows}>{uiText("导出")}</Button><Button icon={Warehouse} disabled={!state} title={uiText(!state ? '库存资料尚未读取' : undefined)} onClick={() => setCatalog(true)}>{uiText("仓库目录")}</Button>{can && !isRowScoped && <Button icon={Plus} disabled={locked} title={uiText(locked ? '正在保存' : undefined)} onClick={() => editor.open(warehouseSpec())}>{uiText("新增仓库")}</Button>}{can && !hasClaim && <Button variant={selected ? undefined : 'primary'} icon={PackagePlus} disabled={locked} title={uiText(locked ? '正在保存' : undefined)} data-ai-guide="inventory.receive-other" data-ai-guide-label={uiText("其他入库")} data-ai-sensitive="false" onClick={() => editor.open(otherReceiptSpec())}>{uiText("其他入库")}</Button>}</>} />
    {error&&error!==presentedError && <FailureNotice title={"库存读取未完成"} detail={error} retry={() => void refresh()} />}
    {!state ? <Card><EmptyState icon={Boxes} title={uiText(loading ? '正在读取库存资料' : '库存资料未读取')} /></Card> : <>
    {hasClaim && !f?.warehouses.length && <div className="mist-section"><Banner tone="warn" title={uiText("尚无真实仓库")}>{uiText("请先登记，再返回案件选择退货仓库。")}</Banner></div>}
    {hasClaim && !invalidSource && <div className="mist-section"><Card><div className="mist-card-body mist-col">
      <div className="mist-row" style={{ flexWrap: 'wrap' }}><span className="mist-eyebrow">{uiText("退货收货 · ")}{claim?.code}</span><span className="mist-spacer" /></div>
      <div className="mist-row" style={{ flexWrap: 'wrap' }}>
        <Select aria-label={uiText("退货条目")} value={selectedGoods} onChange={event => setSelectedGoods(event.target.value)} options={[emptyOption, ...claimGoods.map(goods => { const rtCode = f?.returnReceipts.find(rt => rt.id === goods.returnReceiptId)?.code || uiText('退货单不可用'); const u = unitSuffix(goods.unit); return { value: goods.id, label: ui`${rtCode} · ${goods.source?.style || ''} · 批准${goods.quantity}${u} / 已收${goods.receivedQuantity || 0}${u}`, preserveLabel: true }; })]} />
        {can && (!claim?.orderId || isInvOrderWritable(claim.orderId)) && <Button variant="primary" icon={PackageMinus} disabled={locked || receivingBlocked} title={uiText(receivingReason || undefined)} onClick={receive}>{uiText("登记收货")}</Button>}
      </div>
      {can && receivingBlocked && receivingReason && !['请先选择退货条目','本条目已全部收货'].includes(receivingReason) && <span className="mist-note">{uiText("登记收货：")}{receivingReason}</span>}
    </div></Card></div>}
    {!sourceMode && <div className="mist-domains" role="tablist" aria-label={uiText("库存业务板块")} {...domainTabs.listProps}>
      {(['fabric', 'garment'] as const).map(value => { const m = metrics(value); return <CardButton key={value} role="tab" aria-selected={domain === value} className="mist-domain" {...domainTabs.tabProps(value)} onClick={() => changeDomain(value)}>
        <span className="mist-domain-h"><Tile icon={value === 'fabric' ? Layers : Shirt} tone={domain === value ? 'accent' : undefined} /><b>{uiText(DOMAIN_LABEL[value])}</b><span className="mist-spacer" /><span className="mist-note">{m.count}{uiText(" 个批次 · 按单位分开")}</span></span>
        <span className="mist-domain-nums">
          <span><small>{uiText("可用")}</small><UnitLines totals={m.available} /></span>
          <span><small>{uiText("隔离待处置")}</small><UnitLines totals={m.isolated} tone={m.isolated.length ? 'warn' : undefined} /></span>
          <span><small>{uiText("已出库")}</small><UnitLines totals={m.out} /></span>
        </span>
      </CardButton>; })}
    </div>}
    <Pipeline<StateFilter> value={stateFilter} onChange={setStateFilter} items={[
      { value: 'all', label: uiText('全部批次'), count: stateCount('all'), color: 'var(--mist-ink-2)' },
      { value: 'available', label: uiText(STATE_LABEL.available), count: stateCount('available'), color: 'var(--mist-ok)' },
      { value: 'inspecting', label: uiText(STATE_LABEL.inspecting), count: stateCount('inspecting'), color: 'var(--mist-accent)' },
      { value: 'isolated', label: uiText(STATE_LABEL.isolated), count: stateCount('isolated'), color: 'var(--mist-warn)' },
      { value: 'lent', label: uiText(STATE_LABEL.lent), count: stateCount('lent'), color: 'var(--mist-warn)' },
      { value: 'cleared', label: uiText(STATE_LABEL.cleared), count: stateCount('cleared'), color: 'var(--mist-ink-3)' },
    ]} />
    <Toolbar>
      <span data-ai-guide="inventory.search" data-ai-guide-label={uiText("搜索库存")} style={{ display: 'inline-flex', minWidth: 'min(320px, 100%)', maxWidth: '100%' }}><SearchField value={query} onChange={setQuery} style={{ width: '100%' }} placeholder={uiText("搜索名称、批号、位置、采购单或退货单")} /></span>
      <Select aria-label={uiText("仓库筛选")} value={warehouseFilter} onChange={event => setWarehouseFilter(event.target.value)} options={[{ value: '', label: '全部仓库' }, ...(f?.warehouses || []).map(row => ({ value: row.id, label: row.code + ' · ' + maskWarehouseName(row) + (row.active ? '' : uiText('（停用）')), preserveLabel: true }))]} />
      <Dropdown<SourceFilter> label={uiText("来源")} value={sourceFilter} onChange={setSourceFilter} options={[{ value: 'all', label: '全部' }, { value: 'purchase', label: '采购交付入库' }, { value: 'other', label: '其他入库' }, { value: 'claimReturn', label: '退货入库' }]} />
    </Toolbar>
    {!hasClaim && inTransitTransfers.length > 0 && (() => {
      return <div className="mist-section"><Card><div className="mist-card-body mist-col">
        <span className="mist-eyebrow">{ui`工厂发仓待入库 · ${inTransitTransfers.length} 笔`}</span>
        <DataTable ariaLabel={uiText('工厂发仓待入库')} rows={pagedInTransitTransfers} rowKey={row => row.transfer.id} footer={transfersPagination.pages > 1 ? <Pagination page={transfersPagination.page} pages={transfersPagination.pages} onChange={transfersPagination.setPage} /> : undefined} columns={[
          { key: 'code', header: '采购单', render: row => <><Mono>{row.purchase.code}</Mono> · {canReadSuppliers ? row.purchase.supplier : uiText('已隐藏')}</> },
          { key: 'wh', header: '目标仓库', render: row => { const wh = warehouseName(row.transfer.warehouseId); return <span>{wh === '仓库不可用' ? uiText(wh) : wh}</span>; } },
          { key: 'qty', header: '在途待收', align: 'right', render: row => { const u = uiUnit(row.purchase.unit); return `${row.remaining}${u ? ` ${u}` : ''}`; } },
          { key: 'act', header: '', align: 'right', render: row => (canReceivePurchase && isPurchaseGroupWritable(row.purchase.id)) ? <Button size="sm" disabled={locked} onClick={() => {
            const snap = revLock.capture();
            openDialog('purchase', {
              title: '工厂发仓入库验收', submitLabel: '确认入库',
              fields: [
                field('quantity', uiUnit(row.purchase.unit) ? `实收数量（${uiUnit(row.purchase.unit)}）` : '实收数量', 'number'),
                field('rejected', uiUnit(row.purchase.unit) ? `拒收数量（${uiUnit(row.purchase.unit)}）` : '拒收数量', 'number'),
                field('location', '入库库位'),
                field('date', '收货日期', 'date'),
                field('evidence', '验收依据', 'textarea'),
              ],
              initialValues: { quantity: row.remaining, rejected: 0, location: '', date: today(), evidence: '' },
              submit: v => {
                const quantity = number(v, 'quantity'), rejected = number(v, 'rejected');
                if (!Number.isFinite(quantity) || !Number.isFinite(rejected) || quantity < 0 || rejected < 0) throw new Error('实收数量与拒收数量须为非负有效数字');
                if (quantity === 0 && rejected === 0) throw new Error('实收数量与拒收数量不能同时为 0');
                return runWithLock({ type: 'fulfillment.procurement.receive', payload: { id: row.purchase.id, factoryTransferId: row.transfer.id, warehouseId: row.transfer.warehouseId, destination: 'warehouse', quantity, rejected, location: text(v, 'location'), date: text(v, 'date'), evidence: text(v, 'evidence'), fileIds: [] } }, snap);
              },
            });
          }}>{uiText('登记入库')}</Button> : <span className="mist-note">{uiText('待业务跟单验收')}</span> },
        ]} />
      </div></Card></div>;
    })()}
    <ListDetail freezeLayout={!!dialog} drawerOpen={drawer && !!selected} onDrawerClose={closeDrawer} drawerTitle={selected && state ? stockName(state, selected) : uiText('库存详情')} preserveDrawerTitle={!!selected} drawerSub={selected ? ui`${selected.available} ${uiUnit(selected.unit)} 可用`.replace(/\s{2,}/g, ' ').trim() : undefined} preserveDrawerSub={!!selected}
      list={<Card><DataTable ariaLabel={uiText("库存批次列表")} loading={loading} rows={pagedRows} rowKey={stock => stock.id} selectedKey={selected?.id} density="comfy" onRowClick={pick} columns={columns} empty={empty} footer={pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined} /></Card>}
      detail={detail} />
    </>}
    <ModuleEditorDialog spec={dialog && (isPermAllowed(dialogPerm ?? dialogPermRef.current) || ownSubmitRef.current) ? dialog : null} onClose={closeDialog} />
  </MistPage></Nav.Provider>;
}

function StockDetail({ stock, issueBlocker, state, can, canReadSuppliers = true, canReadCustomers = true, isShipmentWritable, locked, canClaims, canQc, canFinance, canDecideRecovery, onDecideRecovery, canReserve, canCost, canTransfer, onTransfer, onTransferReceive, onCount, onReserve, onReleaseReservation, onMove, onScrap, onRepair, onHandback, onDispatch, onRepairReturn, onInspect, onRelease, onDispose, onRevokeRecovery, onQc, onPurchase, onClaim, onLinkShipment, onUnlinkShipment, onCorrectShipment }: {
  stock: FulfillmentStock; issueBlocker?: string; state: MistState; can: boolean; canReadSuppliers?: boolean; canReadCustomers?: boolean; isShipmentWritable?: (s?: FulfillmentShipment) => boolean; locked: boolean; canClaims: boolean; canFinance: boolean;
  onMove: (kind: 'issue' | 'return' | 'move') => void; onScrap: () => void; onRepair:()=>void; onHandback:()=>void; onDispatch:()=>void; onRepairReturn:()=>void; onPurchase?: (id: string) => void; onClaim: (id: string, section?: string) => void;
  onInspect:(id:string)=>void; onRelease:(id:string)=>void; onQc:(id:string)=>void; canQc:boolean;
  onLinkShipment:(id:string)=>void; onUnlinkShipment:(id:string)=>void;
  onCorrectShipment:(id:string)=>void; onDispose:(id:string,decision:'scrap'|'supplierReturn')=>void;
  canDecideRecovery:boolean; onDecideRecovery:(id:string)=>void; onRevokeRecovery:(id:string,recovery:boolean)=>void;
  canReserve: boolean; canCost: boolean; canTransfer: boolean; onTransfer: () => void; onTransferReceive: (id: string) => void; onCount: () => void; onReserve: () => void; onReleaseReservation: (id: string) => void;
}) {
  const f = state.fulfillment, returned = isReturn(stock), current = stockState(state, stock), out = stockOutstanding(state, stock), domain = domainOf(state, stock);
  const purchase = f.purchases.find(row => row.id === stock.purchaseId), receipt = f.receipts.find(row => row.id === stock.receiptId);
  const record = f.receivedRecords.find(row => row.stockId === stock.id), sourceClaim = state.platform.claims.find(row => row.id === stock.claimId);
  const goods = state.platform.claimGoods.find(row => row.id === stock.goodsId), disposition = sourceClaim?.dispositions.find(row => row.id === stock.dispositionId);
  const repair=goods&&record?latestClaimRepair(goods,record.id):undefined,isRepair=disposition?.kind==='Repair'&&goods?.destination==='Repair';
  const dispatch=goods&&record?pendingRepairDispatch(goods,record.id):undefined,unrecorded=goods&&record?unrecordedRepairDispatch(goods,record.id):undefined;
  const warehouse = f.warehouses.find(row => row.id === stock.warehouseId);
  const isWhHosted = (w?: ClaimInventoryWarehouse | null) => Boolean(w && (w.supplierId || w.custodian === 'supplier'));
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskText = (raw?: string) => (raw && hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : raw || '');
  const detailWhName = (w?: ClaimInventoryWarehouse) => !w ? uiText('仓库不可用') : (isWhHosted(w) && !canReadSuppliers ? uiText('已隐藏') : maskText(w.name));
  const maskLoc = (loc?: string | null, wh?: ClaimInventoryWarehouse | null) => {
    if (!loc) return '';
    if (isWhHosted(wh) && !canReadSuppliers) return uiText('已隐藏');
    const masked = maskSupplierLocation(loc, state, canReadSuppliers, { factory: purchase?.supplier });
    return masked === uiText('已隐藏') ? masked : maskText(masked);
  };
  const movements = f.stockMovements.filter(movement => movement.stockId === stock.id);
  const disposedQuantity = movements.filter(m=>m.quarantineDisposition&&m.quarantineDisposition.decision!=='release').reduce((n,m)=>round(n+(m.quarantinedQuantity||0)),0);
  const openIssues = movements.filter(movement => movement.kind === 'issue' && stockIssueRemaining(state, movement.id) > 0);
  const writeReason = can ? false : '需要库存写权限';
  const loanSourceBlocker = unresolvedCommercialLoanSource(state, stock);
  const other = stock.sourceKind === 'other', reserved = stockReservedQuantity(stock), free = freeQuantity(stock), cost = canCost ? stockUnitCost(state, stock) : undefined, age = inventoryAgeDays(state!, stock, businessNow().toISOString());
  const transfers = (f.stockTransfers || []).filter(t => t.stockId === stock.id && t.state === 'inTransit'), reservations = (stock.reservations || []).filter(r => reservationOpen(r) > 0);
  const pendingCounts = (f.stockCounts || []).filter(c => c.state === 'pending' && c.lines.some(l => l.stockId === stock.id));
  const counting = pendingCounts.length > 0;
  const claimOpen = !!sourceClaim && !['Closed', 'Cancelled'].includes(sourceClaim.state);
  const unitLabel = uiUnit(stock.unit), qtyWithUnit = (amount: number | string) => `${amount}${unitLabel ? ` ${unitLabel}` : ''}`;
  const next: { tone: Tone; title: string; text: string } = returned
    ? isRepair ? {tone:record?.releasedRepairId?'ok':repair?.qc?.result==='fail'?'bad':'warn',title:record?.releasedRepairId?'已交还':!repair?'待维修':!repair.qc?'待复检':repair.qc.result==='pass'?'待交还':'复检不合格',text:''} : record && !record.disposal ? { tone: 'warn', title: '退回隔离库存', text: uiText('待按批准去向处置') } : { tone: 'ok', title: '已按批准去向处置', text: record?.disposal ? `${record.disposal.actor} · ${shortWhen(record.disposal.at)} · ${maskText(record.disposal.basis)}` : uiText('本批没有待处置数量。') }
    : current === 'inspecting' ? { tone: 'accent', title: ui`待来料检验 ${stock.locked} ${unitLabel}`.trim(), text: '' }
    : current === 'isolated' ? { tone: 'warn', title: ui`隔离待处置 ${stock.locked} ${unitLabel}`.trim(), text: '' }
    : current === 'available' ? { tone: 'accent', title: (reserved > 0 ? ui`在库 ${stock.available} ${unitLabel} · 可分配 ${free} ${unitLabel}` : ui`可用 ${stock.available} ${unitLabel}`).replace(/\s{2,}/g, ' ').trim(), text: '' }
    : current === 'lent' ? { tone: 'warn', title: ui`借样在外 ${stockSampleLoanQuantity(stock)} ${unitLabel}`.trim(), text: '' }
    : out > 0 && !disposedQuantity ? { tone: 'neutral', title: ui`已全部出库 · ${out} ${unitLabel}`.trim(), text: '' }
    : { tone: 'neutral', title: '已出清', text: '' };
  const returnedReason = '退回隔离库存须按批准去向处置，不能通用领出或移位';
  return <DetailBody data-stock-detail={stock.id} heading={<div>
      <span className="mist-mono mist-muted">{returned ? returnCode(state, stock) || uiText('退货单不可用') : other ? maskText(stock.otherReceipt?.source) || uiText('其他入库') : purchase?.code || uiText('来源采购不可用')}{stock.batchNumber ? ` · ${stock.batchNumber}` : ''}</span>
      <div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{maskText(stockName(state, stock))}</div>
    </div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={STATE_TONE[current]}>{uiText(STATE_LABEL[current])}</Pill><Pill>{uiText(returned ? '退货入库' : other ? (stock.otherReceipt ? OTHER_RECEIPT_REASONS[stock.otherReceipt.reason] ?? stock.otherReceipt.reason : '其他入库') : '采购交付入库')}</Pill>{current === 'available' && age > SLOW_DAYS && <Pill tone="warn">{ui`呆滞 ${age} 天`}</Pill>}{counting && <Pill tone="warn">{uiText('盘点待审批')}</Pill>}{domain && <Pill>{uiText(domain === 'fabric' ? '面料业务' : '成衣业务')}</Pill>}{out > 0 && <Pill>{uiText("已出库 ")}{qtyWithUnit(out)}</Pill>}</div>
    {counting && <InlineReviewBar entityIds={pendingCounts.map(c => c.id)} kinds={['stockCount']} compact />}
    {(!isRepair||!repair&&!dispatch&&!unrecorded)&&<Banner variant="status" tone={next.tone} title={uiText(next.title)}>{next.text}</Banner>}
    <ActionBar busy={locked} actions={[
      { label: '登记出库', icon: PackageMinus, onClick: () => onMove('issue'), primary: !returned && stock.available > 0, guideKey: 'inventory.issue', sensitive: false, reason: writeReason || (returned ? returnedReason : stock.available <= 0 ? '当前没有可用数量' : issueBlocker || false), hidden: returned },
      { label: '按原出库退回', icon: Undo2, onClick: () => onMove('return'), primary: !returned && stock.available <= 0 && openIssues.some(m=>!m.shipmentLink&&!m.shipmentCorrectionHold), sensitive: false, reason: writeReason || (!openIssues.some(m=>!m.shipmentLink&&!m.shipmentCorrectionHold) ? '没有可退回的出库' : false), hidden: returned },
      { label: '登记移位', icon: ArrowRightLeft, onClick: () => onMove('move'), sensitive: false, reason: writeReason || (stock.available <= 0 ? '当前没有可用数量' : false), hidden: returned },
      { label: '仓库调拨', icon: Truck, onClick: onTransfer, guideKey: 'inventory.transfer', sensitive: false, reason: writeReason || loanSourceBlocker || (free <= 0 ? '当前没有可调拨数量' : !canTransfer ? '没有其他启用仓库' : false), hidden: returned },
      { label: '预留', icon: Bookmark, onClick: onReserve, sensitive: false, reason: !canReserve ? '需要订单写权限' : loanSourceBlocker || (free <= 0 ? '当前没有可预留数量' : false), hidden: returned },
      { label: '盘点', icon: ClipboardCheck, onClick: onCount, guideKey: 'inventory.count', sensitive: false, reason: writeReason || loanSourceBlocker || (counting ? '有盘点待审批' : stock.pendingBranchQc ? '尚待委外终期 QC 放行，不能盘点调整' : (stock.locked || 0) > 0 ? '存在待检或锁定库存，不能盘点调整' : stockAwaitingIqc(state, stock) ? '存在未放行的来料检验任务，不能盘点调整' : stock.receiptId && f.receipts.some(r => r.id === stock.receiptId && r.reversed) ? '来源收货已冲回，不能盘点调整' : stock.available <= 0 ? '当前没有在库数量' : false), hidden: returned },
      {label:'外送维修',onClick:onDispatch,hidden:!isRepair||!record||!!record.releasedRepairId||!!dispatch||!!unrecorded||!!repair&&!repair.qc||!can,reason:!claimOpen?'来源案件已结束':!canReadSuppliers?'需要供应商档案查看权限':false},
      {label:'送修返库',onClick:onRepairReturn,primary:true,hidden:!isRepair||!record||!dispatch||!can,reason:!claimOpen?'来源案件已结束':false},
      {label:!unrecorded&&repair?.qc?.result==='pass'?'重新维修':'登记维修',onClick:onRepair,primary:repair?.qc?.result!=='pass',hidden:!isRepair||!record||!!record.releasedRepairId||!!dispatch||!!repair&&!repair.qc&&!unrecorded||!can,reason:!claimOpen?'来源案件已结束':!unrecorded&&!canReadSuppliers?'需要供应商档案查看权限':false},
      {label:'登记交还',onClick:onHandback,primary:true,hidden:!isRepair||!record||!!record.releasedRepairId||repair?.qc?.result!=='pass'||!!dispatch||!!unrecorded||!can,reason:!claimOpen?'来源案件已结束':false},
      { label: '登记本批报废', icon: Trash2, onClick: onScrap, danger: true, reason: writeReason || (!claimOpen ? '来源案件已结束' : false), hidden: !returned || !record || !!record.disposal || goods?.destination !== 'Scrap' || disposition?.kind === 'Repair' || !can },
    ]} />
    {isRepair&&goods&&record&&<ClaimRepairWork goods={goods} state={state} receivedEventId={record.id} busy={locked}/>}
    {returned
      ? <KeyValue items={[{ label: '来源订单', value: <SourceLink source={{ kind: 'orderLine', orderId: stock.orderId, lineId: stock.lineId }} /> }, { label: '入库日期 / 库龄', value: `${stockReceiptDay(state,stock)} · ${ui`${age} 天`}` }, { label: '正式退货单', value: returnCode(state, stock) || uiText('不可用') }, { label: '来源案件', value: sourceClaim?.code || uiText('不可用') }, { label: '来源CI', value: state.invoices.find(invoice => invoice.id === stock.invoiceId)?.code || uiText('来源发票不可用') }, { label: '来源出运', value: f.shipments.find(shipment => shipment.id === record?.source.shipmentId)?.code || uiText('来源出运不可用') }, { label: '批号', value: stock.batchNumber }, { label: '累计入库', value: qtyWithUnit(stock.quantity) }, { label: '在库数量', value: qtyWithUnit(stock.onHand ?? 0) }, { label: '隔离数量', value: qtyWithUnit(stock.locked ?? 0) }, { label: '可用数量', value: qtyWithUnit(stock.available) }, { label: '仓库', value: warehouse ? `${warehouse.code} · ${detailWhName(warehouse)}` : uiText('仓库不可用') }, { label: '位置', value: maskLoc(stock.location, warehouse) }, { label: '货权', value: stock.owner }, { label: '货权确认日期', value: stock.ownershipDate }, { label: '货权依据', value: maskText(stock.ownershipEvidence) }, { label: '计量单位', value: unitLabel || '—' }]} />
      : <Facts items={[
        { label: '来源订单条目', value: <SourceLink source={{ kind: 'orderLine', orderId: stock.orderId, lineId: stock.lineId }} /> },
        other ? { label: '来源', value: maskText(stock.otherReceipt?.source) || uiText('其他入库') } : { label: '来源采购', value: purchase ? (onPurchase ? <TextLink onClick={() => onPurchase(purchase.id)}>{purchase.code} · {canReadSuppliers ? purchase.supplier : uiText('已隐藏')}</TextLink> : <span>{purchase.code} · {canReadSuppliers ? purchase.supplier : uiText('已隐藏')}</span>) : uiText('来源采购不可用') },
        { label: '入库日期 / 库龄', value: `${stockReceiptDay(state,stock)} · ${ui`${age} 天`}` },
        ...(stock.dyeLot || stock.shade ? [{ label: '缸号 / 色号', value: [stock.dyeLot, stock.shade].filter(Boolean).join(' · ') }] : []),
        { label: '累计入库', value: qtyWithUnit(stock.quantity) },
        { label: '当前可用', value: reserved > 0 ? ui`在库 ${stock.available} ${unitLabel}（已预留 ${reserved} · 可分配 ${free}）`.replace(/\s{2,}/g, ' ').replace(' （', '（') : qtyWithUnit(stock.available) },
        ...(stockSampleLoanQuantity(stock)>0?[{label:'借样在外',value:qtyWithUnit(stockSampleLoanQuantity(stock))}]:[]),
        ...(transfers.length ? [{ label: '调拨在途', value: qtyWithUnit(stockInTransit(state, stock.id)) }] : []),
        ...(cost ? [(() => { const valMinor = exactProductMinor(stockLoanAdjustedValuationQuantity(stock), cost.unitCost); const valText = valMinor === null ? '—' : `${valMinor / 100} ${cost.currency}`; return { label: '库存金额', value: interfaceLocale() === 'en-US' ? `${valText} (${cost.unitCost}${unitLabel ? ` / ${unitLabel}` : ''})` : `${valText}（${cost.unitCost}${unitLabel ? ` / ${unitLabel}` : ''}）` }; })()] : []),
        ...(cost && (stock.locked || 0) > 0 ? [(() => { const lockMinor = exactProductMinor(stock.locked ?? 0, cost.unitCost); return { label: '隔离货值', value: lockMinor === null ? '—' : `${lockMinor / 100} ${cost.currency}` }; })()] : []),
        ...((stock.locked || 0) > 0 ? [{ label: '隔离待处置', value: qtyWithUnit(stock.locked ?? 0) }] : []),
        ...(disposedQuantity > 0 ? [{ label: '退供 / 报废', value: qtyWithUnit(disposedQuantity) }] : []),
        { label: '已出库（净）', value: out > 0 ? qtyWithUnit(out) : uiText('无') },
        { label: '仓库 / 位置', value: isWhHosted(warehouse) && !canReadSuppliers ? uiText('已隐藏') : `${warehouse ? `${detailWhName(warehouse)} · ` : ''}${maskLoc(stock.location, warehouse) || uiText('位置未记录')}` },
        { label: '货权', value: stock.owner },
      ]} />}
    {receipt?.evidence && !returned && <p className="mist-sub">{uiText("入库依据：")}{maskText(receipt.evidence)}</p>}
    {other && stock.otherReceipt?.evidence && <p className="mist-sub">{uiText("入库依据：")}{maskText(stock.otherReceipt.evidence)}</p>}
    <PositionSummary row={stock} formatLocation={loc => { const posWhId = warehouseIdOfStockPosition(f.warehouses || [], stock, loc); const posWh = posWhId ? f.warehouses.find(w => w.id === posWhId) : undefined; return maskLoc(loc, posWh); }} />
    {transfers.length > 0 && <DetailBlock title={uiText('调拨在途')}>
      <DataTable ariaLabel={uiText('调拨在途')} rows={transfers} rowKey={t => t.id} columns={[
        { key: 'code', header: '调拨单', render: t => <Mono>{t.code}</Mono> },
        { key: 'to', header: '调入', render: t => { const toWh = f.warehouses.find(w => w.id === t.toWarehouseId); return <span>{isWhHosted(toWh) && !canReadSuppliers ? uiText('已隐藏') : `${toWh ? detailWhName(toWh) : ''} · ${maskLoc(t.toLocation, toWh)}`}</span>; } },
        { key: 'qty', header: '数量', align: 'right', render: t => qtyWithUnit(t.quantity) },
        { key: 'act', header: '', align: 'right', render: t => can ? <Button size="sm" disabled={locked} onClick={() => onTransferReceive(t.id)}>{uiText('到仓')}</Button> : '—' },
      ]} />
    </DetailBlock>}
    {reservations.length > 0 && <DetailBlock title={uiText(reservations.some(isSampleLoanHold)?'预留与借样':'预留')}>
      <DataTable ariaLabel={uiText('预留')} rows={reservations} rowKey={r => r.id} columns={[
        { key: 'line', header: '订单条目', render: r => (r as { scopeMasked?: boolean }).scopeMasked || !r.orderId ? <span className="mist-muted">{uiText('其他团队预留')}</span> : <SourceLink source={{ kind: 'orderLine', orderId: r.orderId, lineId: r.lineId }} /> },
        { key: 'purpose', header: '用途', hideOnMobile: true, render: r => <span>{maskText(r.purpose)}</span> },
        { key: 'qty', header: '占用', align: 'right', render: r => qtyWithUnit(reservationOpen(r)) },
        { key: 'act', header: '', align: 'right', render: r => (r as { scopeMasked?: boolean }).scopeMasked ? <span className="mist-muted">—</span> : isSampleLoanHold(r)?<span className="mist-muted">{uiText('按原借出归还')}</span>:r.shipmentId?<span className="mist-muted">{uiText('随原出运释放')}</span>:canReserve ? <Button size="sm" disabled={locked} onClick={() => onReleaseReservation(r.id)}>{uiText('释放')}</Button> : '—' },
      ]} />
    </DetailBlock>}
    {!!stock.rolls?.length && <DetailBlock title={ui`码单 · ${stock.rolls.length} 卷`}>
      <DataTable ariaLabel={uiText('码单')} rows={stock.rolls} rowKey={r => r.roll} columns={[
        { key: 'roll', header: '卷号', render: r => <Mono>{r.roll}</Mono> },
        { key: 'qty', header: '数量', align: 'right', render: r => qtyWithUnit(r.quantity) },
        { key: 'kg', header: '公斤', align: 'right', render: r => r.weightKg ?? '—' },
      ]} />
    </DetailBlock>}
    {movements.some(m=>m.quarantinedQuantity) && <DetailBlock title={uiText('退料复检')}>
      {movements.filter(m=>m.quarantinedQuantity).map(m=>{const task=state.fulfillment.qcTasks.find(t=>t.id===m.quarantineTaskId), report=task&&state.fulfillment.qcReports.find(r=>r.id===task.reportIds.at(-1));return <div className="mist-col" key={m.id}>
        <div className="mist-row"><span>{qtyWithUnit(m.quarantinedQuantity ?? 0)} · {maskLoc(m.location, m.location === stock.location ? warehouse : undefined)}</span><Pill tone={m.quarantineDisposition?'ok':report?.result==='reject'?'bad':'warn'}>{uiText(m.quarantineDisposition?({release:'已恢复可用',supplierReturn:'已退供应商',scrap:'已报废'} as const)[m.quarantineDisposition.decision]:report?.result==='pass'?'复检通过':report?.result==='reject'?'复检未通过':report?.result==='conditional'?'复检有保留':m.quarantineTaskId?'待复检':'待送检')}</Pill></div>
        <div className="mist-row">{can&&!m.quarantineTaskId&&!m.quarantineDisposition&&<Button disabled={locked} onClick={()=>onInspect(m.id)}>{uiText('送复检')}</Button>}{m.quarantineTaskId&&canQc&&<Button variant="quiet" onClick={()=>onQc(m.quarantineTaskId!)}>{uiText('查看复检')}</Button>}{can&&!m.quarantineDisposition&&report?.result==='pass'&&<Button disabled={locked} onClick={()=>onRelease(m.id)}>{uiText('恢复可用')}</Button>}{can&&!m.quarantineDisposition&&report?.result==='reject'&&<><Button disabled={locked} onClick={()=>onDispose(m.id,'supplierReturn')}>{uiText('退供应商')}</Button><Button variant="danger" disabled={locked} onClick={()=>onDispose(m.id,'scrap')}>{uiText('报废')}</Button></>}</div>
        {m.quarantineDisposition&&<div>{maskText(m.quarantineDisposition.evidence)}{m.quarantineDisposition.decision!=='release'&&canFinance&&(m.quarantineDisposition.financeReviews?.some(r=>!r.reversed)?` · ${uiText('财务已核对')}`:` · ${uiText('采购结算待核对')}`)}</div>}
        {m.quarantineDisposition&&m.quarantineDisposition.decision!=='release'&&(()=>{const d=m.quarantineDisposition!,decided=d.recoveryDecision||d.noRecoveryDecision,reviewed=d.financeReviews?.some(r=>!r.reversed);return <div className="mist-row">{decided?<><span>{d.recoveryDecision?`${uiText('追偿')} ${!canCost||d.recoveryDecision.amountMasked?uiText('已隐藏'):`${d.recoveryDecision.amount} ${d.recoveryDecision.currency}`} · ${d.recoveryDecision.actor} · ${maskText(d.recoveryDecision.reason)}`:`${uiText('不追偿')} · ${d.noRecoveryDecision!.actor} · ${maskText(d.noRecoveryDecision!.evidence)}`}</span>{canDecideRecovery&&!reviewed&&<Button disabled={locked} size="sm" onClick={()=>onRevokeRecovery(m.id,!!d.recoveryDecision)}>{uiText('撤回决定')}</Button>}</>:canDecideRecovery&&<Button disabled={locked} size="sm" onClick={()=>onDecideRecovery(m.id)}>{uiText('追偿决定')}</Button>}</div>;})()}
      </div>;})}
    </DetailBlock>}
    {openIssues.length > 0 && <DetailBlock title={uiText("出库去向")}>
      <DataTable ariaLabel={uiText("出库去向")} rows={openIssues} rowKey={movement => movement.id} columns={[
        { key: 'who', header: '接收方', preserveCell: true, render: movement => maskText(movement.person) },
        { key: 'where', header: '交接地点', hideOnMobile: true, preserveCell: true, render: movement => maskLoc(movement.location, movement.location === stock.location ? warehouse : undefined) },
        { key: 'when', header: '出库日', hideOnMobile: true, render: movement => shortWhen(movement.at) },
        { key: 'left', header: '出库净量', align: 'right', render: movement => qtyWithUnit(stockIssueRemaining(state, movement.id)) },
        { key: 'shipment', header: '出运', render: movement => { const ship=f.shipments.find(s=>s.id===movement.shipmentLink?.shipmentId); const shipWritable=!isShipmentWritable||isShipmentWritable(ship); const branch=state.productions.find(p=>p.sourcePurchaseId===stock.purchaseId&&p.orderId===stock.orderId&&p.lineId===stock.lineId); const canLink=!!branch&&f.shipments.some(s=>s.state!=='cancelled'&&(!movement.shipmentCorrectionHold||s.state==='departed')&&(!isShipmentWritable||isShipmentWritable(s))&&s.lines.some(l=>l.orderId===stock.orderId&&l.lineId===stock.lineId&&l.productionId===branch.id)); return movement.shipmentLink ? <span>{ship?.code||uiText('已关联出运')}{can&&ship&&shipWritable&&ship.state==='departed'&&<Button size="sm" disabled={locked} onClick={()=>onCorrectShipment(movement.id)}>{uiText('更正')}</Button>}{can&&ship&&shipWritable&&ship.state!=='departed'&&ship.state!=='cancelled'&&<Button size="sm" disabled={locked} onClick={()=>onUnlinkShipment(movement.id)}>{uiText('解除')}</Button>}</span> : !movement.materialDelivery&&!returned&&can&&canLink ? <span>{movement.shipmentCorrectionHold&&uiText('待核对 · ')}<Button size="sm" disabled={locked} onClick={()=>onLinkShipment(movement.id)}>{uiText('关联出运')}</Button></span> : movement.shipmentCorrectionHold?uiText('待核对'):'—'; } },
      ]} />
    </DetailBlock>}
    {movements.some(m=>m.shipmentLinkHistory?.length) && <DetailBlock title={uiText('出运关联更正记录')}><Timeline events={movements.flatMap(m=>(m.shipmentLinkHistory||[]).map(h=>({who:h.unlinkedBy,when:businessWhen(h.unlinkedAt),text:`原关联 ${f.shipments.find(s=>s.id===h.shipmentId)?.code||'出运不可见'} · ${maskText(h.unlinkReason)} · 原依据：${maskText(h.evidence)}${h.correctionEvidence?` · 更正依据：${maskText(h.correctionEvidence)}`:''}${h.correctedShipmentId?` · 更正为 ${f.shipments.find(s=>s.id===h.correctedShipmentId)?.code||'出运不可见'}`:''}`})))} /></DetailBlock>}
    {record && <DetailBlock title={uiText("收货与处置凭据")}><RecordFiles ids={[...record.fileIds, ...(record.disposal?.fileIds || [])]} /></DetailBlock>}
    {returned && <div className="mist-row mist-module-actions">{sourceClaim && canClaims && <Button onClick={() => onClaim(sourceClaim.id)}>{uiText("查看案件")}</Button>}{disposition?.creditNoteId && sourceClaim && canClaims && <Button onClick={() => onClaim(sourceClaim.id, 'credit:' + disposition.creditNoteId)}>{uiText("查看来源CN")}</Button>}</div>}
    <DetailBlock title={uiText("出入库流水")}>
      {movements.length ? <Timeline events={movements.slice().reverse().map(movement => {
        const isEn = interfaceLocale() === 'en-US';
        const actionLabel = uiText(movement.kind === 'reject' && movement.quarantineReturnId ? '退供应商' : (Object.hasOwn(MOVE_LABEL, movement.kind) ? MOVE_LABEL[movement.kind] : movement.kind));
        const signedQty = `${movement.kind === 'adjust' && movement.quantity > 0 ? '+' : ''}${movement.quantity}`;
        const qtyText = isEn ? qtyWithUnit(signedQty) : `${signedQty}${stock.unit}`;
        const quarantinedText = movement.quarantinedQuantity
          ? ` · ${isEn ? `${uiText('隔离')} ${qtyWithUnit(movement.quarantinedQuantity)}` : `隔离 ${movement.quarantinedQuantity}${stock.unit}`}`
          : '';
        const balanceText = movement.onHandBefore === undefined
          ? ''
          : ` · ${ui`现存 ${movement.onHandBefore}→${movement.onHandAfter} / 隔离 ${movement.lockedBefore}→${movement.lockedAfter}`}`;
        const moveLoc = maskLoc(movement.location, movement.location === stock.location ? warehouse : undefined);
        const moveNote = maskText(movement.note);
        return { who: movement.actor, when: businessWhen(movement.at), text: `${actionLabel} ${qtyText} · ${moveLoc} · ${moveNote}${quarantinedText}${balanceText}` };
      })} /> : <span className="mist-note">{uiText("还没有流水")}</span>}
    </DetailBlock>
  </DetailBody>;
}
const returnCode = (state: MistState, stock: FulfillmentStock) => state.fulfillment.returnReceipts.find(rt => rt.id === stock.returnReceiptId)?.code;
