import { addToMapRounded } from './numericMap';
import { isCalendarDay, nextMonthCode } from './mistBusinessClock';
import { isDomesticOrder, shipmentTradeScopeConflict } from './mistDomesticTrade';
import { assertOrderLineOpen, lineShipLimit } from './mistOrderClosure';
import { MistCommandError } from './mistWorkspacePure';
import { assertMistOrderApproved, assertMistOrderOpen } from './mistOrderGovernance';
import { isSampleLoanHold, ordinarySampleLoanReserved, sampleLoanHoldOpen } from './mistStockSampleLoan';
import { relationHoldReason } from './mistRelationHold';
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
  sourcePlanId?: string;
  sourcePlanCode?: string;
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
const toUnits = (n: number) => Math.round(n * 10000);
const fromUnits = (u: number) => u / 10000;
const sum = (values: number[]) => r4(values.reduce((acc, v) => acc + v, 0));
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

export type ShipmentPlanLinkLine = {
  orderId: string;
  lineId: string;
  productionId?: string;
  quantity: number;
};

export type ShippingPlanConversionBreakdown = {
  matchedLineCount: number;
  convertedLines: ShippingPlanLine[];
  remainderLines: ShippingPlanLine[];
};

export type ShippingPlanAvailabilityIndex = {
  hasFulfillment: boolean;
  activeProductionsByLineId: Map<string, MistState['productions'][number][]>;
  allProductionsByLineId: Map<string, MistState['productions'][number][]>;
  completionByProductionId: Map<string, number>;
  reversedReceiptIds: Set<string>;
  stockByLineId: Map<string, NonNullable<MistState['fulfillment']['stock']>[number][]>;
  stockedReceiptIdsByLineId: Map<string, Set<string>>;
  approvedFinishedPurchasesByLineId: Map<string, NonNullable<MistState['fulfillment']['purchases']>[number][]>;
  warehouseReceiptsByPurchaseId: Map<string, NonNullable<MistState['fulfillment']['receipts']>[number][]>;
};

function fail(message: string, code = 'VALIDATION'): never {
  throw new MistCommandError(code, message);
}

function str(value: unknown, label: string, required = true, max = 200): string {
  const s = typeof value === 'string' ? value.trim() : '';
  if (required && !s) fail(`请填写${label}`);
  if (s.length > max) fail(`${label}过长`);
  return s;
}

function qty(value: unknown, label = '计划数量'): number {
  let n: number;
  if (typeof value === 'number') {
    n = value;
  } else if (typeof value === 'string') {
    const s = value.trim();
    if (!/^\d+(?:\.\d+)?$/.test(s)) fail(`${label}须为有效数字`);
    n = Number(s);
  } else {
    fail(`${label}须为有效数字`);
  }
  if (!Number.isFinite(n) || n <= 0) fail(`${label}须大于 0`);
  if (n > 1e9) fail(`${label}超出上限`);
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
  if (!lineId || typeof lineId !== 'string') {
    return { ordered: 0, limit: 0, shipped: 0, departed: 0, planned: 0, remaining: 0, remainingOrdered: 0 };
  }
  const line = root.orderLines.find(row => row.id === lineId);
  const order = line ? root.orders.find(row => row.id === line.orderId) : undefined;
  const ordered = line ? r4(line.qty) : 0;
  const limit = line ? r4(lineShipLimit(line, order?.governance?.contract).limit) : 0;
  const activeShipments = (root.fulfillment?.shipments || []).filter(s => s.state !== 'cancelled');
  const shipped = sum(activeShipments.flatMap(s => s.lines.filter(l => typeof l.lineId === 'string' && l.lineId === lineId).map(l => l.quantity)));
  const departed = sum(
    activeShipments
      .filter(s => s.state === 'departed')
      .flatMap(s => s.lines.filter(l => typeof l.lineId === 'string' && l.lineId === lineId).map(l => l.quantity)),
  );
  const planned = sum(
    readShippingPlans(root)
      .filter(p => p.state === 'planned' && p.id !== excludePlanId)
      .flatMap(p => p.lines.filter(l => typeof l.lineId === 'string' && l.lineId === lineId).map(l => l.quantity)),
  );
  const remaining = r4(Math.max(0, limit - shipped - planned));
  const remainingOrdered = r4(Math.max(0, ordered - shipped - planned));
  return { ordered, limit, shipped, departed, planned, remaining, remainingOrdered };
}

