/**
 * 通用可配置面料工艺核价引擎（纯确定性计算，零外部依赖、零硬编码真实工厂数据）。
 * - 所有金额与占比按四位小数定点整数（BigInt）计算，消除 IEEE 754 浮点漂移；
 * - 明细保留 4 位小数，最终含税出厂价与供应商偏差保留 2 位小数（half-up）。
 */

import { isCalendarDay } from './mistBusinessClock';

export class FabricCostError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = 'FabricCostError';
  }
}

export type FabricCostMaterial = {
  id: string;
  name: string;
  spec?: string;
  fiberKey: string;
  isSpecialFiber?: boolean;
  pricePerKg: number;
  currency: 'CNY';
  note?: string;
  updatedAt: string;
  updatedBy: string;
  costCatalogRedacted?: boolean;
};

export type FabricCostMaterialInput = {
  id?: string;
  name: string;
  spec?: string;
  fiberKey: string;
  isSpecialFiber?: boolean;
  pricePerKg: number;
  note?: string;
};

export type FabricCostColorCondition = {
  minColors?: number;
  maxColors?: number;
};

export type FabricCostOrderTier = {
  id: string;
  label: string;
  colorCondition: FabricCostColorCondition;
  minMeters: number;
  maxMeters?: number | null;
  maxMetersExclusive?: boolean;
  processingAdjustment: number;
  normalYieldFactor: number;
  specialDefaultYieldFactor?: number;
  specialFiberYieldFactors?: Record<string, number>;
};

export type FabricCostYarnCountTier = {
  yarnCount: number;
  highTierFee: number;
  blendTierFee: number;
};

export type FabricCostBaseFeeMatrix = {
  primaryFiberThreshold: number;
  primaryFiberKeys: string[];
  yarnCountTiers: FabricCostYarnCountTier[];
};

export type FabricCostLightWeightStep = {
  stepGsm: number;
  deltaPerStep: number;
  maxDiscount?: number;
};

export type FabricCostLightTier = {
  minGsm?: number | null;
  maxGsm: number;
  feeDelta: number;
};

export type FabricCostHeavyTier = {
  minGsm: number;
  maxGsm?: number | null;
  feeDelta: number;
};

export type FabricCostWeightRules = {
  baseMinGsm: number;
  baseMaxGsm: number;
  lightWeightStep?: FabricCostLightWeightStep;
  lightTiers?: FabricCostLightTier[];
  heavyTiers: FabricCostHeavyTier[];
  manualReviewAboveGsm?: number;
};

export type FabricCostSeriesAddon = {
  id: string;
  name: string;
  feePerMeter: number;
};

export type FabricCostSpecialBlendTier = {
  ratioPercent: number;
  feeDelta: number;
};

export type FabricCostSpecialBlendRule = {
  id: string;
  name: string;
  primaryFiberKey: string;
  secondaryFiberKey: string;
  tiers: FabricCostSpecialBlendTier[];
};

export type FabricCostFinishAddon = {
  id: string;
  name: string;
  kind: 'fixed' | 'percent';
  feePerMeter?: number;
  percent?: number;
  requiresBackingMaterialPrice?: boolean;
};

export type FabricCostStandard = {
  id: string;
  supplierId?: string;
  supplierName: string;
  version: number;
  active: boolean;
  effectiveFrom: string;
  note?: string;
  orderTiers: FabricCostOrderTier[];
  baseFeeMatrix: FabricCostBaseFeeMatrix;
  weightRules: FabricCostWeightRules;
  selvedgeTextFee?: number;
  seriesAddons: FabricCostSeriesAddon[];
  specialBlendAddons: FabricCostSpecialBlendRule[];
  finishAddons: FabricCostFinishAddon[];
  updatedAt: string;
  updatedBy: string;
  costCatalogRedacted?: boolean;
};

export type FabricCostStandardInput = Omit<FabricCostStandard, 'id' | 'version' | 'updatedAt' | 'updatedBy'> & {
  id?: string;
  version?: number;
};

export type FabricCostFiberInput = {
  materialId?: string;
  fiberKey: string;
  label?: string;
  ratioPercent: number;
  overridePricePerKg?: number;
  isSpecialFiber?: boolean;
};

export type FabricCostCustomSpecialAddon = {
  name: string;
  feePerMeter: number;
};

export type FabricCostCalcInput = {
  meterWeightGsm: number;
  yarnCount: number;
  colorCount: number;
  orderMeters: number;
  compositions: FabricCostFiberInput[];
  hasSelvedgeText?: boolean;
  seriesAddonId?: string;
  finishAddonIds?: string[];
  backingMaterialPrice?: number;
  finishAddonBackingPrices?: Record<string, number>;
  customSpecialAddons?: FabricCostCustomSpecialAddon[];
  supplierQuoteCny?: number;
};

export type FabricCostRawMaterialLine = {
  materialId?: string;
  fiberKey: string;
  label: string;
  ratioPercent: number;
  pricePerKg: number;
  priceSource: 'override' | 'material_table';
  yieldFactor: number;
  yieldSource: 'special_key' | 'special_default' | 'normal';
  costPerMeterCny: number;
};

export type FabricCostQuoteComparison = {
  supplierQuoteCny: number;
  finalPriceCny: number;
  deviationAmount: number;
  deviationPercent: number;
  status: 'higher' | 'lower' | 'aligned';
  label: string;
};

export type FabricCostCalcResult = {
  standardId: string;
  standardName: string;
  standardVersion: number;
  primaryFiberRatioPercent: number;
  baseFeeTierKind: 'high' | 'blend';
  rawMaterialLines: FabricCostRawMaterialLine[];
  rawMaterialCostCny: number;
  baseProcessingFee: number;
  orderTierAdjustment: number;
  weightAdjustment: number;
  selvedgeFee: number;
  seriesFee: number;
  matchedSeriesAddon?: { id: string; name: string; feePerMeter: number };
  specialBlendFee: number;
  specialBlendDetails: Array<{
    ruleId: string;
    name: string;
    secondaryFiberKey: string;
    secondaryRatioPercent: number;
    matchedRatioPercent: number;
    exactMatch: boolean;
    feePerMeter: number;
  }>;
  fixedFinishFees: Array<{ id: string; name: string; feePerMeter: number }>;
  fixedFinishTotal: number;
  customSpecialFees: Array<{ name: string; feePerMeter: number }>;
  customSpecialTotal: number;
  totalProcessingFeeCny: number;
  baseExFactoryPriceCny: number;
  percentFinishFees: Array<{
    id: string;
    name: string;
    percent: number;
    backingMaterialPrice: number;
    feePerMeter: number;
  }>;
  percentFinishTotal: number;
  finalExFactoryPriceCnyExact: number;
  finalExFactoryPriceCny: number;
  matchedOrderTier: {
    id: string;
    label: string;
    processingAdjustment: number;
    normalYieldFactor: number;
  };
  matchedYarnTier: {
    inputYarnCount: number;
    matchedYarnCount: number;
    exactMatch: boolean;
    cappedAtMax: boolean;
    tierKind: 'high' | 'blend';
    fee: number;
  };
  notices: string[];
  needsManualReview: boolean;
  reviewReasons: string[];
  quoteComparison?: FabricCostQuoteComparison;
  costBreakdownMasked?: boolean;
};

export type FabricCostSnapshot = {
  id: string;
  code: string;
  standardId: string;
  standardName: string;
  standardVersion: number;
  supplierId?: string;
  fabricName?: string;
  input: FabricCostCalcInput;
  result: FabricCostCalcResult;
  note?: string;
  createdAt: string;
  createdBy: string;
  createdById: string;
};

const SCALE4 = BigInt(10000);
const RATIO_SUM_TARGET4 = BigInt(1000000); // 100.0000%
const RATIO_TOLERANCE4 = BigInt(100); // 0.0100%
const RAW_LINE_DIVISOR = BigInt('100000000000000000'); // 1000 * 100 * 10^12
const PERCENT_DIVISOR = BigInt(1000000); // 100 * 10^4
const MAX_SAFE_ABS = 1_000_000_000;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const RESERVED_FIBER_KEYS = new Set([
  'constructor',
  'prototype',
  '__proto__',
  'tostring',
  'valueof',
  'hasownproperty',
  'isprototypeof',
  'propertyisenumerable',
  'tolocalestring',
  '__definegetter__',
  '__definesetter__',
  '__lookupgetter__',
  '__lookupsetter__',
]);
const MAX_ORDER_TIERS = 100;
const MAX_YARN_COUNT_TIERS = 100;
const MAX_COMPOSITIONS = 30;
const MAX_PRIMARY_FIBER_KEYS = 50;
const MAX_SPECIAL_FIBER_YIELD_FACTORS = 50;
const MAX_WEIGHT_TIERS = 50;
const MAX_SERIES_ADDONS = 100;
const MAX_SPECIAL_BLEND_ADDONS = 50;
const MAX_SPECIAL_BLEND_TIERS = 50;
const MAX_FINISH_ADDONS = 100;
const MAX_FINISH_ADDON_IDS = 50;
const MAX_CUSTOM_SPECIAL_ADDONS = 30;

function assertMaxLength(count: number, max: number, label: string): void {
  if (count > max) {
    fail(`${label}数量超出上限（最多 ${max} 项）`);
  }
}

function fail(message: string, code = 'VALIDATION'): never {
  throw new FabricCostError(code, message);
}

function optionalBool(v: unknown, label: string): boolean | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'boolean') {
    fail(`${label}须为布尔值`);
  }
  return v;
}

function cleanText(v: unknown, label: string, required = true, max = 200): string {
  if (typeof v !== 'string' || v.length > max || (required && !v.trim())) {
    fail(`${label}未填写或格式无效`);
  }
  return v.trim();
}

function cleanFiberKey(v: unknown, label = '纤维归类键'): string {
  const key = cleanText(v, label, true, 64).toLowerCase();
  if (RESERVED_FIBER_KEYS.has(key)) {
    fail(`${label}不能使用保留关键字（${key}）`);
  }
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(key)) {
    fail(`${label}须由字母、数字、下划线或短横线组成`);
  }
  return key;
}

