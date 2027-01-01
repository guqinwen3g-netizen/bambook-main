/**
 * P1-5 stock operations (backlog sup20 count, sup21 transfer, sup23 reservation, sup24 departure issue, sup25 other receipts).
 * All quantities stay on the existing lot fields: `available` (by position), `locked` (held), `onHand` when tracked.
 * Every change writes one stock movement; nothing is edited in place without a record.
 */
import { assertStockMovementCapacity, MAX_STOCK_MOVEMENTS, MistCommandError } from './mistWorkspacePure';
export { assertStockMovementCapacity, MAX_STOCK_MOVEMENTS };
import { assertMistOrderOpen } from './mistOrderGovernance';
import { assertOrderLineOpen } from './mistOrderClosure';
import type { MistContext, MistState, MistCommandResult } from './mistWorkspace';
import { resolveEffectiveReviewers, reviewDecision, type MistReviewTask } from './mistReview';
import { notifyMist } from './mistNotifications';
import { addAtPosition, consumeReservations, freeQuantity, fulfillmentPositions, removeAtPosition, reservationOpen, stockIssueRemaining, OTHER_RECEIPT_REASONS, type FulfillmentShipment, type FulfillmentStock, type OtherReceiptReason, type ShipmentLine, type StockRoll } from './mistFulfillment';
import {isSampleLoanHold,ordinarySampleLoanReserved,stockSampleLoanQuantity} from './mistStockSampleLoan';
import {unresolvedCommercialLoanSource,commercialSampleDepartureBlocker} from './mistCommercialSampleLoan';
import { mistBusinessDate, nextMonthCode } from './mistBusinessClock';
import { fabricStageBalance } from './mistFabricStage';
import { relationHoldReason, supplierRelationArchivedReason } from './mistRelationHold';
import { supplierUnavailableReason } from './mistSupplierStatus';

export type StockCountLine = { stockId: string; location: string; counted: number };
export type StockCount = { id: string; code: string; warehouseId?: string; lines: Array<StockCountLine & { book: number; difference: number }>; note: string; state: 'pending' | 'approved' | 'rejected'; requesterId: string; requester: string; at: string; reviewerIds: string[]; decision?: { actorId: string; actor: string; at: string; decision: 'approved' | 'rejected'; note: string } };
export type StockTransfer = { id: string; code: string; stockId: string; fromWarehouseId?: string; fromLocation: string; toWarehouseId: string; toLocation: string; quantity: number; carrier: string; note: string; state: 'inTransit' | 'received'; sentAt: string; sentBy: string; receivedAt?: string; receivedBy?: string };
export type StockOperationCommand =
  | { type: 'fulfillment.stock.receiveOther'; payload: { orderId: string; lineId: string; reason: OtherReceiptReason; source: string; name: string; unit: string; quantity: number; warehouseId?: string; location: string; evidence: string; unitCost?: number; currency?: string; dyeLot?: string; shade?: string; rolls?: StockRoll[] } }
  | { type: 'fulfillment.stock.reserve'; payload: { stockId: string; orderId: string; lineId: string; quantity: number; purpose: string } }
  | { type: 'fulfillment.stock.release'; payload: { stockId: string; reservationId: string; reason: string } }
  | { type: 'fulfillment.stock.transfer'; payload: { stockId: string; quantity: number; sourceLocation?: string; toWarehouseId: string; toLocation: string; carrier: string; note: string } }
  | { type: 'fulfillment.stock.transfer.receive'; payload: { id: string; note: string } }
  | { type: 'fulfillment.stock.count'; payload: { warehouseId?: string; lines: StockCountLine[]; note: string } }
  | { type: 'fulfillment.stock.count.decide'; payload: { id: string; decision: 'approved' | 'rejected'; note: string } };
export const STOCK_OPERATION_COMMANDS = ['fulfillment.stock.receiveOther', 'fulfillment.stock.reserve', 'fulfillment.stock.release', 'fulfillment.stock.transfer', 'fulfillment.stock.transfer.receive', 'fulfillment.stock.count', 'fulfillment.stock.count.decide'] as const;
/** Reservations are a business decision on an order line; count approval goes to the order reviewers like other business approvals. */
export const stockOperationPermission = (command: StockOperationCommand) => command.type === 'fulfillment.stock.count.decide' || command.type === 'fulfillment.stock.reserve' || command.type === 'fulfillment.stock.release' ? 'orders:write' : 'inventory:write';

const fail = (message: string, code = 'VALIDATION'): never => { throw new MistCommandError(code, message); };
const text = (v: unknown, label: string, max = 2000) => typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : fail(`${label}未填写或格式无效`);
const EXACT_DEC4_RE = /^\d+(?:\.\d{1,4})?$/;
const qty = (v: unknown, label: string, zero = false) => typeof v === 'number' && Number.isFinite(v) && (zero ? v >= 0 : v > 0) && v <= 1e9 && EXACT_DEC4_RE.test(String(v)) ? v : fail(`${label}须为${zero ? '非负' : '正'}数，最多四位小数`);
const signedDecimalToScale4 = (value: number): bigint => {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail('数量格式无效');
  const scaled = decimalToScale4(Math.abs(value));
  if (scaled === null) fail('数量格式无效');
  return value < 0 ? -scaled! : scaled!;
};
const sumScale4Big = (values: number[]): bigint => values.reduce((a, b) => a + signedDecimalToScale4(b), BigInt(0));
const sum = (values: number[]) => Number(sumScale4Big(values)) / 10000;
const code = (prefix: string, rows: { code: string }[], ctx: MistContext) => nextMonthCode(prefix, rows.map(r => r.code), ctx.now, 3);
type Ops = { stockCounts: StockCount[]; stockTransfers: StockTransfer[] };
const readStockCounts = (root: MistState): StockCount[] => Array.isArray(root.fulfillment.stockCounts) ? root.fulfillment.stockCounts : [];
const readStockTransfers = (root: MistState): StockTransfer[] => Array.isArray(root.fulfillment.stockTransfers) ? root.fulfillment.stockTransfers : [];
const stockOps = (root: MistState): Ops => { const f = root.fulfillment; f.stockCounts ||= []; f.stockTransfers ||= []; return f as Ops; };
const stockOf = (root: MistState, id: unknown) => root.fulfillment.stock.find(s => s.id === id) || fail('库存批次不存在', 'NOT_FOUND');
const warehouseOf = (root: MistState, id: unknown) => { const w = root.fulfillment.warehouses.find(row => row.id === id); if (!w || !w.active) fail('请选择启用中的仓库'); return w!; };
function warehousePrefix(root: MistState, warehouseId: string): string {
  const wh = (root.fulfillment.warehouses || []).find(w => w.id === warehouseId);
  return `${wh?.name || warehouseId} · `;
}
export function stripWarehousePrefix(root: MistState, location: string): { warehouseId?: string; bare: string } {
  const candidates = [...(root.fulfillment.warehouses || [])].flatMap(w => [
    ...(w.name ? [{ id: w.id, prefix: `${w.name} · ` }] : []),
    { id: w.id, prefix: `${w.id} · ` },
  ]).sort((a, b) => b.prefix.length - a.prefix.length);
  const matched = candidates.find(entry => location.startsWith(entry.prefix));
  if (!matched) return { bare: location };
  const tiedIds = new Set(candidates.filter(entry => entry.prefix === matched.prefix).map(entry => entry.id));
  if (tiedIds.size > 1) fail('仓库名称存在重名冲突，无法确定库位所属仓库', 'CONFLICT');
  return { warehouseId: matched.id, bare: location.slice(matched.prefix.length) };
}
/** Resolve which warehouse holds a specific lot position (cross-warehouse split positions are prefixed with `<warehouseName> · `). */
export function positionWarehouseId(root: MistState, stock: FulfillmentStock, location: string): string | undefined {
  return stripWarehousePrefix(root, location).warehouseId ?? stock.warehouseId;
}
/** Restore a reversed shipment issue back to its exact origin warehouse without cross-warehouse drift. */
function restoreLocationForWarehouse(root: MistState, stock: FulfillmentStock, sourceLocation: string, recordedWarehouseId?: string): { location: string; warehouseId?: string } {
  const parsed = stripWarehousePrefix(root, sourceLocation);
  const originWarehouseId = recordedWarehouseId ?? parsed.warehouseId ?? stock.warehouseId;
  if (!originWarehouseId) return { location: sourceLocation };
  const bare = parsed.warehouseId === originWarehouseId ? parsed.bare : sourceLocation;
  if (originWarehouseId === stock.warehouseId) return { location: bare, warehouseId: originWarehouseId };
  return { location: warehousePrefix(root, originWarehouseId) + bare, warehouseId: originWarehouseId };
}
function roundHalfUpDiv(num: bigint, den: bigint): bigint {
  return (num * BigInt(2) + den) / (den * BigInt(2));
}
function decimalToScale4(value: number): bigint | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  const match = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(String(value));
  if (!match) return null;
  const intPart = match[1], fracPart = match[2] ?? '', exp = match[3] ? Number(match[3]) : 0;
  if (!Number.isSafeInteger(exp)) return null;
  const digits = (intPart + fracPart).replace(/^0+/, '') || '0';
  if (digits === '0') return BigInt(0);
  const shift = exp - fracPart.length + 4;
  if (shift >= 0) {
    if (shift > 100) return null;
    return BigInt(digits) * BigInt('1' + '0'.repeat(shift));
  }
  const k = -shift;
  if (k > digits.length + 1) return BigInt(0);
  return roundHalfUpDiv(BigInt(digits), BigInt('1' + '0'.repeat(k)));
}
const event = (root: MistState, ctx: MistContext, id: string, message: string) => root.events.unshift({ id: ctx.id(), entityType: 'inventory', entityId: id, actor: ctx.actorName, at: ctx.now, text: message, fileIds: [] });
const ordinary = (stock: FulfillmentStock) => { if (stock.sourceKind === 'claimReturn') fail('退回隔离库存仅可按案件实际处置'); };
export const MAX_STOCK_COUNTS = 5000;
export const MAX_STOCK_TRANSFERS = 5000;
/** Count reviewers: the company's order reviewers for the lot's business line, excluding the counter. */
const countReviewers = (root: MistState, ctx: Pick<MistContext, 'authority' | 'actorId'>, stockIds: string[]) => {
  const actorId = ctx.actorId?.trim() || '';
  const domains = new Set(stockIds.map(id => root.orders.find(o => o.id === root.fulfillment.stock.find(s => s.id === id)?.orderId)?.type).filter(Boolean) as Array<'fabric' | 'garment'>);
  return [...new Set([...domains].flatMap(d => ctx.authority?.orderReviewerIds?.[d] || []))].filter(id => id && id !== actorId);
};

