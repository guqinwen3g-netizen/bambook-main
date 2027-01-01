/**
 * Pure read-only helpers, value constants, and error class shared by the Mist frontend shell
 * and server domain engines. Must NOT import command engines, demo seeds, or mutable state builders.
 */
import { lookupErrorCode } from './errorCodes';
import { isCalendarDay, mistBusinessDate, shiftCalendarDay } from './mistBusinessClock';
import { MIST_FINANCE_SCOPES } from './mistFinancePermissions';
import type { TradeScope } from './mistDomesticTrade';
import type { FulfillmentQcTask, FulfillmentReceipt, FulfillmentReceiptReturn } from './mistFulfillment';
import type { QcDisposition } from './mistQcDisposition';
import type { RiskRecord } from './mistRisk';
import type {
  MistAllocation,
  MistBankAccount,
  MistBankAccountBalance,
  MistImage,
  MistInvoice,
  MistInvoiceWriteoff,
  MistOrder,
  MistPayment,
  MistState,
} from './mistWorkspace';

/** Placeholder picture keys; 'fabric' has no garment picture and renders as a fabric icon. */
export const mistPlaceholderImage = (type: 'garment' | 'fabric' | string): MistImage => (type === 'fabric' ? 'fabric' : 'coat');
/** Default order readiness checklist shared by manual orders and quotation conversions (ord28). */
export const MIST_ORDER_CHECKLIST = ['拟发范围确认', '收货与贸易条款确认', '收款条件核对'] as const;

export class MistCommandError extends Error {
  constructor(public code: string, message: string, public status: number = lookupErrorCode(code)?.status ?? 422) {
    super(message);
    this.name = 'MistCommandError';
  }
}

/** 运行时纯对象判定（排除 null、原始值与数组），用于命令入口与权限分派 fail-closed 校验。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 单笔金额 / 行小计统一上限（分）：12 位整数元 + 2 位小数 = 999,999,999,999.99 元。 */
export const MAX_MONEY_MINOR_BIG = BigInt('99999999999999');
const MAX_SAFE_MINOR_BIG = BigInt(Number.MAX_SAFE_INTEGER);

/** 使用 BigInt 累加非负整数分，防止超过 Number.MAX_SAFE_INTEGER 时静默失真。 */
export function safeSumMinor(values: Iterable<number>, label = '金额汇总'): number {
  let total = BigInt(0);
  for (const v of values) {
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) {
      throw new MistCommandError('DATA_INVALID', `${label}无效`);
    }
    total += BigInt(v);
  }
  if (total > MAX_SAFE_MINOR_BIG) {
    throw new MistCommandError('DATA_INVALID', `${label}超出安全整数范围`);
  }
  return Number(total);
}

export function mistMoneyMinor(value: number | string): number {
  const source = String(value);
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(source)) throw new MistCommandError('VALIDATION', '金额须为最多两位小数的非负数');
  const [whole, fraction = ''] = source.split('.');
  const cents = BigInt(whole) * BigInt(100) + BigInt(fraction.padEnd(2, '0'));
  if (cents > MAX_MONEY_MINOR_BIG) throw new MistCommandError('VALIDATION', '金额超出支持范围');
  return Number(cents);
}

export const lineAmountMinor = (qty: number, price: number): number => {
  const q = String(qty);
  if (!/^\d{1,9}(\.\d{1,4})?$/.test(q)) throw new MistCommandError('VALIDATION', '数量最多支持四位小数');
  const [whole, fraction = ''] = q.split('.');
  const units = BigInt(whole) * BigInt(10000) + BigInt(fraction.padEnd(4, '0'));
  const cents = (units * BigInt(mistMoneyMinor(price)) + BigInt(5000)) / BigInt(10000);
  if (cents > MAX_MONEY_MINOR_BIG) throw new MistCommandError('VALIDATION', '条目金额超出支持范围');
  return Number(cents);
};

export const lineAmount = (qty: number, price: number) => lineAmountMinor(qty, price) / 100;