function stockMatchesProductionBranch(
  st: NonNullable<MistState['fulfillment']['stock']>[number],
  productionId: string | undefined,
  targetBranch: MistState['productions'][number] | undefined,
  otherBranchPurchaseIds: ReadonlySet<string>,
): boolean {
  if (!productionId) return true;
  if (!targetBranch) return false;
  const stockProdId = (st as { productionId?: string }).productionId;
  if (stockProdId) return stockProdId === productionId;
  if (!st.purchaseId) return true;
  if (targetBranch.sourcePurchaseId) return st.purchaseId === targetBranch.sourcePurchaseId;
  return !otherBranchPurchaseIds.has(st.purchaseId);
}

function stockUsableQtyForPlan(
  st: NonNullable<MistState['fulfillment']['stock']>[number],
  reversedReceiptIds: ReadonlySet<string>,
): number {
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
}

/** 预建出运计划可用量/就绪度索引，供列表批量核定与后端真源保持 100% 同源。 */
export function createShippingPlanAvailabilityIndex(
  root: MistState | null | undefined,
): ShippingPlanAvailabilityIndex {
  const activeProductionsByLineId = new Map<string, MistState['productions'][number][]>();
  const allProductionsByLineId = new Map<string, MistState['productions'][number][]>();
  const completionByProductionId = new Map<string, number>();
  const reversedReceiptIds = new Set<string>();
  const stockByLineId = new Map<string, NonNullable<MistState['fulfillment']['stock']>[number][]>();
  const stockedReceiptIdsByLineId = new Map<string, Set<string>>();
  const approvedFinishedPurchasesByLineId = new Map<string, NonNullable<MistState['fulfillment']['purchases']>[number][]>();
  const warehouseReceiptsByPurchaseId = new Map<string, NonNullable<MistState['fulfillment']['receipts']>[number][]>();
  const f = root?.fulfillment;
  if (!root || !f) {
    return {
      hasFulfillment: false,
      activeProductionsByLineId,
      allProductionsByLineId,
      completionByProductionId,
      reversedReceiptIds,
      stockByLineId,
      stockedReceiptIdsByLineId,
      approvedFinishedPurchasesByLineId,
      warehouseReceiptsByPurchaseId,
    };
  }
  for (const p of root.productions || []) {
    const allList = allProductionsByLineId.get(p.lineId);
    if (allList) allList.push(p);
    else allProductionsByLineId.set(p.lineId, [p]);
    if (!p.closed) {
      const activeList = activeProductionsByLineId.get(p.lineId);
      if (activeList) activeList.push(p);
      else activeProductionsByLineId.set(p.lineId, [p]);
    }
  }
  for (const item of f.productionFacts || []) {
    if (!completionByProductionId.has(item.productionId)) {
      completionByProductionId.set(item.productionId, item.completion?.quantity || 0);
    }
  }
  for (const r of f.receipts || []) {
    if (r.reversed) {
      reversedReceiptIds.add(r.id);
    } else if (r.destination === 'warehouse' && r.purchaseId) {
      const list = warehouseReceiptsByPurchaseId.get(r.purchaseId);
      if (list) list.push(r);
      else warehouseReceiptsByPurchaseId.set(r.purchaseId, [r]);
    }
  }
  for (const st of f.stock || []) {
    if (st.lineId === undefined) continue;
    const list = stockByLineId.get(st.lineId);
    if (list) list.push(st);
    else stockByLineId.set(st.lineId, [st]);
    if (st.receiptId) {
      let receiptSet = stockedReceiptIdsByLineId.get(st.lineId);
      if (!receiptSet) {
        receiptSet = new Set<string>();
        stockedReceiptIdsByLineId.set(st.lineId, receiptSet);
      }
      receiptSet.add(st.receiptId);
    }
  }
  for (const p of f.purchases || []) {
    if (p.lineId !== undefined && p.kind === 'finished' && p.state === 'approved') {
      const list = approvedFinishedPurchasesByLineId.get(p.lineId);
      if (list) list.push(p);
      else approvedFinishedPurchasesByLineId.set(p.lineId, [p]);
    }
  }
  return {
    hasFulfillment: true,
    activeProductionsByLineId,
    allProductionsByLineId,
    completionByProductionId,
    reversedReceiptIds,
    stockByLineId,
    stockedReceiptIdsByLineId,
    approvedFinishedPurchasesByLineId,
    warehouseReceiptsByPurchaseId,
  };
}