export function assertSupplierWarehouseAvailable(
  root: MistState,
  warehouse: { name: string; custodian?: string; supplierId?: string },
  now: string,
  missingMessage: string,
): void {
  if (warehouse.custodian !== 'supplier' && !warehouse.supplierId) return;
  const trimmedWhName = (warehouse.name || '').trim().toLowerCase();
  const matchedSupplier = warehouse.supplierId
    ? (root.market?.suppliers || []).find(s => s.id === warehouse.supplierId)
    : (root.market?.suppliers || []).find(s => (s.name || '').trim().toLowerCase() === trimmedWhName);
  const matchedRelation = !warehouse.supplierId && !matchedSupplier && trimmedWhName
    ? (root.market?.relations || []).find(r => (r.supplierId || r.category === 'Supplier') && ((r.name || '').trim().toLowerCase() === trimmedWhName || (r.aliases || []).some(a => (a || '').trim().toLowerCase() === trimmedWhName)))
    : undefined;
  const supplierId = warehouse.supplierId || matchedSupplier?.id || matchedRelation?.supplierId || '';
  if (warehouse.supplierId && !matchedSupplier) fail(missingMessage, 'PRECONDITION');
  if (matchedSupplier) {
    const unavailable = supplierUnavailableReason(matchedSupplier, mistBusinessDate(now));
    if (unavailable) fail(unavailable, 'PRECONDITION');
  }
  if (supplierId) {
    const archived = supplierRelationArchivedReason(root, supplierId);
    if (archived) fail(archived, 'PRECONDITION');
    const held = relationHoldReason(root, { supplierId });
    if (held) fail(held, 'PRECONDITION');
  } else if (matchedRelation) {
    if (matchedRelation.status === 'archived') fail('该供应商关系已归档，请先恢复后再操作', 'PRECONDITION');
    if (matchedRelation.hold) fail(`该供应商往来已冻结（${matchedRelation.hold.reason || '暂停新业务'}）`, 'PRECONDITION');
  }
}

