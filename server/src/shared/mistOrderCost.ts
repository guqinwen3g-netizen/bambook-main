/**
 * 订单实际成本与费用分摊（2026-10-18）。外贸公司事后核算（订单决算）的通行做法：
 * - 费用台账（cost.expense.register / cost.expense.void）：海运/空运费、拖车、报关、商检、快递、保险、佣金、银行手续费、
 *   客户索赔赔付、样品等，按“这笔钱发生在哪里”登记——
 *   · 按出运（一票货多个订单）：在该出运的订单之间分摊，口径可选体积（CBM，海运拼箱/整箱通行）、毛重（空运/快递）、
 *     货值（出运数量 × 订单单价，报关/保险通行）、件数或平均；
 *   · 按订单：直接指定一个或多个订单，按货值、件数、平均或手工金额分摊。
 *   登记时把分摊结果冻结成每单金额（最大余数法到分），之后装箱、出运变化不改历史；作废保留原记录并注明原因。
 *   费用台账只用于成本核算，不产生应付或付款。
 * - 订单实际核算（orderActualCost）：收入 = 已确认销售发票减已执行贷项，再加实际工厂补偿对应（不重复计退款或货款扣减）；未开票按合同暂估；
 *   采购 = 已批准采购合同已到票金额，扣除供应商索赔扣款（按票内行金额比例），未到票部分按合同金额暂估并标注；
 *   费用 = 分摊到本单的费用；退税 = 本单分摊的出口退税（已核准按核准额，否则按应退额）。
 *   全部按所选汇率口径折人民币；缺任何币种汇率不出结果，不猜。
 */
import { MistCommandError, WRITEOFF_LABEL, isRecord, isRecognizedMistInvoice, lineAmountMinor, mistMoneyMinor, purchaseLineAmountMinor } from './mistWorkspacePure';
import type { MistContext, MistState } from './mistWorkspace';
import { createDomesticInvoiceAdjustmentTracker, isDomesticOrder, isDomesticVatInvoice } from './mistDomesticTrade';
import { isOrderTerminated } from './mistOrderGovernance';
import { MIST_FINANCE_SCOPES } from './mistFinancePermissions';
import { isCalendarDay, mistBusinessDate as platformBusinessDate, nextSerialCode } from './mistBusinessClock';
import { supplierUnavailableReason } from './mistSupplierStatus';
import { relationHoldReason } from './mistRelationHold';
import {orderClaimCostLines,type OrderClaimCostBasis} from './mistClaimCost';
import { fxCnyMinor, fxOrderActual, fxRateFor, type FxBasis, type FxResolved } from './mistFxRates';
import { orderRebate, orderRebateEffective } from './mistExportRebate';
import { billHeld, createPayablesState, nextPayableCode, settlementDeductionMinor, settlementNetMinor, type SupplierBill } from './mistPayables';
import { internalFabricCostShare,type InternalFabricCostBasis } from './mistInternalFabric';

export const EXPENSE_CATEGORIES = { freight: '海运/空运费', trucking: '拖车/内陆运输', customs: '报关/港杂', inspection: '商检/验货', courier: '快递/寄样', insurance: '保险', commission: '佣金', bank: '银行手续费', claim: '客户索赔赔付', sample: '样品/打样', cancelLoss: '订单取消损失', other: '其他' } as const;
export type ExpenseCategory = keyof typeof EXPENSE_CATEGORIES;
export const ALLOCATION_BASES = { volume: '按体积', weight: '按毛重', value: '按货值', quantity: '按件数', equal: '平均', manual: '手工指定' } as const;
export type AllocationBasis = keyof typeof ALLOCATION_BASES;
export type ExpenseShare = { orderId: string; orderCode: string; basisValue: number; amount: number };
export type OrderExpense = {
  id: string; code: string; category: ExpenseCategory; vendor: string; ref: string; date: string; currency: string; amount: number; note: string;
  scope: 'shipment' | 'orders'; shipmentId?: string; shipmentCode?: string; basis: AllocationBasis; shares: ExpenseShare[];
  createdAt: string; createdBy: string; createdById: string; voided?: { at: string; actor: string; reason: string };
  /** 已转为应付票据（按票申请付款）；票据作废后可重新登记。 */
  payableBillId?: string;
};
export type OrderCostState = { expenses: OrderExpense[] };
export type OrderCostCommand =
  | { type: 'cost.expense.register'; payload: { category: string; vendor?: string; ref?: string; date: string; currency: string; amount: number | string; note?: string; scope: 'shipment' | 'orders'; shipmentId?: string; orderIds?: string[]; basis: string; manual?: Array<{ orderId: string; amount: number | string }> } }
  | { type: 'cost.expense.void'; payload: { id: string; reason: string } }
  | { type: 'cost.expense.payable'; payload: { id: string; supplierId: string; invoiceNo?: string; due: string; taxAmount?: number | string; note?: string } };
export const ORDER_COST_COMMANDS = ['cost.expense.register', 'cost.expense.void', 'cost.expense.payable'] as const;
export const orderCostCommandPermission = (_c: OrderCostCommand) => MIST_FINANCE_SCOPES.invoice;

type Root = MistState & { orderCosts?: OrderCostState };
const fail = (message: string, code = 'VALIDATION'): never => { throw new MistCommandError(code, message); };
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const major = (m: number) => Math.round(m) / 100;
const majorBig = (m: bigint) => {
  if (m > MAX_SAFE_BIG || m < -MAX_SAFE_BIG) fail('金额超出安全整数范围');
  return Number(m) / 100;
};
const safeMinorNum = (m: bigint): number => {
  if (m > MAX_SAFE_BIG || m < -MAX_SAFE_BIG) fail('金额超出安全整数范围');
  return Number(m);
};
const fmtMinorBig = (m: bigint) => {
  const neg = m < BigInt(0);
  const abs = neg ? -m : m;
  return `${neg ? '-' : ''}${abs / BigInt(100)}.${String(abs % BigInt(100)).padStart(2, '0')}`;
};
const roundHalfUpDivBig = (num: bigint, den: bigint): bigint => {
  if (den <= BigInt(0)) fail('除数必须大于零');
  if (num >= BigInt(0)) return (num * BigInt(2) + den) / (den * BigInt(2));
  return -((-num * BigInt(2) + den) / (den * BigInt(2)));
};
export const orderExpenses = (root: MistState) => ((root as Root).orderCosts?.expenses) || [];
/** 费用对应的有效应付票据（票据作废后视为未转）。 */
export function expensePayableBill(root: MistState, e: Pick<OrderExpense, 'payableBillId'>): SupplierBill | undefined {
  if (!e.payableBillId) return undefined;
  const bill = ((root as MistState & { payables?: { bills: SupplierBill[] } }).payables?.bills || []).find(b => b.id === e.payableBillId);
  return bill && bill.state !== 'void' ? bill : undefined;
}
export const activeExpenses = (root: MistState) => orderExpenses(root).filter(e => !e.voided);

