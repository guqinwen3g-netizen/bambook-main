import { addToMap } from './numericMap';
/**
 * 月末汇率（报表暂估用）与报表折算汇率（2026-10-17 按行业通行做法确定首版）。
 *
 * 外贸公司收入为外币、成本与退税为人民币，管理口径的毛利按人民币看。折算汇率分三种口径，报表上始终写明口径并标识暂估：
 * - 实际结汇：订单收入按“核销到本单的到账 → 结汇分配到该到账”逐笔取实际成交汇率，已收未结汇与未收部分按月末汇率暂估（见 fxOrderActual）；
 *   非订单币种（如外币采购）按月末汇率暂估。只有实际发生的结汇才算实际。
 * - 月末暂估：财务每月登记一次各币种月末汇率（通常取中国人民银行月末中间价或开户行月末牌价），依据必填；
 *   报表取不晚于所选月份的最新一期。登错的在作废后重登，不改写原记录。
 * - 报价预计：订单来源报价版本上冻结的报价汇率（见 fxQuoteRateFor）；订单定价试算只作试算。
 * 缺少所选口径的汇率时不猜、不换口径，报表标“缺汇率”。
 */
import { MIST_FINANCE_SCOPES } from './mistFinancePermissions';
import { MistCommandError, isRecognizedMistInvoice, isRecord, mistFxRate, mistMoneyMinor, platformCreditAppliedMinor } from './mistWorkspacePure';
import type { MistContext, MistInvoice, MistState } from './mistWorkspace';
import { mistBusinessDate as platformBusinessDate } from './mistBusinessClock';
import { billRecognizedDate, payablesFxPositions } from './mistPayables';
import { allocationFacts, allocationDate } from './mistAllocationFacts';

export type FxPeriodRate = { id: string; code: string; month: string; currency: string; rate: string; source: string; createdAt: string; actor: string; voided?: { at: string; actor: string; reason: string } };
export type FxRateCommand =
  | { type: 'fxrate.period.save'; payload: { month: string; currency: string; rate: string; source: string } }
  | { type: 'fxrate.period.void'; payload: { id: string; reason: string } }
  | { type: 'fxrate.reval.post'; payload: { month: string; note?: string } }
  | { type: 'fxrate.reval.void'; payload: { id: string; reason: string } };
export const FX_RATE_COMMANDS = ['fxrate.period.save', 'fxrate.period.void', 'fxrate.reval.post', 'fxrate.reval.void'] as const;
/**
 * 期末调汇（汇兑损益，2026-10-18 按《企业会计准则第 19 号——外币折算》与国内中小外贸企业通行做法确定首版）：
 * - 记账汇率：当月外币业务按“月初汇率”（= 上月末登记的月末汇率）折算入账；
 * - 月末调汇：外币货币性项目（外币银行存款、外币应收、待核销到账）按本月末汇率重估，
 *   因上月已调到上月末汇率、当月发生额也按该汇率入账，调汇额 = 月末外币余额 × (本月末汇率 − 上月末汇率)；
 * - 结汇损益（已实现）：当月结汇实际入账人民币 − 卖出外币 × 记账汇率。
 * 余额一律按月末截止：银行按流水日期；应收按开票日期，核销按到账日期计入；作废、待财务确认、已驳回的应收不计。
 * 外币应付（进口面辅料等境外供应商）：票据按发票日期、付款分配按付款日、预付抵扣按结算确认日截止，未分配到票据的供应商付款抵减应付；
 *   合同预付款与已付未收票的先付款属于为取得货物的预付（非货币性项目），不重估。
 * 调汇须按月连续登记（首次除外），作废只能从最近一期倒着作废；登记后冻结明细，作为外部账务的期末调汇凭证依据。
 */
export type FxRevalLineKind = 'bank' | 'receivable' | 'unapplied' | 'payable' | 'supplierUnapplied' | 'settlement';
export const FX_REVAL_KIND_LABEL: Record<FxRevalLineKind, string> = { bank: '外币银行存款', receivable: '外币应收', unapplied: '待核销到账', payable: '外币应付', supplierUnapplied: '未分配供应商付款', settlement: '当月结汇' };
export type FxRevalLine = { kind: FxRevalLineKind; refId: string; ref: string; currency: string; amount: number; bookRate: string; closingRate: string; bookCny: number; closingCny: number; diff: number };
export type FxRevalCurrency = { currency: string; bookRate: string; closingRate: string; unrealized: number; realized: number; total: number };
export type FxRevaluation = { id: string; code: string; month: string; monthEnd: string; lines: FxRevalLine[]; currencies: FxRevalCurrency[]; unrealized: number; realized: number; total: number; note: string; createdAt: string; actor: string; voided?: { at: string; actor: string; reason: string } };
export type FxRevalPreview = { month: string; monthEnd: string; lines: FxRevalLine[]; currencies: FxRevalCurrency[]; unrealized: number; realized: number; total: number; missing: string[]; blockers: string[] };
export type FxBasis = 'actual' | 'period' | 'quote';
export const FX_BASIS_LABEL: Record<FxBasis, string> = { actual: '实际结汇', period: '月末暂估', quote: '报价预计' };

type Root = MistState & { fxPeriodRates?: FxPeriodRate[]; fxRevaluations?: FxRevaluation[] };
function fail(message: string, code = 'VALIDATION'): never { throw new MistCommandError(code, message); }
const text = (value: unknown, label: string, max = 500) => {
  if (typeof value !== 'string' || !value.trim()) fail(label + '未填写');
  if (value.length > max) fail(label + '过长');
  return value.trim();
};

export const fxCommandPermission = (command: FxRateCommand) => (FX_RATE_COMMANDS as readonly string[]).includes(command.type) ? MIST_FINANCE_SCOPES.voucher : fail('未知汇率操作');
export const readFxPeriodRates = (root: Pick<Root, 'fxPeriodRates'>) => root.fxPeriodRates || [];

