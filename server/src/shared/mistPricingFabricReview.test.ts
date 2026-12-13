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
});