const fourDecimalLineAmountMinor = (
  qty: number,
  price: number,
  priceLabel: string,
  requirePositivePrice: boolean,
): number => {
  if (typeof qty !== 'number' || !Number.isFinite(qty) || !/^\d{1,9}(\.\d{1,4})?$/.test(String(qty))) {
    throw new MistCommandError('VALIDATION', '数量最多支持四位小数');
  }
  if (
    typeof price !== 'number'
    || !Number.isFinite(price)
    || !/^\d{1,12}(\.\d{1,4})?$/.test(String(price))
    || (requirePositivePrice && price <= 0)
  ) {
    throw new MistCommandError('VALIDATION', `${priceLabel}须为最多四位小数的${requirePositivePrice ? '正数' : '非负数'}`);
  }
  const [qWhole, qFrac = ''] = String(qty).split('.');
  const [pWhole, pFrac = ''] = String(price).split('.');
  const units4 = BigInt(qWhole) * BigInt(10000) + BigInt(qFrac.padEnd(4, '0'));
  const price4 = BigInt(pWhole) * BigInt(10000) + BigInt(pFrac.padEnd(4, '0'));
  const cents = (units4 * price4 + BigInt(500000)) / BigInt(1000000);
  if (cents > MAX_MONEY_MINOR_BIG) {
    throw new MistCommandError('VALIDATION', '条目金额超出支持范围');
  }
  return Number(cents);
};

/**
 * 采购专用行金额（分）：支持最多 4 位小数数量与最多 4 位小数采购单价（如辅料 0.085 CNY/粒、面料 3.455 USD/m），
 * 按 BigInt 定点四舍五入（half-up）到分。对 2 位小数单价与 `lineAmountMinor` 100% 恒等；
 * 销售侧 `lineAmount` / `lineAmountMinor` 保持最多 2 位小数单价约束不变。
 */
export const purchaseLineAmountMinor = (qty: number, price: number): number =>
  fourDecimalLineAmountMinor(qty, price, '采购单价', false);

export const purchaseLineAmount = (qty: number, price: number) => purchaseLineAmountMinor(qty, price) / 100;

/**
 * 补发申报专用行金额（分）：支持正数最多 4 位小数申报单价 × 最多 4 位小数数量，
 * 按 BigInt 定点四舍五入（half-up）到分；不放宽常规销售 `lineAmount` / `mistMoneyMinor` 的 2 位小数约束。
 */
export const declaredLineAmountMinor = (qty: number, price: number): number =>
  fourDecimalLineAmountMinor(qty, price, '申报单价', true);

const parseMarketDecimal = (v: unknown, label: string, precision = 2, positive = false) => {
  if (typeof v !== 'string' || !new RegExp('^\\d{1,10}(\\.\\d{1,' + precision + '})?$').test(v)) {
    throw new MistCommandError('VALIDATION', label + '须为最多' + precision + '位小数的非负数字');
  }
  const [a, b = ''] = v.split('.');
  const minor = BigInt(a) * BigInt(10) ** BigInt(precision) + BigInt(b.padEnd(precision, '0'));
  if (positive && minor <= BigInt(0)) throw new MistCommandError('VALIDATION', label + '必须大于0');
  return { minor, text: a.replace(/^0+(?=\d)/, '') + (b ? '.' + b : '') };
};
const formatMarketDecimal = (n: bigint, precision = 2) =>
  `${n / BigInt(10) ** BigInt(precision)}.${String(n % BigInt(10) ** BigInt(precision)).padStart(precision, '0')}`;

export function marketLineAmount(qty: string, price: string): string {
  return formatMarketDecimal((parseMarketDecimal(qty, '数量', 4, true).minor * parseMarketDecimal(price, '单价').minor + BigInt(5000)) / BigInt(10000));
}

export function marketSum(amounts: string[]): string {
  return formatMarketDecimal(amounts.reduce((sum, a) => sum + parseMarketDecimal(a, '金额').minor, BigInt(0)));
}

/**
 * 判断一条贷项使用记录（抵扣应收或现金退款）是否仍有效占用贷项余额：
 * - 抵扣应收记录（无 paymentId）目前不可冲回，始终有效；
 * - 现金退款记录（含 paymentId）：若关联付款凭证已被财务冲回（存在 reversalOf === paymentId 的反向凭证、
 *   financeReversals 中的 payment 冲回记录，或旧版无 reversalOf 的负额「冲回 <原凭证号>」凭证），
 *   则视为已释放，不再扣减贷项余额。
 */
export function isCreditApplicationActive(
  root: Partial<Pick<MistState, 'payments' | 'financeReversals'>>,
  app: { paymentId?: string },
): boolean {
  if (!app.paymentId) return true;
  const payments = root.payments ?? [];
  if (payments.some(p => p.reversalOf === app.paymentId)) return false;
  if ((root.financeReversals ?? []).some(r => r.kind === 'payment' && r.targetId === app.paymentId)) return false;
  const orig = payments.find(p => p.id === app.paymentId);
  if (orig?.code) {
    const origMinor = typeof orig.amount === 'number' && Number.isFinite(orig.amount) && orig.amount > 0 ? Math.round(orig.amount * 100) : null;
    if (payments.some(p => {
      if (p.id === orig.id || !(p.amount < 0)) return false;
      if (orig.currency && p.currency && p.currency !== orig.currency) return false;
      const hit = /^冲回 (\S+)/.exec(p.ref || '');
      if (!hit || hit[1] !== orig.code) return false;
      return origMinor === null || Math.round(Math.abs(p.amount) * 100) === origMinor;
    })) {
      return false;
    }
  }
  return true;
}