/** 不晚于 month（YYYY-MM）的最新一期有效月末汇率。 */
export function fxPeriodRateFor(root: Pick<Root, 'fxPeriodRates'>, currency: string, month: string): FxPeriodRate | undefined {
  return readFxPeriodRates(root).filter(r => !r.voided && r.currency === currency && r.month <= month).sort((a, b) => b.month.localeCompare(a.month))[0];
}
/** 实际结汇加权平均：未冲回的结汇（原币 → CNY）；可限定截止日期。 */
export function fxSettledAverage(root: Pick<MistState, 'fxRecords'>, currency: string, upTo = '') {
  const rows = (root.fxRecords || []).filter(r => r.kind === 'settlement' && !r.reversed && r.currency === currency && r.localCurrency === 'CNY' && (!upTo || r.date <= upTo));
  let amount = BigInt(0), local = BigInt(0);
  for (const r of rows) {
    amount += BigInt(mistMoneyMinor(r.amount));
    local += BigInt(mistMoneyMinor(r.localAmount));
  }
  return amount > BigInt(0) ? { rate: Number(local) / Number(amount), count: rows.length, amount: toSafeInt(amount, '结汇金额') / 100 } : undefined;
}
export type FxResolved = { rate: number; label: string; estimated: boolean };
export type FxOrderActual = FxResolved & { cnyMinor: number; settledMinor: number; settledCnyMinor: number; estimatedMinor: number; settledRate?: string; period?: { month: string; rate: string } };
/**
 * 订单收入的实际结汇口径（2026-10-18 定案，§17.6 Q3/Q4）：
 * - 已收且已结汇：本单发票的现金核销 → 对应到账 → 结汇登记时分配到该到账的金额，按各笔结汇的实际成交汇率折算；
 *   同一笔到账部分结汇时，核销到本单的金额按该到账的已结汇比例拆分。
 * - 已收未结汇（外币留存）与未收部分：按所选月份的月末汇率暂估，并标“暂估”；缺月末汇率则不出数。
 * 未分配到到账的结汇不计入任何订单，在报表单列。
 */
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const FX_SCALE = BigInt(1000000);
const FX_HALF = BigInt(500000);

function roundHalfUpDiv(num: bigint, den: bigint): bigint {
  if (den <= BigInt(0)) fail('除数必须大于零');
  if (num >= BigInt(0)) return (num * BigInt(2) + den) / (den * BigInt(2));
  return -((-num * BigInt(2) + den) / (den * BigInt(2)));
}

function toSafeInt(value: bigint, label: string): number {
  if (value > MAX_SAFE_BIG || value < -MAX_SAFE_BIG) fail(`${label}超出安全整数范围`);
  return Number(value);
}

