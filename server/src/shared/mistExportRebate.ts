/**
 * 出口退税（外贸企业“免退税”口径，2026-10-17 按行业通行做法确定首版；用户已确认实施）。
 *
 * - 退税率版本：财务按 HS 编码登记退税率与生效日（依据财政部/税务总局公告或出口退税率文库）；同一编码可有多个版本，
 *   按报关单出口日期（本系统取出运实际离港日，上海时区）适用“生效日不晚于出口日期的最新版本”；编码按最长前缀匹配。
 *   版本不改写，登错的版本在未被申报使用前作废并写原因。
 * - 申报（配单）：海关已放行且出运已离港的报关单，由财务勾选本票订单对应的供应商增值税专用发票（人民币、税额大于零、未作废、
 *   未被其他有效申报占用）。按计税金额与文库退税率测算，并以对应进项税额封顶；单税率专票等同于征退税率孰低。首版一张发票整票配一张报关单。
 * - 按商品项计算（2026-10-18）：报关单已生成商品项时，专票每行经“采购合同 → 订单条目 → 商品项”取该项 HS 的退税率逐项计算，
 *   票内计税金额按行金额比例拆分；不在本报关单商品项中的行不计退税；未生成商品项时按表头 HS。
 * - 审核：登记税务机关审核通过（核准）金额；与应退税额不同须写原因（如审核调减）。
 * - 到账：退税款先按银行水单导入到账流水，再在申报上勾稽到账（人民币，可分次）；勾稽占用该笔流水余额，冲回则释放。
 *   到账合计达到核准额（未核准时为应退税额）自动结清；少收时可写原因结清差额。
 * - 撤回：未到账的申报可撤回（写原因），发票与报关单释放，可重新申报。
 * 不代替电子税务局申报，只登记已发生的事实与金额勾稽。
 */
import { isCalendarDay, mistBusinessDate as platformBusinessDate, nextSerialCode, nextYearCode, parseStrictBusinessInstant } from './mistBusinessClock';
import { MIST_FINANCE_SCOPES } from './mistFinancePermissions';
import type { FulfillmentCustoms, FulfillmentShipment } from './mistFulfillment';
import { billHeld, type SupplierBill } from './mistPayables';
import { MistCommandError, isRecord, mistAllocationReceiptMinor, mistMoneyMinor, safeSumMinor, isDomesticShipmentPure as isDomesticShipment } from './mistWorkspacePure';
import type { MistContext, MistState } from './mistWorkspace';
import { claimRecoveryReceiptUsedMinor } from './mistClaimRecoveryReceipts';
import { lcReceiptLinkedTo } from './mistLetterOfCredit';
import { orderFundingNonCustomerReceiptLimit } from './mistOrderFunding';

export type RebateRate = { id: string; code: string; hsCode: string; rate: string; effectiveFrom: string; basis: string; createdAt: string; actor: string; voided?: { at: string; actor: string; reason: string } };
/** 按商品项计算时，专票每一行（对应一份采购合同）落到的报关商品项与适用退税率。 */
export type RebateLinePart = { purchaseId: string; purchaseCode: string; itemNo: number; hsCode: string; rateId: string; rate: string; taxable: number; rebate: number; inputTaxShare?:number; taxLimited?:boolean };
/** 拆批申报时记录本票申报对每张专票实际占用的计税额与进项税上限，供后续报关单精确扣减剩余额度。 */
export type RebateBillAllocation = {
  billId: string;
  billCode: string;
  invoiceNo: string;
  taxable: number;
  inputTaxCap: number;
  rebate: number;
  splitRatio?: number;
  allocatedQuantity?: number;
  totalQuantity?: number;
  returnedQuantity?: number;
};
export type RebateClaimLine = { billId: string; billCode: string; invoiceNo: string; supplier: string; invoiceDate: string; taxable: number; rebate: number;
  /** 按商品项计算的明细；excluded 为票内不在本报关单商品项中的计税金额（不计退税）。 */
  parts?: RebateLinePart[]; excluded?: number; inputTaxCap?:number; taxLimited?:boolean;
  /** 专票拆配元数据（单票整票时可省略或 splitRatio=1）。 */
  isSplit?: boolean; splitRatio?: number; allocatedQuantity?: number; totalQuantity?: number; returnedQuantity?: number; billTotalTaxable?: number };
export type RebateClaimReceipt = { id: string; receiptId: string; receiptCode: string; amount: number; date: string; at: string; actor: string; reversed?: { at: string; actor: string; reason: string } };
export type RebateClaim = {
  id: string; code: string; customsId: string; customsCode: string; declarationNo: string; shipmentId: string; shipmentCode: string; orderIds: string[];
  hsCode: string; exportDate: string; rateId: string; rate: string; lines: RebateClaimLine[]; taxable: number; expected: number;
  /** 本票申报对每张专票实际占用的计税额与进项税上限（用于分批出运跨票总额守恒校验）。 */
  billAllocations?: RebateBillAllocation[];
  /** 按报关商品项逐项适用退税率（报关单已生成商品项时）；rateIds 为用到的全部退税率版本。 */
  byItems?: boolean; rateIds?: string[];
  filedAt: string; batchRef: string; fileIds: string[]; note: string; state: 'filed' | 'approved' | 'received' | 'withdrawn';
  approved?: { date: string; amount: number; ref: string; reason: string; at: string; actor: string; actorId?: string };
  receipts: RebateClaimReceipt[]; settled?: { at: string; actor: string; reason: string };
  withdrawn?: { at: string; actor: string; reason: string }; createdAt: string; actor: string; actorId?: string;
  /** 仅读投影：当前账号没有 sensitive:tax_base，计税金额与应退税额已隐藏。 */
  taxMasked?: boolean;
};
export type ExportRebateState = { rates: RebateRate[]; claims: RebateClaim[] };
export type ExportRebateCommand =
  | { type: 'rebate.rate.save'; payload: { hsCode: string; rate: string; effectiveFrom: string; basis: string } }
  | { type: 'rebate.rate.void'; payload: { id: string; reason: string } }
  | { type: 'rebate.claim.file'; payload: { customsId: string; billIds: string[]; filedAt: string; batchRef: string; fileIds?: string[]; note?: string } }
  | { type: 'rebate.claim.approve'; payload: { id: string; date: string; amount: number; ref: string; reason?: string } }
  | { type: 'rebate.claim.receive'; payload: { id: string; receiptId: string; amount: number; settle?: boolean; reason?: string } }
  | { type: 'rebate.claim.reverseReceipt'; payload: { id: string; entryId: string; reason: string } }
  | { type: 'rebate.claim.withdraw'; payload: { id: string; reason: string } };
export const REBATE_COMMANDS = ['rebate.rate.save', 'rebate.rate.void', 'rebate.claim.file', 'rebate.claim.approve', 'rebate.claim.receive', 'rebate.claim.reverseReceipt', 'rebate.claim.withdraw'] as const;
export const REBATE_STATE_LABEL: Record<RebateClaim['state'], string> = { filed: '已申报 · 待审核', approved: '已核准 · 待到账', received: '已到账结清', withdrawn: '已撤回' };