export function platformCreditAppliedMinor(
  root: Pick<MistState, 'platform'> & Partial<Pick<MistState, 'payments' | 'financeReversals'>>,
  invoiceId: string,
  asOfDay?: string,
): number {
  if (!root.platform) return 0;
  return root.platform.creditApplications
    .filter(a => a.invoiceId === invoiceId && isCreditApplicationActive(root, a) && (!asOfDay || mistBusinessDate(a.at) <= asOfDay))
    .reduce((s, a) => s + mistMoneyMinor(a.amount), 0);
}

/** 实际成交汇率：本币 ÷ 原币，6 位小数（由两笔实际金额得出）。 */
export function mistFxRate(amount: number, localAmount: number): string {
  const a = BigInt(mistMoneyMinor(amount)), l = BigInt(mistMoneyMinor(localAmount));
  if (a <= BigInt(0)) throw new MistCommandError('VALIDATION', '原币金额须大于零');
  const scaled = (l * BigInt(1000000) * BigInt(2) + a) / (a * BigInt(2)), text = scaled.toString().padStart(7, '0');
  return text.slice(0, -6) + '.' + text.slice(-6);
}

/** 锁汇合同的已结与剩余（原币，按分）。 */
export function mistFxLockUsage(state: Pick<MistState, 'fxRecords'>, lockId: string): { settled: number; remaining: number } {
  const lock = (state.fxRecords || []).find(r => r.id === lockId && r.kind === 'lock');
  const settled = (state.fxRecords || []).filter(r => r.kind === 'settlement' && r.lockId === lockId && !r.reversed).reduce((t, r) => t + Math.round(r.amount * 100), 0);
  return { settled: settled / 100, remaining: lock ? (Math.round(lock.amount * 100) - settled) / 100 : 0 };
}

/** 到账流水已被未冲回结汇分配的原币金额（按分）。 */
export function mistReceiptSettledMinor(state: Pick<MistState, 'fxRecords'>, receiptId: string): number {
  return (state.fxRecords || []).filter(r => r.kind === 'settlement' && !r.reversed).reduce((t, r) => t + (r.receipts || []).filter(x => x.receiptId === receiptId).reduce((n, x) => n + Math.round(x.amount * 100), 0), 0);
}

/** 各账户余额（原币，按分计算）与未归属账户的流水笔数。 */
export function mistBankAccountBalances(state: Pick<MistState, 'receipts' | 'payments' | 'bankAccounts' | 'fxRecords'>): { accounts: MistBankAccountBalance[]; unassigned: { receipts: number; payments: number } } {
  const minor = (v: number) => Math.round(v * 100);
  const accounts = (state.bankAccounts || []).map(account => {
    const rs = state.receipts.filter(r => r.accountId === account.id), ps = state.payments.filter(x => x.accountId === account.id);
    const receipts = rs.reduce((t, r) => t + minor(r.amount), 0), payments = ps.reduce((t, x) => t + minor(x.amount), 0);
    const fx = (state.fxRecords || []).filter(r => r.kind === 'settlement' && !r.reversed);
    const fxIn = fx.filter(r => r.toAccountId === account.id).reduce((t, r) => t + minor(r.localAmount), 0), fxOut = fx.filter(r => r.fromAccountId === account.id).reduce((t, r) => t + minor(r.amount), 0);
    return { account, receipts: receipts / 100, payments: payments / 100, receiptCount: rs.length, paymentCount: ps.length, fxIn: fxIn / 100, fxOut: fxOut / 100, balance: (minor(account.openingBalance) + receipts - payments + fxIn - fxOut) / 100 };
  });
  const known = new Set((state.bankAccounts || []).map(a => a.id));
  return { accounts, unassigned: { receipts: state.receipts.filter(r => !r.accountId || !known.has(r.accountId)).length, payments: state.payments.filter(x => !x.accountId || !known.has(x.accountId)).length } };
}

/** 账户可记入新流水：币种一致、不早于期初、未销户。 */
export function assertAccountUsable(account: MistBankAccount, currency: string, day: string) {
  if (account.closed) throw new MistCommandError('PRECONDITION', '账户 ' + account.code + ' 已于 ' + account.closed.date + ' 销户，不能再记入流水');
  if (account.currency !== currency) throw new MistCommandError('VALIDATION', '账户币种 ' + account.currency + ' 与流水币种 ' + currency + ' 不同');
  if (day < account.openingDate) throw new MistCommandError('PRECONDITION', '交易日期早于账户期初日期 ' + account.openingDate + '，已含在期初余额中');
}

