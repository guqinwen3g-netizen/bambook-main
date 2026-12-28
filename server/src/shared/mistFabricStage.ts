/**
 * Fabric staged outsourcing (P1-1): greige bought from a weaving mill is processed by a dyeing mill.
 * - A greige contract bought by weight records its kilograms per metre, so the dyer's input can be compared in length.
 * - A fabric processing contract may record the agreed processing loss (染整损耗). Dyers are paid on output metres.
 * Input = greige the order owner counted as accepted at the dyer; output = processed fabric returned on the contract.
 * Actual loss = (input − output) ÷ input. These are read facts only: no stock, cost or payable is created here.
 */
import { MistCommandError } from './mistWorkspacePure';
import type { MistState } from './mistWorkspace';
import type { FulfillmentPurchase } from './mistFulfillment';
import { deliveryContractId, isFabricStageMaterial, isFabricStageSource, materialDeliveryRows } from './mistInternalFabricRead';

/** intermediate: this processing step (e.g. weaving or dyeing before finishing) hands its output to the next processing contract. */
/** deliverTo: the processing supplier (dyer, finisher) that receives this greige or intermediate output (sup1). */
export type FabricStageTerms = { kgPerMetre?: number; lossPercent?: number; intermediate?: boolean; deliverToSupplierId?: string; deliverToSupplier?: string };
type StagePurchase = Pick<FulfillmentPurchase, 'domain' | 'kind' | 'materialKind' | 'unit'>;

const fail = (message: string): never => { throw new MistCommandError('VALIDATION', message, 422); };
const METRE = /^(米|m|metre|metres|meter|meters)$/i, YARD = /^(码|yd|yds|yard|yards)$/i, KILO = /^(公斤|千克|kg|kgs)$/i;
const unitKind = (unit: string): 'metre' | 'yard' | 'kilo' | null => { const u = unit.trim(); return METRE.test(u) ? 'metre' : YARD.test(u) ? 'yard' : KILO.test(u) ? 'kilo' : null; };
const round = (n: number, places = 4) => Math.round(n * 10 ** places) / 10 ** places;
const roundHalfUpDiv = (num: bigint, den: bigint): bigint => (num * BigInt(2) + den) / (den * BigInt(2));
function decimalToScale(value: number, places: number): bigint | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  const match = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(String(value));
  if (!match) return null;
  const intPart = match[1], fracPart = match[2] ?? '', exp = match[3] ? Number(match[3]) : 0;
  if (!Number.isSafeInteger(exp)) return null;
  const digits = (intPart + fracPart).replace(/^0+/, '') || '0';
  if (digits === '0') return BigInt(0);
  const shift = exp - fracPart.length + places;
  if (shift >= 0) {
    if (shift > 100) return null;
    return BigInt(digits) * BigInt('1' + '0'.repeat(shift));
  }
  const k = -shift;
  if (k > digits.length + 1) return BigInt(0);
  return roundHalfUpDiv(BigInt(digits), BigInt('1' + '0'.repeat(k)));
}
const decimal = (value: unknown, label: string, min: number, max: number, places: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || Math.abs(value * 10 ** places - Math.round(value * 10 ** places)) > 1e-6) fail(`${label}须在 ${min}–${max} 之间，最多 ${places} 位小数`);
  return value as number;
};
export const isFabricProcessing = (p: Pick<FulfillmentPurchase, 'domain' | 'kind'> | undefined) => p?.domain === 'fabric' && p.kind === 'processing';
export const fabricStageWeighed = (p: StagePurchase) => isFabricStageMaterial(p) && unitKind(p.unit) === 'kilo';