export function applyStockOperation(root: MistState, command: StockOperationCommand, ctx: MistContext): MistCommandResult {
  if (!command || typeof command.type !== 'string' || !command.payload || typeof command.payload !== 'object' || Array.isArray(command.payload)) fail('请求参数格式无效');
  const actorId = ctx.actorId?.trim() || '';
  if (!actorId) fail('需要真实账号', 'FORBIDDEN');
  const f = root.fulfillment, p = command.payload as any;
  switch (command.type) {
    case 'fulfillment.stock.receiveOther': {
      const order = root.orders.find(o => o.id === p.orderId), line = root.orderLines.find(l => l.id === p.lineId && l.orderId === p.orderId);
      if (!order || !line) return fail('请选择准确的订单条目');
      assertMistOrderOpen(root, order.id);
      assertOrderLineOpen(line);
      if (typeof p.reason !== 'string' || !Object.prototype.hasOwnProperty.call(OTHER_RECEIPT_REASONS, p.reason)) fail('请选择入库来源类型');
      const quantity = qty(p.quantity, '入库数量'), unit = text(p.unit, '单位', 20), location = text(p.location, '库位', 200);
      if (stripWarehousePrefix(root, location).warehouseId !== undefined) fail('库位不能包含仓库名称或编号前缀，请使用仓库字段选择归属仓');
      const warehouse = p.warehouseId === undefined ? undefined : warehouseOf(root, p.warehouseId);
      if (warehouse) assertSupplierWarehouseAvailable(root, warehouse, ctx.now, '入库外协仓库关联供应商不存在');
      const warehouseId = warehouse?.id;
      let unitCost: number | undefined, currency: string | undefined;
      if (p.unitCost !== undefined) { unitCost = qty(p.unitCost, '单位成本', true); currency = text(p.currency, '成本币种', 3).toUpperCase(); if (!/^[A-Z]{3}$/.test(currency)) fail('成本币种须为三位字母'); }
      const rolls = p.rolls === undefined ? undefined : (Array.isArray(p.rolls) && p.rolls.length && p.rolls.length <= 1000 ? (p.rolls as any[]).map((r, i) => ({ roll: text(r?.roll, `第 ${i + 1} 卷卷号`, 60), quantity: qty(r?.quantity, `第 ${i + 1} 卷数量`), ...(r?.weightKg !== undefined && r.weightKg !== null && r.weightKg !== '' ? { weightKg: qty(r.weightKg, `第 ${i + 1} 卷重量`) } : {}) })) : fail('码单格式无效'));
      if (rolls && new Set(rolls.map(r => r.roll)).size !== rolls.length) fail('码单卷号不能重复');
      if (rolls && sumScale4Big(rolls.map(r => r.quantity)) !== signedDecimalToScale4(quantity)) fail('码单合计与入库数量不一致');
      if (f.stock.length >= 20000) fail('库存批次台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
      if (f.stockMovements.length >= MAX_STOCK_MOVEMENTS) fail(`库存流水数量已达上限（${MAX_STOCK_MOVEMENTS} 条），请联系管理员归档后再建`, 'PRECONDITION');
      const id = ctx.id();
      f.stock.push({ id, sourceKind: 'other', otherReceipt: { reason: p.reason, source: text(p.source, '来源单位 / 单号', 200), evidence: text(p.evidence, '入库依据'), ...(unitCost !== undefined ? { unitCost, currency } : {}) },
        orderId: order.id, lineId: line.id, name: text(p.name, '物料名称', 200), unit, quantity, available: quantity, ...(warehouseId ? { warehouseId } : {}), ...(p.dyeLot ? { dyeLot: text(p.dyeLot, '缸号', 60) } : {}), ...(p.shade ? { shade: text(p.shade, '色号', 60) } : {}), ...(rolls ? { rolls } : {}),
        location, positions: [{ location, available: quantity }], owner: p.reason === 'customer' ? '客户' : '公司', ...(p.reason === 'customer' ? { ownership: 'Transferred' as const, ownerCustomerId: order.customerId } : {}), createdAt: ctx.now });
      f.stockMovements.push({ id: ctx.id(), stockId: id, kind: 'receive', quantity, location, person: text(p.source, '来源单位 / 单号', 200), note: text(p.evidence, '入库依据'), at: ctx.now, actor: ctx.actorName, ...(warehouseId ? { warehouseId } : {}) });
      event(root, ctx, id, `${OTHER_RECEIPT_REASONS[p.reason as OtherReceiptReason]}入库 ${quantity} ${unit}`);
      return { id };
    }
    case 'fulfillment.stock.reserve': {
      if (Object.prototype.hasOwnProperty.call(p, 'shipmentId')) fail('出运预留须从原出运请求办理');
      if(['sampleLoan','sampleLoanAllocations'].some(key=>Object.prototype.hasOwnProperty.call(p,key)))fail('商业借样占用须从原样品借出办理');
      const stock = stockOf(root, p.stockId); ordinary(stock); const unresolved=unresolvedCommercialLoanSource(root,stock);if(unresolved)fail(unresolved);
      const order = root.orders.find(o => o.id === p.orderId), line = root.orderLines.find(l => l.id === p.lineId && l.orderId === p.orderId);
      if (!order || !line) return fail('请选择准确的订单条目');
      assertMistOrderOpen(root, order.id);
      assertOrderLineOpen(line);
      if ((stock.ownership === 'Transferred' || stock.ownerCustomerId) && stock.ownerCustomerId !== order.customerId) {
        fail('客户所有权库存只能预留给对应客户的订单', 'PRECONDITION');
      }
      if (stock.unit !== line.unit) {
        fail(`库存单位（${stock.unit}）与订单条目单位（${line.unit}）不一致`);
      }
      const quantity = qty(p.quantity, '预留数量');
      if (quantity > freeQuantity(stock)) fail(`可预留数量不足（可用 ${freeQuantity(stock)} ${stock.unit}）`);
      if ((stock.reservations?.length ?? 0) >= 500) fail('单批库存预留记录已达上限（最多 500 条），请联系管理员处理', 'LIMIT_EXCEEDED');
      if (f.stockMovements.length >= MAX_STOCK_MOVEMENTS) fail(`库存流水数量已达上限（${MAX_STOCK_MOVEMENTS} 条），请联系管理员归档后再建`, 'PRECONDITION');
      const id = ctx.id(), purpose = text(p.purpose, '预留用途', 500);
      (stock.reservations ||= []).push({ id, orderId: line.orderId, lineId: line.id, purpose, quantity, at: ctx.now, actor: ctx.actorName });
      f.stockMovements.push({ id: ctx.id(), stockId: stock.id, kind: 'reserve', quantity, location: stock.location, person: ctx.actorName, note: purpose, at: ctx.now, actor: ctx.actorName });
      event(root, ctx, stock.id, `预留 ${quantity} ${stock.unit}：${purpose}`);
      return { id };
    }
    case 'fulfillment.stock.release': {
      const stock = stockOf(root, p.stockId), r = stock.reservations?.find(x => x.id === p.reservationId && reservationOpen(x) > 0);
      if (!r) return fail('没有有效预留', 'NOT_FOUND');
      if(isSampleLoanHold(r))fail('商业借样占用只能按原借出归还释放');
      if (r.shipmentId) fail('出运预留须从原出运请求释放', 'PRECONDITION');
      const reason = text(p.reason, '释放原因', 500);
      const openQty = reservationOpen(r);
      r.releasedAt = ctx.now; r.releasedBy = ctx.actorName; r.releaseReason = reason;
      // 纠错释放白名单：即使库存流水已达上限也允许释放已有预留，避免库存永久死锁。
      f.stockMovements.push({ id: ctx.id(), stockId: stock.id, kind: 'release', quantity: openQty, location: stock.location, person: ctx.actorName, note: reason, at: ctx.now, actor: ctx.actorName });
      event(root, ctx, stock.id, `释放预留：${reason}`);
      return { id: r.id };
    }
    case 'fulfillment.stock.transfer': {
      const stock = stockOf(root, p.stockId); ordinary(stock);const unresolved=unresolvedCommercialLoanSource(root,stock);if(unresolved)fail(unresolved);
      const quantity = qty(p.quantity, '调拨数量'), to = warehouseOf(root, p.toWarehouseId);
      // CM2-10 / CN2-10：向供应商代管/外协仓调拨须先校验供应商未暂停/停用、关系未归档且未冻结；调回公司自管仓与在途点收严格豁免。
      assertSupplierWarehouseAvailable(root, to, ctx.now, '调入外协仓库关联供应商不存在');
      const toLocation = text(p.toLocation, '调入库位', 200), carrier = text(p.carrier, '承运 / 经手', 200), note = text(p.note, '调拨依据');
      if (stripWarehousePrefix(root, toLocation).warehouseId !== undefined) fail('调入库位不能包含仓库名称或编号前缀，请填写纯库位');
      const activePositions = fulfillmentPositions(stock);
      let inferredFromWarehouseId: string | undefined;
      if (p.sourceLocation !== undefined) {
        inferredFromWarehouseId = positionWarehouseId(root, stock, String(p.sourceLocation));
      } else {
        const whIds = new Set(activePositions.map(pos => positionWarehouseId(root, stock, pos.location)));
        if (whIds.size > 1) fail('库存分布在多个仓库，请指定调出库位');
        inferredFromWarehouseId = whIds.size === 1 ? [...whIds][0] : undefined;
      }
      if (inferredFromWarehouseId && to.id === inferredFromWarehouseId) fail('调入仓库与原仓库相同，请用移位');
      if (quantity > freeQuantity(stock)) fail(`可调拨数量不足（可用 ${freeQuantity(stock)} ${stock.unit}）`);
      const currentTransfers = readStockTransfers(root);
      if (currentTransfers.length >= MAX_STOCK_TRANSFERS) fail(`调拨单数量已达上限（${MAX_STOCK_TRANSFERS} 条），请联系管理员归档后再建`, 'PRECONDITION');
      if (f.stockMovements.length >= MAX_STOCK_MOVEMENTS) fail(`库存流水数量已达上限（${MAX_STOCK_MOVEMENTS} 条），请联系管理员归档后再建`, 'PRECONDITION');
      const from = removeAtPosition(stock, quantity, p.sourceLocation);
      const fromWarehouseId = inferredFromWarehouseId;
      const ops = stockOps(root);
      // In transit the goods leave the lot's positions; the open transfer carries them until received (see stockInTransit).
      const id = ctx.id();
      ops.stockTransfers.push({ id, code: code('TRF', ops.stockTransfers, ctx), stockId: stock.id, ...(fromWarehouseId ? { fromWarehouseId } : {}), fromLocation: from, toWarehouseId: to.id, toLocation, quantity, carrier, note, state: 'inTransit', sentAt: ctx.now, sentBy: ctx.actorName });
      f.stockMovements.push({ id: ctx.id(), stockId: stock.id, kind: 'transferOut', quantity, location: to.name, sourceLocation: from, person: carrier, note, at: ctx.now, actor: ctx.actorName, transferId: id });
      event(root, ctx, stock.id, `调拨出库 ${quantity} ${stock.unit} → ${to.name}（在途）`);
      return { id };
    }
    case 'fulfillment.stock.transfer.receive': {
      const currentTransfers = readStockTransfers(root), t = currentTransfers.find(x => x.id === p.id);
      if (!t || t.state !== 'inTransit') return fail('没有在途调拨', 'NOT_FOUND');
      warehouseOf(root, t.toWarehouseId);
      // 在途调拨结清白名单：即使库存流水已达上限也允许在途调拨到仓点收，避免货物永久悬空在途。
      const stock = stockOf(root, t.stockId);
      const note = text(p.note, '到仓点收依据');
      // The lot keeps one identity; when all of it sits at the destination the lot's warehouse moves too.
      // Positions name the warehouse while the lot is split across warehouses; a whole lot moves its warehouse.
      if (stock.warehouseId === t.toWarehouseId) {
        addAtPosition(stock, t.quantity, t.toLocation);
      } else {
        const prefix = warehousePrefix(root, t.toWarehouseId);
        addAtPosition(stock, t.quantity, prefix + t.toLocation);
        const positions = (stock.positions || []).filter(pos => pos.available > 0);
        const stillAway = currentTransfers.some(x => x.stockId === stock.id && x.state === 'inTransit' && x.id !== t.id);
        const hasUnreleasedReservation = (stock.reservations || []).some(r => !r.releasedAt);
        const hasPendingCount = readStockCounts(root).some(c => c.state === 'pending' && c.lines.some(l => l.stockId === stock.id));
        const hasPendingShipmentIssue = (f.shipments || []).some(s =>
          s.state !== 'departed' && s.state !== 'cancelled' && (s.warehouseIssues || []).some(issue => issue.stockId === stock.id && !issue.reversed),
        );
        const lockedQty = stock.locked === undefined ? 0 : stock.locked;
        if (!stillAway && lockedQty === 0 && !stockSampleLoanQuantity(stock) && !hasUnreleasedReservation && !hasPendingCount && !hasPendingShipmentIssue && positions.length > 0 && positions.every(pos => pos.location.startsWith(prefix))) {
          stock.warehouseId = t.toWarehouseId;
          stock.positions = positions.map(pos => ({ location: pos.location.startsWith(prefix) ? pos.location.slice(prefix.length) : pos.location, available: pos.available }));
          stock.location = stock.positions.length === 1 ? stock.positions[0].location : '多个位置';
        }
      }
      t.state = 'received'; t.receivedAt = ctx.now; t.receivedBy = ctx.actorName;
      f.stockMovements.push({ id: ctx.id(), stockId: stock.id, kind: 'transferIn', quantity: t.quantity, location: t.toLocation, person: ctx.actorName, note, at: ctx.now, actor: ctx.actorName, transferId: t.id, warehouseId: t.toWarehouseId });
      event(root, ctx, stock.id, `调拨到仓 ${t.quantity} ${stock.unit}（${t.code}）`);
      return { id: t.id };
    }
    case 'fulfillment.stock.count': {
      const assertStockCountable = (stock: FulfillmentStock) => {
        if (stock.pendingBranchQc) fail(`${stock.name} 尚待委外终期 QC 放行，不能盘点调整`, 'PRECONDITION');
        if ((stock.locked || 0) > 0) fail(`${stock.name} 存在待检或锁定库存，不能盘点调整`, 'PRECONDITION');
        if (f.qcTasks.some(t => t.kind === 'incoming' && t.incoming?.stockId === stock.id && !t.incoming.releasedAt)) {
          fail(`${stock.name} 存在未放行的来料检验任务，不能盘点调整`, 'PRECONDITION');
        }
        if (stock.receiptId && f.receipts.some(r => r.id === stock.receiptId && r.reversed)) {
          fail(`${stock.name} 来源收货已冲回，不能盘点调整`, 'PRECONDITION');
        }
      };
      if (!Array.isArray(p.lines) || !p.lines.length || p.lines.length > 500) fail('请逐批登记盘点数量，最多 500 行');
      if (p.warehouseId !== undefined) warehouseOf(root, p.warehouseId);
      const seen = new Set<string>();
      const lines = (p.lines as any[]).map(row => {
        const stock = stockOf(root, row?.stockId); ordinary(stock);const unresolved=unresolvedCommercialLoanSource(root,stock);if(unresolved)fail(unresolved);
        assertStockCountable(stock);
        const location = text(row?.location, '盘点库位', 200), key = stock.id + '\u0000' + location;
        if (p.warehouseId !== undefined && positionWarehouseId(root, stock, location) !== p.warehouseId) fail(`${stock.name} 在 ${location} 不属于所选仓库`);
        if (seen.has(key)) fail('同一批次同一库位只能登记一次'); seen.add(key);
        const book = (stock.positions ?? [{ location: stock.location, available: stock.available }]).find(pos => pos.location === location)?.available ?? 0;
        const counted = qty(row?.counted, '实盘数量', true);
        const difference = sum([counted, -book]);
        if (difference > 0) {
          const targetWhId = positionWarehouseId(root, stock, location);
          if (targetWhId) warehouseOf(root, targetWhId);
        }
        return { stockId: stock.id, location, counted, book, difference };
      });
      const currentCounts = readStockCounts(root), differs = lines.some(l => l.difference !== 0);
      if (currentCounts.length >= MAX_STOCK_COUNTS) fail(`盘点单数量已达上限（${MAX_STOCK_COUNTS} 条），请联系管理员归档后再建`, 'PRECONDITION');
      const reviewers = differs ? countReviewers(root, { authority: ctx.authority, actorId }, lines.map(l => l.stockId)) : [];
      if (differs && !reviewers.length) fail('盘点有差异，尚无除盘点人外的审批人', 'PRECONDITION');
      const countNote = text(p.note, '盘点说明');
      const ops = stockOps(root), id = ctx.id();
      ops.stockCounts.push({ id, code: code('STK', ops.stockCounts, ctx), ...(p.warehouseId ? { warehouseId: p.warehouseId } : {}), lines, note: countNote, state: differs ? 'pending' : 'approved', requesterId: actorId, requester: ctx.actorName, at: ctx.now, reviewerIds: reviewers });
      event(root, ctx, lines[0].stockId, differs ? `盘点有差异，待审批调整` : '盘点无差异');
      return { id };
    }
    case 'fulfillment.stock.count.decide': {
      const count = readStockCounts(root).find(x => x.id === p.id);
      if (!count || count.state !== 'pending') return fail('盘点单已处理或不存在', 'CONFLICT');
      const requesterId = count.requesterId?.trim() || '';
      const effective = resolveEffectiveReviewers(count.reviewerIds, countReviewers(root, { authority: ctx.authority, actorId: requesterId }, count.lines.map(l => l.stockId)), { excludedIds: [requesterId] });
      if (actorId === requesterId || !effective.reviewerIds.includes(actorId)) fail('当前账号不在本次及当前有效审批名单', 'FORBIDDEN');
      if (!['approved', 'rejected'].includes(p.decision)) fail('请选择审批结论');
      const note = text(p.note, '审批意见');
      const planned: Array<{ stock: FulfillmentStock; line: StockCount['lines'][number] }> = [];
      if (p.decision === 'approved') {
        const seenPos = new Set<string>();
        const lossByStock = new Map<string, bigint>();
        for (const line of count.lines) {
          const posKey = `${line.stockId}\u0000${line.location}`;
          if (seenPos.has(posKey)) fail('同一批次同一库位不能重复调整', 'CONFLICT');
          seenPos.add(posKey);
          if (line.difference === 0) continue;
          const stock = stockOf(root, line.stockId); ordinary(stock); const unresolved = unresolvedCommercialLoanSource(root, stock); if (unresolved) fail(unresolved);
          if (stock.pendingBranchQc) fail(`${stock.name} 尚待委外终期 QC 放行，不能审批盘点调整`, 'PRECONDITION');
          if ((stock.locked || 0) > 0) fail(`${stock.name} 存在待检或锁定库存，不能审批盘点调整`, 'PRECONDITION');
          if (f.qcTasks.some(t => t.kind === 'incoming' && t.incoming?.stockId === stock.id && !t.incoming.releasedAt)) {
            fail(`${stock.name} 存在未放行的来料检验任务，不能审批盘点调整`, 'PRECONDITION');
          }
          if (stock.receiptId && f.receipts.some(r => r.id === stock.receiptId && r.reversed)) {
            fail(`${stock.name} 来源收货已冲回，不能审批盘点调整`, 'PRECONDITION');
          }
          const posEntry = (stock.positions ?? [{ location: stock.location, available: stock.available }]).find(pos => pos.location === line.location);
          const now = posEntry === undefined ? 0 : posEntry.available;
          if (now !== line.book) fail(`${stock.name} 在 ${line.location} 的账面已变化，请重新盘点`, 'CONFLICT');
          if (line.difference > 0) {
            const targetWhId = positionWarehouseId(root, stock, line.location);
            if (targetWhId) warehouseOf(root, targetWhId);
          }
          if (line.difference < 0) {
            const diffScaled = signedDecimalToScale4(-line.difference);
            const nowScaled = signedDecimalToScale4(now);
            if (diffScaled > nowScaled) fail(`${stock.name} 在 ${line.location} 的库位可用数量不足`, 'PRECONDITION');
            const nextLoss = (lossByStock.get(stock.id) ?? BigInt(0)) + diffScaled;
            if (nextLoss > signedDecimalToScale4(freeQuantity(stock)))
              fail(stock.reservations?.some(row => row.shipmentId && reservationOpen(row) > 0) ? '盘亏涉及出运已预留货物，请先调整对应出运请求' : '盘亏涉及已预留货物，请先释放对应预留', 'PRECONDITION');
            lossByStock.set(stock.id, nextLoss);
          }
          planned.push({ stock, line });
        }
        if (f.stockMovements.length + planned.length > MAX_STOCK_MOVEMENTS) {
          fail(`库存流水数量已达上限（${MAX_STOCK_MOVEMENTS} 条），请联系管理员归档后再审批`, 'PRECONDITION');
        }
        for (const { stock, line } of planned) {
          if (line.difference > 0) addAtPosition(stock, line.difference, line.location); else removeAtPosition(stock, -line.difference, line.location);
          if (stock.onHand !== undefined) stock.onHand = sum([stock.onHand, line.difference]);
          f.stockMovements.push({ id: ctx.id(), stockId: stock.id, kind: 'adjust', quantity: line.difference, location: line.location, person: count.requester, note: `${count.code} 盘${line.difference > 0 ? '盈' : '亏'}：${count.note}`, at: ctx.now, actor: ctx.actorName, countId: count.id });
        }
      }
      if (effective.fallbackActive && !count.reviewerIds.includes(actorId)) count.reviewerIds = [...count.reviewerIds, actorId];
      count.state = p.decision;
      count.decision = { actorId, actor: ctx.actorName, at: ctx.now, decision: p.decision, note };
      event(root, ctx, count.lines[0].stockId, `${count.code} 盘点调整${p.decision === 'approved' ? '已批准' : '已退回'}`);
      notifyMist(root, ctx, { title: `${count.code} 盘点调整审批${p.decision === 'approved' ? '已批准' : '已退回'}`, detail: `${ctx.actorName}：${note}`, target: { view: 'inventory', id: count.lines[0]?.stockId || '' }, category: 'general' }, requesterId ? [requesterId] : []);
      return { id: count.id };
    }
  }
  return fail('未知库存操作');
}

export type WarehouseShipmentStockOption = { id: string; lineId: string; productionId?: string; name: string; location: string; available: number };

/** A warehouse lot is shippable only through its actual, still-effective receipt and sales source. */
function warehouseStockSource(root: MistState, stock: FulfillmentStock) {
  if (stock.sourceKind === 'claimReturn' || !stock.purchaseId || !stock.receiptId) return;
  const order = (root.orders || []).find(row => row.id === stock.orderId);
  const line = (root.orderLines || []).find(row => row.id === stock.lineId && row.orderId === stock.orderId);
  if (!order || order.governance?.contract.kind === 'internal' || !line || line.unit !== stock.unit) return;
  const purchase = (root.fulfillment?.purchases || []).find(row => row.id === stock.purchaseId && row.state === 'approved'
    && row.orderId === stock.orderId && row.lineId === stock.lineId && row.unit === stock.unit);
  if (!purchase || !(root.fulfillment?.receipts || []).some(row => row.id === stock.receiptId && row.purchaseId === purchase.id
    && row.destination === 'warehouse' && !row.reversed && row.quantity > 0)) return;
  const branch = (root.productions || []).find(row => row.sourcePurchaseId === purchase.id && row.orderId === stock.orderId
    && row.lineId === stock.lineId && !row.closed);
  if (purchase.kind !== 'material' && branch) return { productionId: branch.id };
  if (purchase.kind === 'material' && purchase.materialKind === 'fabric' && order.type === 'fabric'
    && !(root.productions || []).some(row => row.lineId === stock.lineId && !row.closed)) return { productionId: undefined };
}

/** Exclude only this shipment's unissued hold when replacing an existing allocation. */
export function warehouseShipmentAvailable(root: MistState, line: Pick<ShipmentLine, 'orderId' | 'lineId' | 'productionId'>, stockId: string, excludeShipmentId?: string): number {
  const stock = stockOf(root, stockId);
  const source = warehouseStockSource(root, stock);
  if (!source || stock.orderId !== line.orderId || stock.lineId !== line.lineId || source.productionId !== line.productionId)
    fail('库存批次与本票的订单条目或生产分支不一致', 'PRECONDITION');
  const custodyProblem = unresolvedCommercialLoanSource(root, stock);
  if (custodyProblem) fail(custodyProblem, 'PRECONDITION');
  const own = excludeShipmentId ? (stock.reservations ?? []).filter(row => row.shipmentId === excludeShipmentId) : [];
  return Math.max(0, sum([freeQuantity(stock), ...own.map(reservationOpen)]));
}

/** Only projects selectable source facts at the caller's visible order/production scope. */
export function warehouseShipmentStockOptions(root: MistState, visible: MistState): WarehouseShipmentStockOption[] {
  const lineIds = new Set((visible.orderLines || []).map(line => line.id));
  const productionIds = new Set((visible.productions || []).map(branch => branch.id));
  return (root.fulfillment?.stock || []).flatMap(stock => {
    if (!lineIds.has(stock.lineId)) return [];
    const source = warehouseStockSource(root, stock);
    if (!source || source.productionId && !productionIds.has(source.productionId) || unresolvedCommercialLoanSource(root, stock)) return [];
    const name = [stock.name, stock.batchNumber || stock.dyeLot].filter(Boolean).join(' · ');
    const location = [(root.fulfillment?.warehouses || []).find(row => row.id === stock.warehouseId)?.name, stock.location].filter(Boolean).join(' · ');
    return [{ id: stock.id, lineId: stock.lineId, ...source, name, location, available: Math.max(0, freeQuantity(stock)) }];
  });
}

function warehouseAllocations(shipment: FulfillmentShipment) {
  return shipment.lines.flatMap(line => (line.sources ?? []).flatMap(source => source.kind === 'warehouse'
    ? [{ line, stockId: source.stockId, quantity: source.quantity }] : []));
}

function shipmentStockHolds(root: MistState, shipmentId: string) {
  return root.fulfillment.stock.flatMap(stock => (stock.reservations ?? [])
    .filter(hold => hold.shipmentId === shipmentId && !hold.releasedAt)
    .map(hold => ({ stock, hold })));
}

function assertUnissuedHold(hold: ReturnType<typeof shipmentStockHolds>[number]['hold']) {
  if (hold.issued || ordinarySampleLoanReserved(hold))
    fail('本票库存在仓库已交货或已借出样品，请先核对原交接', 'PRECONDITION');
}

function recordShipmentStockHold(root: MistState, stock: FulfillmentStock, shipment: FulfillmentShipment, quantity: number, kind: 'reserve' | 'release', ctx: MistContext) {
  root.fulfillment.stockMovements.push({ id: ctx.id(), stockId: stock.id, kind, quantity,
    location: stock.location, person: ctx.actorName, note: `${shipment.code} ${kind === 'reserve' ? '出运预留' : '释放出运预留'}`, at: ctx.now, actor: ctx.actorName });
}

export function releaseWarehouseShipmentReservations(root: MistState, shipment: FulfillmentShipment, ctx: MistContext): void {
  // 纠错/释放出运预留不因流水上限卡死
  const holds = shipmentStockHolds(root, shipment.id);
  for (const { hold } of holds) assertUnissuedHold(hold);
  for (const { hold, stock } of holds) {
    hold.releasedAt = ctx.now;
    hold.releasedBy = ctx.actorName;
    hold.releaseReason = `${shipment.code} 调整或取消`;
    recordShipmentStockHold(root, stock, shipment, hold.quantity, 'release', ctx);
  }
}

export function replaceWarehouseShipmentReservations(root: MistState, shipment: FulfillmentShipment, ctx: MistContext): void {
  const allocations = warehouseAllocations(shipment);
  if (new Set(allocations.map(row => row.stockId)).size !== allocations.length) fail('同一库存批次在本票只能分配一次');
  const desired = allocations.map(({ line, stockId, quantity }) => {
    const stock = stockOf(root, stockId);
    const available = warehouseShipmentAvailable(root, line, stock.id, shipment.id);
    if (quantity > available) fail(`来源库存可预留数量不足（可用 ${available} ${stock.unit}）`, 'PRECONDITION');
    return { line, stock, quantity };
  });
  const current = shipmentStockHolds(root, shipment.id);
  if (desired.length === current.length && desired.every(row => current.some(existing => row.stock.id === existing.stock.id && row.quantity === existing.hold.quantity && row.line.orderId === existing.hold.orderId && row.line.lineId === existing.hold.lineId))) return;
  if (desired.length > 0) {
    const currentByStock = new Map<string, number>();
    for (const existing of current) {
      const prior = currentByStock.has(existing.stock.id) ? currentByStock.get(existing.stock.id)! : 0;
      currentByStock.set(existing.stock.id, sum([prior, existing.hold.quantity]));
    }
    const desiredAggByStock = new Map<string, { stock: FulfillmentStock; qty: number; count: number }>();
    for (const row of desired) {
      const agg = desiredAggByStock.get(row.stock.id);
      if (agg) {
        agg.qty = sum([agg.qty, row.quantity]);
        agg.count += 1;
      } else {
        desiredAggByStock.set(row.stock.id, { stock: row.stock, qty: row.quantity, count: 1 });
      }
    }
    const isPureShrinkOrSame = [...desiredAggByStock.entries()].every(([stockId, agg]) => {
      const prevQty = currentByStock.has(stockId) ? currentByStock.get(stockId)! : 0;
      return prevQty > 0 && agg.qty <= prevQty;
    });
    if (!isPureShrinkOrSame) {
      assertStockMovementCapacity(root, current.length + desired.length);
      for (const [stockId, agg] of desiredAggByStock) {
        const prevQty = currentByStock.has(stockId) ? currentByStock.get(stockId)! : 0;
        const stockShrinkOrSame = prevQty > 0 && agg.qty <= prevQty;
        const existingReservationCount = Array.isArray(agg.stock.reservations) ? agg.stock.reservations.length : 0;
        if (!stockShrinkOrSame && (existingReservationCount + agg.count) > 500) {
          fail('单个库存批次预留记录已达上限（最多 500 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
        }
      }
    }
  }
  releaseWarehouseShipmentReservations(root, shipment, ctx);
  for (const { line, stock, quantity } of desired) {
    (stock.reservations ??= []).push({ id: ctx.id(), shipmentId: shipment.id, orderId: line.orderId, lineId: line.lineId,
      purpose: `${shipment.code} 出运`, quantity, at: ctx.now, actor: ctx.actorName });
    recordShipmentStockHold(root, stock, shipment, quantity, 'reserve', ctx);
  }
}

function warehouseShipmentIssues(root: MistState, shipmentId: string, stockId: string) {
  return root.fulfillment.stockMovements.filter(move => move.kind === 'issue' && move.stockId === stockId && move.shipmentLink?.shipmentId === shipmentId);
}

export function warehouseShipmentIssueBlocker(root: MistState, shipment: FulfillmentShipment): string {
  for (const { line, stockId, quantity } of warehouseAllocations(shipment)) {
    const issues = warehouseShipmentIssues(root, shipment.id, stockId).filter(issue => issue.shipmentLink?.productionId === (line.productionId ?? ''));
    if (sum(issues.map(issue => stockIssueRemaining(root, issue.id))) !== quantity) return '本票仓库货物尚未按预留批次完成出库交运';
  }
  return '';
}

export function issueWarehouseShipment(root: MistState, shipment: FulfillmentShipment, stockId: string, ctx: MistContext, evidence: string): string {
  const actorId = ctx.actorId?.trim() || '';
  if (!actorId) fail('需要真实账号', 'FORBIDDEN');
  if (shipment.state === 'cancelled' || shipment.state === 'departed') fail('本票不可再办理仓库出运', 'PRECONDITION');
  const allocation = warehouseAllocations(shipment).find(row => row.stockId === stockId);
  if (!allocation) return fail('本票未分配该库存批次', 'PRECONDITION');
  const { line, quantity } = allocation;
  const stock = stockOf(root, stockId);
  const hold = stock.reservations?.find(row => row.shipmentId === shipment.id && !row.releasedAt);
  if (warehouseShipmentIssues(root, shipment.id, stockId).some(issue => stockIssueRemaining(root, issue.id) > 0))
    fail('本票该库存批次已登记出库', 'PRECONDITION');
  const available = warehouseShipmentAvailable(root, line, stockId, shipment.id);
  if (!hold || reservationOpen(hold) !== quantity || quantity > available)
    return fail('本票库存预留已变化或货物尚未归还，请核对', 'PRECONDITION');
  const basis = text(evidence, '交运依据');
  const remainingUnissuedAllocations = warehouseAllocations(shipment).filter(row => {
    const issues = warehouseShipmentIssues(root, shipment.id, row.stockId).filter(issue => issue.shipmentLink?.productionId === (row.line.productionId ?? ''));
    return sum(issues.map(issue => stockIssueRemaining(root, issue.id))) !== row.quantity;
  });
  const isTerminalWarehouseIssue = remainingUnissuedAllocations.length === 1 && remainingUnissuedAllocations[0].stockId === stockId;
  const existingIssueCount = Array.isArray(shipment.warehouseIssues) ? shipment.warehouseIssues.length : 0;
  if (!isTerminalWarehouseIssue && existingIssueCount >= 100) fail('单票出运仓库交运记录已达上限（最多 100 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
  const positions = fulfillmentPositions(stock);
  if (sum(positions.map(position => position.available)) !== stock.available) fail('位置与库存余额不一致，请先核对', 'PRECONDITION');
  let plannedMoves = 0;
  for (let rem = quantity, idx = 0; idx < positions.length && rem > 0; idx++) {
    if (positions[idx].available > 0) {
      plannedMoves += 1;
      rem = sum([rem, -Math.min(rem, positions[idx].available)]);
    }
  }
  assertStockMovementCapacity(root, plannedMoves);
  let remaining = quantity;
  for (const position of positions) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, position.available);
    const from = removeAtPosition(stock, take, position.location);
    const fromWarehouseId = positionWarehouseId(root, stock, from);
    root.fulfillment.stockMovements.push({ id: ctx.id(), stockId, kind: 'issue', quantity: take, location: shipment.code, sourceLocation: from,
      ...(fromWarehouseId ? { warehouseId: fromWarehouseId } : {}),
      person: shipment.consignee, note: basis, at: ctx.now, actor: ctx.actorName,
      shipmentLink: { shipmentId: shipment.id, productionId: line.productionId ?? '', evidence: basis, actor: ctx.actorName, at: ctx.now } });
    remaining = sum([remaining, -take]);
  }
  hold.issued = quantity;
  if (stock.onHand !== undefined) stock.onHand = sum([stock.onHand, -quantity]);
  (shipment.warehouseIssues ??= []).push({ stockId, at: ctx.now, actor: ctx.actorName, actorId, evidence: basis });
  event(root, ctx, stockId, `${shipment.code} 出库交运 ${quantity} ${stock.unit}`);
  return stockId;
}

/** Restores the physical positions when a pre-departure warehouse handover is reversed. */
export function reverseWarehouseShipmentIssue(root: MistState, shipment: FulfillmentShipment, stockId: string, ctx: MistContext, evidence: string): string {
  // 纠错/撤回仓库出库交运不因流水上限卡死
  const actorId = ctx.actorId?.trim() || '';
  if (!actorId) fail('需要真实账号', 'FORBIDDEN');
  if (shipment.state === 'cancelled' || shipment.state === 'departed') fail('已取消或已离港的本票不能撤回仓库出库', 'PRECONDITION');
  const allocation = warehouseAllocations(shipment).find(row => row.stockId === stockId);
  if (!allocation) return fail('本票未分配该库存批次', 'PRECONDITION');
  const stock = stockOf(root, stockId);
  const hold = stock.reservations?.find(row => row.shipmentId === shipment.id && !row.releasedAt);
  const summary = shipment.warehouseIssues?.find(row => row.stockId === stockId && !row.reversed);
  const issues = warehouseShipmentIssues(root, shipment.id, stockId).map(issue => ({ issue, remaining: stockIssueRemaining(root, issue.id) }))
    .filter(row => row.remaining > 0);
  const quantity = sum(issues.map(row => row.remaining));
  if (!summary || !hold || hold.issued !== allocation.quantity || quantity !== allocation.quantity
    || issues.some(row => !row.issue.sourceLocation || row.issue.shipmentLink?.productionId !== (allocation.line.productionId ?? '')))
    return fail('原库存出库未登记或交接数量已变，请核对原记录', 'PRECONDITION');
  const basis = text(evidence, '撤回出库依据');
  for (const { issue, remaining } of issues) {
    const restored = restoreLocationForWarehouse(root, stock, issue.sourceLocation!, issue.warehouseId);
    addAtPosition(stock, remaining, restored.location);
    root.fulfillment.stockMovements.push({ id: ctx.id(), stockId, kind: 'return', quantity: remaining, location: restored.location,
      ...(restored.warehouseId ? { warehouseId: restored.warehouseId } : {}),
      issueId: issue.id, person: ctx.actorName, note: basis, at: ctx.now, actor: ctx.actorName });
  }
  hold.issued = 0;
  if (stock.onHand !== undefined) stock.onHand = sum([stock.onHand, quantity]);
  summary.reversed = { at: ctx.now, actor: ctx.actorName, actorId, evidence: basis };
  event(root, ctx, stockId, `${shipment.code} 撤回出库交运 ${quantity} ${stock.unit}`);
  return stockId;
}

/**
 * Preserve inferred departure issues for old shipments. Explicit allocations use actual warehouse issues before departure.
 * Quantities already issued and linked to this shipment by hand are not issued again; reservations for other lines are respected.
 */
export function autoIssueForDeparture(root: MistState, shipment: FulfillmentShipment, ctx: MistContext): void {
  const borrowed=commercialSampleDepartureBlocker(root,shipment.id);if(borrowed)fail(borrowed,'PRECONDITION');
  const f = root.fulfillment;
  for (const line of shipment.lines) {
    if (line.sources) continue;
    const order = root.orders.find(o => o.id === line.orderId);
    if (order?.governance?.contract.kind === 'internal') continue;
    const unit = root.orderLines.find(row => row.id === line.lineId)?.unit;
    if (!line.productionId) {
      if (!order || order.type !== 'fabric' || root.productions.some(job => job.lineId === line.lineId && !job.closed)) continue;
      if (shipment.lines.filter(row => row.lineId === line.lineId && !row.productionId).length !== 1) continue;
      const directPurchases = f.purchases.filter(row => row.orderId === line.orderId && row.lineId === line.lineId && row.state === 'approved' && row.kind === 'material' && row.materialKind === 'fabric' && row.unit === unit);
      if (!directPurchases.length) continue;
      const purchaseIds = new Set(directPurchases.map(row => row.id));
      const sourceStock = f.stock.filter(s => s.purchaseId && purchaseIds.has(s.purchaseId) && s.orderId === line.orderId && s.lineId === line.lineId && s.sourceKind !== 'claimReturn' && !(s.receiptId && f.receipts.find(r => r.id === s.receiptId)?.reversed));
      if (!sourceStock.length && !f.receipts.some(r => purchaseIds.has(r.purchaseId) && !r.reversed && r.destination === 'warehouse' && r.quantity > 0)) continue;
      const stockIds = new Set(sourceStock.map(s => s.id));
      const linked = sum(f.stockMovements.filter(m => m.kind === 'issue' && stockIds.has(m.stockId) && m.shipmentLink?.shipmentId === shipment.id && !(m.shipmentLink.productionId || '')).map(m => stockIssueRemaining(root, m.id)));
      let need = sum([line.quantity, -linked]);
      const lots = sourceStock.filter(s => s.unit === unit && s.available > 0).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      for (const lot of lots) {
        let allowance = sum([freeQuantity(lot), ...(lot.reservations || []).filter(r => !r.shipmentId && !isSampleLoanHold(r) && r.orderId === line.orderId && r.lineId === line.lineId).map(reservationOpen)]);
        for (const position of (lot.positions ?? [{ location: lot.location, available: lot.available }]).filter(pos => pos.available > 0).map(pos => ({ ...pos }))) {
          if (need <= 0 || allowance <= 0) break;
          assertStockMovementCapacity(root, 1);
          const take = Math.min(need, position.available, allowance);
          consumeReservations(lot, take, line);
          const from = removeAtPosition(lot, take, position.location);
          if (lot.onHand !== undefined) lot.onHand = sum([lot.onHand, -take]);
          f.stockMovements.push({ id: ctx.id(), stockId: lot.id, kind: 'issue', quantity: take, location: shipment.code, sourceLocation: from, person: shipment.consignee, note: `${shipment.code} 离港出库`, at: ctx.now, actor: ctx.actorName, shipmentLink: { shipmentId: shipment.id, productionId: '', evidence: `${shipment.code} 离港自动出库`, actor: ctx.actorName, at: ctx.now } });
          need = sum([need, -take]); allowance = sum([allowance, -take]);
        }
      }
      if (need > 0) fail(`${shipment.code} 来源库存可出库数量不足（尚缺 ${need} ${unit || ''}）`, 'PRECONDITION');
      continue;
    }
    const branch = root.productions.find(job => job.id === line.productionId);
    const purchase = branch?.sourcePurchaseId ? f.purchases.find(row => row.id === branch.sourcePurchaseId) : undefined;
    if (!branch || !purchase || purchase.kind === 'material') continue;
    if (shipment.lines.filter(row => row.productionId === branch.id).length !== 1) continue;
    const linked = sum(f.stockMovements.filter(m => m.kind === 'issue' && m.shipmentLink?.shipmentId === shipment.id && m.shipmentLink.productionId === branch.id).map(m => stockIssueRemaining(root, m.id)));
    let need = sum([line.quantity, -linked]);
    const sourceStock=f.stock.filter(s=>s.purchaseId===purchase.id&&s.orderId===line.orderId&&s.lineId===line.lineId&&s.sourceKind!=='claimReturn'&&!(s.receiptId&&f.receipts.find(r=>r.id===s.receiptId)?.reversed));
    // Service/direct supplier handovers without a warehouse source never invent an inventory receipt.
    if(!sourceStock.length&&!f.receipts.some(r=>r.purchaseId===purchase.id&&!r.reversed&&r.destination==='warehouse'&&r.quantity>0))continue;
    const lots = sourceStock.filter(s => s.unit === unit && s.sourceKind !== 'claimReturn' && s.available > 0).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const lot of lots) {
      let allowance = sum([freeQuantity(lot), ...(lot.reservations || []).filter(r => !r.shipmentId && !isSampleLoanHold(r)&&r.orderId === line.orderId && r.lineId === line.lineId).map(reservationOpen)]);
      for (const position of (lot.positions ?? [{ location: lot.location, available: lot.available }]).filter(pos => pos.available > 0).map(pos => ({ ...pos }))) {
        if (need <= 0 || allowance <= 0) break;
        assertStockMovementCapacity(root, 1);
        const take = Math.min(need, position.available, allowance);
        consumeReservations(lot, take, line);
        const from = removeAtPosition(lot, take, position.location);
        if (lot.onHand !== undefined) lot.onHand = sum([lot.onHand, -take]);
        f.stockMovements.push({ id: ctx.id(), stockId: lot.id, kind: 'issue', quantity: take, location: shipment.code, sourceLocation: from, person: shipment.consignee, note: `${shipment.code} 离港出库`, at: ctx.now, actor: ctx.actorName, shipmentLink: { shipmentId: shipment.id, productionId: branch.id, evidence: `${shipment.code} 离港自动出库`, actor: ctx.actorName, at: ctx.now } });
        need = sum([need, -take]); allowance = sum([allowance, -take]);
      }
    }
    if(need>0)fail(`${shipment.code} 来源库存可出库数量不足（尚缺 ${need} ${unit||''}）`,'PRECONDITION');
  }
}
/** Days since receipt, for stock age; uses the Beijing business day. */
export const stockAgeDays = (stock: Pick<FulfillmentStock, 'createdAt'>, now: string) => !Number.isFinite(Date.parse(stock.createdAt)) ? 0 : Math.max(0, Math.floor((Date.parse(mistBusinessDate(now) + 'T00:00:00Z') - Date.parse(mistBusinessDate(stock.createdAt) + 'T00:00:00Z')) / 86400000));

