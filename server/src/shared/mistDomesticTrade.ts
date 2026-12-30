/**
 * 纯内销 / 国内贸易轻路径规则与国内含税发票开具（2026-12-10 用户确认）。
 *
 * - 贸易范围（tradeScope）：订单/出运缺省一律视为出口（'export'），100% 兼容存量数据；仅显式标记为 'domestic' 时走内销轻路径。
 * - 混装拦截：同一票出运严禁混装出口订单与纯内销订单。
 * - 内销轻路径豁免：内销出运不要求出口报关放行、不要求签发出口 CI/PL，自动排除出报关台账、退税待办与缺退税率提醒。
 * - 国内含税开票：直接为人民币纯内销订单（可选关联内销发运）开具含税国内发票（invoiceKind: 'domestic_vat'），
 *   使用精确整数分位倒算不含税收入与销项税额（netMinor + taxMinor === grossMinor），随后走标准「财务确认应收 → 登记到账 → 核销」闭环。
 */
import { isCalendarDay, nextYearCode } from './mistBusinessClock';
import { MIST_FINANCE_SCOPES } from './mistFinancePermissions';
import { orderInvoiceCapProblem } from './mistOrderClosure';
import { mistBusinessDate as platformBusinessDate } from './mistBusinessClock';
import { MistCommandError, isRecord, mistMoneyMinor } from './mistWorkspacePure';
import { assertMistOrderApproved } from './mistOrderGovernance';
import { relationHoldReason } from './mistRelationHold';
import type { MistContext, MistInvoice, MistOrder, MistState } from './mistWorkspace';

export type TradeScope = 'export' | 'domestic';
export type InvoiceKind = 'export_ci' | 'domestic_vat';

/** 常见国内增值税率（%）。 */
export const DOMESTIC_VAT_RATES = [13, 9, 6, 3, 0] as const;

export type DomesticInvoiceTaxSplit = {
  grossMinor: number;
  netMinor: number;
  taxMinor: number;
  vatRatePercent: number;
};

export type DomesticTradeCommand = {
  type: 'finance.domesticInvoice.issue';
  payload: {
    orderId: string;
    shipmentId?: string;
    amount: number;
    vatRate: number;
    due: string;
    issuedAt?: string;
    vatInvoiceNo?: string;
    note?: string;
    fileIds?: string[];
  };
};

export const DOMESTIC_TRADE_COMMANDS = ['finance.domesticInvoice.issue'] as const;

function fail(message: string, code = 'VALIDATION'): never {
  throw new MistCommandError(code, message);
}

const text = (value: unknown, label: string, required = true, max = 2000) => {
  if (value === undefined || value === null || value === '') {
    if (required) fail(label + '未填写');
    return '';
  }
  if (typeof value !== 'string' || value.length > max) fail(label + '格式无效');
  const v = value.trim();
  if (required && !v) fail(label + '未填写');
  return v;
};

const day = (value: unknown, label: string) => {
  const v = text(value, label);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || !isCalendarDay(v)) fail(label + '格式无效');
  return v;
};

const minorPositive = (value: unknown, label: string) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(label + '必须是数字');
  let m = 0;
  try {
    m = mistMoneyMinor(value);
  } catch {
    fail(label + '最多两位小数');
  }
  if (m <= 0) fail(label + '必须大于零');
  return m;
};

/** 归一化订单贸易范围：缺省一律视为出口（'export'），100% 兼容存量数据。 */
export function orderTradeScope(order?: Pick<MistOrder, 'tradeScope'> | null): TradeScope {
  return order?.tradeScope === 'domestic' ? 'domestic' : 'export';
}

/** 是否纯内销订单。 */
export function isDomesticOrder(order?: Pick<MistOrder, 'tradeScope'> | null): boolean {
  return order?.tradeScope === 'domestic';
}

/**
 * 是否纯内销出运：
 * - 若出运自身显式标记 tradeScope（'domestic' | 'export'），优先以该标记为准；
 * - 否则回溯其关联订单：所有关联订单均存在且均为纯内销时返回 true（混装或订单缺失时按出口门禁 fail-closed 处理）。
 */
