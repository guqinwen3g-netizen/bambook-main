import { addToMapRounded } from './numericMap';
/**
 * 关系智库「在手业务」（服务端与页面同一口径）：
 * 客户侧——进行中订单、未关闭报价、进行中商机、未收/待确认发票（含期初、开发费、索样费等非订单应收）、待处理或已寄出待开票索样；
 * 供应商侧——未到齐的采购单、未结清或暂挂应付票据。
 * 还有在手业务时不能归档关系档案（2026-11：拦截从页面补到服务端 market.relation.status）。
 */
import type { MistInvoice, MistState } from './mistWorkspace';
import type { MarketQuotation, MarketRelation } from './mistMarket';
import type { MistSampleRequest } from './mistSampleRequests';
import { customerHandoverScope } from './mistHandover';
import { mistInvoiceCustomerId } from './mistOpeningBalance';
import { billHeld, billOpenMinor, type SupplierBill } from './mistPayables';
import { quotationConversionComplete } from './mistQuotationLineConversion';
import { isPendingFinanceMistInvoice } from './mistWorkspacePure';

function invoiceCustomerId(state: MistState, inv: MistInvoice): string | undefined {
  return mistInvoiceCustomerId({ orders: state.orders || [], devs: state.devs || [] }, inv)
    || (inv.sampleRequestId ? (state.sampleRequests || []).find(sr => sr.id === inv.sampleRequestId)?.customerId : undefined);
}

/** 收费索样申请是否已开具关联的有效（未作废且未被财务驳回）样品费应收发票。 */
function sampleRequestHasValidInvoice(state: MistState, sr: MistSampleRequest): boolean {
  return (state.invoices || []).some(inv =>
    !inv.voidedAt
    && inv.financeStatus !== 'rejected'
    && (inv.sampleRequestId === sr.id || (!!sr.fee?.invoiceId && inv.id === sr.fee.invoiceId)),
  );
}

/** 未关闭报价：草稿、待审批、已发送、已接受但还没全部转单。 */
export function quotationOpen(q: MarketQuotation) {
  if (quotationConversionComplete(q)) return false;
  return !['Rejected', 'Expired', 'Voided'].includes(q.status);
}
export function supplierOpenPurchases(state: MistState | null, supplierId: string) {
  const f = state?.fulfillment;
  return (f?.purchases || []).filter(p => p.supplierId === supplierId && p.state !== 'rejected' && p.state !== 'cancelled'
    && Math.round((f?.receipts || []).filter(r => r.purchaseId === p.id && !r.reversed).reduce((n, r) => n + r.quantity, 0) * 10000) < Math.round(p.quantity * 10000));
}
export function supplierOpenPayableBills(state: MistState | null, supplierId: string): SupplierBill[] {
  if (!state?.payables?.bills?.length) return [];
  const payablesRoot = {
    ...state,
    payables: {
      ...state.payables,
      bills: state.payables.bills || [],
      payments: state.payables.payments || [],
      allocations: state.payables.allocations || [],
    },
  };
  return state.payables.bills.filter(b => {
    if (b.supplierId !== supplierId || b.state !== 'open') return false;
    const safeBill = Array.isArray(b.lines) ? b : { ...b, lines: [] };
    return billHeld(safeBill) || billOpenMinor(payablesRoot, safeBill) > 0;
  });
}
export function relationBusiness(state: MistState | null, r: MarketRelation) {
  const orders = state && r.customerId ? customerHandoverScope(state, r.customerId).orders : [];
  const quotations = r.customerId ? (state?.market.quotations || []).filter(q => q.customerId === r.customerId && quotationOpen(q)) : [];
  const opportunities = r.customerId ? (state?.crm.opportunities || []).filter(o => o.customerId === r.customerId && o.stage !== 'won' && o.stage !== 'lost') : [];
  const receivable = new Map<string, number>();
  const invoices: MistInvoice[] = [];
  if (state && r.customerId) {
    for (const inv of state.invoices || []) {
      if (inv.voidedAt || inv.financeStatus === 'rejected') continue;
      if (invoiceCustomerId(state, inv) !== r.customerId) continue;
      const pending = isPendingFinanceMistInvoice(inv);
      const outstanding = pending ? (inv.open > 0 ? inv.open : inv.amount) : inv.open;
      if (!pending && !(outstanding > 0)) continue;
      invoices.push(inv);
      if (outstanding > 0) addToMapRounded(receivable, inv.currency, outstanding, 2);
    }
  }
  const sampleRequests: MistSampleRequest[] = state && r.customerId
    ? (state.sampleRequests || []).filter(sr =>
      sr.customerId === r.customerId && (
        sr.state === 'open'
        || (sr.state === 'sent' && typeof sr.fee?.amount === 'number' && Number.isFinite(sr.fee.amount) && sr.fee.amount > 0 && !sampleRequestHasValidInvoice(state, sr))
      ))
    : [];
  const purchases = r.supplierId ? supplierOpenPurchases(state, r.supplierId) : [];
  const payableBills = r.supplierId ? supplierOpenPayableBills(state, r.supplierId) : [];
  return {
    orders,
    quotations,
    opportunities,
    invoices,
    sampleRequests,
    receivable: [...receivable.entries()],
    purchases,
    payableBills,
    total: orders.length + quotations.length + opportunities.length + invoices.length + sampleRequests.length + purchases.length + payableBills.length,
  };
}