function parseNonNegativeDecimal(value: number): { digits: bigint; scale: number } {
  const match = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(String(value));
  if (!match) fail('分摊权重须为非负有限数值');
  const intPart = match![1], fracPart = match![2] ?? '', exp = match![3] ? Number(match![3]) : 0;
  if (!Number.isSafeInteger(exp)) fail('分摊权重超出支持范围');
  const raw = (intPart + fracPart).replace(/^0+/, '');
  if (!raw) return { digits: BigInt(0), scale: 0 };
  const netExp = exp - fracPart.length;
  if (netExp >= 0) {
    if (netExp > 308) fail('分摊权重超出支持范围');
    return { digits: BigInt(raw) * (BigInt(10) ** BigInt(netExp)), scale: 0 };
  }
  const trim = raw.match(/0+$/)?.[0].length ?? 0;
  const sig = trim ? raw.slice(0, -trim) : raw;
  const scale = -netExp - trim;
  if (scale <= 0) return { digits: BigInt(sig) * (BigInt(10) ** BigInt(-scale)), scale: 0 };
  if (scale > 324) fail('分摊权重超出支持范围');
  return { digits: BigInt(sig), scale };
}

/** 币种折算人民币（分，BigInt half-up）：优先复用 fxCnyMinor，多小数/超 6 位加权报价汇率退回 BigInt 定点乘除。 */
export function fxMinorBig(minor: bigint, rate: number): bigint {
  if (minor === BigInt(0)) return BigInt(0);
  if (rate === 1) return minor;
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) fail('汇率无效');
  const rateStr = String(rate);
  if (minor <= MAX_SAFE_BIG && minor >= -MAX_SAFE_BIG && /^\d{1,6}(\.\d{1,6})?$/.test(rateStr)) {
    return BigInt(fxCnyMinor(Number(minor), rateStr));
  }
  const { digits, scale } = parseNonNegativeDecimal(rate);
  if (scale === 0) return minor * digits;
  return roundHalfUpDivBig(minor * digits, BigInt(10) ** BigInt(scale));
}

/** 百分比加成（分，BigInt half-up）：base × percent / 100，消除浮点半进位漂移。 */
function mulPercentMinorBig(base: bigint, percent: number): bigint {
  if (base === BigInt(0) || percent === 0) return BigInt(0);
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0) fail('加成比例无效');
  const { digits, scale } = parseNonNegativeDecimal(percent);
  return roundHalfUpDivBig(base * digits, BigInt(10) ** BigInt(scale + 2));
}

function splitMinorBig(total: bigint, weights: bigint[]): bigint[] {
  const sum = weights.reduce((n, w) => n + w, BigInt(0));
  if (sum <= BigInt(0)) return fail('分摊依据合计为 0，请换一种分摊口径');
  const base: bigint[] = [];
  const rem: Array<{ i: number; r: bigint }> = [];
  let used = BigInt(0);
  for (let i = 0; i < weights.length; i++) {
    const num = total * weights[i];
    const q = num / sum;
    base.push(q);
    used += q;
    rem.push({ i, r: num % sum });
  }
  let rest = total - used;
  rem.sort((a, b) => (a.r === b.r ? a.i - b.i : b.r > a.r ? 1 : -1));
  for (const { i } of rem) {
    if (rest <= BigInt(0)) break;
    base[i] += BigInt(1);
    rest -= BigInt(1);
  }
  return base;
}

/** 最大余数法把 total（分）按权重分到各项，使用 BigInt 精确计算，合计严格等于 total。 */
export function splitMinor(total: number, weights: number[]): number[] {
  if (!Number.isSafeInteger(total) || total < 0) fail('分摊总额须为非负安全整数（分）');
  if (!weights.every(w => typeof w === 'number' && Number.isFinite(w) && w >= 0)) fail('分摊权重须为非负有限数值');
  const parsed = weights.map(parseNonNegativeDecimal);
  const maxScale = parsed.reduce((m, p) => Math.max(m, p.scale), 0);
  const scaled = parsed.map(p => p.scale === maxScale ? p.digits : p.digits * (BigInt(10) ** BigInt(maxScale - p.scale)));
  return splitMinorBig(BigInt(total), scaled).map(v => Number(v));
}

function terminatedOrderLabel(order: MistState['orders'][number]): string {
  return order.governance?.status === 'cancelled' ? '已取消订单' : '已作废订单';
}

/** 某票出运里每个订单的分摊依据：体积、毛重来自装箱单；货值 = 出运数量 × 订单行单价（订单币种）；件数 = 出运数量。 */
export function shipmentOrderBases(root: MistState, shipmentId: string) {
  const shipment = (root.fulfillment?.shipments || []).find(s => s.id === shipmentId);
  if (!shipment) return fail('出运不存在或不可见', 'NOT_FOUND');
  const packings = (root.fulfillment?.packing || []).filter(p => p.shipmentId === shipmentId);
  const countedPackings = new Set<string | typeof packings[number]>();
  const rows = new Map<string, { orderId: string; volume: number; weight: number; value: number; quantity: number; currency: string }>();
  for (const line of shipment.lines) {
    const order = root.orders.find(o => o.id === line.orderId); if (!order) continue;
    if (isOrderTerminated(order)) return fail(`${terminatedOrderLabel(order)} ${order.code || order.id} 不能参与费用分摊`, 'PRECONDITION');
    const ol = root.orderLines.find(l => l.id === line.lineId);
    if (!ol) return fail(`出运明细对应的订单条目 ${line.lineId} 不存在`, 'DATA_INVALID');
    if (typeof ol.price !== 'number' || !Number.isFinite(ol.price) || ol.price < 0) return fail(`订单条目 ${ol.style || ol.id} 缺少有效单价，无法按货值核算`, 'DATA_INVALID');
    const row = rows.get(order.id) ?? { orderId: order.id, volume: 0, weight: 0, value: 0, quantity: 0, currency: order.currency };
    row.quantity = Math.round((row.quantity + line.quantity) * 10000) / 10000; row.value += lineAmountMinor(line.quantity, ol.price);
    const lineProdId = line.productionId || '';
    for (const p of packings) {
      if (p.lineId !== line.lineId) continue;
      const packingProdId = p.productionId || '';
      if (packingProdId && packingProdId !== lineProdId) continue;
      const packingKey = p.id || p;
      if (countedPackings.has(packingKey)) continue;
      countedPackings.add(packingKey);
      if (typeof p.volume !== 'number' || !Number.isFinite(p.volume) || p.volume < 0) return fail(`装箱单 ${p.carton || p.id || line.lineId} 体积无效`, 'DATA_INVALID');
      if (typeof p.grossWeight !== 'number' || !Number.isFinite(p.grossWeight) || p.grossWeight < 0) return fail(`装箱单 ${p.carton || p.id || line.lineId} 毛重无效`, 'DATA_INVALID');
      row.volume = Math.round((row.volume + p.volume) * 10000) / 10000;
      row.weight = Math.round((row.weight + p.grossWeight) * 10000) / 10000;
    }
    rows.set(order.id, row);
  }
  return { shipment, rows: [...rows.values()] };
}

