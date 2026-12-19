import { describe, expect, it } from 'vitest';
import {
  applyMistCommand,
  createMistState,
  getMistReviewTasks,
  type MistCommand,
  type MistContext,
  type MistState,
} from './mistWorkspace';
import { getMarketReviews, quotationMarginFloorBreaches } from './mistMarket';
import { lineBelowMarginFloor, quoteLineMarginPercent } from './mistQuotationMarginFloor';
import { MAX_FABRIC_COST_SNAPSHOTS } from './mistPlatform';
import { scopedWriteViolation } from './mistDataScopeCore';

function createFixture() {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `p15-${++seq}`,
    now: '2026-10-15T08:00:00Z',
    actorId: 'sales',
    actorName: '外贸业务员',
    authority: {
      businessReviewerId: 'manager',
      businessReviewerIds: ['manager'],
    },
  };
  let state: MistState = createMistState(ctx, 'empty');
  state.customers.push({
    id: 'cust-1',
    code: 'C-01',
    name: 'Nordic Wool AB',
    country: 'Sweden',
    city: 'Stockholm',
    industry: 'Apparel',
    owner: '外贸业务员',
    grade: 'A',
    currency: 'USD',
    terms: 'TT 30',
    incoterm: 'FOB',
    categories: '面料',
    creditLimit: 200000,
    since: '2026-01-01',
  });
  state.market.products.push({
    id: 'prod-fab-1',
    sku: 'FAB-W100',
    name: '精纺羊绒呢',
    category: 'fabric',
    status: 'active',
    season: 'AW26',
    supplierId: '',
    supplierCode: '',
    composition: '90% 羊毛 / 10% 羊绒',
    specification: '500g/m',
    color: '燕麦色',
    unit: '米',
    cost: '0',
    currency: 'CNY',
    sourceDevId: '',
    sourceVersionId: '',
    createdAt: ctx.now,
    updatedAt: ctx.now,
    fileIds: [],
    note: '',
  });

  const run = (command: MistCommand, override?: Partial<MistContext>) => {
    const res = applyMistCommand(state, command, { ...ctx, ...override });
    state = res.state;
    return res.result;
  };

  // 配置原料单价：wool、cashmere、silk、unused_linen
  const woolId = run({
    type: 'platform.fabricCost.material.save',
    payload: { name: '美利奴羊毛 70S', fiberKey: 'wool', pricePerKg: 120 },
  }).id!;
  const cashmereId = run({
    type: 'platform.fabricCost.material.save',
    payload: { name: '山羊绒', fiberKey: 'cashmere', isSpecialFiber: true, pricePerKg: 680 },
  }).id!;
  const silkId = run({
    type: 'platform.fabricCost.material.save',
    payload: { name: '桑蚕丝', fiberKey: 'silk', isSpecialFiber: true, pricePerKg: 520 },
  }).id!;
  const linenId = run({
    type: 'platform.fabricCost.material.save',
    payload: { name: '亚麻', fiberKey: 'linen', pricePerKg: 65 },
  }).id!;

  // 配置启用中的面料核价标准（引用 wool 作为主纤维、wool+cashmere 作为特种混纺、silk 作为阶梯特种纤维用毛率）
  const standardId = run({
    type: 'platform.fabricCost.standard.save',
    payload: {
      supplierName: '经纬染织一厂',
      active: true,
      effectiveFrom: '2026-01-01',
      orderTiers: [
        {
          id: 't1',
          label: '常规单色 500–2000m',
          colorCondition: { minColors: 1, maxColors: 3 },
          minMeters: 500,
          maxMeters: 2000,
          processingAdjustment: 0,
          normalYieldFactor: 1.15,
          specialDefaultYieldFactor: 1.25,
          specialFiberYieldFactors: { silk: 1.3 },
        },
      ],
      baseFeeMatrix: {
        primaryFiberThreshold: 60,
        primaryFiberKeys: ['wool'],
        yarnCountTiers: [
          { yarnCount: 16, highTierFee: 24, blendTierFee: 20 },
          { yarnCount: 24, highTierFee: 30, blendTierFee: 25 },
        ],
      },
      weightRules: {
        baseMinGsm: 400,
        baseMaxGsm: 600,
        heavyTiers: [{ minGsm: 600, maxGsm: 800, feeDelta: 4 }],
        manualReviewAboveGsm: 800,
      },
      seriesAddons: [],
      specialBlendAddons: [
        {
          id: 'sb-wc',
          name: '毛绒混纺加价',
          primaryFiberKey: 'wool',
          secondaryFiberKey: 'cashmere',
          tiers: [{ ratioPercent: 10, feeDelta: 6 }],
        },
      ],
      finishAddons: [],
    },
  }).id!;

  return {
    get state() {
      return state;
    },
    ctx,
    run,
    woolId,
    cashmereId,
    silkId,
    linenId,
    standardId,
  };
}