/** Only the terms that belong to this kind of contract are kept; anything else is a client error, not silently dropped. */
export function normalizeFabricStageTerms(p: StagePurchase, input: unknown, suppliers?: Array<{ id: string; name: string }>): FabricStageTerms | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['kgPerMetre', 'lossPercent', 'intermediate', 'deliverToSupplierId'].includes(key))) fail('工序约定格式无效');
  const value = input as Record<string, unknown>, terms: FabricStageTerms = {};
  if (value.kgPerMetre !== undefined) {
    if (!fabricStageWeighed(p)) fail('仅按公斤采购的坯布填写每米重量');
    terms.kgPerMetre = decimal(value.kgPerMetre, '每米坯布重量', 0.01, 10, 4);
  }
  if (value.lossPercent !== undefined) {
    if (!isFabricProcessing(p)) fail('仅面料加工单填写约定加工损耗');
    terms.lossPercent = decimal(value.lossPercent, '约定加工损耗', 0, 50, 2);
  }
  if (value.intermediate !== undefined) {
    if (typeof value.intermediate !== 'boolean') fail('前道加工标记格式无效');
    if (value.intermediate) { if (!isFabricProcessing(p)) fail('仅面料加工单可作为前道加工'); terms.intermediate = true; }
  }
  if (value.deliverToSupplierId !== undefined && value.deliverToSupplierId !== '') {
    if (!isFabricStageMaterial(p) && !terms.intermediate) fail('仅坯布采购或前道加工单指定收货加工厂');
    if (typeof value.deliverToSupplierId !== 'string') fail('收货加工厂无效');
    const supplier = suppliers?.find(s => s.id === value.deliverToSupplierId);
    if (!supplier) fail('收货加工厂不在供应商档案');
    terms.deliverToSupplierId = supplier!.id; terms.deliverToSupplier = supplier!.name;
  }
  return Object.keys(terms).length ? terms : undefined;
}
/** 仅提取允许重新提交给 normalizeFabricStageTerms 的白名单字段，剔除派生展示字段（如 deliverToSupplier）。 */
export function toFabricStageTermsInput(terms?: FabricStageTerms): Omit<FabricStageTerms, 'deliverToSupplier'> | undefined {
  if (!terms) return undefined;
  const out: Omit<FabricStageTerms, 'deliverToSupplier'> = {};
  if (terms.kgPerMetre !== undefined) out.kgPerMetre = terms.kgPerMetre;
  if (terms.lossPercent !== undefined) out.lossPercent = terms.lossPercent;
  if (terms.intermediate !== undefined) out.intermediate = terms.intermediate;
  if (terms.deliverToSupplierId !== undefined) out.deliverToSupplierId = terms.deliverToSupplierId;
  return Object.keys(out).length ? out : undefined;
}
/** One line for reviews and contract documents, e.g. "每米重量 0.72 公斤" or "约定加工损耗 5%". */
export function fabricStageTermsText(p: { stageTerms?: FabricStageTerms }): string {
  const t = p.stageTerms; if (!t) return '';
  return [t.intermediate && '前道加工，成品交下一道加工厂', t.kgPerMetre !== undefined && `每米重量 ${t.kgPerMetre} 公斤`, t.lossPercent !== undefined && `约定加工损耗 ${t.lossPercent}%（按出缸米数计费）`, t.deliverToSupplier && `交 ${t.deliverToSupplier} 收货加工`].filter(Boolean).join('；');
}
/** Submission gate: a weighed greige contract cannot be compared with dyed metres without its weight per metre. */
export function fabricStageSubmitProblem(p: FulfillmentPurchase): string {
  return fabricStageWeighed(p) && !p.stageTerms?.kgPerMetre ? '按公斤采购的坯布须填写每米重量（公斤/米）' : '';
}

/** Converts a quantity into the target length unit; weight needs the source contract's kilograms per metre. */
export function fabricLength(quantity: number, from: StagePurchase & { stageTerms?: FabricStageTerms }, toUnit: string): number | null {
  const source = unitKind(from.unit), target = unitKind(toUnit);
  if (!source || (target !== 'metre' && target !== 'yard')) return null;
  const metres = source === 'metre' ? quantity : source === 'yard' ? quantity * 0.9144 : from.stageTerms?.kgPerMetre ? quantity / from.stageTerms.kgPerMetre : null;
  if (metres === null) return null;
  return round(target === 'metre' ? metres : metres / 0.9144);
}

