/**
 * Monthly voucher export (fin22). Bambook records business facts; the books are kept in the company's accounting software.
 * This turns one month's finance facts into suggested double-entry lines with the common 企业会计准则 account codes, in the
 * column layout accepted by Kingdee / Yonyou voucher import (日期、凭证字、摘要、科目编码、科目名称、币种、原币、汇率、借方、贷方).
 * Accounting staff review and post them; nothing here is a posted ledger. Foreign amounts are converted at the month's
 * registered period rate when there is one, otherwise the CNY columns are left for the bookkeeper.
 */
import { MistCommandError, WRITEOFF_LABEL, isCreditApplicationActive, mistMoneyMinor } from './mistWorkspacePure';
import type { MistInvoice, MistState } from './mistWorkspace';
import { domesticInvoiceTaxSplit } from './mistDomesticTrade';
import { FX_REVAL_KIND_LABEL, fxCnyMinor, fxPrevMonth, readFxPeriodRates, readFxRevaluations, type FxRevalLine, type FxRevalLineKind } from './mistFxRates';
import { mistBusinessDate } from './mistBusinessClock';
import { mistBusinessDate as platformBusinessDate } from './mistBusinessClock';
import { allocationFacts, allocationDate } from './mistAllocationFacts';
import { rebateReceiptUsedMinor } from './mistExportRebate';
import { claimRecoveryReceiptUsedMinor } from './mistClaimRecoveryReceipts';
import { billRecognizedDate } from './mistPayables';

export const ACCOUNTS = {
  bank: ['1002', '银行存款'], receivable: ['1122', '应收账款'], advance: ['2203', '预收账款'], payable: ['2202', '应付账款'],
  revenue: ['6001', '主营业务收入'], cogs: ['6401', '主营业务成本'], sellingExpense: ['6601', '销售费用'], fee: ['6603', '财务费用'], fx: ['6603.02', '财务费用-汇兑损益'], badDebt: ['1231', '坏账准备'], other: ['1221', '其他应收款'],
  rawMaterial: ['1403', '原材料'], inventoryGoods: ['1405', '库存商品'], outsourcedProcessing: ['1408', '委托加工物资'],
  inputVat: ['2221.01.01', '应交税费-应交增值税(进项税额)'],
  outputVat: ['2221.01.02', '应交税费-应交增值税(销项税额)'],
  rebateReceivable: ['1221.01', '其他应收款-应收出口退税'], rebateTax: ['2221.01.06', '应交税费-应交增值税(出口退税)'],
  prepayment: ['1123', '预付账款'],
} as const;
/** 期末调汇按项目种类落到对应的货币性科目；结汇的已实现损益已由结汇分录生成，不在这里重复。 */
const REVAL_ACCOUNT: Record<Exclude<FxRevalLineKind, 'settlement'>, readonly [string, string]> = {
  bank: ACCOUNTS.bank, receivable: ACCOUNTS.receivable, unapplied: ACCOUNTS.advance, payable: ACCOUNTS.payable, supplierUnapplied: ACCOUNTS.payable,
};
export type VoucherLine = { date: string; no: string; summary: string; account: string; accountName: string; currency: string; amount: number; rate: number | null; debit: number | null; credit: number | null; source: string };

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const r2 = (n: number) => Math.round(n * 100) / 100;
const toSafeMinor = (value: bigint, label: string): number => {
  if (value > MAX_SAFE_BIG || value < -MAX_SAFE_BIG) {
    throw new MistCommandError('DATA_INVALID', `凭证导出数据异常：${label}超出安全整数范围`);
  }
  return Number(value);
};
const requireMinor = (value: unknown, label: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new MistCommandError('DATA_INVALID', `凭证导出数据异常：${label}缺失或无效`);
  }
  try {
    return mistMoneyMinor(value);
  } catch {
    throw new MistCommandError('DATA_INVALID', `凭证导出数据异常：${label}缺失或无效`);
  }
};

