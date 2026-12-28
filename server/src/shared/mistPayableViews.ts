/**
 * Read-only payables views (fin26 / fin27 / fin62). Built from the same bill, payment and plan records the payables module
 * keeps; nothing is stored. Currencies are never added together.
 * - Supplier statement: for one supplier and period, bills, payments and deductions with a running balance per currency.
 * - Payment outlook: open bills by due date and active plan instalments, grouped by week for the next N weeks.
 * - Payables aging: open bill balances by days past due.
 */
import { addToMap, mapNumber } from './numericMap';
import type { MistState } from './mistWorkspace';
import { mistMoneyMinor } from './mistWorkspacePure';
import { mistBusinessDate, shiftCalendarDay } from './mistBusinessClock';
import { billHeld, billOpenMinor, billRecognizedDate, prepaymentPlans, purchaseContractMinor, settlementCreditsMinor, type PayablesState } from './mistPayables';

type Root = MistState & { payables?: PayablesState };
const pay = (root: Root): PayablesState => root.payables || ({ bills: [], payments: [], allocations: [], plans: [], requests: [], reversals: [], settlements: [], deductions: [] } as unknown as PayablesState);
const days = (from: string, to: string) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);

/** 精确十进制转整数分（支持正负数与 3+ 位小数半入，消除 1.005 / 35.855 / 0.1+0.2 二进制浮点尾差）。 */
function toMinor(value: number): number {
  if (!Number.isFinite(value) || value === 0) return 0;
  const sign = value < 0 ? -1 : 1;
  const source = String(Math.abs(value));
  if (/^\d{1,12}(\.\d{1,2})?$/.test(source)) {
    const cents = mistMoneyMinor(source);
    return cents === 0 ? 0 : sign * cents;
  }
  const [mantissa, expPart] = source.toLowerCase().split('e');
  const exp = (expPart ? Number(expPart) : 0) + 2;
  const dot = mantissa.indexOf('.');
  const digits = (dot === -1 ? mantissa : mantissa.slice(0, dot) + mantissa.slice(dot + 1)).replace(/^0+/, '') || '0';
  const fracLen = dot === -1 ? 0 : mantissa.length - dot - 1;
  const shift = exp - fracLen;
  let intStr: string;
  let fracStr: string;
  if (shift >= 0) {
    intStr = digits === '0' ? '0' : digits + '0'.repeat(shift);
    fracStr = '';
  } else {
    const cut = digits.length + shift;
    if (cut > 0) {
      intStr = digits.slice(0, cut);
      fracStr = digits.slice(cut);
    } else {
      intStr = '0';
      fracStr = '0'.repeat(-cut) + digits;
    }
  }
  let cents = Number(intStr);
  if (fracStr.length > 0 && fracStr[0] >= '5') cents += 1;
  return cents === 0 ? 0 : sign * cents;
}
const fromMinor = (minor: number) => (minor === 0 ? 0 : minor / 100);

const businessDay = (value: string | undefined): string => {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return Number.isFinite(Date.parse(value)) ? mistBusinessDate(value) : '';
};