type Root = MistState & { exportRebate?: ExportRebateState };
function fail(message: string, code = 'VALIDATION'): never { throw new MistCommandError(code, message); }
const text = (value: unknown, label: string, required = true, max = 2000) => {
  if (value === undefined || value === null || value === '') { if (required) fail(label + '未填写'); return ''; }
  if (typeof value !== 'string' || value.length > max) fail(label + '格式无效');
  const v = value.trim(); if (required && !v) fail(label + '未填写'); return v;
};
const day = (value: unknown, label: string) => { const v = text(value, label); if (!isCalendarDay(v)) fail(label + '格式无效'); return v; };
const minor = (value: unknown, label: string) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(label + '必须是数字');
  let m = 0; try { m = mistMoneyMinor(value); } catch { fail(label + '最多两位小数'); }
  if (m <= 0) fail(label + '必须大于零');
  return m;
};
const major = (m: number) => m / 100;
const digits = (hs: string) => hs.replace(/\D/g, '');
const ZERO = BigInt(0), ONE = BigInt(1), TWO = BigInt(2), BPS_DENOM = BigInt(10000);
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const safeBigIntToNumber = (value: bigint, label = '金额'): number => {
  if (value > MAX_SAFE_BIGINT || value < -MAX_SAFE_BIGINT) fail(`${label}超出安全计算范围`, 'DATA_INVALID');
  return Number(value);
};
const safeIntBigInt = (value: number, label = '金额'): bigint => {
  if (!Number.isSafeInteger(value)) fail(`${label}无效或超出安全范围`, 'DATA_INVALID');
  return BigInt(value);
};
/** BigInt 定点 half-up 舍入：避免浮点乘除精度丢失与舍入漂移。 */
const divRoundHalfUp = (num: bigint, denom: bigint): bigint => {
  if (denom <= ZERO) fail('分摊分母必须大于零', 'DATA_INVALID');
  if (num === ZERO) return ZERO;
  const absNum = num < ZERO ? -num : num;
  const rounded = (absNum * TWO + denom) / (denom * TWO);
  return num < ZERO ? -rounded : rounded;
};
const gcdBigInt = (a: bigint, b: bigint): bigint => {
  let x = a < ZERO ? -a : a, y = b < ZERO ? -b : b;
  while (y !== ZERO) { const t = x % y; x = y; y = t; }
  return x || ONE;
};
const addRat = (a: [bigint, bigint], num: bigint, den: bigint): [bigint, bigint] => {
  if (num === ZERO || den === ZERO) return a;
  const sNum = den < ZERO ? -num : num;
  const sDen = den < ZERO ? -den : den;
  const n = a[0] * sDen + sNum * a[1];
  const d = a[1] * sDen;
  const g = gcdBigInt(n, d);
  return [n / g, d / g];
};
/** 严格解析日历日：接受合法 YYYY-MM-DD，或含明确时区偏移（Z / ±HH:MM）的严格业务时间戳（按上海业务日解析，避免受宿主 TZ 影响）。 */
const normalizeCalendarDay = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (isCalendarDay(trimmed)) return trimmed;
  if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(trimmed)) return '';
  const stamp = parseStrictBusinessInstant(trimmed);
  return stamp !== null ? platformBusinessDate(new Date(stamp)) : '';
};
const QTY_SCALE_DIGITS = 6;
const QTY_SCALE = BigInt(1000000);
const parseDecimalScaled = (raw: string, scaleDigits: number, label: string): bigint => {
  const v = typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d+(?:\.\d+)?$/.test(v)) fail(`${label}格式无效`, 'DATA_INVALID');
  const [intPart, fracPart = ''] = v.split('.');
  const scale = BigInt(10) ** BigInt(scaleDigits);
  const padded = fracPart.slice(0, scaleDigits).padEnd(scaleDigits, '0');
  let result = BigInt(intPart) * scale + BigInt(padded);
  if (fracPart.length > scaleDigits && fracPart[scaleDigits] >= '5') {
    result += ONE;
  }
  return result;
};
const numberToScaledBigInt = (v: number, scaleDigits: number, label: string): bigint => {
  if (!Number.isFinite(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER) {
    fail(`${label}无效或超出安全范围`, 'DATA_INVALID');
  }
  if (v === 0) return ZERO;
  const neg = v < 0;
  const absStr = Math.abs(v).toString();
  let digitsStr = '';
  let exp = 0;
  const expMatch = /^(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(absStr);
  if (expMatch) {
    const [, intPart, fracPart = '', expPart] = expMatch;
    digitsStr = intPart + fracPart;
    exp = Number(expPart) - fracPart.length;
  } else {
    const parts = absStr.split('.');
    digitsStr = parts[0] + (parts[1] || '');
    exp = -(parts[1] ? parts[1].length : 0);
  }
  digitsStr = digitsStr.replace(/^0+/, '') || '0';
  if (digitsStr === '0') return ZERO;
  const shift = exp + scaleDigits;
  if (shift < 0 && -shift > digitsStr.length) return ZERO;
  if (shift > 40) fail(`${label}超出安全计算范围`, 'DATA_INVALID');
  let scaled: bigint;
  if (shift >= 0) {
    scaled = BigInt(digitsStr) * (BigInt(10) ** BigInt(shift));
  } else {
    scaled = divRoundHalfUp(BigInt(digitsStr), BigInt(10) ** BigInt(-shift));
  }
  return neg ? -scaled : scaled;
};
const microsToQty = (micros: bigint, label = '数量'): number => {
  const abs = micros < ZERO ? -micros : micros;
  const whole = abs / QTY_SCALE;
  if (whole > MAX_SAFE_BIGINT) fail(`${label}超出安全计算范围`, 'DATA_INVALID');
  const frac = abs % QTY_SCALE;
  const str = frac === ZERO
    ? whole.toString()
    : `${whole}.${frac.toString().padStart(QTY_SCALE_DIGITS, '0').replace(/0+$/, '')}`;
  const num = Number(micros < ZERO ? '-' + str : str);
  if (!Number.isFinite(num)) fail(`${label}超出安全计算范围`, 'DATA_INVALID');
  return num;
};
const qtyToMicros = (v: number, label = '数量'): bigint => numberToScaledBigInt(v, QTY_SCALE_DIGITS, label);
/** 退税率以字符串保存（如 "13"、"9"、"10.5"），按字符串定点转万分比 BigInt 整数并以 half-up 计算，避免浮点误差。 */
export const rebateRateBasisPoints = (rate: string) => safeBigIntToNumber(parseDecimalScaled(rate, 2, '退税率'), '退税率');
export const rebateFor = (taxableMinor: number, rate: string) => {
  const bps = parseDecimalScaled(rate, 2, '退税率');
  const base = safeIntBigInt(Math.round(taxableMinor), '计税金额');
  return safeBigIntToNumber(divRoundHalfUp(base * bps, BPS_DENOM), '退税额');
};

export const createExportRebateState = (): ExportRebateState => ({ rates: [], claims: [] });
export const readRebate = (root: Pick<Root, 'exportRebate'>): ExportRebateState => ({ rates: root.exportRebate?.rates || [], claims: root.exportRebate?.claims || [] });
const ledger = (root: Root): ExportRebateState => { root.exportRebate ||= createExportRebateState(); root.exportRebate.rates ||= []; root.exportRebate.claims ||= []; return root.exportRebate; };

/** 退税权限（2026-11 改码）：读 tax:read，登记退税率 / 申报 / 撤回 tax:write，税务核准 tax:approve；到账勾稽是收款核销。 */
export const REBATE_SCOPES = { read: 'tax:read', write: 'tax:write', approve: 'tax:approve' } as const;
/**
 * 申报、核准、到账勾稽的输入与结果直接含应退 / 核准 / 到账金额（预演事件、提议说明、错误提示都会带出），
 * 另须持有计税依据查看权（sensitive:tax_base），防止不持码账号预演取数或用错误提示二分逼近金额。
 */
export const REBATE_TAX_BASE_SCOPE = 'sensitive:tax_base';
// reverseReceipt 入参仅含 {id, entryId, reason} 不含金额，按既有脱敏契约保留预演/提议/审计脱敏（见 agentMcp.test.ts），不强制拦 sensitive:tax_base。
export const REBATE_TAX_BASE_COMMANDS: readonly string[] = ['rebate.claim.file', 'rebate.claim.approve', 'rebate.claim.receive'];
export const exportRebateExtraPermissions = (command: { type: string }): string[] => REBATE_TAX_BASE_COMMANDS.includes(command.type) ? [REBATE_TAX_BASE_SCOPE] : [];
export function exportRebateCommandPermission(command: ExportRebateCommand): string {
  if (command.type === 'rebate.claim.receive' || command.type === 'rebate.claim.reverseReceipt') return MIST_FINANCE_SCOPES.reconcile;
  if (command.type === 'rebate.claim.approve') return REBATE_SCOPES.approve;
  if ((REBATE_COMMANDS as readonly string[]).includes(command.type)) return REBATE_SCOPES.write;
  return fail('未知退税操作');
}

/** 报关单出口日期：本系统以出运实际离港日（上海时区）为准；未离港返回空。 */
export function rebateExportDate(root: Pick<MistState, 'fulfillment'>, customs: FulfillmentCustoms) {
  const s = root.fulfillment?.shipments.find(row => row.id === customs.shipmentId);
  return s?.state === 'departed' && s.departedAt ? platformBusinessDate(s.departedAt) : '';
}
/** 适用退税率：编码最长前缀匹配，同一编码取生效日不晚于出口日期的最新版本；作废版本不参与。 */
export function rebateRateFor(root: Pick<Root, 'exportRebate'>, hsCode: string, date: string): RebateRate | undefined {
  const code = digits(hsCode), dayStr = normalizeCalendarDay(date);
  if (!code || !dayStr) return undefined;
  return readRebate(root).rates.filter(r => {
    if (r.voided || !code.startsWith(digits(r.hsCode))) return false;
    const eff = normalizeCalendarDay(r.effectiveFrom);
    return !!eff && eff <= dayStr;
  }).sort((a, b) => {
    const lenDiff = digits(b.hsCode).length - digits(a.hsCode).length;
    if (lenDiff !== 0) return lenDiff;
    const effA = normalizeCalendarDay(a.effectiveFrom), effB = normalizeCalendarDay(b.effectiveFrom);
    if (effA !== effB) return effA < effB ? 1 : -1;
    return a.createdAt === b.createdAt ? 0 : a.createdAt < b.createdAt ? 1 : -1;
  })[0];
}
/** 报关单是否全部适用 0% 退税率（未登记退税率不视为 0%，仍需提醒财务核对）。 */
export function isZeroRebateCustoms(root: Pick<Root, 'exportRebate'>, customs: Pick<FulfillmentCustoms, 'hsCode' | 'items'>, exportDate: string): boolean {
  if (!exportDate) return false;
  const items = customs.items || [];
  if (!items.length) {
    const rate = rebateRateFor(root, customs.hsCode, exportDate);
    return !!rate && rebateRateBasisPoints(rate.rate) <= 0;
  }
  return items.every(item => {
    const rate = rebateRateFor(root, item.hsCode || customs.hsCode, exportDate);
    return !!rate && rebateRateBasisPoints(rate.rate) <= 0;
  });
}
export const liveRebateClaims = (root: Pick<Root, 'exportRebate'>) => readRebate(root).claims.filter(c => c.state !== 'withdrawn');
export const rebateClaimForCustoms = (root: Pick<Root, 'exportRebate'>, customsId: string) => liveRebateClaims(root).find(c => c.customsId === customsId);
/** 报关改单/退关前核查该报关单或同票出运单关联的有效出口退税申报单（排除已撤回）；已申报/核准/收款须阻断，草稿允许并触发财务复核待办。 */
export function customsAmendRebateImpact(
  root: Pick<Root, 'exportRebate'>,
  customsId: string,
  shipmentId?: string,
): { blocking: RebateClaim[]; drafts: RebateClaim[] } {
  const blocking: RebateClaim[] = [];
  const drafts: RebateClaim[] = [];
  for (const claim of readRebate(root).claims) {
    if (claim.customsId !== customsId && (!shipmentId || claim.shipmentId !== shipmentId)) continue;
    const status = (claim as { state?: string; status?: string }).state ?? (claim as { status?: string }).status;
    if (status === 'withdrawn') continue;
    if (status === 'draft') drafts.push(claim);
    else blocking.push(claim);
  }
  return { blocking, drafts };
}
export const rebateBillTaxableMinor = (bill: Pick<SupplierBill, 'amount' | 'taxAmount' | 'opening'>) => Math.max(0, mistMoneyMinor(bill.opening?.originalAmount ?? bill.amount) - mistMoneyMinor(bill.taxAmount));
const shipmentOrderIds = (root: Pick<MistState, 'fulfillment'>, shipmentId: string) => [...new Set((root.fulfillment?.shipments.find(s => s.id === shipmentId)?.lines || []).map(l => l.orderId))];

/** 统计某张专票已被其他有效退税申报占用的计税额与进项税上限（单位：分；已撤回申报自动释放不计入）。 */
export function rebateBillClaimedUsage(root: Pick<Root, 'exportRebate'>, billId: string, excludeCustomsId?: string): {
  taxableMinor: number;
  inputTaxCapMinor: number;
  claims: RebateClaim[];
} {
  let taxableMinor = 0;
  let inputTaxCapMinor = 0;
  const claims: RebateClaim[] = [];
  for (const claim of liveRebateClaims(root)) {
    if (excludeCustomsId && claim.customsId === excludeCustomsId) continue;
    const alloc = claim.billAllocations?.find(a => a.billId === billId);
    if (alloc) {
      taxableMinor += mistMoneyMinor(alloc.taxable);
      inputTaxCapMinor += mistMoneyMinor(alloc.inputTaxCap);
      claims.push(claim);
      continue;
    }
    const line = claim.lines.find(l => l.billId === billId);
    if (line) {
      taxableMinor += mistMoneyMinor(line.taxable);
      inputTaxCapMinor += line.inputTaxCap !== undefined ? mistMoneyMinor(line.inputTaxCap) : mistMoneyMinor(line.rebate);
      claims.push(claim);
    }
  }
  return { taxableMinor, inputTaxCapMinor, claims };
}

/** 某张专票扣除其他有效申报后的剩余可用退税额度（单位：分）。 */
export function rebateBillRemainingMinor(root: Pick<Root, 'exportRebate'>, bill: Pick<SupplierBill, 'id' | 'amount' | 'taxAmount'>, excludeCustomsId?: string) {
  const billTotalTaxable = rebateBillTaxableMinor(bill);
  const billTotalInputTax = mistMoneyMinor(bill.taxAmount);
  const used = rebateBillClaimedUsage(root, bill.id, excludeCustomsId);
  return {
    billTotalTaxable,
    billTotalInputTax,
    alreadyClaimedTaxable: used.taxableMinor,
    alreadyClaimedInputTax: used.inputTaxCapMinor,
    remainingTaxable: Math.max(0, billTotalTaxable - used.taxableMinor),
    remainingInputTax: Math.max(0, billTotalInputTax - used.inputTaxCapMinor),
    claimedBy: used.claims,
  };
}

/** 可配单的进项发票：本票订单的采购合同对应、人民币、税额大于零（增值税专用发票）、未作废、已完成结算关联入账（非暂挂）、且仍有剩余可申报额度；纯内销发运不参与出口退税。 */
export function rebateCandidateBills(root: Root, customs: FulfillmentCustoms): SupplierBill[] {
  const shipment = root.fulfillment?.shipments.find(s => s.id === customs.shipmentId);
  if (shipment && isDomesticShipment(root, shipment)) return [];
  const orders = new Set(shipmentOrderIds(root, customs.shipmentId)), purchases = root.fulfillment?.purchases || [];
  const currentClaim = rebateClaimForCustoms(root, customs.id);
  const usedInCurrent = new Set((currentClaim?.lines || []).map(l => l.billId));
  return (root.payables?.bills || []).filter(b => {
    if (b.state !== 'open' || billHeld(b) || b.invoiceType !== 'vat-special' || !b.fileIds.some(id => root.files.some(file => file.id === id)) || b.currency !== 'CNY' || mistMoneyMinor(b.taxAmount) <= 0) return false;
    if (usedInCurrent.has(b.id)) return false;
    if (!b.lines.some(l => orders.has(purchases.find(p => p.id === l.purchaseId)?.orderId || ''))) return false;
    const rem = rebateBillRemainingMinor(root, b, customs.id);
    return rem.remainingTaxable > 0 && rem.remainingInputTax > 0;
  });
}

/** 最大余数法分配（分，BigInt 定点运算），合计严格等于 total。 */
export function splitByWeight(total: number, weights: number[]) {
  if (!weights.length) return [];
  const totalBig = safeIntBigInt(total, '分摊金额');
  if (totalBig < ZERO) fail('分摊金额不能为负', 'DATA_INVALID');
  const scaled = weights.map(w => {
    if (!Number.isFinite(w) || w <= 0) return ZERO;
    return numberToScaledBigInt(w, QTY_SCALE_DIGITS, '分摊权重');
  });
  const sum = scaled.reduce((n, w) => n + w, ZERO);
  if (sum <= ZERO) return weights.map(() => 0);
  const quotients = scaled.map(w => (totalBig * w) / sum);
  const remainders = scaled.map(w => (totalBig * w) % sum);
  let rest = totalBig - quotients.reduce((n, v) => n + v, ZERO);
  const order = remainders
    .map((r, i) => ({ i, r }))
    .sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of order) {
    if (rest <= ZERO) break;
    quotients[i] += ONE;
    rest -= ONE;
  }
  return quotients.map(v => safeBigIntToNumber(v, '分摊金额'));
}

const splitQtyMicrosByWeight = (totalMicros: bigint, weightsMicros: bigint[]): bigint[] => {
  if (!weightsMicros.length) return [];
  const sum = weightsMicros.reduce((n, w) => n + w, ZERO);
  if (sum <= ZERO || totalMicros <= ZERO) return weightsMicros.map(() => ZERO);
  const cappedTotal = totalMicros > sum ? sum : totalMicros;
  const quotients = weightsMicros.map(w => (cappedTotal * w) / sum);
  const remainders = weightsMicros.map(w => (cappedTotal * w) % sum);
  let rest = cappedTotal - quotients.reduce((n, v) => n + v, ZERO);
  const order = remainders
    .map((r, i) => ({ i, r }))
    .sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of order) {
    if (rest <= ZERO) break;
    if (quotients[i] >= weightsMicros[i]) continue;
    quotients[i] += ONE;
    rest -= ONE;
  }
  return quotients;
};

