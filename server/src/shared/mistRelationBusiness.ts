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
import {
  billHeld,
  billOpenMinor,
  purchasePrepaymentAvailableMinor,
  settlementInvoicedMinor,
  settlementNetMinor,
  supplierPaymentUnallocatedMinor,
  type PaymentRequest,
  type SupplierBill,
  type SupplierSettlement,
} from './mistPayables';
import type { MistRfq } from './mistSourcing';
import { quotationConversionComplete } from './mistQuotationLineConversion';
import { isCreditApplicationActive, isPendingFinanceMistInvoice, mistMoneyMinor } from './mistWorkspacePure';
import { platformCreditEffectiveAmount } from './mistPlatform';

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
  const customerOrderIds = state && r.customerId
    ? new Set((state.orders || []).filter(o => o.customerId === r.customerId).map(o => o.id))
    : new Set<string>();
  const devs = state && r.customerId
    ? (state.devs || []).filter(d => d.customerId === r.customerId && !d.closure && Array.isArray(d.versionIds) && d.versionIds.length > 0)
    : [];
  const letterOfCredits = state && r.customerId
    ? (state.letterOfCredits || []).filter(lc => !lc.cancelled && lc.orderIds.some(oid => customerOrderIds.has(oid)))
    : [];
  const claims = state && r.customerId
    ? (state.platform?.claims || []).filter(c =>
      c.state !== 'Closed' && c.state !== 'Cancelled'
      && ((c.orderId && customerOrderIds.has(c.orderId))
        || (c.invoiceId && (state.invoices || []).some(inv => inv.id === c.invoiceId && invoiceCustomerId(state, inv) === r.customerId))))
    : [];
  const credits = state && r.customerId
    ? (state.platform?.credits || []).filter(cr => {
      if (cr.customerId !== r.customerId) return false;
      const base = platformCreditEffectiveAmount(cr);
      try {
        const used = (state.platform?.creditApplications || [])
          .filter(app => app.creditId === cr.id && isCreditApplicationActive(state, app))
          .reduce((sum, app) => sum + mistMoneyMinor(app.amount), 0);
        return mistMoneyMinor(base) - used > 0;
      } catch {
        return base > 0;
      }
    })
    : [];
  const shippingPlans = state && r.customerId
    ? (state.fulfillment?.shippingPlans || []).filter(sp =>
      sp.state === 'planned' && (sp.customerId === r.customerId || (sp.lines || []).some(l => customerOrderIds.has(l.orderId))))
    : [];
  const orderFundings = state && r.customerId
    ? (state.orderFunding?.assignments || []).filter(a => a.state === 'active' && (a.customerId === r.customerId || (!!a.orderId && customerOrderIds.has(a.orderId))))
    : [];
  const purchases = r.supplierId ? supplierOpenPurchases(state, r.supplierId) : [];
  const payableBills = r.supplierId ? supplierOpenPayableBills(state, r.supplierId) : [];
  const payablesRoot = state
    ? {
        ...state,
        payables: {
          bills: [],
          payments: [],
          allocations: [],
          plans: [],
          requests: [],
          settlements: [],
          deductions: [],
          prepaymentMoves: [],
          reversals: [],
          ...(state.payables || {}),
        },
      }
    : null;
  const payableSettlements: SupplierSettlement[] = payablesRoot && r.supplierId
    ? (payablesRoot.payables.settlements || []).filter(st => {
        if (st.supplierId !== r.supplierId) return false;
        if (st.state === 'pending') return true;
        if (st.state !== 'confirmed') return false;
        try {
          return settlementNetMinor(st) - settlementInvoicedMinor(payablesRoot, st.id) > 0;
        } catch {
          return true;
        }
      })
    : [];
  const payableRequests: PaymentRequest[] = payablesRoot && r.supplierId
    ? (payablesRoot.payables.requests || []).filter(req => req.supplierId === r.supplierId && (req.state === 'pending' || req.state === 'approved'))
    : [];
  const supplierPrepayments: Array<{ kind: 'payment' | 'purchase'; id: string }> = [];
  if (payablesRoot && r.supplierId) {
    for (const pay of payablesRoot.payables.payments || []) {
      if (pay.supplierId !== r.supplierId) continue;
      try {
        if (supplierPaymentUnallocatedMinor(payablesRoot, pay) > 0) {
          supplierPrepayments.push({ kind: 'payment', id: pay.id });
        }
      } catch {
        supplierPrepayments.push({ kind: 'payment', id: pay.id });
      }
    }
    for (const po of state?.fulfillment?.purchases || []) {
      if (po.supplierId !== r.supplierId) continue;
      try {
        if (purchasePrepaymentAvailableMinor(payablesRoot, po.id) > 0) {
          supplierPrepayments.push({ kind: 'purchase', id: po.id });
        }
      } catch {
        supplierPrepayments.push({ kind: 'purchase', id: po.id });
      }
    }
  }
  const rfqs: MistRfq[] = state && r.supplierId
    ? (state.rfqs || []).filter(rfq =>
        rfq.state === 'open'
        && ((rfq.supplierIds || []).includes(r.supplierId) || (rfq.quotes || []).some(q => q.supplierId === r.supplierId)))
    : [];
  const supplierRecoveries: Array<{ claimId: string; recoveryId: string }> = state && r.supplierId
    ? (state.platform?.claims || [])
        .filter(c => c.state !== 'Closed' && c.state !== 'Cancelled')
        .flatMap(c => (c.coordination?.recoveries || [])
          .filter(rec => rec.supplierId === r.supplierId && (rec.state === 'Negotiating' || rec.state === 'Agreed'))
          .map(rec => ({ claimId: c.id, recoveryId: rec.id })))
    : [];
  return {
    orders,
    quotations,
    opportunities,
    invoices,
    sampleRequests,
    devs,
    letterOfCredits,
    claims,
    credits,
    shippingPlans,
    orderFundings,
    receivable: [...receivable.entries()],
    purchases,
    payableBills,
    payableSettlements,
    payableRequests,
    supplierPrepayments,
    rfqs,
    supplierRecoveries,
    total: orders.length + quotations.length + opportunities.length + invoices.length + sampleRequests.length
      + devs.length + letterOfCredits.length + claims.length + credits.length + shippingPlans.length + orderFundings.length
      + purchases.length + payableBills.length + payableSettlements.length + payableRequests.length
      + supplierPrepayments.length + rfqs.length + supplierRecoveries.length,
  };
}
