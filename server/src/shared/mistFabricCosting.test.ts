import { describe, expect, it } from 'vitest';
import {
  calculateFabricCost,
  FabricCostError,
  normalizeFabricCostMaterialInput,
  normalizeFabricCostStandardInput,
  selectActiveFabricCostStandard,
  type FabricCostMaterial,
  type FabricCostStandard,
} from './mistFabricCosting';

const SYNTHETIC_MATERIALS: FabricCostMaterial[] = [
  {
    id: 'mat-primary-a',
    name: '主纤维 A',
    spec: '通用合成规格',
    fiberKey: 'fiber_a',
    pricePerKg: 100,
    currency: 'CNY',
    updatedAt: '2026-10-01T00:00:00Z',
    updatedBy: '系统测试',
  },
  {
    id: 'mat-regular-b',
    name: '常规纤维 B',
    spec: '通用合成规格',
    fiberKey: 'fiber_b',
    pricePerKg: 50,
    currency: 'CNY',
    updatedAt: '2026-10-01T00:00:00Z',
    updatedBy: '系统测试',
  },
  {
    id: 'mat-special-s',
    name: '特种纤维 S',
    spec: '特种合成规格',
    fiberKey: 'fiber_s',
    isSpecialFiber: true,
    pricePerKg: 500,
    currency: 'CNY',
    updatedAt: '2026-10-01T00:00:00Z',
    updatedBy: '系统测试',
  },
  {
    id: 'mat-special-x',
    name: '特种纤维 X',
    spec: '备用特种规格',
    fiberKey: 'fiber_x',
    isSpecialFiber: true,
    pricePerKg: 400,
    currency: 'CNY',
    updatedAt: '2026-10-01T00:00:00Z',
    updatedBy: '系统测试',
  },
];

function makeSyntheticStandard(overrides: Partial<FabricCostStandard> = {}): FabricCostStandard {
  return {
    id: 'std-synth-a-v1',
    supplierId: 'sup-synth-a',
    supplierName: '合成测试染织厂 A',
    version: 1,
    active: true,
    effectiveFrom: '2026-10-01',
    orderTiers: [
      {
        id: 'tier-c2-small',
        label: '≤2色 · 小单（100–499米）',
        colorCondition: { maxColors: 2 },
        minMeters: 100,
        maxMeters: 500,
        maxMetersExclusive: true,
        processingAdjustment: 10,
        normalYieldFactor: 1.2,
        specialDefaultYieldFactor: 1.25,
        specialFiberYieldFactors: { fiber_s: 1.3 },
      },
      {
        id: 'tier-c2-std',
        label: '≤2色 · 标准单（500–1999米）',
        colorCondition: { maxColors: 2 },
        minMeters: 500,
        maxMeters: 2000,
        maxMetersExclusive: true,
        processingAdjustment: 0,
        normalYieldFactor: 1.15,
        specialDefaultYieldFactor: 1.2,
        specialFiberYieldFactors: { fiber_s: 1.25 },
      },
      {
        id: 'tier-c2-bulk',
        label: '≤2色 · 大单（≥2000米）',
        colorCondition: { maxColors: 2 },
        minMeters: 2000,
        processingAdjustment: -5,
        normalYieldFactor: 1.1,
        specialDefaultYieldFactor: 1.15,
        specialFiberYieldFactors: { fiber_s: 1.2 },
      },
      {
        id: 'tier-c3-std',
        label: '>2色 · 标准单（≥300米）',
        colorCondition: { minColors: 3 },
        minMeters: 300,
        processingAdjustment: 8,
        normalYieldFactor: 1.2,
        specialDefaultYieldFactor: 1.25,
        specialFiberYieldFactors: { fiber_s: 1.3 },
      },
    ],
    baseFeeMatrix: {
      primaryFiberThreshold: 60,
      primaryFiberKeys: ['fiber_a'],
      yarnCountTiers: [
        { yarnCount: 10, highTierFee: 20, blendTierFee: 15 },
        { yarnCount: 20, highTierFee: 30, blendTierFee: 25 },
        { yarnCount: 40, highTierFee: 40, blendTierFee: 35 },
      ],
    },
    weightRules: {
      baseMinGsm: 400,
      baseMaxGsm: 500,
      lightWeightStep: { stepGsm: 50, deltaPerStep: -2, maxDiscount: 6 },
      heavyTiers: [
        { minGsm: 501, maxGsm: 700, feeDelta: 5 },
        { minGsm: 701, maxGsm: 900, feeDelta: 10 },
      ],
      manualReviewAboveGsm: 800,
    },
    selvedgeTextFee: 2,
    seriesAddons: [
      { id: 'ser-1', name: '合成系列 Alpha', feePerMeter: 5 },
      { id: 'ser-2', name: '合成系列 Beta', feePerMeter: 10 },
    ],
    specialBlendAddons: [
      {
        id: 'blend-a-s',
        name: '主纤维A+特种纤维S 混纺',
        primaryFiberKey: 'fiber_a',
        secondaryFiberKey: 'fiber_s',
        tiers: [
          { ratioPercent: 10, feeDelta: 5 },
          { ratioPercent: 20, feeDelta: 10 },
          { ratioPercent: 30, feeDelta: 15 },
        ],
      },
    ],
    finishAddons: [
      { id: 'fin-brush', name: '固定后整理 I', kind: 'fixed', feePerMeter: 4 },
      { id: 'fin-water', name: '固定后整理 II', kind: 'fixed', feePerMeter: 6 },
      { id: 'fin-bond', name: '复合百分比整理', kind: 'percent', percent: 10, requiresBackingMaterialPrice: true },
    ],
    updatedAt: '2026-10-01T00:00:00Z',
    updatedBy: '系统测试',
    ...overrides,
  };
}