/** 已结汇卖出外币的银行账户，任何正向支出或付款/到账归属调整后，期末与自交易日起逐日时序余额均不得为负数。 */
export function assertFxSoldAccountNonNegative(
  state: Pick<MistState, 'receipts' | 'payments' | 'fxRecords'>,
  account: MistBankAccount,
  debitMinor: bigint,
  effectiveDay?: string,
): void {
  if (debitMinor <= BigInt(0)) return;
  if (!(state.fxRecords || []).some(f => f.kind === 'settlement' && !f.reversed && f.fromAccountId === account.id)) return;
  const toMinorBig = (raw: unknown, label: string, allowNegative = false): bigint => {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) throw new MistCommandError('INVALID_STATE', `${label} 数据无效`, 500);
    if (!allowNegative && raw < 0) throw new MistCommandError('INVALID_STATE', `${label} 不能为负`, 500);
    const scaled = Math.round(raw * 100);
    if (!Number.isSafeInteger(scaled)) throw new MistCommandError('INVALID_STATE', `${label} 超出安全精度范围`, 500);
    return BigInt(scaled);
  };
  const deltas = new Map<string, bigint>();
  const addDelta = (d: string, amount: bigint) => {
    deltas.set(d, (deltas.get(d) ?? BigInt(0)) + amount);
  };
  addDelta(account.openingDate, toMinorBig(account.openingBalance, `账户 ${account.code} 余额`, true));
  for (const r of state.receipts) {
    if (r.accountId === account.id) addDelta(r.date, toMinorBig(r.amount, `账户 ${account.code} 到账 ${r.code} 金额`));
  }
  const paymentsById = new Map(state.payments.map(x => [x.id, x]));
  for (const x of state.payments) {
    if (x.accountId !== account.id) continue;
    const orig = x.reversalOf ? paymentsById.get(x.reversalOf) : undefined;
    const payDate = orig && orig.accountId === account.id ? orig.date : x.date;
    addDelta(payDate, -toMinorBig(x.amount, `账户 ${account.code} 付款 ${x.code} 金额`, true));
  }
  for (const row of state.fxRecords || []) {
    if (row.kind !== 'settlement' || row.reversed) continue;
    if (row.toAccountId === account.id) addDelta(row.date, toMinorBig(row.localAmount, `账户 ${account.code} 结汇入账 ${row.code} 金额`));
    if (row.fromAccountId === account.id) addDelta(row.date, -toMinorBig(row.amount, `账户 ${account.code} 结汇卖出 ${row.code} 金额`));
  }
  if (effectiveDay) {
    addDelta(effectiveDay, -debitMinor);
    const days = [...deltas.keys()].sort();
    let running = BigInt(0);
    for (const d of days) {
      running += deltas.get(d)!;
      if (d >= effectiveDay && running < BigInt(0)) {
        throw new MistCommandError('PRECONDITION', `账户 ${account.code} 已有结汇卖出，该笔操作后于 ${d} 余额将为负数，请核对账户余额或先冲回相关结汇`);
      }
    }
    if (running < BigInt(0)) {
      throw new MistCommandError('PRECONDITION', `账户 ${account.code} 已有结汇卖出，该笔支出后余额将为负数，请核对账户余额或先冲回相关结汇`);
    }
    return;
  }
  let balance = BigInt(0);
  for (const delta of deltas.values()) balance += delta;
  if (balance - debitMinor < BigInt(0)) {
    throw new MistCommandError('PRECONDITION', `账户 ${account.code} 已有结汇卖出，该笔支出后余额将为负数，请核对账户余额或先冲回相关结汇`);
  }
}

/** Void preserves the original face value while removing the invoice from current receivables. */
export function isActiveMistInvoice(invoice: Pick<MistInvoice, 'voidedAt'>): boolean {
  return !invoice.voidedAt;
}

/** 已作废之外，CI 应收待财务确认或已驳回时也不计入余额、账龄、报表、催收与核销。 */
export function isRecognizedMistInvoice(invoice: Pick<MistInvoice, 'voidedAt' | 'financeStatus'>): boolean {
  return isActiveMistInvoice(invoice) && invoice.financeStatus !== 'pending' && invoice.financeStatus !== 'rejected';
}

export function isOverdueMistInvoice(invoice: Pick<MistInvoice, 'voidedAt' | 'financeStatus' | 'due' | 'open'>, today: string): boolean {
  return isRecognizedMistInvoice(invoice) && invoice.open > 0 && isCalendarDay(invoice.due) && isCalendarDay(today) && invoice.due < today;
}