const requireNonNegativeFinite = (v: unknown, label: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
    fail(`${label}缺失或无效`, 'DATA_INVALID');
  }
  return v;
};
const sumQty = (nums: number[]) => microsToQty(nums.reduce((n, v) => n + qtyToMicros(requireNonNegativeFinite(v, '数量')), ZERO));
const subQty = (a: number, b: number) => {
  const ma = qtyToMicros(requireNonNegativeFinite(a, '数量'));
  const mb = qtyToMicros(requireNonNegativeFinite(b, '扣减数量'));
  return ma > mb ? microsToQty(ma - mb) : 0;
};
const shipmentLineQty = (shipment: FulfillmentShipment | undefined, lineId: string, branchIds?: ReadonlySet<string>) =>
  shipment ? sumQty(shipment.lines.filter(sl => sl.lineId === lineId && (!branchIds || (!!sl.productionId && branchIds.has(sl.productionId)))).map(sl => sl.quantity)) : 0;

/**
 * 统计指定出运单（及可选订单条目）上未取消的售后实物退货数量（ReturnRefund / Replace 等永久实物退回，不含返修交还 Repair）。
 * 只要售后实物退货处置已执行落单（platform.claimGoods 且所属案件/处置未撤销或退回），即自退税出口数量基数净扣减，确保 0 超报。
 */
export function shipmentPhysicalReturnQty(
  root: Pick<Root, 'platform'>,
  shipmentId: string,
  lineId?: string,
): { returned: number; unattributed: boolean } {
  const goodsList = root.platform?.claimGoods || [];
  const claims = root.platform?.claims || [];
  let returned = 0;
  let unattributed = false;
  for (const goods of goodsList) {
    if (goods.source?.shipmentId !== shipmentId) continue;
    const claim = claims.find(c => c.id === goods.claimId);
    if (claim?.state === 'Cancelled') continue;
    const disp = claim?.dispositions.find(d => d.id === goods.dispositionId);
    if (disp && (disp.state === 'Cancelled' || disp.state === 'rejected')) continue;
    const isExportReturn = disp
      ? disp.kind === 'ReturnRefund' || disp.kind === 'Replace'
      : goods.destination !== 'Repair';
    if (!isExportReturn) continue;
    const hasValidQty = typeof goods.quantity === 'number' && Number.isFinite(goods.quantity) && goods.quantity > 0;
    const hasValidReceivedQty = typeof goods.receivedQuantity === 'number' && Number.isFinite(goods.receivedQuantity) && goods.receivedQuantity > 0;
    if (!hasValidQty && !hasValidReceivedQty) {
      unattributed = true;
      continue;
    }
    const qty = Math.max(hasValidQty ? goods.quantity! : 0, hasValidReceivedQty ? goods.receivedQuantity! : 0);
    const goodsLineId = typeof goods.source?.lineId === 'string' ? goods.source.lineId.trim() : '';
    if (!goodsLineId) {
      unattributed = true;
      if (lineId === undefined) returned = sumQty([returned, qty]);
      continue;
    }
    if (lineId === undefined || goodsLineId === lineId) {
      returned = sumQty([returned, qty]);
    }
  }
  return { returned, unattributed };
}

