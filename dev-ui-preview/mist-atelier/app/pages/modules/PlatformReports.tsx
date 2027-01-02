import { addToMap, mapNumber } from '../../../../../server/src/shared/numericMap';
import {isCalendarDay} from '../../../../../server/src/shared/mistBusinessClock';
import { interfaceLocale, isEnglishCatalogueLoaded, uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import {businessNow} from '../../runtime/businessClock';
/** 报表中心：客户销售额、订单毛利、应收账龄、订单进度与逾期。销售额与账龄按币种分别统计、不折算；订单毛利可按所选口径（实际结汇 / 月末暂估 / 报价预计）折算人民币，并列不含 / 含出口退税。 */
import React from 'react';
import { Clock, Download, Package, Printer, Receipt, RefreshCw, TrendingUp } from 'lucide-react';
import { Banner, Button, Card, CardHeader, DataTable, EmptyState, Field, MistPage, PageHeader, Pagination, Pill, Select, sortTableRows, StatCard, StatGrid, Tabs, TextInput, TextLink, Toolbar, type Column, type DataTableSort } from '../../../../../components/mist';
import { platformBusinessDate } from '../../../../../server/src/shared/mistPlatform';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import { isActiveMistInvoice, isRecognizedMistInvoice, mistMoneyMinor, purchaseLineAmountMinor } from '../../../../../server/src/shared/mistWorkspacePure';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { rememberMistSource, useNav } from '../../nav';
import { downloadModuleCsv, downloadModuleXlsx } from './ModuleWorkbench';
import { ReportSchedules } from './ReportSchedules';
import { OrderActualCostPanel } from './OrderActualCostPanel';
import { REBATE_ACCESS_TEXT, rebateAccess } from './RebatePanel';
import { FX_BASIS_LABEL, fxOrderActual, fxRateFor, fxUnallocatedSettlements, type FxBasis, type FxResolved } from '../../../../../server/src/shared/mistFxRates';
import { fxMinorBig } from '../../../../../server/src/shared/mistOrderCost';
import { orderRebate, orderRebateEffective } from '../../../../../server/src/shared/mistExportRebate';
import { monthlyFinanceSummary, type FinanceMonthRow } from '../../../../../server/src/shared/mistFinanceReports';
import { mistInvoiceCustomerId, mistInvoiceCustomerName } from '../../../../../server/src/shared/mistOpeningBalance';
import { isDomesticOrder } from '../../../../../server/src/shared/mistDomesticTrade';
import { FailureNotice } from '../../runtime/FailureNotice';
import { View } from '../../../../../types';

const money = (n: number) => Number.isFinite(n) ? new Intl.NumberFormat(interfaceLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n) : '—';
const safeMinor = (n: unknown): number | null => {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  if (n <= 0) return 0;
  try {
    const cents = mistMoneyMinor(n);
    return Number.isSafeInteger(cents) ? cents : null;
  } catch {
    return null;
  }
};
const minor = (n: unknown): number => safeMinor(n) ?? 0;
const safeFxMinorBig = (amountMinor: number, rate: number): number | null => {
  if (!Number.isSafeInteger(amountMinor) || !Number.isFinite(rate) || rate <= 0) return null;
  try {
    const converted = Number(fxMinorBig(BigInt(amountMinor), rate));
    return Number.isSafeInteger(converted) ? converted : null;
  } catch {
    return null;
  }
};
const signedMinor = (n: number): bigint | null => {
  if (!Number.isFinite(n)) return null;
  const abs = Math.abs(n);
  if (abs === 0) return BigInt(0);
  try {
    const cents = BigInt(mistMoneyMinor(abs));
    return n < 0 ? -cents : cents;
  } catch {
    return null;
  }
};
const safePurchaseLineAmountMinor = (quantity: number, price: number): number | null => {
  if (!(quantity > 0 && price > 0)) return 0;
  try {
    return purchaseLineAmountMinor(quantity, price);
  } catch {
    return null;
  }
};
const days = (from: string, to: string) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);
const businessDay = (at: string) => { try { return platformBusinessDate(at); } catch { return at.slice(0, 10); } };

export type CustomerSalesRow = { id: string; customerId: string; customer: string; currency: string; orders: number; amount: number; invoiced: number; received: number; adjusted: number; open: number };
/** 订单按业务日（上海）落在范围内；开票、已收（核销实收）、非现金冲减、未收只统计这些订单的有效发票。 */
export type SalesBasis = 'order' | 'shipment' | 'invoice';
export const SALES_BASIS_LABEL: Record<SalesBasis, string> = { order: '订单创建日', shipment: '出运离港日', invoice: '开票日' };
/** fin62: the date an order counts under. Shipment = first departure carrying it; invoice = first recognized invoice. Orders without that date are left out. */
export function salesBasisDay(state: MistState, o: MistState['orders'][number], basis: SalesBasis): string {
  if (basis === 'order') return businessDay(o.createdAt);
  if (basis === 'shipment') return (state.fulfillment?.shipments || []).filter(s => s.departedAt && s.state !== 'cancelled' && s.lines.some(l => l.orderId === o.id)).map(s => businessDay(s.departedAt!)).sort()[0] || '';
  return state.invoices.filter(i => i.orderId === o.id && isRecognizedMistInvoice(i) && i.issuedAt).map(i => businessDay(i.issuedAt!)).sort()[0] || '';
}
export function buildCustomerSales(state: MistState, from = '', to = '', currency = '', basis: SalesBasis = 'order'): CustomerSalesRow[] {
  const invoicesByOrderId = new Map<string, MistState['invoices']>();
  for (const i of state.invoices) {
    if (!isRecognizedMistInvoice(i) || !i.orderId) continue;
    const list = invoicesByOrderId.get(i.orderId);
    if (list) list.push(i);
    else invoicesByOrderId.set(i.orderId, [i]);
  }
  const firstDepartureByOrderId = basis === 'shipment' ? new Map<string, string>() : undefined;
  if (firstDepartureByOrderId) {
    for (const s of state.fulfillment?.shipments || []) {
      if (!s.departedAt || s.state === 'cancelled') continue;
      const d = businessDay(s.departedAt);
      for (const l of s.lines) {
        const prev = firstDepartureByOrderId.get(l.orderId);
        if (!prev || d < prev) firstDepartureByOrderId.set(l.orderId, d);
      }
    }
  }
  const basisDayOf = (o: MistState['orders'][number]): string => {
    if (basis === 'order') return businessDay(o.createdAt);
    if (basis === 'shipment') return firstDepartureByOrderId?.get(o.id) || '';
    let first = '';
    for (const i of invoicesByOrderId.get(o.id) || []) {
      if (!i.issuedAt) continue;
      const d = businessDay(i.issuedAt);
      if (!first || d < first) first = d;
    }
    return first;
  };
  const orders = state.orders
    .filter(o => o.governance?.contract?.kind !== 'internal' && (!o.governance || o.governance.status === 'approved'))
    .filter(o => { const d = basisDayOf(o); return !!d && (!from || d >= from) && (!to || d <= to) && (!currency || o.currency === currency); });
  const allocByInvoice = new Map<string, number>();
  for (const a of state.allocations || []) {
    const key = a.invoiceId + '|' + a.currency;
    addToMap(allocByInvoice, key, minor(a.amount));
  }
  const map = new Map<string, { customerId: string; customer: string; currency: string; orders: number; amount: number; invoiced: number; received: number; adjusted: number; open: number }>();
  for (const o of orders) {
    const key = (o.customerId || o.customer) + '|' + o.currency, row = map.get(key) ?? { customerId: o.customerId, customer: o.customer, currency: o.currency, orders: 0, amount: 0, invoiced: 0, received: 0, adjusted: 0, open: 0 };
    row.orders++; row.amount += minor(o.amount);
    for (const i of invoicesByOrderId.get(o.id) || []) if (i.currency === o.currency) {
      const invAmount = minor(i.amount), invOpen = minor(i.open), cash = mapNumber(allocByInvoice, i.id + '|' + i.currency);
      row.invoiced += invAmount;
      row.received += cash;
      row.adjusted += Math.max(0, invAmount - invOpen - cash);
      row.open += invOpen;
    }
    map.set(key, row);
  }
  return [...map.entries()].map(([id, r]) => ({ id, customerId: r.customerId, customer: r.customer, currency: r.currency, orders: r.orders, amount: r.amount / 100, invoiced: r.invoiced / 100, received: r.received / 100, adjusted: r.adjusted / 100, open: r.open / 100 }))
    .sort((a, b) => a.currency.localeCompare(b.currency) || b.amount - a.amount || a.customer.localeCompare(b.customer, 'zh-CN'));
}

export type OrderMarginRow = { id: string; code: string; customer: string; currency: string; revenue: number; cost: number; billed: number; margin: number | null; rate: number | null; purchases: number; pending: number; foreign: string; status: 'ok' | 'nocost' | 'foreign' | 'dataerror' | 'masked'; domestic?: boolean };
/**
 * 订单预估毛利（贸易公司通行做法：合同口径）：
 * 销售收入 = 已生效订单金额（未走审批或审批已通过；草稿、待审、退回不计）；
 * 采购成本 = 该订单下已批准且未取消的采购合同金额（数量 × 单价，通常为含税价）；
 * 已到票 = 这些采购在有效供应商发票中登记的金额，仅作执行参考；
 * 毛利只在采购与订单同币种时计算；有异币种采购的订单不折算、不出毛利，单独标注。
 * 未计出口退税、运费、报关、佣金、索赔扣款等，属于毛利以外的调整项。
 */