export function isDomesticShipment(
  state: Pick<MistState, 'orders'>,
  shipment?: { tradeScope?: TradeScope; lines?: ReadonlyArray<{ orderId: string }> } | null,
): boolean {
  if (!shipment) return false;
  if (shipment.tradeScope === 'domestic') return true;
  if (shipment.tradeScope === 'export') return false;
  const lines = shipment.lines || [];
  if (!lines.length) return false;
  return lines.every(line => isDomesticOrder(state.orders.find(o => o.id === line.orderId)));
}

/**
 * 检查同一票出运的订单集合是否存在出口单与内销单混装冲突。
 * 返回冲突说明字符串；无冲突返回 null。
 */
export function shipmentTradeScopeConflict(
  state: Pick<MistState, 'orders'>,
  orderIds: ReadonlyArray<string>,
): string | null {
  const uniqueIds = [...new Set(orderIds.filter(Boolean))];
  if (uniqueIds.length <= 1) return null;
  let hasExport = false;
  let hasDomestic = false;
  for (const id of uniqueIds) {
    const order = state.orders.find(o => o.id === id);
    if (!order) continue;
    if (isDomesticOrder(order)) hasDomestic = true;
    else hasExport = true;
    if (hasExport && hasDomestic) {
      return '不能将出口订单与纯内销订单混装在同一票出运中，请分开建立出运';
    }
  }
  return null;
}

/**
 * 内销出运离港/发运前置豁免判断（供 mistFulfillment.ts 挂接使用）：
 * - 纯内销发运免除出口海关清关与出口 CI/PL 校验；
 * - 出口出运维持原有严格门禁。
 */
export function domesticShipmentDepartureRequirements(
  state: Pick<MistState, 'orders'>,
  shipment?: { tradeScope?: TradeScope; lines?: ReadonlyArray<{ orderId: string }> } | null,
): { requiresCustomsClearance: boolean; requiresExportCiPl: boolean } {
  const domestic = isDomesticShipment(state, shipment);
  return {
    requiresCustomsClearance: !domestic,
    requiresExportCiPl: !domestic,
  };
}

/**
 * 合同必填项裁剪辅助（供 mistOrderGovernance.ts 挂接使用）：
 * 纯内销外部订单不强制填写国际贸易术语（incoterm），仅保留合同号、客户确认依据、国内交货地与付款条款。
 */
export function domesticOrderContractRequiredFields(
  tradeScope: TradeScope | undefined,
  contractKind: 'external' | 'internal',
): ReadonlyArray<'poNumber' | 'confirmationFileIds' | 'incoterm' | 'deliveryPlace' | 'paymentNote' | 'internalPurpose' | 'receiver'> {
  if (contractKind === 'internal') return ['internalPurpose', 'receiver', 'paymentNote'];
  if (tradeScope === 'domestic') return ['poNumber', 'confirmationFileIds', 'deliveryPlace', 'paymentNote'];
  return ['poNumber', 'confirmationFileIds', 'incoterm', 'deliveryPlace', 'paymentNote'];
}

/**
 * 校验并返回规范化的增值税率百分比（0–100，最多两位小数）。
 */
export function normalizeDomesticVatRate(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
    fail('增值税率须为 0 至 100 之间的数字');
  }
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(String(value))) {
    fail('增值税率最多两位小数');
  }
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

/**
 * 国内含税金额按增值税率精确拆分不含税收入与销项税额（单位：分）。
 * 使用 BigInt 半进位四舍五入倒算不含税金额：netMinor = round(grossMinor / (1 + rate))，
 * taxMinor = grossMinor - netMinor，严格保证 netMinor + taxMinor === grossMinor。
 */