/** 某出运单指定条目的净出口数量（扣除未取消的售后实物退货数量）。 */
export function netShipmentLineQty(
  root: Pick<Root, 'platform'>,
  shipment: FulfillmentShipment | undefined,
  lineId: string,
  branchIds?: ReadonlySet<string>,
): number {
  if (!shipment) return 0;
  const gross = shipmentLineQty(shipment, lineId, branchIds);
  if (!(gross > 0)) return 0;
  const ret = shipmentPhysicalReturnQty(root, shipment.id, lineId).returned;
  if (!(ret > 0)) return gross;
  if (!branchIds) return subQty(gross, ret);
  const allLines = shipment.lines.filter(sl => sl.lineId === lineId);
  const totalGross = sumQty(allLines.map(sl => sl.quantity));
  if (!(totalGross > 0) || gross >= totalGross) return subQty(gross, ret);
  // 多分支同票合批出运：按各分支出运数量权重（BigInt 最大余数法）分摊退货数量，避免整票退货在各采购分支重复扣减。
  const bucketMap = new Map<string, bigint>();
  for (const sl of allLines) {
    const key = sl.productionId || '';
    const qtyMicros = qtyToMicros(requireNonNegativeFinite(sl.quantity, '数量'));
    bucketMap.set(key, (bucketMap.get(key) || ZERO) + qtyMicros);
  }
  const keys = [...bucketMap.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const weights = keys.map(k => bucketMap.get(k)!);
  const retAlloc = splitQtyMicrosByWeight(qtyToMicros(ret), weights);
  let branchNetMicros = ZERO;
  keys.forEach((k, i) => {
    if (k && branchIds.has(k)) {
      const diff = weights[i] - retAlloc[i];
      if (diff > ZERO) branchNetMicros += diff;
    }
  });
  return branchNetMicros > ZERO ? microsToQty(branchNetMicros) : 0;
}

/**
 * 计算某张专票各采购行在本报关单中应分摊的计税额、进项税上限与拆配元数据（单位：分）。
 * - 单票整票（无其他非取消出运包含该专票任意采购条目、无售后实物退货扣减，且无其他有效申报占用该专票）：按 100% 整票保留，与历史口径逐分一致；
 * - 分批出运或发生售后实物退货（同一采购条目在多票非取消出运中分批出运、存在未取消售后实物退货，或该专票已被其他有效申报部分占用）：
 *   按各出运净出口数量（原出运数量 − 售后实物退货数量）占 `max(采购总量, 全部非取消出运原总量)` 的比例用最大余数法（splitByWeight）精确分摊，
 *   退货部分保留在分母中不可退税，确保多批合计无 1 分误差且绝不超报退税。
 */
function allocateBillLinesForShipment(root: Root, customs: FulfillmentCustoms, bill: SupplierBill) {
  const purchases = root.fulfillment?.purchases || [];
  const productions = root.productions || [];
  const activeShipments = (root.fulfillment?.shipments || []).filter(s => s.state !== 'cancelled');
  const currentShipment = activeShipments.find(s => s.id === customs.shipmentId);
  const remaining = rebateBillRemainingMinor(root, bill, customs.id);
  const lineWeights = bill.lines.map(l => mistMoneyMinor(requireNonNegativeFinite(l.amount, `专票 ${bill.invoiceNo} 行金额`)));
  const fullLineTaxables = splitByWeight(remaining.billTotalTaxable, lineWeights);
  const fullLineInputTaxes = splitByWeight(remaining.billTotalInputTax, lineWeights);

  const rebateStageKey = (purchase: { kind?: string; materialKind?: string } | undefined) =>
    purchase?.kind === 'material' ? `material:${purchase.materialKind || 'fabric'}` : 'output';
  const confirmedSettlements = (root.payables?.settlements || []).filter(st => st.state === 'confirmed');
  const effectivePurchaseQtyOf = (purchase: { id: string; quantity?: number } | undefined) => {
    if (!purchase) return 0;
    const mine = confirmedSettlements.filter(st => st.purchaseId === purchase.id);
    if (mine.some(st => st.final)) return sumQty(mine.map(st => st.quantity));
    return requireNonNegativeFinite(purchase.quantity, '采购数量');
  };

  let hasOtherShipment = false;
  let hasPartialPurchaseShipment = false;
  let hasReturnDeduction = false;
  let hasExcludedBillLine = false;
  const blockers: string[] = [];
  const lineInfos = bill.lines.map((line, i) => {
    const purchase = purchases.find(p => p.id === line.purchaseId);
    const lineId = purchase?.lineId || '';
    const linkedBranches = purchase ? productions.filter(pr => pr.sourcePurchaseId === purchase.id) : [];
    const linkedBranchIds = new Set(linkedBranches.map(pr => pr.id));
    const allLineShipments = lineId
      ? activeShipments.filter(s => s.lines.some(sl => sl.lineId === lineId))
      : [];
    const allLineShipmentLines = allLineShipments.flatMap(s => s.lines.filter(sl => sl.lineId === lineId));
    const hasExplicitBranchLinks = linkedBranchIds.size > 0
      && allLineShipmentLines.length > 0
      && allLineShipmentLines.every(sl => !!sl.productionId)
      && allLineShipmentLines.some(sl => linkedBranchIds.has(sl.productionId!));
    const branchFilter = hasExplicitBranchLinks ? linkedBranchIds : undefined;
    const stageKey = rebateStageKey(purchase);
    const activePurchasesOnLine = lineId
      ? purchases.filter(p => p.lineId === lineId && p.state === 'approved' && !p.cancellation && rebateStageKey(p) === stageKey)
      : [];
    const totalActivePurchaseQtyOnLine = sumQty(activePurchasesOnLine.map(p => effectivePurchaseQtyOf(p)));
    const hasAmbiguousMultiContract = activePurchasesOnLine.length > 1 && !branchFilter;
    const batchShipments = lineId
      ? activeShipments.filter(s => s.lines.some(sl => sl.lineId === lineId && (!branchFilter || (!!sl.productionId && branchFilter.has(sl.productionId))))).sort((a, b) => a.id.localeCompare(b.id))
      : [];
    const others = batchShipments.filter(s => s.id !== customs.shipmentId);
    if (others.length > 0) hasOtherShipment = true;
    const curGrossQty = lineId ? shipmentLineQty(currentShipment, lineId, branchFilter) : 0;
    const curQty = lineId ? netShipmentLineQty(root, currentShipment, lineId, branchFilter) : 0;
    const curReturnedQty = subQty(curGrossQty, curQty);
    if (curReturnedQty > 0) hasReturnDeduction = true;
    if (curQty <= 0) hasExcludedBillLine = true;
    const isMaterialPurchase = purchase?.kind === 'material';
    const orderLine = lineId ? root.orderLines.find(ol => ol.id === lineId) : undefined;
    const orderLineQty = orderLine ? requireNonNegativeFinite(orderLine.qty, '订单条目数量') : 0;
    const effectivePurchaseQty = effectivePurchaseQtyOf(purchase);
    // 材料采购（成衣 CMT 面辅料按米/套、面料坯布含染整损耗或纱线按公斤）与订单出口成品计量口径不同，按来源订单条目数量衡量出口进度，避免首票超报或整票截留合法退税。
    const exportBasisQty = isMaterialPurchase && orderLineQty > 0 ? orderLineQty : effectivePurchaseQty;
    if (curQty > 0 && exportBasisQty > 0 && qtyToMicros(curQty) < qtyToMicros(exportBasisQty)) {
      hasPartialPurchaseShipment = true;
    }
    if (!branchFilter && !isMaterialPurchase && curQty > 0 && totalActivePurchaseQtyOnLine > 0 && qtyToMicros(curQty) < qtyToMicros(totalActivePurchaseQtyOnLine)) {
      hasPartialPurchaseShipment = true;
    }
    return {
      line,
      index: i,
      purchase,
      isMaterialPurchase,
      lineId,
      linkedBranchIds,
      branchFilter,
      hasAmbiguousMultiContract,
      activePurchaseCount: activePurchasesOnLine.length,
      totalActivePurchaseQtyOnLine,
      batchShipments,
      others,
      curGrossQty,
      curQty,
      curReturnedQty,
      effectivePurchaseQty,
      exportBasisQty,
    };
  });

  const isSplit = hasOtherShipment || remaining.alreadyClaimedTaxable > 0 || hasPartialPurchaseShipment || hasReturnDeduction || hasExcludedBillLine;
  for (const info of lineInfos) {
    if (
      info.curQty > 0 && (
        info.hasAmbiguousMultiContract
        || (!info.branchFilter && !info.isMaterialPurchase && info.activePurchaseCount > 1 && qtyToMicros(info.curQty) < qtyToMicros(info.totalActivePurchaseQtyOnLine))
      )
    ) {
      blockers.push(`专票 ${bill.invoiceNo}：订单条目存在多张有效采购合同且缺少出运分支关联（productionId），无法核验对应出口数量，请补录生产分支关联后再申报`);
      break;
    }
  }
  const seenLineKeys = new Set<string>();
  let allocatedQuantity = 0;
  let totalQuantity = 0;
  let returnedQuantity = 0;

  const perLine = lineInfos.map(info => {
    const fullTaxable = fullLineTaxables[info.index];
    const fullInputTax = fullLineInputTaxes[info.index];
    const curQty = info.curQty;
    const lineKey = info.branchFilter ? `${info.lineId}:${info.line.purchaseId}` : info.lineId;

    if (!isSplit) {
      if (lineKey && !seenLineKeys.has(lineKey)) {
        seenLineKeys.add(lineKey);
        allocatedQuantity = sumQty([allocatedQuantity, curQty]);
        totalQuantity = sumQty([totalQuantity, curQty]);
      }
      return {
        ...info,
        taxable: fullTaxable,
        inputTax: fullInputTax,
        excludedBySplit: 0,
      };
    }

    const allGrossShippedQty = sumQty(info.batchShipments.map(s => shipmentLineQty(s, info.lineId, info.branchFilter)));
    const batchNetQtys = info.batchShipments.map(s => netShipmentLineQty(root, s, info.lineId, info.branchFilter));
    const allNetShippedQty = sumQty(batchNetQtys);
    const basisQty = info.exportBasisQty;
    const denominator = Math.max(basisQty, allGrossShippedQty);

    if (lineKey && !seenLineKeys.has(lineKey)) {
      seenLineKeys.add(lineKey);
      allocatedQuantity = sumQty([allocatedQuantity, curQty]);
      totalQuantity = sumQty([totalQuantity, denominator]);
      returnedQuantity = sumQty([returnedQuantity, info.curReturnedQty]);
    }

    const currentIdx = info.batchShipments.findIndex(s => s.id === customs.shipmentId);
    if (currentIdx < 0 || !(denominator > 0) || !(curQty > 0)) {
      return {
        ...info,
        taxable: 0,
        inputTax: 0,
        excludedBySplit: fullTaxable,
      };
    }

    const nonRebatableQty = subQty(denominator, allNetShippedQty);
    const weights = [...batchNetQtys, ...(nonRebatableQty > 0 ? [nonRebatableQty] : [])];
    const allocTaxable = splitByWeight(fullTaxable, weights)[currentIdx];
    const allocInputTax = splitByWeight(fullInputTax, weights)[currentIdx];
    return {
      ...info,
      taxable: allocTaxable,
      inputTax: allocInputTax,
      excludedBySplit: fullTaxable - allocTaxable,
    };
  });

  const splitRatio = !isSplit
    ? 1
    : totalQuantity > 0
      ? Math.min(1, Math.max(0, allocatedQuantity / totalQuantity))
      : remaining.billTotalTaxable > 0
        ? Math.min(1, Math.max(0, safeSumMinor(perLine.map(l => l.taxable), '计税金额') / remaining.billTotalTaxable))
        : 0;

  return {
    isSplit,
    splitRatio,
    allocatedQuantity,
    totalQuantity,
    returnedQuantity,
    perLine,
    remaining,
    blockers,
  };
}

export type RebateBillPlan = {
  bill: SupplierBill;
  taxable: number;
  rebate: number;
  inputTaxCap: number;
  taxLimited: boolean;
  excluded: number;
  parts: RebateLinePart[];
  blockers: string[];
  /** 是否属于分批出运/多报关单拆配场景 */
  isSplit: boolean;
  /** 本票拆配比例（0–1，单票整票为 1） */
  splitRatio: number;
  /** 本票出运对应条目净出口数量（已扣减售后实物退货） */
  allocatedQuantity: number;
  /** 专票对应条目总基准数量（max(采购量, 总出运量)） */
  totalQuantity: number;
  /** 本票出运已扣减的售后实物退货数量（存在退货时记录） */
  returnedQuantity?: number;
  /** 专票整票计税金额（分） */
  billTotalTaxable: number;
  /** 专票整票进项税额（分） */
  billTotalInputTax: number;
  /** 其他有效退税申报已占用计税额（分） */
  alreadyClaimedTaxable: number;
  /** 其他有效退税申报已占用进项税上限（分） */
  alreadyClaimedInputTax: number;
  /** 扣除其他申报后专票剩余可用计税额（分） */
  remainingTaxable: number;
  /** 扣除其他申报后专票剩余可用进项税上限（分） */
  remainingInputTax: number;
};
export type RebatePlan = { mode: 'items' | 'header'; rate?: RebateRate; rates: RebateRate[]; bills: RebateBillPlan[]; blockers: string[]; taxable: number; rebate: number; returnedQuantity?: number };
/**
 * 应退税额计算方案（金额为分）。
 * - 支持一张增值税专票按净出口数量比例拆配到多张报关单（扣减售后实物退货），并按其他有效申报已用额度严格守恒封顶；
 * - 报关单已生成商品项：专票每一行按“采购合同 → 订单条目 → 含该条目的商品项”找到报关 HS，按出口日期取该 HS 的退税率逐项计算；
 * - 尚未生成商品项：沿用表头 HS 一个退税率计算。
 */
const capPairByRemaining = (
  rawTaxable: number,
  rawInputTax: number,
  remainingTaxable: number,
  remainingInputTax: number,
): { taxable: number; inputTax: number; capped: boolean } => {
  if (rawTaxable <= remainingTaxable && rawInputTax <= remainingInputTax) {
    return { taxable: rawTaxable, inputTax: rawInputTax, capped: false };
  }
  const rawTax = safeIntBigInt(rawTaxable, '计税金额');
  const rawInp = safeIntBigInt(rawInputTax, '进项税上限');
  const remTax = safeIntBigInt(remainingTaxable, '剩余计税金额');
  const remInp = safeIntBigInt(remainingInputTax, '剩余进项税上限');
  if (rawTax <= ZERO || rawInp <= ZERO) {
    return {
      taxable: rawTax <= ZERO ? 0 : Math.min(rawTaxable, remainingTaxable),
      inputTax: rawInp <= ZERO ? 0 : Math.min(rawInputTax, remainingInputTax),
      capped: true,
    };
  }
  if (remTax * rawInp <= remInp * rawTax) {
    const scaledInp = Math.min(
      remainingInputTax,
      safeBigIntToNumber(divRoundHalfUp(rawInp * remTax, rawTax), '进项税上限'),
    );
    return { taxable: remainingTaxable, inputTax: scaledInp, capped: true };
  }
  const scaledTax = Math.min(
    remainingTaxable,
    safeBigIntToNumber(divRoundHalfUp(rawTax * remInp, rawInp), '计税金额'),
  );
  return { taxable: scaledTax, inputTax: remainingInputTax, capped: true };
};

function collectLineQuantityOverlapBlockers(
  root: Root,
  currentShipment: FulfillmentShipment | undefined,
  allocations: Array<{
    isSplit: boolean;
    remaining: { remainingTaxable: number; remainingInputTax: number };
    perLine: Array<{
      line: SupplierBill['lines'][number];
      purchase: { id: string; kind?: string; materialKind?: string } | undefined;
      lineId: string;
      curQty: number;
      effectivePurchaseQty: number;
      taxable: number;
    }>;
  }>,
  allowedLineIds?: Set<string>,
): string[] {
  if (!currentShipment) return [];
  const stageKeyOf = (purchase: { kind?: string; materialKind?: string } | undefined) =>
    purchase?.kind === 'material' ? `material:${purchase.materialKind || 'fabric'}` : 'output';
  const byBucket = new Map<string, { lineId: string; purchases: Map<string, bigint> }>();
  for (const alloc of allocations) {
    if (alloc.remaining.remainingTaxable <= 0 || alloc.remaining.remainingInputTax <= 0) continue;
    for (const entry of alloc.perLine) {
      if (!entry.lineId || !entry.purchase || entry.taxable <= 0) continue;
      if (allowedLineIds && !allowedLineIds.has(entry.lineId)) continue;
      const stageKey = stageKeyOf(entry.purchase);
      // 成衣 CMT 辅料/面料与面料委外坯布/纱线采购的计量单位或含损耗投入量与成品净出口数量口径不同，不按成品净出口数量累加封顶。
      if (stageKey.startsWith('material:')) continue;
      const qty = !alloc.isSplit
        ? (entry.effectivePurchaseQty > 0 ? entry.effectivePurchaseQty : entry.curQty)
        : (entry.effectivePurchaseQty > 0 ? Math.min(entry.effectivePurchaseQty, entry.curQty) : entry.curQty);
      const qtyMicros = qtyToMicros(qty, '采购申报数量');
      if (qtyMicros <= ZERO) continue;
      const bucketKey = `${entry.lineId}:${stageKey}`;
      const bucket = byBucket.get(bucketKey) || { lineId: entry.lineId, purchases: new Map<string, bigint>() };
      const prev = bucket.purchases.get(entry.purchase.id) || ZERO;
      if (qtyMicros > prev) bucket.purchases.set(entry.purchase.id, qtyMicros);
      byBucket.set(bucketKey, bucket);
    }
  }
  const blockers: string[] = [];
  for (const { lineId, purchases: purchaseMap } of byBucket.values()) {
    let totalClaimedMicros = ZERO;
    for (const q of purchaseMap.values()) totalClaimedMicros += q;
    const netExportQty = netShipmentLineQty(root, currentShipment, lineId);
    const netExportMicros = qtyToMicros(netExportQty, '净出口数量');
    if (totalClaimedMicros > netExportMicros) {
      const orderLine = root.orderLines.find(l => l.id === lineId);
      const label = orderLine ? `${orderLine.style || orderLine.name || lineId}` : lineId;
      blockers.push(`订单条目 ${label} 所选专票对应采购数量合计 ${microsToQty(totalClaimedMicros)} 超过本报关单净出口数量 ${netExportQty}，不能重复申报出口退税`);
    }
  }
  return blockers;
}

export function rebatePlan(root: Root, customs: FulfillmentCustoms, exportDate: string, bills: SupplierBill[]): RebatePlan {
  const currentShipment = (root.fulfillment?.shipments || []).find(s => s.id === customs.shipmentId);
  const shipmentReturnInfo = currentShipment ? shipmentPhysicalReturnQty(root, currentShipment.id) : { returned: 0, unattributed: false };
  const shipmentGrossQty = currentShipment ? sumQty(currentShipment.lines.map(sl => sl.quantity)) : 0;
  const shipmentLineIds = currentShipment ? [...new Set(currentShipment.lines.map(sl => sl.lineId))] : [];
  const shipmentNetQty = currentShipment
    ? sumQty(shipmentLineIds.map(lid => netShipmentLineQty(root, currentShipment, lid)))
    : 0;
  const shipmentReturnedQty = subQty(shipmentGrossQty, shipmentNetQty);
  const shipmentReturnBlockers: string[] = [];
  if (currentShipment && shipmentReturnInfo.unattributed) {
    shipmentReturnBlockers.push(`出运 ${currentShipment.code} 存在未关联订单条目或数量缺失/无效的售后实物退货记录，请先核对退货明细后再申报出口退税`);
  } else if (currentShipment && shipmentGrossQty > 0 && shipmentReturnedQty > 0 && shipmentNetQty <= 0) {
    shipmentReturnBlockers.push(`出运 ${currentShipment.code} 对应货物已全额发生售后实物退货（净出口数量为 0），不能申报出口退税`);
  }

  const items = customs.items || [];
  if (!items.length) {
    const rate = exportDate ? rebateRateFor(root, customs.hsCode, exportDate) : undefined;
    const headerAllocs: ReturnType<typeof allocateBillLinesForShipment>[] = [];
    const rows: RebateBillPlan[] = bills.map(bill => {
      const alloc = allocateBillLinesForShipment(root, customs, bill);
      headerAllocs.push(alloc);
      const rem = alloc.remaining;
      const own: string[] = [...alloc.blockers];
      let taxable = 0;
      let inputTaxCap = 0;
      let excluded = 0;
      if (rem.remainingTaxable <= 0 || rem.remainingInputTax <= 0) {
        own.push(`专票 ${bill.invoiceNo}：该专票退税额度已在其他申报单用尽`);
      } else {
        const rawTaxable = safeSumMinor(alloc.perLine.map(l => l.taxable), '计税金额');
        const rawInputTax = safeSumMinor(alloc.perLine.map(l => l.inputTax), '进项税上限');
        excluded = safeSumMinor(alloc.perLine.map(l => l.excludedBySplit), '排除金额');
        const capped = capPairByRemaining(rawTaxable, rawInputTax, rem.remainingTaxable, rem.remainingInputTax);
        taxable = capped.taxable;
        inputTaxCap = capped.inputTax;
        if (taxable <= 0 || inputTaxCap <= 0) {
          own.push(
            alloc.returnedQuantity > 0 && alloc.allocatedQuantity <= 0
              ? `${bill.invoiceNo} 对应货物在本票出运已全额售后退货（净出口数量为 0），不能申报出口退税`
              : `${bill.invoiceNo} 在本票出运中无可拆配数量`,
          );
        }
      }
      const calculated = rate && taxable > 0 ? rebateFor(taxable, rate.rate) : 0;
      const rebate = Math.min(calculated, inputTaxCap);
      return {
        bill,
        taxable,
        rebate,
        inputTaxCap,
        taxLimited: calculated > inputTaxCap && inputTaxCap > 0,
        excluded,
        parts: [],
        blockers: own,
        isSplit: alloc.isSplit,
        splitRatio: alloc.splitRatio,
        allocatedQuantity: alloc.allocatedQuantity,
        totalQuantity: alloc.totalQuantity,
        ...(alloc.returnedQuantity > 0 ? { returnedQuantity: alloc.returnedQuantity } : {}),
        billTotalTaxable: rem.billTotalTaxable,
        billTotalInputTax: rem.billTotalInputTax,
        alreadyClaimedTaxable: rem.alreadyClaimedTaxable,
        alreadyClaimedInputTax: rem.alreadyClaimedInputTax,
        remainingTaxable: rem.remainingTaxable,
        remainingInputTax: rem.remainingInputTax,
      };
    });
    const lineOverlapBlockers = collectLineQuantityOverlapBlockers(root, currentShipment, headerAllocs);
    const rawBlockers = !exportDate
      ? [...shipmentReturnBlockers, ...rows.flatMap(r => r.blockers), ...lineOverlapBlockers]
      : !rate
        ? [...shipmentReturnBlockers, `没有适用于 HS ${customs.hsCode}（出口日期 ${exportDate}）的退税率，请先登记退税率版本`]
        : rebateRateBasisPoints(rate.rate) <= 0
          ? [...shipmentReturnBlockers, `HS ${customs.hsCode} 适用退税率为 0，不能申报退税`]
          : [...shipmentReturnBlockers, ...rows.flatMap(r => r.blockers), ...lineOverlapBlockers];
    const blockers = [...new Set(rawBlockers)];
    return {
      mode: 'header',
      rate,
      rates: rate ? [rate] : [],
      bills: rows,
      blockers,
      taxable: safeSumMinor(rows.map(r => r.taxable), '计税金额合计'),
      rebate: safeSumMinor(rows.map(r => r.rebate), '应退税额合计'),
      ...(shipmentReturnedQty > 0 ? { returnedQuantity: shipmentReturnedQty } : {}),
    };
  }
  const rates = new Map<string, RebateRate>(), blockers = new Set<string>(shipmentReturnBlockers);
  const itemAllocs: ReturnType<typeof allocateBillLinesForShipment>[] = [];
  const itemAllowedLineIds = new Set(items.flatMap(it => it.lineKeys.map(k => k.split(':')[0]).filter(Boolean)));
  const rows: RebateBillPlan[] = bills.map(bill => {
    const alloc = allocateBillLinesForShipment(root, customs, bill);
    itemAllocs.push(alloc);
    const rem = alloc.remaining;
    const parts: RebateLinePart[] = [], own: string[] = [...alloc.blockers];
    let excluded = 0, inputTaxCap = 0;

    if (rem.remainingTaxable <= 0 || rem.remainingInputTax <= 0) {
      own.push(`专票 ${bill.invoiceNo}：该专票退税额度已在其他申报单用尽`);
      own.forEach(b => blockers.add(b));
      return {
        bill, taxable: 0, rebate: 0, inputTaxCap: 0, taxLimited: false, excluded: 0, parts: [], blockers: own,
        isSplit: alloc.isSplit, splitRatio: alloc.splitRatio, allocatedQuantity: alloc.allocatedQuantity, totalQuantity: alloc.totalQuantity,
        ...(alloc.returnedQuantity > 0 ? { returnedQuantity: alloc.returnedQuantity } : {}),
        billTotalTaxable: rem.billTotalTaxable, billTotalInputTax: rem.billTotalInputTax,
        alreadyClaimedTaxable: rem.alreadyClaimedTaxable, alreadyClaimedInputTax: rem.alreadyClaimedInputTax,
        remainingTaxable: rem.remainingTaxable, remainingInputTax: rem.remainingInputTax,
      };
    }

    for (const entry of alloc.perLine) {
      const purchase = entry.purchase;
      const lineId = purchase?.lineId;
      const rawMatched = lineId
        ? items.filter(it => it.lineKeys.some(k => k.split(':')[0] === lineId))
        : [];
      const branchIds = entry.linkedBranchIds;
      const prodMatched = branchIds && branchIds.size > 0 && rawMatched.length > 1
        ? rawMatched.filter(it => it.lineKeys.some(k => { const parts = k.split(':'); return parts[0] === lineId && !!parts[1] && branchIds.has(parts[1]); }))
        : [];
      const matched = prodMatched.length ? prodMatched : rawMatched;
      if (!matched.length) {
        excluded = safeSumMinor([excluded, entry.taxable, entry.excludedBySplit], '排除金额');
        continue;
      }
      if (entry.taxable <= 0 && entry.inputTax <= 0) {
        excluded = safeSumMinor([excluded, entry.excludedBySplit], '排除金额');
        continue;
      }
      excluded = safeSumMinor([excluded, entry.excludedBySplit], '排除金额');
      let shares: Array<{ item: typeof matched[number]; taxable: number; inputTax: number }>;
      if (matched.length === 1) {
        shares = [{ item: matched[0], taxable: entry.taxable, inputTax: entry.inputTax }];
      } else {
        const hasCrossLineMerge = matched.some(it => it.lineKeys.some(k => k.split(':')[0] !== lineId));
        const weights = matched.map(it => {
          try { return mistMoneyMinor(it.amount); } catch { return 0; }
        });
        const totalWeight = weights.reduce((sum, w) => sum + w, 0);
        if (hasCrossLineMerge || totalWeight <= 0) {
          own.push(`专票 ${bill.invoiceNo}（合同 ${entry.line.purchaseCode}）对应条目在报关单中跨多个商品项且含其他条目混并，请按对应报关商品项拆清后申报`);
          continue;
        }
        const taxSplit = splitByWeight(entry.taxable, weights);
        const inputSplit = splitByWeight(entry.inputTax, weights);
        shares = matched.map((item, idx) => ({ item, taxable: taxSplit[idx], inputTax: inputSplit[idx] }));
      }
      for (const share of shares) {
        if (share.taxable <= 0 && share.inputTax <= 0) continue;
        const hs = share.item.hsCode || customs.hsCode;
        const rate = exportDate ? rebateRateFor(root, hs, exportDate) : undefined;
        if (!rate) {
          if (exportDate) own.push(`商品项 ${share.item.no}（HS ${hs}）没有适用于出口日期 ${exportDate} 的退税率，请先登记退税率版本`);
          continue;
        }
        rates.set(rate.id, rate);
        parts.push({
          purchaseId: entry.line.purchaseId,
          purchaseCode: entry.line.purchaseCode,
          itemNo: share.item.no,
          hsCode: hs,
          rateId: rate.id,
          rate: rate.rate,
          taxable: major(share.taxable),
          rebate: 0,
          inputTaxShare: major(share.inputTax),
        });
        inputTaxCap = safeSumMinor([inputTaxCap, share.inputTax], '进项税上限');
      }
    }

    // 跨报关单守恒封顶：若本票拆配汇总超出该专票在其他申报扣减后的剩余计税额或进项税额，按同一最紧比例同步收敛 taxable 与 inputTaxShare。
    const requirePartInputTaxMinor = (part: RebateLinePart) => {
      if (typeof part.inputTaxShare !== 'number' || !Number.isFinite(part.inputTaxShare)) {
        fail('退税明细进项税分摊缺失或无效', 'DATA_INVALID');
      }
      return mistMoneyMinor(part.inputTaxShare);
    };
    const rawPartsTaxable = safeSumMinor(parts.map(part => mistMoneyMinor(part.taxable)), '计税金额');
    const rawPartsInputTax = safeSumMinor(parts.map(part => requirePartInputTaxMinor(part)), '进项税上限');
    const capped = capPairByRemaining(rawPartsTaxable, rawPartsInputTax, rem.remainingTaxable, rem.remainingInputTax);
    if (parts.length && capped.capped) {
      const scaledTaxable = splitByWeight(capped.taxable, parts.map(part => mistMoneyMinor(part.taxable)));
      const scaledInputTax = splitByWeight(capped.inputTax, parts.map(part => requirePartInputTaxMinor(part)));
      parts.forEach((part, idx) => {
        part.taxable = major(scaledTaxable[idx]);
        part.inputTaxShare = major(scaledInputTax[idx]);
      });
      inputTaxCap = safeSumMinor(parts.map(part => requirePartInputTaxMinor(part)), '进项税上限');
    }

    // A declaration item can include multiple purchase contracts. Calculate
    // and cap that item once, then preserve exact cents in its source split.
    const groups = new Map<string, RebateLinePart[]>();
    for (const part of parts) {
      const key = part.itemNo + ':' + part.rateId;
      const group = groups.get(key) || [];
      group.push(part);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      const taxable = safeSumMinor(group.map(part => mistMoneyMinor(part.taxable)), '计税金额');
      const cap = safeSumMinor(group.map(part => requirePartInputTaxMinor(part)), '进项税上限');
      const calculated = rebateFor(taxable, group[0].rate);
      const allocated = splitByWeight(Math.min(calculated, cap), group.map(part => mistMoneyMinor(part.taxable)));
      group.forEach((part, index) => {
        part.rebate = major(allocated[index]);
        if (calculated > cap) part.taxLimited = true;
      });
    }
    const finalTaxable = safeSumMinor(parts.map(p => mistMoneyMinor(p.taxable)), '计税金额');
    if (!parts.length && !own.length) {
      own.push(
        alloc.returnedQuantity > 0 && alloc.allocatedQuantity <= 0
          ? `${bill.invoiceNo} 对应货物在本票出运已全额售后退货（净出口数量为 0），不能申报出口退税`
          : `${bill.invoiceNo} 的货物不在本报关单的商品项中`,
      );
    } else if (parts.length && !own.length && (finalTaxable <= 0 || inputTaxCap <= 0)) {
      own.push(
        alloc.returnedQuantity > 0 && alloc.allocatedQuantity <= 0
          ? `${bill.invoiceNo} 对应货物在本票出运已全额售后退货（净出口数量为 0），不能申报出口退税`
          : `${bill.invoiceNo} 在本票出运中无可拆配数量`,
      );
    }
    own.forEach(b => blockers.add(b));
    return {
      bill,
      taxable: finalTaxable,
      rebate: safeSumMinor(parts.map(p => mistMoneyMinor(p.rebate)), '应退税额'),
      inputTaxCap,
      taxLimited: parts.some(p => !!p.taxLimited),
      excluded,
      parts,
      blockers: own,
      isSplit: alloc.isSplit,
      splitRatio: alloc.splitRatio,
      allocatedQuantity: alloc.allocatedQuantity,
      totalQuantity: alloc.totalQuantity,
      ...(alloc.returnedQuantity > 0 ? { returnedQuantity: alloc.returnedQuantity } : {}),
      billTotalTaxable: rem.billTotalTaxable,
      billTotalInputTax: rem.billTotalInputTax,
      alreadyClaimedTaxable: rem.alreadyClaimedTaxable,
      alreadyClaimedInputTax: rem.alreadyClaimedInputTax,
      remainingTaxable: rem.remainingTaxable,
      remainingInputTax: rem.remainingInputTax,
    };
  });
  // 尚无专票配单（或候选专票均未命中商品项）时，仍按报关单商品项自身的 HS（回退表头 HS）解析适用退税率，避免列表误判为“缺退税率”。
  if (exportDate && !rates.size && ![...blockers].some(b => b.includes('退税率'))) {
    for (const item of items) {
      const hs = item.hsCode || customs.hsCode;
      const rate = rebateRateFor(root, hs, exportDate);
      if (rate) rates.set(rate.id, rate);
      else if (!bills.length) blockers.add(`商品项 ${item.no}（HS ${hs}）没有适用于出口日期 ${exportDate} 的退税率，请先登记退税率版本`);
    }
  }
  for (const b of collectLineQuantityOverlapBlockers(root, currentShipment, itemAllocs, itemAllowedLineIds)) {
    blockers.add(b);
  }
  const rebate = safeSumMinor(rows.map(r => r.rebate), '应退税额合计');
  if (exportDate && rows.length && !blockers.size && rebate <= 0) blockers.add('本次无可退税额，不能申报退税');
  return {
    mode: 'items',
    rates: [...rates.values()],
    bills: rows,
    blockers: [...blockers],
    taxable: safeSumMinor(rows.map(r => r.taxable), '计税金额合计'),
    rebate,
    ...(shipmentReturnedQty > 0 ? { returnedQuantity: shipmentReturnedQty } : {}),
  };
}
const liveReceipts = (claim: RebateClaim) => claim.receipts.filter(r => !r.reversed);
/** 申报金额汇总：核准前以应退税额为基准。 */
export function rebateClaimTotals(claim: RebateClaim) {
  const basis = mistMoneyMinor(claim.approved ? claim.approved.amount : claim.expected);
  const expected = mistMoneyMinor(claim.expected);
  const received = safeSumMinor(liveReceipts(claim).map(r => mistMoneyMinor(r.amount)), '退税已到账金额');
  const basisBig = BigInt(basis), receivedBig = BigInt(received), expectedBig = BigInt(expected);
  const open = claim.settled ? 0 : (basisBig > receivedBig ? safeBigIntToNumber(basisBig - receivedBig, '退税待到账金额') : 0);
  const difference = safeBigIntToNumber(receivedBig - expectedBig, '退税差额');
  return { basis: major(basis), received: major(received), open: major(open), difference: major(difference) };
}
/** 某笔到账流水被退税勾稽占用的金额（供流水余额重算）。 */
export function rebateReceiptUsedMinor(root: Pick<Root, 'exportRebate'>, receiptId: string) {
  return safeSumMinor(
    readRebate(root).claims.flatMap(c => c.receipts.filter(r => !r.reversed && r.receiptId === receiptId).map(r => mistMoneyMinor(r.amount))),
    '退税占用金额',
  );
}
/** 按订单归集退税（人民币）：发票按各采购合同行金额占价税合计的比例分摊到订单；使用 BigInt 精确分数累加后 half-up 舍入到分。 */
const positiveMinorOrZero = (value: unknown): number => {
  if (typeof value !== 'number' && typeof value !== 'string') return 0;
  try {
    const m = mistMoneyMinor(value);
    return m > 0 ? m : 0;
  } catch {
    return 0;
  }
};
export function orderRebateBreakdown(root: Root, orderId: string) {
  const purchases = root.fulfillment?.purchases || [], bills = root.payables?.bills || [];
  let expected: [bigint, bigint] = [ZERO, ONE];
  let approved: [bigint, bigint] = [ZERO, ONE];
  let received: [bigint, bigint] = [ZERO, ONE];
  let effective: [bigint, bigint] = [ZERO, ONE];
  for (const claim of liveRebateClaims(root)) {
    const total = positiveMinorOrZero(claim.expected); if (total <= 0) continue;
    const totalBig = safeIntBigInt(total, '应退总额');
    const claimOrderIds = claim.orderIds || [];
    let share: [bigint, bigint] = [ZERO, ONE];
    for (const line of claim.lines) {
      const bill = bills.find(b => b.id === line.billId), billTotal = bill ? positiveMinorOrZero(bill.amount) : 0; if (!bill || billTotal <= 0) continue;
      if (line.parts) {
        const partMinor = line.parts
          .filter(x => purchases.find(p => p.id === x.purchaseId)?.orderId === orderId)
          .reduce((n, x) => n + safeIntBigInt(mistMoneyMinor(x.rebate), '退税分摊'), ZERO);
        share = addRat(share, partMinor, ONE);
        continue;
      }
      if (claimOrderIds.length > 0 && !claimOrderIds.includes(orderId)) continue;
      const mine = safeSumMinor(bill.lines.filter(l => purchases.find(p => p.id === l.purchaseId)?.orderId === orderId).map(l => mistMoneyMinor(l.amount)), '订单行金额');
      if (!mine) continue;
      const eligibleBillTotal = claimOrderIds.length > 0
        ? safeSumMinor(
            bill.lines
              .filter(l => {
                const pOrderId = purchases.find(p => p.id === l.purchaseId)?.orderId;
                return !!pOrderId && claimOrderIds.includes(pOrderId);
              })
              .map(l => mistMoneyMinor(l.amount)),
            '分摊基数',
          )
        : 0;
      const denom = eligibleBillTotal > 0 ? eligibleBillTotal : billTotal;
      if (denom <= 0) continue;
      share = addRat(share, safeIntBigInt(mistMoneyMinor(line.rebate), '行退税额') * safeIntBigInt(mine, '订单行金额'), safeIntBigInt(denom, '分摊基数'));
    }
    if (share[0] === ZERO) continue;
    const totals = rebateClaimTotals(claim);
    const basisBig = safeIntBigInt(mistMoneyMinor(totals.basis), '核准基准');
    const receivedBig = safeIntBigInt(mistMoneyMinor(totals.received), '实收退税');
    const effectiveBig = claim.settled ? receivedBig : basisBig;
    const ratioDen = totalBig * share[1];
    expected = addRat(expected, share[0], share[1]);
    approved = addRat(approved, basisBig * share[0], ratioDen);
    received = addRat(received, receivedBig * share[0], ratioDen);
    effective = addRat(effective, effectiveBig * share[0], ratioDen);
  }
  return {
    expected: major(safeBigIntToNumber(divRoundHalfUp(expected[0], expected[1]), '应退税额')),
    approved: major(safeBigIntToNumber(divRoundHalfUp(approved[0], approved[1]), '核准退税额')),
    received: major(safeBigIntToNumber(divRoundHalfUp(received[0], received[1]), '实收退税额')),
    effective: major(safeBigIntToNumber(divRoundHalfUp(effective[0], effective[1]), '有效退税额')),
  };
}
export function orderRebate(root: Root, orderId: string) {
  const { expected, approved, received } = orderRebateBreakdown(root, orderId);
  return { expected, approved, received };
}
/** 计入含退税毛利的订单退税额（人民币）：已少收结清（settled）的申报按实收计入，未结清按核准/应退额。 */
export function orderRebateEffective(root: Root, orderId: string): number {
  return orderRebateBreakdown(root, orderId).effective;
}

const nextCode = (prefix: string, existing: Array<{ code: string }>, now: string) => {
  if (prefix === 'TXR') return nextSerialCode('TXR-', existing.map(r => r.code), 3);
  return nextYearCode(prefix, existing.map(r => r.code), now, 3);
};
function event(root: Root, c: MistContext, entityId: string, message: string) { root.events.unshift({ id: c.id(), entityType: 'rebate', entityId, actor: c.actorName, at: c.now, text: message, fileIds: [] }); }
function files(root: Root, value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50) fail('附件格式无效');
  return [...new Set(value.map(id => { const v = text(id, '附件'); if (!root.files.some(f => f.id === v)) fail('附件不存在，请重新上传'); return v; }))];
}
const claimOf = (s: ExportRebateState, id: unknown) => { const key = text(id, '退税申报'); return s.claims.find(c => c.id === key) || fail('退税申报不存在', 'NOT_FOUND'); };
/** 到账合计达到基准额即结清；冲回后未达基准则回到核准/申报状态。 */
/** 计算到账合计后的目标申报状态；保留 withdrawn 终态，支持冲回前纯计算预校验。 */
const computeSettledState = (claim: RebateClaim, excludeEntryId?: string, keepSettled = !!claim.settled): RebateClaim['state'] => {
  if (claim.state === 'withdrawn') return 'withdrawn';
  const basis = mistMoneyMinor(claim.approved ? claim.approved.amount : claim.expected);
  const received = safeSumMinor(
    claim.receipts.filter(r => !r.reversed && r.id !== excludeEntryId).map(r => mistMoneyMinor(r.amount)),
    '退税已到账金额',
  );
  return keepSettled || (received > 0 && received >= basis) ? 'received' : claim.approved ? 'approved' : 'filed';
};
const settleState = (claim: RebateClaim) => {
  claim.state = computeSettledState(claim);
};
const computeReceiptSnapshot = (
  root: Root,
  receipt: Root['receipts'][number],
  opts?: { exclude?: { claimId: string; entryId: string }; extraUsedMinor?: number },
): { remaining: number; state: typeof receipt.state } => {
  const totalMinor = safeIntBigInt(mistMoneyMinor(receipt.amount), '流水金额');
  const allocUsed = safeSumMinor(root.allocations.filter(a => a.receiptId === receipt.id).map(a => mistAllocationReceiptMinor(a)), '核销占用金额');
  const rebateUsed = safeSumMinor(
    readRebate(root).claims.flatMap(cl => cl.receipts.filter(r => !r.reversed && !(opts?.exclude && cl.id === opts.exclude.claimId && r.id === opts.exclude.entryId) && r.receiptId === receipt.id)).map(r => mistMoneyMinor(r.amount)),
    '退税占用金额',
  );
  const recoveryUsed = claimRecoveryReceiptUsedMinor(root, receipt.id);
  const extraUsed = opts?.extraUsedMinor ? safeIntBigInt(opts.extraUsedMinor, '勾稽金额') : ZERO;
  const usedMinor = safeIntBigInt(allocUsed, '核销占用金额') + safeIntBigInt(rebateUsed, '退税占用金额') + safeIntBigInt(recoveryUsed, '追偿占用金额') + extraUsed;
  const remainingMinor = totalMinor > usedMinor ? safeBigIntToNumber(totalMinor - usedMinor, '流水余额') : 0;
  const remaining = major(remainingMinor);
  const state = remaining === 0 ? 'matched' : (receipt.state === 'matched' ? (receipt.suggest ? 'suggested' : 'unmatched') : receipt.state);
  return { remaining, state };
};
const requireActorId = (c: MistContext): string => {
  const actorId = typeof c.actorId === 'string' ? c.actorId.trim() : '';
  if (!actorId) fail('需要真实账号', 'FORBIDDEN');
  return actorId;
};

