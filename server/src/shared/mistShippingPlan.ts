import { isCalendarDay, nextMonthCode } from './mistBusinessClock';
import { shipmentTradeScopeConflict } from './mistDomesticTrade';
import { assertOrderLineOpen, lineShipLimit } from './mistOrderClosure';
import { MistCommandError } from './mistWorkspacePure';
import { assertMistOrderApproved, assertMistOrderOpen } from './mistOrderGovernance';
import { isSampleLoanHold, ordinarySampleLoanReserved, sampleLoanHoldOpen } from './mistStockSampleLoan';
import type { MistContext, MistCommandResult, MistState } from './mistWorkspace';

export type ShippingPlanLine = {
  orderId: string;
  lineId: string;
  productionId?: string;
  quantity: number;
  note?: string;
};

export type FulfillmentShippingPlan = {
  id: string;
  code: string;
  customerId: string;
  customer: string;
  domain: 'garment' | 'fabric';
  targetDate: string;
  consignee?: string;
  portOfDischarge?: string;
  mode?: 'sea' | 'air';
  lines: ShippingPlanLine[];
  note?: string;
  state: 'planned' | 'converted' | 'cancelled';
  shipmentId?: string;
  ownerId: string;
  ownerName: string;
  createdAt: string;
  updatedAt: string;
};

export type ShippingPlanCommand =
  | {
      type: 'fulfillment.shippingPlans.save';
      payload: {
        id?: string;
        targetDate: string;
        consignee?: string;
        portOfDischarge?: string;
        mode?: 'sea' | 'air';
        lines: ShippingPlanLine[];
        note?: string;
      };
    }
  | {
      type: 'fulfillment.shippingPlans.cancel';
      payload: {
        id: string;
        reason?: string;
      };
    };

export const SHIPPING_PLAN_COMMANDS = [
  'fulfillment.shippingPlans.save',
  'fulfillment.shippingPlans.cancel',
] as const;

const r4 = (n: number) => Math.round(n * 10000) / 10000;
const sum = (values: number[]) => r4(values.reduce((acc, v) => acc + v, 0));

function fail(message: string, code = 'VALIDATION'): never {
  throw new MistCommandError(code, message, code === 'NOT_FOUND' ? 404 : code === 'CONFLICT' ? 409 : 422);
}

function str(value: unknown, label: string, required = true, max = 200): string {
  const s = typeof value === 'string' ? value.trim() : '';
  if (required && !s) fail(`请填写${label}`);
  if (s.length > max) fail(`${label}过长`);
  return s;
}

function qty(value: unknown, label = '计划数量'): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) fail(`${label}须大于 0`);
  const rounded = r4(n);
  if (rounded <= 0) fail(`${label}须大于 0`);
  return rounded;
}

function day(value: unknown, label: string): string {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!isCalendarDay(s)) fail(`${label}格式无效，请使用 YYYY-MM-DD`);
  return s;
}

export function readShippingPlans(root: Pick<MistState, 'fulfillment'> | null | undefined): FulfillmentShippingPlan[] {
  const list = (root?.fulfillment as { shippingPlans?: FulfillmentShippingPlan[] } | undefined)?.shippingPlans;
  return Array.isArray(list) ? list : [];
}

/** 计算订单条目的正式出运已占量、其他有效出运计划已占量与剩余可排量。 */
export function shippingPlanLineStats(root: MistState, lineId: string, excludePlanId?: string) {
  const line = root.orderLines.find(row => row.id === lineId);
  const order = line ? root.orders.find(row => row.id === line.orderId) : undefined;
  const ordered = line ? r4(line.qty) : 0;
  const limit = line ? r4(lineShipLimit(line, order?.governance?.contract).limit) : 0;
  const activeShipments = (root.fulfillment?.shipments || []).filter(s => s.state !== 'cancelled');
  const shipped = sum(activeShipments.flatMap(s => s.lines.filter(l => l.lineId === lineId).map(l => l.quantity)));
  const departed = sum(
    activeShipments
      .filter(s => s.state === 'departed')
      .flatMap(s => s.lines.filter(l => l.lineId === lineId).map(l => l.quantity)),
  );
  const planned = sum(
    readShippingPlans(root)
      .filter(p => p.state === 'planned' && p.id !== excludePlanId)
      .flatMap(p => p.lines.filter(l => l.lineId === lineId).map(l => l.quantity)),
  );
  const remaining = r4(Math.max(0, limit - shipped - planned));
  const remainingOrdered = r4(Math.max(0, ordered - shipped - planned));
  return { ordered, limit, shipped, departed, planned, remaining, remainingOrdered };
}