export function monthlyVouchers(root: MistState, month: string): VoucherLine[] {
  const out: VoucherLine[] = []; let seq = 0;
  const periodRates = new Map(readFxPeriodRates(root)
    .filter(row => row.month === month && !row.voided)
    .map(row => [row.currency, row.rate]));
  const prevMonth = fxPrevMonth(month);
  const prevPeriodRates = new Map(readFxPeriodRates(root)
    .filter(row => row.month === prevMonth && !row.voided)
    .map(row => [row.currency, row.rate]));
  const rateText = (currency: string) => currency === 'CNY' ? '1' : periodRates.get(currency);
  /** 结汇卖出外币按期初记账汇率（上月末汇率）转出，与期末调汇口径一致；无上月末汇率（如建账首月）时回退至当月末汇率。 */
  const settlementRateText = (currency: string) => currency === 'CNY' ? '1' : prevPeriodRates.get(currency) ?? periodRates.get(currency);
  const pair = (date: string, summary: string, currency: string, amount: number, dr: readonly [string, string], cr: readonly [string, string], source: string) => {
    const no = `记-${String(++seq).padStart(4, '0')}`;
    const fxText = rateText(currency), fx = fxText ? Number(fxText) || null : null;
    const cny = fx && fxText ? fxCnyMinor(mistMoneyMinor(amount), fxText) / 100 : null;
    out.push({ date, no, summary, account: dr[0], accountName: dr[1], currency, amount, rate: fx, debit: cny, credit: null, source });
    out.push({ date, no, summary, account: cr[0], accountName: cr[1], currency, amount, rate: fx, debit: null, credit: cny, source });
  };
  // Each side keeps its own original currency. Only when BOTH sides have rates can CNY
  // amounts and exchange gain/loss be priced; otherwise leave both CNY columns null so no
  // one-sided unbalanced voucher is ever emitted.
  const exchange = (date: string, summary: string, source: string,
    dr: { account: readonly [string, string]; currency: string; amount: number },
    cr: { account: readonly [string, string]; currency: string; amount: number },
    lookup: (currency: string) => string | undefined = rateText) => {
    const no = `记-${String(++seq).padStart(4, '0')}`;
    const convert = (side: typeof dr) => {
      const text = lookup(side.currency);
      return { rate: text ? Number(text) : null, minor: text ? fxCnyMinor(mistMoneyMinor(side.amount), text) : null };
    };
    const debit = convert(dr), credit = convert(cr);
    const priced = debit.minor !== null && credit.minor !== null;
    out.push({ date, no, summary, account: dr.account[0], accountName: dr.account[1], currency: dr.currency, amount: dr.amount,
      rate: debit.rate, debit: priced ? debit.minor! / 100 : null, credit: null, source });
    out.push({ date, no, summary, account: cr.account[0], accountName: cr.account[1], currency: cr.currency, amount: cr.amount,
      rate: credit.rate, debit: null, credit: priced ? credit.minor! / 100 : null, source });
    if (priced) {
      const gain = debit.minor! - credit.minor!;
      if (gain) out.push({ date, no, summary: summary + ' 汇兑差', account: ACCOUNTS.fx[0], accountName: ACCOUNTS.fx[1],
        currency: 'CNY', amount: Math.abs(gain) / 100, rate: 1, debit: gain < 0 ? -gain / 100 : null, credit: gain > 0 ? gain / 100 : null, source });
    }
  };
  const inMonth = (d: string | undefined) => !!d && d.slice(0, 7) === month;
  /** 人民币分录：原币与记账金额同为人民币，汇率恒为 1（汇兑调整、退税确认等不涉及外币收付）。 */
  const cnyPair = (date: string, summary: string, amountMinor: number, dr: readonly [string, string], cr: readonly [string, string], source: string) => {
    if (!amountMinor) return;
    const no = `记-${String(++seq).padStart(4, '0')}`, value = r2(amountMinor / 100);
    out.push({ date, no, summary, account: dr[0], accountName: dr[1], currency: 'CNY', amount: value, rate: 1, debit: value, credit: null, source });
    out.push({ date, no, summary, account: cr[0], accountName: cr[1], currency: 'CNY', amount: value, rate: 1, debit: null, credit: value, source });
  };
  for (const i of root.invoices || []) {
    if (i.voidedAt || i.opening || i.financeStatus === 'pending' || i.financeStatus === 'rejected' || !inMonth(i.issuedAt)) continue;
    const totalMinor = mistMoneyMinor(i.amount);
    let taxMinor = 0;
    if (i.invoiceKind === 'domestic_vat') {
      if (i.currency !== 'CNY') {
        throw new MistCommandError('DATA_INVALID', `国内增值税发票 ${i.code} 币种必须为 CNY，当前为 ${i.currency || '空'}`);
      }
      if (typeof i.taxAmount !== 'number' || !Number.isFinite(i.taxAmount) || i.taxAmount < 0) {
        throw new MistCommandError('DATA_INVALID', `国内增值税发票 ${i.code} 缺少有效税额`);
      }
      if (i.taxAmount > 0) taxMinor = Math.min(totalMinor, requireMinor(i.taxAmount, `发票 ${i.code} 税额`));
    }
    const summary = i.invoiceKind === 'domestic_vat'
      ? `确认国内应收 ${i.code} ${i.customer}${i.vatInvoiceNo ? ' ' + i.vatInvoiceNo : ''}`
      : `确认应收 ${i.code} ${i.customer}`;
    if (taxMinor > 0) {
      const no = `记-${String(++seq).padStart(4, '0')}`;
      const fxText = rateText(i.currency), fx = fxText ? Number(fxText) : null;
      const totalCnyMinor = fxText ? fxCnyMinor(totalMinor, fxText) : null;
      const taxCnyMinor = fxText ? fxCnyMinor(taxMinor, fxText) : null;
      const netMinor = totalMinor - taxMinor;
      const netCnyMinor = totalCnyMinor !== null && taxCnyMinor !== null ? totalCnyMinor - taxCnyMinor : null;
      out.push({ date: i.issuedAt!, no, summary, account: ACCOUNTS.receivable[0], accountName: ACCOUNTS.receivable[1], currency: i.currency, amount: r2(totalMinor / 100), rate: fx, debit: totalCnyMinor !== null ? r2(totalCnyMinor / 100) : null, credit: null, source: i.code });
      if (netMinor > 0) {
        out.push({ date: i.issuedAt!, no, summary, account: ACCOUNTS.revenue[0], accountName: ACCOUNTS.revenue[1], currency: i.currency, amount: r2(netMinor / 100), rate: fx, debit: null, credit: netCnyMinor !== null ? r2(netCnyMinor / 100) : null, source: i.code });
      }
      out.push({ date: i.issuedAt!, no, summary: `${summary} 销项税`, account: ACCOUNTS.outputVat[0], accountName: ACCOUNTS.outputVat[1], currency: i.currency, amount: r2(taxMinor / 100), rate: fx, debit: null, credit: taxCnyMinor !== null ? r2(taxCnyMinor / 100) : null, source: i.code });
    } else {
      pair(i.issuedAt!, summary, i.currency, i.amount, ACCOUNTS.receivable, ACCOUNTS.revenue, i.code);
    }
  }
  const invoicesById = new Map((root.invoices || []).map(i => [i.id, i]));
  const receipts = new Map((root.receipts || []).map(r => [r.id, r]));
  // Reversed allocations remain immutable facts through the reversal snapshot.
  const allocations = allocationFacts(root);
  for (const a of allocations) {
    const r = receipts.get(a.receiptId), i = invoicesById.get(a.invoiceId);
    if (!r || !i) continue;
    const date = allocationDate(a, r.date);
    if (!inMonth(date)) continue;
    const summary = `收款核销 ${r.code} → ${i.code}`, source = `${r.code}/${i.code}`;
    const debit = ACCOUNTS.advance;
    if ((a.receiptCurrency || a.currency) !== a.currency) exchange(date, summary, source,
      { account: debit, currency: a.receiptCurrency!, amount: a.receiptAmount! },
      { account: ACCOUNTS.receivable, currency: a.currency, amount: a.amount });
    else pair(date, summary, a.currency, a.amount, debit, ACCOUNTS.receivable, source);
  }
  for (const reversal of root.financeReversals || []) {
    const a = reversal.allocation;
    if (reversal.kind !== 'allocation' || !a) continue;
    const r = receipts.get(a.receiptId), i = invoicesById.get(a.invoiceId);
    const date = mistBusinessDate(reversal.at);
    if (!r || !i || !inMonth(date)) continue;
    const summary = `冲回核销 ${a.id} ${r.code} → ${i.code}`, source = reversal.id;
    // Restore the receipt-side advance, never reverse the bank's actual receipt.
    if ((a.receiptCurrency || a.currency) !== a.currency) exchange(date, summary, source,
      { account: ACCOUNTS.receivable, currency: a.currency, amount: a.amount },
      { account: ACCOUNTS.advance, currency: a.receiptCurrency!, amount: a.receiptAmount! });
    else pair(date, summary, a.currency, a.amount, ACCOUNTS.receivable, ACCOUNTS.advance, source);
  }
  for (const r of root.receipts || []) {
    if (!inMonth(r.date)) continue;
    // Recognize the full bank receipt once. Applications only move the advance.
    // Cash tied to an export rebate claim settles 应收出口退税; factory claim recoveries settle 其他应收款; only the rest stays 预收账款.
    const amount = BigInt(mistMoneyMinor(r.amount));
    const rebateRaw = BigInt(rebateReceiptUsedMinor(root, r.id));
    const rebate = rebateRaw < amount ? rebateRaw : amount;
    const recoveryRaw = BigInt(claimRecoveryReceiptUsedMinor(root, r.id));
    const afterRebate = amount - rebate;
    const recovery = recoveryRaw < afterRebate ? recoveryRaw : afterRebate;
    const customer = amount - rebate - recovery;
    if (rebate > BigInt(0)) pair(r.date, `出口退税到账 ${r.code} ${r.payer}`, r.currency, toSafeMinor(rebate, `到账 ${r.code} 出口退税金额`) / 100, ACCOUNTS.bank, ACCOUNTS.rebateReceivable, r.code);
    if (recovery > BigInt(0)) pair(r.date, `工厂补偿到账 ${r.code} ${r.payer}`, r.currency, toSafeMinor(recovery, `到账 ${r.code} 工厂补偿金额`) / 100, ACCOUNTS.bank, ACCOUNTS.other, r.code);
    if (customer > BigInt(0)) pair(r.date, `到账待核销 ${r.code} ${r.payer}`, r.currency, toSafeMinor(customer, `到账 ${r.code} 待核销金额`) / 100, ACCOUNTS.bank, ACCOUNTS.advance, r.code);
  }
  const creditsById = new Map((root.platform?.credits || []).map(c => [c.id, c]));
  const claimsById = new Map((root.platform?.claims || []).map(c => [c.id, c]));
  const creditSourceInvoice = (creditId: string | undefined): MistInvoice | undefined => {
    if (!creditId) return undefined;
    const credit = creditsById.get(creditId);
    if (!credit) return undefined;
    const invoiceId = credit.sourceInvoiceId || claimsById.get(credit.claimId)?.invoiceId;
    return invoiceId ? invoicesById.get(invoiceId) : undefined;
  };
  /** 国内含税发票收入冲减与反向恢复：与开票分录严格对称，拆分 6001 主营业务收入与 2221.01.02 销项税额，严守借贷平衡。 */
  const splitVatRevenue = (
    date: string,
    summary: string,
    currency: string,
    amount: number,
    counterAccount: readonly [string, string],
    source: string,
    invoice: MistInvoice | undefined,
    direction: 'debitRevenue' | 'creditRevenue' = 'debitRevenue',
  ) => {
    const grossMinor = mistMoneyMinor(amount);
    if (invoice?.invoiceKind === 'domestic_vat') {
      if (currency !== 'CNY') {
        throw new MistCommandError('DATA_INVALID', `国内增值税发票 ${invoice.code} 币种必须为 CNY，当前为 ${currency || '空'}`);
      }
      if (typeof invoice.vatRate !== 'number' || !Number.isFinite(invoice.vatRate) || invoice.vatRate < 0) {
        throw new MistCommandError('DATA_INVALID', `国内增值税发票 ${invoice.code} 缺少有效税率`);
      }
    }
    if (invoice?.invoiceKind === 'domestic_vat' && invoice.vatRate! > 0 && grossMinor > 0) {
      const split = domesticInvoiceTaxSplit(grossMinor, invoice.vatRate!);
      if (split.taxMinor > 0) {
        const no = `记-${String(++seq).padStart(4, '0')}`;
        const fxText = rateText(currency), fx = fxText ? Number(fxText) : null;
        const totalCnyMinor = fxText ? fxCnyMinor(grossMinor, fxText) : null;
        const taxCnyMinor = fxText ? fxCnyMinor(split.taxMinor, fxText) : null;
        const netCnyMinor = totalCnyMinor !== null && taxCnyMinor !== null ? totalCnyMinor - taxCnyMinor : null;
        if (direction === 'debitRevenue') {
          if (split.netMinor > 0) {
            out.push({ date, no, summary, account: ACCOUNTS.revenue[0], accountName: ACCOUNTS.revenue[1], currency, amount: r2(split.netMinor / 100), rate: fx, debit: netCnyMinor !== null ? r2(netCnyMinor / 100) : null, credit: null, source });
          }
          out.push({ date, no, summary: `${summary} 销项税冲减`, account: ACCOUNTS.outputVat[0], accountName: ACCOUNTS.outputVat[1], currency, amount: r2(split.taxMinor / 100), rate: fx, debit: taxCnyMinor !== null ? r2(taxCnyMinor / 100) : null, credit: null, source });
          out.push({ date, no, summary, account: counterAccount[0], accountName: counterAccount[1], currency, amount: r2(grossMinor / 100), rate: fx, debit: null, credit: totalCnyMinor !== null ? r2(totalCnyMinor / 100) : null, source });
        } else {
          out.push({ date, no, summary, account: counterAccount[0], accountName: counterAccount[1], currency, amount: r2(grossMinor / 100), rate: fx, debit: totalCnyMinor !== null ? r2(totalCnyMinor / 100) : null, credit: null, source });
          if (split.netMinor > 0) {
            out.push({ date, no, summary, account: ACCOUNTS.revenue[0], accountName: ACCOUNTS.revenue[1], currency, amount: r2(split.netMinor / 100), rate: fx, debit: null, credit: netCnyMinor !== null ? r2(netCnyMinor / 100) : null, source });
          }
          out.push({ date, no, summary: `${summary} 销项税恢复`, account: ACCOUNTS.outputVat[0], accountName: ACCOUNTS.outputVat[1], currency, amount: r2(split.taxMinor / 100), rate: fx, debit: null, credit: taxCnyMinor !== null ? r2(taxCnyMinor / 100) : null, source });
        }
        return;
      }
    }
    if (direction === 'debitRevenue') {
      pair(date, summary, currency, amount, ACCOUNTS.revenue, counterAccount, source);
    } else {
      pair(date, summary, currency, amount, counterAccount, ACCOUNTS.revenue, source);
    }
  };
  for (const a of root.platform?.creditApplications || []) {
    if (!a.invoiceId || !isCreditApplicationActive(root, a)) continue;
    const date = platformBusinessDate(a.at);
    if (!inMonth(date)) continue;
    const credit = creditsById.get(a.creditId), invoice = invoicesById.get(a.invoiceId);
    const currency = invoice?.currency || credit?.currency;
    if (!currency || !(a.amount > 0)) continue;
    splitVatRevenue(date, `贷项抵扣 ${credit?.code || a.creditId} → ${invoice?.code || a.invoiceId}`, currency, a.amount, ACCOUNTS.receivable, credit?.code || a.id, invoice, 'debitRevenue');
  }
  for (const i of root.invoices || []) {
    for (const c of i.bankCharges || []) {
      const atDate = mistBusinessDate(c.at);
      if (inMonth(atDate)) pair(atDate, `银行扣费 ${i.code}`, c.currency, c.amount, ACCOUNTS.fee, ACCOUNTS.receivable, i.code);
      if (c.reversed) {
        const revDate = mistBusinessDate(c.reversed.at);
        if (inMonth(revDate)) pair(revDate, `冲回银行扣费 ${i.code}`, c.currency, c.amount, ACCOUNTS.receivable, ACCOUNTS.fee, i.code);
      }
    }
    for (const w of i.writeoffs || []) {
      const atDate = mistBusinessDate(w.at);
      if (inMonth(atDate)) {
        if (w.kind === 'correction') splitVatRevenue(atDate, `${WRITEOFF_LABEL[w.kind]} ${i.code}`, w.currency, w.amount, ACCOUNTS.receivable, i.code, i, 'debitRevenue');
        else pair(atDate, `${WRITEOFF_LABEL[w.kind]} ${i.code}`, w.currency, w.amount, w.kind === 'badDebt' ? ACCOUNTS.badDebt : ACCOUNTS.fee, ACCOUNTS.receivable, i.code);
      }
      if (w.reversed) {
        const revDate = mistBusinessDate(w.reversed.at);
        if (inMonth(revDate)) {
          if (w.kind === 'correction') splitVatRevenue(revDate, `冲回${WRITEOFF_LABEL[w.kind]} ${i.code}`, w.currency, w.amount, ACCOUNTS.receivable, i.code, i, 'creditRevenue');
          else pair(revDate, `冲回${WRITEOFF_LABEL[w.kind]} ${i.code}`, w.currency, w.amount, ACCOUNTS.receivable, w.kind === 'badDebt' ? ACCOUNTS.badDebt : ACCOUNTS.fee, i.code);
        }
      }
    }
  }
  // 合同预付款是为取得货物的预付（非货币性项目），记预付账款而不是应付账款；退回与冲回预付同理反向。
  const prepaidVouchers = (() => {
    const pay = root.payables, ids = new Set<string>();
    if (!pay) return ids;
    const prepayments = (pay.payments || []).filter(p => p.purpose === 'prepayment');
    for (const p of prepayments) ids.add(p.paymentId);
    for (const m of pay.prepaymentMoves || []) if (m.kind === 'refund' && m.paymentId) ids.add(m.paymentId);
    // 冲回凭证仅按结构化 reversalOf 关联原预付款或退款凭证，绝不依据自由文本 ref 切换会计科目。
    for (const v of root.payments || []) {
      if (v.reversalOf && ids.has(v.reversalOf)) ids.add(v.id);
    }
    return ids;
  })();
  const creditRefundVouchers = (() => {
    const baseInvoices = new Map<string, MistInvoice | undefined>();
    for (const a of root.platform?.creditApplications || []) {
      if (a.paymentId) baseInvoices.set(a.paymentId, creditSourceInvoice(a.creditId));
    }
    if (!baseInvoices.size) return baseInvoices;
    const byPaymentId = new Map(baseInvoices);
    for (const v of root.payments || []) {
      if (baseInvoices.has(v.id)) continue;
      if (v.reversalOf && baseInvoices.has(v.reversalOf)) byPaymentId.set(v.id, baseInvoices.get(v.reversalOf));
    }
    return byPaymentId;
  })();
  for (const p of root.payments || []) if (inMonth(p.date)) {
    const isCreditRefund = creditRefundVouchers.has(p.id);
    const label = isCreditRefund ? '贷项退款' : '付款';
    const summary = `${label} ${p.payee}${p.ref ? ' ' + p.ref : ''}`;
    if (isCreditRefund) {
      splitVatRevenue(p.date, summary, p.currency, Math.abs(p.amount), ACCOUNTS.bank, p.code, creditRefundVouchers.get(p.id), p.amount >= 0 ? 'debitRevenue' : 'creditRevenue');
    } else {
      const account = prepaidVouchers.has(p.id) ? ACCOUNTS.prepayment : ACCOUNTS.payable;
      pair(p.date, summary, p.currency, Math.abs(p.amount), p.amount >= 0 ? account : ACCOUNTS.bank, p.amount >= 0 ? ACCOUNTS.bank : account, p.code);
    }
  }
  // 结算确认时把预付抵扣转为应付：预付不再是资产，应付减少对应金额；冲回保留原确认月正向分录，并在冲回月产出对称反向分录。
  for (const st of root.payables?.settlements || []) {
    if (st.state !== 'confirmed' && !(st.state === 'reversed' && st.confirmation)) continue;
    const applied = st.confirmation?.prepaymentApplied === undefined ? 0 : mistMoneyMinor(st.confirmation.prepaymentApplied);
    if (!applied || !st.confirmation?.at) continue;
    const confirmDate = platformBusinessDate(st.confirmation.at);
    if (inMonth(confirmDate)) pair(confirmDate, `预付抵扣 ${st.code} ${st.supplier}`, st.currency, r2(applied / 100), ACCOUNTS.payable, ACCOUNTS.prepayment, st.code);
    if (st.state === 'reversed' && st.reversed?.at) {
      const revDate = platformBusinessDate(st.reversed.at);
      if (inMonth(revDate)) pair(revDate, `冲回预付抵扣 ${st.code} ${st.supplier}`, st.currency, r2(applied / 100), ACCOUNTS.prepayment, ACCOUNTS.payable, st.code);
    }
  }
  // 2026-12-09 定案 + Wave 36：供应商票据计提分录——费用转应付（expenseId）按银行手续费借 6603 财务费用、其余订单费用借 6601 销售费用；采购借 1405 库存商品 / 1403 原材料、委外借 1408 委托加工物资；含税拆 2221.01.01 进项税，贷 2202 应付账款。
  const purchasesById = new Map((root.fulfillment?.purchases || []).map(p => [p.id, p]));
  const expensesById = new Map((root.orderCosts?.expenses || []).map(e => [e.id, e]));
  const billDebitAccount = (b: NonNullable<MistState['payables']>['bills'][number]) => {
    if (b.expenseId) {
      const expense = expensesById.get(b.expenseId);
      return expense?.category === 'bank' ? ACCOUNTS.fee : ACCOUNTS.sellingExpense;
    }
    const firstPurchase = b.lines?.map(l => purchasesById.get(l.purchaseId)).find(Boolean);
    return firstPurchase?.kind === 'processing'
      ? ACCOUNTS.outsourcedProcessing
      : firstPurchase?.kind === 'material'
        ? ACCOUNTS.rawMaterial
        : ACCOUNTS.inventoryGoods;
  };
  for (const b of root.payables?.bills || []) {
    if (b.state === 'void' || b.taxMasked || b.opening) continue;
    const date = billRecognizedDate(b);
    if (!date || !inMonth(date)) continue;
    const totalMinor = mistMoneyMinor(b.amount);
    if (!totalMinor) continue;
    const debitAccount = billDebitAccount(b);
    let taxMinor = 0;
    if (b.invoiceType === 'vat-special') {
      if (typeof b.taxAmount !== 'number' || !Number.isFinite(b.taxAmount) || b.taxAmount < 0) {
        throw new MistCommandError('DATA_INVALID', `增值税专票 ${b.code} 缺少有效税额`);
      }
      taxMinor = Math.min(totalMinor, requireMinor(b.taxAmount, `票据 ${b.code} 税额`));
    } else if (b.taxAmount !== undefined && b.taxAmount !== null) {
      if (typeof b.taxAmount !== 'number' || !Number.isFinite(b.taxAmount) || b.taxAmount < 0) {
        throw new MistCommandError('DATA_INVALID', `票据 ${b.code} 税额无效`);
      }
      taxMinor = Math.min(totalMinor, requireMinor(b.taxAmount, `票据 ${b.code} 税额`));
    }
    const summary = `供应商票据计提 ${b.code} ${b.supplier}${b.invoiceNo ? ' ' + b.invoiceNo : ''}`;
    if (!taxMinor) {
      pair(date, summary, b.currency, r2(totalMinor / 100), debitAccount, ACCOUNTS.payable, b.code);
    } else {
      const no = `记-${String(++seq).padStart(4, '0')}`, fxText = rateText(b.currency), fx = fxText ? Number(fxText) || null : null;
      const totalCnyMinor = fx && fxText ? fxCnyMinor(totalMinor, fxText) : null;
      const taxCnyMinor = fx && fxText ? fxCnyMinor(taxMinor, fxText) : null;
      const netMinor = totalMinor - taxMinor;
      const netCnyMinor = totalCnyMinor !== null && taxCnyMinor !== null ? totalCnyMinor - taxCnyMinor : null;
      if (netMinor > 0) {
        out.push({ date, no, summary, account: debitAccount[0], accountName: debitAccount[1], currency: b.currency, amount: r2(netMinor / 100), rate: fx, debit: netCnyMinor !== null ? r2(netCnyMinor / 100) : null, credit: null, source: b.code });
      }
      out.push({ date, no, summary: `${summary} 进项税`, account: ACCOUNTS.inputVat[0], accountName: ACCOUNTS.inputVat[1], currency: b.currency, amount: r2(taxMinor / 100), rate: fx, debit: taxCnyMinor !== null ? r2(taxCnyMinor / 100) : null, credit: null, source: b.code });
      out.push({ date, no, summary, account: ACCOUNTS.payable[0], accountName: ACCOUNTS.payable[1], currency: b.currency, amount: r2(totalMinor / 100), rate: fx, debit: null, credit: totalCnyMinor !== null ? r2(totalCnyMinor / 100) : null, source: b.code });
    }
  }
  // 2026-12-10 + Wave 36：供应商质量索赔货款扣款抵应付（借 2202 应付账款 / 贷 6401 主营业务成本），冲回保留原发生月正向分录并在冲回月产出对称反向分录（借 6401 / 贷 2202）。
  const billsById = new Map((root.payables?.bills || []).map(b => [b.id, b]));
  for (const d of root.payables?.deductions || []) {
    const amountMinor = mistMoneyMinor(d.amount);
    if (!amountMinor) continue;
    const bill = billsById.get(d.billId);
    const supplierSuffix = bill?.supplier ? ` ${bill.supplier}` : d.supplier ? ` ${d.supplier}` : '';
    const atDate = platformBusinessDate(d.at);
    if (inMonth(atDate)) {
      pair(atDate, `索赔扣款抵应付 ${d.code}${supplierSuffix}（${d.claimCode}）`, d.currency, r2(amountMinor / 100), ACCOUNTS.payable, ACCOUNTS.cogs, d.code);
    }
    if (d.reversed?.at) {
      const revDate = platformBusinessDate(d.reversed.at);
      if (inMonth(revDate)) {
        pair(revDate, `冲回索赔扣款 ${d.code}${supplierSuffix}（${d.claimCode}）`, d.currency, r2(amountMinor / 100), ACCOUNTS.cogs, ACCOUNTS.payable, d.code);
      }
    }
  }
  // 出口退税申报确认应收（借 应收出口退税 / 贷 应交税费-应交增值税(出口退税)）；核准调减、撤回与少收结清转成本按各自日期处理。
  // 到账由上面按勾稽金额贷记应收出口退税，不在这里重复。计税金额已脱敏的申报不出数。
  for (const c of root.exportRebate?.claims || []) {
    if (c.taxMasked) continue;
    const expected = requireMinor(c.expected, `退税申报 ${c.code} 应退税额`);
    if (expected && inMonth(c.filedAt)) cnyPair(c.filedAt, `确认应收出口退税 ${c.code} 报关单 ${c.declarationNo}`, expected, ACCOUNTS.rebateReceivable, ACCOUNTS.rebateTax, c.code);
    const approved = c.approved;
    const approvedMinor = approved ? requireMinor(approved.amount, `退税申报 ${c.code} 核准金额`) : 0;
    if (approved && approvedMinor > expected) {
      throw new MistCommandError('DATA_INVALID', `退税申报 ${c.code} 核准金额超过应退税额，请核对申报与核准数据或撤回后重新申报`);
    }
    const cut = approved ? expected - approvedMinor : 0;
    if (approved && cut > 0 && inMonth(approved.date)) cnyPair(approved.date, `退税核准调减 ${c.code}（${approved.ref}）`, cut, ACCOUNTS.rebateTax, ACCOUNTS.rebateReceivable, c.code);
    const withdrawBasis = approved ? approvedMinor : expected;
    if (c.withdrawn && withdrawBasis > 0 && inMonth(platformBusinessDate(c.withdrawn.at))) cnyPair(platformBusinessDate(c.withdrawn.at), `撤回退税申报 ${c.code}`, withdrawBasis, ACCOUNTS.rebateTax, ACCOUNTS.rebateReceivable, c.code);
    // 2026-12-09 定案：退税少收结清差额转入 6401 主营业务成本（借 6401 / 贷 1221.01）。
    if (c.settled && !c.withdrawn && inMonth(platformBusinessDate(c.settled.at))) {
      const basis = approved ? approvedMinor : expected;
      let receivedBig = BigInt(0);
      for (const r of c.receipts || []) {
        if (!r.reversed) receivedBig += BigInt(requireMinor(r.amount, `退税申报 ${c.code} 到账金额`));
      }
      const shortfallBig = BigInt(basis) - receivedBig;
      if (shortfallBig > BigInt(0)) cnyPair(platformBusinessDate(c.settled.at), `退税少收结清转成本 ${c.code}（${c.settled.reason}）`, toSafeMinor(shortfallBig, `退税申报 ${c.code} 少收结清差额`), ACCOUNTS.cogs, ACCOUNTS.rebateReceivable, c.code);
    }
  }
  // 期末调汇：按已登记（未作废）记录冻结的明细，把外币货币性项目从记账汇率调整到月末汇率，差额记汇兑损益。
  for (const rv of readFxRevaluations(root)) {
    if (rv.voided || rv.month !== month) continue;
    const lines = rv.lines.filter((l): l is FxRevalLine & { kind: Exclude<FxRevalLineKind, 'settlement'> } => l.kind !== 'settlement' && l.diff !== 0);
    if (!lines.length) continue;
    const no = `记-${String(++seq).padStart(4, '0')}`;
    let totalBig = BigInt(0);
    for (const l of lines) {
      if (typeof l.diff !== 'number' || !Number.isFinite(l.diff)) {
        throw new MistCommandError('DATA_INVALID', `凭证导出数据异常：期末调汇 ${rv.code} 汇兑差缺失或无效`);
      }
      if (typeof l.amount !== 'number' || !Number.isFinite(l.amount)) {
        throw new MistCommandError('DATA_INVALID', `凭证导出数据异常：期末调汇 ${rv.code} 原币金额缺失或无效`);
      }
      const diff = l.diff < 0 ? -requireMinor(-l.diff, `期末调汇 ${rv.code} 汇兑差`) : requireMinor(l.diff, `期末调汇 ${rv.code} 汇兑差`);
      const account = REVAL_ACCOUNT[l.kind];
      totalBig += BigInt(diff);
      out.push({ date: rv.monthEnd, no, summary: `期末调汇 ${rv.month} ${FX_REVAL_KIND_LABEL[l.kind]} ${l.ref} · ${l.currency} ${l.amount.toFixed(2)} · 记账 ${l.bookRate} → 月末 ${l.closingRate}`,
        account: account[0], accountName: account[1], currency: 'CNY', amount: Math.abs(diff) / 100, rate: 1, debit: diff > 0 ? diff / 100 : null, credit: diff < 0 ? -diff / 100 : null, source: rv.code });
    }
    if (totalBig !== BigInt(0)) {
      const total = toSafeMinor(totalBig, `期末调汇 ${rv.code} 汇兑损益合计`);
      out.push({ date: rv.monthEnd, no, summary: `期末调汇 ${rv.month} 汇兑损益`, account: ACCOUNTS.fx[0], accountName: ACCOUNTS.fx[1],
        currency: 'CNY', amount: Math.abs(total) / 100, rate: 1, debit: total < 0 ? -total / 100 : null, credit: total > 0 ? total / 100 : null, source: rv.code });
    }
  }
  for (const f of root.fxRecords || []) if (f.kind === 'settlement' && !f.reversed && inMonth(f.date)) {
    exchange(f.date, `结汇 ${f.code}`, f.code,
      { account: [ACCOUNTS.bank[0], `${ACCOUNTS.bank[1]}-${f.localCurrency === 'CNY' ? '人民币' : f.localCurrency}`], currency: f.localCurrency, amount: f.localAmount },
      { account: [ACCOUNTS.bank[0], `${ACCOUNTS.bank[1]}-${f.currency}`], currency: f.currency, amount: f.amount },
      settlementRateText);
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no));
}
const VOUCHER_FORMULA_TRIGGER = /^\s*[=+\-@\t\r]/;
const VOUCHER_SAFE_NEGATIVE_NUMBER = /^-(?:\d+(?:\.\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?)$/;

function escapeVoucherCell(value: string | number | null | undefined): string | number {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? value : '';
  return VOUCHER_FORMULA_TRIGGER.test(value) && !VOUCHER_SAFE_NEGATIVE_NUMBER.test(value)
    ? `'${value}`
    : value;
}

export const VOUCHER_HEADERS = ['日期', '凭证字号', '摘要', '科目编码', '科目名称', '币种', '原币金额', '汇率', '借方金额', '贷方金额', '来源单据'];
export const voucherRow = (l: VoucherLine) => [
  escapeVoucherCell(l.date),
  escapeVoucherCell(l.no),
  escapeVoucherCell(l.summary),
  escapeVoucherCell(l.account),
  escapeVoucherCell(l.accountName),
  escapeVoucherCell(l.currency),
  escapeVoucherCell(l.amount),
  escapeVoucherCell(l.rate ?? ''),
  escapeVoucherCell(l.debit ?? ''),
  escapeVoucherCell(l.credit ?? ''),
  escapeVoucherCell(l.source),
];