function parseDec4(
  v: unknown,
  label: string,
  opts: { allowNegative?: boolean; allowZero?: boolean; max?: number } = {},
): bigint {
  const { allowNegative = false, allowZero = true, max = MAX_SAFE_ABS } = opts;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    fail(`${label}须为有效数字`);
  }
  if (!allowNegative && v < 0) fail(`${label}不能为负数`);
  if (!allowZero && v === 0) fail(`${label}必须大于零`);
  if (Math.abs(v) > max) fail(`${label}超出允许范围`);
  const raw = String(v);
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!match) fail(`${label}须为有效数字`);
  const negative = match[1] === '-';
  const intPart = match[2];
  const fracPart = match[3] ?? '';
  const exp = match[4] ? Number(match[4]) : 0;
  if (!Number.isSafeInteger(exp)) fail(`${label}超出允许范围`);
  const digits = (intPart + fracPart).replace(/^0+/, '') || '0';
  if (digits === '0') return BigInt(0);
  const shift = exp - fracPart.length + 4;
  let scaled: bigint;
  if (shift >= 0) {
    if (shift > 100) fail(`${label}超出允许范围`);
    scaled = BigInt(digits) * BigInt(10) ** BigInt(shift);
  } else {
    const k = -shift;
    if (k > digits.length || /[^0]/.test(digits.slice(-k))) {
      fail(`${label}最多支持四位小数`);
    }
    scaled = BigInt(digits.slice(0, -k));
  }
  return negative ? -scaled : scaled;
}

function parsePositiveInt(v: unknown, label: string, max = 1_000_000): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0 || v > max) {
    fail(`${label}须为正整数`);
  }
  return v;
}

function roundHalfUpDiv(num: bigint, den: bigint): bigint {
  if (den <= BigInt(0)) fail('除数必须大于零');
  if (num >= BigInt(0)) {
    return (num + den / BigInt(2)) / den;
  }
  return -((-num + den / BigInt(2)) / den);
}

function assertSafeBigIntNumber(v: bigint, label = '计算结果'): void {
  const abs = v < BigInt(0) ? -v : v;
  if (abs > MAX_SAFE_BIGINT) {
    fail(`${label}超出安全数值范围`);
  }
}

function fromDec4(v: bigint, label = '计算结果'): number {
  assertSafeBigIntNumber(v, label);
  return Number(v) / 10000;
}

function round2FromDec4(v: bigint, label = '计算结果'): number {
  const cents = roundHalfUpDiv(v, BigInt(100));
  assertSafeBigIntNumber(cents, label);
  return Number(cents) / 100;
}

function cleanDate(v: unknown, label: string): string {
  const s = cleanText(v, label, true, 20);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    fail(`${label}须为 YYYY-MM-DD 格式的有效日期`);
  }
  if (!isCalendarDay(s)) {
    fail(`${label}不是有效的日历日期`);
  }
  return s;
}

export function normalizeFabricCostMaterialInput(raw: FabricCostMaterialInput): Omit<FabricCostMaterial, 'id' | 'updatedAt' | 'updatedBy'> & { id?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('原料参考价数据无效');
  const price4 = parseDec4(raw.pricePerKg, '原料含税单价', { allowNegative: false, allowZero: false });
  const isSpecialFiber = optionalBool(raw.isSpecialFiber, '特种纤维标记');
  const spec = raw.spec !== undefined && raw.spec !== null ? cleanText(raw.spec, '原料规格', false, 120) : '';
  const note = raw.note !== undefined && raw.note !== null ? cleanText(raw.note, '备注', false, 500) : '';
  return {
    ...(raw.id ? { id: cleanText(raw.id, '原料编号', true, 120) } : {}),
    name: cleanText(raw.name, '原料名称', true, 120),
    ...(spec ? { spec } : {}),
    fiberKey: cleanFiberKey(raw.fiberKey, '纤维归类键'),
    ...(isSpecialFiber ? { isSpecialFiber: true } : {}),
    pricePerKg: fromDec4(price4),
    currency: 'CNY',
    ...(note ? { note } : {}),
  };
}