/** 估算某订单条目（或指定生产分支）当前已完工/可用现货数量，用于判断计划备货就绪度。 */
export function shippingPlanLineAvailableQty(root: MistState, lineId: string, productionId?: string): number {
  const f = root.fulfillment;
  if (!f) return 0;
  const branches = root.productions.filter(
    p => p.lineId === lineId && !p.closed && (!productionId || p.id === productionId),
  );
  const completedFromBranches = sum(
    branches.map(branch => {
      const fact = (f.productionFacts || []).find(item => item.productionId === branch.id);
      return fact?.completion?.quantity || 0;
    }),
  );
  const targetBranch = productionId ? branches[0] : undefined;
  const otherBranchPurchaseIds = productionId
    ? new Set(
        root.productions
          .filter(p => p.lineId === lineId && p.id !== productionId && p.sourcePurchaseId)
          .map(p => p.sourcePurchaseId!),
      )
    : new Set<string>();
  const reversedReceiptIds = new Set(
    (f.receipts || []).filter(r => r.reversed).map(r => r.id),
  );
  const stockMatchesProduction = (st: NonNullable<MistState['fulfillment']['stock']>[number]): boolean => {
    if (!productionId) return true;
    if (!targetBranch) return false;
    const stockProdId = (st as { productionId?: string }).productionId;
    if (stockProdId) return stockProdId === productionId;
    if (!st.purchaseId) return true;
    if (targetBranch.sourcePurchaseId) return st.purchaseId === targetBranch.sourcePurchaseId;
    return !otherBranchPurchaseIds.has(st.purchaseId);
  };
  const stockUsableQty = (st: NonNullable<MistState['fulfillment']['stock']>[number]): number => {
    if (st.sourceKind === 'claimReturn') return 0;
    if (st.receiptId && reversedReceiptIds.has(st.receiptId)) return 0;
    if (!Number.isFinite(st.available) || st.available <= 0) return 0;
    const reservations = st.reservations || [];
    const reserved = sum(
      reservations
        .filter(r => !isSampleLoanHold(r))
        .map(r => (r.releasedAt ? 0 : Math.max(0, r4(r.quantity - (r.issued || 0) - ordinarySampleLoanReserved(r))))),
    );
    const sampleLoan = sum(reservations.map(r => sampleLoanHoldOpen(r)));
    const locked = typeof st.locked === 'number' && Number.isFinite(st.locked) && st.locked > 0 ? st.locked : 0;
    const free = r4(st.available - reserved);
    if (free <= 0) return 0;
    if (locked === 0 && sampleLoan === 0) return free;
    const capped =
      typeof st.quantity === 'number' && Number.isFinite(st.quantity) && st.quantity > 0
        ? r4(st.quantity - locked - sampleLoan - reserved)
        : r4(free - locked - sampleLoan);
    return Math.max(0, Math.min(free, capped));
  };
  const stockAvailable = sum(
    (f.stock || [])
      .filter(st => st.lineId === lineId && st.sourceKind !== 'claimReturn' && stockMatchesProduction(st))
      .map(stockUsableQty),
  );
  const stockedReceiptIds = new Set(
    (f.stock || []).filter(st => st.lineId === lineId && st.receiptId).map(st => st.receiptId!),
  );
  const directFinished =
    !branches.length && !productionId
      ? sum(
          (f.purchases || [])
            .filter(p => p.lineId === lineId && p.kind === 'finished' && p.state === 'approved')
            .flatMap(p =>
              (f.receipts || [])
                .filter(
                  r =>
                    r.purchaseId === p.id &&
                    !r.reversed &&
                    r.destination === 'warehouse' &&
                    !stockedReceiptIds.has(r.id),
                )
                .map(r => r.quantity),
            ),
        )
      : 0;
  return r4(Math.max(completedFromBranches, stockAvailable, directFinished));
}