export function applyExportRebateCommand(root: Root, command: ExportRebateCommand, c: MistContext): { id: string } {
  if (!command || typeof command.type !== 'string' || !isRecord(command.payload)) fail('操作格式无效');
  const today = platformBusinessDate(c.now), s = readRebate(root), p = command.payload as any;
  switch (command.type) {
    case 'rebate.rate.save': {
      requireActorId(c);
      const hsCode = text(p.hsCode, 'HS 编码', true, 20); if (!/^[\d.\s]+$/.test(hsCode) || !/^\d{4,10}$/.test(digits(hsCode))) fail('HS 编码须为 4–10 位数字（可含点号）');
      const rate = text(p.rate, '退税率', true, 6); if (!/^\d{1,2}(\.\d{1,2})?$/.test(rate) || Number(rate) > 17) fail('退税率须为 0–17 之间的百分比，最多两位小数');
      const effectiveFrom = day(p.effectiveFrom, '生效日'), basis = text(p.basis, '依据（公告文号或退税率文库版本）', true, 300);
      if (s.rates.some(r => !r.voided && digits(r.hsCode) === digits(hsCode) && r.effectiveFrom === effectiveFrom)) fail(`HS ${hsCode} 在 ${effectiveFrom} 已有生效版本；如登记有误请先作废原版本`, 'CONFLICT');
      if (s.rates.length >= 2000) fail('退税率版本台账已达上限（最多 2000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
      const id = c.id();
      const targetRates = ledger(root).rates;
      targetRates.push({ id, code: nextCode('TXR', targetRates, c.now), hsCode, rate: String(Number(rate)), effectiveFrom, basis, createdAt: c.now, actor: c.actorName });
      event(root, c, id, `登记退税率 HS ${hsCode} · ${Number(rate)}%（${effectiveFrom} 起）`);
      return { id };
    }
    case 'rebate.rate.void': {
      requireActorId(c);
      const key = text(p.id, '退税率版本'), rate = s.rates.find(r => r.id === key) || fail('退税率版本不存在', 'NOT_FOUND');
      if (rate.voided) fail('该版本已作废', 'PRECONDITION');
      const used = liveRebateClaims(root).find(cl => cl.rateId === rate.id || (cl.rateIds || []).includes(rate.id)); if (used) fail(`${used.code} 已按该版本申报，不能作废；如申报有误请先撤回申报`, 'PRECONDITION');
      rate.voided = { at: c.now, actor: c.actorName, reason: text(p.reason, '作废原因', true, 500) };
      event(root, c, rate.id, `作废退税率 HS ${rate.hsCode} · ${rate.rate}%：${rate.voided.reason}`);
      return { id: rate.id };
    }
    case 'rebate.claim.file': {
      const filerId = requireActorId(c);
      const customsId = text(p.customsId, '报关单'), customs = (root.fulfillment?.customs || []).find(x => x.id === customsId) || fail('报关单不存在', 'NOT_FOUND');
      if (customs.status !== 'cleared') fail('报关单尚未海关放行，不能申报退税', 'PRECONDITION');
      const shipment = root.fulfillment.shipments.find(x => x.id === customs.shipmentId);
      if (shipment && isDomesticShipment(root, shipment)) fail('纯内销发运不适用出口退税', 'PRECONDITION');
      if(shipment?.lines.some(line=>root.orders.find(order=>order.id===line.orderId)?.replacementSource))fail('当前不支持补发单独申报退税','PRECONDITION');
      const exportDate = rebateExportDate(root, customs); if (!exportDate) fail('出运尚未登记实际离港，取得出口日期后才能申报退税', 'PRECONDITION');
      const existing = rebateClaimForCustoms(root, customs.id); if (existing) fail(`报关单已在 ${existing.code} 中申报`, 'CONFLICT');
      const byItems = !!customs.items?.length;
      if (!byItems) { const head = rebatePlan(root, customs, exportDate, []); if (head.blockers.length) fail(head.blockers[0], 'PRECONDITION'); }
      const filedAt = day(p.filedAt, '申报日'); if (filedAt > today) fail('申报日不能在未来'); if (filedAt < exportDate) fail('申报日不能早于出口日期');
      if (!Array.isArray(p.billIds) || !p.billIds.length || p.billIds.length > 50) fail('请至少勾选一张增值税专用发票');
      const candidates = rebateCandidateBills(root, customs), seen = new Set<string>();
      const orderSet = new Set(shipmentOrderIds(root, customs.shipmentId));
      const purchases = root.fulfillment?.purchases || [];
      const selected: SupplierBill[] = (p.billIds as unknown[]).map(raw => {
        const id = text(raw, '增值税发票'); if (seen.has(id)) fail('同一张发票重复勾选'); seen.add(id);
        const bill = candidates.find(b => b.id === id);
        if (!bill) {
          const any = (root.payables?.bills || []).find(b => b.id === id);
          // 跨单防探测（含存在性 Oracle）：不存在与非本票出运订单关联的发票统一泛化提示，不回显他单存在性、发票号或状态明细。
          const isOrderBill = !!any && any.lines.some(l => orderSet.has(purchases.find(po => po.id === l.purchaseId)?.orderId || ''));
          if (!any || !isOrderBill) fail('所选发票不属于本票出运的订单采购，或当前不可用于申报退税', 'PRECONDITION');
          if (any.state !== 'open') fail(`${any.invoiceNo} 已作废`, 'PRECONDITION');
          if (billHeld(any)) fail(`${any.invoiceNo} 还在等待关联已确认结算，关联入账前不能申报出口退税`, 'PRECONDITION');
          if (any.currency !== 'CNY') fail(`${any.invoiceNo} 不是人民币发票`, 'PRECONDITION');
          if (mistMoneyMinor(any.taxAmount) <= 0) fail(`${any.invoiceNo} 税额为零，不是可退税的增值税专用发票`, 'PRECONDITION');
          if (any.invoiceType !== 'vat-special') fail(`${any.invoiceNo} 未核对为增值税专用发票`, 'PRECONDITION');
          if (!any.fileIds.some(fid => root.files.some(file => file.id === fid))) fail(`${any.invoiceNo} 缺少专票原件`, 'PRECONDITION');
          const rem = rebateBillRemainingMinor(root, any, customs.id);
          if (rem.remainingTaxable <= 0 || rem.remainingInputTax <= 0) fail(`${any.invoiceNo}：该专票退税额度已在其他申报单用尽`, 'PRECONDITION');
          fail(`${any.invoiceNo} 当前不可用于本票出运退税申报`, 'PRECONDITION');
        }
        return bill;
      });
      const plan = rebatePlan(root, customs, exportDate, selected);
      if (plan.blockers.length) fail(plan.blockers[0], 'PRECONDITION');
      const rate = plan.rates[0]!;
      const lines: RebateClaimLine[] = plan.bills.map(r => ({
        billId: r.bill.id,
        billCode: r.bill.code,
        invoiceNo: r.bill.invoiceNo,
        supplier: r.bill.supplier,
        invoiceDate: r.bill.invoiceDate,
        taxable: major(r.taxable),
        rebate: major(r.rebate),
        inputTaxCap: major(r.inputTaxCap),
        ...(r.taxLimited ? { taxLimited: true } : {}),
        ...(r.isSplit ? {
          isSplit: true,
          splitRatio: r.splitRatio,
          allocatedQuantity: r.allocatedQuantity,
          totalQuantity: r.totalQuantity,
          ...(r.returnedQuantity ? { returnedQuantity: r.returnedQuantity } : {}),
          billTotalTaxable: major(r.billTotalTaxable),
        } : {}),
        ...(byItems ? { parts: r.parts, ...(r.excluded ? { excluded: major(r.excluded) } : {}) } : {}),
      }));
      const billAllocations: RebateBillAllocation[] = plan.bills.map(r => ({
        billId: r.bill.id,
        billCode: r.bill.code,
        invoiceNo: r.bill.invoiceNo,
        taxable: major(r.taxable),
        inputTaxCap: major(r.inputTaxCap),
        rebate: major(r.rebate),
        ...(r.isSplit ? {
          splitRatio: r.splitRatio,
          allocatedQuantity: r.allocatedQuantity,
          totalQuantity: r.totalQuantity,
          ...(r.returnedQuantity ? { returnedQuantity: r.returnedQuantity } : {}),
        } : {}),
      }));
      const taxable = safeSumMinor(lines.map(l => mistMoneyMinor(l.taxable)), '计税金额合计'), expected = safeSumMinor(lines.map(l => mistMoneyMinor(l.rebate)), '应退税额合计');
      const batchRef = text(p.batchRef, '申报批次号 / 受理回执号', true, 120);
      const filesChecked = files(root, p.fileIds), noteChecked = text(p.note, '备注', false, 1000);
      if (s.claims.length >= 10000) fail('出口退税申报台账已达上限（最多 10000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
      const targetClaims = ledger(root).claims;
      const id = c.id(), code = nextCode('RB', targetClaims, c.now);
      targetClaims.push({
        id, code, customsId: customs.id, customsCode: customs.code, declarationNo: customs.declarationNo, shipmentId: customs.shipmentId, shipmentCode: shipment?.code || '', orderIds: shipmentOrderIds(root, customs.shipmentId),
        hsCode: byItems ? [...new Set(plan.bills.flatMap(r => r.parts.map(x => x.hsCode)))].join('、') : customs.hsCode,
        exportDate, rateId: rate.id,
        rate: byItems ? [...new Set(plan.rates.map(r => r.rate))].sort((a, b) => Number(a) - Number(b)).join('/') : rate.rate,
        ...(byItems ? { byItems: true, rateIds: plan.rates.map(r => r.id) } : {}),
        lines, billAllocations, taxable: major(taxable), expected: major(expected),
        filedAt, batchRef, fileIds: filesChecked, note: noteChecked,
        state: 'filed', receipts: [], createdAt: c.now, actor: c.actorName, actorId: filerId,
      });
      event(root, c, id, `登记退税申报 ${code}：报关单 ${customs.declarationNo} · ${lines.length} 张专票 · 应退 ${major(expected).toFixed(2)} CNY（${byItems ? `按 ${plan.rates.length} 个退税率逐项计算` : rate.rate + '%'}${plan.returnedQuantity ? `，已扣减售后实物退货 ${plan.returnedQuantity}` : ''}）`);
      return { id };
    }
    case 'rebate.claim.approve': {
      const claim = claimOf(s, p.id);
      if (claim.state !== 'filed') fail(claim.state === 'withdrawn' ? '申报已撤回' : '该申报已登记过审核结果', 'PRECONDITION');
      const approverId = typeof c.actorId === 'string' ? c.actorId.trim() : '';
      const filerId = typeof claim.actorId === 'string' ? claim.actorId.trim() : '';
      if (!approverId) fail('缺少核准人身份记录，不能核准本人登记的退税申报', 'FORBIDDEN');
      if (!filerId) fail('申报缺少经办人记录，无法核验异人核准，请先核对原申报', 'FORBIDDEN');
      if (filerId === approverId) fail('不能核准本人登记的退税申报', 'FORBIDDEN');
      const date = day(p.date, '核准日'); if (date > today) fail('核准日不能在未来'); if (date < claim.filedAt) fail('核准日不能早于申报日');
      const amount = minor(p.amount, '核准退税额'); if (amount > mistMoneyMinor(claim.expected)) fail('核准退税额不能超过应退税额；如税务机关核定口径不同，请撤回后按实际发票重新申报');
      const reason = text(p.reason, '差异原因', amount !== mistMoneyMinor(claim.expected), 500);
      if (amount < safeSumMinor(liveReceipts(claim).map(r => mistMoneyMinor(r.amount)), '退税已到账金额')) fail('核准退税额小于已勾稽到账，请先冲回多勾稽的到账');
      claim.approved = { date, amount: major(amount), ref: text(p.ref, '审核通知 / 批复文号', true, 120), reason, at: c.now, actor: c.actorName, actorId: approverId };
      settleState(claim);
      event(root, c, claim.id, `登记退税核准 ${claim.code}：${major(amount).toFixed(2)} CNY${reason ? `（${reason}）` : ''}`);
      return { id: claim.id };
    }
    case 'rebate.claim.receive': {
      requireActorId(c);
      const claim = claimOf(s, p.id);
      if (claim.state === 'withdrawn' || claim.state === 'received') fail(claim.state === 'withdrawn' ? '申报已撤回' : '该申报已到账结清', 'PRECONDITION');
      const receiptId = text(p.receiptId, '到账流水'), receipt = root.receipts.find(r => r.id === receiptId) || fail('到账流水不存在', 'NOT_FOUND');
      const closedAcc = receipt.accountId ? root.bankAccounts?.find(a => a.id === receipt.accountId && a.closed) : undefined;
      if (closedAcc) fail(`银行账户 ${closedAcc.code} 已销户，不能用于退税到账勾稽；如需办理请先恢复该账户`, 'PRECONDITION');
      const lcLink = lcReceiptLinkedTo(root, receipt.id);
      if (lcLink) fail('该到账流水已关联信用证交单，不能用于出口退税到账', 'PRECONDITION');
      if (receipt.currency !== 'CNY') fail('退税款为人民币，请选择人民币到账流水');
      const receiptDate = normalizeCalendarDay(receipt.date);
      if (!receiptDate) fail('到账流水日期格式无效', 'DATA_INVALID');
      if (receiptDate > today) fail(`退税到账日 ${receiptDate} 不能在未来`);
      if (claim.exportDate && receiptDate < claim.exportDate) fail(`退税到账日 ${receiptDate} 不能早于出口日期 ${claim.exportDate}`);
      if (claim.filedAt && receiptDate < claim.filedAt) fail(`退税到账日 ${receiptDate} 不能早于申报日期 ${claim.filedAt}`);
      const amount = minor(p.amount, '勾稽金额');
      if (amount > mistMoneyMinor(orderFundingNonCustomerReceiptLimit(root, receipt.id))) fail(`流水 ${receipt.code} 可用余额不足，或已归属客户款项`, 'PRECONDITION');
      const open = mistMoneyMinor(rebateClaimTotals(claim).open); if (amount > open) fail(c.can?.('sensitive:tax_base') ? `超过本申报待到账金额 ${major(open).toFixed(2)} CNY；如到账多于核准额请先核对` : '超过本申报待到账金额；如到账多于核准额请先核对');
      if (p.settle !== undefined && typeof p.settle !== 'boolean') fail('结清标记无效');
      if (p.settle === true && claim.state !== 'approved') fail('申报尚未核准，不能手工结清；如需少收结清请先登记核准调减', 'PRECONDITION');
      const reason = p.settle === true && amount < open ? text(p.reason, '少收原因', true, 500) : '';
      const nextReceiptState = computeReceiptSnapshot(root, receipt, { extraUsedMinor: amount });
      const isFinalClear = amount === open || p.settle === true;
      if (!isFinalClear && claim.receipts.length >= 200) fail('单笔退税申报到账勾稽记录已达上限（最多 200 条）', 'LIMIT_EXCEEDED');
      const entry: RebateClaimReceipt = { id: c.id(), receiptId: receipt.id, receiptCode: receipt.code, amount: major(amount), date: receiptDate, at: c.now, actor: c.actorName };
      claim.receipts.push(entry);
      if (reason) claim.settled = { at: c.now, actor: c.actorName, reason };
      settleState(claim);
      receipt.remaining = nextReceiptState.remaining;
      receipt.state = nextReceiptState.state;
      event(root, c, claim.id, `退税到账勾稽 ${claim.code}：流水 ${receipt.code} · ${major(amount).toFixed(2)} CNY${(claim.state as RebateClaim['state']) === 'received' ? '，已结清' : ''}${reason ? `（少收：${reason}）` : ''}`);
      return { id: entry.id };
    }
    case 'rebate.claim.reverseReceipt': {
      requireActorId(c);
      const claim = claimOf(s, p.id), entryId = text(p.entryId, '到账勾稽'), entry = claim.receipts.find(r => r.id === entryId) || fail('到账勾稽不存在', 'NOT_FOUND');
      if (entry.reversed) fail('该到账勾稽已冲回', 'PRECONDITION');
      const reason = text(p.reason, '冲回原因', true, 500);
      const receipt = root.receipts.find(r => r.id === entry.receiptId);
      const closedAcc = receipt?.accountId ? root.bankAccounts?.find(a => a.id === receipt.accountId && a.closed) : undefined;
      if (closedAcc) fail(`银行账户 ${closedAcc.code} 已销户，不能冲回该账户的退税到账勾稽；如需冲回请先恢复该账户`, 'PRECONDITION');
      let nextReceiptState: { remaining: number; state: NonNullable<typeof receipt>['state'] } | undefined;
      if (receipt) {
        // 先纯计算校验（排除待冲回 entry），全部通过后再原子写回，避免异常污染 entry.reversed 与 claim.state。
        nextReceiptState = computeReceiptSnapshot(root, receipt, { exclude: { claimId: claim.id, entryId: entry.id } });
      }
      // 写回前复用 computeSettledState 预校验 basis 与剩余有效 receipts，杜绝异常脏数据污染并保留 withdrawn 终态。
      const nextClaimState = computeSettledState(claim, entry.id, false);
      entry.reversed = { at: c.now, actor: c.actorName, reason };
      delete claim.settled; claim.state = nextClaimState;
      if (receipt && nextReceiptState) {
        receipt.remaining = nextReceiptState.remaining;
        receipt.state = nextReceiptState.state;
      }
      event(root, c, claim.id, `冲回退税到账勾稽 ${claim.code}：流水 ${entry.receiptCode} · ${entry.amount.toFixed(2)} CNY（${entry.reversed.reason}）`);
      return { id: entry.id };
    }
    case 'rebate.claim.withdraw': {
      requireActorId(c);
      const claim = claimOf(s, p.id);
      if (claim.state === 'withdrawn') fail('申报已撤回', 'PRECONDITION');
      if (claim.state === 'approved' && !c.can?.(REBATE_SCOPES.approve)) fail('撤回已核准的退税申报须具备税务核准权限（tax:approve）', 'FORBIDDEN');
      if (liveReceipts(claim).length) fail('申报已有到账勾稽，请先冲回到账再撤回', 'PRECONDITION');
      claim.withdrawn = { at: c.now, actor: c.actorName, reason: text(p.reason, '撤回原因', true, 500) }; claim.state = 'withdrawn';
      for (const task of root.tasks || []) {
        if (task.kind === 'rebate-post-return-review:' + claim.id && !task.done) {
          task.done = true;
          task.doneAt = c.now;
          task.doneBy = c.actorName;
        }
      }
      event(root, c, claim.id, `撤回退税申报 ${claim.code}：${claim.withdrawn.reason}`);
      return { id: claim.id };
    }
  }
  return fail('未知退税操作');
}