function orderBases(root: MistState, orderIds: string[]) {
  return orderIds.map(id => {
    const order = root.orders.find(o => o.id === id); if (!order) return fail('订单不存在或不可见', 'NOT_FOUND');
    if (isOrderTerminated(order!)) return fail(`${terminatedOrderLabel(order!)} ${order!.code || order!.id} 不能分摊费用`, 'PRECONDITION');
    return { orderId: order!.id, volume: 0, weight: 0, value: mistMoneyMinor(order!.amount), quantity: order!.qty, currency: order!.currency };
  });
}

function allocate(root: MistState, p: OrderCostCommand & { type: 'cost.expense.register' } extends { payload: infer P } ? P : never, totalMinor: number, basis: AllocationBasis) {
  if (p.orderIds !== undefined) {
    if (!Array.isArray(p.orderIds) || p.orderIds.some(id => typeof id !== 'string' || !id.trim())) fail('订单列表格式无效');
    if (p.orderIds.length > 100) fail('单笔费用最多分摊至 100 张订单');
  }
  if (p.manual !== undefined) {
    if (!Array.isArray(p.manual) || p.manual.some(m => !isRecord(m) || typeof m.orderId !== 'string' || !m.orderId.trim())) fail('手工分摊明细格式无效');
    if (p.manual.length > 200) fail('手工分摊明细最多 200 条');
  }
  const bases = p.scope === 'shipment' ? shipmentOrderBases(root, String(p.shipmentId || '')).rows : orderBases(root, [...new Set(p.orderIds || [])]);
  if (!bases.length) fail(p.scope === 'shipment' ? '这票出运没有订单明细' : '请至少选择一个订单');
  if (p.scope === 'orders' && (basis === 'volume' || basis === 'weight')) fail('按订单登记时不能按体积或毛重分摊，请改按出运登记');
  if (basis === 'value' && new Set(bases.map(b => b.currency)).size > 1) fail('所涉订单币种不同，不能按货值分摊，请改按体积、件数或手工指定');
  const code = (id: string) => root.orders.find(o => o.id === id)!.code;
  if (basis === 'manual') {
    const manual = new Map<string, number | string>();
    for (const m of p.manual || []) {
      const oid = m.orderId;
      if (manual.has(oid)) fail('手工分摊中存在重复订单，请合并为一行');
      manual.set(oid, m.amount);
    }
    const shareRows = bases.map(b => { const v = manual.get(b.orderId); const minor = v === undefined || v === '' ? 0 : mistMoneyMinor(v as number); if (minor < 0) fail('分摊金额不能为负'); return { orderId: b.orderId, orderCode: code(b.orderId), minor, basisValue: major(minor), amount: major(minor) }; });
    for (const id of manual.keys()) if (!bases.some(b => b.orderId === id)) fail('手工分摊含不属于本次范围的订单');
    const sumBig = shareRows.reduce((n, s) => n + BigInt(s.minor), BigInt(0));
    if (sumBig !== BigInt(totalMinor)) fail(`手工分摊合计 ${fmtMinorBig(sumBig)} 与费用金额 ${major(totalMinor).toFixed(2)} 不一致`);
    return shareRows.filter(s => s.minor > 0).map(({ orderId, orderCode, basisValue, amount }) => ({ orderId, orderCode, basisValue, amount }));
  }
  const key = basis === 'equal' ? null : basis, weights = bases.map(b => key ? b[key] : 1);
  if (key && weights.every(w => !(w > 0))) fail(basis === 'volume' || basis === 'weight' ? `这票出运还没有装箱${basis === 'volume' ? '体积' : '毛重'}，请先录装箱单或换一种口径` : '分摊依据合计为 0，请换一种分摊口径');
  const parts = splitMinor(totalMinor, weights);
  return bases.map((b, i) => ({ orderId: b.orderId, orderCode: code(b.orderId), basisValue: key === 'value' ? major(weights[i]) : Math.round(weights[i] * 10000) / 10000, amount: major(parts[i]) })).filter(s => s.amount > 0);
}

const text = (v: unknown, label: string, max = 200, required = false) => { const s = typeof v === 'string' ? v.trim() : ''; if (required && !s) fail(`请填写${label}`); if (s.length > max) fail(`${label}最多 ${max} 字`); return s; };