export function normalizeFabricCostStandardInput(raw: FabricCostStandardInput): Omit<FabricCostStandard, 'id' | 'version' | 'updatedAt' | 'updatedBy'> & { id?: string; version?: number } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('核价标准数据无效');
  const supplierName = cleanText(raw.supplierName, '核价标准名称', true, 160);
  const supplierId = raw.supplierId ? cleanText(raw.supplierId, '供应商编号', false, 120) : '';
  const effectiveFrom = cleanDate(raw.effectiveFrom, '生效日期');
  const note = raw.note !== undefined && raw.note !== null ? cleanText(raw.note, '备注', false, 1000) : '';
  if (typeof raw.active !== 'boolean') fail('启用状态无效');

  if (!Array.isArray(raw.orderTiers) || !raw.orderTiers.length || raw.orderTiers.length > MAX_ORDER_TIERS) {
    fail('请至少配置 1 条颜色/米数阶梯规则');
  }
  const seenTierIds = new Set<string>();
  const parsedOrderRanges: Array<{
    label: string;
    minC: number;
    maxC: number;
    minM4: bigint;
    maxM4: bigint | null;
    maxExcl: boolean;
  }> = [];
  const orderTiers: FabricCostOrderTier[] = raw.orderTiers.map((tier, idx) => {
    if (!tier || typeof tier !== 'object' || Array.isArray(tier)) fail(`第 ${idx + 1} 条颜色/米数阶梯格式无效`);
    const id = cleanText(tier.id || `tier-${idx + 1}`, '阶梯编号', true, 80);
    if (seenTierIds.has(id)) fail(`阶梯编号 ${id} 重复`);
    seenTierIds.add(id);
    const label = cleanText(tier.label, '阶梯名称', true, 120);
    const cond = tier.colorCondition ?? {};
    if (typeof cond !== 'object' || Array.isArray(cond)) fail(`阶梯「${label}」的颜色条件格式无效`);
    const minColors = cond.minColors !== undefined && cond.minColors !== null ? parsePositiveInt(cond.minColors, `阶梯「${label}」最少颜色数`) : undefined;
    const maxColors = cond.maxColors !== undefined && cond.maxColors !== null ? parsePositiveInt(cond.maxColors, `阶梯「${label}」最多颜色数`) : undefined;
    if (minColors !== undefined && maxColors !== undefined && minColors > maxColors) {
      fail(`阶梯「${label}」的最少颜色数不能大于最多颜色数`);
    }
    const minMeters4 = parseDec4(tier.minMeters, `阶梯「${label}」最小米数`, { allowNegative: false, allowZero: true });
    const maxMetersExclusive = optionalBool(tier.maxMetersExclusive, `阶梯「${label}」上限不含标记`);
    let maxMeters4: bigint | null = null;
    let maxMeters: number | null | undefined = undefined;
    if (tier.maxMeters !== undefined && tier.maxMeters !== null) {
      maxMeters4 = parseDec4(tier.maxMeters, `阶梯「${label}」最大米数`, { allowNegative: false, allowZero: false });
      if (maxMeters4 < minMeters4) fail(`阶梯「${label}」的最大米数不能小于最小米数`);
      if (maxMetersExclusive && maxMeters4 === minMeters4) {
        fail(`阶梯「${label}」为不包含上限的空区间（最小米数等于最大米数）`);
      }
      maxMeters = fromDec4(maxMeters4);
    }
    const adj4 = parseDec4(tier.processingAdjustment, `阶梯「${label}」工费调整`, { allowNegative: true, allowZero: true });
    const normalYield4 = parseDec4(tier.normalYieldFactor, `阶梯「${label}」常规用毛率`, { allowNegative: false, allowZero: false, max: 10 });
    const specialDefaultYieldFactor = tier.specialDefaultYieldFactor !== undefined && tier.specialDefaultYieldFactor !== null
      ? fromDec4(parseDec4(tier.specialDefaultYieldFactor, `阶梯「${label}」默认特种纤维用毛率`, { allowNegative: false, allowZero: false, max: 10 }))
      : undefined;
    let specialFiberYieldFactors: Record<string, number> | undefined;
    if (tier.specialFiberYieldFactors && typeof tier.specialFiberYieldFactors === 'object' && !Array.isArray(tier.specialFiberYieldFactors)) {
      const entries = Object.entries(tier.specialFiberYieldFactors);
      assertMaxLength(entries.length, MAX_SPECIAL_FIBER_YIELD_FACTORS, `阶梯「${label}」特种纤维用毛率`);
      if (entries.length) {
        specialFiberYieldFactors = {};
        for (const [k, val] of entries) {
          const fk = cleanFiberKey(k, `阶梯「${label}」特种纤维键`);
          specialFiberYieldFactors[fk] = fromDec4(parseDec4(val, `阶梯「${label}」特种纤维 ${fk} 用毛率`, { allowNegative: false, allowZero: false, max: 10 }));
        }
      }
    }
    parsedOrderRanges.push({
      label,
      minC: minColors ?? 1,
      maxC: maxColors ?? Number.POSITIVE_INFINITY,
      minM4: minMeters4,
      maxM4: maxMeters4,
      maxExcl: maxMetersExclusive === true,
    });
    return {
      id,
      label,
      colorCondition: {
        ...(minColors !== undefined ? { minColors } : {}),
        ...(maxColors !== undefined ? { maxColors } : {}),
      },
      minMeters: fromDec4(minMeters4),
      ...(maxMeters !== undefined ? { maxMeters } : {}),
      ...(maxMetersExclusive ? { maxMetersExclusive: true } : {}),
      processingAdjustment: fromDec4(adj4),
      normalYieldFactor: fromDec4(normalYield4),
      ...(specialDefaultYieldFactor !== undefined ? { specialDefaultYieldFactor } : {}),
      ...(specialFiberYieldFactors ? { specialFiberYieldFactors } : {}),
    };
  });
  for (let i = 0; i < parsedOrderRanges.length; i++) {
    const a = parsedOrderRanges[i];
    for (let j = i + 1; j < parsedOrderRanges.length; j++) {
      const b = parsedOrderRanges[j];
      if (!(a.minC <= b.maxC && b.minC <= a.maxC)) continue;
      const aStartsBeforeBEnds = b.maxM4 === null || a.minM4 < b.maxM4 || (a.minM4 === b.maxM4 && !b.maxExcl);
      const bStartsBeforeAEnds = a.maxM4 === null || b.minM4 < a.maxM4 || (b.minM4 === a.maxM4 && !a.maxExcl);
      if (aStartsBeforeBEnds && bStartsBeforeAEnds) {
        fail(`颜色/米数阶梯区间存在重叠（「${a.label}」与「${b.label}」）`);
      }
    }
  }

  if (!raw.baseFeeMatrix || typeof raw.baseFeeMatrix !== 'object' || Array.isArray(raw.baseFeeMatrix)) {
    fail('基础工费矩阵格式无效');
  }
  const threshold4 = parseDec4(raw.baseFeeMatrix.primaryFiberThreshold, '主纤维占比分档阈值', { allowNegative: false, allowZero: true, max: 100 });
  if (!Array.isArray(raw.baseFeeMatrix.primaryFiberKeys) || !raw.baseFeeMatrix.primaryFiberKeys.length) {
    fail('请至少配置 1 个主纤维归类键');
  }
  assertMaxLength(raw.baseFeeMatrix.primaryFiberKeys.length, MAX_PRIMARY_FIBER_KEYS, '主纤维归类键');
  const primaryFiberKeys = [...new Set(raw.baseFeeMatrix.primaryFiberKeys.map(k => cleanFiberKey(k, '主纤维归类键')))];
  if (!Array.isArray(raw.baseFeeMatrix.yarnCountTiers) || !raw.baseFeeMatrix.yarnCountTiers.length || raw.baseFeeMatrix.yarnCountTiers.length > MAX_YARN_COUNT_TIERS) {
    fail('请至少配置 1 档纱支基础工费');
  }
  const yarnCountTiers = raw.baseFeeMatrix.yarnCountTiers.map((t, idx) => {
    if (!t || typeof t !== 'object' || Array.isArray(t)) fail(`第 ${idx + 1} 档纱支工费格式无效`);
    return {
      yarnCount: fromDec4(parseDec4(t.yarnCount, `第 ${idx + 1} 档纱支`, { allowNegative: false, allowZero: false })),
      highTierFee: fromDec4(parseDec4(t.highTierFee, `第 ${idx + 1} 档高档基础工费`, { allowNegative: false, allowZero: true })),
      blendTierFee: fromDec4(parseDec4(t.blendTierFee, `第 ${idx + 1} 档混纺档基础工费`, { allowNegative: false, allowZero: true })),
    };
  }).sort((a, b) => a.yarnCount - b.yarnCount);
  for (let i = 1; i < yarnCountTiers.length; i++) {
    if (yarnCountTiers[i].yarnCount === yarnCountTiers[i - 1].yarnCount) {
      fail(`纱支档位 ${yarnCountTiers[i].yarnCount} 重复`);
    }
  }

  if (!raw.weightRules || typeof raw.weightRules !== 'object' || Array.isArray(raw.weightRules)) {
    fail('克重规则格式无效');
  }
  const baseMinGsm4 = parseDec4(raw.weightRules.baseMinGsm, '基准最小米克重', { allowNegative: false, allowZero: false });
  const baseMaxGsm4 = parseDec4(raw.weightRules.baseMaxGsm, '基准最大米克重', { allowNegative: false, allowZero: false });
  if (baseMaxGsm4 < baseMinGsm4) fail('基准最大米克重不能小于最小米克重');

  let lightWeightStep: FabricCostLightWeightStep | undefined;
  if (raw.weightRules.lightWeightStep) {
    const s = raw.weightRules.lightWeightStep;
    if (typeof s !== 'object' || Array.isArray(s)) fail('轻克重步长配置格式无效');
    const stepGsm4 = parseDec4(s.stepGsm, '轻克重步长', { allowNegative: false, allowZero: false });
    const deltaPerStep4 = parseDec4(s.deltaPerStep, '轻克重每档调价', { allowNegative: true, allowZero: true });
    if (deltaPerStep4 > BigInt(0)) fail('轻克重每档调价须小于或等于 0（负数表示减费）');
    const maxDiscount = s.maxDiscount !== undefined && s.maxDiscount !== null
      ? fromDec4(parseDec4(s.maxDiscount, '轻克重最大减费上限', { allowNegative: false, allowZero: true }))
      : undefined;
    lightWeightStep = {
      stepGsm: fromDec4(stepGsm4),
      deltaPerStep: fromDec4(deltaPerStep4),
      ...(maxDiscount !== undefined ? { maxDiscount } : {}),
    };
  }

  let lightTiers: FabricCostLightTier[] | undefined;
  if (raw.weightRules.lightTiers !== undefined && raw.weightRules.lightTiers !== null && !Array.isArray(raw.weightRules.lightTiers)) {
    fail('轻克重档位配置格式无效');
  }
  if (Array.isArray(raw.weightRules.lightTiers) && raw.weightRules.lightTiers.length) {
    assertMaxLength(raw.weightRules.lightTiers.length, MAX_WEIGHT_TIERS, '轻克重档位');
    const parsedLightRanges: Array<{ min4: bigint | null; max4: bigint; label: string }> = [];
    lightTiers = raw.weightRules.lightTiers.map((t, idx) => {
      if (!t || typeof t !== 'object' || Array.isArray(t)) fail(`轻克重第 ${idx + 1} 档格式无效`);
      const maxGsm4 = parseDec4(t.maxGsm, `轻克重第 ${idx + 1} 档上限`, { allowNegative: false, allowZero: false });
      if (maxGsm4 > baseMinGsm4) {
        fail(`轻克重第 ${idx + 1} 档上限不能大于基准最小米克重（${fromDec4(baseMinGsm4)} g/m）`);
      }
      let minGsm4: bigint | null = null;
      let minGsm: number | undefined;
      if (t.minGsm !== undefined && t.minGsm !== null) {
        minGsm4 = parseDec4(t.minGsm, `轻克重第 ${idx + 1} 档下限`, { allowNegative: false, allowZero: true });
        if (minGsm4 > maxGsm4) fail(`轻克重第 ${idx + 1} 档下限不能大于上限`);
        minGsm = fromDec4(minGsm4);
      }
      const feeDelta4 = parseDec4(t.feeDelta, `轻克重第 ${idx + 1} 档调价`, { allowNegative: true, allowZero: true });
      if (feeDelta4 > BigInt(0)) fail(`轻克重第 ${idx + 1} 档调价须小于或等于 0（负数表示减费）`);
      const maxGsmNum = fromDec4(maxGsm4);
      parsedLightRanges.push({
        min4: minGsm4,
        max4: maxGsm4,
        label: minGsm !== undefined ? `${minGsm}–${maxGsmNum} g/m` : `≤${maxGsmNum} g/m`,
      });
      return { ...(minGsm !== undefined ? { minGsm } : {}), maxGsm: maxGsmNum, feeDelta: fromDec4(feeDelta4) };
    }).sort((a, b) => a.maxGsm - b.maxGsm);
    parsedLightRanges.sort((a, b) => {
      const am = a.min4 ?? BigInt(-1);
      const bm = b.min4 ?? BigInt(-1);
      if (am !== bm) return am < bm ? -1 : 1;
      return a.max4 < b.max4 ? -1 : a.max4 > b.max4 ? 1 : 0;
    });
    for (let i = 1; i < parsedLightRanges.length; i++) {
      const prev = parsedLightRanges[i - 1];
      const curr = parsedLightRanges[i];
      if (curr.min4 === null || curr.min4 <= prev.max4) {
        fail(`轻克重档位区间存在重叠（${prev.label} 与 ${curr.label}）`);
      }
    }
  }

  if (raw.weightRules.heavyTiers !== undefined && raw.weightRules.heavyTiers !== null && !Array.isArray(raw.weightRules.heavyTiers)) {
    fail('重克重档位配置格式无效');
  }
  const rawHeavyTiers = Array.isArray(raw.weightRules.heavyTiers) ? raw.weightRules.heavyTiers : [];
  assertMaxLength(rawHeavyTiers.length, MAX_WEIGHT_TIERS, '重克重档位');
  const parsedHeavyRanges: Array<{ min4: bigint; max4: bigint | null; label: string }> = [];
  const heavyTiers: FabricCostHeavyTier[] = rawHeavyTiers.map((t, idx) => {
    if (!t || typeof t !== 'object' || Array.isArray(t)) fail(`重克重第 ${idx + 1} 档格式无效`);
    const minGsm4 = parseDec4(t.minGsm, `重克重第 ${idx + 1} 档下限`, { allowNegative: false, allowZero: false });
    if (minGsm4 < baseMaxGsm4) {
      fail(`重克重第 ${idx + 1} 档下限不能小于基准最大米克重（${fromDec4(baseMaxGsm4)} g/m）`);
    }
    let maxGsm4: bigint | null = null;
    let maxGsm: number | undefined;
    if (t.maxGsm !== undefined && t.maxGsm !== null) {
      maxGsm4 = parseDec4(t.maxGsm, `重克重第 ${idx + 1} 档上限`, { allowNegative: false, allowZero: false });
      if (maxGsm4 < minGsm4) fail(`重克重第 ${idx + 1} 档上限不能小于下限`);
      maxGsm = fromDec4(maxGsm4);
    }
    const feeDelta4 = parseDec4(t.feeDelta, `重克重第 ${idx + 1} 档加价`, { allowNegative: false, allowZero: true });
    const minGsmNum = fromDec4(minGsm4);
    parsedHeavyRanges.push({
      min4: minGsm4,
      max4: maxGsm4,
      label: maxGsm !== undefined ? `${minGsmNum}–${maxGsm} g/m` : `≥${minGsmNum} g/m`,
    });
    return { minGsm: minGsmNum, ...(maxGsm !== undefined ? { maxGsm } : {}), feeDelta: fromDec4(feeDelta4) };
  }).sort((a, b) => a.minGsm - b.minGsm);
  parsedHeavyRanges.sort((a, b) => {
    if (a.min4 !== b.min4) return a.min4 < b.min4 ? -1 : 1;
    if (a.max4 === b.max4) return 0;
    if (a.max4 === null) return 1;
    if (b.max4 === null) return -1;
    return a.max4 < b.max4 ? -1 : 1;
  });
  for (let i = 1; i < parsedHeavyRanges.length; i++) {
    const prev = parsedHeavyRanges[i - 1];
    const curr = parsedHeavyRanges[i];
    if (prev.max4 === null || curr.min4 <= prev.max4) {
      fail(`重克重档位区间存在重叠（${prev.label} 与 ${curr.label}）`);
    }
  }

  const manualReviewAboveGsm = raw.weightRules.manualReviewAboveGsm !== undefined && raw.weightRules.manualReviewAboveGsm !== null
    ? fromDec4(parseDec4(raw.weightRules.manualReviewAboveGsm, '超重人工复核阈值', { allowNegative: false, allowZero: false }))
    : undefined;

  const selvedgeTextFee = raw.selvedgeTextFee !== undefined && raw.selvedgeTextFee !== null
    ? fromDec4(parseDec4(raw.selvedgeTextFee, '边字加价', { allowNegative: false, allowZero: true }))
    : 0;

  if (raw.seriesAddons !== undefined && raw.seriesAddons !== null && !Array.isArray(raw.seriesAddons)) {
    fail('系列加价项格式无效');
  }
  const rawSeriesAddons = Array.isArray(raw.seriesAddons) ? raw.seriesAddons : [];
  assertMaxLength(rawSeriesAddons.length, MAX_SERIES_ADDONS, '系列加价项');
  const seenSeriesIds = new Set<string>();
  const seriesAddons: FabricCostSeriesAddon[] = rawSeriesAddons.map((s, idx) => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) fail(`第 ${idx + 1} 项系列加价格式无效`);
    const id = cleanText(s.id || `series-${idx + 1}`, '系列加价编号', true, 80);
    if (seenSeriesIds.has(id)) fail(`系列加价编号 ${id} 重复`);
    seenSeriesIds.add(id);
    return {
      id,
      name: cleanText(s.name, '系列加价名称', true, 120),
      feePerMeter: fromDec4(parseDec4(s.feePerMeter, '系列加价金额', { allowNegative: true, allowZero: true })),
    };
  });

  if (raw.specialBlendAddons !== undefined && raw.specialBlendAddons !== null && !Array.isArray(raw.specialBlendAddons)) {
    fail('特种混纺规则格式无效');
  }
  const rawSpecialBlendAddons = Array.isArray(raw.specialBlendAddons) ? raw.specialBlendAddons : [];
  assertMaxLength(rawSpecialBlendAddons.length, MAX_SPECIAL_BLEND_ADDONS, '特种混纺规则');
  const seenBlendIds = new Set<string>();
  const specialBlendAddons: FabricCostSpecialBlendRule[] = rawSpecialBlendAddons.map((r, idx) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) fail(`第 ${idx + 1} 条特种混纺规则格式无效`);
    const id = cleanText(r.id || `blend-${idx + 1}`, '特种混纺规则编号', true, 80);
    if (seenBlendIds.has(id)) fail(`特种混纺规则编号 ${id} 重复`);
    seenBlendIds.add(id);
    const name = cleanText(r.name, '特种混纺规则名称', true, 120);
    const primaryFiberKey = cleanFiberKey(r.primaryFiberKey, `特种混纺「${name}」主纤维键`);
    const secondaryFiberKey = cleanFiberKey(r.secondaryFiberKey, `特种混纺「${name}」次纤维键`);
    if (primaryFiberKey === secondaryFiberKey) fail(`特种混纺「${name}」主次纤维键不能相同`);
    if (!Array.isArray(r.tiers) || !r.tiers.length) fail(`特种混纺「${name}」至少配置 1 档比例`);
    assertMaxLength(r.tiers.length, MAX_SPECIAL_BLEND_TIERS, `特种混纺「${name}」比例档位`);
    const tiers = r.tiers.map((t, ti) => {
      if (!t || typeof t !== 'object' || Array.isArray(t)) fail(`特种混纺「${name}」第 ${ti + 1} 档格式无效`);
      return {
        ratioPercent: fromDec4(parseDec4(t.ratioPercent, `特种混纺「${name}」第 ${ti + 1} 档比例`, { allowNegative: false, allowZero: false, max: 100 })),
        feeDelta: fromDec4(parseDec4(t.feeDelta, `特种混纺「${name}」第 ${ti + 1} 档加价`, { allowNegative: false, allowZero: true })),
      };
    }).sort((a, b) => a.ratioPercent - b.ratioPercent);
    for (let i = 1; i < tiers.length; i++) {
      if (tiers[i].ratioPercent === tiers[i - 1].ratioPercent) fail(`特种混纺「${name}」比例档位 ${tiers[i].ratioPercent}% 重复`);
    }
    return { id, name, primaryFiberKey, secondaryFiberKey, tiers };
  });

  if (raw.finishAddons !== undefined && raw.finishAddons !== null && !Array.isArray(raw.finishAddons)) {
    fail('后整理项目格式无效');
  }
  const rawFinishAddons = Array.isArray(raw.finishAddons) ? raw.finishAddons : [];
  assertMaxLength(rawFinishAddons.length, MAX_FINISH_ADDONS, '后整理项目');
  const seenFinishIds = new Set<string>();
  const finishAddons: FabricCostFinishAddon[] = rawFinishAddons.map((f, idx) => {
    if (!f || typeof f !== 'object' || Array.isArray(f)) fail(`第 ${idx + 1} 项后整理格式无效`);
    const id = cleanText(f.id || `finish-${idx + 1}`, '后整理项目编号', true, 80);
    if (seenFinishIds.has(id)) fail(`后整理项目编号 ${id} 重复`);
    seenFinishIds.add(id);
    const name = cleanText(f.name, '后整理项目名称', true, 120);
    if (f.kind !== 'fixed' && f.kind !== 'percent') fail(`后整理「${name}」类型须为 fixed 或 percent`);
    const requiresBackingMaterialPrice = optionalBool(f.requiresBackingMaterialPrice, `后整理「${name}」复合材料价必填标记`);
    if (f.kind === 'fixed') {
      return {
        id,
        name,
        kind: 'fixed' as const,
        feePerMeter: fromDec4(parseDec4(f.feePerMeter, `后整理「${name}」固定加价`, { allowNegative: true, allowZero: true })),
      };
    }
    return {
      id,
      name,
      kind: 'percent' as const,
      percent: fromDec4(parseDec4(f.percent, `后整理「${name}」加价比例`, { allowNegative: false, allowZero: false, max: 500 })),
      ...(requiresBackingMaterialPrice ? { requiresBackingMaterialPrice: true } : {}),
    };
  });

  return {
    ...(raw.id ? { id: cleanText(raw.id, '核价标准编号', true, 120) } : {}),
    ...(raw.version !== undefined && raw.version !== null ? { version: parsePositiveInt(raw.version, '版本号') } : {}),
    ...(supplierId ? { supplierId } : {}),
    supplierName,
    active: raw.active,
    effectiveFrom,
    ...(note ? { note } : {}),
    orderTiers,
    baseFeeMatrix: {
      primaryFiberThreshold: fromDec4(threshold4),
      primaryFiberKeys,
      yarnCountTiers,
    },
    weightRules: {
      baseMinGsm: fromDec4(baseMinGsm4),
      baseMaxGsm: fromDec4(baseMaxGsm4),
      ...(lightWeightStep ? { lightWeightStep } : {}),
      ...(lightTiers ? { lightTiers } : {}),
      heavyTiers,
      ...(manualReviewAboveGsm !== undefined ? { manualReviewAboveGsm } : {}),
    },
    selvedgeTextFee,
    seriesAddons,
    specialBlendAddons,
    finishAddons,
  };
}