/** Count adjustments with differences wait for an order reviewer (not the counter). */
export function getStockCountReviews(root: MistState): MistReviewTask[] {
  return (root.fulfillment?.stockCounts || []).filter(c => c.reviewerIds.length).map(c => ({
    id: `stock-count:${c.id}`, kind: 'stockCount' as const, entityId: c.id, title: `${c.code} 盘点调整`, requesterId: c.requesterId, reviewerIds: [...c.reviewerIds],
    status: c.state, submittedAt: c.at, decision: reviewDecision(c.decision?.actor, c.decision?.at, c.decision?.note), requiredPermission: 'orders:write', target: { view: 'inventory', id: c.lines[0]?.stockId || '' },
    details: [...c.lines.filter(l => l.difference !== 0).map(l => { const s = root.fulfillment.stock.find(row => row.id === l.stockId); return { label: `${s?.name || '库存'} · ${l.location}`, value: `账面 ${l.book} → 实盘 ${l.counted}（${l.difference > 0 ? '+' : ''}${l.difference} ${s?.unit || ''}）` }; }), { label: '盘点说明', value: c.note }],
  }));
}
/** Quantity of this lot on the road between warehouses. */
export const stockInTransit = (root: MistState, stockId: string) => sum((root.fulfillment?.stockTransfers || []).filter(t => t.stockId === stockId && t.state === 'inTransit').map(t => t.quantity));
/**
 * Book unit cost of a lot: the purchase contract price for bought materials or finished goods,
 * the cost entered on an other receipt, or for fabric processing returns with same-currency
 * greige inputs, the blended material + processing unit cost.
 */