export function domesticInvoiceTaxSplit(grossMinor: number, vatRatePercent: number): DomesticInvoiceTaxSplit {
  if (!Number.isSafeInteger(grossMinor) || grossMinor < 0) {
    fail('含税金额（分）须为非负安全整数');
  }
  const rate = normalizeDomesticVatRate(vatRatePercent);
  if (rate === 0 || grossMinor === 0) {
    return { grossMinor, netMinor: grossMinor, taxMinor: 0, vatRatePercent: rate };
  }
  const rateBp = Math.round(rate * 100); // 万分比整数，13% -> 1300
  const denom = BigInt(10000 + rateBp);
  const gross = BigInt(grossMinor);
  // 半进位四舍五入：floor((2 * gross * 10000 + denom) / (2 * denom))
  const net = Number((gross * BigInt(20000) + denom) / (denom * BigInt(2)));
  const tax = grossMinor - net;
  return { grossMinor, netMinor: net, taxMinor: tax, vatRatePercent: rate };
}

/**
 * 国内增值税发票分次冲减（红冲/贷项/退款）累计拆分（单位：分）。
 * 累计触及原票含税总额时按原票落库不含税/税额余额末笔轧差，确保全额冲减及 ±1 分税额场景下净额严格归零。
 */
export function splitDomesticCumulative(
  invoiceGross: number,
  invoiceNet: number,
  invoiceTax: number,
  vatRate: number,
  prevCumGross: number,
  prevCumNet: number,
  prevCumTax: number,
  grossMinor: number,
): { netMinor: number; taxMinor: number } {
  if (grossMinor === 0) return { netMinor: 0, taxMinor: 0 };
  if (vatRate === 0 || invoiceTax === 0) return { netMinor: grossMinor, taxMinor: 0 };
  if (invoiceNet === 0) return { netMinor: 0, taxMinor: grossMinor };
  const inGross = prevCumGross < invoiceGross ? Math.min(grossMinor, invoiceGross - prevCumGross) : 0;
  const overGross = grossMinor - inGross;
  let inNet = 0;
  let inTax = 0;
  if (inGross > 0) {
    const newCumGross = prevCumGross + inGross;
    if (newCumGross === invoiceGross && prevCumNet <= invoiceNet && prevCumTax <= invoiceTax) {
      inNet = invoiceNet - prevCumNet;
      inTax = invoiceTax - prevCumTax;
    } else if (prevCumNet <= invoiceNet && prevCumTax <= invoiceTax) {
      const rawCumNet = domesticInvoiceTaxSplit(newCumGross, vatRate).netMinor;
      const low = Math.max(prevCumNet, newCumGross - invoiceTax);
      const high = Math.min(prevCumNet + inGross, invoiceNet);
      const newCumNet = Math.min(high, Math.max(low, rawCumNet));
      inNet = newCumNet - prevCumNet;
      inTax = inGross - inNet;
    } else {
      const fallback = domesticInvoiceTaxSplit(inGross, vatRate);
      inNet = fallback.netMinor;
      inTax = fallback.taxMinor;
    }
  }
  let overNet = 0;
  let overTax = 0;
  if (overGross > 0) {
    const overSplit = domesticInvoiceTaxSplit(overGross, vatRate);
    overNet = overSplit.netMinor;
    overTax = overSplit.taxMinor;
  }
  return { netMinor: inNet + overNet, taxMinor: inTax + overTax };
}

/** 构造单张国内增值税发票的累计冲减跟踪器（确保红冲与售后贷项同口径轧差）。 */
export function createDomesticInvoiceAdjustmentTracker(
  invoice: Pick<MistInvoice, 'amount' | 'taxAmount' | 'vatRate' | 'code'>,
  errorMessage: string,
) {
  const vatRate = invoice.vatRate;
  if (typeof vatRate !== 'number' || !Number.isFinite(vatRate) || vatRate < 0 || vatRate > 100) {
    throw new MistCommandError('DATA_INVALID', errorMessage);
  }
  const invoiceGross = mistMoneyMinor(invoice.amount);
  const invoiceTax = typeof invoice.taxAmount === 'number' && Number.isFinite(invoice.taxAmount) && invoice.taxAmount >= 0
    ? Math.min(invoiceGross, mistMoneyMinor(invoice.taxAmount))
    : domesticInvoiceTaxSplit(invoiceGross, vatRate).taxMinor;
  const invoiceNet = invoiceGross - invoiceTax;
  let cumGross = 0;
  let cumNet = 0;
  let cumTax = 0;
  return {
    next(grossMinor: number): { netMinor: number; taxMinor: number } {
      const split = splitDomesticCumulative(invoiceGross, invoiceNet, invoiceTax, vatRate, cumGross, cumNet, cumTax, grossMinor);
      cumGross += grossMinor;
      cumNet += split.netMinor;
      cumTax += split.taxMinor;
      return split;
    },
  };
}