export type FabricStageInput = { purchaseId: string; code: string; supplier: string; accepted: number; unit: string; converted: number | null };
export type FabricStageBalance = {
  unit: string; inputs: FabricStageInput[]; input: number | null; output: number;
  lossPercent: number | null; agreedLossPercent?: number; overAllowance: boolean;
  /** 未二次舍入的真实超耗数量（4 位小数，按加工单位）；未超耗或无法核算时为 0。 */
  overQuantity: number;
  outputExceedsInput: boolean;
  /** Greige needed for the contract quantity at the agreed loss, in the contract unit. */
  plannedInput: number | null;
  /**
   * P1-1 损耗成本：实际损耗的来料货值（投入 − 产出，按来料单价），以及超出约定损耗部分的扣款建议金额。
   * 只在来料都折算得出、币种与加工单一致时计算；否则为 null（跨币种不折算）。
   */
  lossCost: { currency: string; amount: number; overAmount: number; overQuantity: number } | null;
};
/** Null when the purchase is not a fabric processing contract. */
export function fabricStageBalance(root: MistState, processingId: string): FabricStageBalance | null {
  const contract = root.fulfillment?.purchases.find(p => p.id === processingId);
  if (!contract || !isFabricProcessing(contract)) return null;
  const totals4 = new Map<string, bigint>();
  for (const row of materialDeliveryRows(root)) {
    if (deliveryContractId(root, row.delivery) !== contract.id) continue;
    const source = root.fulfillment.purchases.find(p => p.id === row.purchaseId);
    if (!isFabricStageSource(source)) continue;
    const rawAccepted = typeof row.accepted === 'number'
      ? row.accepted
      : (typeof row.accepted === 'string' && /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(row.accepted.trim()) ? Number(row.accepted.trim()) : NaN);
    if (!Number.isFinite(rawAccepted) || rawAccepted < 0) {
      throw new MistCommandError('DATA_INVALID', '来料实收数量无效', 422);
    }
    const accepted4 = decimalToScale(rawAccepted, 4);
    if (accepted4 === null) {
      throw new MistCommandError('DATA_INVALID', '来料实收数量无效', 422);
    }
    totals4.set(source!.id, (totals4.get(source!.id) || BigInt(0)) + accepted4);
  }
  const inputs: FabricStageInput[] = [...totals4].map(([id, accepted4]) => {
    const source = root.fulfillment.purchases.find(p => p.id === id)!;
    const accepted = Number(accepted4) / 10000;
    return { purchaseId: id, code: source.code, supplier: source.supplier, accepted, unit: source.unit, converted: fabricLength(accepted, source, contract.unit) };
  });
  let input4: bigint | null = BigInt(0);
  for (const row of inputs) {
    if (row.converted === null) { input4 = null; break; }
    const converted4 = decimalToScale(row.converted, 4);
    if (converted4 === null) { input4 = null; break; }
    input4 += converted4;
  }
  const input = input4 === null ? null : Number(input4) / 10000;
  const output4 = decimalToScale(contract.received, 4) ?? BigInt(0);
  const output = Number(output4) / 10000;
  const agreed = contract.stageTerms?.lossPercent;
  const agreed2 = agreed !== undefined ? decimalToScale(agreed, 2) : null;
  // Output above input is a counting or recording error, never a negative loss.
  const hasValidLoss = input4 !== null && input4 > BigInt(0) && output4 > BigInt(0) && output4 <= input4;
  const lost4 = hasValidLoss ? input4! - output4 : BigInt(0);
  const lossPercent = hasValidLoss ? Number(roundHalfUpDiv(lost4 * BigInt(10000), input4!)) / 100 : null;
  const contractQty4 = decimalToScale(contract.quantity, 4);
  const plannedInput = agreed2 !== null && agreed2 < BigInt(10000) && contractQty4 !== null && unitKind(contract.unit)
    ? Number(roundHalfUpDiv(contractQty4 * BigInt(100), BigInt(10000) - agreed2)) / 100
    : null;
  const allowed8 = hasValidLoss && agreed2 !== null ? input4! * agreed2 : null;
  const lost8 = lost4 * BigInt(10000);
  const over8 = allowed8 !== null && lost8 > allowed8 ? lost8 - allowed8 : BigInt(0);
  const overAllowance = hasValidLoss && agreed2 !== null && over8 > BigInt(0);
  const overQuantity = over8 > BigInt(0) ? Number(roundHalfUpDiv(over8, BigInt(10000))) / 10000 : 0;
  // 来料按投入占比的加权单价（每加工单位）；直接以未二次舍入的真实超耗量核定超耗米数与扣款金额。
  let lossCost: FabricStageBalance['lossCost'] = null;
  const sources = inputs.map(row => ({ row, po: root.fulfillment.purchases.find(p => p.id === row.purchaseId)! }));
  if (hasValidLoss && !contract.priceMasked && sources.length && sources.every(x => !x.po.priceMasked && x.po.price > 0 && x.row.converted && x.row.converted > 0 && x.po.currency === contract.currency)) {
    let value8 = BigInt(0);
    let validPrices = true;
    for (const x of sources) {
      const acc4 = decimalToScale(x.row.accepted, 4);
      const price4 = decimalToScale(x.po.price, 4);
      if (acc4 === null || price4 === null) { validPrices = false; break; }
      value8 += acc4 * price4;
    }
    if (validPrices) {
      const amountMinor = roundHalfUpDiv(lost4 * value8, input4! * BigInt(1000000));
      const overAmountMinor = over8 > BigInt(0) ? roundHalfUpDiv(over8 * value8, input4! * BigInt('10000000000')) : BigInt(0);
      lossCost = {
        currency: contract.currency,
        amount: Number(amountMinor) / 100,
        overAmount: Number(overAmountMinor) / 100,
        overQuantity,
      };
    }
  }
  return { unit: contract.unit, inputs, input, output, lossPercent, ...(agreed !== undefined ? { agreedLossPercent: agreed } : {}),
    overAllowance, overQuantity, outputExceedsInput: input4 !== null && output4 > input4, plannedInput, lossCost };
}

