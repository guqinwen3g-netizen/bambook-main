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
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new MistCommandError('VALIDATION', '月份格式无效，应为 YYYY-MM');
  }
  const out: VoucherLine[] = []; let seq = 0;
  const periodRates = new Map(readFxPeriodRates(root)
    .filter(row => row.month === month && !row.voided)
    .map(row => [row.currency, row.rate]));
  const prevMonth = fxPrevMonth(month);
  const prevPeriodRates = new Map(readFxPeriodRates(root)
    .filter(row => row.month === prevMonth && !row.voided)
    .map(row => [row.currency, row.rate]));
  const rateText = (currency: string) => currency === 'CNY' ? '1' : periodRates.get(currency);
  /** 结汇卖出外币按期初记账汇率（上月末汇率）转出，与期末调汇口径严格一致；缺上月末汇率时 CNY 列留空。 */
  const settlementRateText = (currency: string) => currency === 'CNY' ? '1' : prevPeriodRates.get(currency);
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
  const monthReceipts = (root.receipts || []).filter(r => inMonth(r.date));
  const monthReceiptIds = new Set(monthReceipts.map(r => r.id));
  const rebateUsedByReceiptId = new Map<string, bigint>();
  const recoveryUsedByReceiptId = new Map<string, bigint>();
  if (monthReceiptIds.size > 0) {
    for (const claim of root.exportRebate?.claims || []) {
      for (const row of claim.receipts || []) {
        if (!row.reversed && monthReceiptIds.has(row.receiptId)) {
          const prev = rebateUsedByReceiptId.get(row.receiptId) ?? BigInt(0);
          rebateUsedByReceiptId.set(row.receiptId, prev + BigInt(mistMoneyMinor(row.amount)));
        }
      }
    }
    for (const claim of root.platform?.claims ?? []) {
      for (const recovery of claim.coordination?.recoveries ?? []) {
        for (const row of recovery.settlements ?? []) {
          if (row.kind === 'receipt' && !row.reversed && typeof row.receiptId === 'string' && monthReceiptIds.has(row.receiptId)) {
            const prev = recoveryUsedByReceiptId.get(row.receiptId) ?? BigInt(0);
            recoveryUsedByReceiptId.set(row.receiptId, prev + BigInt(mistMoneyMinor(row.amount)));
          }
        }
      }
    }
  }
  for (const r of monthReceipts) {
    // Recognize the full bank receipt once. Applications only move the advance.
    // Cash tied to an export rebate claim settles 应收出口退税; factory claim recoveries settle 其他应收款; only the rest stays 预收账款.
    const amount = BigInt(mistMoneyMinor(r.amount));
    const rebateRaw = BigInt(toSafeMinor(rebateUsedByReceiptId.get(r.id) ?? BigInt(0), '退税占用金额'));
    const rebate = rebateRaw < amount ? rebateRaw : amount;
    const recoveryRaw = BigInt(toSafeMinor(recoveryUsedByReceiptId.get(r.id) ?? BigInt(0), '追偿占用金额'));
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
  /** 国内含税发票收入冲减与反向恢复：按发票维度累计已冲减金额并末笔轧差，与开票落库税额严格对称，杜绝 ±1 分尾差。 */
  type VatAdjKind = 'creditApplication' | 'writeoff' | 'writeoffReversal' | 'creditRefund' | 'creditRefundReversal';
  type VatAdjEvent = {
    key: string;
    reversesKey?: string;
    kind: VatAdjKind;
    direction: 'debitRevenue' | 'creditRevenue';
    date: string | null;
    timeRank: 0 | 1 | 2;
    timeMs: number;
    rawAmount: unknown;
    currency: string;
    invoice: MistInvoice;
    inMonth: boolean;
  };
  const VAT_ADJ_KIND_RANK: Record<VatAdjKind, number> = {
    creditApplication: 0,
    writeoff: 1,
    creditRefund: 2,
    writeoffReversal: 3,
    creditRefundReversal: 4,
  };
  const parseTimeMs = (iso: string | undefined): number => {
    if (!iso) return 0;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : 0;
  };
  const tryBusinessDate = (raw: string | undefined, fn: (value: string) => string): string | null => {
    if (typeof raw !== 'string' || !raw) return null;
    try {
      const parsed = fn(raw);
      return parsed || null;
    } catch {
      return null;
    }
  };
  const assertDomesticVatRate = (invoice: MistInvoice): number => {
    if (
      typeof invoice.vatRate !== 'number'
      || !Number.isFinite(invoice.vatRate)
      || invoice.vatRate < 0
      || invoice.vatRate > 100
      || !/^\d{1,3}(\.\d{1,2})?$/.test(String(invoice.vatRate))
    ) {
      throw new MistCommandError('DATA_INVALID', `国内增值税发票 ${invoice.code} 缺少有效税率`);
    }
    return invoice.vatRate;
  };
  const splitDomesticCumulative = (
    invoiceGross: number,
    invoiceNet: number,
    invoiceTax: number,
    vatRate: number,
    prevCumGross: number,
    prevCumNet: number,
    prevCumTax: number,
    grossMinor: number,
  ): { netMinor: number; taxMinor: number } => {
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
        // 全额冲清（含单笔或分次累计至含税总额）：直接按落库净额/税额余额轧差，确保 0.00 尾差。
        inNet = invoiceNet - prevCumNet;
        inTax = invoiceTax - prevCumTax;
      } else if (prevCumNet <= invoiceNet && prevCumTax <= invoiceTax) {
        // 普通部分冲减：按累计含税额倒算累计不含税额，再钳制在 [prev, invoice] 可行区间内，保证增量与剩余均非负。
        const rawCumNet = domesticInvoiceTaxSplit(newCumGross, vatRate).netMinor;
        const low = Math.max(prevCumNet, newCumGross - invoiceTax);
        const high = Math.min(prevCumNet + inGross, invoiceNet);
        const newCumNet = Math.min(high, Math.max(low, rawCumNet));
        inNet = newCumNet - prevCumNet;
        inTax = inGross - inNet;
      } else {
        // 防御极端异常序列（如超额冲减后配对冲回导致累计净/税暂时越界）：退回单笔拆分，严守借贷平衡与非负。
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
  };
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
  const creditRefundBaseInvoices = (() => {
    const baseInvoices = new Map<string, MistInvoice | undefined>();
    for (const a of root.platform?.creditApplications || []) {
      if (a.paymentId) baseInvoices.set(a.paymentId, creditSourceInvoice(a.creditId));
    }
    return baseInvoices;
  })();
  const creditRefundVouchers = (() => {
    if (!creditRefundBaseInvoices.size) return creditRefundBaseInvoices;
    const byPaymentId = new Map(creditRefundBaseInvoices);
    for (const v of root.payments || []) {
      if (creditRefundBaseInvoices.has(v.id)) continue;
      if (v.reversalOf && creditRefundBaseInvoices.has(v.reversalOf)) byPaymentId.set(v.id, creditRefundBaseInvoices.get(v.reversalOf));
    }
    return byPaymentId;
  })();
  const vatAdjSplits = (() => {
    const byInvoice = new Map<string, VatAdjEvent[]>();
    const pushEvent = (ev: VatAdjEvent) => {
      let list = byInvoice.get(ev.invoice.id);
      if (!list) {
        list = [];
        byInvoice.set(ev.invoice.id, list);
      }
      list.push(ev);
    };
    for (const a of root.platform?.creditApplications || []) {
      if (!a.invoiceId || !isCreditApplicationActive(root, a)) continue;
      const credit = creditsById.get(a.creditId), invoice = invoicesById.get(a.invoiceId);
      const sourceInvoice = creditSourceInvoice(a.creditId);
      const hasExplicitSource = Boolean(credit?.sourceInvoiceId || (credit?.claimId && claimsById.get(credit.claimId)?.invoiceId));
      const taxBasisInvoice = sourceInvoice ?? (hasExplicitSource ? undefined : invoice);
      if (!taxBasisInvoice || taxBasisInvoice.invoiceKind !== 'domestic_vat') continue;
      const currency = taxBasisInvoice.currency || invoice?.currency || credit?.currency;
      if (!currency || !(a.amount > 0)) continue;
      const date = tryBusinessDate(a.at, platformBusinessDate);
      pushEvent({
        key: `creditApp:${a.id}`,
        kind: 'creditApplication',
        direction: 'debitRevenue',
        date,
        timeRank: 1,
        timeMs: parseTimeMs(a.at),
        rawAmount: a.amount,
        currency,
        invoice: taxBasisInvoice,
        inMonth: date !== null && inMonth(date),
      });
    }
    for (const i of root.invoices || []) {
      if (i.invoiceKind !== 'domestic_vat') continue;
      for (const w of i.writeoffs || []) {
        if (w.kind !== 'correction') continue;
        const atDate = tryBusinessDate(w.at, mistBusinessDate);
        pushEvent({
          key: `writeoff:${i.id}:${w.id}`,
          kind: 'writeoff',
          direction: 'debitRevenue',
          date: atDate,
          timeRank: 1,
          timeMs: parseTimeMs(w.at),
          rawAmount: w.amount,
          currency: w.currency,
          invoice: i,
          inMonth: atDate !== null && inMonth(atDate),
        });
        if (w.reversed) {
          const revDate = tryBusinessDate(w.reversed.at, mistBusinessDate);
          pushEvent({
            key: `writeoff-rev:${i.id}:${w.id}`,
            reversesKey: `writeoff:${i.id}:${w.id}`,
            kind: 'writeoffReversal',
            direction: 'creditRevenue',
            date: revDate,
            timeRank: 1,
            timeMs: parseTimeMs(w.reversed.at),
            rawAmount: w.amount,
            currency: w.currency,
            invoice: i,
            inMonth: revDate !== null && inMonth(revDate),
          });
        }
      }
    }
    for (const p of root.payments || []) {
      if (!creditRefundVouchers.has(p.id)) continue;
      const invoice = creditRefundVouchers.get(p.id);
      if (!invoice || invoice.invoiceKind !== 'domestic_vat') continue;
      const isReversal = typeof p.amount === 'number' && p.amount < 0;
      const isPairedReversal = Boolean(p.reversalOf && creditRefundBaseInvoices.has(p.reversalOf));
      const date = typeof p.date === 'string' && p.date ? p.date : null;
      pushEvent({
        key: isPairedReversal ? `creditRefund-rev:${p.id}` : `creditRefund:${p.id}`,
        ...(isPairedReversal ? { reversesKey: `creditRefund:${p.reversalOf}` } : {}),
        kind: isReversal ? 'creditRefundReversal' : 'creditRefund',
        direction: isReversal ? 'creditRevenue' : 'debitRevenue',
        date,
        timeRank: isReversal ? 2 : 0,
        timeMs: 0,
        rawAmount: typeof p.amount === 'number' ? Math.abs(p.amount) : p.amount,
        currency: p.currency,
        invoice,
        inMonth: date !== null && inMonth(date),
      });
    }
    const splits = new Map<string, { netMinor: number; taxMinor: number }>();
    for (const rawEvents of byInvoice.values()) {
      if (!rawEvents.some(e => e.inMonth)) continue;
      const invoice = rawEvents[0]!.invoice;
      if (invoice.currency !== 'CNY') {
        throw new MistCommandError('DATA_INVALID', `国内增值税发票 ${invoice.code} 币种必须为 CNY，当前为 ${invoice.currency || '空'}`);
      }
      const vatRate = assertDomesticVatRate(invoice);
      if (typeof invoice.taxAmount !== 'number' || !Number.isFinite(invoice.taxAmount) || invoice.taxAmount < 0) {
        throw new MistCommandError('DATA_INVALID', `国内增值税发票 ${invoice.code} 缺少有效税额`);
      }
      const invoiceGross = requireMinor(invoice.amount, `发票 ${invoice.code} 含税金额`);
      const invoiceTax = invoice.taxAmount > 0 ? Math.min(invoiceGross, requireMinor(invoice.taxAmount, `发票 ${invoice.code} 税额`)) : 0;
      if (vatRate === 0 && invoiceTax > 0) {
        throw new MistCommandError('DATA_INVALID', `国内增值税发票 ${invoice.code} 税率为 0% 但落库税额大于 0`);
      }
      const invoiceNet = invoiceGross - invoiceTax;
      const events = rawEvents.map(e => {
        if (e.date === null) {
          throw new MistCommandError('DATA_INVALID', `凭证导出数据异常：国内增值税发票 ${invoice.code} 调整日期缺失或无效`);
        }
        if (e.currency !== 'CNY') {
          throw new MistCommandError('DATA_INVALID', `国内增值税发票 ${invoice.code} 币种必须为 CNY，当前为 ${e.currency || '空'}`);
        }
        if (typeof e.rawAmount !== 'number' || !Number.isFinite(e.rawAmount) || e.rawAmount < 0) {
          throw new MistCommandError('DATA_INVALID', `凭证导出数据异常：国内增值税发票 ${invoice.code} 冲减金额无效`);
        }
        return {
          ...e,
          date: e.date,
          grossMinor: requireMinor(e.rawAmount, `国内增值税发票 ${invoice.code} 冲减金额`),
        };
      });
      events.sort((a, b) =>
        a.date.localeCompare(b.date)
        || a.timeRank - b.timeRank
        || a.timeMs - b.timeMs
        || VAT_ADJ_KIND_RANK[a.kind] - VAT_ADJ_KIND_RANK[b.kind]
        || a.key.localeCompare(b.key),
      );
      const eventKeys = new Set(events.map(e => e.key));
      let cumGross = 0;
      let cumNet = 0;
      let cumTax = 0;
      const resolved = new Map<string, { grossMinor: number; netMinor: number; taxMinor: number }>();
      for (const e of events) {
        if (e.direction === 'creditRevenue' && e.reversesKey && eventKeys.has(e.reversesKey) && !resolved.has(e.reversesKey)) {
          throw new MistCommandError('DATA_INVALID', `凭证导出数据异常：国内增值税发票 ${invoice.code} 冲回日期早于原单日期`);
        }
        if (e.grossMinor === 0) {
          const zero = { netMinor: 0, taxMinor: 0 };
          resolved.set(e.key, { grossMinor: 0, ...zero });
          splits.set(e.key, zero);
          continue;
        }
        let split: { netMinor: number; taxMinor: number };
        if (e.direction === 'debitRevenue') {
          split = splitDomesticCumulative(invoiceGross, invoiceNet, invoiceTax, vatRate, cumGross, cumNet, cumTax, e.grossMinor);
          cumGross += e.grossMinor;
          cumNet += split.netMinor;
          cumTax += split.taxMinor;
        } else {
          const orig = e.reversesKey ? resolved.get(e.reversesKey) : undefined;
          if (orig && orig.grossMinor === e.grossMinor) {
            split = { netMinor: orig.netMinor, taxMinor: orig.taxMinor };
          } else if (vatRate === 0 || invoiceTax === 0) {
            split = { netMinor: e.grossMinor, taxMinor: 0 };
          } else if (invoiceNet === 0) {
            split = { netMinor: 0, taxMinor: e.grossMinor };
          } else if (cumGross >= e.grossMinor && cumGross - e.grossMinor < invoiceGross && cumNet >= 0 && cumTax >= 0) {
            const newCumGross = cumGross - e.grossMinor;
            if (newCumGross === 0) {
              const netMinor = Math.min(e.grossMinor, Math.max(0, cumNet));
              split = { netMinor, taxMinor: e.grossMinor - netMinor };
            } else {
              const rawTargetNet = domesticInvoiceTaxSplit(newCumGross, vatRate).netMinor;
              const low = Math.max(0, cumNet - e.grossMinor);
              const high = Math.min(cumNet, newCumGross);
              const targetNet = Math.min(high, Math.max(low, rawTargetNet));
              const netMinor = cumNet - targetNet;
              split = { netMinor, taxMinor: e.grossMinor - netMinor };
            }
          } else {
            const fallback = domesticInvoiceTaxSplit(e.grossMinor, vatRate);
            split = { netMinor: fallback.netMinor, taxMinor: fallback.taxMinor };
          }
          if (cumGross > e.grossMinor) {
            cumGross -= e.grossMinor;
            cumNet -= split.netMinor;
            cumTax -= split.taxMinor;
          } else {
            cumGross = 0;
            cumNet = 0;
            cumTax = 0;
          }
        }
        resolved.set(e.key, { grossMinor: e.grossMinor, ...split });
        splits.set(e.key, split);
      }
    }
    return splits;
  })();
  const splitVatRevenue = (
    date: string,
    summary: string,
    currency: string,
    amount: number,
    counterAccount: readonly [string, string],
    source: string,
    invoice: MistInvoice | undefined,
    direction: 'debitRevenue' | 'creditRevenue' = 'debitRevenue',
    eventKey?: string,
  ) => {
    const grossMinor = mistMoneyMinor(amount);
    if (invoice?.invoiceKind === 'domestic_vat') {
      if (currency !== 'CNY') {
        throw new MistCommandError('DATA_INVALID', `国内增值税发票 ${invoice.code} 币种必须为 CNY，当前为 ${currency || '空'}`);
      }
      assertDomesticVatRate(invoice);
    }
    if (invoice?.invoiceKind === 'domestic_vat' && invoice.vatRate! > 0 && grossMinor > 0) {
      const split = (eventKey ? vatAdjSplits.get(eventKey) : undefined) ?? domesticInvoiceTaxSplit(grossMinor, invoice.vatRate!);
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
    const sourceInvoice = creditSourceInvoice(a.creditId);
    const hasExplicitSource = Boolean(credit?.sourceInvoiceId || (credit?.claimId && claimsById.get(credit.claimId)?.invoiceId));
    const taxBasisInvoice = sourceInvoice ?? (hasExplicitSource ? undefined : invoice);
    const currency = invoice?.currency || credit?.currency;
    if (!currency || !(a.amount > 0)) continue;
    splitVatRevenue(date, `贷项抵扣 ${credit?.code || a.creditId} → ${invoice?.code || a.invoiceId}`, currency, a.amount, ACCOUNTS.receivable, credit?.code || a.id, taxBasisInvoice, 'debitRevenue', `creditApp:${a.id}`);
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
        if (w.kind === 'correction') splitVatRevenue(atDate, `${WRITEOFF_LABEL[w.kind]} ${i.code}`, w.currency, w.amount, ACCOUNTS.receivable, i.code, i, 'debitRevenue', `writeoff:${i.id}:${w.id}`);
        else pair(atDate, `${WRITEOFF_LABEL[w.kind]} ${i.code}`, w.currency, w.amount, w.kind === 'badDebt' ? ACCOUNTS.badDebt : ACCOUNTS.fee, ACCOUNTS.receivable, i.code);
      }
      if (w.reversed) {
        const revDate = mistBusinessDate(w.reversed.at);
        if (inMonth(revDate)) {
          if (w.kind === 'correction') splitVatRevenue(revDate, `冲回${WRITEOFF_LABEL[w.kind]} ${i.code}`, w.currency, w.amount, ACCOUNTS.receivable, i.code, i, 'creditRevenue', `writeoff-rev:${i.id}:${w.id}`);
          else pair(revDate, `冲回${WRITEOFF_LABEL[w.kind]} ${i.code}`, w.currency, w.amount, ACCOUNTS.receivable, w.kind === 'badDebt' ? ACCOUNTS.badDebt : ACCOUNTS.fee, i.code);
        }
      }
    }
  }
  for (const p of root.payments || []) if (inMonth(p.date)) {
    const isCreditRefund = creditRefundVouchers.has(p.id);
    const label = isCreditRefund ? '贷项退款' : '付款';
    const summary = `${label} ${p.payee}${p.ref ? ' ' + p.ref : ''}`;
    if (isCreditRefund) {
      const isPairedReversal = Boolean(p.reversalOf && creditRefundBaseInvoices.has(p.reversalOf));
      splitVatRevenue(p.date, summary, p.currency, Math.abs(p.amount), ACCOUNTS.bank, p.code, creditRefundVouchers.get(p.id), p.amount >= 0 ? 'debitRevenue' : 'creditRevenue', isPairedReversal ? `creditRefund-rev:${p.id}` : `creditRefund:${p.id}`);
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
  // 2026-12-09 定案 + Wave 36 + Wave K：供应商票据计提分录——费用转应付（expenseId）按银行手续费借 6603 财务费用、其余订单费用借 6601 销售费用；采购借 1405 库存商品 / 1403 原材料、委外借 1408 委托加工物资（多类型合并票据按各明细行金额比例拆借对应存货/委外科目）；仅增值税专票及未标注票种的历史数据拆 2221.01.01 进项税，普票/形式发票/其他不可抵扣票据全额计入存货或费用，贷 2202 应付账款。
  const purchasesById = new Map((root.fulfillment?.purchases || []).map(p => [p.id, p]));
  const expensesById = new Map((root.orderCosts?.expenses || []).map(e => [e.id, e]));
  const purchaseDebitAccount = (kind: string | undefined): readonly [string, string] => (
    kind === 'processing'
      ? ACCOUNTS.outsourcedProcessing
      : kind === 'material'
        ? ACCOUNTS.rawMaterial
        : ACCOUNTS.inventoryGoods
  );
  const billDebitAccount = (b: NonNullable<MistState['payables']>['bills'][number]) => {
    if (b.expenseId) {
      const expense = expensesById.get(b.expenseId);
      return expense?.category === 'bank' ? ACCOUNTS.fee : ACCOUNTS.sellingExpense;
    }
    const firstPurchase = b.lines?.map(l => purchasesById.get(l.purchaseId)).find(Boolean);
    return purchaseDebitAccount(firstPurchase?.kind ?? (b.lines?.[0] as { kind?: string } | undefined)?.kind);
  };
  const billDebitBuckets = (
    b: NonNullable<MistState['payables']>['bills'][number],
    netMinor: number,
    netCnyMinor: number | null,
  ): Array<{ account: readonly [string, string]; minor: number; cnyMinor: number | null }> => {
    if (b.expenseId || !b.lines?.length) {
      return [{ account: billDebitAccount(b), minor: netMinor, cnyMinor: netCnyMinor }];
    }
    const weights = new Map<string, { account: readonly [string, string]; weight: bigint }>();
    let totalWeight = BigInt(0);
    for (const line of b.lines) {
      const purchase = purchasesById.get(line.purchaseId);
      const account = purchaseDebitAccount(purchase?.kind ?? (line as { kind?: string }).kind);
      const weight = BigInt(mistMoneyMinor(line.amount));
      if (weight <= BigInt(0)) continue;
      totalWeight += weight;
      const existing = weights.get(account[0]);
      if (existing) existing.weight += weight;
      else weights.set(account[0], { account, weight });
    }
    const entries = [...weights.values()];
    if (entries.length <= 1 || totalWeight <= BigInt(0)) {
      return [{ account: entries[0]?.account ?? billDebitAccount(b), minor: netMinor, cnyMinor: netCnyMinor }];
    }
    const half = totalWeight / BigInt(2);
    let usedMinor = BigInt(0);
    let usedCny = BigInt(0);
    const result: Array<{ account: readonly [string, string]; minor: number; cnyMinor: number | null }> = [];
    for (let idx = 0; idx < entries.length; idx += 1) {
      const entry = entries[idx]!;
      const isLast = idx === entries.length - 1;
      const partMinorBig = isLast
        ? BigInt(netMinor) - usedMinor
        : (BigInt(netMinor) * entry.weight + half) / totalWeight;
      usedMinor += partMinorBig;
      let partCny: number | null = null;
      if (netCnyMinor !== null) {
        const partCnyBig = isLast
          ? BigInt(netCnyMinor) - usedCny
          : (BigInt(netCnyMinor) * entry.weight + half) / totalWeight;
        usedCny += partCnyBig;
        partCny = toSafeMinor(partCnyBig, `票据 ${b.code} 拆分人民币金额`);
      }
      const partMinor = toSafeMinor(partMinorBig, `票据 ${b.code} 拆分原币金额`);
      if (partMinor > 0 || (partCny !== null && partCny > 0)) {
        result.push({ account: entry.account, minor: partMinor, cnyMinor: partCny });
      }
    }
    return result.length ? result : [{ account: entries[0]!.account, minor: netMinor, cnyMinor: netCnyMinor }];
  };
  for (const b of root.payables?.bills || []) {
    if (b.state === 'void' || b.taxMasked || b.opening) continue;
    const date = billRecognizedDate(b);
    if (!date || !inMonth(date)) continue;
    const totalMinor = mistMoneyMinor(b.amount);
    if (!totalMinor) continue;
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
      // 仅增值税专票与历史未标注票据类型拆出进项税；普票/形式发票/其他不可抵扣票据全额计入存货或费用。
      if (!b.invoiceType) {
        taxMinor = Math.min(totalMinor, requireMinor(b.taxAmount, `票据 ${b.code} 税额`));
      }
    }
    const summary = `供应商票据计提 ${b.code} ${b.supplier}${b.invoiceNo ? ' ' + b.invoiceNo : ''}`;
    const fxText = rateText(b.currency), fx = fxText ? Number(fxText) || null : null;
    const totalCnyMinor = fx && fxText ? fxCnyMinor(totalMinor, fxText) : null;
    const taxCnyMinor = taxMinor > 0 && fx && fxText ? fxCnyMinor(taxMinor, fxText) : null;
    const netMinor = totalMinor - taxMinor;
    const netCnyMinor = totalCnyMinor !== null
      ? (taxMinor > 0 && taxCnyMinor !== null ? totalCnyMinor - taxCnyMinor : totalCnyMinor)
      : null;
    const buckets = netMinor > 0 ? billDebitBuckets(b, netMinor, netCnyMinor) : [];
    if (!taxMinor && buckets.length === 1) {
      pair(date, summary, b.currency, r2(totalMinor / 100), buckets[0]!.account, ACCOUNTS.payable, b.code);
    } else {
      const no = `记-${String(++seq).padStart(4, '0')}`;
      for (const bucket of buckets) {
        out.push({ date, no, summary, account: bucket.account[0], accountName: bucket.account[1], currency: b.currency, amount: r2(bucket.minor / 100), rate: fx, debit: bucket.cnyMinor !== null ? r2(bucket.cnyMinor / 100) : null, credit: null, source: b.code });
      }
      if (taxMinor > 0) {
        out.push({ date, no, summary: `${summary} 进项税`, account: ACCOUNTS.inputVat[0], accountName: ACCOUNTS.inputVat[1], currency: b.currency, amount: r2(taxMinor / 100), rate: fx, debit: taxCnyMinor !== null ? r2(taxCnyMinor / 100) : null, credit: null, source: b.code });
      }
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
  // 结汇冲回受 mistWorkspace.ts 期末调汇前置门禁保护（仅允许未关账前撤回），故已冲回结汇不再出凭证（与 mistFinanceLifecycle.test.ts 同口径）。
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