export function buildOrderMargin(state: MistState, from = '', to = '', currency = ''): OrderMarginRow[] {
  const purchases = state.fulfillment?.purchases ?? [], bills = state.payables?.bills ?? [];
  const purchasesByOrderId = new Map<string, typeof purchases>();
  for (const p of purchases) {
    if (p.cancellation) continue;
    const list = purchasesByOrderId.get(p.orderId);
    if (list) list.push(p);
    else purchasesByOrderId.set(p.orderId, [p]);
  }
  const billedByPurchaseId = new Map<string, Map<string, number>>();
  for (const b of bills) {
    if (b.state === 'void') continue;
    for (const l of b.lines) {
      if (!l.purchaseId) continue;
      let byCurrency = billedByPurchaseId.get(l.purchaseId);
      if (!byCurrency) { byCurrency = new Map(); billedByPurchaseId.set(l.purchaseId, byCurrency); }
      addToMap(byCurrency, b.currency, minor(l.amount));
    }
  }
  return state.orders.filter(o => o.governance?.contract?.kind !== 'internal').filter(o => (!o.governance || o.governance.status === 'approved') && (!currency || o.currency === currency)).filter(o => { const d = businessDay(o.createdAt); return (!from || d >= from) && (!to || d <= to); }).map(o => {
    const mine = purchasesByOrderId.get(o.id) ?? [], approved = mine.filter(p => p.state === 'approved');
    let cost = 0, billed = 0, dataError = false, masked = false; const foreign = new Map<string, number>();
    for (const p of approved) {
      if ((p as { priceMasked?: boolean }).priceMasked) { masked = true; continue; }
      const value = safePurchaseLineAmountMinor(p.quantity, p.price);
      if (value === null) { dataError = true; continue; }
      if (p.currency === o.currency) {
        cost += value;
        const purchaseBills = billedByPurchaseId.get(p.id);
        billed += purchaseBills ? mapNumber(purchaseBills, o.currency) : 0;
      } else {
        addToMap(foreign, p.currency, value);
      }
    }
    const revenue = minor(o.amount), status: OrderMarginRow['status'] = masked ? 'masked' : dataError ? 'dataerror' : foreign.size ? 'foreign' : approved.length ? 'ok' : 'nocost';
    const margin = status === 'ok' ? revenue - cost : null;
    return { id: o.id, code: o.code, customer: o.customer, currency: o.currency, revenue: revenue / 100, cost: status === 'dataerror' || status === 'masked' ? 0 : cost / 100, billed: status === 'masked' ? 0 : billed / 100, margin: margin === null ? null : margin / 100, rate: margin === null || !revenue ? null : margin / revenue,
      purchases: approved.length, pending: mine.filter(p => p.state === 'pending' || p.state === 'draft').length, foreign: status === 'masked' ? '' : [...foreign.entries()].map(([c, v]) => `${c} ${money(v / 100)}`).join(' · '), status, ...(isDomesticOrder(o) ? { domestic: true } : {}) };
  }).sort((a, b) => a.currency.localeCompare(b.currency) || ({ ok: 0, foreign: 1, nocost: 2, masked: 3, dataerror: 4 }[a.status] - { ok: 0, foreign: 1, nocost: 2, masked: 3, dataerror: 4 }[b.status]) || (a.rate ?? 0) - (b.rate ?? 0) || a.code.localeCompare(b.code));
}
export type OrderMarginCnyRow = { id: string; code: string; customer: string; currency: string; revenue: number; fx?: FxResolved; revenueCny: number | null; costCny: number | null; marginEx: number | null; rateEx: number | null;
  rebate: { expected: number; approved: number; received: number; used?: number }; marginIn: number | null; rateIn: number | null; estimated: boolean; missing: string[]; purchases: number; pending: number; status: 'ok' | 'norate' | 'nocost' | 'dataerror' | 'masked'; domestic?: boolean };
/**
 * 订单毛利（人民币管理口径）：收入与非人民币采购按所选口径的汇率折算；同一口径缺任何币种的汇率就不出毛利，标“缺汇率”，不猜、不换口径。
 * 不含退税毛利 = 收入 × 汇率 − 已批准采购（通常含税价，折人民币）；含退税毛利 = 不含退税毛利 + 本单分摊的退税（已核准按核准额，未核准按应退额；未申报不计）。
 */
export function buildOrderMarginCny(state: MistState, basis: FxBasis, month: string, asOf: string, from = '', to = '', currency = ''): OrderMarginCnyRow[] {
  const purchases = state.fulfillment?.purchases ?? [];
  const purchasesByOrderId = new Map<string, typeof purchases>();
  for (const p of purchases) {
    if (p.cancellation) continue;
    const list = purchasesByOrderId.get(p.orderId);
    if (list) list.push(p);
    else purchasesByOrderId.set(p.orderId, [p]);
  }
  return state.orders.filter(o => o.governance?.contract?.kind !== 'internal').filter(o => (!o.governance || o.governance.status === 'approved') && (!currency || o.currency === currency)).filter(o => { const d = businessDay(o.createdAt); return (!from || d >= from) && (!to || d <= to); }).map(o => {
    const mine = purchasesByOrderId.get(o.id) ?? [], approved = mine.filter(p => p.state === 'approved');
    const rates = new Map<string, FxResolved | undefined>(), rateOf = (c: string) => { if (!rates.has(c)) rates.set(c, fxRateFor(state, c, basis, { month, asOf, orderId: o.id })); return rates.get(c); };
    // 实际结汇口径：订单收入按结汇分配到账逐笔取实际汇率，其余按月末暂估（fxOrderActual）。
    let actual: ReturnType<typeof fxOrderActual>;
    let actualDataError = false;
    if (basis === 'actual' && o.currency !== 'CNY') {
      try {
        actual = fxOrderActual(state, o, month, asOf);
      } catch {
        actual = undefined;
        actualDataError = true;
      }
      if (!actualDataError) rates.set(o.currency, actual);
    }
    const fx = actualDataError ? undefined : rateOf(o.currency); let cost = 0, dataError = actualDataError, masked = false;
    // 外币采购没有对应结汇：实际口径下按月末汇率暂估（与订单收入的实际汇率分开取）。
    const costRate = (c: string) => basis === 'actual' && c === o.currency && c !== 'CNY' ? (rates.has(c + '（采购）') ? rates.get(c + '（采购）') : (rates.set(c + '（采购）', fxRateFor(state, c, basis, { month, asOf })), rates.get(c + '（采购）'))) : rateOf(c);
    for (const p of approved) {
      if ((p as { priceMasked?: boolean }).priceMasked) { masked = true; continue; }
      const r = costRate(p.currency);
      const value = safePurchaseLineAmountMinor(p.quantity, p.price);
      if (value === null) { dataError = true; continue; }
      if (r && Number.isFinite(r.rate) && r.rate > 0) {
        const converted = safeFxMinorBig(value, r.rate);
        if (converted === null) { dataError = true; continue; }
        cost += converted;
      }
    }
    const missing = [...rates.entries()].filter(([, r]) => !r || !Number.isFinite(r.rate) || r.rate <= 0).map(([c]) => c);
    const revenueMaybe = safeMinor(o.amount);
    if (revenueMaybe === null) dataError = true;
    const revenue = revenueMaybe ?? 0;
    let revenueCny: number | null = null;
    if (actual && Number.isSafeInteger(actual.cnyMinor)) {
      revenueCny = actual.cnyMinor;
    } else if (revenueMaybe !== null && fx && Number.isFinite(fx.rate) && fx.rate > 0) {
      const convertedRev = safeFxMinorBig(revenueMaybe, fx.rate);
      if (convertedRev === null) dataError = true;
      else revenueCny = convertedRev;
    }
    let rebateBase: { expected: number; approved: number; received: number } = { expected: 0, approved: 0, received: 0 };
    let rebateUsed = 0;
    let rebateMinor = 0;
    try {
      rebateBase = orderRebate(state, o.id);
      rebateUsed = orderRebateEffective(state, o.id);
      const rm = safeMinor(rebateUsed);
      if (rm === null) {
        dataError = true;
        rebateBase = { expected: 0, approved: 0, received: 0 };
        rebateUsed = 0;
        rebateMinor = 0;
      } else {
        rebateMinor = rm;
      }
    } catch {
      dataError = true;
      rebateBase = { expected: 0, approved: 0, received: 0 };
      rebateUsed = 0;
      rebateMinor = 0;
    }
    const rebate = { ...rebateBase, used: rebateUsed };
    const status: OrderMarginCnyRow['status'] = masked ? 'masked' : dataError ? 'dataerror' : missing.length ? 'norate' : approved.length ? 'ok' : 'nocost';
    const marginEx = status === 'ok' && revenueCny !== null ? revenueCny - cost : null, marginIn = marginEx === null ? null : marginEx + rebateMinor;
    return { id: o.id, code: o.code, customer: o.customer, currency: o.currency, revenue: revenue / 100, fx, revenueCny: status === 'dataerror' || revenueCny === null ? null : revenueCny / 100, costCny: status === 'norate' || status === 'dataerror' || status === 'masked' ? null : cost / 100,
      marginEx: marginEx === null ? null : marginEx / 100, rateEx: marginEx === null || !revenueCny ? null : marginEx / revenueCny, rebate, marginIn: marginIn === null ? null : marginIn / 100, rateIn: marginIn === null || !revenueCny ? null : marginIn / revenueCny,
      estimated: [...rates.values()].some(r => r?.estimated), missing, purchases: approved.length, pending: mine.filter(p => p.state === 'pending' || p.state === 'draft').length, status, ...(isDomesticOrder(o) ? { domestic: true } : {}) };
  }).sort((a, b) => ({ ok: 0, norate: 1, nocost: 2, masked: 3, dataerror: 4 }[a.status] - { ok: 0, norate: 1, nocost: 2, masked: 3, dataerror: 4 }[b.status]) || (a.rateIn ?? 0) - (b.rateIn ?? 0) || a.code.localeCompare(b.code));
}
const CNY_STATUS = { ok: { label: '已计算', tone: 'ok' }, norate: { label: '缺汇率', tone: 'warn' }, nocost: { label: '无已批准采购', tone: 'neutral' }, masked: { label: '采购价已隐藏', tone: 'neutral' }, dataerror: { label: '采购金额待核对', tone: 'bad' } } as const;
type MarginView = 'none' | FxBasis;
const MARGIN_STATUS = { ok: { label: '已计算', tone: 'ok' }, foreign: { label: '含异币种采购', tone: 'warn' }, nocost: { label: '无已批准采购', tone: 'neutral' }, masked: { label: '采购价已隐藏', tone: 'neutral' }, dataerror: { label: '采购金额待核对', tone: 'bad' } } as const;
const percent = (r: number | null) => r === null || !Number.isFinite(r) ? '—' : (r * 100).toFixed(1) + '%';