describe('mistFabricCosting 确定性面料工艺核价引擎', () => {
  it('computes high-tier vs blend-tier base fee, exact raw material cost and order tier adjustments', () => {
    const std = makeSyntheticStandard();
    // 500g/m, 20支, 1色, 1000米 -> tier-c2-std (adj 0, normalYield 1.15)
    // 70% fiber_a (100 CNY/kg) + 30% fiber_b (50 CNY/kg) -> primary 70% >= 60% -> highTierFee = 30
    // raw_a = 0.5 * 0.7 * 100 * 1.15 = 40.25
    // raw_b = 0.5 * 0.3 * 50 * 1.15 = 8.625
    // rawTotal = 48.875, totalProcessing = 30, finalExact = 78.875 -> half-up 78.88
    const high = calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 500,
      yarnCount: 20,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [
        { fiberKey: 'fiber_a', ratioPercent: 70 },
        { fiberKey: 'fiber_b', ratioPercent: 30 },
      ],
    });
    expect(high.baseFeeTierKind).toBe('high');
    expect(high.primaryFiberRatioPercent).toBe(70);
    expect(high.rawMaterialCostCny).toBe(48.875);
    expect(high.baseProcessingFee).toBe(30);
    expect(high.orderTierAdjustment).toBe(0);
    expect(high.totalProcessingFeeCny).toBe(30);
    expect(high.finalExFactoryPriceCnyExact).toBe(78.875);
    expect(high.finalExFactoryPriceCny).toBe(78.88);
    expect(high.needsManualReview).toBe(false);
    expect(high.notices).toEqual([]);

    // 50% fiber_a (<60%) -> blendTierFee = 25; 2500米大单折扣 -5, normalYield = 1.1
    // raw_a = 0.5 * 0.5 * 100 * 1.1 = 27.5
    // raw_b = 0.5 * 0.5 * 50 * 1.1 = 13.75
    // rawTotal = 41.25, processing = 25 - 5 = 20, final = 61.25
    const blend = calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 500,
      yarnCount: 20,
      colorCount: 2,
      orderMeters: 2500,
      compositions: [
        { fiberKey: 'fiber_a', ratioPercent: 50 },
        { fiberKey: 'fiber_b', ratioPercent: 50 },
      ],
    });
    expect(blend.baseFeeTierKind).toBe('blend');
    expect(blend.baseProcessingFee).toBe(25);
    expect(blend.orderTierAdjustment).toBe(-5);
    expect(blend.rawMaterialCostCny).toBe(41.25);
    expect(blend.finalExFactoryPriceCny).toBe(61.25);
  });

  it('rounds yarn count up between tiers and caps at the highest tier with notices', () => {
    const std = makeSyntheticStandard();
    const mid = calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 450,
      yarnCount: 25,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    });
    expect(mid.matchedYarnTier).toMatchObject({
      inputYarnCount: 25,
      matchedYarnCount: 40,
      exactMatch: false,
      cappedAtMax: false,
      fee: 40,
    });
    expect(mid.notices.some(n => n.includes('就高一档'))).toBe(true);
    expect(mid.needsManualReview).toBe(false);

    const capped = calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 450,
      yarnCount: 60,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    });
    expect(capped.matchedYarnTier).toMatchObject({
      inputYarnCount: 60,
      matchedYarnCount: 40,
      exactMatch: false,
      cappedAtMax: true,
      fee: 40,
    });
    expect(capped.needsManualReview).toBe(true);
    expect(capped.reviewReasons.some(n => n.includes('顶档封顶'))).toBe(true);
  });

  it('applies special fiber yield factors, special default yield fallback, and special blend round-up notices', () => {
    const std = makeSyntheticStandard();
    // 70% fiber_a + 15% fiber_s (special key 1.25) + 15% fiber_x (isSpecialFiber -> specialDefault 1.2)
    // Special blend rule: fiber_a + fiber_s, 15% falls between 10% and 20% -> rounds up to 20% (+10) with notice
    // 400g/m, 10支, 1色, 1000米 -> normalYield 1.15, baseFee 20
    // raw_a = 0.4 * 0.70 * 100 * 1.15 = 32.2
    // raw_s = 0.4 * 0.15 * 500 * 1.25 = 37.5
    // raw_x = 0.4 * 0.15 * 400 * 1.20 = 28.8
    // rawTotal = 98.5, processing = 20 + 10 = 30, final = 128.5
    const res = calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 400,
      yarnCount: 10,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [
        { fiberKey: 'fiber_a', ratioPercent: 70 },
        { fiberKey: 'fiber_s', ratioPercent: 15 },
        { fiberKey: 'fiber_x', ratioPercent: 15 },
      ],
    });
    expect(res.rawMaterialLines.map(l => ({ key: l.fiberKey, yield: l.yieldFactor, source: l.yieldSource }))).toEqual([
      { key: 'fiber_a', yield: 1.15, source: 'normal' },
      { key: 'fiber_s', yield: 1.25, source: 'special_key' },
      { key: 'fiber_x', yield: 1.2, source: 'special_default' },
    ]);
    expect(res.rawMaterialCostCny).toBe(98.5);
    expect(res.specialBlendFee).toBe(10);
    expect(res.specialBlendDetails[0]).toMatchObject({
      secondaryRatioPercent: 15,
      matchedRatioPercent: 20,
      exactMatch: false,
      feePerMeter: 10,
    });
    expect(res.needsManualReview).toBe(true);
    expect(res.reviewReasons.some(n => n.includes('特种纤维比例落于中间区间，已按就高一档核算，请复核'))).toBe(true);
    expect(res.finalExFactoryPriceCny).toBe(128.5);

    // 超过最高档（30%）时按顶档核算并联动 needsManualReview
    const overBlend = calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 400,
      yarnCount: 10,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [
        { fiberKey: 'fiber_a', ratioPercent: 60 },
        { fiberKey: 'fiber_s', ratioPercent: 40 },
      ],
    });
    expect(overBlend.specialBlendFee).toBe(15);
    expect(overBlend.needsManualReview).toBe(true);
    expect(overBlend.reviewReasons.some(n => n.includes('超过最高档') && n.includes('请复核'))).toBe(true);
  });

  it('handles light weight step cap, light tiers, heavy tiers, and manual review above heavy threshold', () => {
    const std = makeSyntheticStandard();
    // 200g/m -> below 400 by 200 -> 4 steps * (-2) = -8, capped by maxDiscount 6 -> -6
    const light = calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 200,
      yarnCount: 10,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    });
    expect(light.weightAdjustment).toBe(-6);
    expect(light.needsManualReview).toBe(false);

    // Explicit lightTiers override
    const stdWithLightTiers = makeSyntheticStandard({
      weightRules: {
        ...std.weightRules,
        lightTiers: [
          { minGsm: 300, maxGsm: 399, feeDelta: -3 },
          { maxGsm: 299, feeDelta: -5 },
        ],
      },
    });
    const lightTiered = calculateFabricCost(stdWithLightTiers, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 350,
      yarnCount: 10,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    });
    expect(lightTiered.weightAdjustment).toBe(-3);

    // Heavy > 800g/m -> heavyTier (701..900 -> +10) + manualReview triggered
    const heavy = calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 850,
      yarnCount: 10,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    });
    expect(heavy.weightAdjustment).toBe(10);
    expect(heavy.needsManualReview).toBe(true);
    expect(heavy.reviewReasons.some(r => r.includes('超重克重') && r.includes('单独核算'))).toBe(true);
  });

  it('sums selvedge, series, multiple fixed finishes, custom special addons (forcing manual review), and percent finish with backing price', () => {
    const std = makeSyntheticStandard();
    // 400g/m, 10支, 3色 (tier-c3-std: adj +8, normalYield 1.2), 500米
    // 100% fiber_a with overridePricePerKg = 200 -> raw = 0.4 * 1 * 200 * 1.2 = 96
    // processing = base 20 + orderTier 8 + weight 0 + selvedge 2 + series 5 + fixed(4+6) + custom(15) = 60
    // baseExFactory = 96 + 60 = 156
    // percent finish fin-bond (10%) with backingMaterialPrice = 24 -> (156 + 24) * 10% = 18
    // final = 156 + 18 = 174
    const res = calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 400,
      yarnCount: 10,
      colorCount: 3,
      orderMeters: 500,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100, overridePricePerKg: 200 }],
      hasSelvedgeText: true,
      seriesAddonId: 'ser-1',
      finishAddonIds: ['fin-brush', 'fin-water', 'fin-bond'],
      backingMaterialPrice: 24,
      customSpecialAddons: [{ name: '合成手工定制工艺', feePerMeter: 15 }],
      supplierQuoteCny: 191.4,
    });
    expect(res.rawMaterialLines[0].priceSource).toBe('override');
    expect(res.rawMaterialCostCny).toBe(96);
    expect(res.selvedgeFee).toBe(2);
    expect(res.seriesFee).toBe(5);
    expect(res.fixedFinishTotal).toBe(10);
    expect(res.customSpecialTotal).toBe(15);
    expect(res.totalProcessingFeeCny).toBe(60);
    expect(res.baseExFactoryPriceCny).toBe(156);
    expect(res.percentFinishFees).toEqual([
      { id: 'fin-bond', name: '复合百分比整理', percent: 10, backingMaterialPrice: 24, feePerMeter: 18 },
    ]);
    expect(res.finalExFactoryPriceCny).toBe(174);
    expect(res.needsManualReview).toBe(true);
    expect(res.reviewReasons.some(r => r.includes('其它特殊加工') && r.includes('合成手工定制工艺'))).toBe(true);
    expect(res.quoteComparison).toEqual({
      supplierQuoteCny: 191.4,
      finalPriceCny: 174,
      deviationAmount: 17.4,
      deviationPercent: 10,
      status: 'higher',
      label: '偏高 +10.00%',
    });
  });

  it('classifies supplier quote comparison as aligned, higher, or lower accurately', () => {
    const std = makeSyntheticStandard();
    const baseInput = {
      meterWeightGsm: 400,
      yarnCount: 10,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    };
    // raw = 0.4 * 100 * 1.15 = 46, processing = 20, final = 66
    const aligned = calculateFabricCost(std, SYNTHETIC_MATERIALS, { ...baseInput, supplierQuoteCny: 66.5 });
    expect(aligned.quoteComparison?.status).toBe('aligned');
    expect(aligned.quoteComparison?.label).toContain('基本一致');

    const lower = calculateFabricCost(std, SYNTHETIC_MATERIALS, { ...baseInput, supplierQuoteCny: 59.4 });
    expect(lower.quoteComparison).toMatchObject({
      deviationAmount: -6.6,
      deviationPercent: -10,
      status: 'lower',
      label: '偏低 -10.00%',
    });
  });

  it('rejects composition ratios that do not sum to 100% beyond 0.01% tolerance and keeps fixed-point stability', () => {
    const std = makeSyntheticStandard();
    expect(() =>
      calculateFabricCost(std, SYNTHETIC_MATERIALS, {
        meterWeightGsm: 400,
        yarnCount: 10,
        colorCount: 1,
        orderMeters: 1000,
        compositions: [
          { fiberKey: 'fiber_a', ratioPercent: 60 },
          { fiberKey: 'fiber_b', ratioPercent: 39 },
        ],
      }),
    ).toThrow(FabricCostError);

    // 33.33 + 33.33 + 33.34 = 100.00 -> exact fixed-point without float drift
    const threeWay = calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 400,
      yarnCount: 10,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [
        { fiberKey: 'fiber_a', ratioPercent: 33.33, overridePricePerKg: 100 },
        { fiberKey: 'fiber_b', ratioPercent: 33.33, overridePricePerKg: 100 },
        { fiberKey: 'fiber_b', ratioPercent: 33.34, overridePricePerKg: 100 },
      ],
    });
    expect(threeWay.rawMaterialCostCny).toBe(46);
  });

  it('validates material/standard inputs and active standard selection', () => {
    const mat = normalizeFabricCostMaterialInput({
      name: '主纤维 A',
      fiberKey: 'Fiber_A',
      pricePerKg: 120.5,
      isSpecialFiber: false,
    });
    expect(mat.fiberKey).toBe('fiber_a');
    expect(mat.currency).toBe('CNY');

    const std = makeSyntheticStandard();
    const norm = normalizeFabricCostStandardInput({
      supplierName: std.supplierName,
      supplierId: std.supplierId,
      active: true,
      effectiveFrom: '2026-10-01',
      orderTiers: std.orderTiers,
      baseFeeMatrix: std.baseFeeMatrix,
      weightRules: std.weightRules,
      selvedgeTextFee: std.selvedgeTextFee,
      seriesAddons: std.seriesAddons,
      specialBlendAddons: std.specialBlendAddons,
      finishAddons: std.finishAddons,
    });
    expect(norm.baseFeeMatrix.yarnCountTiers.map(t => t.yarnCount)).toEqual([10, 20, 40]);

    expect(selectActiveFabricCostStandard([std]).id).toBe(std.id);
    expect(() => selectActiveFabricCostStandard([])).toThrow('尚未配置启用');
    const v2 = makeSyntheticStandard({ id: 'std-synth-a-v2', version: 2 });
    expect(selectActiveFabricCostStandard([std, v2], { supplierId: 'sup-synth-a' }).id).toBe('std-synth-a-v2');
  });

  it('rounds up with manual review on heavy-weight tier gap and rejects sub-cent final price before quote division', () => {
    const gapStd = makeSyntheticStandard({
      weightRules: {
        baseMinGsm: 300,
        baseMaxGsm: 400,
        heavyTiers: [
          { minGsm: 401, maxGsm: 450, feeDelta: 2 },
          { minGsm: 500, maxGsm: 600, feeDelta: 5 },
        ],
      },
    });
    const gapRes = calculateFabricCost(gapStd, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 470,
      yarnCount: 10,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    });
    expect(gapRes.weightAdjustment).toBe(5);
    expect(gapRes.needsManualReview).toBe(true);
    expect(gapRes.reviewReasons.some(r => r.includes('档位空隙'))).toBe(true);

    // 极小正出厂价四舍五入为 0.00 时不应触发除零异常，而是明确提示
    const tinyStd = makeSyntheticStandard({
      weightRules: { baseMinGsm: 1, baseMaxGsm: 500 },
      baseFeeMatrix: {
        primaryFiberThreshold: 60,
        primaryFiberKeys: ['fiber_a'],
        yarnCountTiers: [{ yarnCount: 10, highTierFee: 0, blendTierFee: 0 }],
      },
      orderTiers: [
        {
          id: 'tier-tiny',
          label: '≤2色 · 常规',
          colorCondition: { maxColors: 2 },
          minMeters: 1,
          processingAdjustment: 0,
          normalYieldFactor: 1,
        },
      ],
    });
    expect(() =>
      calculateFabricCost(tinyStd, SYNTHETIC_MATERIALS, {
        meterWeightGsm: 1,
        yarnCount: 10,
        colorCount: 1,
        orderMeters: 1000,
        compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100, overridePricePerKg: 1 }],
        supplierQuoteCny: 10,
      }),
    ).toThrow(/四舍五入后不大于零/);
  });

  it('enforces bounded array/map limits on standard and calculation inputs (P1-5)', () => {
    const std = makeSyntheticStandard();
    const baseStdInput = {
      supplierName: std.supplierName,
      supplierId: std.supplierId,
      active: true,
      effectiveFrom: '2026-10-01',
      orderTiers: std.orderTiers,
      baseFeeMatrix: std.baseFeeMatrix,
      weightRules: std.weightRules,
      selvedgeTextFee: std.selvedgeTextFee,
      seriesAddons: std.seriesAddons,
      specialBlendAddons: std.specialBlendAddons,
      finishAddons: std.finishAddons,
    };

    const tooManyPrimary = Array.from({ length: 51 }, (_, i) => `k_${i}`);
    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      baseFeeMatrix: { ...std.baseFeeMatrix, primaryFiberKeys: tooManyPrimary },
    })).toThrow(/主纤维归类键.*超出上限/);

    const tooManySpecialFactors = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`sf_${i}`, 1.2]));
    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      orderTiers: [{ ...std.orderTiers[0], specialFiberYieldFactors: tooManySpecialFactors }],
    })).toThrow(/特种纤维用毛率.*超出上限/);

    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      weightRules: {
        ...std.weightRules,
        lightTiers: Array.from({ length: 51 }, (_, i) => ({ maxGsm: i + 1, feeDelta: -1 })),
      },
    })).toThrow(/轻克重档位.*超出上限/);

    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      weightRules: {
        ...std.weightRules,
        heavyTiers: Array.from({ length: 51 }, (_, i) => ({ minGsm: 501 + i, maxGsm: 501 + i, feeDelta: 1 })),
      },
    })).toThrow(/重克重档位.*超出上限/);

    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      seriesAddons: Array.from({ length: 101 }, (_, i) => ({ id: `ser-${i}`, name: `系列 ${i}`, feePerMeter: 1 })),
    })).toThrow(/系列加价项.*超出上限/);

    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      specialBlendAddons: Array.from({ length: 51 }, (_, i) => ({
        id: `b-${i}`, name: `混纺 ${i}`, primaryFiberKey: 'fiber_a', secondaryFiberKey: `fiber_${i}`,
        tiers: [{ ratioPercent: 10, feeDelta: 1 }],
      })),
    })).toThrow(/特种混纺规则.*超出上限/);

    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      specialBlendAddons: [{
        id: 'b-tiers', name: '超长档位', primaryFiberKey: 'fiber_a', secondaryFiberKey: 'fiber_s',
        tiers: Array.from({ length: 51 }, (_, i) => ({ ratioPercent: i + 1, feeDelta: 1 })),
      }],
    })).toThrow(/比例档位.*超出上限/);

    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      finishAddons: Array.from({ length: 101 }, (_, i) => ({ id: `fin-${i}`, name: `整理 ${i}`, kind: 'fixed' as const, feePerMeter: 1 })),
    })).toThrow(/后整理项目.*超出上限/);

    const baseCalc = {
      meterWeightGsm: 400, yarnCount: 10, colorCount: 1, orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    };
    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      finishAddonIds: Array.from({ length: 51 }, () => 'fin-brush'),
    })).toThrow(/后整理附加项选择.*超出上限/);

    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      customSpecialAddons: Array.from({ length: 31 }, (_, i) => ({ name: `定制 ${i}`, feePerMeter: 1 })),
    })).toThrow(/其它特殊加工.*超出上限/);
  });

  it('rejects materialId/fiberKey mismatch and ambiguous duplicate fiberKey lookups when materialId is omitted (P1-5)', () => {
    const std = makeSyntheticStandard();
    const baseCalc = { meterWeightGsm: 400, yarnCount: 10, colorCount: 1, orderMeters: 1000 };

    // materialId 与 fiberKey 不一致必须报错
    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      compositions: [{ materialId: 'mat-primary-a', fiberKey: 'fiber_b', ratioPercent: 100 }],
    })).toThrow(FabricCostError);
    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      compositions: [{ materialId: 'mat-primary-a', fiberKey: 'fiber_b', ratioPercent: 100 }],
    })).toThrow(/不一致/);

    // 大小写一致仍正常通过
    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      compositions: [{ materialId: 'mat-primary-a', fiberKey: 'FIBER_A', ratioPercent: 100 }],
    })).not.toThrow();

    // 同一 fiberKey 有多条原料且未指定 materialId 时，不得静默取第一条
    const dupMaterials: FabricCostMaterial[] = [
      ...SYNTHETIC_MATERIALS,
      {
        id: 'mat-primary-a-alt',
        name: '主纤维 A（高配）',
        fiberKey: 'fiber_a',
        pricePerKg: 180,
        currency: 'CNY',
        updatedAt: '2026-10-01T00:00:00Z',
        updatedBy: '系统测试',
      },
    ];
    expect(() => calculateFabricCost(std, dupMaterials, {
      ...baseCalc,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    })).toThrow(/明确指定原料/);
    // 提供 overridePricePerKg 时跳过同 fiberKey 多条原料的歧义报错，直接使用覆盖单价
    const overrideDup = calculateFabricCost(std, dupMaterials, {
      ...baseCalc,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100, overridePricePerKg: 150 }],
    });
    expect(overrideDup.rawMaterialLines[0]).toMatchObject({
      fiberKey: 'fiber_a',
      pricePerKg: 150,
      priceSource: 'override',
    });
    expect(overrideDup.rawMaterialLines[0].materialId).toBeUndefined();

    // 只有 1 条同 fiberKey 原料且使用 overridePricePerKg 时仍继承原料元数据（isSpecialFiber/materialId）
    const overrideSingle = calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      compositions: [{ fiberKey: 'fiber_s', ratioPercent: 100, overridePricePerKg: 600 }],
    });
    expect(overrideSingle.rawMaterialLines[0]).toMatchObject({
      materialId: 'mat-special-s',
      pricePerKg: 600,
      priceSource: 'override',
      yieldSource: 'special_key',
    });

    // 显式指定 materialId 可正常选中对应原料
    const picked = calculateFabricCost(std, dupMaterials, {
      ...baseCalc,
      compositions: [{ materialId: 'mat-primary-a-alt', fiberKey: 'fiber_a', ratioPercent: 100 }],
    });
    expect(picked.rawMaterialLines[0]).toMatchObject({ materialId: 'mat-primary-a-alt', pricePerKg: 180 });
  });

  it('rejects negative baseExFactory4 before percent finish backing addition and uses pure BigInt rounding for quote comparison (P2-11)', () => {
    const negBaseStd = makeSyntheticStandard({
      finishAddons: [
        { id: 'fin-neg', name: '模拟减费项', kind: 'fixed', feePerMeter: -200 },
        { id: 'fin-pct', name: '模拟百分比整理', kind: 'percent', percent: 10, requiresBackingMaterialPrice: true },
      ],
    });
    expect(() => calculateFabricCost(negBaseStd, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 400, yarnCount: 10, colorCount: 1, orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
      finishAddonIds: ['fin-neg', 'fin-pct'],
      backingMaterialPrice: 500,
    })).toThrow(/基础含税出厂价为负数/);

    // 经典 IEEE-754 易漂移值：1.005 * 100 = 100.49999999999999，纯 BigInt 定点应精确进位为 1.01
    const driftStd = makeSyntheticStandard({
      weightRules: { baseMinGsm: 1, baseMaxGsm: 500 },
      baseFeeMatrix: {
        primaryFiberThreshold: 60,
        primaryFiberKeys: ['fiber_a'],
        yarnCountTiers: [{ yarnCount: 10, highTierFee: 0, blendTierFee: 0 }],
      },
      orderTiers: [{
        id: 'tier-drift', label: '常规', colorCondition: { maxColors: 2 },
        minMeters: 1, processingAdjustment: 0, normalYieldFactor: 1,
      }],
    });
    const drift = calculateFabricCost(driftStd, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 100, yarnCount: 10, colorCount: 1, orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100, overridePricePerKg: 10.05 }],
      supplierQuoteCny: 1.01,
    });
    expect(drift.finalExFactoryPriceCnyExact).toBe(1.005);
    expect(drift.finalExFactoryPriceCny).toBe(1.01);
    expect(drift.quoteComparison).toMatchObject({ deviationAmount: 0, deviationPercent: 0, status: 'aligned' });
  });

  it('Wave 80-Fix-B: prototype-safe specialFiberYieldFactors, malformed element validation, supplierId ambiguity, deviation sign, and exact parseDec4', () => {
    // 1. cleanFiberKey rejects reserved prototype keys ('constructor' etc.)
    expect(() => calculateFabricCost(makeSyntheticStandard(), SYNTHETIC_MATERIALS, {
      meterWeightGsm: 400, yarnCount: 10, colorCount: 1, orderMeters: 1000,
      compositions: [{ fiberKey: 'constructor', ratioPercent: 100, overridePricePerKg: 100 }],
    })).toThrow(/保留关键字/);

    // 2. malformed array elements / non-plain finishAddonBackingPrices throw FabricCostError (not TypeError)
    const validStd = normalizeFabricCostStandardInput(makeSyntheticStandard());
    expect(() => normalizeFabricCostStandardInput({ ...validStd, weightRules: { ...validStd.weightRules, lightWeightStep: [] as any } })).toThrow(FabricCostError);
    expect(() => normalizeFabricCostStandardInput({ ...validStd, weightRules: { ...validStd.weightRules, lightTiers: [null as any] } })).toThrow(FabricCostError);
    expect(() => normalizeFabricCostStandardInput({ ...validStd, weightRules: { ...validStd.weightRules, heavyTiers: [null as any] } })).toThrow(FabricCostError);
    expect(() => normalizeFabricCostStandardInput({ ...validStd, seriesAddons: [null as any] })).toThrow(FabricCostError);
    expect(() => normalizeFabricCostStandardInput({ ...validStd, specialBlendAddons: [null as any] })).toThrow(FabricCostError);
    expect(() => normalizeFabricCostStandardInput({ ...validStd, specialBlendAddons: [{ id: 'b1', name: '混纺', primaryFiberKey: 'fiber_a', secondaryFiberKey: 'fiber_b', tiers: [null as any] }] })).toThrow(FabricCostError);
    expect(() => normalizeFabricCostStandardInput({ ...validStd, finishAddons: [null as any] })).toThrow(FabricCostError);
    expect(() => calculateFabricCost(makeSyntheticStandard(), SYNTHETIC_MATERIALS, {
      meterWeightGsm: 400, yarnCount: 10, colorCount: 1, orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
      finishAddonBackingPrices: [] as any,
    })).toThrow(FabricCostError);

    // 3. duplicate supplierName with distinct supplierId triggers ambiguity error
    expect(() => selectActiveFabricCostStandard([
      makeSyntheticStandard({ id: 'std-1', supplierId: 'sup-1', supplierName: '同名染织厂', version: 1 }),
      makeSyntheticStandard({ id: 'std-2', supplierId: 'sup-2', supplierName: '同名染织厂', version: 2 }),
    ], { supplierName: '同名' })).toThrow(/多套不同/);

    // 4. deviation sign-inversion fix: 0.104 vs 0.10 rounds deviationAmount to 0.00 but devAmount4 > 0 => 'higher'
    const smallStd = makeSyntheticStandard({
      weightRules: { baseMinGsm: 1, baseMaxGsm: 500 },
      baseFeeMatrix: {
        primaryFiberThreshold: 60,
        primaryFiberKeys: ['fiber_a'],
        yarnCountTiers: [{ yarnCount: 10, highTierFee: 0, blendTierFee: 0 }],
      },
      orderTiers: [{
        id: 'tier-small', label: '常规', colorCondition: { maxColors: 2 },
        minMeters: 1, processingAdjustment: 0, normalYieldFactor: 1,
      }],
    });
    const smallCmp = calculateFabricCost(smallStd, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 100, yarnCount: 10, colorCount: 1, orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100, overridePricePerKg: 1 }],
      supplierQuoteCny: 0.104,
    });
    expect(smallCmp.finalExFactoryPriceCny).toBe(0.1);
    expect(smallCmp.quoteComparison).toMatchObject({ deviationAmount: 0, deviationPercent: 4, status: 'higher', label: '偏高 +4.00%' });

    // 5. parseDec4 accepts large exact 4-decimal numbers without IEEE-754 false rejection
    const largeRes = calculateFabricCost(smallStd, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 100, yarnCount: 10, colorCount: 1, orderMeters: 10000000.0005,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100, overridePricePerKg: 100000000.0004 }],
    });
    expect(largeRes.rawMaterialLines[0].pricePerKg).toBe(100000000.0004);
    expect(() => calculateFabricCost(smallStd, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 100, yarnCount: 10, colorCount: 1, orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100, overridePricePerKg: 1e-5 }],
    })).toThrow(/四位小数/);
  });

  it('Wave 80 Red Team SF7: trims whitespace-only supplierName and prefixes id:/name: dedupe keys', () => {
    const stdA = makeSyntheticStandard({ id: 'std-a', supplierId: 'alpha', supplierName: '华东染织', version: 1 });
    const stdB = makeSyntheticStandard({ id: 'std-b', supplierId: undefined, supplierName: 'Alpha', version: 2 });
    const stdC = makeSyntheticStandard({ id: 'std-c', supplierId: 'sup-c', supplierName: '华北染织', version: 1 });

    // Whitespace-only supplierName behaves as omitted: returns sole active standard, rejects when multiple exist
    expect(selectActiveFabricCostStandard([stdA], { supplierName: '   ' }).id).toBe('std-a');
    expect(() => selectActiveFabricCostStandard([stdA, stdC], { supplierName: '   ' })).toThrow(/存在多套启用/);

    // id:alpha vs name:alpha must NOT collide in dedupe Set
    const stdD = makeSyntheticStandard({ id: 'std-d', supplierId: 'alpha', supplierName: 'Alpha厂', version: 1 });
    expect(() => selectActiveFabricCostStandard([stdB, stdD], { supplierName: 'alpha' })).toThrow(/多套不同/);

    // Same supplierName without supplierId deduplicates case-insensitively with trimmed name: key
    const stdE = makeSyntheticStandard({ id: 'std-e', supplierId: undefined, supplierName: '  alpha  ', version: 3 });
    expect(selectActiveFabricCostStandard([stdB, stdE], { supplierName: 'Alpha' }).id).toBe('std-e');
  });

  it('Wave 88-Fix-D: safe specialBlendAddons, lightTiers bounds/gaps/signs, BigInt overflow guard, reserved fiber keys, orderTier/standard ambiguity, JSON null, and finishAddonIds validation', () => {
    const std = makeSyntheticStandard();
    const baseStdInput = {
      supplierName: std.supplierName,
      supplierId: std.supplierId,
      active: true,
      effectiveFrom: '2026-10-01',
      orderTiers: std.orderTiers,
      baseFeeMatrix: std.baseFeeMatrix,
      weightRules: std.weightRules,
      selvedgeTextFee: std.selvedgeTextFee,
      seriesAddons: std.seriesAddons,
      specialBlendAddons: std.specialBlendAddons,
      finishAddons: std.finishAddons,
    };
    const baseCalc = {
      meterWeightGsm: 400,
      yarnCount: 10,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    };

    // 1. Non-array specialBlendAddons does not throw TypeError
    for (const badAddons of [{}, 'bad', 123] as any[]) {
      const safeRes = calculateFabricCost(
        makeSyntheticStandard({ specialBlendAddons: badAddons }),
        SYNTHETIC_MATERIALS,
        baseCalc,
      );
      expect(safeRes.specialBlendFee).toBe(0);
      expect(safeRes.specialBlendDetails).toEqual([]);
    }

    // 2. lightTiers gap / below-lowest / below-base (without lightWeightStep) -> conservative adjustment + reviewReasons
    const lightGapStd = makeSyntheticStandard({
      weightRules: {
        baseMinGsm: 400,
        baseMaxGsm: 500,
        lightTiers: [
          { minGsm: 150, maxGsm: 200, feeDelta: -5 },
          { minGsm: 300, maxGsm: 350, feeDelta: -2 },
        ],
        heavyTiers: [],
      },
    });
    const belowLowest = calculateFabricCost(lightGapStd, SYNTHETIC_MATERIALS, { ...baseCalc, meterWeightGsm: 100 });
    expect(belowLowest.weightAdjustment).toBe(-5);
    expect(belowLowest.needsManualReview).toBe(true);
    expect(belowLowest.reviewReasons.some(r => r.includes('低于轻克重最低配置档位'))).toBe(true);

    const midGap = calculateFabricCost(lightGapStd, SYNTHETIC_MATERIALS, { ...baseCalc, meterWeightGsm: 250 });
    expect(midGap.weightAdjustment).toBe(-2);
    expect(midGap.needsManualReview).toBe(true);
    expect(midGap.reviewReasons.some(r => r.includes('轻克重档位空隙'))).toBe(true);

    const belowBaseGap = calculateFabricCost(lightGapStd, SYNTHETIC_MATERIALS, { ...baseCalc, meterWeightGsm: 380 });
    expect(belowBaseGap.weightAdjustment).toBe(0);
    expect(belowBaseGap.needsManualReview).toBe(true);
    expect(belowBaseGap.reviewReasons.some(r => r.includes('未命中轻克重档位'))).toBe(true);

    // Positive lightTiers feeDelta and lightWeightStep deltaPerStep rejected in both normalize and calculate
    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      weightRules: { baseMinGsm: 400, baseMaxGsm: 500, lightTiers: [{ maxGsm: 399, feeDelta: 3 }], heavyTiers: [] },
    })).toThrow(/小于或等于 0/);
    expect(() => calculateFabricCost(
      makeSyntheticStandard({
        weightRules: { baseMinGsm: 400, baseMaxGsm: 500, lightTiers: [{ maxGsm: 399, feeDelta: 3 }], heavyTiers: [] },
      }),
      SYNTHETIC_MATERIALS,
      { ...baseCalc, meterWeightGsm: 350 },
    )).toThrow(/小于或等于 0/);
    expect(() => calculateFabricCost(
      makeSyntheticStandard({
        weightRules: { baseMinGsm: 400, baseMaxGsm: 500, lightWeightStep: { stepGsm: 50, deltaPerStep: 2 }, heavyTiers: [] },
      }),
      SYNTHETIC_MATERIALS,
      { ...baseCalc, meterWeightGsm: 350 },
    )).toThrow(/小于或等于 0/);

    // Overlapping & out-of-bounds lightTiers / heavyTiers rejected; exact boundary equality allowed
    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      weightRules: {
        baseMinGsm: 400, baseMaxGsm: 500, heavyTiers: [],
        lightTiers: [{ minGsm: 200, maxGsm: 300, feeDelta: -2 }, { minGsm: 300, maxGsm: 399, feeDelta: -1 }],
      },
    })).toThrow(/轻克重档位区间存在重叠/);
    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      weightRules: {
        baseMinGsm: 400, baseMaxGsm: 500, heavyTiers: [],
        lightTiers: [{ maxGsm: 401, feeDelta: -1 }],
      },
    })).toThrow(/不能大于基准最小米克重/);
    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      weightRules: {
        baseMinGsm: 400, baseMaxGsm: 500,
        heavyTiers: [{ minGsm: 501, maxGsm: 600, feeDelta: 2 }, { minGsm: 600, maxGsm: 700, feeDelta: 5 }],
      },
    })).toThrow(/重克重档位区间存在重叠/);
    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      weightRules: {
        baseMinGsm: 400, baseMaxGsm: 500,
        heavyTiers: [{ minGsm: 499, maxGsm: 600, feeDelta: 2 }],
      },
    })).toThrow(/不能小于基准最大米克重/);
    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      weightRules: {
        baseMinGsm: 400, baseMaxGsm: 500,
        lightTiers: [{ maxGsm: 400, feeDelta: -1 }],
        heavyTiers: [{ minGsm: 500, maxGsm: 600, feeDelta: 2 }],
      },
    })).not.toThrow();

    // 4. BigInt -> JS number safe integer guard
    const overflowStd = makeSyntheticStandard({
      weightRules: { baseMinGsm: 1, baseMaxGsm: 1_000_000_000, heavyTiers: [] },
      orderTiers: [{
        id: 'tier-ov', label: '常规', colorCondition: { maxColors: 2 },
        minMeters: 1, processingAdjustment: 0, normalYieldFactor: 10,
      }],
    });
    expect(() => calculateFabricCost(overflowStd, SYNTHETIC_MATERIALS, {
      meterWeightGsm: 1_000_000_000,
      yarnCount: 10,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100, overridePricePerKg: 1_000_000_000 }],
    })).toThrow(/超出安全数值范围/);

    // 5. Reserved prototype fiber keys rejected everywhere; normal fiber names accepted
    for (const reserved of ['constructor', 'prototype', '__proto__', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString']) {
      expect(() => normalizeFabricCostMaterialInput({ name: '测试', fiberKey: reserved, pricePerKg: 100 })).toThrow(/保留关键字/);
      expect(() => normalizeFabricCostStandardInput({
        ...baseStdInput,
        orderTiers: [{ ...std.orderTiers[0], specialFiberYieldFactors: { [reserved]: 1.2 } }],
      })).toThrow(/保留关键字/);
    }
    expect(normalizeFabricCostMaterialInput({ name: '美利奴羊毛', fiberKey: 'merino_wool', pricePerKg: 100 }).fiberKey).toBe('merino_wool');

    // 6a. Empty exclusive order tier & overlapping order tiers rejected
    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      orderTiers: [{
        id: 't-empty', label: '空档', colorCondition: { maxColors: 2 },
        minMeters: 500, maxMeters: 500, maxMetersExclusive: true,
        processingAdjustment: 0, normalYieldFactor: 1.1,
      }],
    })).toThrow(/空区间/);
    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      orderTiers: [
        {
          id: 't-ov-1', label: '档一', colorCondition: { maxColors: 2 },
          minMeters: 100, maxMeters: 500,
          processingAdjustment: 0, normalYieldFactor: 1.1,
        },
        {
          id: 't-ov-2', label: '档二', colorCondition: { minColors: 2, maxColors: 4 },
          minMeters: 500, maxMeters: 1000,
          processingAdjustment: 0, normalYieldFactor: 1.1,
        },
      ],
    })).toThrow(/区间存在重叠/);

    // 6b. Same supplierId with multiple active standards sharing the highest version is rejected as ambiguous
    const v2a = makeSyntheticStandard({ id: 'std-v2-a', supplierId: 'sup-dup', version: 2 });
    const v2b = makeSyntheticStandard({ id: 'std-v2-b', supplierId: 'sup-dup', version: 2 });
    expect(() => selectActiveFabricCostStandard([v2a, v2b], { supplierId: 'sup-dup' })).toThrow(/多套同版本/);
    expect(() => selectActiveFabricCostStandard([v2a, v2b], { supplierName: '合成测试染织厂' })).toThrow(/多套同版本/);

    // 6c. JSON null compatibility for optional numeric fields
    const nullNorm = normalizeFabricCostStandardInput({
      ...baseStdInput,
      orderTiers: [{ ...std.orderTiers[0], specialDefaultYieldFactor: null as any }],
      weightRules: {
        baseMinGsm: 400,
        baseMaxGsm: 500,
        lightWeightStep: { stepGsm: 50, deltaPerStep: -2, maxDiscount: null as any },
        heavyTiers: [],
        manualReviewAboveGsm: null as any,
      },
    });
    expect(nullNorm.orderTiers[0].specialDefaultYieldFactor).toBeUndefined();
    expect(nullNorm.weightRules.lightWeightStep?.maxDiscount).toBeUndefined();
    expect(nullNorm.weightRules.manualReviewAboveGsm).toBeUndefined();
    expect(() => calculateFabricCost(
      makeSyntheticStandard({
        orderTiers: [{ ...std.orderTiers[0], specialDefaultYieldFactor: null as any }],
        weightRules: {
          baseMinGsm: 400,
          baseMaxGsm: 500,
          lightWeightStep: { stepGsm: 50, deltaPerStep: -2, maxDiscount: null as any },
          heavyTiers: [],
          manualReviewAboveGsm: null as any,
        },
      }),
      SYNTHETIC_MATERIALS,
      { ...baseCalc, orderMeters: 300, meterWeightGsm: 300 },
    )).not.toThrow();

    // 6d. Exact ratio sum error message beyond 0.01% tolerance
    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      compositions: [
        { fiberKey: 'fiber_a', ratioPercent: 50 },
        { fiberKey: 'fiber_b', ratioPercent: 49.9899 },
      ],
    })).toThrow(/99\.9899%/);

    // 6e. finishAddonIds rejects non-string and blank elements explicitly
    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      finishAddonIds: [123 as any],
    })).toThrow(/须为字符串/);
    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      finishAddonIds: ['   '],
    })).toThrow(/不能为空/);
  });

  it('Wave 88-Fix-D Red Team: overridePricePerKg isSpecialFiber consistency, heavyTiers/array guards, colorCondition null, selector trim, and JSON null fields', () => {
    const std = makeSyntheticStandard();
    const baseStdInput = {
      supplierName: std.supplierName,
      supplierId: std.supplierId,
      active: true,
      effectiveFrom: '2026-10-01',
      orderTiers: std.orderTiers,
      baseFeeMatrix: std.baseFeeMatrix,
      weightRules: std.weightRules,
      selvedgeTextFee: std.selvedgeTextFee,
      seriesAddons: std.seriesAddons,
      specialBlendAddons: std.specialBlendAddons,
      finishAddons: std.finishAddons,
    };
    const baseCalc = {
      meterWeightGsm: 400,
      yarnCount: 10,
      colorCount: 1,
      orderMeters: 1000,
    };

    // BLOCKER: duplicate fiberKey with overridePricePerKg infers isSpecialFiber when consistent, rejects when mixed
    const allSpecialMats: FabricCostMaterial[] = [
      ...SYNTHETIC_MATERIALS,
      {
        id: 'mat-special-x-alt',
        name: '特种纤维 X（备选）',
        fiberKey: 'fiber_x',
        isSpecialFiber: true,
        pricePerKg: 450,
        currency: 'CNY',
        updatedAt: '2026-10-01T00:00:00Z',
        updatedBy: '系统测试',
      },
    ];
    const resAllSpecial = calculateFabricCost(std, allSpecialMats, {
      ...baseCalc,
      compositions: [{ fiberKey: 'fiber_x', ratioPercent: 100, overridePricePerKg: 420 }],
    });
    expect(resAllSpecial.rawMaterialLines[0]).toMatchObject({
      fiberKey: 'fiber_x',
      priceSource: 'override',
      pricePerKg: 420,
      yieldSource: 'special_default',
      yieldFactor: 1.2,
    });
    expect(resAllSpecial.rawMaterialLines[0].materialId).toBeUndefined();

    const allNormalMats: FabricCostMaterial[] = [
      ...SYNTHETIC_MATERIALS,
      {
        id: 'mat-primary-a-alt',
        name: '主纤维 A（备选）',
        fiberKey: 'fiber_a',
        isSpecialFiber: false,
        pricePerKg: 130,
        currency: 'CNY',
        updatedAt: '2026-10-01T00:00:00Z',
        updatedBy: '系统测试',
      },
    ];
    const resAllNormal = calculateFabricCost(std, allNormalMats, {
      ...baseCalc,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100, overridePricePerKg: 120 }],
    });
    expect(resAllNormal.rawMaterialLines[0]).toMatchObject({
      fiberKey: 'fiber_a',
      priceSource: 'override',
      pricePerKg: 120,
      yieldSource: 'normal',
      yieldFactor: 1.15,
    });

    const mixedMats: FabricCostMaterial[] = [
      ...SYNTHETIC_MATERIALS,
      {
        id: 'mat-special-x-normal',
        name: '特种纤维 X（普通标记）',
        fiberKey: 'fiber_x',
        isSpecialFiber: false,
        pricePerKg: 200,
        currency: 'CNY',
        updatedAt: '2026-10-01T00:00:00Z',
        updatedBy: '系统测试',
      },
    ];
    expect(() => calculateFabricCost(std, mixedMats, {
      ...baseCalc,
      compositions: [{ fiberKey: 'fiber_x', ratioPercent: 100, overridePricePerKg: 300 }],
    })).toThrow(/特种标记不一致/);

    // Explicit isSpecialFiber resolves mixed conflict cleanly
    const resMixedExplicit = calculateFabricCost(std, mixedMats, {
      ...baseCalc,
      compositions: [{ fiberKey: 'fiber_x', ratioPercent: 100, overridePricePerKg: 300, isSpecialFiber: true }],
    });
    expect(resMixedExplicit.rawMaterialLines[0].yieldSource).toBe('special_default');

    // SHOULD_FIX #1: non-array / malformed heavyTiers, orderTiers, seriesAddons, finishAddons throw FabricCostError (not TypeError)
    const heavyInvalid = makeSyntheticStandard({
      weightRules: { baseMinGsm: 400, baseMaxGsm: 500, heavyTiers: [null as any] },
    });
    expect(() => calculateFabricCost(heavyInvalid, SYNTHETIC_MATERIALS, {
      ...baseCalc, meterWeightGsm: 550, compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    })).toThrow(FabricCostError);
    expect(() => calculateFabricCost(
      makeSyntheticStandard({ orderTiers: 'bad' as any }),
      SYNTHETIC_MATERIALS,
      { ...baseCalc, compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }] },
    )).toThrow(FabricCostError);
    expect(() => calculateFabricCost(
      makeSyntheticStandard({ seriesAddons: {} as any }),
      SYNTHETIC_MATERIALS,
      { ...baseCalc, seriesAddonId: 'ser-1', compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }] },
    )).toThrow(FabricCostError);
    expect(() => calculateFabricCost(
      makeSyntheticStandard({ finishAddons: 'bad' as any }),
      SYNTHETIC_MATERIALS,
      { ...baseCalc, finishAddonIds: ['fin-brush'], compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }] },
    )).toThrow(FabricCostError);

    // heavyTiers exceeding top tier triggers reviewReasons & needsManualReview = true
    const heavyTopStd = makeSyntheticStandard({
      weightRules: {
        baseMinGsm: 400,
        baseMaxGsm: 500,
        heavyTiers: [{ minGsm: 501, maxGsm: 700, feeDelta: 5 }],
      },
    });
    const heavyTopRes = calculateFabricCost(heavyTopStd, SYNTHETIC_MATERIALS, {
      ...baseCalc, meterWeightGsm: 850, compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    });
    expect(heavyTopRes.weightAdjustment).toBe(5);
    expect(heavyTopRes.needsManualReview).toBe(true);
    expect(heavyTopRes.reviewReasons.some(r => r.includes('超过重克重最高配置档位') && r.includes('请人工核对'))).toBe(true);

    // SHOULD_FIX #2: colorCondition JSON null treated as unbounded in both normalize and calculate
    const nullColorNorm = normalizeFabricCostStandardInput({
      ...baseStdInput,
      orderTiers: [{
        id: 't-null-color',
        label: '全色数',
        colorCondition: { minColors: null as any, maxColors: null as any },
        minMeters: 100,
        processingAdjustment: 0,
        normalYieldFactor: 1.15,
      }],
    });
    expect(nullColorNorm.orderTiers[0].colorCondition).toEqual({});
    const nullColorRes = calculateFabricCost(
      makeSyntheticStandard({
        orderTiers: [{
          id: 't-null-color',
          label: '全色数',
          colorCondition: { minColors: null as any, maxColors: null as any },
          minMeters: 100,
          processingAdjustment: 0,
          normalYieldFactor: 1.15,
        }],
      }),
      SYNTHETIC_MATERIALS,
      { ...baseCalc, colorCount: 5, compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }] },
    );
    expect(nullColorRes.matchedOrderTier.id).toBe('t-null-color');

    // NOTE: selectActiveFabricCostStandard trims standardId & supplierId
    expect(selectActiveFabricCostStandard([std], { standardId: `  ${std.id}  ` }).id).toBe(std.id);
    expect(selectActiveFabricCostStandard([std], { supplierId: `  ${std.supplierId}  ` }).id).toBe(std.id);
    expect(selectActiveFabricCostStandard([std], { standardId: '   ', supplierId: '   ' }).id).toBe(std.id);

    // NOTE: JSON null accepted for material spec/note, standard note, calc finishAddonIds/customSpecialAddons
    const matNull = normalizeFabricCostMaterialInput({
      name: '主纤维 A',
      fiberKey: 'fiber_a',
      pricePerKg: 100,
      spec: null as any,
      note: null as any,
    });
    expect(matNull.spec).toBeUndefined();
    expect(matNull.note).toBeUndefined();
    const stdNullNote = normalizeFabricCostStandardInput({ ...baseStdInput, note: null as any });
    expect(stdNullNote.note).toBeUndefined();
    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
      finishAddonIds: null as any,
      customSpecialAddons: null as any,
    })).not.toThrow();
  });

  it('W116 rejects non-boolean values for optional boolean flags instead of truthy coercion', () => {
    const std = makeSyntheticStandard();
    const baseStdInput = {
      supplierName: std.supplierName,
      supplierId: std.supplierId,
      active: true,
      effectiveFrom: '2026-10-01',
      orderTiers: std.orderTiers,
      baseFeeMatrix: std.baseFeeMatrix,
      weightRules: std.weightRules,
      selvedgeTextFee: std.selvedgeTextFee,
      seriesAddons: std.seriesAddons,
      specialBlendAddons: std.specialBlendAddons,
      finishAddons: std.finishAddons,
    };
    const baseCalc = {
      meterWeightGsm: 400,
      yarnCount: 10,
      colorCount: 1,
      orderMeters: 1000,
    };

    // material.isSpecialFiber
    for (const bad of ['false', 'true', 1, 0, null, {}]) {
      expect(() => normalizeFabricCostMaterialInput({
        name: '异常纤维',
        fiberKey: 'fiber_a',
        pricePerKg: 100,
        isSpecialFiber: bad as any,
      })).toThrow(/须为布尔值/);
    }
    expect(normalizeFabricCostMaterialInput({
      name: '普通纤维',
      fiberKey: 'fiber_a',
      pricePerKg: 100,
      isSpecialFiber: false,
    }).isSpecialFiber).toBeUndefined();

    // standard orderTier.maxMetersExclusive
    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      orderTiers: [{
        ...std.orderTiers[0],
        maxMetersExclusive: 'false' as any,
      }],
    })).toThrow(/须为布尔值/);

    // standard finishAddon.requiresBackingMaterialPrice (both percent and fixed)
    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      finishAddons: [{ id: 'fin-p', name: '复合', kind: 'percent', percent: 10, requiresBackingMaterialPrice: 'false' as any }],
    })).toThrow(/须为布尔值/);
    expect(() => normalizeFabricCostStandardInput({
      ...baseStdInput,
      finishAddons: [{ id: 'fin-f', name: '拉毛', kind: 'fixed', feePerMeter: 2, requiresBackingMaterialPrice: 1 as any }],
    })).toThrow(/须为布尔值/);

    // calculateFabricCost composition.isSpecialFiber
    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100, isSpecialFiber: 'false' as any }],
    })).toThrow(/须为布尔值/);
    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100, isSpecialFiber: null as any }],
    })).toThrow(/须为布尔值/);

    // calculateFabricCost hasSelvedgeText
    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      hasSelvedgeText: 'false' as any,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    })).toThrow(/须为布尔值/);

    // W116-R2: composition.label must be string <= 200 chars (undefined/null allowed)
    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100, label: 123 as any }],
    })).toThrow(FabricCostError);
    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100, label: 'x'.repeat(201) }],
    })).toThrow(FabricCostError);
    expect(calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100, label: null as any }],
    }).rawMaterialLines[0].label).toBeTruthy();

    // W116-R2: optionalBool symmetry inside matchOrderTier and percentAddons
    const badTierStd = makeSyntheticStandard({
      orderTiers: [{ ...std.orderTiers[0], maxMeters: 2000, maxMetersExclusive: 'false' as any }],
    });
    expect(() => calculateFabricCost(badTierStd, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    })).toThrow(/须为布尔值/);
    const badFinishStd = makeSyntheticStandard({
      finishAddons: [{ id: 'fin-pct-bad', name: '异常后整理', kind: 'percent', percent: 10, requiresBackingMaterialPrice: 'false' as any }],
    });
    expect(() => calculateFabricCost(badFinishStd, SYNTHETIC_MATERIALS, {
      ...baseCalc,
      finishAddonIds: ['fin-pct-bad'],
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    })).toThrow(/须为布尔值/);
  });

  it('W126-S1: avoids double-applying top-level backingMaterialPrice across multiple percent addons, requires per-addon prices when multiple require backing, and rejects negative customSpecialAddons', () => {
    const std = makeSyntheticStandard({
      finishAddons: [
        { id: 'fin-bond-a', name: '复合底布 A', kind: 'percent', percent: 10, requiresBackingMaterialPrice: true },
        { id: 'fin-bond-b', name: '复合底布 B', kind: 'percent', percent: 15, requiresBackingMaterialPrice: true },
        { id: 'fin-opt-1', name: '普通百分比整理 1', kind: 'percent', percent: 5 },
        { id: 'fin-opt-2', name: '普通百分比整理 2', kind: 'percent', percent: 8 },
      ],
    });
    const baseInput = {
      meterWeightGsm: 400,
      yarnCount: 10,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    };
    // baseExFactory = 0.4 * 100 * 1.15 + 20 = 66

    // 1. A (需复合材料价) + B (不需) 仅传顶层 backingMaterialPrice = 24 -> 仅 A 回退使用 24，B 保持 0 不重复叠加
    const mixed = calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseInput,
      finishAddonIds: ['fin-bond-a', 'fin-opt-1'],
      backingMaterialPrice: 24,
    });
    expect(mixed.percentFinishFees).toEqual([
      { id: 'fin-bond-a', name: '复合底布 A', percent: 10, backingMaterialPrice: 24, feePerMeter: 9 },
      { id: 'fin-opt-1', name: '普通百分比整理 1', percent: 5, backingMaterialPrice: 0, feePerMeter: 3.3 },
    ]);
    expect(mixed.percentFinishTotal).toBe(12.3);
    expect(mixed.finalExFactoryPriceCny).toBe(78.3);

    // 2. W135 P2-2: 两个均不需要复合材料价的多选项 + 显式传入顶层 backingMaterialPrice 且未按项全部指定时 -> 拒绝静默丢弃，抛出 VALIDATION
    try {
      calculateFabricCost(std, SYNTHETIC_MATERIALS, {
        ...baseInput,
        finishAddonIds: ['fin-opt-1', 'fin-opt-2'],
        backingMaterialPrice: 24,
      });
      expect.unreachable('expected FabricCostError VALIDATION');
    } catch (err) {
      expect(err).toBeInstanceOf(FabricCostError);
      expect((err as FabricCostError).code).toBe('VALIDATION');
      expect((err as FabricCostError).message).toMatch(/finishAddonBackingPrices/);
    }
    try {
      calculateFabricCost(std, SYNTHETIC_MATERIALS, {
        ...baseInput,
        finishAddonIds: ['fin-opt-1', 'fin-opt-2'],
        backingMaterialPrice: 24,
        finishAddonBackingPrices: { 'fin-opt-1': 12 },
      });
      expect.unreachable('expected FabricCostError VALIDATION');
    } catch (err) {
      expect(err).toBeInstanceOf(FabricCostError);
      expect((err as FabricCostError).code).toBe('VALIDATION');
      expect((err as FabricCostError).message).toMatch(/finishAddonBackingPrices/);
    }
    // 顶层 backingMaterialPrice = 0 同样属显式传入，存在未指定项时也须拒收
    try {
      calculateFabricCost(std, SYNTHETIC_MATERIALS, {
        ...baseInput,
        finishAddonIds: ['fin-opt-1', 'fin-opt-2'],
        backingMaterialPrice: 0,
      });
      expect.unreachable('expected FabricCostError VALIDATION');
    } catch (err) {
      expect(err).toBeInstanceOf(FabricCostError);
      expect((err as FabricCostError).code).toBe('VALIDATION');
      expect((err as FabricCostError).message).toMatch(/finishAddonBackingPrices/);
    }
    // 按项填写 finishAddonBackingPrices（含不传顶层价仅填部分项、或全部指定）均正常通过
    const optionalSplit = calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseInput,
      finishAddonIds: ['fin-opt-1', 'fin-opt-2'],
      finishAddonBackingPrices: { 'fin-opt-1': 12 },
    });
    expect(optionalSplit.percentFinishFees.map(f => ({ id: f.id, backing: f.backingMaterialPrice }))).toEqual([
      { id: 'fin-opt-1', backing: 12 },
      { id: 'fin-opt-2', backing: 0 },
    ]);
    const optionalAllSpecified = calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseInput,
      finishAddonIds: ['fin-opt-1', 'fin-opt-2'],
      backingMaterialPrice: 24,
      finishAddonBackingPrices: { 'fin-opt-1': 12, 'fin-opt-2': 0 },
    });
    expect(optionalAllSpecified.percentFinishFees.map(f => ({ id: f.id, backing: f.backingMaterialPrice }))).toEqual([
      { id: 'fin-opt-1', backing: 12 },
      { id: 'fin-opt-2', backing: 0 },
    ]);
    // 显式传 null 视同未传入顶层价，不报错且两者均为 0
    const optionalNullTop = calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseInput,
      finishAddonIds: ['fin-opt-1', 'fin-opt-2'],
      backingMaterialPrice: null as any,
    });
    expect(optionalNullTop.percentFinishFees.map(f => f.backingMaterialPrice)).toEqual([0, 0]);
    // finishAddonBackingPrices 中显式传 null 与顶层 null 对称：视同未填，存在顶层价时仍须拒收，无顶层价时回落为 0
    try {
      calculateFabricCost(std, SYNTHETIC_MATERIALS, {
        ...baseInput,
        finishAddonIds: ['fin-opt-1', 'fin-opt-2'],
        backingMaterialPrice: 24,
        finishAddonBackingPrices: { 'fin-opt-1': 12, 'fin-opt-2': null as any },
      });
      expect.unreachable('expected FabricCostError VALIDATION');
    } catch (err) {
      expect(err).toBeInstanceOf(FabricCostError);
      expect((err as FabricCostError).code).toBe('VALIDATION');
      expect((err as FabricCostError).message).toMatch(/finishAddonBackingPrices/);
    }
    const optionalNullPerAddonNoTop = calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseInput,
      finishAddonIds: ['fin-opt-1', 'fin-opt-2'],
      finishAddonBackingPrices: { 'fin-opt-1': 12, 'fin-opt-2': null as any },
    });
    expect(optionalNullPerAddonNoTop.percentFinishFees.map(f => ({ id: f.id, backing: f.backingMaterialPrice }))).toEqual([
      { id: 'fin-opt-1', backing: 12 },
      { id: 'fin-opt-2', backing: 0 },
    ]);

    // 3. 多个需复合材料价项未分填 finishAddonBackingPrices 而只传顶层 backingMaterialPrice -> 显式报错提示分别填写
    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseInput,
      finishAddonIds: ['fin-bond-a', 'fin-bond-b'],
      backingMaterialPrice: 24,
    })).toThrow(/分别填写/);
    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseInput,
      finishAddonIds: ['fin-bond-a', 'fin-bond-b'],
      backingMaterialPrice: 24,
      finishAddonBackingPrices: { 'fin-bond-a': 20 },
    })).toThrow(/分别填写/);

    // 4. 分填 finishAddonBackingPrices 时正常核算，且未要求项不吃顶层 backingMaterialPrice
    const split = calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseInput,
      finishAddonIds: ['fin-bond-a', 'fin-bond-b', 'fin-opt-1'],
      backingMaterialPrice: 50,
      finishAddonBackingPrices: { 'fin-bond-a': 20, 'fin-bond-b': 30 },
    });
    expect(split.percentFinishFees.map(f => ({ id: f.id, backing: f.backingMaterialPrice }))).toEqual([
      { id: 'fin-bond-a', backing: 20 },
      { id: 'fin-bond-b', backing: 30 },
      { id: 'fin-opt-1', backing: 0 },
    ]);

    // 5. 与前端 W68 契约对齐：拒绝负的其它特殊加工金额
    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseInput,
      customSpecialAddons: [{ name: '非法减费', feePerMeter: -5 }],
    })).toThrow(FabricCostError);
    expect(() => calculateFabricCost(std, SYNTHETIC_MATERIALS, {
      ...baseInput,
      customSpecialAddons: [{ name: '免费测试', feePerMeter: 0 }],
    })).not.toThrow();
  });

  it('W176: redacts supplierName and internal material.name from errors only when redactSensitiveNames is true', () => {
    const disabledStd = makeSyntheticStandard({
      id: 'std-disabled-secret',
      supplierName: '内部机密供应商甲',
      version: 3,
      active: false,
    });
    expect(() => selectActiveFabricCostStandard([disabledStd], { standardId: 'std-disabled-secret' }))
      .toThrow('内部机密供应商甲 V3');
    expect(() => selectActiveFabricCostStandard([disabledStd], { standardId: 'std-disabled-secret' }, { redactSensitiveNames: true }))
      .toThrow('核价标准「V3」已停用');
    try {
      selectActiveFabricCostStandard([disabledStd], { standardId: 'std-disabled-secret' }, { redactSensitiveNames: true });
    } catch (err) {
      expect((err as Error).message).not.toContain('内部机密供应商甲');
    }

    const activeStd = makeSyntheticStandard();
    const secretMaterials: FabricCostMaterial[] = [
      {
        id: 'mat-secret-1',
        name: '私密高价羊绒原料X',
        fiberKey: 'fiber_a',
        pricePerKg: 100,
        currency: 'CNY',
        updatedAt: '2026-01-01T00:00:00.000Z',
        updatedBy: 'tester',
      },
      {
        id: 'mat-secret-bad-price',
        name: '异常单价内部料Y',
        fiberKey: 'fiber_bad',
        pricePerKg: -5,
        currency: 'CNY',
        updatedAt: '2026-01-01T00:00:00.000Z',
        updatedBy: 'tester',
      },
      {
        id: 'mat-secret-bad-flag',
        name: '异常标记内部料Z',
        fiberKey: 'fiber_flag',
        pricePerKg: 80,
        isSpecialFiber: 'yes' as unknown as boolean,
        currency: 'CNY',
        updatedAt: '2026-01-01T00:00:00.000Z',
        updatedBy: 'tester',
      },
      {
        id: 'mat-secret-dup-1',
        name: '重复键内部料1',
        fiberKey: 'fiber_dup',
        pricePerKg: 90,
        isSpecialFiber: 'bad' as unknown as boolean,
        currency: 'CNY',
        updatedAt: '2026-01-01T00:00:00.000Z',
        updatedBy: 'tester',
      },
      {
        id: 'mat-secret-dup-2',
        name: '重复键内部料2',
        fiberKey: 'fiber_dup',
        pricePerKg: 95,
        isSpecialFiber: false,
        currency: 'CNY',
        updatedAt: '2026-01-01T00:00:00.000Z',
        updatedBy: 'tester',
      },
    ];
    const common = { meterWeightGsm: 300, yarnCount: 20, colorCount: 1, orderMeters: 1000 };

    // 1. FiberKey mismatch
    expect(() => calculateFabricCost(activeStd, secretMaterials, {
      ...common,
      compositions: [{ materialId: 'mat-secret-1', fiberKey: 'fiber_b', ratioPercent: 100 }],
    })).toThrow('私密高价羊绒原料X');
    expect(() => calculateFabricCost(activeStd, secretMaterials, {
      ...common,
      compositions: [{ materialId: 'mat-secret-1', fiberKey: 'fiber_b', ratioPercent: 100 }],
    }, { redactSensitiveNames: true })).toThrow(/与关联原料的纤维键（fiber_a）不一致/);
    try {
      calculateFabricCost(activeStd, secretMaterials, {
        ...common,
        compositions: [{ materialId: 'mat-secret-1', fiberKey: 'fiber_b', ratioPercent: 100 }],
      }, { redactSensitiveNames: true });
    } catch (err) {
      expect((err as Error).message).not.toContain('私密高价羊绒原料X');
    }

    // 2. Invalid material pricePerKg
    expect(() => calculateFabricCost(activeStd, secretMaterials, {
      ...common,
      compositions: [{ fiberKey: 'fiber_bad', ratioPercent: 100 }],
    })).toThrow('异常单价内部料Y');
    try {
      calculateFabricCost(activeStd, secretMaterials, {
        ...common,
        compositions: [{ fiberKey: 'fiber_bad', ratioPercent: 100 }],
      }, { redactSensitiveNames: true });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect((err as Error).message).toContain('fiber_bad');
      expect((err as Error).message).not.toContain('异常单价内部料Y');
    }

    // 3. Invalid material isSpecialFiber flag
    expect(() => calculateFabricCost(activeStd, secretMaterials, {
      ...common,
      compositions: [{ fiberKey: 'fiber_flag', ratioPercent: 100 }],
    })).toThrow('异常标记内部料Z');
    try {
      calculateFabricCost(activeStd, secretMaterials, {
        ...common,
        compositions: [{ fiberKey: 'fiber_flag', ratioPercent: 100 }],
      }, { redactSensitiveNames: true });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect((err as Error).message).toContain('fiber_flag');
      expect((err as Error).message).not.toContain('异常标记内部料Z');
    }

    // 4. Duplicate fiberKey candidates with invalid isSpecialFiber and overridePricePerKg
    expect(() => calculateFabricCost(activeStd, secretMaterials, {
      ...common,
      compositions: [{ fiberKey: 'fiber_dup', ratioPercent: 100, overridePricePerKg: 100 }],
    })).toThrow('重复键内部料1');
    try {
      calculateFabricCost(activeStd, secretMaterials, {
        ...common,
        compositions: [{ fiberKey: 'fiber_dup', ratioPercent: 100, overridePricePerKg: 100 }],
      }, { redactSensitiveNames: true });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect((err as Error).message).toContain('fiber_dup');
      expect((err as Error).message).not.toContain('重复键内部料1');
    }

    // 5. Invalid overridePricePerKg with materialId
    expect(() => calculateFabricCost(activeStd, secretMaterials, {
      ...common,
      compositions: [{ materialId: 'mat-secret-1', fiberKey: 'fiber_a', ratioPercent: 100, overridePricePerKg: -1 }],
    })).toThrow('私密高价羊绒原料X');
    try {
      calculateFabricCost(activeStd, secretMaterials, {
        ...common,
        compositions: [{ materialId: 'mat-secret-1', fiberKey: 'fiber_a', ratioPercent: 100, overridePricePerKg: -1 }],
      }, { redactSensitiveNames: true });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect((err as Error).message).toContain('fiber_a');
      expect((err as Error).message).not.toContain('私密高价羊绒原料X');
    }

    // 6. Redact internal finishAddon name, specialBlendAddon name, and orderTier label
    const secretRuleStd = makeSyntheticStandard({
      orderTiers: [
        {
          id: 'tier-secret-1',
          label: '内部保密大客户阶梯甲',
          colorCondition: { minColors: 1 },
          minMeters: 100,
          maxMeters: 2000,
          maxMetersExclusive: 'bad' as unknown as boolean,
          processingAdjustment: 0,
          normalYieldFactor: 1.1,
        },
      ],
      specialBlendAddons: [
        {
          id: 'blend-secret-1',
          name: '内部保密特种混纺规则甲',
          primaryFiberKey: 'fiber_a',
          secondaryFiberKey: 'fiber_b',
          tiers: [{ ratioPercent: 20, feeDelta: -1 }],
        },
      ],
      finishAddons: [
        { id: 'fin-fixed-secret', name: '内部保密固定后整理', kind: 'fixed', feePerMeter: 1.12345 },
        { id: 'fin-pct-secret', name: '内部保密比例后整理', kind: 'percent', percent: 999, requiresBackingMaterialPrice: false },
      ],
    });
    const expectRedacted = (fn: () => unknown, secret: string, expectedFallback: string) => {
      try {
        fn();
        expect.unreachable('should have thrown');
      } catch (err) {
        const msg = (err as Error).message;
        expect(msg).toContain(expectedFallback);
        expect(msg).not.toContain(secret);
      }
    };
    expectRedacted(
      () => calculateFabricCost(secretRuleStd, SYNTHETIC_MATERIALS, { ...common, compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }] }, { redactSensitiveNames: true }),
      '内部保密大客户阶梯甲',
      'tier-secret-1',
    );
    const validTierStd = makeSyntheticStandard({
      orderTiers: [{
        id: 'tier-secret-2',
        label: '内部保密阶梯乙',
        colorCondition: { minColors: 1 },
        minMeters: 100,
        processingAdjustment: 0,
        normalYieldFactor: 1.1,
        specialFiberYieldFactors: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`k${i}`, 1.1])),
      }],
    });
    expectRedacted(
      () => calculateFabricCost(validTierStd, SYNTHETIC_MATERIALS, { ...common, compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }] }, { redactSensitiveNames: true }),
      '内部保密阶梯乙',
      'tier-secret-2',
    );
    const blendOnlyStd = makeSyntheticStandard({ specialBlendAddons: secretRuleStd.specialBlendAddons, finishAddons: secretRuleStd.finishAddons });
    expectRedacted(
      () => calculateFabricCost(blendOnlyStd, SYNTHETIC_MATERIALS, { ...common, compositions: [{ fiberKey: 'fiber_a', ratioPercent: 80 }, { fiberKey: 'fiber_b', ratioPercent: 20 }] }, { redactSensitiveNames: true }),
      '内部保密特种混纺规则甲',
      'blend-secret-1',
    );
    const badBlendTierStd = makeSyntheticStandard({
      specialBlendAddons: [{ id: 'blend-secret-2', name: '内部保密特种规则乙', primaryFiberKey: 'fiber_a', secondaryFiberKey: 'fiber_b', tiers: [null as unknown as { ratioPercent: number; feeDelta: number }] }],
    });
    expectRedacted(
      () => calculateFabricCost(badBlendTierStd, SYNTHETIC_MATERIALS, { ...common, compositions: [{ fiberKey: 'fiber_a', ratioPercent: 80 }, { fiberKey: 'fiber_b', ratioPercent: 20 }] }, { redactSensitiveNames: true }),
      '内部保密特种规则乙',
      'blend-secret-2',
    );
    const tooManyBlendTiersStd = makeSyntheticStandard({
      specialBlendAddons: [{ id: 'blend-secret-3', name: '内部保密特种规则丙', primaryFiberKey: 'fiber_a', secondaryFiberKey: 'fiber_b', tiers: Array.from({ length: 51 }, (_, i) => ({ ratioPercent: i + 1, feeDelta: 1 })) }],
    });
    expectRedacted(
      () => calculateFabricCost(tooManyBlendTiersStd, SYNTHETIC_MATERIALS, { ...common, compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }] }, { redactSensitiveNames: true }),
      '内部保密特种规则丙',
      'blend-secret-3',
    );
    expectRedacted(
      () => calculateFabricCost(blendOnlyStd, SYNTHETIC_MATERIALS, { ...common, compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }], finishAddonIds: ['fin-fixed-secret'] }, { redactSensitiveNames: true }),
      '内部保密固定后整理',
      'fin-fixed-secret',
    );
    expectRedacted(
      () => calculateFabricCost(blendOnlyStd, SYNTHETIC_MATERIALS, { ...common, compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }], finishAddonIds: ['fin-pct-secret'] }, { redactSensitiveNames: true }),
      '内部保密比例后整理',
      'fin-pct-secret',
    );
    const badReqFlagStd = makeSyntheticStandard({
      finishAddons: [{ id: 'fin-flag-secret', name: '内部保密标记后整理', kind: 'percent', percent: 10, requiresBackingMaterialPrice: 'yes' as unknown as boolean }],
    });
    expectRedacted(
      () => calculateFabricCost(badReqFlagStd, SYNTHETIC_MATERIALS, { ...common, compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }], finishAddonIds: ['fin-flag-secret'] }, { redactSensitiveNames: true }),
      '内部保密标记后整理',
      'fin-flag-secret',
    );
  });
});