export function selectActiveFabricCostStandard(
  standards: FabricCostStandard[],
  selector: { standardId?: string; supplierId?: string; supplierName?: string } = {},
  options: { redactSensitiveNames?: boolean } = {},
): FabricCostStandard {
  const list = Array.isArray(standards) ? standards : [];
  const standardId = selector.standardId?.trim();
  if (standardId) {
    const found = list.find(s => s.id === standardId);
    if (!found) fail('指定的核价标准不存在', 'NOT_FOUND');
    if (!found.active) {
      const label = options.redactSensitiveNames
        ? `核价标准「V${found.version}」`
        : `核价标准「${found.supplierName} V${found.version}」`;
      fail(`${label}已停用，请先启用或选择其他有效标准`, 'PRECONDITION');
    }
    return found;
  }
  const activeList = list.filter(s => s.active);
  if (!activeList.length) {
    fail('当前公司尚未配置启用的面料核价标准，请管理员先在「定价与利润 → 核价标准配置」维护', 'PRECONDITION');
  }
  const supplierId = selector.supplierId?.trim();
  if (supplierId) {
    const matched = activeList
      .filter(s => s.supplierId === supplierId)
      .sort((a, b) => b.version - a.version);
    if (!matched.length) fail('未找到该供应商对应的启用核价标准', 'NOT_FOUND');
    if (matched.length > 1 && matched[0].version === matched[1].version) {
      fail('匹配到多套同版本的启用核价标准，请指定准确的 standardId');
    }
    return matched[0];
  }
  const needle = selector.supplierName?.trim().toLowerCase();
  if (needle) {
    const matched = activeList
      .filter(s => s.supplierName.toLowerCase().includes(needle))
      .sort((a, b) => b.version - a.version);
    if (!matched.length) fail(`未找到匹配「${selector.supplierName!.trim()}」的启用核价标准`, 'NOT_FOUND');
    if (matched.length > 1 && new Set(matched.map(s => (s.supplierId ? `id:${s.supplierId}` : `name:${s.supplierName.trim().toLowerCase()}`))).size > 1) {
      fail('匹配到多套不同的启用核价标准，请指定准确的 standardId');
    }
    if (matched.length > 1 && matched[0].version === matched[1].version) {
      fail('匹配到多套同版本的启用核价标准，请指定准确的 standardId');
    }
    return matched[0];
  }
  if (activeList.length === 1) return activeList[0];
  fail('当前公司存在多套启用的核价标准，请指定 standardId 或 supplierId');
}

function matchColorCondition(cond: FabricCostColorCondition, colorCount: number): boolean {
  if (cond.minColors !== undefined && cond.minColors !== null && colorCount < cond.minColors) return false;
  if (cond.maxColors !== undefined && cond.maxColors !== null && colorCount > cond.maxColors) return false;
  return true;
}

function matchOrderTier(
  tiers: FabricCostOrderTier[],
  colorCount: number,
  orderMeters4: bigint,
  redactSensitiveNames = false,
): FabricCostOrderTier {
  const safeTiers = Array.isArray(tiers) ? tiers : [];
  const colorMatched = safeTiers.filter(t => t && typeof t === 'object' && matchColorCondition(t.colorCondition ?? {}, colorCount));
  if (!colorMatched.length) {
    fail(`当前颜色数（${colorCount} 色）未命中任何核价阶梯，请检查标准配置`);
  }
  const matched = colorMatched.filter(t => {
    const min4 = parseDec4(t.minMeters, '最小米数');
    if (orderMeters4 < min4) return false;
    if (t.maxMeters === undefined || t.maxMeters === null) return true;
    const max4 = parseDec4(t.maxMeters, '最大米数');
    const tierLabel = redactSensitiveNames ? (t.id || '起订阶梯') : (t.label || '');
    return optionalBool(t.maxMetersExclusive, `阶梯「${tierLabel}」上限不含标记`) === true ? orderMeters4 < max4 : orderMeters4 <= max4;
  });
  if (!matched.length) {
    fail(`颜色数 ${colorCount} 色、起订米数 ${fromDec4(orderMeters4)} 米未命中任何核价阶梯`);
  }
  // 若多个区间同命中，优先 minMeters 更高（更具体）的档位。
  matched.sort((a, b) => b.minMeters - a.minMeters);
  return matched[0];
}