/** 是否为国内含税发票。 */
export function isDomesticVatInvoice(invoice?: Pick<MistInvoice, 'invoiceKind'> | null): boolean {
  return invoice?.invoiceKind === 'domestic_vat';
}

/** 前端/台账展示用的国内发票简短标签。 */
export function domesticInvoiceBadgeText(invoice?: Pick<MistInvoice, 'invoiceKind' | 'vatRate'> | null): string {
  if (!isDomesticVatInvoice(invoice)) return '';
  const rate = typeof invoice?.vatRate === 'number' && Number.isFinite(invoice.vatRate) ? invoice.vatRate : 0;
  return `国内发票（含税 ${rate}%）`;
}

/** 列出当前工作空间中可开具国内含税发票的纯内销订单（已审批生效、人民币、非内部/非补发）。 */
export function domesticInvoiceEligibleOrders(state: Pick<MistState, 'orders'>): MistOrder[] {
  return state.orders.filter(order =>
    isDomesticOrder(order)
    && order.currency === 'CNY'
    && !order.replacementSource
    && order.governance?.contract.kind !== 'internal'
    && (!order.governance || order.governance.status === 'approved'),
  );
}

export function domesticTradeCommandPermission(command: DomesticTradeCommand): string {
  if (command.type === 'finance.domesticInvoice.issue') return MIST_FINANCE_SCOPES.invoice;
  return fail('未知内销开票操作');
}