export function isPendingFinanceMistInvoice(invoice: Pick<MistInvoice, 'voidedAt' | 'financeStatus'>): boolean {
  return isActiveMistInvoice(invoice) && invoice.financeStatus === 'pending';
}

/** 单张发票累计银行扣费上限（发票币种）：超出说明不是扣费，须走贷项通知或索赔。 */
export const MIST_BANK_CHARGE_LIMIT = 100;
export const mistInvoiceBankChargeMinor = (invoice: Pick<MistInvoice, 'bankCharges'>) =>
  (invoice.bankCharges || []).filter(c => !c.reversed).reduce((n, c) => n + mistMoneyMinor(c.amount), 0);

export const mistAllocationReceiptMinor = (a: Pick<MistAllocation, 'amount' | 'receiptAmount'>) =>
  mistMoneyMinor(a.receiptAmount ?? a.amount);

export const MIST_WRITEOFF_DIFFERENCE_LIMIT = 50;
export const WRITEOFF_LABEL: Record<MistInvoiceWriteoff['kind'], string> = {
  difference: '尾差核销',
  badDebt: '坏账核销',
  correction: '红冲更正',
};
export const mistInvoiceWriteoffMinor = (invoice: { writeoffs?: MistInvoiceWriteoff[] }) =>
  (invoice.writeoffs || []).filter(w => !w.reversed).reduce((n, w) => n + mistMoneyMinor(w.amount), 0);

/** 后勤岗位标识与承接权（logistics:handle）：决定出运交接与待物流接手归属，并授权后勤出运承接/装箱/单证/离港及出运计划协同。 */
export const MIST_LOGISTICS_DUTY = 'logistics:handle';

/** 订单负责人账号（变更、取消、客诉后续由订单负责人跟进）。 */
export function mistOrderOwnerIds(root: Pick<MistState, 'orders'>, orderId: string): string[] {
  const owner = root.orders.find(order => order.id === orderId)?.ownerId;
  return owner ? [owner] : [];
}

/** 条目有效客户交期：优先条目独立交期 line.due，为空时回退订单表头交期 order.due。 */
export function effectiveOrderLineDue(order: { due: string }, line?: { due?: string }): string {
  const lineDue = typeof line?.due === 'string' ? line.due.trim() : '';
  return lineDue || order.due;
}

/** 订单交期汇总：所有条目有效交期唯一则返回该日期；有多个不同交期则返回 `${earliest} ~ ${latest}`。 */
export function orderDueSummary(order: { due: string }, lines: ReadonlyArray<{ due?: string }>): string {
  if (!lines.length) return order.due;
  const dates = [...new Set(lines.map(line => effectiveOrderLineDue(order, line)).filter(Boolean))].sort();
  if (!dates.length) return order.due;
  return dates.length === 1 ? dates[0] : `${dates[0]} ~ ${dates[dates.length - 1]}`;
}

/** 付款凭证能否在付款凭证页冲回：返回不能冲回的原因，可冲回时返回 null。供应商付款生成的凭证走应付冲回；已结束客诉的客户退款凭证不能冲回。 */
export function mistPaymentReverseBlock(state: Pick<MistState, 'payments' | 'payables'> & Partial<Pick<MistState, 'platform'>>, v: MistPayment): string | null {
  if ((state.payables?.payments || []).some(x => x.paymentId === v.id) || (state.payables?.prepaymentMoves || []).some(x => x.paymentId === v.id)) {
    return '供应商付款生成的凭证请在应付页冲回供应商付款';
  }
  if (v.reversalOf || !(v.amount > 0) || (!v.origin && v.ref.startsWith('冲回'))) return '反向冲回凭证不能再次冲回';
  if (state.payments.some(x => x.reversalOf === v.id)) return v.code + ' 已冲回';
  const closedClaimRefund = (state.platform?.creditApplications || []).some(a => {
    if (a.paymentId !== v.id) return false;
    const kind = (a as { kind?: unknown }).kind;
    if (kind !== undefined && kind !== 'refund') return false;
    const credit = (state.platform?.credits || []).find(c => c.id === a.creditId);
    if (!credit) return false;
    const claim = (state.platform?.claims || []).find(c => c.id === credit.claimId);
    return claim?.state === 'Closed' || claim?.state === 'Cancelled';
  });
  if (closedClaimRefund) return '索赔案件已结束，不能冲回客户退款凭证；请人工核对与客户的往来';
  return null;
}