export function applyOrderCostCommand(root: MistState, command: OrderCostCommand, c: MistContext): { id: string } {
  if (!command || typeof command.type !== 'string' || !isRecord(command.payload)) fail('操作格式无效');
  const actorId: string = c.actorId?.trim() || fail('需要真实账号', 'FORBIDDEN');
  const r = root as Root;
  const expenses = r.orderCosts?.expenses || [];
  if (command.type === 'cost.expense.void') {
    const p = command.payload as { id: string; reason: string };
    const e = expenses.find(x => x.id === p.id); if (!e) return fail('费用记录不存在', 'NOT_FOUND');
    if (e!.voided) fail('这笔费用已作废', 'CONFLICT');
    const bill = expensePayableBill(root, e!);
    if (bill) fail(`这笔费用已转应付票据 ${bill.code}，请先在应付待办作废该票据`, 'PRECONDITION');
    e!.voided = { at: c.now, actor: c.actorName, reason: text(p.reason, '作废原因', 500, true) };
    return { id: e!.id };
  }
  if (command.type === 'cost.expense.payable') {
    const p = command.payload as { id: string; supplierId: string; invoiceNo?: string; due: string; taxAmount?: number | string; note?: string };
    const e = expenses.find(x => x.id === p.id); if (!e) return fail('费用记录不存在', 'NOT_FOUND');
    if (e!.voided) fail('已作废的费用不能转应付', 'PRECONDITION');
    if (e!.scope === 'shipment' && e!.shipmentId) {
      const ship = (root.fulfillment?.shipments || []).find(s => s.id === e!.shipmentId);
      if (ship?.state === 'cancelled') fail(`已取消的出运 ${ship.code || ship.id} 的费用不能转为应付票据`, 'PRECONDITION');
    }
    for (const sh of e!.shares || []) {
      const ord = root.orders.find(o => o.id === sh.orderId);
      if (ord && isOrderTerminated(ord)) fail(`${terminatedOrderLabel(ord)} ${ord.code || ord.id} 的费用不能转为应付票据`, 'PRECONDITION');
      if (ord && (ord as { governance?: { cancellation?: { status?: string } } }).governance?.cancellation?.status === 'pending') {
        fail(`订单 ${ord.code || ord.id} 取消审批中，费用暂不能转为应付票据`, 'PRECONDITION');
      }
    }
    const linked = expensePayableBill(root, e!); if (linked) fail(`这笔费用已转应付票据 ${linked.code}`, 'CONFLICT');
    const supplier = (root.market?.suppliers || []).find(x => x.id === p.supplierId); if (!supplier) fail('请选择已建档的供应商（货代、报关行等先在供应商管理建档）');
    if ((root.market?.relations || []).some(rel => rel.supplierId === supplier!.id && rel.status === 'archived')) {
      fail('该供应商档案已归档，不能登记新应付票据', 'PRECONDITION');
    }
    const unavailable = supplierUnavailableReason(supplier!, platformBusinessDate(c.now));
    if (unavailable) fail(unavailable, 'PRECONDITION');
    const held = relationHoldReason(root, { supplierId: supplier!.id });
    if (held) fail(held, 'PRECONDITION');
    const invoiceNo = text(p.invoiceNo ?? e!.ref, '发票号', 80, true);
    const existingBills = (root as MistState & { payables?: ReturnType<typeof createPayablesState> }).payables?.bills || [];
    if (existingBills.some(b => b.state === 'open' && b.supplierId === supplier!.id && b.invoiceNo.trim().toLowerCase() === invoiceNo.toLowerCase())) fail(`该供应商的发票号 ${invoiceNo} 已登记过`, 'CONFLICT');
    const due = String(p.due || '').trim();
    if (!due) fail('请填写付款到期日');
    if (!isCalendarDay(due)) fail('付款到期日格式无效');
    if (due < e!.date) fail('到期日不能早于费用日期');
    const taxMinor = p.taxAmount === undefined || p.taxAmount === '' ? 0 : mistMoneyMinor(p.taxAmount as number);
    if (taxMinor < 0 || taxMinor > mistMoneyMinor(e!.amount)) fail('税额须在 0 与费用金额之间');
    if (taxMinor === mistMoneyMinor(e!.amount)) fail('税额必须小于费用金额');
    if (taxMinor > 0 && e!.currency !== 'CNY') fail('仅人民币费用票据可登记中国增值税进项税额，外币费用税额须为 0');
    if (existingBills.length >= 20000) fail('应付票据台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
    const payables = ((root as MistState & { payables?: ReturnType<typeof createPayablesState> }).payables ||= createPayablesState());
    const id = c.id();
    const bill: SupplierBill = { id, code: nextPayableCode('AP', payables.bills, c.now), supplierId: supplier!.id, supplier: supplier!.name, invoiceNo, invoiceDate: e!.date, currency: e!.currency, amount: e!.amount, taxAmount: major(taxMinor), taxRate: '', ...(taxMinor === 0 ? { invoiceType: 'other' as const } : {}), lines: [], terms: [], due, dueBasis: `费用台账 ${e!.code}（${EXPENSE_CATEGORIES[e!.category]}）`, fileIds: [], note: text(p.note, '备注', 500), state: 'open', registeredAt: c.now, registeredBy: c.actorName, expenseId: e!.id };
    payables.bills.push(bill); e!.payableBillId = id;
    root.events.unshift({ id: c.id(), entityType: 'payable', entityId: id, actor: c.actorName, at: c.now, text: `费用 ${e!.code} 转应付票据 ${bill.code}（${supplier!.name} · ${e!.amount} ${e!.currency}）`, fileIds: [] });
    return { id };
  }
  if (command.type !== 'cost.expense.register') return fail('未知操作');
  const p = command.payload as OrderCostCommand & { type: 'cost.expense.register' } extends { payload: infer P } ? P : never;
  const category = String(p.category) as ExpenseCategory; if (!Object.prototype.hasOwnProperty.call(EXPENSE_CATEGORIES, category)) fail('请选择费用类别');
  const basis = String(p.basis) as AllocationBasis; if (!Object.prototype.hasOwnProperty.call(ALLOCATION_BASES, basis)) fail('请选择分摊口径');
  if (p.scope !== 'shipment' && p.scope !== 'orders') fail('请选择按出运或按订单登记');
  const date = String(p.date || '').trim();
  if (!date) fail('请填写费用日期');
  if (!isCalendarDay(date)) fail('费用日期格式无效');
  if (date > platformBusinessDate(c.now)) fail('费用日期不能晚于今天');
  const currency = String(p.currency || '').toUpperCase(); if (!/^[A-Z]{3}$/.test(currency)) fail('请选择币种');
  const totalMinor = mistMoneyMinor(p.amount as number); if (!(totalMinor > 0)) fail('费用金额须大于 0');
  let shipmentCode: string | undefined;
  if (p.scope === 'shipment') {
    const s = (root.fulfillment?.shipments || []).find(x => x.id === p.shipmentId) || fail('出运不存在或不可见', 'NOT_FOUND');
    if (s.state === 'cancelled') fail('已取消的出运不能登记费用');
    shipmentCode = s.code;
  }
  const shares = allocate(root, p, totalMinor, basis);
  const year = date.slice(0, 4);
  const existingExpenses = r.orderCosts?.expenses ?? [];
  if (existingExpenses.length >= 20000) throw new MistCommandError('LIMIT_EXCEEDED', '订单费用记录数量已达上限（20000）', 409);
  const vendor = text(p.vendor, '收款方'), ref = text(p.ref, '发票/单据号', 80), note = text(p.note, '备注', 500);
  const row: OrderExpense = { id: c.id(), code: nextSerialCode(`FY-${year}-`, existingExpenses.map(e => e.code), 4), category, vendor, ref, date, currency, amount: major(totalMinor), note,
    scope: p.scope, ...(p.scope === 'shipment' ? { shipmentId: p.shipmentId, shipmentCode } : {}), basis, shares, createdAt: c.now, createdBy: c.actorName, createdById: actorId };
  r.orderCosts = r.orderCosts || { expenses: [] };
  r.orderCosts.expenses.unshift(row);
  return { id: row.id };
}

/* ---------------- 订单实际核算 ---------------- */
export type OrderCostLine = { key: string; label: string; currency: string; amount: number; cny: number | null; estimated?: boolean; note?: string; fx?: FxResolved };
export type OrderActualCost = {
  orderId: string; code: string; customer: string; currency: string;
  /** Documentary credits already included in actual-FX net revenue; never summed twice. */
  includedCredits?:OrderCostLine[];
  revenue: OrderCostLine[]; purchases: OrderCostLine[]; expenses: OrderCostLine[]; rebate: { expected: number; approved: number; received: number; used: number };
  revenueCny: number | null; purchaseCny: number | null; expenseCny: number | null; marginEx: number | null; marginIn: number | null; rateIn: number | null;
  /** nocost：对外订单还没有已批准采购，成本不全，不算毛利也不进合计；pendingPurchases 为未批准（草稿 / 待审）采购数。 */
  estimated: boolean; missing: string[]; status: 'ok' | 'norate' | 'nocost'; pendingPurchases: number;
  /** 内部订单：金额是预算，不计对外收入、毛利或出口退税；只核算实际成本（costCny）。 */
  internal: boolean; costCny: number | null;
  /** 纯内销订单：收入与可抵扣专票成本按双边不含税核算，不适用出口退税。 */
  domestic?: boolean;
  /** 关联已批准采购合同单价被权限脱敏且尚未完成最终结算：成本与毛利不得按 0 暂估。 */
  costMasked?: boolean;
  /**
   * ord39 跨组供布（用户 2026-11-02 定案）：面料组按本组成本 + 约定加成定内部价交给成衣组。
   * 成衣订单的内部面料成本按内部价计；面料订单记内部收入（按内部价）与内部利润。没有约定加成时按成本价，内部收入、利润为空。
   */
  internalSale?: { revenueCny: number; profitCny: number; markupPercent: number } | null;
};
/** 单个订单的实际核算；金额单位为元，人民币按 basis 口径折算。 */
export function orderActualCost(root: MistState, orderId: string, basis: FxBasis, month: string, asOf: string,materialCostBasis?:ReadonlyArray<InternalFabricCostBasis>|null,claimCostBasis?:ReadonlyArray<OrderClaimCostBasis>|null): OrderActualCost {
  const order = root.orders.find(o => o.id === orderId); if (!order) return fail('订单不存在或不可见', 'NOT_FOUND');
  const o = order!, internal = o.governance?.contract.kind === 'internal', domestic = !internal && isDomesticOrder(o), rates = new Map<string, FxResolved | undefined>();
  const rateOf = (cur: string) => { if (cur === 'CNY') return { rate: 1, label: '人民币', estimated: false } as FxResolved; if (!rates.has(cur)) rates.set(cur, fxRateFor(root, cur, basis, { month, asOf, orderId })); return rates.get(cur); };
  const tracked = new Map<OrderCostLine, { amountMinor: bigint; cnyMinor: bigint | null }>();
  const recordLine = (row: OrderCostLine, amountMinor: bigint, cnyMinor: bigint | null): OrderCostLine => {
    tracked.set(row, { amountMinor, cnyMinor });
    return row;
  };
  const lineBig = (key: string, label: string, currency: string, minorBig: bigint, extra: Partial<OrderCostLine> = {}): OrderCostLine => {
    const r = rateOf(currency);
    const cnyBig = r ? fxMinorBig(minorBig, r.rate) : null;
    return recordLine(
      { key, label, currency, amount: majorBig(minorBig), cny: cnyBig === null ? null : majorBig(cnyBig), ...(r && currency !== 'CNY' ? { fx: { ...r } } : {}), ...extra, ...(r?.estimated ? { estimated: true } : {}) },
      minorBig,
      cnyBig,
    );
  };
  const line = (key: string, label: string, currency: string, minor: number, extra: Partial<OrderCostLine> = {}): OrderCostLine => lineBig(key, label, currency, BigInt(minor), extra);
  // 收入：已确认销售发票（纯内销含税国内发票按不含税金额计入收入）；未开票部分按合同暂估
  const invoices = internal ? [] : root.invoices.filter(i => i.orderId === orderId && isRecognizedMistInvoice(i));
  const invoiceRevenueMinor = (i: typeof invoices[number]) => {
    const grossMinor = mistMoneyMinor(i.amount);
    if (!domestic || !isDomesticVatInvoice(i)) return { minor: grossMinor, taxExcluded: false };
    const taxAmount = i.taxAmount;
    if (typeof taxAmount !== 'number' || !Number.isFinite(taxAmount) || taxAmount < 0) {
      throw new MistCommandError('DATA_INVALID', `国内增值税发票 ${i.code} 缺少有效税额，无法核算不含税收入`);
    }
    if (!(taxAmount > 0)) return { minor: grossMinor, taxExcluded: false };
    const taxMinor = Math.min(grossMinor, mistMoneyMinor(taxAmount));
    return { minor: grossMinor - taxMinor, taxExcluded: taxMinor > 0 };
  };
  const revenue: OrderCostLine[] = invoices.map(i => {
    const { minor, taxExcluded } = invoiceRevenueMinor(i);
    return line('inv:' + i.id, `发票 ${i.code}`, i.currency, minor, taxExcluded ? { note: '不含税收入（已扣除销项税）' } : {});
  });
  // 有效开票更正（红冲）直接冲减销售收入；纯内销含税发票红冲按发票累计拆分并末笔轧差，与月度凭证 6001 收入逐分对齐。
  for (const i of invoices) {
    const corrections = (i.writeoffs || []).filter(w => !w.reversed && w.kind === 'correction');
    if (!corrections.length) continue;
    const tracker = domestic && isDomesticVatInvoice(i)
      ? createDomesticInvoiceAdjustmentTracker(i, `国内增值税发票 ${i.code} 缺少有效税率，无法核算红冲不含税收入`)
      : null;
    for (const w of corrections) {
      const woMinor = mistMoneyMinor(w.amount);
      const woNetMinor = tracker ? tracker.next(woMinor).netMinor : woMinor;
      revenue.push(line('wo:' + w.id, `${i.code} ${WRITEOFF_LABEL[w.kind]}`, w.currency || i.currency, -woNetMinor, { note: w.reason }));
    }
  }
  const claimLines=internal?[]:orderClaimCostLines(root,orderId,claimCostBasis),credits=claimLines.filter(row=>row.kind==='credit');
  const invoicedSame = invoices.filter(i => i.currency === o.currency).reduce((n, i) => n + BigInt(mistMoneyMinor(i.amount)), BigInt(0)), rest = BigInt(mistMoneyMinor(o.amount)) - invoicedSame;
  if (!internal && rest > BigInt(0)) revenue.push(lineBig('rev:rest', invoices.length ? '未开票部分（按合同暂估）' : '合同金额（尚未开票，暂估）', o.currency, rest, { estimated: true }));
  let includedCredits:OrderCostLine[]=[];
  const creditRows=credits.map(credit=>line(credit.key,credit.label,credit.currency,-mistMoneyMinor(credit.amount)));
  revenue.push(...creditRows);
  if (!internal && basis === 'actual' && o.currency !== 'CNY') {
    const same=revenue.filter(row=>row.currency===o.currency),totalBig=same.reduce((sum,row)=>sum+(tracked.get(row)?.amountMinor ?? (row.amount<0?-BigInt(mistMoneyMinor(-row.amount)):BigInt(mistMoneyMinor(row.amount)))),BigInt(0));
    if(totalBig<BigInt(0))fail('客户贷项超过本币种销售收入');
    const totalAmount = majorBig(totalBig), total = Number(totalBig);
    const sameCredits = credits.filter(row => row.currency === o.currency);
    const creditMinorBig = sameCredits.reduce((sum, row) => sum + BigInt(mistMoneyMinor(row.amount)), BigInt(0));
    const gross = creditMinorBig > BigInt(0) ? fxOrderActual(root, { id: o.id, currency: o.currency, amount: majorBig(totalBig + creditMinorBig) }, month, asOf) : undefined;
    let act=fxOrderActual(root,{id:o.id,currency:o.currency,amount:totalAmount},month,asOf);
    // Historical gross receipts may exceed sales after a credit. Limit the
    // recognised settled portion to net sales, retaining its actual weighted FX.
    if(act&&BigInt(act.settledMinor)>totalBig){const cnyBig=roundHalfUpDivBig(BigInt(act.settledCnyMinor)*totalBig,BigInt(act.settledMinor));majorBig(cnyBig);const cny=Number(cnyBig);act={...act,cnyMinor:cny,settledMinor:total,settledCnyMinor:cny,estimatedMinor:0,estimated:false,rate:total?cny/total:0};}
    revenue.splice(0,revenue.length,...revenue.filter(row=>row.currency!==o.currency));
    if(act)rates.delete(o.currency);else rates.set(o.currency,undefined);
    if(act?.settledMinor)revenue.push(recordLine({key:'rev:settled',label:`已收已结汇（结汇实际汇率 ${act.settledRate}）`,currency:o.currency,amount:major(act.settledMinor),cny:major(act.settledCnyMinor)},BigInt(act.settledMinor),BigInt(act.settledCnyMinor)));
    if(!act||act.estimatedMinor){
      const unAmt=act?BigInt(act.estimatedMinor):totalBig;
      const unCny=act?BigInt(act.cnyMinor)-BigInt(act.settledCnyMinor):null;
      revenue.push(recordLine({key:'rev:unsettled',label:act?`未结汇（按 ${act.period!.month} 月末 ${act.period!.rate} 暂估）`:`未结汇（缺 ${month} 及以前的月末汇率）`,currency:o.currency,amount:majorBig(unAmt),cny:unCny===null?null:majorBig(unCny),estimated:true},unAmt,unCny));
    }
    // Retain the original credit sources separately from the net FX segments.
    // Their cash refunds/applications are settlements, not another income loss.
    const delta = gross && act ? BigInt(act.cnyMinor) - BigInt(gross.cnyMinor) : null;
    const absDelta = delta === null ? null : (delta < BigInt(0) ? -delta : delta);
    const deltaSign = delta !== null && delta < BigInt(0) ? BigInt(-1) : BigInt(1);
    const parts = absDelta === null || !sameCredits.length || creditMinorBig <= BigInt(0)
      ? null
      : splitMinorBig(absDelta, sameCredits.map(credit => BigInt(mistMoneyMinor(credit.amount))));
    includedCredits = sameCredits.map((credit, index) => {
      const part = parts ? (parts[index] === BigInt(0) ? BigInt(0) : deltaSign * parts[index]) : null;
      return {
        key: credit.key,
        label: credit.label,
        currency: credit.currency,
        amount: -credit.amount,
        cny: part === null ? null : majorBig(part),
        ...(absDelta !== null && creditMinorBig > BigInt(0) ? { fx: { rate: Number(absDelta) / Number(creditMinorBig), label: '原收入折减', estimated: !!gross?.estimatedMinor } } : {}),
        estimated: !!gross?.estimatedMinor,
      };
    });
  }
  for(const recovery of claimLines.filter(row=>row.kind==='recovery'))revenue.push(line(recovery.key,recovery.label,recovery.currency,mistMoneyMinor(recovery.amount)));
  // 采购：已入账（非暂挂）到票金额 − 索赔扣款；未到票或暂挂未入账按合同暂估
  const bills = (root.payables?.bills || []).filter(b => b.state !== 'void' && !billHeld(b)), deductions = (root.payables?.deductions || []).filter(d => !d.reversed);
  const billLinePartition = (b: SupplierBill, totalBig: bigint, allocTotal: bigint): Map<string, bigint> => {
    if (allocTotal <= BigInt(0)) return new Map();
    const groups = new Map<string, bigint>();
    let lineSum = BigInt(0);
    for (const l of b.lines) {
      const amt = BigInt(mistMoneyMinor(l.amount));
      if (amt <= BigInt(0)) continue;
      const key = l.purchaseId || '';
      groups.set(key, (groups.get(key) ?? BigInt(0)) + amt);
      lineSum += amt;
    }
    const keys = [...groups.keys()];
    if (!keys.length) return new Map();
    const weights = keys.map(k => groups.get(k)!);
    if (totalBig > lineSum) weights.push(totalBig - lineSum);
    const parts = splitMinorBig(allocTotal, weights);
    const out = new Map<string, bigint>();
    keys.forEach((k, idx) => {
      out.set(k, parts[idx]);
    });
    return out;
  };
  const billTaxCache = new Map<string, Map<string, bigint>>(), billDedCache = new Map<string, Map<string, bigint>>();
  const purchases: OrderCostLine[] = [];
  let costMasked = false;
  const markupOwn = internal ? o.governance?.contract.internalSupply?.markupPercent : undefined;
  let internalRevenueMinor = BigInt(0), internalProfitMinor = BigInt(0);
  const transferMissing = new Set<string>();
  let transferEstimated = false;
  for (const p of (root.fulfillment?.purchases || []).filter(p => !p.cancellation && p.state === 'approved')) {
    const isOwnPurchase = p.orderId === orderId;
    const sourceOrder = isOwnPurchase ? o : root.orders.find(ord => ord.id === p.orderId);
    const hasInternalSupply = Boolean(sourceOrder?.governance?.contract.internalSupply);
    if (!isOwnPurchase && !hasInternalSupply) continue;
    const hasDomesticTarget = Boolean(
      markupOwn
      && isOwnPurchase
      && root.orders.some(t => t.id !== orderId && t.governance?.contract.kind !== 'internal' && isDomesticOrder(t)),
    );
    let billedGross = BigInt(0), billedCostNetVat = BigInt(0), deducted = BigInt(0), billedVatDeducted = false;
    for (const b of bills) {
      const mine = b.lines.filter(l => l.purchaseId === p.id).reduce((n, l) => n + BigInt(mistMoneyMinor(l.amount)), BigInt(0));
      if (mine === BigInt(0)) continue;
      billedGross += mine; const total = mistMoneyMinor(b.amount), totalBig = BigInt(total);
      if ((domestic || hasDomesticTarget) && b.invoiceType === 'vat-special' && !b.taxMasked && total) {
        if (typeof b.taxAmount !== 'number' || !Number.isFinite(b.taxAmount) || b.taxAmount < 0) {
          throw new MistCommandError('DATA_INVALID', `增值税专票 ${b.code} 缺少有效税额，无法核算不含税成本`);
        }
        if (b.taxAmount > 0) {
          let taxMap = billTaxCache.get(b.id);
          if (!taxMap) { taxMap = billLinePartition(b, totalBig, BigInt(mistMoneyMinor(b.taxAmount))); billTaxCache.set(b.id, taxMap); }
          const rawTaxShare = taxMap.get(p.id) ?? BigInt(0);
          const clampedTaxShare = rawTaxShare > BigInt(0) ? rawTaxShare : BigInt(0);
          const inputTaxShare = mine < clampedTaxShare ? mine : clampedTaxShare;
          billedCostNetVat += mine - inputTaxShare;
          if (domestic && inputTaxShare > BigInt(0)) billedVatDeducted = true;
        } else {
          billedCostNetVat += mine;
        }
      } else {
        billedCostNetVat += mine;
      }
      if (total) {
        let dedMap = billDedCache.get(b.id);
        if (!dedMap) {
          const dedTotal = deductions.filter(d => d.billId === b.id).reduce((n, d) => n + BigInt(mistMoneyMinor(d.amount)), BigInt(0));
          dedMap = billLinePartition(b, totalBig, dedTotal);
          billDedCache.set(b.id, dedMap);
        }
        deducted += dedMap.get(p.id) ?? BigInt(0);
      }
    }
    const billedCost = domestic ? billedCostNetVat : billedGross;
    const settlements = root.payables?.settlements?.filter(s => s.purchaseId === p.id && s.state === 'confirmed') || [];
    // 已确认最终结算（含短交结案的零数量最终结算）后合同已按实际关闭：成本以已确认结算金额为准，不再暂估未交部分。
    const finalSettled = settlements.some(s => s.final);
    const priceMasked = Boolean((p as { priceMasked?: boolean }).priceMasked);
    const maskedForOrder = !finalSettled && priceMasked && (isOwnPurchase || internalFabricCostShare(root, p.id, orderId, 100, materialCostBasis) > 0);
    if (maskedForOrder) costMasked = true;
    const contract = finalSettled
      ? settlements.reduce((sum, s) => sum + BigInt(settlementNetMinor(s)), BigInt(0))
      : priceMasked
        ? BigInt(0)
        : (() => {
            const dedSum = settlements.reduce((sum, s) => sum + BigInt(settlementDeductionMinor(s)), BigInt(0));
            const poAmt = BigInt(purchaseLineAmountMinor(p.quantity, p.price));
            return poAmt > dedSum ? poAmt - dedSum : BigInt(0);
          })();
    // Staged fabric costs read as 坯布 + 染整 on the same item, so both stages are named on their cost lines.
    const stage = p.domain === 'fabric' ? p.kind === 'processing' ? p.stageTerms?.intermediate ? '前道加工 ' : '染整加工 ' : p.materialKind === 'greige' ? '坯布 ' : '' : '';
    const unbilled = contract > billedGross ? contract - billedGross : BigInt(0), share = (minor: bigint) => internalFabricCostShare(root, p.id, orderId, safeMinorNum(minor), materialCostBasis), suffix = isOwnPurchase ? '' : ' 内部面料';
    const sharedBilledCost = share(billedCost), sharedDeducted = share(deducted), sharedUnbilled = share(unbilled);
    if (sharedBilledCost) purchases.push(line('pur:' + p.id, `${stage}${p.code} ${p.supplier}${suffix} 已到票`, p.currency, sharedBilledCost, billedVatDeducted ? { note: '不含税成本（已扣除可抵扣进项税）' } : {}));
    if (sharedDeducted) purchases.push(line('ded:' + p.id, `${p.code}${suffix} 供应商索赔扣款`, p.currency, -sharedDeducted));
    if (sharedUnbilled) purchases.push(line('est:' + p.id, `${stage}${p.code} ${p.supplier}${suffix} 未到票（按合同暂估）`, p.currency, sharedUnbilled, { estimated: true, ...(domestic ? { note: '含税暂估' } : {}) }));
    // ord39：本单使用的内部面料按内部价计成本，加成部分记为面料组的内部利润。
    const markup = !isOwnPurchase ? sourceOrder?.governance?.contract.internalSupply?.markupPercent : undefined;
    if (markup) { const baseBig = BigInt(sharedBilledCost) - BigInt(sharedDeducted) + BigInt(sharedUnbilled), extraBig = mulPercentMinorBig(baseBig, markup); if (extraBig !== BigInt(0)) purchases.push(lineBig('mk:' + p.id, `${p.code} 内部面料加成 ${markup}%（面料组利润）`, p.currency, extraBig, { estimated: sharedUnbilled > 0 })); }
    if (markupOwn && isOwnPurchase) for (const target of root.orders.filter(t => t.id !== orderId)) {
      // Mirror the recipient's cost components (including domestic VAT-special net-of-input-tax basis)
      // and per-line FX rounding exactly so fabric internalSale matches garment internal fabric cost + markup.
      const targetDomestic = target.governance?.contract.kind !== 'internal' && isDomesticOrder(target);
      const targetShare = (minor: bigint) => internalFabricCostShare(root, p.id, target.id, safeMinorNum(minor), materialCostBasis);
      const targetBilled = targetShare(targetDomestic ? billedCostNetVat : billedGross), targetDeducted = targetShare(deducted), targetUnbilled = targetShare(unbilled);
      const parts = [BigInt(targetBilled), -BigInt(targetDeducted), BigInt(targetUnbilled)];
      const extra = mulPercentMinorBig(parts.reduce((n, v) => n + v, BigInt(0)), markupOwn);
      if (![...parts, extra].some(v => v !== BigInt(0))) continue;
      const rate = p.currency === 'CNY' ? { rate: 1, estimated: false } : fxRateFor(root, p.currency, basis, { month, asOf, orderId: target.id });
      if (!rate) { transferMissing.add(p.currency); continue; }
      internalRevenueMinor += [...parts, extra].reduce((n, v) => n + fxMinorBig(v, rate.rate), BigInt(0));
      internalProfitMinor += fxMinorBig(extra, rate.rate);
      transferEstimated ||= !!rate.estimated || targetUnbilled > 0;
    }
  }
  const expenses: OrderCostLine[] = [];
  for (const e of activeExpenses(root)) for (const s of e.shares.filter(s => s.orderId === orderId))
    expenses.push(line('exp:' + e.id, `${e.code} ${EXPENSE_CATEGORIES[e.category]}${e.shipmentCode ? ` · ${e.shipmentCode}` : ''}（${ALLOCATION_BASES[e.basis]}）`, e.currency, mistMoneyMinor(s.amount), { note: e.vendor }));
  // 客户汇款被银行扣费的短收与尾差/坏账核销：收入仍按发票，扣费及尾差/坏账计入本单费用。
  for (const i of invoices) {
    for (const c of (i.bankCharges || []).filter(c => !c.reversed))
      expenses.push(line('bank:' + c.id, `${i.code} 客户汇款银行扣费`, c.currency || i.currency, mistMoneyMinor(c.amount), { note: c.reason }));
    for (const w of (i.writeoffs || []).filter(w => !w.reversed && (w.kind === 'difference' || w.kind === 'badDebt')))
      expenses.push(line('wo:' + w.id, `${i.code} ${WRITEOFF_LABEL[w.kind]}`, w.currency || i.currency, mistMoneyMinor(w.amount), { note: w.reason }));
  }
  // 内部订单与纯内销订单没有出口销售，不计出口退税（其采购票据的退税不归属本单）。
  const rebateRaw = internal || domestic ? { expected: 0, approved: 0, received: 0 } : orderRebate(root as never, orderId), used = internal || domestic ? 0 : orderRebateEffective(root as never, orderId);
  const sumBig = (rows: OrderCostLine[]): bigint | null => {
    let total = BigInt(0);
    for (const r of rows) {
      const entry = tracked.get(r);
      const cnyBig = entry
        ? entry.cnyMinor
        : (r.cny === null ? null : (r.cny < 0 ? -BigInt(mistMoneyMinor(-r.cny)) : BigInt(mistMoneyMinor(r.cny))));
      if (cnyBig === null) return null;
      total += cnyBig;
    }
    return total;
  };
  const rv = sumBig(revenue), pc = costMasked ? null : sumBig(purchases), ex = sumBig(expenses);
  const missing = [...new Set([...rates.entries()].filter(([, r]) => !r).map(([cur]) => cur).concat([...transferMissing]))], status: OrderActualCost['status'] = missing.length ? 'norate' : !internal && !costMasked && !purchases.length ? 'nocost' : 'ok';
  const pendingPurchases = (root.fulfillment?.purchases || []).filter(p => p.orderId === orderId && !p.cancellation && (p.state === 'draft' || p.state === 'pending')).length;
  const cost = !costMasked && status === 'ok' && pc !== null && ex !== null ? pc + ex : null;
  const marginEx = internal || costMasked ? null : status === 'ok' && rv !== null && cost !== null ? rv - cost : null, marginIn = marginEx === null ? null : marginEx + BigInt(mistMoneyMinor(used));
  // Internal revenue is separate from external sales/margins; never add it to company sales.
  const internalSale: OrderActualCost['internalSale'] = !costMasked && markupOwn && status === 'ok' && internalRevenueMinor !== BigInt(0)
    ? { revenueCny: majorBig(internalRevenueMinor), profitCny: majorBig(internalProfitMinor), markupPercent: markupOwn } : null;
  return { orderId, code: o.code, customer: o.customer, currency: o.currency, revenue, includedCredits, purchases, expenses, rebate: { ...rebateRaw, used },
    revenueCny: rv === null ? null : majorBig(rv), purchaseCny: pc === null ? null : majorBig(pc), expenseCny: ex === null ? null : majorBig(ex),
    marginEx: marginEx === null ? null : majorBig(marginEx), marginIn: marginIn === null ? null : majorBig(marginIn), rateIn: marginIn === null || rv === null || rv <= BigInt(0) ? null : Number(marginIn) / Number(rv),
    estimated: transferEstimated || [...revenue, ...purchases].some(r => r.estimated) || [...rates.values()].some(r => r?.estimated), missing, status, pendingPurchases,
    internal, ...(domestic ? { domestic: true } : {}), ...(costMasked ? { costMasked: true } : {}), costCny: cost === null ? null : majorBig(cost), internalSale };
}

/**
 * 订单收入的发票口径拆分（管理汇总用）：已开票 = 本单有效销售发票金额（纯内销含税国内发票按不含税计）；未开票 = 订单金额 − 已开票部分。
 * 有效发票沿用 isRecognizedMistInvoice（作废、待财务确认、已驳回不计），折算沿用 fxRateFor 的所选口径，缺汇率不出数、不猜。
 * 只读事实，不改 orderActualCost 的任何已有字段：管理口径的采购成本与毛利仍按 orderActualCost（含未开票暂估）。
 */
export type OrderRevenueSplit = { orderId: string; code: string; currency: string; invoicedCny: number | null; uninvoicedCny: number | null; missing: string[] };
export function orderRevenueSplit(root: MistState, orderId: string, basis: FxBasis, month: string, asOf: string): OrderRevenueSplit {
  const order = root.orders.find(o => o.id === orderId); if (!order) return fail('订单不存在或不可见', 'NOT_FOUND');
  const o = order!, internal = o.governance?.contract.kind === 'internal', domestic = !internal && isDomesticOrder(o), rates = new Map<string, FxResolved | undefined>();
  const rateOf = (cur: string) => { if (cur === 'CNY') return { rate: 1, label: '人民币', estimated: false } as FxResolved; if (!rates.has(cur)) rates.set(cur, fxRateFor(root, cur, basis, { month, asOf, orderId })); return rates.get(cur); };
  const cnyOf = (cur: string, minor: bigint) => { const r = rateOf(cur); return r ? fxMinorBig(minor, r.rate) : null; };
  // 内部订单金额是预算，不计对外收入，也不计在手订单金额。
  const invoices = internal ? [] : root.invoices.filter(i => i.orderId === orderId && isRecognizedMistInvoice(i));
  const invoiceRevenueAdjustments = (i: typeof invoices[number]) => {
    const gross = mistMoneyMinor(i.amount);
    let net = gross;
    if (domestic && isDomesticVatInvoice(i)) {
      const taxAmount = i.taxAmount;
      if (typeof taxAmount !== 'number' || !Number.isFinite(taxAmount) || taxAmount < 0) {
        throw new MistCommandError('DATA_INVALID', `国内增值税发票 ${i.code} 缺少有效税额，无法核算不含税收入`);
      }
      if (taxAmount > 0) net = gross - Math.min(gross, mistMoneyMinor(taxAmount));
    }
    const corrections = (i.writeoffs || []).filter(w => !w.reversed && w.kind === 'correction');
    let correctionGross = BigInt(0);
    let correctionNet = BigInt(0);
    if (corrections.length) {
      const tracker = domestic && isDomesticVatInvoice(i)
        ? createDomesticInvoiceAdjustmentTracker(i, `国内增值税发票 ${i.code} 缺少有效税率，无法核算红冲不含税收入`)
        : null;
      for (const w of corrections) {
        const woMinor = mistMoneyMinor(w.amount);
        const woNetMinor = tracker ? tracker.next(woMinor).netMinor : woMinor;
        correctionGross += BigInt(woMinor);
        correctionNet += BigInt(woNetMinor);
      }
    }
    const netAfter = BigInt(net) - correctionNet;
    const grossAfter = BigInt(gross) - correctionGross;
    return {
      netAfter: netAfter > BigInt(0) ? netAfter : BigInt(0),
      grossAfter: grossAfter > BigInt(0) ? grossAfter : BigInt(0),
    };
  };
  const adjustedInvoices = invoices.map(i => ({ invoice: i, ...invoiceRevenueAdjustments(i) }));
  const invoicedRows = adjustedInvoices.map(({ invoice: i, netAfter }) => cnyOf(i.currency, netAfter));
  const invoiced = invoicedRows.some(v => v === null) ? null : invoicedRows.reduce<bigint>((n, v) => n + v!, BigInt(0));
  const invoicedSame = adjustedInvoices
    .filter(({ invoice: i }) => i.currency === o.currency)
    .reduce((n, { grossAfter }) => n + grossAfter, BigInt(0));
  const orderAmt = BigInt(mistMoneyMinor(o.amount));
  const rest = internal ? BigInt(0) : (orderAmt > invoicedSame ? orderAmt - invoicedSame : BigInt(0));
  const uninvoiced = rest > BigInt(0) ? cnyOf(o.currency, rest) : BigInt(0);
  const missing = [...rates.entries()].filter(([, r]) => !r).map(([cur]) => cur);
  return { orderId, code: o.code, currency: o.currency, invoicedCny: invoiced === null ? null : majorBig(invoiced), uninvoicedCny: uninvoiced === null ? null : majorBig(uninvoiced), missing };
}