function signedMinorBig(value: number | string, label = '金额'): bigint {
  if (typeof value === 'string') {
    const s = value.trim();
    if (!s) fail(`${label}无效`, 'DATA_INVALID');
    return s.startsWith('-') ? -BigInt(mistMoneyMinor(s.slice(1))) : BigInt(mistMoneyMinor(s));
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${label}无效`, 'DATA_INVALID');
  if (value === 0) return BigInt(0);
  return value < 0 ? -BigInt(mistMoneyMinor(-value)) : BigInt(mistMoneyMinor(value));
}

function formatScaled4(value: bigint): string {
  const abs = value < BigInt(0) ? -value : value;
  const text = abs.toString().padStart(5, '0');
  return `${value < BigInt(0) ? '-' : ''}${text.slice(0, -4)}.${text.slice(-4)}`;
}

export function fxOrderActual(root: Root, order: { id: string; currency: string; amount: number }, month: string, asOf: string): FxOrderActual | undefined {
  const minorBig = (v: number | string) => BigInt(mistMoneyMinor(v));
  const revenue = minorBig(order.amount);
  const receipts = new Map((root.receipts || []).map(r => [r.id, r]));
  const settlements = (root.fxRecords || []).filter(r => r.kind === 'settlement' && !r.reversed && r.currency === order.currency && r.localCurrency === 'CNY' && r.date <= asOf);
  const invoices = new Set((root.invoices || []).filter(i => i.orderId === order.id && i.currency === order.currency && isRecognizedMistInvoice(i)).map(i => i.id));
  const allocReversedOn = new Map<string, string>();
  for (const rev of root.financeReversals || []) {
    if (rev.kind !== 'allocation') continue;
    const targetId = rev.targetId || rev.allocation?.id;
    if (targetId) allocReversedOn.set(targetId, platformBusinessDate(rev.at));
  }
  let settled = BigInt(0), settledCny = BigInt(0);
  for (const a of allocationFacts(root)) {
    const r = receipts.get(a.receiptId); if (!invoices.has(a.invoiceId) || !r || r.date > asOf || r.currency !== order.currency) continue;
    const aDay = allocationDate(a, r.date);
    const revDay = allocReversedOn.get(a.id);
    if (aDay > asOf || (revDay && revDay <= asOf)) continue;
    const am = minorBig(a.amount);
    const total = minorBig(r.amount);
    if (am <= BigInt(0) || total <= BigInt(0)) continue;
    let sf = BigInt(0), scScaled = BigInt(0);
    for (const s of settlements) {
      const sAmount = minorBig(s.amount);
      if (sAmount <= BigInt(0)) continue;
      const sLocal = minorBig(s.localAmount);
      for (const l of s.receipts || []) {
        if (l.receiptId !== r.id) continue;
        const x = minorBig(l.amount);
        if (x <= BigInt(0)) continue;
        sf += x;
        scScaled += roundHalfUpDiv(x * sLocal * FX_SCALE, sAmount);
      }
    }
    if (sf <= BigInt(0)) continue;
    const part = sf >= total ? am : roundHalfUpDiv(am * sf, total);
    settled += part;
    settledCny += roundHalfUpDiv(part * scScaled, sf * FX_SCALE);
  }
  let effectiveSettled = settled, effectiveSettledCny = settledCny;
  if (effectiveSettled > revenue) {
    effectiveSettledCny = revenue > BigInt(0) ? roundHalfUpDiv(revenue * settledCny, settled) : BigInt(0);
    effectiveSettled = revenue;
  }
  const est = revenue > effectiveSettled ? revenue - effectiveSettled : BigInt(0);
  const period = est > BigInt(0) ? fxPeriodRateFor(root, order.currency, month) : undefined;
  if (est > BigInt(0) && !period) return undefined;
  if (period) {
    const rateNum = Number(period.rate);
    if (!/^\d{1,6}(\.\d{1,6})?$/.test(period.rate) || !Number.isFinite(rateNum) || rateNum <= 0) return undefined;
  }
  const estMinor = toSafeInt(est, '未结汇金额');
  const estCny = period ? BigInt(fxCnyMinor(estMinor, period.rate)) : BigInt(0);
  const cny = effectiveSettledCny + estCny;
  const cnyMinor = toSafeInt(cny, '折算人民币金额');
  const settledMinor = toSafeInt(effectiveSettled, '已结汇金额');
  const settledCnyMinor = toSafeInt(effectiveSettledCny, '已结汇人民币金额');
  const revenueMinor = toSafeInt(revenue, '订单金额');
  const settledRate = effectiveSettled > BigInt(0) ? formatScaled4(roundHalfUpDiv(effectiveSettledCny * BigInt(10000), effectiveSettled)) : undefined;
  const money = (n: number) => (n / 100).toFixed(2);
  const label = [settledMinor ? `结汇 ${money(settledMinor)} @${settledRate}` : '', estMinor ? `暂估 ${money(estMinor)} @${period!.rate}（${period!.month} 月末）` : ''].filter(Boolean).join('；') || '无收入';
  return { rate: revenueMinor ? cnyMinor / revenueMinor : 0, label, estimated: estMinor > 0, cnyMinor, settledMinor, settledCnyMinor, estimatedMinor: estMinor, ...(settledRate ? { settledRate } : {}), ...(period ? { period: { month: period.month, rate: period.rate } } : {}) };
}
/** 未分配到到账的结汇余额（原币，按币种）：结汇卖出金额 − 已分配到账金额。 */
export function fxUnallocatedSettlements(root: Pick<MistState, 'fxRecords'>, asOf: string) {
  const map = new Map<string, { currency: string; count: number; amount: bigint }>();
  for (const s of root.fxRecords || []) {
    if (s.kind !== 'settlement' || s.reversed || s.localCurrency !== 'CNY' || s.date > asOf) continue;
    let left = BigInt(mistMoneyMinor(s.amount));
    for (const l of s.receipts || []) left -= BigInt(mistMoneyMinor(l.amount));
    if (left <= BigInt(0)) continue;
    const row = map.get(s.currency) ?? { currency: s.currency, count: 0, amount: BigInt(0) };
    row.count++;
    row.amount += left;
    map.set(s.currency, row);
  }
  return [...map.values()].map(r => ({ ...r, amount: toSafeInt(r.amount, '未分配结汇金额') / 100 })).sort((a, b) => a.currency.localeCompare(b.currency));
}
/** 按口径取折算到人民币的汇率；人民币恒为 1。 */
export function fxRateFor(root: Root, currency: string, basis: FxBasis, opts: { month: string; asOf: string; orderId?: string }): FxResolved | undefined {
  if (currency === 'CNY') return { rate: 1, label: '人民币', estimated: false };
  // 实际口径下，订单收入另按 fxOrderActual 逐笔取结汇汇率；其他外币金额（外币采购、费用）没有对应结汇，按月末汇率暂估。
  if (basis === 'actual') {
    const p = fxPeriodRateFor(root, currency, opts.month);
    if (!p) return undefined;
    const n = Number(p.rate);
    if (!Number.isFinite(n) || n <= 0) return undefined;
    return { rate: n, label: `${p.month} 月末 ${p.rate}（暂估）`, estimated: true };
  }
  if (basis === 'period') {
    const p = fxPeriodRateFor(root, currency, opts.month);
    if (!p) return undefined;
    const n = Number(p.rate);
    if (!Number.isFinite(n) || n <= 0) return undefined;
    return { rate: n, label: `${p.month} 月末 ${p.rate}`, estimated: true };
  }
  return opts.orderId ? fxQuoteRateFor(root, opts.orderId, currency) : undefined;
}
/**
 * 报价预计汇率（§17.6 Q2 定案 A）：取订单来源报价版本上冻结的报价汇率。订单条目来自多个报价版本时按条目金额加权；
 * 只认与订单同币种、填了报价汇率的报价；订单定价试算（PlatformPricing）只作试算，不作为报价汇率。
 */
export function fxQuoteRateFor(root: Root, orderId: string, currency: string): FxResolved | undefined {
  const quotes = root.market?.quotations || [], lines = (root.orderLines || []).filter(l => l.orderId === orderId) as Array<{ sourceQuotationId?: string; amountExact?: string; qty: number; price: number }>;
  const weights = new Map<string, number>();
  for (const l of lines) {
    if (!l.sourceQuotationId) continue;
    const w = Math.abs(Number(l.amountExact ?? l.qty * l.price));
    if (!Number.isFinite(w)) return undefined;
    addToMap(weights, l.sourceQuotationId, w);
  }
  if (!weights.size) for (const q of quotes) if (q.convertedOrderId === orderId) weights.set(q.id, 1);
  const used = [...weights.entries()].map(([id, w]) => {
    const q = quotes.find(item => item.id === id);
    const rawRate = q?.fxRate;
    const qRate = rawRate !== undefined && rawRate !== null && String(rawRate).trim() !== '' ? Number(rawRate) : Number.NaN;
    return { q, w, qRate };
  }).filter(x => x.q && x.q.currency === currency && Number.isFinite(x.qRate) && x.qRate > 0);
  if (!used.length || used.length < weights.size) return undefined;
  const total = used.reduce((n, x) => n + x.w, 0);
  if (!Number.isFinite(total)) return undefined;
  const rate = total > 0 ? used.reduce((n, x) => n + x.qRate * x.w, 0) / total : used[0].qRate;
  if (!Number.isFinite(rate) || rate <= 0) return undefined;
  return { rate, label: used.length === 1 ? `报价 ${used[0].q!.code} 汇率 ${used[0].q!.fxRate}` : `${used.length} 个报价版本加权 ${rate.toFixed(4)}`, estimated: true };
}

/** 市场参考（平台每天抓取，只读）：中行现汇买入价（结汇价）与中行折算价（对照），1 单位外币兑人民币。 */
export type FxMarketReference = { currency: string; settlementBuy: number; centralReference?: number | null; publishedAt: string };
/**
 * 偏离阈值 2%：登记的月末汇率与市场参考（中行现汇买入价）相差超过此幅度即提示。
 * 依据：现汇买入价与中间价 / 折算价的正常点差在 1% 以内；超过 2% 说明两侧不在同一口径
 * （录入错误、另一家银行报价，或含点差的内部记账汇率）。只提示，不改写登记值——月末汇率是财务的记账依据。
 */
export const FX_DEVIATION_THRESHOLD = 0.02;
export type FxDeviation = { currency: string; month: string; registered: string; registeredSource: string; reference: number; publishedAt: string; deviation: number; exceeded: boolean };
/**
 * 登记的月末汇率与市场参考逐币种比对。市场参考按报价发布月份取“不晚于该月的最新一期”登记汇率，
 * 与报表取数规则一致；缺登记或缺市场参考时不比对、不猜。市场参考不参与任何记账。
 */
export function fxRateDeviations(root: Pick<Root, 'fxPeriodRates'>, market: readonly FxMarketReference[] | null | undefined): FxDeviation[] {
  const out: FxDeviation[] = [];
  for (const q of market || []) {
    const month = (q.publishedAt || '').slice(0, 7), reference = Number(q.settlementBuy);
    if (!/^\d{4}-\d{2}$/.test(month) || !(reference > 0)) continue;
    const registered = fxPeriodRateFor(root, q.currency, month), rate = Number(registered?.rate);
    if (!registered || !(rate > 0)) continue;
    const deviation = (rate - reference) / reference;
    out.push({ currency: q.currency, month, registered: registered.rate, registeredSource: registered.source, reference, publishedAt: q.publishedAt, deviation, exceeded: Math.abs(deviation) > FX_DEVIATION_THRESHOLD });
  }
  return out;
}

export const readFxRevaluations = (root: Pick<Root, 'fxRevaluations'>) => root.fxRevaluations || [];
const STRICT_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const MIN_FINANCE_YEAR = 1970;
function assertValidMonth(month: string): string {
  if (typeof month !== 'string' || !STRICT_MONTH_RE.test(month)) fail('月份格式无效，应为 YYYY-MM');
  const year = Number(month.slice(0, 4));
  if (year < MIN_FINANCE_YEAR) fail(`月份年份不能早于 ${MIN_FINANCE_YEAR} 年`);
  return month;
}
const monthEndOf = (month: string) => { assertValidMonth(month); const [y, m] = month.split('-').map(Number); return month + '-' + String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0'); };
export const fxPrevMonth = (month: string) => { assertValidMonth(month); const [y, m] = month.split('-').map(Number); return m === 1 ? `${String(y - 1).padStart(4, '0')}-12` : `${String(y).padStart(4, '0')}-${String(m - 1).padStart(2, '0')}`; };
const nextMonth = (month: string) => { assertValidMonth(month); const [y, m] = month.split('-').map(Number); return m === 12 ? `${String(y + 1).padStart(4, '0')}-01` : `${String(y).padStart(4, '0')}-${String(m + 1).padStart(2, '0')}`; };
/** 外币（分）× 汇率字符串 → 人民币（分），按绝对值四舍五入，保留符号。 */
export function fxCnyMinor(amountMinor: number, rate: string): number {
  if (!Number.isSafeInteger(amountMinor)) fail('折算金额（分）须为安全整数');
  if (typeof rate !== 'string' || !/^\d{1,6}(\.\d{1,6})?$/.test(rate)) {
    fail('汇率格式无效，须为正数且最多 6 位小数');
  }
  const [w, f = ''] = rate.split('.');
  const scaled = BigInt(w) * FX_SCALE + BigInt(f.padEnd(6, '0'));
  if (scaled <= BigInt(0)) fail('汇率必须大于零');
  const abs = BigInt(Math.abs(amountMinor));
  const outBig = (abs * scaled + FX_HALF) / FX_SCALE;
  if (outBig > MAX_SAFE_BIG) fail('汇率折算结果超出安全整数范围');
  const out = Number(outBig);
  return amountMinor < 0 && out > 0 ? -out : out;
}
function isoOrBusinessDay(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed)) return platformBusinessDate(new Date(parsed));
  return trimmed.slice(0, 10);
}
/** 应收的开票日期（业务日，YYYY-MM-DD）：票据自带开票日，否则取来源 CI 的签发时间（统一按北京时间换算，防 00:00–07:59 UTC 跨日跨月漂移）；缺失时返回空串。 */
export function mistInvoiceDate(root: MistState, invoice: Pick<MistInvoice, 'issuedAt' | 'sourceDocumentId'>): string {
  if (invoice.issuedAt) return isoOrBusinessDay(invoice.issuedAt);
  const doc = invoice.sourceDocumentId ? (root as any).fulfillment?.documents?.find((d: { id: string }) => d.id === invoice.sourceDocumentId) : undefined;
  return isoOrBusinessDay(doc?.issuedAt);
}
type FxRawPosition = Omit<FxRevalLine, 'bookRate' | 'closingRate' | 'bookCny' | 'closingCny' | 'diff'> & {
  fromCurrency?: string;
  fromMinor?: number;
  toCurrency?: string;
  toMinor?: number;
  dealRate?: string;
};
function fxRawPositions(root: Root, month: string): { monthEnd: string; raw: FxRawPosition[] } {
  const monthEnd = monthEndOf(month), monthStart = month + '-01';
  const cur = (c: string) => (c || '').toUpperCase();
  const raw: FxRawPosition[] = [];
  const receipts = root.receipts || [], receiptDate = new Map(receipts.map(r => [r.id, r.date]));
  const settlements = (root.fxRecords || []).filter(r => r.kind === 'settlement' && !r.reversed);
  for (const a of root.bankAccounts || []) {
    if (cur(a.currency) === 'CNY' || a.openingDate > monthEnd) continue;
    const inRange = (d: string) => d >= a.openingDate && d <= monthEnd;
    let bal = signedMinorBig(a.openingBalance, '账户期初余额');
    for (const r of receipts) if (r.accountId === a.id && inRange(r.date)) bal += signedMinorBig(r.amount, '到账金额');
    for (const x of root.payments || []) if (x.accountId === a.id && inRange(x.date)) bal -= signedMinorBig(x.amount, '付款金额');
    for (const r of settlements) {
      if (r.toAccountId === a.id && inRange(r.date)) bal += signedMinorBig(r.localAmount, '兑换入账金额');
      if (r.fromAccountId === a.id && inRange(r.date)) bal -= signedMinorBig(r.amount, '兑换转出金额');
    }
    if (bal !== BigInt(0)) raw.push({ kind: 'bank', refId: a.id, ref: `${a.code} · ${a.name}`, currency: cur(a.currency), amount: toSafeInt(bal, '外币银行余额') / 100 });
  }
  const invoiceIssued = new Map<string, boolean>();
  const allocReversedOn = new Map<string, string>();
  for (const rev of root.financeReversals || []) {
    if (rev.kind !== 'allocation') continue;
    const targetId = rev.targetId || rev.allocation?.id;
    if (targetId) allocReversedOn.set(targetId, platformBusinessDate(rev.at));
  }
  const effectiveAllocations = allocationFacts(root).filter(a => {
    const aDay = allocationDate(a, receiptDate.get(a.receiptId) || '');
    if (aDay > monthEnd) return false;
    const revDay = allocReversedOn.get(a.id);
    return !revDay || revDay > monthEnd;
  });
  for (const inv of root.invoices || []) {
    const invDate = mistInvoiceDate(root, inv);
    const issued = isRecognizedMistInvoice(inv) && !!invDate && invDate <= monthEnd; invoiceIssued.set(inv.id, issued);
    if (!issued || cur(inv.currency) === 'CNY') continue;
    const paid = effectiveAllocations.filter(x => x.invoiceId === inv.id).reduce((n, x) => n + signedMinorBig(x.amount, '核销金额'), BigInt(0));
    // Bank charges and write-offs (尾差 / 坏账 / 红冲) and their reversals take effect on their Beijing business date, not today's state.
    const effective = (x: { at: string; reversed?: { at: string } }) => platformBusinessDate(x.at) <= monthEnd && (!x.reversed || platformBusinessDate(x.reversed.at) > monthEnd);
    const reduced = [...(inv.bankCharges || []), ...(inv.writeoffs || [])].filter(effective).reduce((n, x) => n + signedMinorBig(x.amount, '扣费或核销金额'), BigInt(0));
    const openBig = signedMinorBig(inv.amount, '应收金额') - paid - BigInt(platformCreditAppliedMinor(root as any, inv.id, monthEnd)) - reduced;
    const open = openBig > BigInt(0) ? openBig : BigInt(0);
    if (open > BigInt(0)) raw.push({ kind: 'receivable', refId: inv.id, ref: `${inv.code} · ${inv.customer}`, currency: cur(inv.currency), amount: toSafeInt(open, '外币应收余额') / 100 });
  }
  // 与凭证导出（mistVoucherExport）和月结锁（mistPeriodClose）保持同一真源：退税与工厂补偿重分类归属原银行水单日期（且仅过滤 !row.reversed），防跨月勾稽/冲回外币补偿产生幽灵 2203 汇兑损益并绕过已过账调汇锁。
  const rebateUsedAsOf = (receiptId: string) => (root.exportRebate?.claims || []).flatMap(c => c.receipts || [])
    .filter(row => row.receiptId === receiptId && !row.reversed)
    .reduce((n, row) => n + signedMinorBig(row.amount, '退税勾稽金额'), BigInt(0));
  const recoveryUsedAsOf = (receiptId: string) => (root.platform?.claims || []).flatMap(c => c.coordination?.recoveries || []).flatMap(rec => rec.settlements || [])
    .filter(row => row.kind === 'receipt' && row.receiptId === receiptId && !row.reversed)
    .reduce((n, row) => n + signedMinorBig(row.amount, '追偿占用金额'), BigInt(0));
  for (const r of receipts) {
    if (cur(r.currency) === 'CNY' || r.date > monthEnd) continue;
    const applied = effectiveAllocations.filter(x => x.receiptId === r.id && invoiceIssued.get(x.invoiceId)).reduce((n, x) => n + signedMinorBig(x.receiptAmount ?? x.amount, '核销原币金额'), BigInt(0));
    const left = signedMinorBig(r.amount, '到账金额') - applied - rebateUsedAsOf(r.id) - recoveryUsedAsOf(r.id);
    if (left > BigInt(0)) raw.push({ kind: 'unapplied', refId: r.id, ref: `${r.code} · ${r.payer}`, currency: cur(r.currency), amount: -toSafeInt(left, '待核销到账金额') / 100 });
  }
  // 外币应付为负债（负数），未分配到票据的供应商付款抵减应付（正数）；汇率上升时应付折人民币增加，形成汇兑损失。
  for (const l of payablesFxPositions(root as any, monthEnd)) if (l.currency !== 'CNY') raw.push(l);
  // 全部异币种兑换（结汇 FX→CNY、购汇 CNY→FX、外币互换 FX1→FX2）均产生已实现汇兑损益，按 inBookCny - outBookCny 与会计凭证 6603.02 严格同源守恒。
  for (const r of settlements) {
    const fromCur = cur(r.currency), toCur = cur(r.localCurrency);
    if (!fromCur || !toCur || fromCur === toCur || r.date < monthStart || r.date > monthEnd) continue;
    const isPurchase = fromCur === 'CNY' && toCur !== 'CNY';
    const isCrossFx = fromCur !== 'CNY' && toCur !== 'CNY';
    raw.push({
      kind: 'settlement',
      refId: r.id,
      ref: isPurchase || isCrossFx ? `${r.code} · ${r.date} · ${fromCur}→${toCur}` : `${r.code} · ${r.date}`,
      currency: isPurchase ? toCur : fromCur,
      amount: isPurchase ? r.localAmount : r.amount,
      fromCurrency: fromCur,
      fromMinor: toSafeInt(signedMinorBig(r.amount, '兑换转出金额'), '兑换转出金额'),
      toCurrency: toCur,
      toMinor: toSafeInt(signedMinorBig(r.localAmount, '兑换入账金额'), '兑换入账金额'),
      dealRate: isPurchase ? mistFxRate(r.localAmount, r.amount) : r.rate,
    });
  }
  return { monthEnd, raw };
}
/** 任何业务命令不得绕过未作废的期末调汇直接改写该月外币余额/结汇事实；如需调整必须先作废对应期末调汇。 */
export function assertOpenFxRevaluationsUntouched(before: Root, after: Root): void {
  const liveBefore = readFxRevaluations(before).filter(r => !r.voided);
  if (!liveBefore.length) return;
  const liveAfterIds = new Set(readFxRevaluations(after).filter(r => !r.voided).map(r => r.id));
  for (const rv of liveBefore) {
    if (!liveAfterIds.has(rv.id)) continue;
    const prevRaw = JSON.stringify(fxRawPositions(before, rv.month).raw);
    const nextRaw = JSON.stringify(fxRawPositions(after, rv.month).raw);
    if (prevRaw !== nextRaw) {
      fail(`${rv.month} 已有未作废期末调汇 ${rv.code}，请先作废对应期末调汇后再调整该月外币业务`, 'PRECONDITION');
    }
  }
}
/** 截至月末的外币货币性项目与当月结汇/购汇/换汇，按“月初汇率记账、月末调汇”计算汇兑损益（不改动任何数据）。 */
export function fxRevaluationPreview(root: Root, month: string, today: string): FxRevalPreview {
  assertValidMonth(month);
  const { monthEnd, raw } = fxRawPositions(root, month);
  const prev = fxPrevMonth(month), blockers: string[] = [], missing: string[] = [];
  const currencySet = new Set<string>();
  for (const l of raw) {
    if (l.currency && l.currency !== 'CNY') currencySet.add(l.currency);
    if (l.fromCurrency && l.fromCurrency !== 'CNY') currencySet.add(l.fromCurrency);
    if (l.toCurrency && l.toCurrency !== 'CNY') currencySet.add(l.toCurrency);
  }
  const currencies = [...currencySet].sort();
  const rates = new Map<string, { book?: FxPeriodRate; closing?: FxPeriodRate }>();
  for (const c of currencies) {
    const book = readFxPeriodRates(root).find(r => !r.voided && r.currency === c && r.month === prev), closing = readFxPeriodRates(root).find(r => !r.voided && r.currency === c && r.month === month);
    if (!book) missing.push(`${prev} ${c} 月末汇率（本月记账汇率）`);
    if (!closing && raw.some(l => l.currency === c && l.kind !== 'settlement')) missing.push(`${month} ${c} 月末汇率`);
    rates.set(c, { book, closing });
  }
  const bookRateFor = (c: string): string | undefined => c === 'CNY' ? '1' : rates.get(c)?.book?.rate;
  const lines: FxRevalLine[] = [];
  for (const l of raw) {
    if (l.kind === 'settlement') {
      const fromCur = l.fromCurrency || l.currency, toCur = l.toCurrency || 'CNY';
      const fromRate = bookRateFor(fromCur), toRate = bookRateFor(toCur);
      if (!fromRate || !toRate) continue;
      // 人民币价值守恒：入账人民币账面值 − 转出人民币账面值（CNY 汇率恒为 1，外币按当月期初记账汇率）。
      const outBookCny = fromCur === 'CNY' ? l.fromMinor! : fxCnyMinor(l.fromMinor!, fromRate);
      const inBookCny = toCur === 'CNY' ? l.toMinor! : fxCnyMinor(l.toMinor!, toRate);
      const bookRate = fromCur === 'CNY' ? toRate : toCur === 'CNY' ? fromRate : `${fromRate} / ${toRate}`;
      lines.push({ kind: l.kind, refId: l.refId, ref: l.ref, currency: l.currency, amount: l.amount, bookRate, closingRate: l.dealRate!, bookCny: outBookCny / 100, closingCny: inBookCny / 100, diff: toSafeInt(BigInt(inBookCny) - BigInt(outBookCny), '已实现汇兑损益') / 100 });
      continue;
    }
    const r = rates.get(l.currency)!; if (!r.book || !r.closing) continue;
    const am = toSafeInt(signedMinorBig(l.amount, '调汇项目金额'), '调汇项目金额'), bookCny = fxCnyMinor(am, r.book.rate);
    const closingCny = fxCnyMinor(am, r.closing.rate);
    lines.push({ kind: l.kind, refId: l.refId, ref: l.ref, currency: l.currency, amount: l.amount, bookRate: r.book.rate, closingRate: r.closing.rate, bookCny: bookCny / 100, closingCny: closingCny / 100, diff: toSafeInt(BigInt(closingCny) - BigInt(bookCny), '未实现汇兑损益') / 100 });
  }
  const sumMinor = (xs: FxRevalLine[]) => xs.reduce((n, l) => n + signedMinorBig(l.diff, '汇兑损益'), BigInt(0));
  const byCur: FxRevalCurrency[] = currencies.filter(c => rates.get(c)?.book).map(c => {
    const ls = lines.filter(l => l.currency === c);
    const unrealizedMinor = sumMinor(ls.filter(l => l.kind !== 'settlement'));
    const realizedMinor = sumMinor(ls.filter(l => l.kind === 'settlement'));
    return {
      currency: c,
      bookRate: rates.get(c)!.book!.rate,
      closingRate: rates.get(c)!.closing?.rate || '',
      unrealized: toSafeInt(unrealizedMinor, '未实现汇兑损益') / 100,
      realized: toSafeInt(realizedMinor, '已实现汇兑损益') / 100,
      total: toSafeInt(unrealizedMinor + realizedMinor, '汇兑损益合计') / 100,
    };
  });
  if (month > today.slice(0, 7) || (month === today.slice(0, 7) && today.slice(0, 10) < monthEnd)) blockers.push(`${month} 尚未到月末，月末调汇须在月末最后一天或之后登记`);
  const live = readFxRevaluations(root).filter(r => !r.voided).sort((a, b) => b.month.localeCompare(a.month));
  if (live.some(r => r.month === month)) blockers.push(`${month} 已登记期末调汇；如需重算请先作废原记录`);
  else if (live[0] && live[0].month > month) blockers.push(`已登记 ${live[0].month} 期末调汇，不能回头登记更早月份；请先倒序作废后续月份`);
  else if (live[0] && nextMonth(live[0].month) !== month) {
    // 无外币余额与结汇的空月无需调汇，不阻断后续有外币业务月份的连续登记；仅检查首月及有外币活动/冲回的候选月份，避免极端跨年持锁线性扫描。
    const firstGap = nextMonth(live[0].month);
    const candidateMonths = new Set<string>([firstGap]);
    const pushMonth = (raw?: string) => {
      if (!raw || raw.length < 7) return;
      const m = raw.slice(0, 7);
      if (STRICT_MONTH_RE.test(m) && m >= firstGap && m < month) candidateMonths.add(m);
    };
    const pushIso = (raw?: string) => { const d = isoOrBusinessDay(raw); if (d) pushMonth(d); };
    const receiptDateMap = new Map((root.receipts || []).map(r => [r.id, r.date]));
    for (const a of root.bankAccounts || []) pushMonth(a.openingDate);
    for (const r of root.receipts || []) pushMonth(r.date);
    for (const a of allocationFacts(root)) pushMonth(allocationDate(a, receiptDateMap.get(a.receiptId) || ''));
    for (const x of root.payments || []) pushMonth(x.date);
    for (const r of root.fxRecords || []) pushMonth(r.date);
    for (const inv of root.invoices || []) {
      pushMonth(mistInvoiceDate(root, inv));
      for (const bc of inv.bankCharges || []) { pushIso(bc.at); if (bc.reversed) pushIso(bc.reversed.at); }
      for (const wo of inv.writeoffs || []) { pushIso(wo.at); if (wo.reversed) pushIso(wo.reversed.at); }
    }
    for (const rev of root.financeReversals || []) pushIso(rev.at);
    for (const ca of root.platform?.creditApplications || []) pushIso(ca.at);
    for (const cl of root.exportRebate?.claims || []) {
      for (const rc of cl.receipts || []) { pushMonth(rc.date); pushIso(rc.at); if (rc.reversed) pushIso(rc.reversed.at); }
    }
    for (const cl of root.platform?.claims || []) {
      for (const rec of cl.coordination?.recoveries || []) {
        for (const st of rec.settlements || []) { pushMonth(st.date); pushIso(st.at); if (st.reversed) pushIso(st.reversed.at); }
      }
    }
    for (const b of root.payables?.bills || []) {
      pushMonth(b.invoiceDate);
      pushMonth(billRecognizedDate(b));
      pushIso(b.registeredAt);
      for (const l of b.lines || []) pushIso((l as { linkedAt?: string }).linkedAt);
      if (b.voided) pushIso(b.voided.at);
    }
    for (const st of root.payables?.settlements || []) { if (st.confirmation?.at) pushIso(st.confirmation.at); }
    for (const pa of root.payables?.allocations || []) pushIso((pa as { at?: string }).at);
    for (const p of root.payables?.payments || []) pushMonth(p.date);
    for (const d of root.payables?.deductions || []) { pushIso(d.at); if (d.reversed) pushIso(d.reversed.at); }
    for (const rev of root.payables?.reversals || []) pushIso(rev.at);
    let missingMonth = '';
    for (const cursor of [...candidateMonths].sort()) {
      if (fxRawPositions(root, cursor).raw.length > 0) { missingMonth = cursor; break; }
    }
    if (missingMonth) blockers.push(`期末调汇须按月连续登记：上一期为 ${live[0].month}，本次应登记 ${missingMonth}`);
  }
  if (missing.length) blockers.push('缺少汇率：' + missing.join('、'));
  if (!raw.length) blockers.push(`${month} 没有外币余额或结汇，无需调汇`);
  const unrealizedMinor = sumMinor(lines.filter(l => l.kind !== 'settlement'));
  const realizedMinor = sumMinor(lines.filter(l => l.kind === 'settlement'));
  return {
    month,
    monthEnd,
    lines,
    currencies: byCur,
    unrealized: toSafeInt(unrealizedMinor, '未实现汇兑损益') / 100,
    realized: toSafeInt(realizedMinor, '已实现汇兑损益') / 100,
    total: toSafeInt(unrealizedMinor + realizedMinor, '汇兑损益合计') / 100,
    missing,
    blockers,
  };
}

export function applyFxRateCommand(root: Root, command: FxRateCommand, c: MistContext): { id: string } {
  if (!command || typeof command.type !== 'string' || !isRecord(command.payload)) fail('操作格式无效');
  if (!c.actorId?.trim()) fail('需要真实账号', 'FORBIDDEN');
  const existingRates = Array.isArray(root.fxPeriodRates) ? root.fxPeriodRates : [];
  const p = command.payload as Record<string, unknown>;
  if (command.type === 'fxrate.period.save') {
    const month = assertValidMonth(text(p.month, '月份', 7));
    if (month > platformBusinessDate(c.now).slice(0, 7)) fail('不能登记未来月份的月末汇率');
    const currency = text(p.currency, '币种', 3).toUpperCase(); if (!/^[A-Z]{3}$/.test(currency)) fail('币种无效'); if (currency === 'CNY') fail('人民币不需要登记汇率');
    const rate = text(p.rate, '汇率', 20); if (!/^\d{1,6}(\.\d{1,6})?$/.test(rate) || !(Number(rate) > 0)) fail('汇率须为正数，最多 6 位小数（1 单位外币兑人民币）');
    const source = text(p.source, '汇率依据');
    if (existingRates.some(r => !r.voided && r.month === month && r.currency === currency)) fail(`${month} ${currency} 已登记月末汇率；如有误请先作废原记录`, 'CONFLICT');
    if (existingRates.length >= 5000) fail('月末汇率记录已达上限（最多 5000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
    const head = 'FXM-' + platformBusinessDate(c.now).slice(0, 4) + '-'; let n = existingRates.filter(r => r.code.startsWith(head)).length + 1; while (existingRates.some(r => r.code === head + String(n).padStart(4, '0'))) n++;
    const id = c.id();
    (root.fxPeriodRates ||= []).push({ id, code: head + String(n).padStart(4, '0'), month, currency, rate, source, createdAt: c.now, actor: c.actorName });
    root.events.unshift({ id: c.id(), entityType: 'finance', entityId: id, actor: c.actorName, at: c.now, text: `登记 ${month} ${currency} 月末汇率 ${rate}（${source}）`, fileIds: [] });
    return { id };
  }
  if (command.type === 'fxrate.period.void') {
    const r = existingRates.find(x => x.id === p.id) || fail('月末汇率记录不存在', 'NOT_FOUND');
    if (r.voided) fail('该记录已作废', 'PRECONDITION');
    const usedBy = readFxRevaluations(root).find(rv =>
      !rv.voided
      && (rv.month === r.month || fxPrevMonth(rv.month) === r.month)
      && (rv.currencies.some(cur => cur.currency === r.currency) || rv.lines.some(line => line.currency === r.currency)),
    );
    if (usedBy) fail(`${r.month} ${r.currency} 月末汇率已被期末调汇 ${usedBy.code}（${usedBy.month}）使用，请先作废该期末调汇再作废汇率`, 'PRECONDITION');
    r.voided = { at: c.now, actor: c.actorName, reason: text(p.reason, '作废原因') };
    root.events.unshift({ id: c.id(), entityType: 'finance', entityId: r.id, actor: c.actorName, at: c.now, text: `作废 ${r.month} ${r.currency} 月末汇率 ${r.rate}`, fileIds: [] });
    return { id: r.id };
  }
  if (command.type === 'fxrate.reval.post') {
    const month = assertValidMonth(text(p.month, '月份', 7));
    const note = typeof p.note === 'string' ? p.note.trim().slice(0, 500) : '';
    const today = platformBusinessDate(c.now), view = fxRevaluationPreview(root, month, today);
    if (view.blockers.length) fail(view.blockers[0], view.blockers[0].includes('已登记') ? 'CONFLICT' : 'PRECONDITION');
    const existingRevals = readFxRevaluations(root), head = 'FXR-' + month.slice(0, 4) + '-';
    if (existingRevals.length >= 2000) fail('期末调汇记录已达上限（最多 2000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
    let n = existingRevals.filter(r => r.code.startsWith(head)).length + 1; while (existingRevals.some(r => r.code === head + String(n).padStart(4, '0'))) n++;
    const id = c.id();
    (root.fxRevaluations ||= []).push({ id, code: head + String(n).padStart(4, '0'), month, monthEnd: view.monthEnd, lines: view.lines, currencies: view.currencies, unrealized: view.unrealized, realized: view.realized, total: view.total, note, createdAt: c.now, actor: c.actorName });
    const sign = (v: number) => (v >= 0 ? '收益 ' : '损失 ') + Math.abs(v).toFixed(2);
    root.events.unshift({ id: c.id(), entityType: 'finance', entityId: id, actor: c.actorName, at: c.now, text: `登记 ${month} 期末调汇：未实现${sign(view.unrealized)}、结汇${sign(view.realized)}（人民币）`, fileIds: [] });
    return { id };
  }
  if (command.type === 'fxrate.reval.void') {
    const all = readFxRevaluations(root), r = all.find(x => x.id === p.id) || fail('期末调汇记录不存在', 'NOT_FOUND');
    if (r.voided) fail('该记录已作废', 'PRECONDITION');
    const later = all.find(x => !x.voided && x.month > r.month); if (later) fail(`请先作废后续月份 ${later.month} 的期末调汇`, 'PRECONDITION');
    r.voided = { at: c.now, actor: c.actorName, reason: text(p.reason, '作废原因') };
    root.events.unshift({ id: c.id(), entityType: 'finance', entityId: r.id, actor: c.actorName, at: c.now, text: `作废 ${r.month} 期末调汇 ${r.code}`, fileIds: [] });
    return { id: r.id };
  }
  return fail('未知汇率操作');
}