const FX_RATE_COMMAND_TYPES = new Set([
  'fxrate.period.save',
  'fxrate.period.void',
  'fxrate.reval.post',
  'fxrate.reval.void',
]);
const REBATE_WRITE_COMMAND_TYPES = new Set([
  'rebate.rate.save',
  'rebate.rate.void',
  'rebate.claim.file',
  'rebate.claim.withdraw',
]);

/**
 * 纯财务/应付/资金/汇率/期初/退税/内销开票/结账/信用证命令权限映射。
 * 与服务端 mistCommandPermission 100% 同源且不引入任何服务端命令执行器；
 * 非财务类命令返回 undefined，供服务端 mistCommandPermission 继续分派。
 */
export function mistFinanceCommandPermission(command: { type: string; payload?: unknown }): string | null | undefined {
  const { type } = command;
  if (type.startsWith('funding.')) {
    if (type === 'funding.assign' || type === 'funding.release') return MIST_FINANCE_SCOPES.reconcile;
    throw new MistCommandError('VALIDATION', '未知资金归属操作');
  }
  if (type.startsWith('payable.')) {
    if (type === 'payable.disposal.review' || type === 'payable.disposal.reverse') return MIST_FINANCE_SCOPES.reconcile;
    if (
      type === 'payable.bill.classify'
      || type === 'payable.bill.register'
      || type === 'payable.bill.void'
      || type === 'payable.bill.link'
      || type === 'payable.plan.register'
      || type === 'payable.plan.cancel'
      || type === 'payable.payment.plan'
    ) return MIST_FINANCE_SCOPES.invoice;
    if (
      type === 'payable.deduction.register'
      || type === 'payable.deduction.reverse'
      || type === 'payable.prepayment.transfer'
      || type === 'payable.prepayment.reverse'
      || type === 'payable.allocation.reverse'
      || type === 'payable.payment.allocate'
    ) return MIST_FINANCE_SCOPES.reconcile;
    if (
      type === 'payable.prepayment.refund'
      || type === 'payable.payment.backfill'
      || type === 'payable.payment.reverse'
      || type === 'payable.payment.register'
    ) return MIST_FINANCE_SCOPES.voucher;
    if (type === 'payable.request.submit' || type === 'payable.request.cancel') return 'finance:payment_request:create';
    if (type === 'payable.request.decide') return 'finance:payment_request:approve';
    if (type === 'payable.purchase.cancel' || type === 'payable.settlement.submit' || type === 'payable.settlement.cancel') return 'procurement:write';
    if (type === 'payable.settlement.confirm' || type === 'payable.settlement.return' || type === 'payable.settlement.reverse') return MIST_FINANCE_SCOPES.reconcile;
    throw new MistCommandError('VALIDATION', '未知应付操作');
  }
  if (type.startsWith('rebate.')) {
    if (type === 'rebate.claim.receive' || type === 'rebate.claim.reverseReceipt') return MIST_FINANCE_SCOPES.reconcile;
    if (type === 'rebate.claim.approve') return 'tax:approve';
    if (REBATE_WRITE_COMMAND_TYPES.has(type)) return 'tax:write';
    throw new MistCommandError('VALIDATION', '未知退税操作');
  }
  if (type.startsWith('finance.domesticInvoice.')) {
    if (type === 'finance.domesticInvoice.issue') return MIST_FINANCE_SCOPES.invoice;
    throw new MistCommandError('VALIDATION', '未知内销开票操作');
  }
  if (type.startsWith('fxrate.')) {
    if (FX_RATE_COMMAND_TYPES.has(type)) return MIST_FINANCE_SCOPES.voucher;
    throw new MistCommandError('VALIDATION', '未知汇率操作');
  }
  if (type.startsWith('opening.')) {
    if (type === 'opening.receivable.import' || type === 'opening.receivable.void' || type === 'opening.payable.import') return 'invoices:write';
    throw new MistCommandError('VALIDATION', '未知期初操作');
  }
  if (type === 'finance.statement.generate') return 'invoices:write';
  if (type === 'finance.period.close') return 'vouchers:write';
  if (type === 'finance.period.reopen') return 'invoices:approve:writeoff';
  if (type.startsWith('lc.')) return type === 'lc.receipt.link' ? 'invoices:reconcile' : 'customs:write';
  if (type === 'finance.receivable.confirm' || type === 'finance.receivable.reject' || type === 'finance.receivable.due') return MIST_FINANCE_SCOPES.invoice;
  if (
    type === 'finance.importReceipts'
    || type === 'finance.payment.save'
    || type === 'finance.payment.reverse'
    || type === 'finance.account.save'
    || type === 'finance.account.assign'
    || type === 'finance.account.close'
    || type === 'finance.account.reopen'
    || type.startsWith('finance.fx.')
  ) {
    return type === 'finance.fx.lock' ? 'fx:lock' : MIST_FINANCE_SCOPES.voucher;
  }
  if (type === 'finance.advance.apply') return MIST_FINANCE_SCOPES.reconcile;
  if (type === 'finance.receivable.writeoff') {
    const kind = (command.payload as { kind?: unknown } | undefined)?.kind;
    return kind === 'badDebt' || kind === 'correction' ? 'invoices:approve:writeoff' : MIST_FINANCE_SCOPES.reconcile;
  }
  if (type === 'finance.receivable.writeoff.reverse') return 'invoices:approve:writeoff';
  if (
    type === 'finance.reconcile'
    || type === 'finance.acceptSuggestions'
    || type === 'finance.allocation.reverse'
    || type === 'finance.receivable.bankCharge'
    || type === 'finance.receivable.bankCharge.reverse'
  ) {
    return MIST_FINANCE_SCOPES.reconcile;
  }
  if (type.startsWith('finance.')) throw new MistCommandError('VALIDATION', '未知财务操作');
  return undefined;
}