export type SupplierStatementLine = { date: string; kind: 'bill' | 'payment' | 'deduction' | 'refund'; ref: string; currency: string; debit: number; credit: number; balance: number };
export function supplierStatement(root: Root, supplierId: string, from: string, to: string) {
  const p = pay(root), reversed = new Set((p.reversals || []).filter(r => r.kind === 'payment').map(r => r.targetId));
  const raw: Array<{ date: string; kind: 'bill' | 'payment' | 'deduction' | 'refund'; ref: string; currency: string; debitMinor: number; creditMinor: number }> = [
    ...p.bills.filter(b => b.supplierId === supplierId && b.state !== 'void' && !billHeld(b)).flatMap(b => {
      const date = billRecognizedDate(b);
      return date ? [{ date, kind: 'bill' as const, ref: `${b.code} · 发票 ${b.invoiceNo}`, currency: b.currency, debitMinor: 0, creditMinor: toMinor(b.amount) }] : [];
    }),
    ...p.payments.filter(x => x.supplierId === supplierId && !reversed.has(x.id)).map(x => ({ date: x.date, kind: 'payment' as const, ref: `${x.code}${x.reference ? ' · ' + x.reference : ''}`, currency: x.currency, debitMinor: toMinor(x.amount), creditMinor: 0 })),
    ...(p.deductions || []).filter(d => d.supplierId === supplierId && !d.reversed).flatMap(d => {
      const date = businessDay(d.at);
      return date ? [{ date, kind: 'deduction' as const, ref: `${d.code}${d.reference ? ' · ' + d.reference : ''}`, currency: d.currency, debitMinor: toMinor(d.amount), creditMinor: 0 }] : [];
    }),
    ...(p.prepaymentMoves || []).filter(m => m.supplierId === supplierId && m.kind === 'refund' && !m.reversed).flatMap(m => {
      const date = m.date || businessDay(m.at);
      return date ? [{ date, kind: 'refund' as const, ref: `${m.code}${m.reference ? ' · ' + m.reference : ''}`, currency: m.currency, debitMinor: 0, creditMinor: toMinor(m.amount) }] : [];
    }),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind));
  const currencies = [...new Set(raw.map(l => l.currency))].sort();
  return currencies.map(currency => {
    const rows = raw.filter(l => l.currency === currency);
    const openingMinor = rows.filter(l => l.date < from).reduce((n, l) => n + l.creditMinor - l.debitMinor, 0);
    let balanceMinor = openingMinor;
    const lines: SupplierStatementLine[] = rows.filter(l => l.date >= from && l.date <= to).map(l => {
      balanceMinor += l.creditMinor - l.debitMinor;
      return {
        date: l.date,
        kind: l.kind,
        ref: l.ref,
        currency: l.currency,
        debit: fromMinor(l.debitMinor),
        credit: fromMinor(l.creditMinor),
        balance: fromMinor(balanceMinor),
      };
    });
    return { currency, opening: fromMinor(openingMinor), lines, closing: fromMinor(balanceMinor) };
  });
}