export function stockUnitCost(root: MistState, stock: FulfillmentStock): { unitCost: number; currency: string } | undefined {
  if (stock.sourceKind === 'other') {
    if (stock.otherReceipt?.costMasked) return undefined;
    return stock.otherReceipt?.unitCost !== undefined && stock.otherReceipt.currency ? { unitCost: stock.otherReceipt.unitCost, currency: stock.otherReceipt.currency } : undefined;
  }
  if (stock.sourceKind === 'claimReturn') return undefined;
  const purchase = root.fulfillment.purchases.find(p => p.id === stock.purchaseId);
  if (!purchase || purchase.priceMasked || purchase.unit !== stock.unit) return undefined;
  if (purchase.kind !== 'processing') return purchase.price > 0 ? { unitCost: purchase.price, currency: purchase.currency } : undefined;
  if (purchase.domain !== 'fabric') return undefined;
  const balance = fabricStageBalance(root, purchase.id);
  if (!balance || !balance.inputs.length || !(balance.output > 0)) return undefined;
  const sources = balance.inputs.map(row => ({ row, po: root.fulfillment.purchases.find(p => p.id === row.purchaseId) }));
  if (sources.some(x => !x.po || x.po.priceMasked || x.po.currency !== purchase.currency || !(x.po.price > 0))) return undefined;
  const output4 = decimalToScale4(balance.output);
  const procPrice4 = decimalToScale4(Math.max(0, purchase.price));
  if (!output4 || output4 <= BigInt(0) || procPrice4 === null) return undefined;
  let materialTotal8 = BigInt(0);
  for (const x of sources) {
    const accepted4 = decimalToScale4(x.row.accepted);
    const poPrice4 = decimalToScale4(x.po!.price);
    if (accepted4 === null || poPrice4 === null) return undefined;
    materialTotal8 += accepted4 * poPrice4;
  }
  const unitCostMinor = roundHalfUpDiv(materialTotal8 + procPrice4 * output4, output4 * BigInt(100));
  if (unitCostMinor <= BigInt(0) || unitCostMinor > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
  const unitCost = Number(unitCostMinor) / 100;
  return { unitCost, currency: purchase.currency };
}