const sum4 = (values: number[]) => Math.round(values.reduce((a, b) => a + Math.round(b * 10000), 0)) / 10000;

/** 样衣借出单的未还余量（与 mistFulfillment.sampleLoanRemaining 同口径）。 */
export function sampleLoanRemaining(root: Pick<MistState, 'fulfillment'>, id: string): number {
  const loan = root.fulfillment.sampleMovements.find(movement => movement.id === id && movement.kind === 'lend');
  return loan ? sum4([loan.quantity, -sum4(root.fulfillment.sampleMovements.filter(movement => movement.kind === 'return' && movement.loanId === id).map(movement => movement.quantity))]) : 0;
}

/** 某次收货中已登记退换（未冲回）的拒收数量（与 mistFulfillment.receiptReturnedQuantity 同口径）。 */
export function receiptReturnedQuantity(receipt: Pick<FulfillmentReceipt, 'returns'>, disposition?: FulfillmentReceiptReturn['disposition']): number {
  return (receipt.returns || []).filter(r => !r.reversed && (!disposition || r.disposition === disposition)).reduce((n, r) => Math.round((n + r.quantity) * 1e6) / 1e6, 0);
}

/** 是否纯内销出运（与 mistDomesticTrade.isDomesticShipment 同口径）。 */
export function isDomesticShipmentPure(
  state: Pick<MistState, 'orders'>,
  shipment?: { tradeScope?: TradeScope; lines?: ReadonlyArray<{ orderId: string }> } | null,
): boolean {
  if (!shipment) return false;
  if (shipment.tradeScope === 'domestic') return true;
  if (shipment.tradeScope === 'export') return false;
  const lines = shipment.lines || [];
  if (!lines.length) return false;
  return lines.every(line => (state.orders.find(o => o.id === line.orderId) as Pick<MistOrder, 'tradeScope'> | undefined)?.tradeScope === 'domestic');
}

/** 某笔到账流水被退税勾稽占用的金额（与 mistExportRebate.rebateReceiptUsedMinor 同口径）。 */
export function rebateReceiptUsedMinor(root: Pick<MistState, 'exportRebate'>, receiptId: string): number {
  return safeSumMinor(
    (root.exportRebate?.claims || []).flatMap(c => c.receipts.filter(r => !r.reversed && r.receiptId === receiptId).map(r => mistMoneyMinor(r.amount))),
    '退税占用金额',
  );
}

/** Supplier deductions for a purchase not yet carried by a pending or confirmed settlement (与 mistQcDisposition.openQcChargebacks 同口径). */
export function openQcChargebacks(root: MistState, purchaseId: string): QcDisposition[] {
  const carried = new Set(
    (root.payables?.settlements || [])
      .filter(s => s.purchaseId === purchaseId && (s.state === 'pending' || s.state === 'confirmed'))
      .flatMap(s => s.disputes.map(d => d.qcDispositionId).filter(Boolean)),
  );
  return (root.fulfillment?.qcTasks || [])
    .flatMap((task: FulfillmentQcTask) => task.dispositions || [])
    .filter(d => d.kind === 'chargeback' && d.purchaseId === purchaseId && !carried.has(d.id));
}

export function pendingEscalation(r: Pick<RiskRecord, 'escalations'>) {
  return (r.escalations || []).find(e => e.decision === 'pending');
}

export const addBusinessDays = (day: string, n: number) => shiftCalendarDay(day.slice(0, 10), n);

export function weekStartOf(day: string): string {
  const n = Math.floor(Date.parse(day.slice(0, 10) + 'T00:00:00Z') / 86400000);
  const dow = (new Date(n * 86400000).getUTCDay() + 6) % 7;
  return shiftCalendarDay(day.slice(0, 10), -dow);
}