export const AGING_BUCKETS = [{ key: 'current', label: '未到期' }, { key: 'd30', label: '逾期 1–30 天' }, { key: 'd60', label: '31–60 天' }, { key: 'd90', label: '61–90 天' }, { key: 'over', label: '90 天以上' },{key:'unknown',label:'待核对账期'}] as const;
type Bucket = typeof AGING_BUCKETS[number]['key'];
const AGING_EN_SHORT: Record<Bucket, string> = {
  current: 'Not due',
  d30: '1–30d',
  d60: '31–60d',
  d90: '61–90d',
  over: '90d+',
  unknown: 'No terms',
};
export const agingBucket = (due: string, asOf: string): Bucket => { if(!isCalendarDay(due)||!isCalendarDay(asOf))return 'unknown';const late = days(due, asOf); return late <= 0 ? 'current' : late <= 30 ? 'd30' : late <= 60 ? 'd60' : late <= 90 ? 'd90' : 'over'; };
export type AgingRow = { id: string; customerId: string; customer: string; currency: string; invoices: number; total: number } & Record<Bucket, number>;
/** 只统计有效且仍有未收余额的发票；按到期日计算逾期天数。 */
export function buildReceivableAging(state: MistState, asOf: string): AgingRow[] {
  const map = new Map<string, { customerId: string; customer: string; currency: string; invoices: number } & Record<Bucket | 'total', number>>();
  for (const i of state.invoices) {
    if (!isRecognizedMistInvoice(i) || !(i.open > 0)) continue;
    const customerId = mistInvoiceCustomerId(state, i) || '';
    const name = mistInvoiceCustomerName(state, i), key = (customerId || name) + '|' + i.currency, row = map.get(key) ?? { customerId, customer: name, currency: i.currency, invoices: 0, total: 0, current: 0, d30: 0, d60: 0, d90: 0, over: 0,unknown:0 };
    const value = minor(i.open); row.invoices++; row.total += value; row[agingBucket(i.due, asOf)] += value; map.set(key, row);
  }
  return [...map.entries()].map(([id, r]) => ({ id, customerId: r.customerId, customer: r.customer, currency: r.currency, invoices: r.invoices, total: r.total / 100, current: r.current / 100, d30: r.d30 / 100, d60: r.d60 / 100, d90: r.d90 / 100, over: r.over / 100,unknown:r.unknown/100 }))
    .sort((a, b) => a.currency.localeCompare(b.currency) || b.total - a.total);
}

export type OrderProgressRow = { id: string; code: string; customer: string; due: string; progress: number; state: string; tone: string; status: 'overdue' | 'soon' | 'ontrack' | 'nodue'; lateDays: number };
/** 未完成订单（进度 < 100%）：已过交期为逾期，7 天内到期为临近。 */
/** 已履行完毕（或已交付内部接收方）的订单状态；不再计入在途与交期逾期。 */
export const ORDER_FINISHED_STATES = ['已出运', '履约完成', '已完成', '已取消', '已作废', '待收尾款', '内部交付完成', '已交接'];
const ORDER_FINISHED_STATE_SET = new Set(ORDER_FINISHED_STATES);
export function buildOrderProgress(state: MistState, asOf: string): OrderProgressRow[] {
  // 交期逾期看订单是否履行完毕，不看生产进度：生产 100% 但尚未出运的订单过了交期同样逾期。口径与首页“履行中订单”一致。
  return state.orders.filter(o => o.governance?.status === 'approved' && !ORDER_FINISHED_STATE_SET.has(o.state)).map(o => {
    const hasValidDue = !!o.due && isCalendarDay(o.due);
    const late = hasValidDue && isCalendarDay(asOf) ? days(o.due, asOf) : 0;
    const status: OrderProgressRow['status'] = !hasValidDue ? 'nodue' : !isCalendarDay(asOf) ? 'ontrack' : late > 0 ? 'overdue' : late >= -7 ? 'soon' : 'ontrack';
    return { id: o.id, code: o.code, customer: o.customer, due: o.due, progress: o.progress, state: o.state, tone: o.tone, status, lateDays: hasValidDue ? Math.max(0, late) : 0 };
  }).sort((a, b) => ({ overdue: 0, soon: 1, ontrack: 2, nodue: 3 }[a.status] - { overdue: 0, soon: 1, ontrack: 2, nodue: 3 }[b.status]) || b.lateDays - a.lateDays || (a.due || '').localeCompare(b.due || ''));
}
export const PROGRESS_STATUS = { overdue: { label: '已逾期', tone: 'bad' }, soon: { label: '7 天内到期', tone: 'warn' }, ontrack: { label: '正常', tone: 'ok' }, nodue: { label: '未填交期', tone: 'neutral' } } as const;

