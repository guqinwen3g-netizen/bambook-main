/**
 * 零依赖跨币种收款核销定点数学（浏览器与 Node 共用）。
 * 与服务端 `mistWorkspace.ts` 中 `finance.reconcile` 逐位等价：
 * - 汇率最多 6 位小数，放大 10^6 倍用 BigInt 精确表示；
 * - 到账侧占用（分）：invoiceMinor ÷ rate 按 BigInt 定点四舍五入（half-up）；
 * - 反算最大可核销发票金额（分）：floor(receiptMinor × rate)，保证 toReceiptMinor(max, rate) <= receiptMinor 恒成立。
 */

export const FX_RATE_SCALE = BigInt(1000000);
export const FX_RATE_PATTERN = /^\d{1,6}(\.\d{1,6})?$/;
const MONEY_MINOR_PATTERN = /^\d{1,12}(\.\d{1,2})?$/;

/** 将合法金额文本或数字精确解析为非负整数分，避免 IEEE-754 乘法误差；非法输入返回 null。 */
export function parseMoneyMinor(value: string | number): number | null {
  const source = typeof value === 'number'
    ? (Number.isFinite(value) ? String(value) : '')
    : (typeof value === 'string' ? value.trim() : '');
  if (!MONEY_MINOR_PATTERN.test(source)) return null;
  const [whole, fraction = ''] = source.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

/** 校验核销汇率字符串：正数且最多 6 位整数、6 位小数（与服务端 finance.reconcile 校验一致）。 */
export function isValidFxRate(rate: string): boolean {
  if (typeof rate !== 'string') return false;
  const trimmed = rate.trim();
  if (!FX_RATE_PATTERN.test(trimmed)) return false;
  const [w, f = ''] = trimmed.split('.');
  return BigInt(w) * FX_RATE_SCALE + BigInt(f.padEnd(6, '0')) > BigInt(0);
}

/** 将最多 6 位小数的正汇率字符串转为放大 10^6 倍的 BigInt（与 mistWorkspace.ts:parseFxRateScaled 逐位等价）。 */
export function parseFxRateScaled(rate: string): bigint {
  if (typeof rate !== 'string') throw new RangeError('汇率格式无效');
  const trimmed = rate.trim();
  if (!FX_RATE_PATTERN.test(trimmed)) throw new RangeError('汇率须为正数，最多六位小数');
  const [w, f = ''] = trimmed.split('.');
  const scaled = BigInt(w) * FX_RATE_SCALE + BigInt(f.padEnd(6, '0'));
  if (scaled <= BigInt(0)) throw new RangeError('汇率必须大于零');
  return scaled;
}

/**
 * 发票金额（分）按核销汇率（1 到账币种 = rate 发票币种）换算为到账侧核销金额（分），
 * 严格 BigInt 定点四舍五入（half-up），与服务端 mistWorkspace.ts 逐位等价。
 */
export function toReceiptMinor(invoiceMinor: number, rate: string): number {
  if (!Number.isSafeInteger(invoiceMinor) || invoiceMinor < 0) {
    throw new RangeError('发票金额（分）须为非负安全整数');
  }
  const rateScaled = parseFxRateScaled(rate);
  const out = (BigInt(invoiceMinor) * FX_RATE_SCALE * BigInt(2) + rateScaled) / (rateScaled * BigInt(2));
  if (out > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('金额超出支持范围');
  return Number(out);
}

/**
 * 由到账侧可用余额（分）反算按核销汇率可填满的最大发票金额（分），
 * 与服务端 mistWorkspace.ts `toInvoiceBig` 逐位等价：floor(receiptMinor * rateScaled / 10^6)，
 * 数学保证对任意 receiptMinor >= 0 均有 toReceiptMinor(result, rate) <= receiptMinor（绝不超 1 分钱）。
 */
export function maxInvoiceMinorForReceipt(receiptMinor: number, rate: string): number {
  if (!Number.isSafeInteger(receiptMinor) || receiptMinor < 0) {
    throw new RangeError('到账余额（分）须为非负安全整数');
  }
  const rateScaled = parseFxRateScaled(rate);
  const out = (BigInt(receiptMinor) * rateScaled) / FX_RATE_SCALE;
  if (out > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('金额超出支持范围');
  return Number(out);
}