export function pendingWeeklyArchive(root: MistState, viewerId: string, today: string): string | null {
  const last = addBusinessDays(weekStartOf(today), -7), end = addBusinessDays(last, 6);
  const inWeek = (at?: string) => { const d = at ? mistBusinessDate(at) : ''; return !!d && d >= last && d <= end; };
  const active = (root.events || []).some(e => inWeek(e.at)) || (root.tasks || []).some(t => t.done && inWeek(t.doneAt));
  const reports = (root as MistState & { teamReports?: Array<{ generatedById: string; weekStart: string }> }).teamReports || [];
  const hasArchived = reports.some(r => r.generatedById === viewerId && r.weekStart === last);
  return viewerId && active && !hasArchived ? last : null;
}

/** 纯前端空工作区壳（供平台公司设置等只消费 settings/events 的页面使用，避免裹挟演示种子与命令引擎）。 */
export function createEmptyMistStateShell(actorName: string): MistState {
  return {
    schemaVersion: 1,
    devs: [],
    versions: [],
    rounds: [],
    drafts: [],
    fabrics: [],
    orders: [],
    orderLines: [],
    productions: [],
    receipts: [],
    invoices: [],
    allocations: [],
    payments: [],
    customers: [],
    contacts: [],
    files: [],
    events: [],
    tasks: [],
    notifications: [],
    calendar: [],
    internalFabricAllocations: [],
    settings: {
      theme: 'system',
      density: 'default',
      reducedMotion: false,
      notifications: { qc: true, shipping: true, suggestions: true, digest: false },
      workspaceName: '成衣一组',
      profileName: actorName,
      profileEmail: '',
      locale: 'zh-CN',
    },
    fulfillment: {
      warehouses: [],
      returnReceipts: [],
      receivedRecords: [],
      productionFacts: [],
      shippingTerms: [],
      samples: [],
      sampleMovements: [],
      qcTasks: [],
      qcReports: [],
      purchases: [],
      receipts: [],
      stock: [],
      stockMovements: [],
      shipments: [],
      packing: [],
      customs: [],
      customsClassifications: [],
      documents: [],
    },
    market: {
      products: [],
      suppliers: [],
      relations: [],
      seasons: [],
      trends: [],
      shows: [],
      campaigns: [],
      leads: [],
      quotations: [],
      lookbooks: [],
    },
    platform: {
      invoiceDrafts: [],
      boms: [],
      pricing: [],
      risks: [],
      employees: [],
      claims: [],
      credits: [],
      creditApplications: [],
      claimGoods: [],
      assistantDrafts: [],
      pricingParams: [],
    },
    email: { accounts: [], messages: [], drafts: [], sends: [] },
    crm: { followUps: [], opportunities: [] },
    orderFunding: { assignments: [] },
    payables: {
      bills: [],
      payments: [],
      allocations: [],
      plans: [],
      requests: [],
      reversals: [],
      settlements: [],
      deductions: [],
      prepaymentMoves: [],
    },
    exportRebate: { rates: [], claims: [] },
  } as unknown as MistState;
}

export const MAX_STOCK_MOVEMENTS = 50000;
export function assertStockMovementCapacity(root: { fulfillment?: { stockMovements?: unknown[] } }, needed = 1): void {
  const count = root.fulfillment?.stockMovements?.length ?? 0;
  if (count + Math.max(0, needed) > MAX_STOCK_MOVEMENTS) {
    throw new MistCommandError('PRECONDITION', `库存流水数量已达上限（${MAX_STOCK_MOVEMENTS} 条），请联系管理员归档后再建`);
  }
}

export const FX_RATE_SCALE = BigInt(1000000);
export function parseFxRateScaled(rate: string): bigint {
  const [w, f = ''] = rate.split('.');
  return BigInt(w) * FX_RATE_SCALE + BigInt(f.padEnd(6, '0'));
}
/** 按 6 位小数的汇率字符串换算本币（分），四舍五入；只用于锁汇合同金额，不用于估算余额。 */
export function mistFxLocalMinor(amountMinor: number, rate: string): number {
  if (!/^\d{1,6}(\.\d{1,6})?$/.test(rate) || !(Number(rate) > 0)) throw new MistCommandError('VALIDATION', '汇率须为正数，最多 6 位小数');
  const out = (BigInt(amountMinor) * parseFxRateScaled(rate) + BigInt(500000)) / FX_RATE_SCALE;
  if (out > BigInt(Number.MAX_SAFE_INTEGER)) throw new MistCommandError('VALIDATION', '金额超出支持范围');
  return Number(out);
}
