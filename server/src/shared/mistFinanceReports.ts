/**
 * fin62 monthly finance summary (read-only). Rows per month and currency, never adding currencies together:
 * - cash in: bank receipts by receipt date; cash out: payment vouchers by date (reversal vouchers are negative and net out);
 * - net: cashIn - cashOut (operating cash flow, excluding internal FX settlement transfers);
 * - fxTransferIn / fxTransferOut: non-reversed FX settlements (present when non-zero for that month/currency);
 * - rebate received: CNY tax refunds linked to rebate claims, by receipt date, reversed links excluded;
 * - FX: posted month-end revaluations (CNY, voided excluded);
 * - expenses: order expense ledger by expense date, voided excluded.
 */
import type { MistState } from './mistWorkspace';
import { MistCommandError, mistMoneyMinor } from './mistWorkspacePure';
import { readRebate } from './mistExportRebate';
import { readFxRevaluations } from './mistFxRates';
import { orderExpenses } from './mistOrderCost';

export type FinanceMonthRow = {
  month: string; currency: string; cashIn: number; cashOut: number; net: number; rebate: number; fx: number; expense: number;
  fxTransferIn?: number; fxTransferOut?: number;
};

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
/** 精确十进制转整数分（支持正负数与 3+ 位小数半入，消除 1.005 / 35.855 / 0.1+0.2 二进制浮点尾差，并校验安全整数范围）。 */
function toMinor(value: number): bigint {
  if (value === 0) return BigInt(0);
  if (!Number.isFinite(value)) throw new MistCommandError('DATA_INVALID', '财务报表金额无效');
  const sign = value < 0 ? -1 : 1;
  const source = String(Math.abs(value));
  if (/^\d{1,12}(\.\d{1,2})?$/.test(source)) {
    const cents = BigInt(mistMoneyMinor(source));
    return cents === BigInt(0) ? BigInt(0) : sign < 0 ? -cents : cents;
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
    if (digits !== '0' && digits.length + shift > 16) {
      throw new MistCommandError('DATA_INVALID', '财务报表金额超出安全整数范围');
    }
    intStr = digits === '0' ? '0' : digits + '0'.repeat(shift);
    fracStr = '';
  } else {
    const cut = digits.length + shift;
    if (cut > 0) {
      if (cut > 16) {
        throw new MistCommandError('DATA_INVALID', '财务报表金额超出安全整数范围');
      }
      intStr = digits.slice(0, cut);
      fracStr = digits.slice(cut);
    } else {
      intStr = '0';
      fracStr = '0'.repeat(-cut) + digits;
    }
  }
  let cents = BigInt(intStr);
  if (fracStr.length > 0 && fracStr[0] >= '5') cents += BigInt(1);
  if (cents > MAX_SAFE_BIG) {
    throw new MistCommandError('DATA_INVALID', '财务报表金额超出安全整数范围');
  }
  return cents === BigInt(0) ? BigInt(0) : sign < 0 ? -cents : cents;
}
const fromMinor = (minor: bigint) => {
  if (minor > MAX_SAFE_BIG || minor < -MAX_SAFE_BIG) {
    throw new MistCommandError('DATA_INVALID', '财务报表汇总金额超出安全整数范围');
  }
  return minor === BigInt(0) ? 0 : Number(minor) / 100;
};

type FinanceMonthMinorRow = {
  month: string;
  currency: string;
  cashInMinor: bigint;
  cashOutMinor: bigint;
  rebateMinor: bigint;
  fxMinor: bigint;
  expenseMinor: bigint;
  fxTransferInMinor: bigint;
  fxTransferOutMinor: bigint;
};

export function monthlyFinanceSummary(root: MistState, from: string, to: string): FinanceMonthRow[] {
  const map = new Map<string, FinanceMonthMinorRow>();
  const add = (
    date: string | undefined,
    currency: string,
    key: 'cashInMinor' | 'cashOutMinor' | 'rebateMinor' | 'fxMinor' | 'expenseMinor' | 'fxTransferInMinor' | 'fxTransferOutMinor',
    amount: number,
  ) => {
    if (!date || amount == null || amount === 0) return;
    if (typeof amount !== 'number' || !Number.isFinite(amount)) {
      throw new MistCommandError('DATA_INVALID', '财务报表金额无效');
    }
    const day = date.slice(0, 10);
    if ((from && day < from) || (to && day > to)) return;
    const minor = toMinor(amount);
    if (minor === BigInt(0)) return;
    const month = day.slice(0, 7), id = month + '|' + currency;
    const row = map.get(id) || {
      month,
      currency,
      cashInMinor: BigInt(0),
      cashOutMinor: BigInt(0),
      rebateMinor: BigInt(0),
      fxMinor: BigInt(0),
      expenseMinor: BigInt(0),
      fxTransferInMinor: BigInt(0),
      fxTransferOutMinor: BigInt(0),
    };
    row[key] += minor;
    map.set(id, row);
  };
  for (const r of root.receipts || []) add(r.date, r.currency, 'cashInMinor', r.amount);
  for (const p of root.payments || []) add(p.date, p.currency, 'cashOutMinor', p.amount);
  for (const f of root.fxRecords || []) {
    if (f.kind !== 'settlement' || f.reversed) continue;
    add(f.date, f.currency, 'fxTransferOutMinor', f.amount);
    add(f.date, f.localCurrency, 'fxTransferInMinor', f.localAmount);
  }
  for (const c of readRebate(root).claims) for (const x of c.receipts || []) if (!x.reversed) add(x.date, 'CNY', 'rebateMinor', x.amount);
  for (const v of readFxRevaluations(root)) if (!v.voided) add(v.monthEnd, 'CNY', 'fxMinor', v.total);
  for (const e of orderExpenses(root)) if (!e.voided) add(e.date, e.currency, 'expenseMinor', e.amount);
  return [...map.values()].map(r => ({
    month: r.month,
    currency: r.currency,
    cashIn: fromMinor(r.cashInMinor),
    cashOut: fromMinor(r.cashOutMinor),
    net: fromMinor(r.cashInMinor - r.cashOutMinor),
    rebate: fromMinor(r.rebateMinor),
    fx: fromMinor(r.fxMinor),
    expense: fromMinor(r.expenseMinor),
    ...(r.fxTransferInMinor !== BigInt(0) ? { fxTransferIn: fromMinor(r.fxTransferInMinor) } : {}),
    ...(r.fxTransferOutMinor !== BigInt(0) ? { fxTransferOut: fromMinor(r.fxTransferOutMinor) } : {}),
  })).sort((a, b) => b.month.localeCompare(a.month) || a.currency.localeCompare(b.currency));
}