describe('P1-5: 面料工艺核价 → 退税定价带回报价 → 主管审批闭环与原料删除保护', () => {
  it('syncs netUsdCost and costBasis on platform.pricing.apply so margin floor breaches activate accurately', () => {
    const f = createFixture();

    // 1. 设置面料板块最低毛利率 25%
    f.run({
      type: 'market.marginFloor.set',
      payload: { family: 'fabric', minMarginPercent: '25', effectiveFrom: '2026-10-15', reason: '面料底价管控' },
    });

    // 2. 新建面料报价草稿（初始未填外币成本，因产品档案币种为 CNY 与报价 USD 不同）
    const quoteId = f.run({
      type: 'market.quotation.save',
      payload: {
        input: {
          customerId: 'cust-1',
          currency: 'USD',
          season: 'AW26',
          validUntil: '2026-12-31',
          deliveryTerms: 'FOB Shanghai',
          paymentTerms: 'TT 30',
          lines: [
            {
              productId: 'prod-fab-1',
              sourceDevId: '',
              sourceVersionId: '',
              name: '精纺羊绒呢',
              style: 'FAB-W100',
              specification: '500g/m',
              qty: '1000',
              unit: '米',
              price: '20.00',
              cost: '',
            },
          ],
        },
      },
    }).id!;
    const lineId = f.state.market.quotations[0].lines[0].id;
    expect(f.state.market.quotations[0].lines[0].cost).toBe('');
    expect(quotationMarginFloorBreaches(f.state.market.quotations[0])).toHaveLength(0);

    // 3. 保存面料核价快照，再做低加成退税定价（加成 15% => 销售毛利率 ≈ 13.06% < 底价线 25%）
    const snapId = f.run({
      type: 'platform.fabricCost.snapshot.save',
      payload: {
        standardId: f.standardId,
        fabricName: '精纺羊绒呢 500g',
        input: {
          meterWeightGsm: 500,
          yarnCount: 16,
          colorCount: 1,
          orderMeters: 1000,
          compositions: [
            { fiberKey: 'wool', ratioPercent: 90 },
            { fiberKey: 'cashmere', ratioPercent: 10 },
          ],
        },
      },
    }).id!;
    const snap = f.state.platform.fabricCostSnapshots!.find(s => s.id === snapId)!;

    const lowTrialId = f.run({
      type: 'platform.pricing.save',
      payload: {
        quotationId: quoteId,
        lineId,
        currency: 'USD',
        purchaseCostCny: snap.result.finalExFactoryPriceCny,
        refundRate: 13,
        exchangeRate: 7.2,
        profitMargin: 15,
        commissionRate: 0,
        basis: `面料核价 ${snap.code}，中行汇率 7.2`,
        fabricCostSnapshotId: snapId,
      },
    }).id!;
    const lowTrial = f.state.platform.pricing.find(r => r.id === lowTrialId)!;

    // 4. 带回报价：同步写入 line.cost = netUsdCost.toFixed(4) 与 costBasis = 'unverified'，激活底价线拦截！
    f.run({ type: 'platform.pricing.apply', payload: { id: lowTrialId, note: '带入低毛利试算价' } });
    const qAfterLow = f.state.market.quotations.find(q => q.id === quoteId)!;
    const lineAfterLow = qAfterLow.lines[0];
    expect(lineAfterLow.cost).toBe(lowTrial.netUsdCost.toFixed(4));
    expect(lineAfterLow.costBasis).toBe('unverified');
    expect(lineAfterLow.pricingTrialId).toBe(lowTrialId);
    expect(lineBelowMarginFloor(lineAfterLow)).toBe(true);
    const breaches = quotationMarginFloorBreaches(qAfterLow);
    expect(breaches).toHaveLength(1);
    expect(Number(breaches[0].margin)).toBeLessThan(25);
    expect(quoteLineMarginPercent(lineAfterLow.price, lineAfterLow.cost)).toBe(breaches[0].margin);

    // 5. 改为高加成试算（加成 45% => 销售毛利率 ≈ 31.03% ≥ 25%）带回后不再触碰底价线
    const highTrialId = f.run({
      type: 'platform.pricing.save',
      payload: {
        quotationId: quoteId,
        lineId,
        currency: 'USD',
        purchaseCostCny: snap.result.finalExFactoryPriceCny,
        refundRate: 13,
        exchangeRate: 7.2,
        profitMargin: 45,
        commissionRate: 0,
        basis: `面料核价 ${snap.code}，恢复目标毛利`,
        fabricCostSnapshotId: snapId,
      },
    }).id!;
    const highTrial = f.state.platform.pricing.find(r => r.id === highTrialId)!;
    f.run({ type: 'platform.pricing.apply', payload: { id: highTrialId, note: '调整为合理毛利' } });
    const qAfterHigh = f.state.market.quotations.find(q => q.id === quoteId)!;
    expect(qAfterHigh.lines[0].cost).toBe(highTrial.netUsdCost.toFixed(4));
    expect(qAfterHigh.lines[0].costBasis).toBe('unverified');
    expect(lineBelowMarginFloor(qAfterHigh.lines[0])).toBe(false);
    expect(quotationMarginFloorBreaches(qAfterHigh)).toHaveLength(0);
  });

  it('surfaces linked fabricCostSnapshot code and needsManualReview + reviewReasons in quotation approval reviews', () => {
    const f = createFixture();
    f.run({
      type: 'market.marginFloor.set',
      payload: { family: 'fabric', minMarginPercent: '25', effectiveFrom: '2026-10-15', reason: '底价线' },
    });
    const quoteId = f.run({
      type: 'market.quotation.save',
      payload: {
        input: {
          customerId: 'cust-1',
          currency: 'USD',
          season: 'AW26',
          validUntil: '2026-12-31',
          deliveryTerms: 'FOB Shanghai',
          paymentTerms: 'TT 30',
          lines: [
            {
              productId: 'prod-fab-1',
              sourceDevId: '',
              sourceVersionId: '',
              name: '超重特种羊绒呢',
              style: 'FAB-W900',
              specification: '900g/m',
              qty: '800',
              unit: '米',
              price: '35.00',
              cost: '',
            },
          ],
        },
      },
    }).id!;
    const lineId = f.state.market.quotations[0].lines[0].id;

    // 1. 触发 needsManualReview === true（超克重 900g > 800g 且含特殊加工）
    const warnSnapId = f.run({
      type: 'platform.fabricCost.snapshot.save',
      payload: {
        standardId: f.standardId,
        fabricName: '超重特种羊绒呢 900g',
        input: {
          meterWeightGsm: 900,
          yarnCount: 16,
          colorCount: 1,
          orderMeters: 800,
          compositions: [
            { fiberKey: 'wool', ratioPercent: 90 },
            { fiberKey: 'cashmere', ratioPercent: 10 },
          ],
          customSpecialAddons: [{ name: '双面手工顺毛', feePerMeter: 18 }],
        },
      },
    }).id!;
    const warnSnap = f.state.platform.fabricCostSnapshots!.find(s => s.id === warnSnapId)!;
    expect(warnSnap.result.needsManualReview).toBe(true);
    expect(warnSnap.result.reviewReasons.length).toBeGreaterThan(0);

    const warnTrialId = f.run({
      type: 'platform.pricing.save',
      payload: {
        quotationId: quoteId,
        lineId,
        currency: 'USD',
        purchaseCostCny: warnSnap.result.finalExFactoryPriceCny,
        refundRate: 13,
        exchangeRate: 7.2,
        profitMargin: 15,
        commissionRate: 0,
        basis: '超重特种工艺报价试算',
        fabricCostSnapshotId: warnSnapId,
      },
    }).id!;
    f.run({ type: 'platform.pricing.apply', payload: { id: warnTrialId, note: '带回报价送审' } });
    const firstReviewId = f.run({ type: 'market.quotation.submit', payload: { id: quoteId } }).reviewId!;

    const firstTask = getMistReviewTasks(f.state).find(t => t.id === firstReviewId)!;
    const trialRow = firstTask.details.find(d => d.label === '定价试算 · 第 1 行')!;
    expect(trialRow.value).toContain(`面料核价 ${warnSnap.code}`);
    expect(trialRow.value).toContain('需人工复核');
    for (const reason of warnSnap.result.reviewReasons) {
      expect(trialRow.value).toContain(reason);
    }
    const warnDetail = firstTask.details.find(d => d.label === '需人工复核')!;
    expect(warnDetail).toBeTruthy();
    expect(warnDetail.value).toContain(warnSnap.code);
    for (const reason of warnSnap.result.reviewReasons) {
      expect(warnDetail.value).toContain(reason);
    }
    // 同时因带回净成本触发底价线预警
    expect(firstTask.details.some(d => d.label === '低于最低毛利率')).toBe(true);

    // 2. 退回后改用无需人工复核的常规核价快照重提，第 2 轮不再误报需人工复核，第 1 轮历史记录仍完整留存
    f.run(
      { type: 'market.quotation.decide', payload: { id: quoteId, decision: 'rejected', note: '重核常规克重' } },
      { actorId: 'manager', actorName: '业务主管' },
    );
    const normalSnapId = f.run({
      type: 'platform.fabricCost.snapshot.save',
      payload: {
        standardId: f.standardId,
        fabricName: '常规精纺呢 500g',
        input: {
          meterWeightGsm: 500,
          yarnCount: 16,
          colorCount: 1,
          orderMeters: 800,
          compositions: [
            { fiberKey: 'wool', ratioPercent: 90 },
            { fiberKey: 'cashmere', ratioPercent: 10 },
          ],
        },
      },
    }).id!;
    const normalSnap = f.state.platform.fabricCostSnapshots!.find(s => s.id === normalSnapId)!;
    expect(normalSnap.result.needsManualReview).toBe(false);

    const normalTrialId = f.run({
      type: 'platform.pricing.save',
      payload: {
        quotationId: quoteId,
        lineId,
        currency: 'USD',
        purchaseCostCny: normalSnap.result.finalExFactoryPriceCny,
        refundRate: 13,
        exchangeRate: 7.2,
        profitMargin: 40,
        commissionRate: 0,
        basis: '常规克重试算',
        fabricCostSnapshotId: normalSnapId,
      },
    }).id!;
    f.run({ type: 'platform.pricing.apply', payload: { id: normalTrialId, note: '带回常规试算' } });
    const secondReviewId = f.run({ type: 'market.quotation.submit', payload: { id: quoteId } }).reviewId!;

    const allReviews = getMarketReviews(f.state);
    const round1 = allReviews.find(t => t.id === firstReviewId)!;
    const round2 = allReviews.find(t => t.id === secondReviewId)!;
    expect(round1.details.some(d => d.label === '需人工复核')).toBe(true);
    expect(round2.details.find(d => d.label === '定价试算 · 第 1 行')?.value).toContain(`面料核价 ${normalSnap.code}`);
    expect(round2.details.find(d => d.label === '定价试算 · 第 1 行')?.value).not.toContain('需人工复核');
    expect(round2.details.some(d => d.label === '需人工复核')).toBe(false);
    expect(round2.details.some(d => d.label === '低于最低毛利率')).toBe(false);
  });

  it('blocks platform.fabricCost.material.delete when referenced by active fabricCostStandards and allows delete after deactivation or with backup grade', () => {
    const f = createFixture();

    // 1. 拦截主纤维（primaryFiberKeys）、特种混纺（specialBlendAddons）、阶梯特种纤维用毛率（specialFiberYieldFactors）引用
    expect(() =>
      f.run({ type: 'platform.fabricCost.material.delete', payload: { id: f.woolId } }),
    ).toThrow(/经纬染织一厂 V1/);
    expect(() =>
      f.run({ type: 'platform.fabricCost.material.delete', payload: { id: f.cashmereId } }),
    ).toThrow(/经纬染织一厂 V1/);
    expect(() =>
      f.run({ type: 'platform.fabricCost.material.delete', payload: { id: f.silkId } }),
    ).toThrow(/经纬染织一厂 V1/);

    // 2. 未被任何启用中标准引用的原料可正常删除
    f.run({ type: 'platform.fabricCost.material.delete', payload: { id: f.linenId } });
    expect(f.state.platform.fabricCostMaterials?.some(m => m.id === f.linenId)).toBe(false);

    // 3. 同一 fiberKey 若存在多档规格原料，可删除多余档位，但删除最后一笔该 fiberKey 仍会被拦截
    const wool80Id = f.run({
      type: 'platform.fabricCost.material.save',
      payload: { name: '澳毛 80S', fiberKey: 'wool', pricePerKg: 145 },
    }).id!;
    f.run({ type: 'platform.fabricCost.material.delete', payload: { id: f.woolId } });
    expect(f.state.platform.fabricCostMaterials?.some(m => m.id === f.woolId)).toBe(false);
    expect(() =>
      f.run({ type: 'platform.fabricCost.material.delete', payload: { id: wool80Id } }),
    ).toThrow(/正被启用中的核价标准/);

    // 4. 停用该核价标准后，原本受保护的原料可顺利删除
    f.run({ type: 'platform.fabricCost.standard.status', payload: { id: f.standardId, active: false } });
    f.run({ type: 'platform.fabricCost.material.delete', payload: { id: wool80Id } });
    f.run({ type: 'platform.fabricCost.material.delete', payload: { id: f.cashmereId } });
    f.run({ type: 'platform.fabricCost.material.delete', payload: { id: f.silkId } });
    expect(f.state.platform.fabricCostMaterials).toEqual([]);
  });

  it('W116 projects snapshot.save input by whitelist, strips unknown blobs, enforces cap without evicting referenced snapshots', () => {
    const f = createFixture();
    const baseStd = f.state.platform.fabricCostStandards!.find(s => s.id === f.standardId)!;
    f.run({
      type: 'platform.fabricCost.standard.save',
      payload: {
        id: baseStd.id,
        supplierName: baseStd.supplierName,
        active: true,
        effectiveFrom: baseStd.effectiveFrom,
        orderTiers: baseStd.orderTiers,
        baseFeeMatrix: baseStd.baseFeeMatrix,
        weightRules: baseStd.weightRules,
        seriesAddons: baseStd.seriesAddons,
        specialBlendAddons: baseStd.specialBlendAddons,
        finishAddons: [
          { id: 'fin-bond', name: '复合百分比整理', kind: 'percent', percent: 10, requiresBackingMaterialPrice: true },
        ],
      },
    });
    const rawInput = {
      meterWeightGsm: 400,
      yarnCount: 28,
      colorCount: 2,
      orderMeters: 1500,
      compositions: [
        { materialId: f.woolId, fiberKey: 'WOOL', label: '  主料  ', ratioPercent: 100, extraBlob: 'x'.repeat(2000) },
      ],
      hasSelvedgeText: true,
      finishAddonIds: ['fin-bond', 'fin-bond'],
      finishAddonBackingPrices: { 'fin-bond': 20, unknownAddonKey: 999 },
      customSpecialAddons: [{ name: '  特殊洗水  ', feePerMeter: 3, hiddenField: 'drop' }],
      supplierQuoteCny: 90,
      attackerBlob: 'y'.repeat(5000),
      __proto__: { polluted: true },
    } as any;
    const saved = f.run({
      type: 'platform.fabricCost.snapshot.save',
      payload: { standardId: f.standardId, fabricName: '白名单测试布', input: rawInput },
    });
    const snap = f.state.platform.fabricCostSnapshots!.find(s => s.id === saved.id)!;
    expect((snap.input as any).attackerBlob).toBeUndefined();
    expect((snap.input.compositions[0] as any).extraBlob).toBeUndefined();
    expect(snap.input.compositions[0].fiberKey).toBe('wool');
    expect(snap.input.compositions[0].label).toBe('主料');
    expect(snap.input.finishAddonIds).toEqual(['fin-bond']);
    expect(snap.input.finishAddonBackingPrices).toEqual({ 'fin-bond': 20 });
    expect(snap.input.customSpecialAddons).toEqual([{ name: '特殊洗水', feePerMeter: 3 }]);
    expect(({} as any).polluted).toBeUndefined();

    // 构造满上限快照：最旧一条已被定价记录引用，其余均未引用 -> 新增时跳过已引用项，清理未引用旧项
    const referencedSnap = { ...structuredClone(snap), id: 'fc-ref-oldest', code: 'FC-REF-OLD' };
    f.state.platform.fabricCostSnapshots = [
      ...Array.from({ length: MAX_FABRIC_COST_SNAPSHOTS - 1 }, (_, i) => ({
        ...structuredClone(snap),
        id: `fc-unref-${i}`,
        code: `FC-UNREF-${i}`,
      })),
      referencedSnap,
    ];
    f.state.platform.pricing = [{
      id: 'pr-ref-1',
      orderId: '',
      quotationId: 'q-ref',
      lineId: 'ql-ref',
      purchaseCostCny: 80,
      refundRate: 13,
      exchangeRate: 7.2,
      profitMargin: 20,
      commissionRate: 0,
      basis: 'test',
      netUsdCost: 10,
      profitAmount: 2,
      commissionAmount: 0,
      finalUnitPrice: 12,
      createdAt: '2026-10-15T08:00:00Z',
      fabricCostSnapshotId: 'fc-ref-oldest',
    }];
    const afterPrune = f.run({
      type: 'platform.fabricCost.snapshot.save',
      payload: {
        standardId: f.standardId,
        fabricName: '新增触发裁剪',
        input: {
          meterWeightGsm: 400,
          yarnCount: 28,
          colorCount: 2,
          orderMeters: 1500,
          compositions: [{ materialId: f.woolId, fiberKey: 'wool', ratioPercent: 100 }],
        },
      },
    });
    expect(f.state.platform.fabricCostSnapshots).toHaveLength(MAX_FABRIC_COST_SNAPSHOTS);
    expect(f.state.platform.fabricCostSnapshots!.some(s => s.id === afterPrune.id)).toBe(true);
    expect(f.state.platform.fabricCostSnapshots!.some(s => s.id === 'fc-ref-oldest')).toBe(true);
    expect(f.state.platform.fabricCostSnapshots!.some(s => s.id === `fc-unref-${MAX_FABRIC_COST_SNAPSHOTS - 2}`)).toBe(false);

    // 若全部快照均被定价引用，则拒绝新增并报 LIMIT_EXCEEDED，绝不静默丢弃
    f.state.platform.pricing = f.state.platform.fabricCostSnapshots!.map((s, idx) => ({
      ...f.state.platform.pricing[0],
      id: `pr-all-${idx}`,
      fabricCostSnapshotId: s.id,
    }));
    expect(() =>
      f.run({
        type: 'platform.fabricCost.snapshot.save',
        payload: {
          standardId: f.standardId,
          input: {
            meterWeightGsm: 400,
            yarnCount: 28,
            colorCount: 2,
            orderMeters: 1500,
            compositions: [{ materialId: f.woolId, fiberKey: 'wool', ratioPercent: 100 }],
          },
        },
      }),
    ).toThrow(/已达上限/);
    try {
      f.run({
        type: 'platform.fabricCost.snapshot.save',
        payload: {
          standardId: f.standardId,
          input: {
            meterWeightGsm: 400,
            yarnCount: 28,
            colorCount: 2,
            orderMeters: 1500,
            compositions: [{ materialId: f.woolId, fiberKey: 'wool', ratioPercent: 100 }],
          },
        },
      });
    } catch (err: any) {
      expect(err.code).toBe('LIMIT_EXCEEDED');
    }
  });

  it('W116 blocks in-place mutation of fabricCost standard referenced by snapshots while allowing new version and unreferenced edits', () => {
    const f = createFixture();
    const existing = f.state.platform.fabricCostStandards!.find(s => s.id === f.standardId)!;

    // 1. 未被快照引用时可正常原地编辑
    f.run({
      type: 'platform.fabricCost.standard.save',
      payload: {
        id: existing.id,
        supplierName: existing.supplierName,
        active: existing.active,
        effectiveFrom: existing.effectiveFrom,
        orderTiers: existing.orderTiers,
        baseFeeMatrix: existing.baseFeeMatrix,
        weightRules: existing.weightRules,
        selvedgeTextFee: 2.5,
        seriesAddons: existing.seriesAddons,
        specialBlendAddons: existing.specialBlendAddons,
        finishAddons: existing.finishAddons,
      },
    });
    expect(f.state.platform.fabricCostStandards!.find(s => s.id === existing.id)!.selvedgeTextFee).toBe(2.5);

    // 2. 创建一条引用该标准的核价快照
    f.run({
      type: 'platform.fabricCost.snapshot.save',
      payload: {
        standardId: existing.id,
        input: {
          meterWeightGsm: 400,
          yarnCount: 28,
          colorCount: 2,
          orderMeters: 1500,
          compositions: [{ materialId: f.woolId, fiberKey: 'wool', ratioPercent: 100 }],
        },
      },
    });

    // 3. 原地修改费率或强制递增 version 均被 CONFLICT 拒绝
    let conflictErr: any;
    try {
      f.run({
        type: 'platform.fabricCost.standard.save',
        payload: {
          id: existing.id,
          supplierName: existing.supplierName,
          active: existing.active,
          effectiveFrom: existing.effectiveFrom,
          orderTiers: existing.orderTiers,
          baseFeeMatrix: existing.baseFeeMatrix,
          weightRules: existing.weightRules,
          selvedgeTextFee: 9.9,
          seriesAddons: existing.seriesAddons,
          specialBlendAddons: existing.specialBlendAddons,
          finishAddons: existing.finishAddons,
        },
      });
    } catch (err) {
      conflictErr = err;
    }
    expect(conflictErr?.code).toBe('CONFLICT');
    expect(f.state.platform.fabricCostStandards!.find(s => s.id === existing.id)!.selvedgeTextFee).toBe(2.5);

    expect(() =>
      f.run({
        type: 'platform.fabricCost.standard.save',
        payload: {
          id: existing.id,
          version: existing.version + 1,
          supplierName: existing.supplierName,
          active: existing.active,
          effectiveFrom: existing.effectiveFrom,
          orderTiers: existing.orderTiers,
          baseFeeMatrix: existing.baseFeeMatrix,
          weightRules: existing.weightRules,
          selvedgeTextFee: 2.5,
          seriesAddons: existing.seriesAddons,
          specialBlendAddons: existing.specialBlendAddons,
          finishAddons: existing.finishAddons,
        },
      }),
    ).toThrow(/复制新版/);

    // 4. 不带 id（复制新版）可正常保存为 V2，原 V1 保持不变
    const v2 = f.run({
      type: 'platform.fabricCost.standard.save',
      payload: {
        supplierName: existing.supplierName,
        active: true,
        effectiveFrom: existing.effectiveFrom,
        orderTiers: existing.orderTiers,
        baseFeeMatrix: existing.baseFeeMatrix,
        weightRules: existing.weightRules,
        selvedgeTextFee: 9.9,
        seriesAddons: existing.seriesAddons,
        specialBlendAddons: existing.specialBlendAddons,
        finishAddons: existing.finishAddons,
      },
    });
    expect(v2.id).not.toBe(existing.id);
    expect(v2.version).toBe(existing.version + 1);
    expect(f.state.platform.fabricCostStandards!.find(s => s.id === existing.id)!.selvedgeTextFee).toBe(2.5);
    expect(f.state.platform.fabricCostStandards!.find(s => s.id === v2.id)!.selvedgeTextFee).toBe(9.9);

    // 5. NIT-2: 已引用标准仅改 active / note（不改费率、规则、版本号）可正常保存
    f.run({
      type: 'platform.fabricCost.standard.save',
      payload: {
        id: existing.id,
        supplierName: existing.supplierName,
        active: false,
        note: '旧版停用归档说明',
        effectiveFrom: existing.effectiveFrom,
        orderTiers: existing.orderTiers,
        baseFeeMatrix: existing.baseFeeMatrix,
        weightRules: existing.weightRules,
        selvedgeTextFee: 2.5,
        seriesAddons: existing.seriesAddons,
        specialBlendAddons: existing.specialBlendAddons,
        finishAddons: existing.finishAddons,
      },
    });
    const updatedMeta = f.state.platform.fabricCostStandards!.find(s => s.id === existing.id)!;
    expect(updatedMeta.active).toBe(false);
    expect(updatedMeta.note).toBe('旧版停用归档说明');
  });

  it('W116-R2 enforces scoped eviction (no cross-team delete, no scopedWriteViolation 404 deadlock), protects pending agentProposals, and strips invalid backingMaterialPrice', () => {
    const f = createFixture();
    const saved = f.run({
      type: 'platform.fabricCost.snapshot.save',
      payload: {
        standardId: f.standardId,
        fabricName: '脏辅助字段剥离',
        input: {
          meterWeightGsm: 400,
          yarnCount: 28,
          colorCount: 2,
          orderMeters: 1500,
          compositions: [{ materialId: f.woolId, fiberKey: 'wool', ratioPercent: 100 }],
          backingMaterialPrice: -5,
          supplierQuoteCny: undefined,
        },
      },
    });
    const sampleSnap = f.state.platform.fabricCostSnapshots!.find(s => s.id === saved.id)!;
    expect(sampleSnap.input.backingMaterialPrice).toBeUndefined();

    // 场景 A：满 500 条，最旧 498 条属他组（other-team），第 1 条属本人被 pending agentProposal 引用，第 2 条属本人未引用
    const ownPendingSnap = { ...structuredClone(sampleSnap), id: 'fc-own-pending', code: 'FC-PEND', createdById: 'sales' };
    const ownEvictSnap = { ...structuredClone(sampleSnap), id: 'fc-own-evict', code: 'FC-EVICT', createdById: 'sales' };
    const otherSnaps = Array.from({ length: MAX_FABRIC_COST_SNAPSHOTS - 2 }, (_, i) => ({
      ...structuredClone(sampleSnap),
      id: `fc-other-${i}`,
      code: `FC-OTH-${i}`,
      createdById: 'other-team',
    }));
    f.state.platform.fabricCostSnapshots = [ownPendingSnap, ownEvictSnap, ...otherSnaps];
    f.state.agentProposals = [{
      id: 'prop-pending-pricing',
      ownerId: 'sales',
      owner: '外贸业务员',
      command: { type: 'platform.pricing.save', payload: { fabricCostSnapshotId: 'fc-own-pending' } },
      risk: 'medium',
      summary: ['引用快照创建定价试算'],
      createdAt: '2026-10-15T08:00:00Z',
      state: 'pending',
    }];
    const beforeA = structuredClone(f.state);
    const createdA = f.run({
      type: 'platform.fabricCost.snapshot.save',
      payload: {
        standardId: f.standardId,
        fabricName: '受限用户新增',
        input: {
          meterWeightGsm: 400,
          yarnCount: 28,
          colorCount: 2,
          orderMeters: 1500,
          compositions: [{ materialId: f.woolId, fiberKey: 'wool', ratioPercent: 100 }],
        },
      },
    });
    const scope = { actorId: 'sales', userIds: ['sales'], teamIds: [] };
    // 关键：真实经 scopedWriteViolation 校验必须为 null（不触发 404 死锁）
    expect(scopedWriteViolation(beforeA, f.state, scope)).toBeNull();
    expect(f.state.platform.fabricCostSnapshots).toHaveLength(MAX_FABRIC_COST_SNAPSHOTS);
    expect(f.state.platform.fabricCostSnapshots!.some(s => s.id === createdA.id)).toBe(true);
    expect(f.state.platform.fabricCostSnapshots!.some(s => s.id === 'fc-own-evict')).toBe(false);
    expect(f.state.platform.fabricCostSnapshots!.some(s => s.id === 'fc-own-pending')).toBe(true);
    expect(f.state.platform.fabricCostSnapshots!.filter(s => s.createdById === 'other-team')).toHaveLength(MAX_FABRIC_COST_SNAPSHOTS - 2);

    // 场景 B：将刚创建的 createdA 也改为 pending 提议引用，使本人没有任何未引用旧项（其余全是 other-team）-> 抛 LIMIT_EXCEEDED，绝不删他组快照，不触发 404
    f.state.agentProposals!.push({
      id: 'prop-pending-pricing-2',
      ownerId: 'sales',
      owner: '外贸业务员',
      command: { type: 'platform.pricing.save', payload: { fabricCostSnapshotId: createdA.id } },
      risk: 'medium',
      summary: ['引用新快照创建定价试算'],
      createdAt: '2026-10-15T08:05:00Z',
      state: 'pending',
    });
    const beforeB = structuredClone(f.state);
    let limitErr: any;
    try {
      f.run({
        type: 'platform.fabricCost.snapshot.save',
        payload: {
          standardId: f.standardId,
          input: {
            meterWeightGsm: 400,
            yarnCount: 28,
            colorCount: 2,
            orderMeters: 1500,
            compositions: [{ materialId: f.woolId, fiberKey: 'wool', ratioPercent: 100 }],
          },
        },
      });
    } catch (err) {
      limitErr = err;
    }
    expect(limitErr?.code).toBe('LIMIT_EXCEEDED');
    expect(f.state.platform.fabricCostSnapshots).toEqual(beforeB.platform.fabricCostSnapshots);
  });
});