/**
 * Both directions of the greige → processing link (sup2): for a greige or intermediate contract, the processing contracts it
 * feeds (named receiver, or actually delivered to); for a processing contract, the greige / intermediate contracts feeding it.
 */
export function fabricStageLinks(root: MistState, purchaseId: string): { feeds: FulfillmentPurchase[]; fedBy: FulfillmentPurchase[] } {
  const all = root.fulfillment?.purchases || [], p = all.find(x => x.id === purchaseId);
  if (!p) return { feeds: [], fedBy: [] };
  const delivered = (from: string, to: string) => materialDeliveryRows(root).some(r => r.purchaseId === from && deliveryContractId(root, r.delivery) === to);
  const sameLine = (x: FulfillmentPurchase) => x.orderId === p.orderId && x.lineId === p.lineId && x.state !== 'cancelled' && x.id !== p.id;
  const feeds = isFabricStageSource(p) ? all.filter(x => sameLine(x) && isFabricProcessing(x) && (delivered(p.id, x.id) || !!p.stageTerms?.deliverToSupplierId && x.supplierId === p.stageTerms.deliverToSupplierId)) : [];
  const fedBy = isFabricProcessing(p) ? all.filter(x => sameLine(x) && isFabricStageSource(x) && (delivered(x.id, p.id) || x.stageTerms?.deliverToSupplierId === p.supplierId)) : [];
  return { feeds, fedBy };
}