export function sanitizeFabricReviewReason(reason: string): string {
  if (typeof reason !== 'string' || !reason.trim()) return reason;
  if (/^包含其它特殊加工（/.test(reason)) return reason;
  if (/^纱支\s*[\d.]+\s*超过最高配置档位/.test(reason)) {
    return '纱支超过标准最高配置档位，已按顶档封顶核算，请人工复核';
  }
  if (/^米克重\s*[\d.]+\s*g\/m\s*(?:低于轻克重最低配置档位|处于轻克重档位空隙|低于基准最小米克重|处于重克重档位空隙|超过重克重最高配置档位)/.test(reason)) {
    return '米克重超出常规克重配置区间，已按就近档位核算，请人工核对';
  }
  if (/^超重克重/.test(reason)) {
    return '超重克重，工费需单独人工复核';
  }
  if (/^「[^」]+」次纤维占比\s*[\d.]+%/.test(reason)) {
    return '特种纤维混纺比例落于非精确配置档位，已按就高档位核算，请人工复核';
  }
  return reason
    .replace(/「[^」]+」/g, '「内部规则」')
    .replace(/（[^）]*\d+(?:\.\d+)?\s*(?:支|g\/m|%|元|CNY)[^）]*）/g, '（配置阈值已隐藏）')
    .replace(/(?:>|>=|<|<=|按)\s*\d+(?:\.\d+)?(?:–\d+(?:\.\d+)?)?\s*(?:g\/m|支|%)/g, '超出配置档位');
}