/** 估算某订单条目（或指定生产分支）当前已完工/可用现货数量，用于判断计划备货就绪度。 */
export function shippingPlanLineAvailableQty(
  root: MistState,
  lineId: string,
  productionId?: string,
  index?: ShippingPlanAvailabilityIndex,
): number {
  if (!lineId || typeof lineId !== 'string') return 0;
  if (index) {
    if (!index.hasFulfillment) return 0;
    const activeLineBranches = index.activeProductionsByLineId.get(lineId) || [];
    const branches = productionId
      ? activeLineBranches.filter(p => p.id === productionId)
      : activeLineBranches;
    const completedFromBranches = sum(
      branches.map(branch => index.completionByProductionId.get(branch.id) || 0),
    );
    const targetBranch = productionId ? branches[0] : undefined;
    const otherBranchPurchaseIds = productionId
      ? new Set(
          (index.allProductionsByLineId.get(lineId) || [])
            .filter(p => p.id !== productionId && p.sourcePurchaseId)
            .map(p => p.sourcePurchaseId!),
        )
      : EMPTY_STRING_SET;
    const stockAvailable = sum(
      (index.stockByLineId.get(lineId) || [])
        .filter(
          st =>
            st.sourceKind !== 'claimReturn' &&
            stockMatchesProductionBranch(st, productionId, targetBranch, otherBranchPurchaseIds),
        )
        .map(st => stockUsableQtyForPlan(st, index.reversedReceiptIds)),
    );
    const stockedReceiptIds = index.stockedReceiptIdsByLineId.get(lineId) || EMPTY_STRING_SET;
    const directFinished =
      !branches.length && !productionId
        ? sum(
            (index.approvedFinishedPurchasesByLineId.get(lineId) || []).flatMap(p =>
              (index.warehouseReceiptsByPurchaseId.get(p.id) || [])
                .filter(r => !stockedReceiptIds.has(r.id))
                .map(r => r.quantity),
            ),
          )
        : 0;
    return r4(Math.max(completedFromBranches, stockAvailable, directFinished));
  }
  const f = root.fulfillment;
  if (!f) return 0;
  const branches = root.productions.filter(
    p => typeof p.lineId === 'string' && p.lineId === lineId && !p.closed && (!productionId || p.id === productionId),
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
          .filter(p => typeof p.lineId === 'string' && p.lineId === lineId && p.id !== productionId && p.sourcePurchaseId)
          .map(p => p.sourcePurchaseId!),
      )
    : EMPTY_STRING_SET;
  const reversedReceiptIds = new Set(
    (f.receipts || []).filter(r => r.reversed).map(r => r.id),
  );
  const stockAvailable = sum(
    (f.stock || [])
      .filter(
        st =>
          typeof st.lineId === 'string' &&
          st.lineId === lineId &&
          st.sourceKind !== 'claimReturn' &&
          stockMatchesProductionBranch(st, productionId, targetBranch, otherBranchPurchaseIds),
      )
      .map(st => stockUsableQtyForPlan(st, reversedReceiptIds)),
  );
  const stockedReceiptIds = new Set(
    (f.stock || []).filter(st => typeof st.lineId === 'string' && st.lineId === lineId && st.receiptId).map(st => st.receiptId!),
  );
  const directFinished =
    !branches.length && !productionId
      ? sum(
          (f.purchases || [])
            .filter(p => typeof p.lineId === 'string' && p.lineId === lineId && p.kind === 'finished' && p.state === 'approved')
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
  index?: ShippingPlanAvailabilityIndex,
): { ready: boolean; readyLines: number; totalLines: number; label: string } {
  const totalLines = plan.lines.length;
  if (!totalLines) return { ready: false, readyLines: 0, totalLines: 0, label: '生产中' };
  let readyLines = 0;
  for (const line of plan.lines) {
    const avail = shippingPlanLineAvailableQty(root, line.lineId, line.productionId, index);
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

function planLineMatchesShipmentLine(pl: ShippingPlanLine, sl: ShipmentPlanLinkLine): boolean {
  if (pl.orderId !== sl.orderId || pl.lineId !== sl.lineId) return false;
  if (pl.productionId) return sl.productionId === pl.productionId;
  return true;
}

/** 核验出运明细与计划明细的精确交集与数量守恒，拆出已转明细与待留余量明细（定点 1e-4 整数单位运算）。 */
export function computeShipmentPlanConversion(
  plan: Pick<FulfillmentShippingPlan, 'lines'>,
  shipmentLines: ReadonlyArray<ShipmentPlanLinkLine>,
  options?: { rejectUnmatchedBranch?: boolean },
): ShippingPlanConversionBreakdown {
  const plannedUnits = plan.lines.map(pl => toUnits(pl.quantity));
  const consumedUnits = plan.lines.map(() => 0);
  const pendingWildcard: Array<{ sl: ShipmentPlanLinkLine; remainingUnits: number; alreadyMatched: boolean }> = [];
  let matchedLineCount = 0;

  // 第一轮：优先按 orderId + lineId + (productionId || '') 精确匹配计划行
  for (const sl of shipmentLines) {
    const slUnits = toUnits(sl.quantity);
    if (slUnits <= 0) continue;
    const exactIdx = plan.lines.findIndex(
      pl => pl.orderId === sl.orderId && pl.lineId === sl.lineId && (pl.productionId || '') === (sl.productionId || ''),
    );
    if (exactIdx !== -1) {
      const avail = plannedUnits[exactIdx] - consumedUnits[exactIdx];
      const take = Math.min(slUnits, avail);
      consumedUnits[exactIdx] += take;
      matchedLineCount += 1;
      const leftover = slUnits - take;
      if (leftover > 0) {
        pendingWildcard.push({ sl, remainingUnits: leftover, alreadyMatched: true });
      }
    } else if (sl.productionId) {
      // 未指定生产分支的历史/待产计划行允许由同条目具体分支承接
      pendingWildcard.push({ sl, remainingUnits: slUnits, alreadyMatched: false });
    } else if (
      options?.rejectUnmatchedBranch &&
      plan.lines.some(pl => pl.orderId === sl.orderId && pl.lineId === sl.lineId && Boolean(pl.productionId))
    ) {
      fail('出运明细包含与出运计划不匹配的生产分支，请核对计划明细或先取消原计划');
    }
  }

  // 第二轮：将未指定生产分支的计划行（!pl.productionId）按同 orderId + lineId 承接对应出运数量
  for (const entry of pendingWildcard) {
    const wildcardIdx = plan.lines.findIndex(
      pl => pl.orderId === entry.sl.orderId && pl.lineId === entry.sl.lineId && !pl.productionId,
    );
    if (wildcardIdx === -1) {
      if (entry.alreadyMatched) {
        fail('出运明细数量超过出运计划对应条目的计划数量');
      }
      if (options?.rejectUnmatchedBranch && plan.lines.some(pl => pl.orderId === entry.sl.orderId && pl.lineId === entry.sl.lineId)) {
        fail('出运明细包含与出运计划不匹配的生产分支，请核对计划明细或先取消原计划');
      }
      continue;
    }
    const avail = plannedUnits[wildcardIdx] - consumedUnits[wildcardIdx];
    if (entry.remainingUnits > avail) {
      fail('出运明细数量超过出运计划对应条目的计划数量');
    }
    consumedUnits[wildcardIdx] += entry.remainingUnits;
    if (!entry.alreadyMatched) matchedLineCount += 1;
  }

  if (matchedLineCount === 0) {
    fail('出运明细与所选出运计划没有重合条目，不能关联该计划');
  }

  const convertedLines: ShippingPlanLine[] = [];
  const remainderLines: ShippingPlanLine[] = [];
  for (let i = 0; i < plan.lines.length; i++) {
    const pl = plan.lines[i];
    const cUnits = consumedUnits[i];
    const rUnits = plannedUnits[i] - cUnits;
    if (cUnits > 0) {
      convertedLines.push({ ...pl, quantity: fromUnits(cUnits) });
    }
    if (rUnits > 0) {
      remainderLines.push({ ...pl, quantity: fromUnits(rUnits) });
    }
  }
  return { matchedLineCount, convertedLines, remainderLines };
}

function mergeShippingPlanLines(lines: ReadonlyArray<ShippingPlanLine>): ShippingPlanLine[] {
  const merged = new Map<string, { line: ShippingPlanLine; units: number }>();
  for (const line of lines) {
    const units = toUnits(line.quantity);
    if (units <= 0) continue;
    const key = `${line.orderId}:${line.lineId}:${line.productionId || ''}`;
    const existing = merged.get(key);
    if (existing) existing.units += units;
    else merged.set(key, { line: { ...line }, units });
  }
  return [...merged.values()].map(({ line, units }) => ({ ...line, quantity: fromUnits(units) }));
}

function plannedRemainderPlans(root: MistState, plan: Pick<FulfillmentShippingPlan, 'id' | 'customerId' | 'domain'>): FulfillmentShippingPlan[] {
  return readShippingPlans(root).filter(item => item.sourcePlanId === plan.id && item.state === 'planned' && item.customerId === plan.customerId && item.domain === plan.domain);
}

function capRemainderLines(root: MistState, remainderLines: ReadonlyArray<ShippingPlanLine>, excludePlanId?: string): ShippingPlanLine[] {
  const budgetUnitsByLineId = new Map<string, number>();
  for (const lineId of new Set(remainderLines.map(rl => rl.lineId))) {
    const stats = shippingPlanLineStats(root, lineId, excludePlanId);
    budgetUnitsByLineId.set(lineId, Math.max(0, toUnits(stats.remaining)));
  }
  const capped: ShippingPlanLine[] = [];
  for (const rl of remainderLines) {
    const order = root.orders.find(o => o.id === rl.orderId);
    const orderLine = root.orderLines.find(l => l.id === rl.lineId && l.orderId === rl.orderId);
    if (!order || !orderLine) continue;
    try {
      assertMistOrderOpen(root, order.id);
      assertOrderLineOpen(orderLine);
    } catch (err) {
      if (err instanceof MistCommandError) continue;
      throw err;
    }
    const budget = budgetUnitsByLineId.get(rl.lineId) ?? 0;
    const need = toUnits(rl.quantity);
    const take = Math.min(need, budget);
    if (take <= 0) continue;
    budgetUnitsByLineId.set(rl.lineId, budget - take);
    capped.push({ ...rl, quantity: fromUnits(take) });
  }
  return capped;
}

export function validateShipmentPlanLink(
  root: MistState,
  shippingPlanId: string,
  customerId: string,
  domain: 'garment' | 'fabric',
  oldShipmentId?: string,
  shipmentLines?: ReadonlyArray<ShipmentPlanLinkLine>,
): FulfillmentShippingPlan {
  const plans = readShippingPlans(root);
  const plan = plans.find(item => item.id === shippingPlanId);
  if (!plan) fail('出运计划不存在', 'NOT_FOUND');
  if (oldShipmentId) {
    if (plan.state !== 'converted' || plan.shipmentId !== oldShipmentId) {
      fail('修改既有出运单不能重新关联其他出运计划', 'PRECONDITION');
    }
    if (shipmentLines) {
      const remainders = plannedRemainderPlans(root, plan);
      const combinedLines = mergeShippingPlanLines([...plan.lines, ...remainders.flatMap(r => r.lines)]);
      if (!shipmentLines.some(sl => combinedLines.some(pl => planLineMatchesShipmentLine(pl, sl)))) {
        fail('出运明细与所选出运计划没有重合条目，不能关联该计划');
      }
      computeShipmentPlanConversion({ lines: combinedLines }, shipmentLines, { rejectUnmatchedBranch: true });
    }
    return plan;
  }
  if (plan.state !== 'planned') fail('仅计划中的出运计划可转为正式出运单', 'PRECONDITION');
  if (plan.customerId !== customerId || plan.domain !== domain) {
    fail('出运计划与本票出运的客户或业务板块不匹配');
  }
  if (shipmentLines) {
    // Preserve W36 contract: new conversions allow co-shipping another branch alongside a matched line (remainder capped by stats.remaining).
    computeShipmentPlanConversion(plan, shipmentLines);
  }
  return plan;
}

/** 业务修改已关联出运计划的既有出运单时，按「原计划 + 仍处于计划中的余量计划」重算归属并联动更新或取消余量计划。 */
export function reconcileConvertedShippingPlan(
  root: MistState,
  plan: FulfillmentShippingPlan,
  shipmentLines: ReadonlyArray<ShipmentPlanLinkLine>,
  ctx: MistContext,
  shipmentCode = '',
): void {
  const remainders = plannedRemainderPlans(root, plan);
  const combinedLines = mergeShippingPlanLines([...plan.lines, ...remainders.flatMap(r => r.lines)]);
  const breakdown = computeShipmentPlanConversion({ lines: combinedLines }, shipmentLines, { rejectUnmatchedBranch: true });
  plan.lines = breakdown.convertedLines;
  plan.updatedAt = ctx.now;
  if (!remainders.length) return;
  for (const extra of remainders.slice(1)) {
    extra.state = 'cancelled';
    extra.lines = [];
    extra.updatedAt = ctx.now;
    root.events.unshift({
      id: ctx.id(),
      entityType: 'shippingPlan',
      entityId: extra.id,
      actor: ctx.actorName,
      at: ctx.now,
      text: `关联出运单${shipmentCode ? ' ' + shipmentCode : ''}修改后已合并重算余量计划 ${extra.code}`,
      fileIds: [],
    });
  }
  const primary = remainders[0];
  const capped = breakdown.remainderLines.length > 0 ? capRemainderLines(root, breakdown.remainderLines, primary.id) : [];
  if (!capped.length) {
    primary.state = 'cancelled';
    primary.lines = [];
    primary.updatedAt = ctx.now;
    root.events.unshift({
      id: ctx.id(),
      entityType: 'shippingPlan',
      entityId: primary.id,
      actor: ctx.actorName,
      at: ctx.now,
      text: `关联出运单${shipmentCode ? ' ' + shipmentCode : ''}修改后已占用全部计划余量，自动取消 ${primary.code}`,
      fileIds: [],
    });
    return;
  }
  primary.lines = capped;
  primary.updatedAt = ctx.now;
  root.events.unshift({
    id: ctx.id(),
    entityType: 'shippingPlan',
    entityId: primary.id,
    actor: ctx.actorName,
    at: ctx.now,
    text: `关联出运单${shipmentCode ? ' ' + shipmentCode : ''}修改后已联动重算余量计划 ${primary.code}`,
    fileIds: [],
  });
}

export function markShippingPlanConverted(
  plan: FulfillmentShippingPlan,
  shipmentId: string,
  ctx: MistContext,
  root?: MistState,
  shipmentLines?: ReadonlyArray<ShipmentPlanLinkLine>,
): FulfillmentShippingPlan | undefined {
  let remainderPlan: FulfillmentShippingPlan | undefined;
  if (root && shipmentLines) {
    const breakdown = computeShipmentPlanConversion(plan, shipmentLines);
    if (breakdown.remainderLines.length > 0) {
      const budgetUnitsByLineId = new Map<string, number>();
      for (const lineId of new Set(breakdown.remainderLines.map(rl => rl.lineId))) {
        const stats = shippingPlanLineStats(root, lineId, plan.id);
        budgetUnitsByLineId.set(lineId, Math.max(0, toUnits(stats.remaining)));
      }
      const cappedRemainderLines: ShippingPlanLine[] = [];
      for (const rl of breakdown.remainderLines) {
        const order = root.orders.find(o => o.id === rl.orderId);
        const orderLine = root.orderLines.find(l => l.id === rl.lineId && l.orderId === rl.orderId);
        if (!order || !orderLine) continue;
        try {
          assertMistOrderOpen(root, order.id);
          assertOrderLineOpen(orderLine);
        } catch (err) {
          if (err instanceof MistCommandError) continue;
          throw err;
        }
        const budget = budgetUnitsByLineId.get(rl.lineId) ?? 0;
        const need = toUnits(rl.quantity);
        const take = Math.min(need, budget);
        if (take <= 0) continue;
        budgetUnitsByLineId.set(rl.lineId, budget - take);
        cappedRemainderLines.push({ ...rl, quantity: fromUnits(take) });
      }
      plan.lines = breakdown.convertedLines;
      if (cappedRemainderLines.length > 0) {
        const f = root.fulfillment as MistState['fulfillment'] & { shippingPlans?: FulfillmentShippingPlan[] };
        if (!Array.isArray(f.shippingPlans)) f.shippingPlans = [];
        const remainderCode = nextMonthCode('SPL', f.shippingPlans.map(item => item.code), ctx.now, 3);
        remainderPlan = {
          id: ctx.id(),
          code: remainderCode,
          customerId: plan.customerId,
          customer: plan.customer,
          domain: plan.domain,
          targetDate: plan.targetDate,
          ...(plan.consignee ? { consignee: plan.consignee } : {}),
          ...(plan.portOfDischarge ? { portOfDischarge: plan.portOfDischarge } : {}),
          ...(plan.mode ? { mode: plan.mode } : {}),
          lines: cappedRemainderLines,
          ...(plan.note ? { note: plan.note } : {}),
          state: 'planned',
          sourcePlanId: plan.id,
          sourcePlanCode: plan.code,
          ownerId: plan.ownerId || ctx.actorId || '',
          ownerName: plan.ownerName || ctx.actorName,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        };
        f.shippingPlans.push(remainderPlan);
        root.events.unshift({
          id: ctx.id(),
          entityType: 'shippingPlan',
          entityId: remainderPlan.id,
          actor: ctx.actorName,
          at: ctx.now,
          text: `由出运计划 ${plan.code} 部分转出运自动保留余量计划 ${remainderPlan.code}`,
          fileIds: [],
        });
      }
    }
  }
  plan.state = 'converted';
  plan.shipmentId = shipmentId;
  plan.updatedAt = ctx.now;
  return remainderPlan;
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
      } catch (err) {
        if (err instanceof MistCommandError) {
          canRestore = false;
          break;
        }
        throw err;
      }
      addToMapRounded(requestedByLine, row.lineId, row.quantity, 4);
    }
    if (canRestore) {
      for (const [lineId, need] of requestedByLine) {
        const stats = shippingPlanLineStats(root, lineId, plan.id);
        if (!Number.isFinite(need) || !Number.isFinite(stats.remaining) || !(toUnits(need) <= toUnits(stats.remaining))) {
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
  if (
    !command
    || typeof command.type !== 'string'
    || !command.payload
    || typeof command.payload !== 'object'
    || Array.isArray(command.payload)
  ) {
    throw new MistCommandError('VALIDATION', '请求参数格式无效');
  }
  const f = root.fulfillment as MistState['fulfillment'] & { shippingPlans?: FulfillmentShippingPlan[] };
  const existingPlans = Array.isArray(f.shippingPlans) ? f.shippingPlans : [];

  if (command.type === 'fulfillment.shippingPlans.save') {
    const p = command.payload;
    const old = p.id ? existingPlans.find(row => row.id === p.id) : undefined;
    if (p.id && !old) fail('出运计划不存在', 'NOT_FOUND');
    if (old && old.state !== 'planned') fail('仅计划中的出运计划可修改', 'PRECONDITION');

    if (!Array.isArray(p.lines) || !p.lines.length) fail('请至少选择一条订单条目');
    if (p.lines.length > 200) fail('单份出运计划明细数量超出上限');

    for (const line of p.lines) {
      if (!line || typeof line !== 'object' || Array.isArray(line)) {
        fail('出运计划明细格式无效');
      }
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
    const domesticPlan = orderIds.length > 0 && orderIds.every(id => isDomesticOrder(root.orders.find(row => row.id === id)));

    const targetDate = day(p.targetDate, domesticPlan ? '目标发货日' : '目标船期');
    const consignee = str(p.consignee ?? '', domesticPlan ? '收货方 / 送达地址' : '拟发收货方', false, 160);
    const portOfDischarge = str(p.portOfDischarge ?? '', domesticPlan ? '目的地' : '拟发目的港', false, 160);
    const note = str(p.note ?? '', '备注', false, 1000);
    let mode: 'sea' | 'air' | undefined;
    if (p.mode !== undefined && (p.mode as string) !== '') {
      if (domesticPlan) fail('国内发运计划无需指定海运或空运');
      if (p.mode !== 'sea' && p.mode !== 'air') {
        fail('运输方式仅支持海运或空运');
      }
      mode = p.mode;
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
      if ((order.type === 'garment' || !['米', '码', '公斤'].includes(orderLine.unit)) && !Number.isInteger(quantity)) {
        fail(`条目「${orderLine.style}」按${orderLine.unit}计，计划数量须为整数`);
      }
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
      if (!Number.isFinite(requested) || !Number.isFinite(stats.remaining) || !(toUnits(requested) <= toUnits(stats.remaining))) {
        fail(
          `条目「${orderLine.style} · ${orderLine.name}」本次计划 ${requested} 超过剩余可排量 ${stats.remaining} ${orderLine.unit}（可排上限 ${stats.limit}，正式出运已占 ${stats.shipped}，其他计划已占 ${stats.planned}）`,
        );
      }
    }

    if (old?.sourcePlanId && (firstOrder.customerId !== old.customerId || firstOrder.type !== old.domain)) {
      fail('余量出运计划不能跨客户或跨业务板块改写，请新建出运计划', 'PRECONDITION');
    }

    const exposureIncreased =
      !old ||
      firstOrder.customerId !== old.customerId ||
      lines.some(nl => {
        const oldMatchedQty = sum(
          old.lines
            .filter(ol => ol.orderId === nl.orderId && ol.lineId === nl.lineId && (ol.productionId || '') === (nl.productionId || ''))
            .map(ol => ol.quantity),
        );
        return toUnits(nl.quantity) > toUnits(oldMatchedQty);
      });
    if (exposureIncreased) {
      if ((root.market?.relations || []).some(r => r.status === 'archived' && r.customerId === firstOrder.customerId)) {
        fail('客户已停用，不能新建或调增出运计划', 'PRECONDITION');
      }
      const held = relationHoldReason(root, { customerId: firstOrder.customerId });
      if (held) fail(held, 'PRECONDITION');
    }
    if (!old && existingPlans.length >= 10000) {
      throw new MistCommandError('LIMIT_EXCEEDED', '出运计划已达上限（最多 10000 条），请联系管理员归档后再建', 409);
    }

    const id = old?.id || ctx.id();
    const row: FulfillmentShippingPlan = {
      id,
      code: old?.code || nextMonthCode('SPL', existingPlans.map(item => item.code), ctx.now, 3),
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
      ...(old?.sourcePlanId ? { sourcePlanId: old.sourcePlanId } : {}),
      ...(old?.sourcePlanCode ? { sourcePlanCode: old.sourcePlanCode } : {}),
      ownerId: old?.ownerId || ctx.actorId || '',
      ownerName: old?.ownerName || ctx.actorName,
      createdAt: old?.createdAt || ctx.now,
      updatedAt: ctx.now,
    };

    const targetPlans = (f.shippingPlans ||= []);
    if (old) {
      const idx = targetPlans.indexOf(old);
      targetPlans[idx] = row;
    } else {
      targetPlans.push(row);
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
    const plan = existingPlans.find(row => row.id === p.id);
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