export function applyDomesticTradeCommand(root: MistState, command: DomesticTradeCommand, c: MistContext): { id: string; invoiceId: string } {
  if (!command || typeof command.type !== 'string' || !isRecord(command.payload)) fail('操作格式无效');
  if (command.type !== 'finance.domesticInvoice.issue') return fail('未知内销开票操作');
  const p = command.payload;
  const orderId = text(p.orderId, '内销订单');
  const order = root.orders.find(o => o.id === orderId) || fail('订单不存在', 'NOT_FOUND');
  if (!isDomesticOrder(order)) {
    fail('仅纯内销订单可开具国内含税发票，出口订单请从出运单据中心签发商业发票（CI）', 'PRECONDITION');
  }
  if (order.replacementSource) fail('补发订单不生成客户应收', 'PRECONDITION');
  if (order.governance?.contract.kind === 'internal') fail('内部订单不生成销售发票', 'PRECONDITION');
  assertMistOrderApproved(root, order.id);
  if (order.currency !== 'CNY') fail('国内含税发票仅支持人民币（CNY）内销订单', 'PRECONDITION');
  if ((root.market?.relations || []).some(r => r.customerId === order.customerId && r.status === 'archived')) {
    fail('客户已停用，不能开具国内含税发票', 'PRECONDITION');
  }
  const heldReason = relationHoldReason(root, { customerId: order.customerId });
  if (heldReason) fail(heldReason, 'PRECONDITION');

  let shipmentId = '';
  let linkedShipment: (NonNullable<MistState['fulfillment']>['shipments'])[number] | undefined;
  if (p.shipmentId !== undefined && p.shipmentId !== null && p.shipmentId !== '') {
    const sid = text(p.shipmentId, '关联发运');
    const shipment = (root.fulfillment?.shipments || []).find(s => s.id === sid) || fail('关联发运不存在', 'NOT_FOUND');
    if (shipment.state === 'cancelled') fail('已取消的发运不能用于开具国内发票', 'PRECONDITION');
    if (!isDomesticShipment(root, shipment)) fail('关联发运不是纯内销发运', 'PRECONDITION');
    if (!shipment.lines.some(l => l.orderId === order.id)) fail('关联发运不包含该内销订单', 'PRECONDITION');
    shipmentId = shipment.id;
    linkedShipment = shipment;
  }

  const grossMinor = minorPositive(p.amount, '含税开票金额');
  const vatRate = normalizeDomesticVatRate(p.vatRate);
  const split = domesticInvoiceTaxSplit(grossMinor, vatRate);
  const due = day(p.due, '到期日');
  const today = platformBusinessDate(c.now);
  const issuedAt = p.issuedAt ? day(p.issuedAt, '开票日期') : today;
  if (issuedAt > today) fail('开票日期不能在未来');
  if (due < issuedAt) fail('到期日不能早于开票日期');
  const toBusinessDay = (value: unknown): string => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return '';
    if (value.length === 10) return isCalendarDay(value) ? value : '';
    if (!Number.isFinite(Date.parse(value))) return '';
    return platformBusinessDate(value);
  };
  const shipmentDate = toBusinessDay(linkedShipment?.departedAt);
  const orderDate = [toBusinessDay(order.orderDate), toBusinessDay(order.createdAt)].filter(Boolean).sort()[0] || '';
  if (shipmentDate && issuedAt < shipmentDate) fail(`开票日期 ${issuedAt} 不能早于发运日期 ${shipmentDate}`);
  if (!shipmentDate && orderDate && issuedAt < orderDate) fail(`开票日期 ${issuedAt} 不能早于订单日期 ${orderDate}`);
  const vatInvoiceNo = text(p.vatInvoiceNo, '税务发票号', false, 120);
  if (vatInvoiceNo) {
    const normalizedVatNo = vatInvoiceNo.toUpperCase();
    const duplicate = root.invoices.find(
      i => !i.voidedAt
        && i.financeStatus !== 'rejected'
        && typeof i.vatInvoiceNo === 'string'
        && i.vatInvoiceNo.trim().toUpperCase() === normalizedVatNo,
    );
    if (duplicate) {
      fail('该税务发票号已被其他有效发票使用', 'CONFLICT');
    }
  }
  const note = text(p.note, '开票备注', false, 1000);
  let fileIds: string[] = [];
  if (p.fileIds !== undefined) {
    if (!Array.isArray(p.fileIds) || p.fileIds.length > 50) fail('附件格式无效');
    fileIds = [...new Set(p.fileIds.map(raw => {
      const fid = text(raw, '附件');
      if (!root.files.some(f => f.id === fid)) fail('附件不存在，请重新上传');
      return fid;
    }))];
  }

  const capProblem = orderInvoiceCapProblem(root, order, { amount: grossMinor / 100, allowShippedOverTolerance: true });
  if (capProblem) fail(capProblem === 'total' ? '开票金额超过订单尚未开票金额' : capProblem, 'PRECONDITION');

  const id = c.id();
  const code = nextYearCode('DVI', root.invoices.map(i => i.code), c.now, 3);
  const invoice: MistInvoice = {
    id,
    code,
    orderId: order.id,
    order: order.code,
    customerId: order.customerId,
    customer: order.customer,
    due,
    amount: grossMinor / 100,
    open: 0,
    currency: 'CNY',
    issuedById: c.actorId?.trim() || undefined,
    issuedAt,
    financeStatus: 'pending',
    invoiceKind: 'domestic_vat',
    vatRate,
    taxAmount: split.taxMinor / 100,
    ...(vatInvoiceNo ? { vatInvoiceNo } : {}),
    ...(shipmentId ? { domesticShipmentId: shipmentId } : {}),
    ...(note ? { domesticNote: note } : {}),
    ...(fileIds.length ? { fileIds } : {}),
  };
  if (root.invoices.length >= 20000) fail('应收发票台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
  root.invoices.push(invoice);
  root.events.unshift({
    id: c.id(),
    entityType: 'invoice',
    entityId: id,
    actor: c.actorName,
    at: c.now,
    text: `开具国内含税发票 ${code}（${order.code} · 含税 ${(grossMinor / 100).toFixed(2)} CNY · 税率 ${vatRate}% · 销项税 ${(split.taxMinor / 100).toFixed(2)} CNY${vatInvoiceNo ? ` · 票号 ${vatInvoiceNo}` : ''}），待财务确认应收`,
    fileIds,
  });
  return { id, invoiceId: id };
}