export function calculateFabricCost(
  standard: FabricCostStandard,
  materials: FabricCostMaterial[],
  rawInput: FabricCostCalcInput,
  options: { redactSensitiveNames?: boolean } = {},
): FabricCostCalcResult {
  const redactSensitiveNames = options.redactSensitiveNames === true;
  const finishErrorLabel = (addon: FabricCostFinishAddon, quote: 'corner' | 'double' = 'corner') => {
    if (redactSensitiveNames) return addon.id ? `后整理（${addon.id}）` : '后整理项';
    return quote === 'double' ? `后整理“${addon.name}”` : `后整理「${addon.name}」`;
  };
  const blendRuleErrorLabel = (rule: Partial<FabricCostSpecialBlendRule> | undefined) => {
    if (redactSensitiveNames) return rule?.id ? `特种混纺「${rule.id}」` : '特种混纺加价规则';
    return `特种混纺「${rule?.name || rule?.id || ''}」`;
  };
  const orderTierErrorLabel = (tier: FabricCostOrderTier) =>
    redactSensitiveNames ? `阶梯「${tier.id || '起订阶梯'}」` : `阶梯「${tier.label}」`;
  if (!standard || typeof standard !== 'object') fail('缺少有效的核价标准');
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) fail('核价输入参数无效');

  const meterWeight4 = parseDec4(rawInput.meterWeightGsm, '米克重（g/m）', { allowNegative: false, allowZero: false });
  const yarnCount4 = parseDec4(rawInput.yarnCount, '纱支', { allowNegative: false, allowZero: false });
  const colorCount = parsePositiveInt(rawInput.colorCount, '颜色数');
  const orderMeters4 = parseDec4(rawInput.orderMeters, '起订米数', { allowNegative: false, allowZero: false });

  if (!Array.isArray(rawInput.compositions) || !rawInput.compositions.length || rawInput.compositions.length > MAX_COMPOSITIONS) {
    fail('请至少填写 1 项纤维成分');
  }
  assertMaxLength(Array.isArray(standard.orderTiers) ? standard.orderTiers.length : 0, MAX_ORDER_TIERS, '颜色/米数阶梯');
  assertMaxLength(Array.isArray(standard.baseFeeMatrix?.primaryFiberKeys) ? standard.baseFeeMatrix.primaryFiberKeys.length : 0, MAX_PRIMARY_FIBER_KEYS, '主纤维归类键');
  assertMaxLength(Array.isArray(standard.baseFeeMatrix?.yarnCountTiers) ? standard.baseFeeMatrix.yarnCountTiers.length : 0, MAX_YARN_COUNT_TIERS, '纱支基础工费');
  assertMaxLength(Array.isArray(standard.weightRules?.lightTiers) ? standard.weightRules.lightTiers.length : 0, MAX_WEIGHT_TIERS, '轻克重档位');
  assertMaxLength(Array.isArray(standard.weightRules?.heavyTiers) ? standard.weightRules.heavyTiers.length : 0, MAX_WEIGHT_TIERS, '重克重档位');
  assertMaxLength(Array.isArray(standard.seriesAddons) ? standard.seriesAddons.length : 0, MAX_SERIES_ADDONS, '系列加价项');
  const specialBlendAddons = Array.isArray(standard.specialBlendAddons) ? standard.specialBlendAddons : [];
  assertMaxLength(specialBlendAddons.length, MAX_SPECIAL_BLEND_ADDONS, '特种混纺规则');
  for (const rule of specialBlendAddons) {
    assertMaxLength(Array.isArray(rule?.tiers) ? rule.tiers.length : 0, MAX_SPECIAL_BLEND_TIERS, `${blendRuleErrorLabel(rule)}比例档位`);
  }
  assertMaxLength(Array.isArray(standard.finishAddons) ? standard.finishAddons.length : 0, MAX_FINISH_ADDONS, '后整理项目');
  if (rawInput.finishAddonIds !== undefined && rawInput.finishAddonIds !== null && !Array.isArray(rawInput.finishAddonIds)) {
    fail('后整理附加项选择格式无效');
  }
  const finishAddonIdsInput = Array.isArray(rawInput.finishAddonIds) ? rawInput.finishAddonIds : [];
  assertMaxLength(finishAddonIdsInput.length, MAX_FINISH_ADDON_IDS, '后整理附加项选择');
  if (rawInput.customSpecialAddons !== undefined && rawInput.customSpecialAddons !== null && !Array.isArray(rawInput.customSpecialAddons)) {
    fail('其它特殊加工格式无效');
  }
  const customSpecialAddonsInput = Array.isArray(rawInput.customSpecialAddons) ? rawInput.customSpecialAddons : [];
  assertMaxLength(customSpecialAddonsInput.length, MAX_CUSTOM_SPECIAL_ADDONS, '其它特殊加工');
  if (
    rawInput.finishAddonBackingPrices !== undefined &&
    rawInput.finishAddonBackingPrices !== null &&
    (typeof rawInput.finishAddonBackingPrices !== 'object' || Array.isArray(rawInput.finishAddonBackingPrices))
  ) {
    fail('后整理复合材料价配置格式无效');
  }

  const notices: string[] = [];
  const reviewReasons: string[] = [];

  const materialList = Array.isArray(materials) ? materials : [];
  const materialsById = new Map<string, FabricCostMaterial>();
  const materialsByFiberKey = new Map<string, FabricCostMaterial[]>();
  for (const mat of materialList) {
    if (!mat || typeof mat !== 'object') continue;
    if (mat.id && !materialsById.has(mat.id)) {
      materialsById.set(mat.id, mat);
    }
    if (typeof mat.fiberKey === 'string' && mat.fiberKey.trim()) {
      const normalizedKey = mat.fiberKey.trim().toLowerCase();
      const bucket = materialsByFiberKey.get(normalizedKey);
      if (bucket) bucket.push(mat);
      else materialsByFiberKey.set(normalizedKey, [mat]);
    }
  }

  // 1. 校验成分占比总和 = 100%（允许 0.01% 容差）
  let totalRatio4 = BigInt(0);
  const ratioByFiber4 = new Map<string, bigint>();
  const normalizedCompositions = rawInput.compositions.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail(`第 ${idx + 1} 项成分格式无效`);
    const material = item.materialId ? materialsById.get(item.materialId) : undefined;
    if (item.materialId && !material) fail(`第 ${idx + 1} 项成分关联的原料参考价不存在`, 'NOT_FOUND');
    const hasInputFiberKey = item.fiberKey !== undefined && item.fiberKey !== null && !(typeof item.fiberKey === 'string' && !item.fiberKey.trim());
    const inputFiberKey = hasInputFiberKey ? cleanFiberKey(item.fiberKey, `第 ${idx + 1} 项成分纤维键`) : undefined;
    if (material && inputFiberKey && inputFiberKey !== material.fiberKey.trim().toLowerCase()) {
      fail(
        redactSensitiveNames
          ? `第 ${idx + 1} 项成分的纤维键（${inputFiberKey}）与关联原料的纤维键（${material.fiberKey}）不一致`
          : `第 ${idx + 1} 项成分的纤维键（${inputFiberKey}）与关联原料「${material.name}」的纤维键（${material.fiberKey}）不一致`,
      );
    }
    const fiberKey = inputFiberKey ?? cleanFiberKey(material?.fiberKey, `第 ${idx + 1} 项成分纤维键`);
    const ratio4 = parseDec4(item.ratioPercent, `第 ${idx + 1} 项成分占比`, { allowNegative: false, allowZero: false, max: 100 });
    totalRatio4 += ratio4;
    ratioByFiber4.set(fiberKey, (ratioByFiber4.get(fiberKey) ?? BigInt(0)) + ratio4);

    const inputLabel = item.label !== undefined && item.label !== null
      ? cleanText(item.label, `第 ${idx + 1} 项成分名称`, false, 200)
      : '';
    const inputIsSpecialFiber = optionalBool(item.isSpecialFiber, `第 ${idx + 1} 项成分特种纤维标记`);
    const hasOverridePrice = item.overridePricePerKg !== undefined && item.overridePricePerKg !== null;
    let matchedMatForMeta = material;
    let inferredSpecialFromCandidates: boolean | undefined;
    if (!matchedMatForMeta) {
      const candidates = materialsByFiberKey.get(fiberKey) ?? [];
      if (candidates.length > 1) {
        if (!hasOverridePrice) {
          fail(`成分「${inputLabel || fiberKey}」匹配到多条相同纤维键（${fiberKey}）的原料参考价，请明确指定原料（materialId）`);
        }
        if (inputIsSpecialFiber === undefined) {
          const allSpecial = candidates.every(m => optionalBool(m.isSpecialFiber, redactSensitiveNames ? `原料（${fiberKey}）特种纤维标记` : `原料「${m.name}」特种纤维标记`) === true);
          const allNormal = candidates.every(m => optionalBool(m.isSpecialFiber, redactSensitiveNames ? `原料（${fiberKey}）特种纤维标记` : `原料「${m.name}」特种纤维标记`) !== true);
          if (allSpecial) {
            inferredSpecialFromCandidates = true;
          } else if (allNormal) {
            inferredSpecialFromCandidates = false;
          } else {
            fail(`成分「${inputLabel || fiberKey}」匹配到多条特种标记不一致的原料参考价（${fiberKey}），请明确指定原料（materialId）或显式指定是否为特种纤维`);
          }
        }
      } else {
        matchedMatForMeta = candidates[0];
      }
    }

    let price4: bigint;
    let priceSource: 'override' | 'material_table';
    if (hasOverridePrice) {
      const overrideLabel = inputLabel || (redactSensitiveNames ? fiberKey : (material?.name || fiberKey));
      price4 = parseDec4(item.overridePricePerKg, `成分「${overrideLabel}」覆盖单价`, { allowNegative: false, allowZero: false });
      priceSource = 'override';
    } else {
      if (!matchedMatForMeta) {
        fail(`成分「${inputLabel || fiberKey}」未在常用原料参考价表找到对应单价，请先配置或填写单笔覆盖单价`);
      }
      price4 = parseDec4(
        matchedMatForMeta.pricePerKg,
        redactSensitiveNames ? `纤维键「${fiberKey}」原料含税单价` : `原料「${matchedMatForMeta.name}」含税单价`,
        { allowNegative: false, allowZero: false },
      );
      priceSource = 'material_table';
    }

    const materialIsSpecialFiber = matchedMatForMeta
      ? optionalBool(
          matchedMatForMeta.isSpecialFiber,
          redactSensitiveNames ? `纤维键「${fiberKey}」原料特种纤维标记` : `原料「${matchedMatForMeta.name}」特种纤维标记`,
        )
      : undefined;
    const isSpecialFiber = inputIsSpecialFiber ?? materialIsSpecialFiber ?? inferredSpecialFromCandidates ?? false;
    const label = inputLabel || matchedMatForMeta?.name || fiberKey;
    return {
      materialId: material?.id ?? matchedMatForMeta?.id,
      fiberKey,
      label,
      ratio4,
      price4,
      priceSource,
      isSpecialFiber,
    };
  });

  const ratioDiff = totalRatio4 >= RATIO_SUM_TARGET4 ? totalRatio4 - RATIO_SUM_TARGET4 : RATIO_SUM_TARGET4 - totalRatio4;
  if (ratioDiff > RATIO_TOLERANCE4) {
    const totalPctText = totalRatio4 % BigInt(100) === BigInt(0)
      ? fromDec4(totalRatio4).toFixed(2)
      : fromDec4(totalRatio4).toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
    fail(`纤维成分占比之和须等于 100%（当前合计 ${totalPctText}%）`);
  }

  // 2. 匹配颜色数 × 起订米数阶梯
  const orderTier = matchOrderTier(standard.orderTiers, colorCount, orderMeters4, redactSensitiveNames);
  if (orderTier.specialFiberYieldFactors && typeof orderTier.specialFiberYieldFactors === 'object' && !Array.isArray(orderTier.specialFiberYieldFactors)) {
    assertMaxLength(Object.keys(orderTier.specialFiberYieldFactors).length, MAX_SPECIAL_FIBER_YIELD_FACTORS, `${orderTierErrorLabel(orderTier)}特种纤维用毛率`);
  }
  const orderTierAdjustment4 = parseDec4(orderTier.processingAdjustment, '颜色/米数阶梯工费调整', { allowNegative: true, allowZero: true });
  const normalYield4 = parseDec4(orderTier.normalYieldFactor, '常规用毛率', { allowNegative: false, allowZero: false, max: 10 });
  const specialDefaultYield4 = orderTier.specialDefaultYieldFactor !== undefined && orderTier.specialDefaultYieldFactor !== null
    ? parseDec4(orderTier.specialDefaultYieldFactor, '默认特种纤维用毛率', { allowNegative: false, allowZero: false, max: 10 })
    : undefined;

  // 3. 计算原料含税成本（元/米）= (meterWeightGsm / 1000) × Σ(ratio / 100 × pricePerKg × yieldFactor)
  let rawMaterialTotal4 = BigInt(0);
  const rawMaterialLines: FabricCostRawMaterialLine[] = normalizedCompositions.map(comp => {
    const specialMapVal =
      orderTier.specialFiberYieldFactors &&
      typeof orderTier.specialFiberYieldFactors === 'object' &&
      !Array.isArray(orderTier.specialFiberYieldFactors) &&
      Object.prototype.hasOwnProperty.call(orderTier.specialFiberYieldFactors, comp.fiberKey)
        ? orderTier.specialFiberYieldFactors[comp.fiberKey]
        : undefined;
    let yield4: bigint;
    let yieldSource: 'special_key' | 'special_default' | 'normal';
    if (specialMapVal !== undefined) {
      yield4 = parseDec4(specialMapVal, `特种纤维 ${comp.fiberKey} 用毛率`, { allowNegative: false, allowZero: false, max: 10 });
      yieldSource = 'special_key';
    } else if (comp.isSpecialFiber && specialDefaultYield4 !== undefined) {
      yield4 = specialDefaultYield4;
      yieldSource = 'special_default';
    } else {
      yield4 = normalYield4;
      yieldSource = 'normal';
    }
    const lineCost4 = roundHalfUpDiv(meterWeight4 * comp.ratio4 * comp.price4 * yield4, RAW_LINE_DIVISOR);
    rawMaterialTotal4 += lineCost4;
    return {
      ...(comp.materialId ? { materialId: comp.materialId } : {}),
      fiberKey: comp.fiberKey,
      label: comp.label,
      ratioPercent: fromDec4(comp.ratio4),
      pricePerKg: fromDec4(comp.price4),
      priceSource: comp.priceSource,
      yieldFactor: fromDec4(yield4),
      yieldSource,
      costPerMeterCny: fromDec4(lineCost4),
    };
  });

  // 4. 基础工费矩阵（主纤维占比判定 + 纱支就高一档/顶档封顶）
  const primaryKeySet = new Set(
    (Array.isArray(standard.baseFeeMatrix?.primaryFiberKeys) ? standard.baseFeeMatrix.primaryFiberKeys : [])
      .filter((k): k is string => typeof k === 'string')
      .map(k => k.toLowerCase()),
  );
  let primaryRatio4 = BigInt(0);
  for (const [fk, r4] of ratioByFiber4.entries()) {
    if (primaryKeySet.has(fk)) primaryRatio4 += r4;
  }
  const threshold4 = parseDec4(standard.baseFeeMatrix.primaryFiberThreshold, '主纤维分档阈值', { allowNegative: false, allowZero: true, max: 100 });
  const baseFeeTierKind: 'high' | 'blend' = primaryRatio4 >= threshold4 ? 'high' : 'blend';

  const yarnTiersRaw = Array.isArray(standard.baseFeeMatrix?.yarnCountTiers)
    ? standard.baseFeeMatrix.yarnCountTiers
    : [];
  const parsedYarnTiers = yarnTiersRaw
    .map((tier, idx) => {
      if (!tier || typeof tier !== 'object' || Array.isArray(tier)) {
        fail(`第 ${idx + 1} 档纱支工费格式无效`);
      }
      return {
        tier,
        yarnCount4: parseDec4(tier.yarnCount, '纱支档位', { allowZero: false }),
      };
    })
    .sort((a, b) => (a.yarnCount4 < b.yarnCount4 ? -1 : a.yarnCount4 > b.yarnCount4 ? 1 : 0));
  if (!parsedYarnTiers.length) fail('核价标准缺少纱支基础工费配置');
  let matchedYarnEntry = parsedYarnTiers.find(e => e.yarnCount4 >= yarnCount4);
  let cappedAtMax = false;
  if (!matchedYarnEntry) {
    matchedYarnEntry = parsedYarnTiers[parsedYarnTiers.length - 1];
    cappedAtMax = true;
    reviewReasons.push(`纱支 ${fromDec4(yarnCount4)} 超过最高配置档位（${matchedYarnEntry.tier.yarnCount} 支），已按顶档封顶核算，请注意复核`);
  } else if (matchedYarnEntry.yarnCount4 > yarnCount4) {
    notices.push(`纱支 ${fromDec4(yarnCount4)} 未精确命中档位，已按就高一档（${matchedYarnEntry.tier.yarnCount} 支）核算`);
  }
  const matchedYarn = matchedYarnEntry.tier;
  const matchedYarnCount4 = matchedYarnEntry.yarnCount4;
  const baseFeeNumber = baseFeeTierKind === 'high' ? matchedYarn.highTierFee : matchedYarn.blendTierFee;
  const baseProcessingFee4 = parseDec4(baseFeeNumber, '基础工费', { allowNegative: false, allowZero: true });

  // 5. 克重阶梯与超重复核
  const wr = standard.weightRules;
  const baseMinGsm4 = parseDec4(wr.baseMinGsm, '基准最小米克重', { allowZero: false });
  const baseMaxGsm4 = parseDec4(wr.baseMaxGsm, '基准最大米克重', { allowZero: false });
  let weightAdjustment4 = BigInt(0);
  if (meterWeight4 < baseMinGsm4) {
    const rawLight = Array.isArray(wr.lightTiers) ? wr.lightTiers : [];
    const parsedLight = rawLight
      .map((t, idx) => {
        if (!t || typeof t !== 'object' || Array.isArray(t)) fail(`轻克重第 ${idx + 1} 档格式无效`);
        return {
          tier: t,
          min4: t.minGsm !== undefined && t.minGsm !== null ? parseDec4(t.minGsm, '轻克重下限') : null,
          max4: parseDec4(t.maxGsm, '轻克重上限', { allowZero: false }),
        };
      })
      .sort((a, b) => (a.max4 < b.max4 ? -1 : a.max4 > b.max4 ? 1 : 0));
    const lightTierEntry = parsedLight.find(e => meterWeight4 <= e.max4 && (e.min4 === null || meterWeight4 >= e.min4));
    if (lightTierEntry) {
      const feeDelta4 = parseDec4(lightTierEntry.tier.feeDelta, '轻克重调价', { allowNegative: true, allowZero: true });
      if (feeDelta4 > BigInt(0)) fail('轻克重调价须小于或等于 0（负数表示减费）');
      weightAdjustment4 = feeDelta4;
    } else if (wr.lightWeightStep) {
      const step4 = parseDec4(wr.lightWeightStep.stepGsm, '轻克重步长', { allowZero: false });
      const delta4 = parseDec4(wr.lightWeightStep.deltaPerStep, '轻克重每档调价', { allowNegative: true, allowZero: true });
      if (delta4 > BigInt(0)) fail('轻克重每档调价须小于或等于 0（负数表示减费）');
      const steps = (baseMinGsm4 - meterWeight4) / step4; // floor division
      let computed = steps * delta4;
      if (wr.lightWeightStep.maxDiscount !== undefined && wr.lightWeightStep.maxDiscount !== null) {
        const maxDisc4 = parseDec4(wr.lightWeightStep.maxDiscount, '轻克重最大减费');
        if (computed < -maxDisc4) computed = -maxDisc4;
      }
      weightAdjustment4 = computed;
    } else if (parsedLight.length) {
      const below = parsedLight.filter(e => e.max4 < meterWeight4);
      const above = parsedLight
        .filter(e => e.min4 !== null && e.min4 > meterWeight4)
        .sort((a, b) => (a.min4! < b.min4! ? -1 : a.min4! > b.min4! ? 1 : 0));
      if (below.length === 0 && above.length > 0) {
        const bottom = above[0];
        const feeDelta4 = parseDec4(bottom.tier.feeDelta, '轻克重最低档调价', { allowNegative: true, allowZero: true });
        if (feeDelta4 > BigInt(0)) fail('轻克重最低档调价须小于或等于 0（负数表示减费）');
        weightAdjustment4 = feeDelta4;
        reviewReasons.push(`米克重 ${fromDec4(meterWeight4)} g/m 低于轻克重最低配置档位（${bottom.tier.minGsm} g/m），暂按最低档调价核算，请人工核对`);
      } else if (above.length > 0) {
        const nextUp = above[0];
        const feeDelta4 = parseDec4(nextUp.tier.feeDelta, '轻克重调价', { allowNegative: true, allowZero: true });
        if (feeDelta4 > BigInt(0)) fail('轻克重调价须小于或等于 0（负数表示减费）');
        weightAdjustment4 = feeDelta4;
        reviewReasons.push(`米克重 ${fromDec4(meterWeight4)} g/m 处于轻克重档位空隙，暂就高按 ${nextUp.tier.minGsm}–${nextUp.tier.maxGsm} g/m 档调价核算，请人工核对`);
      } else {
        weightAdjustment4 = BigInt(0);
        reviewReasons.push(`米克重 ${fromDec4(meterWeight4)} g/m 低于基准最小米克重（${wr.baseMinGsm} g/m）且未命中轻克重档位，暂按不减费核算，请人工核对`);
      }
    }
  } else if (meterWeight4 > baseMaxGsm4) {
    const rawHeavy = Array.isArray(wr.heavyTiers) ? wr.heavyTiers : [];
    const parsedHeavy = rawHeavy
      .map((t, idx) => {
        if (!t || typeof t !== 'object' || Array.isArray(t)) fail(`重克重第 ${idx + 1} 档格式无效`);
        return {
          tier: t,
          min4: parseDec4(t.minGsm, '重克重下限', { allowZero: false }),
          max4: t.maxGsm !== undefined && t.maxGsm !== null ? parseDec4(t.maxGsm, '重克重上限', { allowZero: false }) : null,
        };
      })
      .sort((a, b) => (a.min4 < b.min4 ? -1 : a.min4 > b.min4 ? 1 : 0));
    const heavyTierEntry = parsedHeavy.find(e => meterWeight4 >= e.min4 && (e.max4 === null || meterWeight4 <= e.max4));
    if (heavyTierEntry) {
      weightAdjustment4 = parseDec4(heavyTierEntry.tier.feeDelta, '重克重加价', { allowNegative: false, allowZero: true });
    } else if (parsedHeavy.length) {
      const nextUp = parsedHeavy.find(e => e.min4 > meterWeight4);
      if (nextUp) {
        weightAdjustment4 = parseDec4(nextUp.tier.feeDelta, '重克重加价', { allowNegative: false, allowZero: true });
        reviewReasons.push(`米克重 ${fromDec4(meterWeight4)} g/m 处于重克重档位空隙，暂就高按 ${nextUp.tier.minGsm} g/m 档加价核算，请人工核对`);
      } else {
        const top = parsedHeavy[parsedHeavy.length - 1];
        weightAdjustment4 = parseDec4(top.tier.feeDelta, '重克重最高档加价', { allowNegative: false, allowZero: true });
        reviewReasons.push(`米克重 ${fromDec4(meterWeight4)} g/m 超过重克重最高配置档位，已按最高档加价核算，请人工核对`);
      }
    }
  }
  if (wr.manualReviewAboveGsm !== undefined && wr.manualReviewAboveGsm !== null) {
    const reviewThreshold4 = parseDec4(wr.manualReviewAboveGsm, '超重人工复核阈值', { allowZero: false });
    if (meterWeight4 > reviewThreshold4) {
      reviewReasons.push(`超重克重（${fromDec4(meterWeight4)} g/m > ${wr.manualReviewAboveGsm} g/m），工费需单独核算`);
    }
  }

  // 6. 边字与特定系列加价
  const hasSelvedgeText = optionalBool(rawInput.hasSelvedgeText, '边字加工标记');
  const selvedgeFee4 = hasSelvedgeText
    ? parseDec4(standard.selvedgeTextFee ?? 0, '边字加价', { allowNegative: false, allowZero: true })
    : BigInt(0);

  let seriesFee4 = BigInt(0);
  let matchedSeriesAddon: { id: string; name: string; feePerMeter: number } | undefined;
  if (rawInput.seriesAddonId) {
    const seriesAddons = Array.isArray(standard.seriesAddons) ? standard.seriesAddons : [];
    const foundSeries = seriesAddons.find(s => s && typeof s === 'object' && s.id === rawInput.seriesAddonId);
    if (!foundSeries) fail(`未找到编号为 ${rawInput.seriesAddonId} 的系列加价项`, 'NOT_FOUND');
    seriesFee4 = parseDec4(foundSeries.feePerMeter, '系列加价', { allowNegative: true, allowZero: true });
    matchedSeriesAddon = { id: foundSeries.id, name: foundSeries.name, feePerMeter: fromDec4(seriesFee4) };
  }

  // 7. 特种纤维混纺加价表（精确命中取对应档，落于中间比例就高一档并提示复核）
  let specialBlendFee4 = BigInt(0);
  const specialBlendDetails: FabricCostCalcResult['specialBlendDetails'] = [];
  for (const rule of specialBlendAddons) {
    if (!rule || typeof rule !== 'object' || typeof rule.primaryFiberKey !== 'string' || typeof rule.secondaryFiberKey !== 'string' || !Array.isArray(rule.tiers)) {
      continue;
    }
    const pRatio4 = ratioByFiber4.get(rule.primaryFiberKey.toLowerCase()) ?? BigInt(0);
    const sRatio4 = ratioByFiber4.get(rule.secondaryFiberKey.toLowerCase()) ?? BigInt(0);
    if (pRatio4 <= BigInt(0) || sRatio4 <= BigInt(0)) continue;
    const parsedTiers = rule.tiers
      .map((tier, ti) => {
        if (!tier || typeof tier !== 'object' || Array.isArray(tier)) {
          fail(`${blendRuleErrorLabel(rule)}第 ${ti + 1} 档格式无效`);
        }
        return {
          tier,
          ratio4: parseDec4(tier.ratioPercent, '混纺比例档位', { allowZero: false }),
        };
      })
      .sort((a, b) => (a.ratio4 < b.ratio4 ? -1 : a.ratio4 > b.ratio4 ? 1 : 0));
    if (!parsedTiers.length) continue;
    let pickedEntry = parsedTiers.find(e => e.ratio4 >= sRatio4);
    let exactMatch = false;
    if (pickedEntry) {
      exactMatch = pickedEntry.ratio4 === sRatio4;
      if (!exactMatch) {
        reviewReasons.push(`「${rule.name}」次纤维占比 ${fromDec4(sRatio4)}%：特种纤维比例落于中间区间，已按就高一档核算，请复核（采用 ${pickedEntry.tier.ratioPercent}% 档）`);
      }
    } else {
      pickedEntry = parsedTiers[parsedTiers.length - 1];
      reviewReasons.push(`「${rule.name}」次纤维占比 ${fromDec4(sRatio4)}% 超过最高档（${pickedEntry.tier.ratioPercent}%），已按顶档核算，请复核`);
    }
    const picked = pickedEntry.tier;
    const fee4 = parseDec4(picked.feeDelta, `${blendRuleErrorLabel(rule)}加价`, { allowNegative: false, allowZero: true });
    specialBlendFee4 += fee4;
    specialBlendDetails.push({
      ruleId: rule.id,
      name: rule.name,
      secondaryFiberKey: rule.secondaryFiberKey,
      secondaryRatioPercent: fromDec4(sRatio4),
      matchedRatioPercent: picked.ratioPercent,
      exactMatch,
      feePerMeter: fromDec4(fee4),
    });
  }

  // 8. 特殊品种 / 后整理多选附加费（固定项先入总工费，百分比项在基础出厂价后计算）
  const finishAddonById = new Map<string, FabricCostFinishAddon>();
  const finishAddons = Array.isArray(standard.finishAddons) ? standard.finishAddons : [];
  for (const addon of finishAddons) {
    if (addon && typeof addon === 'object' && addon.id && !finishAddonById.has(addon.id)) {
      finishAddonById.set(addon.id, addon);
    }
  }
  const finishIds: string[] = [];
  const seenFinishIdSet = new Set<string>();
  for (const [idx, rawId] of finishAddonIdsInput.entries()) {
    if (typeof rawId !== 'string') {
      fail(`第 ${idx + 1} 项后整理附加项编号须为字符串`);
    }
    const id = rawId.trim();
    if (!id) {
      fail(`第 ${idx + 1} 项后整理附加项编号不能为空`);
    }
    if (!seenFinishIdSet.has(id)) {
      seenFinishIdSet.add(id);
      finishIds.push(id);
    }
  }
  const fixedFinishFees: FabricCostCalcResult['fixedFinishFees'] = [];
  const percentAddons: FabricCostFinishAddon[] = [];
  let fixedFinishTotal4 = BigInt(0);
  for (const id of finishIds) {
    const addon = finishAddonById.get(id);
    if (!addon) fail(`未找到编号为 ${id} 的后整理附加项`, 'NOT_FOUND');
    if (addon.kind === 'fixed') {
      const fee4 = parseDec4(addon.feePerMeter ?? 0, `${finishErrorLabel(addon)}固定加价`, { allowNegative: true, allowZero: true });
      fixedFinishTotal4 += fee4;
      fixedFinishFees.push({ id: addon.id, name: addon.name, feePerMeter: fromDec4(fee4) });
    } else {
      percentAddons.push(addon);
    }
  }

  // 9. 其它特殊加工（存在任意项即累加并标记 needsManualReview）
  const customSpecialFees: FabricCostCalcResult['customSpecialFees'] = [];
  let customSpecialTotal4 = BigInt(0);
  for (const [idx, item] of customSpecialAddonsInput.entries()) {
    if (!item || typeof item !== 'object') fail(`第 ${idx + 1} 项其它特殊加工格式无效`);
    const name = cleanText(item.name, `第 ${idx + 1} 项其它特殊加工名称`, true, 120);
    const fee4 = parseDec4(item.feePerMeter, `其它特殊加工「${name}」金额`, { allowNegative: false, allowZero: true });
    customSpecialTotal4 += fee4;
    customSpecialFees.push({ name, feePerMeter: fromDec4(fee4) });
  }
  if (customSpecialFees.length > 0) {
    reviewReasons.push(`包含其它特殊加工（${customSpecialFees.map(c => c.name).join('、')}），需单独复核确认`);
  }

  // 10. 汇总总工费与基础含税出厂价
  const totalProcessingFee4 =
    baseProcessingFee4 +
    orderTierAdjustment4 +
    weightAdjustment4 +
    selvedgeFee4 +
    seriesFee4 +
    specialBlendFee4 +
    fixedFinishTotal4 +
    customSpecialTotal4;

  const baseExFactory4 = rawMaterialTotal4 + totalProcessingFee4;

  // 11. 百分比后整理加项：(基础含税出厂价 + 复合材料价) × percent / 100
  if (percentAddons.length > 0 && baseExFactory4 < BigInt(0)) {
    fail('基础含税出厂价为负数，无法计算百分比后整理加价，请检查单价或减费配置');
  }
  const percentFinishFees: FabricCostCalcResult['percentFinishFees'] = [];
  let percentFinishTotal4 = BigInt(0);
  const defaultBackingPrice = rawInput.backingMaterialPrice;
  const finishBackingMap = rawInput.finishAddonBackingPrices;
  const hasPerAddonBacking = (addonId: string): boolean =>
    Boolean(
      finishBackingMap &&
      Object.prototype.hasOwnProperty.call(finishBackingMap, addonId) &&
      finishBackingMap[addonId] !== undefined &&
      finishBackingMap[addonId] !== null,
    );
  const requiredBackingFlags = percentAddons.map(
    addon => optionalBool(addon.requiresBackingMaterialPrice, `${finishErrorLabel(addon)}复合材料价必填标记`) === true,
  );
  const requiredBackingCount = requiredBackingFlags.filter(Boolean).length;
  if (
    defaultBackingPrice !== undefined &&
    defaultBackingPrice !== null &&
    requiredBackingCount > 1 &&
    percentAddons.some((addon, idx) => requiredBackingFlags[idx] && !hasPerAddonBacking(addon.id))
  ) {
    fail('所选多个百分比后整理项均需填写复合材料价，请在 finishAddonBackingPrices 中按项目分别填写', 'VALIDATION');
  }
  if (
    percentAddons.length > 1 &&
    defaultBackingPrice !== undefined &&
    defaultBackingPrice !== null &&
    requiredBackingCount === 0 &&
    percentAddons.some(addon => !hasPerAddonBacking(addon.id))
  ) {
    fail('所选多个百分比后整理项无法明确归属顶层复合材料价，请在 finishAddonBackingPrices 中按项目分别填写', 'VALIDATION');
  }
  for (const [idx, addon] of percentAddons.entries()) {
    const requiresBacking = requiredBackingFlags[idx];
    const perAddonBacking = hasPerAddonBacking(addon.id) ? finishBackingMap![addon.id] : undefined;
    // 多选百分比后整理项时，顶层 backingMaterialPrice 仅在单项或明确要求复合材料价时回退，防止重复叠加。
    const canFallbackDefault = percentAddons.length === 1 || requiresBacking;
    const suppliedBacking = perAddonBacking !== undefined
      ? perAddonBacking
      : (canFallbackDefault ? defaultBackingPrice : undefined);
    let backing4: bigint;
    if (requiresBacking) {
      if (typeof suppliedBacking !== 'number' || !Number.isFinite(suppliedBacking) || suppliedBacking <= 0) {
        fail(`${finishErrorLabel(addon, 'double')}需填写大于零的复合材料价`, 'VALIDATION');
      }
      backing4 = parseDec4(suppliedBacking, `${finishErrorLabel(addon)}复合材料价`, { allowNegative: false, allowZero: false });
    } else {
      const rawBacking = suppliedBacking ?? 0;
      backing4 = parseDec4(rawBacking, `${finishErrorLabel(addon)}复合材料价`, { allowNegative: false, allowZero: true });
    }
    const percent4 = parseDec4(addon.percent ?? 0, `${finishErrorLabel(addon)}加价比例`, { allowNegative: false, allowZero: false, max: 500 });
    const fee4 = roundHalfUpDiv((baseExFactory4 + backing4) * percent4, PERCENT_DIVISOR);
    percentFinishTotal4 += fee4;
    percentFinishFees.push({
      id: addon.id,
      name: addon.name,
      percent: fromDec4(percent4),
      backingMaterialPrice: fromDec4(backing4),
      feePerMeter: fromDec4(fee4),
    });
  }

  const finalExact4 = baseExFactory4 + percentFinishTotal4;
  if (finalExact4 <= BigInt(0)) {
    fail('核算后的含税出厂价不大于零，请检查单价或减费配置');
  }
  const finalCents2 = roundHalfUpDiv(finalExact4, BigInt(100));
  const final2As4 = finalCents2 * BigInt(100);
  assertSafeBigIntNumber(finalCents2, '最终含税出厂价');
  const finalExFactoryPriceCny = Number(finalCents2) / 100;
  if (final2As4 <= BigInt(0)) {
    fail('核算后的含税出厂价四舍五入后不大于零，请检查单价或减费配置');
  }

  // 12. 供应商实报价偏差比价（选填）
  let quoteComparison: FabricCostQuoteComparison | undefined;
  if (rawInput.supplierQuoteCny !== undefined && rawInput.supplierQuoteCny !== null) {
    const quote4 = parseDec4(rawInput.supplierQuoteCny, '供应商实报价', { allowNegative: false, allowZero: false });
    const devAmount4 = quote4 - final2As4;
    const deviationAmount = round2FromDec4(devAmount4);
    const devPct4 = roundHalfUpDiv(devAmount4 * BigInt(100) * SCALE4, final2As4);
    const deviationPercent = round2FromDec4(devPct4);
    const absPct = Math.abs(deviationPercent);
    let status: 'higher' | 'lower' | 'aligned';
    let label: string;
    if (absPct <= 1) {
      status = 'aligned';
      label = deviationPercent === 0
        ? '基本一致（0.00%）'
        : `基本一致（${deviationPercent > 0 ? '+' : ''}${deviationPercent.toFixed(2)}%）`;
    } else if (devAmount4 > BigInt(0)) {
      status = 'higher';
      label = `偏高 +${deviationPercent.toFixed(2)}%`;
    } else {
      status = 'lower';
      label = `偏低 ${deviationPercent.toFixed(2)}%`;
    }
    quoteComparison = {
      supplierQuoteCny: round2FromDec4(quote4),
      finalPriceCny: finalExFactoryPriceCny,
      deviationAmount,
      deviationPercent,
      status,
      label,
    };
  }

  return {
    standardId: standard.id,
    standardName: standard.supplierName,
    standardVersion: standard.version,
    primaryFiberRatioPercent: fromDec4(primaryRatio4),
    baseFeeTierKind,
    rawMaterialLines,
    rawMaterialCostCny: fromDec4(rawMaterialTotal4),
    baseProcessingFee: fromDec4(baseProcessingFee4),
    orderTierAdjustment: fromDec4(orderTierAdjustment4),
    weightAdjustment: fromDec4(weightAdjustment4),
    selvedgeFee: fromDec4(selvedgeFee4),
    seriesFee: fromDec4(seriesFee4),
    ...(matchedSeriesAddon ? { matchedSeriesAddon } : {}),
    specialBlendFee: fromDec4(specialBlendFee4),
    specialBlendDetails,
    fixedFinishFees,
    fixedFinishTotal: fromDec4(fixedFinishTotal4),
    customSpecialFees,
    customSpecialTotal: fromDec4(customSpecialTotal4),
    totalProcessingFeeCny: fromDec4(totalProcessingFee4),
    baseExFactoryPriceCny: fromDec4(baseExFactory4),
    percentFinishFees,
    percentFinishTotal: fromDec4(percentFinishTotal4),
    finalExFactoryPriceCnyExact: fromDec4(finalExact4),
    finalExFactoryPriceCny,
    matchedOrderTier: {
      id: orderTier.id,
      label: orderTier.label,
      processingAdjustment: orderTier.processingAdjustment,
      normalYieldFactor: orderTier.normalYieldFactor,
    },
    matchedYarnTier: {
      inputYarnCount: fromDec4(yarnCount4),
      matchedYarnCount: matchedYarn.yarnCount,
      exactMatch: matchedYarnCount4 === yarnCount4,
      cappedAtMax,
      tierKind: baseFeeTierKind,
      fee: fromDec4(baseProcessingFee4),
    },
    notices,
    needsManualReview: reviewReasons.length > 0,
    reviewReasons: redactSensitiveNames ? reviewReasons.map(sanitizeFabricReviewReason) : reviewReasons,
    ...(quoteComparison ? { quoteComparison } : {}),
  };
}