export type OutlookWeek = { start: string; items: Array<{ kind: 'bill' | 'plan'; ref: string; supplier: string; currency: string; amount: number; due: string; overdue: boolean }> };
export function paymentOutlook(root: Root, today: string, weeks = 8): OutlookWeek[] {
  const p = pay(root), weekStart = (d: string) => shiftCalendarDay(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7));
  const first = weekStart(today), last = shiftCalendarDay(first, weeks * 7);

  // 单次扫描票据与结算，预建 Map<purchaseId, boolean> 缓存 purchaseFullyPaid，消除 O(N²) 重复扫描。
  const billOpenById = new Map<string, number>();
  const hasBillByPurchase = new Set<string>();
  const hasOpenBillByPurchase = new Set<string>();
  const invoicedMinorByPurchase = new Map<string, number>();
  for (const b of p.bills) {
    if (b.state === 'void' || billHeld(b)) continue;
    const openMinor = billOpenMinor(root, b);
    billOpenById.set(b.id, openMinor);
    for (const l of b.lines) {
      hasBillByPurchase.add(l.purchaseId);
      if (openMinor > 0) hasOpenBillByPurchase.add(l.purchaseId);
      addToMap(invoicedMinorByPurchase, l.purchaseId, toMinor(l.amount));
    }
  }
  const finalClosedByPurchase = new Set<string>();
  const settledMinorByPurchase = new Map<string, number>();
  const unbilledPrepayByPurchase = new Map<string, number>();
  for (const st of p.settlements || []) {
    if (st.state !== 'confirmed') continue;
    if (st.final) finalClosedByPurchase.add(st.purchaseId);
    const deductionMinor = st.confirmation?.deductionAmount === undefined ? 0 : toMinor(st.confirmation.deductionAmount);
    const prepaymentMinor = st.confirmation?.prepaymentApplied === undefined ? 0 : toMinor(st.confirmation.prepaymentApplied);
    const netMinor = Math.max(0, toMinor(st.amount) - deductionMinor);
    addToMap(settledMinorByPurchase, st.purchaseId, netMinor);
    if (prepaymentMinor > 0) {
      let creditUsed = 0;
      for (const v of settlementCreditsMinor(root, st.id).values()) creditUsed += v;
      const unbilled = Math.max(0, prepaymentMinor - creditUsed);
      if (unbilled > 0) addToMap(unbilledPrepayByPurchase, st.purchaseId, unbilled);
    }
  }
  const purchaseFullyPaidMap = new Map<string, boolean>();
  for (const po of root.fulfillment?.purchases || []) {
    const priceMasked = Boolean((po as { priceMasked?: boolean }).priceMasked);
    const contractMinor = priceMasked ? 0 : purchaseContractMinor(po);
    let fullyPaid = false;
    if (!hasOpenBillByPurchase.has(po.id)) {
      const invoicedMinor = mapNumber(invoicedMinorByPurchase, po.id);
      if (finalClosedByPurchase.has(po.id)) {
        const settledMinor = mapNumber(settledMinorByPurchase, po.id);
        const unbilledPrepay = mapNumber(unbilledPrepayByPurchase, po.id);
        fullyPaid = invoicedMinor + unbilledPrepay >= settledMinor;
      } else if (!priceMasked && contractMinor > 0 && hasBillByPurchase.has(po.id) && invoicedMinor >= contractMinor) {
        fullyPaid = true;
      }
    }
    purchaseFullyPaidMap.set(po.id, fullyPaid);
  }

  const items: OutlookWeek['items'] = [];
  for (const b of p.bills) {
    if (b.state !== 'open' || billHeld(b) || !b.due || b.due >= last) continue;
    const openMinor = billOpenById.get(b.id) ?? 0;
    if (openMinor <= 0) continue;
    items.push({ kind: 'bill', ref: `${b.code} · ${b.invoiceNo}`, supplier: b.supplier, currency: b.currency, amount: fromMinor(openMinor), due: b.due, overdue: b.due < today });
  }
  for (const v of prepaymentPlans(root)) {
    if (v.state !== 'active' || !v.due || v.due >= last) continue;
    const planOpenMinor = toMinor(v.amount) - toMinor(v.paid);
    if (planOpenMinor <= 0 || purchaseFullyPaidMap.get(v.purchaseId) === true) continue;
    items.push({ kind: 'plan', ref: `${v.code} · ${v.purchaseCode}`, supplier: v.supplier, currency: v.currency, amount: fromMinor(planOpenMinor), due: v.due, overdue: v.due < today });
  }

  const out: OutlookWeek[] = Array.from({ length: weeks }, (_, i) => ({ start: shiftCalendarDay(first, i * 7), items: [] }));
  for (const item of items) { const w = item.due < first ? out[0] : out.find((x, i) => item.due >= x.start && (i === out.length - 1 || item.due < out[i + 1].start)); w?.items.push(item); }
  return out;
}

export const AGING_BUCKETS = [['current', '未到期'], ['1-30', '逾期 1–30 天'], ['31-60', '逾期 31–60 天'], ['61-90', '逾期 61–90 天'], ['90+', '逾期 90 天以上']] as const;
export function payablesAging(root: Root, today: string) {
  const map = new Map<string, { supplierId: string; supplier: string; currency: string; bucketsMinor: Record<string, number>; totalMinor: number }>();
  for (const b of pay(root).bills) {
    if (b.state !== 'open' || billHeld(b)) continue;
    const openMinor = billOpenMinor(root, b);
    if (openMinor <= 0) continue;
    const late = b.due ? days(b.due, today) : 0, bucket = late <= 0 ? 'current' : late <= 30 ? '1-30' : late <= 60 ? '31-60' : late <= 90 ? '61-90' : '90+';
    const key = b.supplierId + '|' + b.currency;
    const row = map.get(key) || { supplierId: b.supplierId, supplier: b.supplier, currency: b.currency, bucketsMinor: Object.fromEntries(AGING_BUCKETS.map(([k]) => [k, 0])), totalMinor: 0 };
    row.bucketsMinor[bucket] += openMinor;
    row.totalMinor += openMinor;
    map.set(key, row);
  }
  return [...map.values()]
    .sort((a, b) => a.currency.localeCompare(b.currency) || b.totalMinor - a.totalMinor)
    .map(({ supplierId, supplier, currency, bucketsMinor, totalMinor }) => ({
      supplierId,
      supplier,
      currency,
      buckets: Object.fromEntries(AGING_BUCKETS.map(([k]) => [k, fromMinor(bucketsMinor[k])])),
      total: fromMinor(totalMinor),
    }));
}