type ReportTab = 'sales' | 'margin' | 'actual' | 'aging' | 'orders' | 'cash';
const PAGE_SIZE = 20;
const buildSalesSortCols = (canReadCustomers: boolean): Pick<Column<CustomerSalesRow>, 'key' | 'sortValue'>[] => [
  { key: 'customer', sortValue: r => (canReadCustomers ? r.customer : '') },
  { key: 'orders', sortValue: r => r.orders },
  { key: 'amount', sortValue: r => r.amount },
  { key: 'invoiced', sortValue: r => r.invoiced },
  { key: 'received', sortValue: r => r.received },
  { key: 'adjusted', sortValue: r => r.adjusted },
  { key: 'open', sortValue: r => r.open },
];
const MARGIN_SORT_COLS: Pick<Column<OrderMarginRow>, 'key' | 'sortValue'>[] = [
  { key: 'code', sortValue: r => r.code },
  { key: 'revenue', sortValue: r => r.revenue },
  { key: 'cost', sortValue: r => r.status === 'masked' ? -Infinity : r.cost },
  { key: 'margin', sortValue: r => r.status === 'masked' ? -Infinity : (r.margin ?? -Infinity) },
  { key: 'rate', sortValue: r => r.status === 'masked' ? -Infinity : (r.rate ?? -Infinity) },
  { key: 'billed', sortValue: r => r.status === 'masked' ? -Infinity : r.billed },
];
const buildCnySortCols = (rebateShown: boolean): Pick<Column<OrderMarginCnyRow>, 'key' | 'sortValue'>[] => [
  { key: 'code', sortValue: r => r.code },
  { key: 'revenue', sortValue: r => r.revenueCny ?? -Infinity },
  { key: 'cost', sortValue: r => r.status === 'masked' ? -Infinity : (r.costCny ?? 0) },
  { key: 'ex', sortValue: r => r.status === 'masked' ? -Infinity : (r.marginEx ?? -Infinity) },
  { key: 'rebate', sortValue: r => !r.domestic && rebateShown ? (r.rebate.used ?? r.rebate.approved) : 0 },
  { key: 'in', sortValue: r => r.status === 'masked' ? -Infinity : (rebateShown ? r.marginIn ?? -Infinity : 0) },
];
const CASH_SORT_COLS: Pick<Column<FinanceMonthRow>, 'key' | 'sortValue'>[] = [
  { key: 'm', sortValue: r => r.month },
];
const buildAgingSortCols = (canReadCustomers: boolean): Pick<Column<AgingRow>, 'key' | 'sortValue'>[] => [
  { key: 'customer', sortValue: r => (canReadCustomers ? r.customer : '') },
  ...AGING_BUCKETS.map(b => ({ key: b.key, sortValue: (r: AgingRow) => r[b.key] })),
  { key: 'total', sortValue: r => r.total },
];
const PROGRESS_SORT_COLS: Pick<Column<OrderProgressRow>, 'key' | 'sortValue'>[] = [
  { key: 'code', sortValue: r => r.code },
  { key: 'due', sortValue: r => r.due },
  { key: 'progress', sortValue: r => r.progress },
];
export function PlatformReportsPage() {
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const workspace = useMistWorkspace(), session = useMistSession(), { route, go } = useNav(), state = workspace.state;
  // 毛利涉及采购成本与利润，订单毛利需同时具备 reports:admin 与 sensitive:profit；资金/核算页签由 reports:admin 门控（核算页内按 sensitive:profit 隐藏毛利）。
  const canSeeMargin = session.hasPermission('reports:admin');
  const canSeeProfit = canSeeMargin && session.hasPermission('sensitive:profit');
  const canOpenView = (v: View) => session.canAccessView ? session.canAccessView(v) : true;
  const canOpenCrm = canOpenView(View.CRM), canOpenOrders = canOpenView(View.Orders);
  const canReadCustomers = session.hasPermission('relations:read');
  const displayCustomer = (name?: string) => canReadCustomers ? (name || '') : (name ? uiText('已隐藏') : '');
  const tab: ReportTab = route.section === 'aging' || route.section === 'orders' || (route.section === 'cash' && canSeeMargin) || (route.section === 'actual' && canSeeMargin) || (route.section === 'margin' && canSeeProfit) ? route.section : 'sales';
  const asOf = platformBusinessDate(businessNow());
  const scope = `${session.sessionKey}:${workspace.workspace?.id || ''}`;
  const saved = route.sourcePosition?.view === 'reports' && route.sourcePosition.scope === scope ? route.sourcePosition : undefined;
  const [from, setFrom] = React.useState(saved?.from ?? ''), [to, setTo] = React.useState(saved?.to ?? ''), [currency, setCurrency] = React.useState(saved?.currency ?? ''), [progressFilter, setProgressFilter] = React.useState(saved?.progress ?? '');
  // 默认口径：有实际结汇用实际结汇，否则有月末汇率用月末暂估，都没有则原币。
  const [viewChoice, setView] = React.useState<MarginView | null>(saved?.fxView ?? null), [fxMonth, setFxMonth] = React.useState(saved?.fxMonth ?? asOf.slice(0, 7));
  const defaultView: MarginView = React.useMemo(
    () => ((state?.fxRecords || []).some(r => r.kind === 'settlement' && !r.reversed) ? 'actual' : (state?.fxPeriodRates || []).some(r => !r.voided) ? 'period' : 'none'),
    [state],
  );
  const view: MarginView = viewChoice ?? defaultView;
  const badFrom = Boolean(from && !isCalendarDay(from));
  const badTo = Boolean(to && !isCalendarDay(to));
  const badRange = Boolean(from && to && !badFrom && !badTo && from > to);
  const badFxMonth = Boolean(tab === 'margin' && (view === 'period' || view === 'actual') && fxMonth && !/^\d{4}-(0[1-9]|1[0-2])$/.test(fxMonth));
  const invalid = badFrom || badTo || badRange || badFxMonth;
  const invalidBannerTitle = badRange
    ? '起始日期不能晚于结束日期'
    : badFxMonth
      ? '暂估月份格式无效（须为 YYYY-MM）'
      : '请填写有效的起止日期（YYYY-MM-DD）';
  const cashResult = React.useMemo<{ rows: FinanceMonthRow[]; error: string }>(() => {
    if (!state || invalid || tab !== 'cash') return { rows: [], error: '' };
    try {
      return { rows: monthlyFinanceSummary(state, from, to), error: '' };
    } catch (cause) {
      return { rows: [], error: cause instanceof Error && cause.message ? cause.message : '资金月报计算失败' };
    }
  }, [state, invalid, tab, from, to]);
  const cashRows = cashResult.rows;
  const cashError = cashResult.error;
  const baseCurrencies = React.useMemo(
    () => [...new Set([...(state?.orders ?? []).map(o => o.currency), ...(state?.invoices ?? []).map(i => i.currency)])],
    [state],
  );
  const currencies = React.useMemo(
    () => [...new Set([...baseCurrencies, ...cashRows.map(r => r.currency), currency])].filter(Boolean).sort(),
    [baseCurrencies, cashRows, currency],
  );
  const [salesBasis, setSalesBasis] = React.useState<SalesBasis>(saved?.basis ?? 'order');
  const [page, setPage] = React.useState(1);
  const [sort, setSort] = React.useState<DataTableSort | null>(null);
  const previousScope = React.useRef(scope);
  React.useEffect(() => {
    if (!saved && previousScope.current === scope) return;
    previousScope.current = scope;
    setFrom(saved?.from ?? '');setTo(saved?.to ?? '');setCurrency(saved?.currency ?? '');setSalesBasis(saved?.basis ?? 'order');
    setProgressFilter(saved?.progress ?? '');setView(saved?.fxView ?? null);setFxMonth(saved?.fxMonth ?? asOf.slice(0, 7));
  }, [scope,saved,asOf]);
  const openSource: typeof go = (...args) => {
    rememberMistSource(route,{view:'reports',scope,from,to,currency,basis:salesBasis,progress:progressFilter,fxView:viewChoice,fxMonth});
    go(...args);
  };
  const sales = React.useMemo(
    () => (state && !invalid && tab === 'sales' ? buildCustomerSales(state, from, to, currency, salesBasis) : []),
    [state, invalid, tab, from, to, currency, salesBasis],
  );
  const cash = React.useMemo(
    () => cashRows.filter(r => !currency || r.currency === currency),
    [cashRows, currency],
  );
  const margin = React.useMemo(
    () => (state && !invalid && tab === 'margin' && view === 'none' ? buildOrderMargin(state, from, to, currency) : []),
    [state, invalid, tab, view, from, to, currency, locale, englishReady],
  );
  const cny = React.useMemo(
    () => (state && !invalid && tab === 'margin' && view !== 'none' ? buildOrderMarginCny(state, view, fxMonth, asOf, from, to, currency) : []),
    [state, invalid, tab, view, fxMonth, asOf, from, to, currency, locale, englishReady],
  );
  const { unallocated, unallocatedError } = React.useMemo(() => {
    if (!state || tab !== 'margin' || view !== 'actual') return { unallocated: [] as ReturnType<typeof fxUnallocatedSettlements>, unallocatedError: false };
    try {
      return { unallocated: fxUnallocatedSettlements(state, asOf), unallocatedError: false };
    } catch {
      return { unallocated: [] as ReturnType<typeof fxUnallocatedSettlements>, unallocatedError: true };
    }
  }, [state, tab, view, asOf]);
  const { cnyOk, cnyTotals } = React.useMemo(() => {
    const ok = cny.filter(r => r.status === 'ok');
    const sum = (pick: (r: OrderMarginCnyRow) => number | null): number | null => {
      let total = BigInt(0);
      for (const r of ok) {
        const v = pick(r);
        if (v === null) return null;
        const cents = signedMinor(v);
        if (cents === null) return null;
        total += cents;
      }
      return Number(total) / 100;
    };
    return {
      cnyOk: ok,
      cnyTotals: { revenue: sum(r => r.revenueCny), ex: sum(r => r.marginEx), rebate: sum(r => r.rebate.used ?? r.rebate.approved), inc: sum(r => r.marginIn), estimated: ok.filter(r => r.estimated).length },
    };
  }, [cny]);
  // 退税金额不可读（无 tax:read 或无 sensitive:tax_base）时，退税与含退税毛利都不显示，避免从毛利差额反推退税。
  const rebateClaimsReceived = React.useMemo(
    () => (state?.exportRebate?.claims || []).filter(c => (c.receipts || []).some(x => !x.reversed)).length,
    [state],
  );
  const rebateView = state ? rebateAccess(state, workspace.workspace?.access?.hidden, session.hasPermission('sensitive:tax_base')) : 'full', rebateShown = rebateView === 'full', rebateHidden = rebateView === 'full' ? '' : REBATE_ACCESS_TEXT[rebateView];
  const marginTotals = React.useMemo(
    () => [...new Set(margin.map(r => r.currency))].flatMap(c => {
      const rows = margin.filter(r => r.currency === c && r.status === 'ok');
      if (!rows.length) return [];
      let rev: bigint | null = BigInt(0);
      let m: bigint | null = BigInt(0);
      for (const r of rows) {
        const rc = signedMinor(r.revenue);
        if (rc === null) { rev = null; break; }
        rev += rc;
      }
      for (const r of rows) {
        const mc = r.margin === null ? null : signedMinor(r.margin);
        if (mc === null) { m = null; break; }
        m += mc;
      }
      return [{
        currency: c,
        revenue: rev !== null ? Number(rev) / 100 : null,
        margin: m !== null ? Number(m) / 100 : null,
        rate: rev !== null && rev !== BigInt(0) && m !== null ? Number(m) / Number(rev) : null,
        orders: rows.length,
      }];
    }),
    [margin],
  );
  const agingAll = React.useMemo(
    () => (state && tab === 'aging' ? buildReceivableAging(state, asOf) : []),
    [state, tab, asOf],
  );
  const aging = React.useMemo(
    () => agingAll.filter(r => !currency || r.currency === currency),
    [agingAll, currency],
  );
  const overdueOrderCount = React.useMemo(() => {
    if (!state) return 0;
    let count = 0;
    for (const o of state.orders) {
      if (o.governance?.status === 'approved' && !ORDER_FINISHED_STATE_SET.has(o.state) && o.due && isCalendarDay(o.due) && isCalendarDay(asOf) && days(o.due, asOf) > 0) count++;
    }
    return count;
  }, [state, asOf]);
  const progress = React.useMemo(
    () => (state && tab === 'orders' ? buildOrderProgress(state, asOf) : []),
    [state, tab, asOf],
  );
  const progressCounts = React.useMemo(() => {
    const counts: Record<OrderProgressRow['status'], number> = { overdue: 0, soon: 0, ontrack: 0, nodue: 0 };
    for (const r of progress) counts[r.status]++;
    return counts;
  }, [progress]);
  const shownProgress = React.useMemo(
    () => progress.filter(r => !progressFilter || r.status === progressFilter),
    [progress, progressFilter],
  );
  // 多币种合计每个币种一行，避免大字号下金额从中间折断。
  const totals = (rows: Array<{ currency: string }>, pick: (r: any) => number): React.ReactNode => {
    const lines = [...new Set(rows.map(r => r.currency))].map(c => {
      let sum: bigint | null = BigInt(0);
      for (const r of rows) {
        if (r.currency !== c) continue;
        const cents = signedMinor(pick(r));
        if (cents === null) { sum = null; break; }
        sum += cents;
      }
      return sum === null ? `${c} —` : `${c} ${money(Number(sum) / 100)}`;
    });
    return lines.length > 1
      ? <span className="mist-stat-lines">{lines.map(l => <span key={l}>{l}</span>)}</span>
      : lines[0]
        ? <span style={{ whiteSpace: 'nowrap', fontSize: 'min(1em, 11cqi)' }}>{lines[0]}</span>
        : '—';
  };
  const shownCurrencies = tab === 'cash' && !currencies.includes('CNY') ? ['CNY', ...currencies] : currencies;
  const currencyFilter = <Field label={uiText("币种")}><span data-ai-guide="reports.filter-currency" data-ai-guide-label={uiText("币种")} style={{ display: 'flex', flexDirection: 'column', width: '100%', minWidth: 0 }}><Select aria-label={uiText("币种")} value={currency} onChange={e => setCurrency(e.target.value)} options={[{ value: '', label: '全部币种（分别统计）' }, ...shownCurrencies.map(c => ({ value: c, label: c }))]} /></span></Field>;

  const compactHeader = (zhLabel: string, enShort: string): React.ReactNode => (
    locale === 'en-US' ? <span title={uiText(zhLabel)}>{enShort}</span> : zhLabel
  );
  const salesColumns: Column<CustomerSalesRow>[] = [
    { key: 'customer', header: '客户', width: 'minmax(150px,1.8fr)', render: r => <div className="mist-col" style={{ gap: 2, alignItems: 'flex-start' }}>{r.customerId && canOpenCrm && canReadCustomers ? <TextLink preserveLabel style={{ textAlign: 'left' }} onClick={() => openSource('crm', r.customerId, { customerId: r.customerId })}>{r.customer}</TextLink> : displayCustomer(r.customer)}<small className="mist-muted">{r.currency}</small></div>, sortValue: r => displayCustomer(r.customer) },
    { key: 'orders', header: compactHeader('订单数', 'Orders'), width: '68px', align: 'right', render: r => r.orders, sortValue: r => r.orders },
    { key: 'amount', header: '订单金额', width: 'minmax(108px,1fr)', align: 'right', render: r => money(r.amount), sortValue: r => r.amount },
    { key: 'invoiced', header: '已开票', width: 'minmax(104px,1fr)', align: 'right', render: r => money(r.invoiced), sortValue: r => r.invoiced },
    { key: 'received', header: '已收', width: 'minmax(104px,1fr)', align: 'right', render: r => money(r.received), sortValue: r => r.received },
    { key: 'adjusted', header: compactHeader('非现金冲减', 'Non-cash adj.'), width: 'minmax(112px,1fr)', align: 'right', render: r => r.adjusted ? money(r.adjusted) : <span className="mist-note">—</span>, sortValue: r => r.adjusted },
    { key: 'open', header: compactHeader('未收', 'Open'), width: 'minmax(104px,1fr)', align: 'right', render: r => money(r.open), sortValue: r => r.open },
  ];
  const marginColumns: Column<OrderMarginRow>[] = [
    { key: 'code', header: '订单', width: 'minmax(140px,1.3fr)', render: r => <div className="mist-col" style={{ gap: 2, alignItems: 'flex-start' }}>{canOpenOrders ? <TextLink style={{ textAlign: 'left' }} onClick={() => openSource('orders/detail', r.id)}>{r.code}</TextLink> : <span>{r.code}</span>}<small className="mist-muted">{displayCustomer(r.customer)}</small></div>, sortValue: r => r.code },
    { key: 'revenue', header: '销售收入', width: 'minmax(112px,1fr)', align: 'right', render: r => <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}><span>{money(r.revenue)}</span><small className="mist-muted">{r.currency}</small></div>, sortValue: r => r.revenue },
    { key: 'cost', header: '采购成本', width: 'minmax(106px,1fr)', align: 'right', render: r => r.status === 'masked' ? <span className="mist-note">{uiText('已隐藏')}</span> : r.purchases && r.status !== 'dataerror' ? money(r.cost) : <span className="mist-note">—</span>, sortValue: r => r.status === 'masked' ? -Infinity : r.cost },
    { key: 'margin', header: '毛利', width: 'minmax(106px,1fr)', align: 'right', render: r => r.status === 'masked' ? <span className="mist-note">{uiText('已隐藏')}</span> : r.margin === null ? <span className="mist-note">—</span> : <b className={r.margin < 0 ? 'mist-tone-bad' : undefined}>{money(r.margin)}</b>, sortValue: r => r.margin ?? -Infinity },
    { key: 'rate', header: compactHeader('毛利率', 'Margin %'), width: '80px', align: 'right', render: r => r.status === 'masked' ? <span className="mist-note">{uiText('已隐藏')}</span> : <span className={r.rate !== null && r.rate < 0 ? 'mist-tone-bad' : undefined}>{percent(r.rate)}</span>, sortValue: r => r.rate ?? -Infinity },
    { key: 'billed', header: compactHeader('已到票', 'Billed'), width: 'minmax(104px,1fr)', align: 'right', render: r => r.status === 'masked' ? <span className="mist-note">{uiText('已隐藏')}</span> : r.billed ? money(r.billed) : <span className="mist-note">—</span>, sortValue: r => r.status === 'masked' ? -Infinity : r.billed },
    { key: 'status', header: '说明', width: 'minmax(146px,1.3fr)', render: r => <><Pill tone={MARGIN_STATUS[r.status].tone}>{uiText(MARGIN_STATUS[r.status].label)}</Pill>{r.domestic && <div className="mist-note">{uiText("含税估算")}</div>}{r.foreign && <div className="mist-note">{uiText("另有 ")}{r.foreign}</div>}{r.pending > 0 && <div className="mist-note">{r.pending}{uiText(" 张采购未批准，未计入")}</div>}</> },
  ];
  const cnyColumns: Column<OrderMarginCnyRow>[] = [
    { key: 'code', header: '订单', width: 'minmax(126px,1.2fr)', render: r => <div className="mist-col" style={{ gap: 2, alignItems: 'flex-start' }}>{canOpenOrders ? <TextLink style={{ textAlign: 'left' }} onClick={() => openSource('orders/detail', r.id)}>{r.code}</TextLink> : <span>{r.code}</span>}<small className="mist-muted">{displayCustomer(r.customer)}</small></div>, sortValue: r => r.code },
    { key: 'revenue', header: '收入', width: 'minmax(142px,1.3fr)', align: 'right', render: r => <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}><span>{uiText(r.revenueCny === null ? '—' : money(r.revenueCny))}</span><small className="mist-muted">{r.currency} {money(r.revenue)}</small><small className={r.fx ? (r.estimated ? 'mist-tone-warn' : 'mist-muted') : 'mist-tone-bad'}>{r.fx ? <>{uiText(r.fx.label)}{r.estimated ? ` · ${uiText('暂估')}` : ''}</> : <>{uiText('缺 ')}{r.currency}{uiText(' 汇率')}</>}</small></div>, sortValue: r => r.revenueCny ?? -Infinity },
    { key: 'cost', header: compactHeader('采购成本', 'Pur. cost'), width: 'minmax(96px,0.95fr)', align: 'right', render: r => r.status === 'masked' ? <span className="mist-note">{uiText('已隐藏')}</span> : r.costCny === null || !r.purchases ? <span className="mist-note">—</span> : money(r.costCny), sortValue: r => r.status === 'masked' ? -Infinity : (r.costCny ?? 0) },
    { key: 'ex', header: compactHeader('毛利 · 不含退税', 'GP (ex. rebate)'), width: 'minmax(106px,1fr)', align: 'right', render: r => r.status === 'masked' ? <span className="mist-note">{uiText('已隐藏')}</span> : r.marginEx === null ? <span className="mist-note">—</span> : <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}><b className={r.marginEx < 0 ? 'mist-tone-bad' : undefined}>{money(r.marginEx)}</b><small className="mist-muted">{percent(r.rateEx)}{r.domestic ? ` · ${uiText('含税估算')}` : ''}</small></div>, sortValue: r => r.marginEx ?? -Infinity },
    { key: 'rebate', header: compactHeader('出口退税', 'Rebate'), width: 'minmax(114px,1.05fr)', align: 'right', render: r => r.domestic ? <span className="mist-note">{uiText("内销不适用")}</span> : !rebateShown ? <span className="mist-note">{uiText(rebateHidden)}</span> : !r.rebate.expected ? <span className="mist-note">{uiText("未申报")}</span> : (() => { const effective = r.rebate.used ?? r.rebate.approved; return <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}><span>{money(effective)}</span><small className={r.rebate.received && r.rebate.received < r.rebate.approved ? 'mist-tone-warn' : 'mist-muted'}>{uiText(r.rebate.approved !== r.rebate.expected ? `应退 ${money(r.rebate.expected)} · ` : '')}{uiText(r.rebate.received ? `到账 ${money(r.rebate.received)}${r.rebate.received !== r.rebate.approved ? ` · 差 ${money(r.rebate.received - r.rebate.approved)}` : ''}` : '未到账')}</small></div>; })(), sortValue: r => !r.domestic && rebateShown ? (r.rebate.used ?? r.rebate.approved) : 0 },
    { key: 'in', header: compactHeader('毛利 · 含退税', 'GP (inc. rebate)'), width: 'minmax(106px,1fr)', align: 'right', render: r => !rebateShown ? <span className="mist-note">{uiText(rebateHidden)}</span> : r.status === 'masked' ? <span className="mist-note">{uiText('已隐藏')}</span> : r.marginIn === null ? <span className="mist-note">—</span> : <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}><b className={r.marginIn < 0 ? 'mist-tone-bad' : undefined}>{money(r.marginIn)}</b><small className="mist-muted">{percent(r.rateIn)}</small></div>, sortValue: r => rebateShown ? r.marginIn ?? -Infinity : 0 },
    { key: 'status', header: '说明', width: 'minmax(108px,1fr)', render: r => <><Pill tone={CNY_STATUS[r.status].tone}>{uiText(CNY_STATUS[r.status].label)}</Pill>{r.domestic && <div className="mist-note">{uiText("含税估算")}</div>}{r.missing.length > 0 && <div className="mist-note">{uiText("缺 ")}{r.missing.map(item => locale === 'en-US' && item.endsWith('（采购）') ? `${item.slice(0, -4)} (${uiText('采购')})` : item).join(locale === 'en-US' ? ', ' : '、')}</div>}{r.pending > 0 && <div className="mist-note">{r.pending}{uiText(" 张采购未批准，未计入")}</div>}</> },
  ];
  const agingColumns: Column<AgingRow>[] = [
    { key: 'customer', header: '客户', width: 'minmax(136px,1.5fr)', render: r => <div className="mist-col" style={{ gap: 2, alignItems: 'flex-start' }}>{r.customerId && canOpenCrm && canReadCustomers ? <TextLink preserveLabel style={{ textAlign: 'left' }} onClick={() => openSource('crm', r.customerId, { customerId: r.customerId })}>{r.customer}</TextLink> : displayCustomer(r.customer)}<small className="mist-muted">{r.currency}</small></div>, sortValue: r => displayCustomer(r.customer) },
    ...AGING_BUCKETS.map(b => ({ key: b.key, header: compactHeader(b.label, AGING_EN_SHORT[b.key]), width: 'minmax(92px,1fr)', align: 'right' as const, render: (r: AgingRow) => r[b.key] ? <span className={b.key === 'over' || b.key === 'd90' ? 'mist-tone-bad' : undefined}>{money(r[b.key])}</span> : <span className="mist-note">—</span>, sortValue: (r: AgingRow) => r[b.key] })),
    { key: 'total', header: compactHeader('未收合计', 'Total'), width: 'minmax(98px,1.05fr)', align: 'right', render: r => <b>{money(r.total)}</b>, sortValue: r => r.total },
  ];
  const progressColumns: Column<OrderProgressRow>[] = [
    { key: 'code', header: '订单', width: 'minmax(140px,1fr)', render: r => canOpenOrders ? <TextLink style={{ textAlign: 'left' }} onClick={() => openSource('orders/detail', r.id)}>{r.code}</TextLink> : <span>{r.code}</span>, sortValue: r => r.code },
    { key: 'customer', header: '客户', width: 'minmax(140px,1.5fr)', render: r => <span>{displayCustomer(r.customer)}</span> },
    { key: 'due', header: '交期', width: '110px', render: r => r.due || '—', sortValue: r => r.due },
    { key: 'progress', header: '生产进度', width: '80px', align: 'right', render: r => r.progress + '%', sortValue: r => r.progress },
    { key: 'status', header: '交期状态', width: '120px', render: r => <Pill tone={PROGRESS_STATUS[r.status].tone}>{uiText(PROGRESS_STATUS[r.status].label)}{r.status === 'overdue' ? ` ${ui`${r.lateDays} 天`}` : ''}</Pill> },
    { key: 'state', header: '当前环节', render: r => uiText(r.state) },
  ];
  const cashColumns: Column<FinanceMonthRow>[] = [
    { key: 'm', header: '月份', width: '86px', render: r => <div className="mist-col" style={{ gap: 2 }}><span>{r.month}</span><small className="mist-muted">{r.currency}</small></div>, sortValue: r => r.month },
    { key: 'in', header: compactHeader('收款', 'Receipts'), width: 'minmax(98px,1fr)', align: 'right', render: r => money(r.cashIn) },
    { key: 'out', header: compactHeader('付款', 'Payments'), width: 'minmax(98px,1fr)', align: 'right', render: r => money(r.cashOut) },
    { key: 'net', header: compactHeader('净流入', 'Net flow'), width: 'minmax(98px,1fr)', align: 'right', render: r => <b className={r.net < 0 ? 'mist-tone-bad' : undefined}>{money(r.net)}</b> },
    { key: 'fxTransfer', header: <span title={`${uiText('结汇转入')} / ${uiText('结汇转出')}`}>{locale === 'en-US' ? 'FX in / out' : '结汇转入/出'}</span>, width: 'minmax(112px,1.15fr)', align: 'right', render: r => (!r.fxTransferIn && !r.fxTransferOut) ? <span className="mist-note">—</span> : <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}>{!!r.fxTransferIn && <span title={uiText('结汇转入')}><small className="mist-muted">{locale === 'en-US' ? 'In ' : '入 '}</small>{money(r.fxTransferIn)}</span>}{!!r.fxTransferOut && <span title={uiText('结汇转出')}><small className="mist-muted">{locale === 'en-US' ? 'Out ' : '出 '}</small>{money(r.fxTransferOut)}</span>}</div> },
    // 无退税计税依据权限时，退税到账流水整笔不下发（access.maskTaxBase），收款与退税都不含这部分：标“已隐藏”而不是“—”。
    { key: 'rb', header: compactHeader('退税到账', 'Rebate'), width: 'minmax(98px,1fr)', align: 'right', render: r => !rebateShown ? <span className="mist-note">{uiText(rebateHidden)}</span> : r.rebate ? money(r.rebate) : <span className="mist-note">—</span> },
    { key: 'fx', header: compactHeader('汇兑损益', 'FX P&L'), width: 'minmax(96px,1fr)', align: 'right', render: r => r.fx ? <span className={r.fx < 0 ? 'mist-tone-bad' : undefined}>{money(r.fx)}</span> : <span className="mist-note">—</span> },
    { key: 'ex', header: '费用', width: 'minmax(90px,0.9fr)', align: 'right', render: r => r.expense ? money(r.expense) : <span className="mist-note">—</span> },
  ];
  const sortScopeKey = JSON.stringify([scope, tab, tab === 'margin' ? (view === 'none' ? 'none' : 'cny') : '']);
  const prevSortScopeRef = React.useRef(sortScopeKey);
  const effectiveSort = prevSortScopeRef.current !== sortScopeKey ? null : sort;
  React.useEffect(() => {
    if (prevSortScopeRef.current !== sortScopeKey) {
      prevSortScopeRef.current = sortScopeKey;
      setSort(null);
    }
  }, [sortScopeKey]);
  const activeRowCount = tab === 'sales' ? sales.length
    : tab === 'margin' ? (view === 'none' ? margin.length : cny.length)
    : tab === 'cash' ? cash.length
    : tab === 'aging' ? aging.length
    : tab === 'orders' ? shownProgress.length
    : 0;
  const pages = Math.max(1, Math.ceil(activeRowCount / PAGE_SIZE));
  const pageFilterKey = JSON.stringify([scope, tab, from, to, currency, salesBasis, progressFilter, view, fxMonth]);
  const prevPageFilterKeyRef = React.useRef(pageFilterKey);
  const currentPage = prevPageFilterKeyRef.current !== pageFilterKey ? 1 : Math.min(page, pages);
  React.useEffect(() => {
    if (prevPageFilterKeyRef.current !== pageFilterKey) {
      prevPageFilterKeyRef.current = pageFilterKey;
      setPage(1);
    } else if (page > pages) {
      setPage(pages);
    }
  }, [pageFilterKey, page, pages]);
  const pageStart = (currentPage - 1) * PAGE_SIZE;
  const pageEnd = pageStart + PAGE_SIZE;
  const handleSortChange = (next: DataTableSort | null) => { setSort(next); setPage(1); };
  const paginationFooter = pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined;
  const sortedSales = React.useMemo(() => sortTableRows(sales, buildSalesSortCols(canReadCustomers), effectiveSort), [sales, canReadCustomers, effectiveSort]);
  const sortedMargin = React.useMemo(() => sortTableRows(margin, MARGIN_SORT_COLS, effectiveSort), [margin, effectiveSort]);
  const sortedCny = React.useMemo(() => sortTableRows(cny, buildCnySortCols(rebateShown), effectiveSort), [cny, rebateShown, effectiveSort]);
  const sortedCash = React.useMemo(() => sortTableRows(cash, CASH_SORT_COLS, effectiveSort), [cash, effectiveSort]);
  const sortedAging = React.useMemo(() => sortTableRows(aging, buildAgingSortCols(canReadCustomers), effectiveSort), [aging, canReadCustomers, effectiveSort]);
  const sortedProgress = React.useMemo(() => sortTableRows(shownProgress, PROGRESS_SORT_COLS, effectiveSort), [shownProgress, effectiveSort]);
  const pagedSales = tab === 'sales' ? sortedSales.slice(pageStart, pageEnd) : [];
  const pagedMargin = tab === 'margin' && view === 'none' ? sortedMargin.slice(pageStart, pageEnd) : [];
  const pagedCny = tab === 'margin' && view !== 'none' ? sortedCny.slice(pageStart, pageEnd) : [];
  const pagedCash = tab === 'cash' ? sortedCash.slice(pageStart, pageEnd) : [];
  const pagedAging = tab === 'aging' ? sortedAging.slice(pageStart, pageEnd) : [];
  const pagedProgress = tab === 'orders' ? sortedProgress.slice(pageStart, pageEnd) : [];
  const cannotExport = !state || ((invalid || (tab === 'cash' && !!cashError)) && (tab === 'sales' || tab === 'margin' || tab === 'cash'));
  const exportCurrent = (format: 'csv' | 'xlsx' = 'csv') => {
    if (cannotExport) return;
    const out = (name: string, headers: string[], rows: unknown[][]) => {
      const localHeaders = headers.map(h => uiText(h));
      return format === 'xlsx' ? downloadModuleXlsx(name.replace(/\.csv$/, '.xlsx'), [{ name: name.replace(/\.csv$/, ''), headers: localHeaders, rows }]) : downloadModuleCsv(name, localHeaders, rows);
    };
    if (tab === 'sales') out(`${uiText('客户销售额')}.csv`, ['客户', '币种', '订单数', '订单金额', '已开票', '已收', '非现金冲减', '未收'], sortedSales.map(r => [displayCustomer(r.customer), r.currency, r.orders, r.amount, r.invoiced, r.received, r.adjusted, r.open]));
    else if (tab === 'margin' && view !== 'none') out(`${uiText('订单毛利')}-${uiText('人民币')}-${uiText(FX_BASIS_LABEL[view])}.csv`, ['订单', '客户', '币种', '原币收入', '汇率口径', '汇率', '暂估', '收入CNY', '采购成本CNY', '毛利不含退税', '毛利率不含退税%', '退税核准或应退', '退税应退', '退税到账', '毛利含退税', '毛利率含退税%', '说明'], sortedCny.map(r => [r.code, displayCustomer(r.customer), r.currency, r.revenue, uiText(FX_BASIS_LABEL[view]), r.fx ? Math.round(r.fx.rate * 1e6) / 1e6 : '', r.estimated ? uiText('是') : '', r.revenueCny ?? '', r.status === 'masked' ? uiText('已隐藏') : (r.costCny ?? ''), r.status === 'masked' ? uiText('已隐藏') : (r.marginEx ?? ''), r.status === 'masked' ? uiText('已隐藏') : (r.rateEx === null ? '' : Math.round(r.rateEx * 1000) / 10), ...(r.domestic ? [uiText('内销不适用'), '', '', r.status === 'masked' ? uiText('已隐藏') : (r.marginIn ?? ''), r.status === 'masked' ? uiText('已隐藏') : (r.rateIn === null ? '' : Math.round(r.rateIn * 1000) / 10)] : rebateShown ? [r.rebate.used ?? r.rebate.approved, r.rebate.expected, r.rebate.received, r.status === 'masked' ? uiText('已隐藏') : (r.marginIn ?? ''), r.status === 'masked' ? uiText('已隐藏') : (r.rateIn === null ? '' : Math.round(r.rateIn * 1000) / 10)] : Array(5).fill(uiText(rebateHidden))), uiText(CNY_STATUS[r.status].label) + (r.missing.length ? ' ' + r.missing.map(item => locale === 'en-US' && item.endsWith('（采购）') ? `${item.slice(0, -4)} (${uiText('采购')})` : item).join('/') : '') + (r.domestic ? ' · ' + uiText('含税估算') : '')]));
    else if (tab === 'margin') out(`${uiText('订单毛利')}.csv`, ['订单', '客户', '币种', '销售收入', '采购成本', '毛利', '毛利率%', '已到票', '说明', '异币种采购', '未批准采购数'], sortedMargin.map(r => [r.code, displayCustomer(r.customer), r.currency, r.revenue, r.status === 'masked' ? uiText('已隐藏') : (r.purchases && r.status !== 'dataerror' ? r.cost : ''), r.status === 'masked' ? uiText('已隐藏') : (r.margin ?? ''), r.status === 'masked' ? uiText('已隐藏') : (r.rate === null ? '' : Math.round(r.rate * 1000) / 10), r.status === 'masked' ? uiText('已隐藏') : r.billed, uiText(MARGIN_STATUS[r.status].label) + (r.domestic ? ' · ' + uiText('含税估算') : ''), r.foreign, r.pending]));
    else if (tab === 'cash') out(`${uiText('资金月报')}.csv`, ['月份', '币种', '收款', '付款', '净流入', '结汇转入', '结汇转出', '退税到账', '汇兑损益', '费用'], sortedCash.map(r => [r.month, r.currency, r.cashIn, r.cashOut, r.net, r.fxTransferIn ?? 0, r.fxTransferOut ?? 0, rebateShown ? r.rebate : uiText(rebateHidden), r.fx, r.expense]));
    else if (tab === 'aging') out(`${uiText('应收账龄')}-${asOf}.csv`, ['客户', '币种', ...AGING_BUCKETS.map(b => b.label), '未收合计'], sortedAging.map(r => [displayCustomer(r.customer), r.currency, ...AGING_BUCKETS.map(b => r[b.key]), r.total]));
    else out(`${uiText('订单进度')}-${asOf}.csv`, ['订单', '客户', '交期', '生产进度%', '交期状态', '逾期天数', '当前环节'], sortedProgress.map(r => [r.code, displayCustomer(r.customer), r.due, r.progress, uiText(PROGRESS_STATUS[r.status].label), r.lateDays, uiText(r.state)]));
  };

  if(!state)return <MistPage width="wide"><PageHeader title={uiText('报表中心')} actions={<Button icon={RefreshCw} disabled={workspace.loading} onClick={()=>void workspace.refresh()}>{uiText('刷新')}</Button>}/>{workspace.error&&<FailureNotice title={'读取失败'} detail={workspace.error}/>}<EmptyState title={uiText(workspace.loading?'正在读取报表':'报表未读取')} compact/></MistPage>;
  return <MistPage width="wide">
    <PageHeader title={uiText("报表中心")} actions={<><Button icon={Printer} data-ai-guide="reports.print" data-ai-guide-label={uiText("打印")} onClick={() => window.print()}>{uiText("打印")}</Button>{tab !== 'actual' && <><Button icon={Download} disabled={cannotExport} data-ai-guide="reports.export-csv" data-ai-guide-label={uiText("导出 CSV")} onClick={() => exportCurrent('csv')}>{uiText("导出 CSV")}</Button><Button icon={Download} disabled={cannotExport} data-ai-guide="reports.export-xlsx" data-ai-guide-label={uiText("导出 Excel")} onClick={() => exportCurrent('xlsx')}>{uiText("导出 Excel")}</Button></>}</>} />
    {workspace.error && <FailureNotice title={"读取失败"} detail={workspace.error} />}
    {state && <ReportSchedules state={state} canAdmin={canSeeMargin} asOf={asOf} />}
    <Tabs<ReportTab> value={tab} onChange={next => go('reports', undefined, { section: next })} options={[{ value: 'sales', label: '客户销售额', guideKey: 'reports.tab.sales', guideLabel: uiText('客户销售额') }, ...(canSeeProfit ? [{ value: 'margin' as const, label: '订单毛利', guideKey: 'reports.tab.margin', guideLabel: uiText('订单毛利') }] : []), ...(canSeeMargin ? [{ value: 'actual' as const, label: '订单核算', guideKey: 'reports.tab.actual', guideLabel: uiText('订单核算') }] : []), { value: 'aging', label: '应收账龄', guideKey: 'reports.tab.aging', guideLabel: uiText('应收账龄') }, ...(canSeeMargin ? [{ value: 'cash' as const, label: '资金月报', guideKey: 'reports.tab.cash', guideLabel: uiText('资金月报') }] : []), { value: 'orders', label: '订单进度与逾期', count: overdueOrderCount || undefined, guideKey: 'reports.tab.orders', guideLabel: uiText('订单进度与逾期') }]} />
    <section className="mist-section" data-report-results>{tab === 'sales' ? <>
      <Toolbar><Field label={uiText("统计日期")}><Select aria-label={uiText("统计日期")} value={salesBasis} onChange={e => setSalesBasis(e.target.value as SalesBasis)} options={(Object.keys(SALES_BASIS_LABEL) as SalesBasis[]).map(k => ({ value: k, label: SALES_BASIS_LABEL[k] }))} /></Field><Field label={uiText("起日")}><TextInput aria-label={uiText("起日")} type="date" value={from} onChange={e => setFrom(e.target.value)} /></Field><Field label={uiText("止日")}><TextInput aria-label={uiText("止日")} type="date" value={to} onChange={e => setTo(e.target.value)} /></Field>{currencyFilter}</Toolbar>
      {invalid && <Banner tone="bad" title={uiText(invalidBannerTitle)} />}
      <StatGrid cols={3}><StatCard icon={Package} label={uiText("订单金额")} value={totals(sales, r => r.amount)} /><StatCard icon={Receipt} label={uiText("已收")} value={totals(sales, r => r.received)} /><StatCard icon={Clock} label={uiText("未收")} value={totals(sales, r => r.open)} /></StatGrid>
      <section className="mist-section"><Card><DataTable ariaLabel={uiText("客户销售额")} rows={pagedSales} rowKey={r => r.id} loading={workspace.loading} columns={salesColumns} sort={effectiveSort} onSortChange={handleSortChange} sortRowsExternally minWidth={900} empty={<EmptyState title={uiText("当前范围没有订单")} description={uiText("调整日期或币种后重新查看。")} action={from || to || currency ? <Button onClick={() => { setFrom(''); setTo(''); setCurrency(''); }}>{uiText("清除筛选")}</Button> : undefined} />} footer={paginationFooter} /></Card></section>
      <p className="mist-note">{ui`按${uiText(SALES_BASIS_LABEL[salesBasis])}统计；“已收”仅计银行核销实收，贷项、扣费与核销调整单列“非现金冲减”。`}</p>
    </> : tab === 'margin' ? <>
      <Toolbar><Field label={uiText("订单创建起日")}><TextInput aria-label={uiText("订单创建起日")} type="date" value={from} onChange={e => setFrom(e.target.value)} /></Field><Field label={uiText("订单创建止日")}><TextInput aria-label={uiText("订单创建止日")} type="date" value={to} onChange={e => setTo(e.target.value)} /></Field>{currencyFilter}
        <Field label={uiText("折算口径")}><span data-ai-guide="reports.fx-basis" data-ai-guide-label={uiText("折算口径")} style={{ display: 'flex', flexDirection: 'column', width: '100%', minWidth: 0 }}><Select aria-label={uiText("折算口径")} value={view} onChange={e => setView(e.target.value as MarginView)} options={[{ value: 'actual', label: '人民币 · 实际结汇' }, { value: 'period', label: '人民币 · 月末暂估' }, { value: 'quote', label: '人民币 · 报价预计' }, { value: 'none', label: '原币（不折算）' }]} /></span></Field>
        {(view === 'period' || view === 'actual') && <Field label={uiText("暂估月份")}><TextInput type="month" aria-label={uiText("暂估月份")} value={fxMonth} onChange={e => setFxMonth(e.target.value)} /></Field>}</Toolbar>
      {invalid && <Banner tone="bad" title={uiText(invalidBannerTitle)} />}
      {view === 'none' ? <>
        <StatGrid>{marginTotals.length ? marginTotals.map(t => <StatCard key={t.currency} icon={TrendingUp} label={ui`${t.currency} 毛利 · ${t.orders} 单`} value={t.margin === null ? uiText('待核对') : money(t.margin)} foot={t.margin === null ? undefined : ui`毛利率 ${percent(t.rate)}`} />) : <StatCard icon={TrendingUp} label={uiText("毛利")} value="—" foot={margin.length ? uiText("暂无可算订单") : undefined} />}</StatGrid>
        <section className="mist-section"><Card><DataTable ariaLabel={uiText("订单毛利")} rows={pagedMargin} rowKey={r => r.id} loading={workspace.loading} columns={marginColumns} sort={effectiveSort} onSortChange={handleSortChange} sortRowsExternally minWidth={920} empty={<EmptyState title={uiText("当前范围没有已生效订单")} description={uiText("草稿、待审批或被退回的订单不计入毛利。")} action={from || to || currency ? <Button onClick={() => { setFrom(''); setTo(''); setCurrency(''); }}>{uiText("清除筛选")}</Button> : undefined} />} footer={paginationFooter} /></Card></section>
        <p className="mist-note">{uiText("合同采购额口径（未计结算扣款、费用与退税；实际结算扣款后采购额见“订单核算”）。")}</p>
      </> : <>
        <StatGrid>
          <StatCard icon={Package} label={ui`收入 CNY · ${cnyOk.length} 单`} value={cnyTotals.revenue === null ? uiText('待核对') : money(cnyTotals.revenue)} />
          <StatCard icon={TrendingUp} label={uiText("毛利 · 不含退税")} value={cnyTotals.ex === null ? uiText('待核对') : money(cnyTotals.ex)} foot={cnyTotals.ex === null ? undefined : ui`毛利率 ${percent(cnyTotals.revenue ? cnyTotals.ex / cnyTotals.revenue : null)}`} />
          <StatCard icon={Receipt} label={uiText("出口退税（核准 / 应退）")} value={rebateShown ? (cnyTotals.rebate === null ? uiText('待核对') : money(cnyTotals.rebate)) : uiText(rebateHidden)} />
          <StatCard icon={TrendingUp} label={uiText("毛利 · 含退税")} value={rebateShown ? (cnyTotals.inc === null ? uiText('待核对') : money(cnyTotals.inc)) : uiText(rebateHidden)} foot={rebateShown && cnyTotals.inc !== null ? ui`毛利率 ${percent(cnyTotals.revenue ? cnyTotals.inc / cnyTotals.revenue : null)}` : undefined} />
        </StatGrid>
        {cnyTotals.estimated > 0 && <Banner tone="warn" title={view === 'actual' ? ui`${cnyTotals.estimated} 单含暂估部分` : ui`${cnyTotals.estimated} 单按暂估 / 预计汇率折算`} preserveTitle>{uiText(view === 'actual' ? '已收未结汇（外币留存）与未收部分按所选月份的月末汇率暂估；结汇并分配到对应到账后转为实际汇率。' : view === 'period' ? '月末暂估汇率仅用于管理报表，结汇后以实际结汇口径为准。' : '报价预计汇率取订单来源报价版本上的报价汇率，仅反映报价时的预期。')}</Banner>}
        {view === 'actual' && unallocatedError && <Banner tone="bad" title={uiText('数据待核对')}>{uiText('未分配结汇数据异常，请核对结汇记录。')}</Banner>}
        {view === 'actual' && unallocated.length > 0 && <Banner tone="accent" title={ui`有结汇未对应到账：${unallocated.map(u => ui`${u.currency} ${money(u.amount)}（${u.count} 笔）`).join(locale === 'en-US' ? ', ' : '、')}`} preserveTitle>{uiText("未对应到账的结汇不计入任何订单。请在“账户与余额 → 锁汇 / 结汇”为该结汇补登对应到账。")}</Banner>}
        <section className="mist-section"><Card><DataTable ariaLabel={uiText("订单毛利（人民币）")} rows={pagedCny} rowKey={r => r.id} loading={workspace.loading} columns={cnyColumns} sort={effectiveSort} onSortChange={handleSortChange} sortRowsExternally minWidth={920} empty={<EmptyState title={uiText("当前范围没有已生效订单")} description={uiText("草稿、待审批或被退回的订单不计入毛利。")} action={from || to || currency ? <Button onClick={() => { setFrom(''); setTo(''); setCurrency(''); }}>{uiText("清除筛选")}</Button> : undefined} />} footer={paginationFooter} /></Card></section>
        <p className="mist-note">{uiText(FX_BASIS_LABEL[view])} · {uiText("合同采购额口径（实际结算扣款后采购额及费用见“订单核算”）；少收结清退税按实收计入含退税毛利。")}</p>
      </>}
    </> : tab === 'cash' ? <>
      <Toolbar><Field label={uiText("起日")}><TextInput aria-label={uiText("起日")} type="date" value={from} onChange={e => setFrom(e.target.value)} /></Field><Field label={uiText("止日")}><TextInput aria-label={uiText("止日")} type="date" value={to} onChange={e => setTo(e.target.value)} /></Field>{currencyFilter}</Toolbar>
      {invalid && <Banner tone="bad" title={uiText(invalidBannerTitle)} />}
      {cashError ? <FailureNotice title={uiText("资金月报计算失败")} detail={uiText(cashError)} /> : <section className="mist-section"><Card><DataTable ariaLabel={uiText("资金月报")} rows={pagedCash} rowKey={r => r.month + '|' + r.currency} loading={workspace.loading} minWidth={916} columns={cashColumns} sort={effectiveSort} onSortChange={handleSortChange} sortRowsExternally empty={<EmptyState title={uiText("当前范围没有资金记录")} action={from || to || currency ? <Button onClick={() => { setFrom(''); setTo(''); setCurrency(''); }}>{uiText("清除筛选")}</Button> : undefined} />} footer={paginationFooter} /></Card></section>}
      <p className="mist-note">{uiText("净流入 = 收款 − 付款（不含账户间结汇转入/转出）。")}{!rebateShown && rebateClaimsReceived > 0 ? uiText(" 收款不含出口退税到账。") : ''}</p>
    </> : tab === 'actual' ? (state ? <><p className="mist-note" style={{ marginBottom: 12 }}>{uiText("实际结算扣款后采购额口径，含费用、红冲与坏账（合同采购额预估见“订单毛利”）。")}</p><OrderActualCostPanel key={route.id || ''} initialOrderId={route.id} state={state} rebate={rebateView} profitHidden={!session.hasPermission('sensitive:profit')} materialCostBasis={workspace.workspace?.costMaterialBasis === null ? null : workspace.workspace?.costMaterialBasis??(workspace.workspace?.access?.hidden.some(section=>section.key==='inventory')?null:undefined)} claimCostBasis={workspace.workspace?.costClaimBasis===null?null:workspace.workspace?.access?.hidden.some(section=>section.key==='claims')?workspace.workspace.costClaimBasis??null:undefined} asOf={asOf} canWrite={!!session.localMode || session.hasPermission('invoices:write')} busy={workspace.loading || workspace.saving || !!workspace.pending || !!workspace.pendingCreate} inFlight={workspace.saving} run={(c, options) => (options?.expectedRevision !== undefined ? workspace.run(c, { expectedRevision: options.expectedRevision }) : workspace.run(c))} onErrorPresented={workspace.dismissError} onOpenFx={session.canAccessView('payment-vouchers' as any) ? () => go('payment-vouchers', undefined, { section: 'accounts' }) : undefined} /></> : <EmptyState title={uiText("正在读取数据")} compact />) : tab === 'aging' ? <>
      <Toolbar right={<span className="mist-note">{uiText("截至 ")}{asOf}</span>}>{currencyFilter}</Toolbar>
      <StatGrid cols={3}>{AGING_BUCKETS.map(b => <StatCard key={b.key} icon={Clock} label={uiText(b.label)} value={totals(aging, r => r[b.key])} />)}</StatGrid>
      <section className="mist-section"><Card><DataTable ariaLabel={uiText("应收账龄")} rows={pagedAging} rowKey={r => r.id} loading={workspace.loading} columns={agingColumns} sort={effectiveSort} onSortChange={handleSortChange} sortRowsExternally minWidth={920} empty={<EmptyState title={uiText("没有未收应收")} description={uiText("有效发票均已收清。")} action={currency ? <Button onClick={() => setCurrency('')}>{uiText("清除筛选")}</Button> : undefined} />} footer={paginationFooter} /></Card></section>
      {(session.canAccessView(View.Invoices) || session.canAccessView(View.PaymentVouchers)) && <div className="mist-row" style={{ flexWrap: 'wrap' }}>{session.canAccessView(View.Invoices) && <Button data-ai-sensitive="false" onClick={() => openSource('invoices')}>{uiText("查看发票")}</Button>}{session.canAccessView(View.PaymentVouchers) && <Button data-ai-sensitive="false" onClick={() => openSource('payment-vouchers')}>{uiText("查看到账与核销")}</Button>}</div>}
    </> : <>
      <Toolbar right={<span className="mist-note">{uiText("截至 ")}{asOf}{uiText(" · 只含尚未履行完毕的订单")}</span>}><Field label={uiText("交期状态")}><Select aria-label={uiText("交期状态")} value={progressFilter} onChange={e => setProgressFilter(e.target.value)} options={[{ value: '', label: '全部' }, ...Object.entries(PROGRESS_STATUS).map(([value, s]) => ({ value, label: s.label }))]} /></Field></Toolbar>
      <StatGrid>{(Object.keys(PROGRESS_STATUS) as Array<keyof typeof PROGRESS_STATUS>).map(k => <StatCard key={k} icon={Package} label={uiText(PROGRESS_STATUS[k].label)} value={progressCounts[k]} onClick={() => setProgressFilter(k)} />)}</StatGrid>
      <section className="mist-section"><Card><DataTable ariaLabel={uiText("订单进度")} rows={pagedProgress} rowKey={r => r.id} loading={workspace.loading} columns={progressColumns} sort={effectiveSort} onSortChange={handleSortChange} sortRowsExternally empty={<EmptyState title={uiText("没有符合条件的未完成订单")} action={progressFilter ? <Button onClick={() => setProgressFilter('')}>{uiText("清除筛选")}</Button> : undefined} />} footer={paginationFooter} /></Card></section>
    </>}</section>
  </MistPage>;
}