export function shippingPlanReadiness(
  root: MistState,
  plan: FulfillmentShippingPlan,
): { ready: boolean; readyLines: number; totalLines: number; label: string } {
  const totalLines = plan.lines.length;
  if (!totalLines) return { ready: false, readyLines: 0, totalLines: 0, label: '生产中' };
  let readyLines = 0;
  for (const line of plan.lines) {
    const avail = shippingPlanLineAvailableQty(root, line.lineId, line.productionId);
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

export function validateShipmentPlanLink(
  root: MistState,
  shippingPlanId: string,
  customerId: string,
  domain: 'garment' | 'fabric',
  oldShipmentId?: string,
): FulfillmentShippingPlan {
  const plans = readShippingPlans(root);
  const plan = plans.find(item => item.id === shippingPlanId);
  if (!plan) fail('出运计划不存在', 'NOT_FOUND');
  if (oldShipmentId) {
    if (plan.state === 'converted' && plan.shipmentId === oldShipmentId) return plan;
    fail('修改既有出运单不能重新关联其他出运计划', 'PRECONDITION');
  }
  if (plan.state !== 'planned') fail('仅计划中的出运计划可转为正式出运单', 'PRECONDITION');
  if (plan.customerId !== customerId || plan.domain !== domain) {
    fail('出运计划与本票出运的客户或业务板块不匹配');
  }
  return plan;
}

export function markShippingPlanConverted(
  plan: FulfillmentShippingPlan,
  shipmentId: string,
  ctx: MistContext,
): void {
  plan.state = 'converted';
  plan.shipmentId = shipmentId;
  plan.updatedAt = ctx.now;
}

export function releaseShippingPlansForShipment(
  root: MistState,
  shipmentId: string,
  ctx: MistContext,
): FulfillmentShippingPlan[] {
  const released: FulfillmentShippingPlan[] = [];
  for (const plan of readShippingPlans(root)) {
    if (plan.state !== 'converted' || plan.shipmentId !== shipmentId) continue;
    const requestedByLine = new Map<string, number>();
    let canRestore = plan.lines.length > 0;
    for (const row of plan.lines) {
      const order = root.orders.find(o => o.id === row.orderId);
      const line = root.orderLines.find(l => l.id === row.lineId && l.orderId === row.orderId);
      if (!order || !line) {
        canRestore = false;
        break;
      }
      try {
        assertMistOrderOpen(root, order.id);
        assertOrderLineOpen(line);
      } catch {
        canRestore = false;
        break;
      }
      requestedByLine.set(row.lineId, r4((requestedByLine.get(row.lineId) ?? 0) + row.quantity));
    }
    if (canRestore) {
      for (const [lineId, need] of requestedByLine) {
        const stats = shippingPlanLineStats(root, lineId, plan.id);
        if (need > stats.remaining + 1e-6) {
          canRestore = false;
          break;
        }
      }
    }
    delete plan.shipmentId;
    plan.updatedAt = ctx.now;
    if (canRestore) {
      plan.state = 'planned';
      released.push(plan);
    } else {
      plan.state = 'cancelled';
      const suffix = '关联出运已取消（来源已关闭或剩余可排量不足，未恢复为有效计划）';
      plan.note = plan.note ? `${plan.note}；${suffix}` : suffix;
    }
  }
  return released;
}

export function applyShippingPlanCommand(
  root: MistState,
  command: ShippingPlanCommand,
  ctx: MistContext,
): MistCommandResult {
  const f = root.fulfillment as MistState['fulfillment'] & { shippingPlans?: FulfillmentShippingPlan[] };
  if (!Array.isArray(f.shippingPlans)) f.shippingPlans = [];

  if (command.type === 'fulfillment.shippingPlans.save') {
    const p = command.payload;
    const old = p.id ? f.shippingPlans.find(row => row.id === p.id) : undefined;
    if (p.id && !old) fail('出运计划不存在', 'NOT_FOUND');
    if (old && old.state !== 'planned') fail('仅计划中的出运计划可修改', 'PRECONDITION');

    if (!Array.isArray(p.lines) || !p.lines.length) fail('请至少选择一条订单条目');
    if (p.lines.length > 200) fail('单份出运计划明细数量超出上限');

    const targetDate = day(p.targetDate, '目标船期');
    const consignee = str(p.consignee ?? '', '拟发收货方', false, 160);
    const portOfDischarge = str(p.portOfDischarge ?? '', '拟发目的港', false, 160);
    const note = str(p.note ?? '', '备注', false, 1000);
    let mode: 'sea' | 'air' | undefined;
    if (p.mode !== undefined && (p.mode as string) !== '') {
      if (p.mode !== 'sea' && p.mode !== 'air') fail('运输方式仅支持海运或空运');
      mode = p.mode;
    }

    const orderIds = p.lines.map(l => l.orderId);
    for (const orderId of orderIds) {
      const o = root.orders.find(row => row.id === orderId);
      if (!o) fail('来源订单不存在', 'NOT_FOUND');
      if (o.governance?.contract.kind === 'internal') fail('内部订单请登记库存交接');
    }
    const scopeConflict = shipmentTradeScopeConflict(root, orderIds);
    if (scopeConflict) fail(scopeConflict);
    if (new Set(orderIds.map(id => !!root.orders.find(o => o.id === id)?.replacementSource)).size > 1) {
      fail('补发货物与销售货物请分开排期');
    }

    const firstOrder = assertMistOrderApproved(root, p.lines[0].orderId);
    assertMistOrderOpen(root, firstOrder.id);

    const lines: ShippingPlanLine[] = p.lines.map(raw => {
      const order = assertMistOrderApproved(root, raw.orderId);
      assertMistOrderOpen(root, order.id);
      if (order.customerId !== firstOrder.customerId || order.type !== firstOrder.type) {
        fail('不同客户或不同业务板块的订单不能合并到同一出运计划');
      }
      const orderLine = root.orderLines.find(row => row.id === raw.lineId && row.orderId === order.id);
      if (!orderLine) fail('订单条目不存在或与订单不匹配', 'NOT_FOUND');
      assertOrderLineOpen(orderLine);

      let productionId: string | undefined;
      if (raw.productionId) {
        const prod = root.productions.find(
          row => row.id === raw.productionId && row.orderId === order.id && row.lineId === orderLine.id && !row.closed,
        );
        if (!prod) fail('指定的生产分支不存在或已关闭');
        productionId = prod.id;
      }

      const quantity = qty(raw.quantity);
      const lineNote = str(raw.note ?? '', '条目备注', false, 300);
      return {
        orderId: order.id,
        lineId: orderLine.id,
        ...(productionId ? { productionId } : {}),
        quantity,
        ...(lineNote ? { note: lineNote } : {}),
      };
    });

    if (new Set(lines.map(l => `${l.lineId}:${l.productionId || ''}`)).size !== lines.length) {
      fail('同一订单条目/生产分支不可重复添加到同一计划');
    }

    for (const lineId of new Set(lines.map(l => l.lineId))) {
      const orderLine = root.orderLines.find(row => row.id === lineId)!;
      const requested = sum(lines.filter(l => l.lineId === lineId).map(l => l.quantity));
      const stats = shippingPlanLineStats(root, lineId, old?.id);
      if (requested > stats.remaining) {
        fail(
          `条目「${orderLine.style} · ${orderLine.name}」本次计划 ${requested} 超过剩余可排量 ${stats.remaining} ${orderLine.unit}（可排上限 ${stats.limit}，正式出运已占 ${stats.shipped}，其他计划已占 ${stats.planned}）`,
        );
      }
    }

    const id = old?.id || ctx.id();
    const row: FulfillmentShippingPlan = {
      id,
      code: old?.code || nextMonthCode('SPL', f.shippingPlans.map(item => item.code), ctx.now, 3),
      customerId: firstOrder.customerId,
      customer: firstOrder.customer,
      domain: firstOrder.type,
      targetDate,
      ...(consignee ? { consignee } : {}),
      ...(portOfDischarge ? { portOfDischarge } : {}),
      ...(mode ? { mode } : {}),
      lines,
      ...(note ? { note } : {}),
      state: 'planned',
      ownerId: old?.ownerId || ctx.actorId || '',
      ownerName: old?.ownerName || ctx.actorName,
      createdAt: old?.createdAt || ctx.now,
      updatedAt: ctx.now,
    };

    if (old) {
      const idx = f.shippingPlans.indexOf(old);
      f.shippingPlans[idx] = row;
    } else {
      f.shippingPlans.push(row);
    }

    root.events.unshift({
      id: ctx.id(),
      entityType: 'shippingPlan',
      entityId: id,
      actor: ctx.actorName,
      at: ctx.now,
      text: old ? `更新出运计划 ${row.code}` : `新建出运计划 ${row.code}`,
      fileIds: [],
    });
    return { id };
  }

  if (command.type === 'fulfillment.shippingPlans.cancel') {
    const p = command.payload;
    const plan = f.shippingPlans.find(row => row.id === p.id);
    if (!plan) fail('出运计划不存在', 'NOT_FOUND');
    if (plan.state === 'converted') fail('该计划已转为正式出运单，请先取消对应出运单', 'PRECONDITION');
    if (plan.state === 'cancelled') fail('该出运计划已取消', 'CONFLICT');
    const reason = str(p.reason ?? '', '取消原因', false, 500);
    plan.state = 'cancelled';
    plan.updatedAt = ctx.now;
    root.events.unshift({
      id: ctx.id(),
      entityType: 'shippingPlan',
      entityId: plan.id,
      actor: ctx.actorName,
      at: ctx.now,
      text: reason ? `取消出运计划 ${plan.code}：${reason}` : `取消出运计划 ${plan.code}`,
      fileIds: [],
    });
    return { id: plan.id };
  }

  return fail('未知出运计划操作');
}
