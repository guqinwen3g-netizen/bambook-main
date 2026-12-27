import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { TokenPayload } from '../auth/service';
import * as contract from '../shared/mistWorkspace';
import { createMistState, applyMistCommand, type MistContext, type MistState } from '../shared/mistWorkspace';
import { createMistLocalRuntime } from './local';
import { MistPrivateFiles } from './files';
import { MistRepository, type MistContract } from './repository';
import { projectState, maskCommandOutputText } from './access';
import { agentGet, agentQuery } from './agentRead';
import { projectAgentAudit } from './agentAuditRead';
import { restrictedSensitiveFiles } from './filePrivacy';
import { analyzeEmail } from './mail/intelligence';

const ctx: MistContext = {
  id: () => randomUUID(),
  now: '2026-12-20T08:00:00.000Z',
  actorId: 'u-owner',
  actorName: '测试管理员',
};

const empty = () => createMistState(ctx, 'empty');

function makeActor(permissions: string[], userId: string, extra: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId,
    companyId: 'co-phase1',
    displayName: userId,
    roles: [],
    permissions,
    departmentIds: [],
    authorizationLoaded: true,
    ...extra,
  };
}

describe('Phase 1A 安全红队加固回归：8 旁路与商密/邮件/跨组隔离', () => {
  let dir: string;

  beforeEach(async () => {
    vi.stubEnv('MIST_LOCAL_WORKSPACE', '1');
    vi.stubEnv('NODE_ENV', 'test');
    dir = await mkdtemp(path.join(tmpdir(), 'phase1a-sec-'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it('P0-1: listReviews() 按审批人权限裁剪报价毛利/试算引用、付款收款账号/SWIFT 与订单私有确认邮件', async () => {
    const local = createMistLocalRuntime({ directory: dir });
    await local.ready;
    const owner = await local.actorForProfile('local-operator');
    const repo = new MistRepository(local.database, contract as MistContract, new MistPrivateFiles(path.join(dir, 'files')), local.authorize);
    const ws = await repo.create(owner, { name: 'Phase1A Review Isolation', seed: 'empty' });
    const state = structuredClone(ws.state);

    // 1) 报价审批 + 定价试算引用 + 含内部阈值的面料核价快照
    state.platform.fabricCostSnapshots = [{
      id: 'fcs-1',
      code: 'FC-2026-001',
      standardId: 'std-1',
      standardName: '保密染织厂甲',
      standardVersion: 1,
      input: { meterWeightGsm: 900, yarnCount: 30, colorCount: 1, orderMeters: 1000, compositions: [{ fiberKey: 'wool', ratioPercent: 100 }] },
      result: {
        standardId: 'std-1', standardName: '保密染织厂甲', standardVersion: 1,
        finalExFactoryPriceCny: 120,
        needsManualReview: true,
        reviewReasons: [
          '纱支 30 超过最高配置档位（20 支），已按顶档封顶核算，请注意复核',
          '超重克重（900 g/m > 800 g/m），工费需单独核算',
          '「主纤+羊绒秘方」次纤维占比 15%：特种纤维比例落于中间区间，已按就高一档核算，请复核（采用 20% 档）',
        ],
      },
      createdAt: ctx.now,
      createdBy: 'sales',
      createdById: 'u-sales',
    } as any];
    state.platform.pricing = [{
      id: 'tr-1',
      orderId: '',
      quotationId: 'qt-rev-1',
      lineId: 'ql-rev-1',
      currency: 'USD',
      purchaseCostCny: 80,
      refundRate: 13,
      exchangeRate: 7.2,
      profitMargin: 28.5,
      commissionRate: 3,
      basis: '底价试算依据',
      netUsdCost: 10.1234,
      profitAmount: 2.8852,
      commissionAmount: 0.4023,
      finalUnitPrice: 13.4109,
      deviationReason: '战略客户让利',
      fabricCostSnapshotId: 'fcs-1',
      createdAt: ctx.now,
    }];
    state.market.quotations = [{
      id: 'qt-rev-1',
      code: 'QT-REV-1',
      customerId: 'c1',
      currency: 'USD',
      season: 'AW26',
      validUntil: '2026-12-31',
      deliveryTerms: 'FOB',
      paymentTerms: 'T/T',
      status: 'Draft',
      total: '1341.09',
      deliveryEvidence: '',
      responseEvidence: '',
      requiresApproval: true,
      convertedOrderId: null,
      fileIds: [],
      note: '',
      createdAt: ctx.now,
      updatedAt: ctx.now,
      lines: [{ id: 'ql-rev-1', productId: 'p1', sourceDevId: '', sourceVersionId: '', name: '呢料', style: 'S1', specification: '', qty: '100', unit: '米', price: '13.41', cost: '10.12', amount: '1341.09', marginFloor: { id: 'mf-1', family: 'fabric', version: 1, minMarginPercent: '32', effectiveFrom: '2026-12-01' } }],
      costingSnapshots: [],
      feedback: [],
      approval: {
        id: 'ap-qt-1',
        requesterId: 'u-sales',
        reviewerId: 'u-sm',
        reviewerIds: ['u-sm', 'u-boss'],
        status: 'pending',
        submittedAt: ctx.now,
        fileIds: [],
        pricingTrialRefs: [{ lineId: 'ql-rev-1', trialId: 'tr-1', position: 1, unit: '米' }],
        details: [
          { label: '报价', value: 'QT-REV-1' },
          { label: '金额', value: 'USD 1341.09' },
          { label: '核算依据', value: '供应商报价；目标销售毛利率 28.5%；成本加成率 39.8%' },
          { label: '适用最低毛利率', value: '32%' },
          { label: '低于最低毛利率', value: '毛利率 24.5% 低于 32%' },
          { label: '条目毛利率 · 呢料 / S1', value: '24.5%' },
        ],
      },
    } as any];

    // 2) 付款审批（含未掩码收款账号与 SWIFT）
    state.payables.requests = [{
      id: 'pay-rev-1',
      code: 'PR-REV-1',
      supplierId: 'sup-1',
      supplier: '合成供应商',
      currency: 'USD',
      amount: 5000,
      state: 'pending',
      requesterId: 'u-sales',
      reviewerIds: ['u-sm', 'u-boss'],
      submittedAt: ctx.now,
      fileIds: [],
      payee: { accountName: 'Synthetic Co', bankName: 'ICBC', accountNo: '6222021234567890123', swift: 'ICBKCNBJSHG' },
      snapshot: [
        { label: '供应商', value: '合成供应商' },
        { label: '收款账户', value: 'Synthetic Co · ICBC · 6222021234567890123 · SWIFT ICBKCNBJSHG' },
      ],
    } as any];

    // 3) 订单主单审批（关联申请人私人邮箱中的机密邮件）
    state.email.accounts = [{
      id: 'acc-priv-sales',
      kind: 'personal',
      ownerId: 'u-sales',
      address: 'sales.private@example.test',
      displayName: '业务员私箱',
      connection: 'connected',
      credentialSet: true,
      memberIds: [],
    } as any];
    state.email.messages = [{
      id: 'msg-priv-1',
      accountId: 'acc-priv-sales',
      folder: 'inbox',
      subject: '私密确认函：内部返点协议绝密',
      from: { name: 'VIP Buyer', address: 'vip.secret@client.test' },
      to: [{ name: 'Sales', address: 'sales.private@example.test' }],
      at: ctx.now,
      body: 'confirm',
      read: true,
      attachments: [],
      links: [],
      extracted: [],
      submissions: [],
      followUpTaskIds: [],
    } as any];
    state.orders = [{
      id: 'ord-rev-1',
      code: 'SO-REV-1',
      customerId: 'c1',
      customer: '合成客户',
      type: 'fabric',
      currency: 'USD',
      ownerId: 'u-sales',
      owner: 'sales',
      governance: {
        status: 'pending',
        contract: { kind: 'external', poNumber: 'PO-1', confirmationEmailIds: ['msg-priv-1'], confirmationFileIds: [], paymentMethod: 'TT', paymentNote: '30/70', preShipmentPercent: 30, incoterm: 'FOB', deliveryPlace: 'Shanghai', tolerancePlus: 5, toleranceMinus: 5 },
        rounds: [{
          id: 'rnd-1',
          kind: 'initial',
          status: 'pending',
          requesterId: 'u-sales',
          reviewerIds: ['u-sm', 'u-boss'],
          submittedAt: ctx.now,
          snapshot: {
            customer: '合成客户',
            type: 'fabric',
            currency: 'USD',
            lines: [{ style: 'S1', name: '呢料', qty: 100, unit: '米', price: 13.41, due: '2027-02-01' }],
            contract: { kind: 'external', poNumber: 'PO-1', confirmationEmailIds: ['msg-priv-1'], confirmationFileIds: [], paymentMethod: 'TT', paymentNote: '30/70', preShipmentPercent: 30, incoterm: 'FOB', deliveryPlace: 'Shanghai', tolerancePlus: 5, toleranceMinus: 5 },
          },
        }],
      },
    } as any];
    state.memberIds = [...new Set([...(state.memberIds || []), 'u-sm', 'u-boss', 'u-sales'])];
    state.reviewerIds = ['u-sm', 'u-boss'];
    await local.database.mistWorkspace.update({ where: { id: ws.id }, data: { state } });

    const smActor = makeActor(
      ['quotations:approve', 'pricing:read', 'finance:payment_request:approve', 'orders:write', 'emails:read'],
      'u-sm',
      { companyId: undefined },
    );
    const bossActor = makeActor(
      ['quotations:approve', 'pricing:read', 'sensitive:profit', 'sensitive:cost', 'vouchers:read', 'finance:payment_request:approve', 'orders:write', 'emails:read'],
      'u-boss',
      { companyId: undefined },
    );
    const authRepo = new MistRepository(
      local.database,
      contract as MistContract,
      new MistPrivateFiles(path.join(dir, 'files')),
      async (_db, a) => a,
    );

    const smReviews = await authRepo.listReviews(smActor);
    const smQuote = smReviews.find(r => r.kind === 'quotation')!;
    const smQuoteDump = JSON.stringify(smQuote);
    expect(smQuoteDump).not.toContain('28.5%');
    expect(smQuoteDump).not.toContain('39.8%');
    expect(smQuoteDump).not.toContain('10.1234');
    expect(smQuoteDump).not.toContain('适用最低毛利率');
    expect(smQuoteDump).not.toContain('条目毛利率');
    expect(smQuoteDump).not.toContain('战略客户让利');
    expect(smQuoteDump).not.toContain('主纤+羊绒秘方');
    expect(smQuoteDump).not.toContain('800 g/m');

    const smPay = smReviews.find(r => r.kind === 'payment')!;
    const smPayDump = JSON.stringify(smPay);
    expect(smPayDump).not.toContain('6222021234567890123');
    expect(smPayDump).not.toContain('ICBKCNBJSHG');
    expect(smPayDump).toContain('0123');

    const smOrder = smReviews.find(r => r.kind === 'order')!;
    const smOrderDump = JSON.stringify(smOrder);
    expect(smOrderDump).not.toContain('内部返点协议绝密');
    expect(smOrderDump).not.toContain('vip.secret@client.test');
    expect(smOrderDump).toContain('已关联确认邮件（当前不可查看）');

    // Boss with sensitive:profit + vouchers:read sees quotation margin & payment bank details (still cannot see u-sales's personal mail!)
    const bossReviews = await authRepo.listReviews(bossActor);
    const bossQuote = bossReviews.find(r => r.kind === 'quotation')!;
    expect(JSON.stringify(bossQuote)).toContain('28.5%');
    expect(JSON.stringify(bossQuote)).toContain('32%');
    const bossPay = bossReviews.find(r => r.kind === 'payment')!;
    expect(JSON.stringify(bossPay)).toContain('6222021234567890123');
    const bossOrder = bossReviews.find(r => r.kind === 'order')!;
    expect(JSON.stringify(bossOrder)).not.toContain('内部返点协议绝密');
  });

  it('P0-2 & B-P1: projectState / agentRead / agentAuditRead 对 BOM、面料核价与报价毛利实现全通道口径对齐，并封堵 bambook_preview 差分与阈值旁路', async () => {
    const state = empty();
    state.platform.boms = [{
      id: 'bom-1', code: 'BOM-001', orderId: '', description: '大衣参考成本', currency: 'CNY',
      lines: [{ description: '羊毛呢', quantity: 2, unit: '米', wastagePercent: 5, unitCost: 88.5 }],
      labor: 65, overhead: 18, total: 268.85, state: 'Confirmed', createdAt: ctx.now,
    }];
    state.platform.fabricCostMaterials = [{
      id: 'mat-1', name: '澳毛A', fiberKey: 'wool', pricePerKg: 135, currency: 'CNY', note: '保密进货渠道', updatedAt: ctx.now, updatedBy: 'admin',
    }];
    state.platform.fabricCostStandards = [{
      id: 'std-1', supplierId: 'sup-secret', supplierName: '保密染织厂甲', version: 1, active: true, effectiveFrom: '2026-10-01', note: '返点 6%',
      orderTiers: [{ id: 't1', label: '标准单', colorCondition: { maxColors: 2 }, minMeters: 500, processingAdjustment: 0, normalYieldFactor: 1.18 }],
      baseFeeMatrix: { primaryFiberThreshold: 60, primaryFiberKeys: ['wool'], yarnCountTiers: [{ yarnCount: 20, highTierFee: 32, blendTierFee: 26 }] },
      weightRules: { baseMinGsm: 300, baseMaxGsm: 500, heavyTiers: [{ minGsm: 501, maxGsm: 900, feeDelta: 8 }], manualReviewAboveGsm: 800 },
      seriesAddons: [{ id: 'ser-1', name: '高端系列', feePerMeter: 5 }],
      specialBlendAddons: [],
      finishAddons: [{ id: 'fin-1', name: '复合整理', kind: 'percent', percent: 12, requiresBackingMaterialPrice: true }],
      updatedAt: ctx.now, updatedBy: 'admin',
    }];
    state.platform.fabricCostSnapshots = [{
      id: 'snap-1', code: 'FC-2026-009', standardId: 'std-1', standardName: '保密染织厂甲', standardVersion: 1, supplierId: 'sup-secret', note: '私密备注',
      input: { meterWeightGsm: 850, yarnCount: 28, colorCount: 1, orderMeters: 1000, compositions: [{ fiberKey: 'wool', ratioPercent: 100, overridePricePerKg: 140 }], backingMaterialPrice: 25 },
      result: {
        standardId: 'std-1', standardName: '保密染织厂甲', standardVersion: 1, primaryFiberRatioPercent: 100, baseFeeTierKind: 'high',
        rawMaterialLines: [{ fiberKey: 'wool', label: '澳毛A', ratioPercent: 100, pricePerKg: 140, priceSource: 'override', yieldFactor: 1.18, yieldSource: 'normal', costPerMeterCny: 140.42 }],
        rawMaterialCostCny: 140.42, baseProcessingFee: 32, orderTierAdjustment: 0, weightAdjustment: 8, selvedgeFee: 0, seriesFee: 0, specialBlendFee: 0, specialBlendDetails: [],
        fixedFinishFees: [], fixedFinishTotal: 0, customSpecialFees: [], customSpecialTotal: 0, totalProcessingFeeCny: 40, baseExFactoryPriceCny: 180.42,
        percentFinishFees: [], percentFinishTotal: 0, finalExFactoryPriceCnyExact: 180.42, finalExFactoryPriceCny: 180.42,
        matchedOrderTier: { id: 't1', label: '标准单', processingAdjustment: 0, normalYieldFactor: 1.18 },
        matchedYarnTier: { inputYarnCount: 28, matchedYarnCount: 20, exactMatch: false, cappedAtMax: true, tierKind: 'high', fee: 32 },
        notices: [], needsManualReview: true,
        reviewReasons: ['纱支 28 超过最高配置档位（20 支），已按顶档封顶核算，请注意复核', '超重克重（850 g/m > 800 g/m），工费需单独核算'],
      },
      createdAt: ctx.now, createdBy: 'sales', createdById: 'u-sales',
    }];
    state.market.quotations = [{
      id: 'qt-1', code: 'QT-1', customerId: 'c1', currency: 'USD', season: 'AW26', validUntil: '2026-12-31',
      deliveryTerms: 'FOB', paymentTerms: 'T/T', status: 'Draft', total: '100', deliveryEvidence: '', responseEvidence: '',
      requiresApproval: false, convertedOrderId: null, fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now,
      lines: [{ id: 'ql-1', productId: 'p1', sourceDevId: '', sourceVersionId: '', name: '面料', style: 'S1', specification: '', qty: '10', unit: 'm', price: '10', cost: '7', amount: '100', marginFloor: { id: 'mf-1', family: 'fabric', version: 1, minMarginPercent: '25', effectiveFrom: '2026-12-01' } }],
      costingSnapshots: [{
        id: 'cs-1',
        input: { targetPercent: 31.5, strategyBasis: '目标毛利率 31.5%' },
        result: { suggestedPrice: '10', marginPercent: 31.5, profitMargin: 31.5, markupPercent: 45.9 },
      }],
      feedback: [{ id: 'fb-1', target: { lines: [{ id: 'ql-1', marginFloor: { minMarginPercent: '25' } }] } }],
    } as any];

    // 1) LOGISTICS (bom:read only, no bom:write/sensitive:cost) masks BOM costs across projectState, agentGet, agentAuditRead
    const logistics = makeActor(['bom:read'], 'u-log');
    const logState = projectState(state, logistics, empty).state;
    expect(logState.platform.boms[0]).toMatchObject({ labor: 0, overhead: 0, total: 0, costMasked: true });
    expect(logState.platform.boms[0].lines[0].unitCost).toBe(0);
    const logBomGet = agentGet(state, logistics, 'bom', 'bom-1').data as any;
    expect(logBomGet).toMatchObject({ labor: 0, overhead: 0, total: 0, costMasked: true });
    expect(logBomGet.lines[0].unitCost).toBe(0);

    const beforeAudit = empty();
    const bomAudit = projectAgentAudit({
      requestId: 'req-bom-1',
      workspaceId: 'ws-1',
      at: ctx.now,
      actor: { id: 'u-owner', name: 'owner' },
      source: 'agent',
      agentSessionId: null,
      phase: 'executed',
      command: { type: 'platform.bom.save', payload: { id: 'bom-1' } },
      requestedRevision: 0,
      baseRevision: 0,
      committedRevision: 1,
      changes: [
        { path: ['k:platform', 'k:boms', 'i:bom-1', 'k:total'], operation: 'set', before: 0, after: 268.85 },
        { path: ['k:platform', 'k:boms', 'i:bom-1', 'k:lines'], operation: 'set', before: [], after: state.platform.boms[0].lines },
      ],
    }, {
      actor: logistics,
      current: state,
      visible: logState,
      project: s => projectState(s, logistics, empty).state,
      permission: () => 'bom:write',
      unrestricted: false,
      offset: 0,
      limit: 50,
      includeCommand: false,
    });
    expect(JSON.stringify(bomAudit)).not.toContain('268.85');
    expect(JSON.stringify(bomAudit)).not.toContain('88.5');

    // 2) SALES (pricing:read + quotations:read + bom:read + bom:write, NO sensitive:cost / sensitive:profit)
    const sales = makeActor(['pricing:read', 'pricing:write', 'quotations:read', 'bom:read', 'bom:write'], 'u-sales');
    const salesState = projectState(state, sales, empty).state;
    // BOM authoring remains usable for bom:write
    expect(salesState.platform.boms[0].total).toBe(268.85);
    // Fabric costing catalog & snapshot strictly redacted
    const stdDump = JSON.stringify(salesState.platform.fabricCostStandards);
    expect(stdDump).not.toContain('保密染织厂甲');
    expect(stdDump).not.toContain('1.18');
    expect(stdDump).not.toContain('返点 6%');
    expect((salesState.platform.fabricCostStandards![0] as any).costCatalogRedacted).toBe(true);
    expect(salesState.platform.fabricCostMaterials![0].pricePerKg).toBe(0);
    expect(JSON.stringify(salesState.platform.fabricCostMaterials)).not.toContain('135');
    const snapDump = JSON.stringify(salesState.platform.fabricCostSnapshots);
    expect(snapDump).not.toContain('保密染织厂甲');
    expect(snapDump).not.toContain('140.42');
    expect(snapDump).not.toContain('20 支');
    expect(snapDump).not.toContain('800 g/m');
    expect(snapDump).not.toContain('私密备注');
    expect(salesState.platform.fabricCostSnapshots![0].result.finalExFactoryPriceCny).toBe(180.42);
    expect((salesState.platform.fabricCostSnapshots![0].result as any).costBreakdownMasked).toBe(true);

    // Quotation profit fields stripped in projectState
    const qtDump = JSON.stringify(salesState.market.quotations[0]);
    expect(qtDump).not.toContain('31.5');
    expect(qtDump).not.toContain('45.9');
    expect(qtDump).not.toContain('marginFloor');
    expect(qtDump).not.toContain('targetPercent');

    // 3) platform.fabricCost.snapshot.save blocks overridePricePerKg without sensitive:cost & pricing:admin
    const salesCtx: MistContext = { ...ctx, actorId: 'u-sales', can: scope => sales.permissions.includes(scope) };
    expect(() => applyMistCommand(structuredClone(state), {
      type: 'platform.fabricCost.snapshot.save',
      payload: {
        standardId: 'std-1',
        input: { meterWeightGsm: 400, yarnCount: 20, colorCount: 1, orderMeters: 600, compositions: [{ fiberKey: 'wool', ratioPercent: 100, overridePricePerKg: 136 }] },
      },
    }, salesCtx)).toThrow(/无权覆盖原料单价/);

    // 4) platform.pricing.save standard profitMargin masked in command output/error text without sensitive:profit
    const maskedErr = maskCommandOutputText(sales, 'platform.pricing.save', '成本加成率 10% 低于成衣标准 22%（V1），请填写偏离理由');
    expect(maskedErr).not.toContain('22%');
    expect(maskedErr).not.toContain('10%');
  });

  it('P1-1: 合并采购合同 PDF（fulfillment.procurement.document）跨组引用同 groupId 他组采购时拒绝生成', async () => {
    const local = createMistLocalRuntime({ directory: dir });
    await local.ready;
    const owner = await local.actorForProfile('local-operator');
    const repo = new MistRepository(local.database, contract as MistContract, new MistPrivateFiles(path.join(dir, 'files')), local.authorize);
    const ws = await repo.create(owner, { name: 'Cross Team Purchase PDF', seed: 'empty' });
    const state = structuredClone(ws.state);

    state.settings.companyProfile = { legalName: '合成贸易有限公司', englishName: 'Synth Co', address: 'Shanghai', englishAddress: 'Shanghai', phone: '123', email: 'a@b.test', taxId: 'T1' } as any;
    state.customers = [
      { id: 'c-a', name: 'A组客户', code: 'CA', ownerId: 'u-a', owner: 'A', country: 'US', city: 'NY', industry: 'Apparel', grade: 'A', currency: 'USD', terms: 'TT', incoterm: 'FOB', categories: 'fabric', creditLimit: 0, since: '2026-01-01' },
      { id: 'c-b', name: 'B组机密客户', code: 'CB', ownerId: 'u-b', owner: 'B', country: 'US', city: 'LA', industry: 'Apparel', grade: 'A', currency: 'USD', terms: 'TT', incoterm: 'FOB', categories: 'fabric', creditLimit: 0, since: '2026-01-01' },
    ];
    state.orders = [
      { id: 'ord-a', code: 'SO-TEAM-A', customerId: 'c-a', customer: 'A组客户', type: 'fabric', currency: 'USD', ownerId: 'u-a', owner: 'A', governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-TEAM-A' } } } as any,
      { id: 'ord-b', code: 'SO-TEAM-B-SECRET', customerId: 'c-b', customer: 'B组机密客户', type: 'fabric', currency: 'USD', ownerId: 'u-b', owner: 'B', governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-SECRET-B' } } } as any,
    ];
    state.orderLines = [
      { id: 'ol-a', orderId: 'ord-a', style: 'SA', name: 'A面料', qty: 100, unit: '米', price: 10 } as any,
      { id: 'ol-b', orderId: 'ord-b', style: 'SB', name: 'B机密面料', qty: 200, unit: '米', price: 12 } as any,
    ];
    state.market.suppliers = [{ id: 'sup-1', code: 'S1', name: '共用染织厂', address: 'JS' } as any];
    const mkPurchase = (id: string, code: string, orderId: string, lineId: string, ownerId: string) => ({
      id, code, groupId: 'grp-shared-1', groupCode: 'PO-GRP-1', orderId, lineId, supplierId: 'sup-1', supplier: '共用染织厂',
      kind: 'fabric', description: code, quantity: 100, unit: '米', price: 50, currency: 'CNY', due: '2027-02-01', state: 'approved',
      ownerId, decision: { decision: 'approved', actor: 'boss', at: ctx.now },
      revisionHistory: [{ revision: 1, decision: { decision: 'approved', actor: 'boss', at: ctx.now }, snapshot: { orderId, lineId, supplierId: 'sup-1', supplier: '共用染织厂', kind: 'fabric', description: code, quantity: 100, unit: '米', price: 50, currency: 'CNY', due: '2027-02-01', terms: '', note: '' } }],
    });
    state.fulfillment.purchases = [
      mkPurchase('pur-a', 'PO-A-1', 'ord-a', 'ol-a', 'u-a') as any,
      mkPurchase('pur-b', 'PO-B-SECRET', 'ord-b', 'ol-b', 'u-b') as any,
    ];
    state.memberIds = ['u-a', 'u-b'];
    const companyId = '11111111-1111-4111-8111-111111111111';
    const fakeDb: any = {
      mistWorkspace: {
        findUnique: vi.fn(async () => ({ id: ws.id, name: ws.name, companyId, ownerId: 'u-owner', revision: 1, state: structuredClone(state), updatedAt: new Date() })),
        findFirst: vi.fn(async () => ({ id: ws.id, name: ws.name, companyId, ownerId: 'u-owner', revision: 1, state: structuredClone(state), updatedAt: new Date() })),
        update: vi.fn(async () => { throw new Error('should not update on blocked cross-team purchase doc'); }),
      },
      mistCommandReceipt: { findUnique: vi.fn(async () => null) },
      companyMember: { findMany: vi.fn(async () => [{ userId: 'u-a', user: { id: 'u-a', displayName: 'A', status: 'active' } }, { userId: 'u-b', user: { id: 'u-b', displayName: 'B', status: 'active' } }]) },
      teamMember: { findMany: vi.fn(async () => []) },
      department: { findMany: vi.fn(async () => []) },
      userAccount: { findMany: vi.fn(async () => []) },
      $queryRaw: vi.fn(async () => []),
      $queryRawUnsafe: vi.fn(async () => []),
      $transaction: async (fn: any) => fn(fakeDb),
    };
    const scopedActor = makeActor(['orders:read', 'procurement:read', 'procurement:write', 'suppliers:read'], 'u-a', {
      companyId,
      roleIds: ['role-sales'],
    });
    const scopedRepo = new MistRepository(fakeDb, contract as MistContract, new MistPrivateFiles(path.join(dir, 'files')), async (_db, a) => a);
    await expect(scopedRepo.execute(scopedActor, ws.id, {
      requestId: randomUUID(),
      expectedRevision: 1,
      command: { type: 'fulfillment.procurement.document', payload: { id: 'pur-a', includeCustomerPo: true } },
    })).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  it('P1-2 & P1-3 & P1-4: 个人邮箱跟进/提交隔离与 purge 清理、共享邮箱派生任务/日程/CRM/事件全脱敏及敏感附件拦截', async () => {
    const state = empty();
    state.customers = [{ id: 'c1', name: '客户甲', code: 'C1', ownerId: 'u-a', owner: 'A', country: 'US', city: 'NY', industry: 'Apparel', grade: 'A', currency: 'USD', terms: 'TT', incoterm: 'FOB', categories: 'fabric', creditLimit: 0, since: '2026-01-01' }];
    state.members = [
      { userId: 'u-a', name: '成员A', role: 'sales' } as any,
      { userId: 'u-b', name: '成员B', role: 'sales' } as any,
    ];
    state.files = [
      { id: 'f-cost', name: '面料底价成本表.xlsx', mimeType: 'application/vnd.ms-excel', size: 1024, sha256: 'a'.repeat(64), storageKey: 'k1', uploadedAt: ctx.now, uploadedBy: 'u-a' },
      { id: 'f-bank', name: '收款银行水单.pdf', mimeType: 'application/pdf', size: 2048, sha256: 'b'.repeat(64), storageKey: 'k2', uploadedAt: ctx.now, uploadedBy: 'u-a' },
      { id: 'f-tax', name: '专票退税申报明细.pdf', mimeType: 'application/pdf', size: 3072, sha256: 'c'.repeat(64), storageKey: 'k3', uploadedAt: ctx.now, uploadedBy: 'u-a' },
      { id: 'f-swatch', name: '秋季色卡照片.jpg', mimeType: 'image/jpeg', size: 4096, sha256: 'd'.repeat(64), storageKey: 'k4', uploadedAt: ctx.now, uploadedBy: 'u-a' },
    ];
    state.email = {
      accounts: [
        { id: 'acc-a', kind: 'personal', ownerId: 'u-a', address: 'a@example.test', displayName: 'A私箱', connection: 'connected', credentialSet: true, memberIds: [] } as any,
        { id: 'acc-sh', kind: 'shared', ownerId: 'u-owner', address: 'shared@example.test', displayName: '共享箱', connection: 'connected', credentialSet: true, memberIds: ['u-a', 'u-b'] } as any,
      ],
      messages: [
        {
          id: 'm-priv', accountId: 'acc-a', folder: 'inbox', subject: 'A私密主题：独家底价', from: { name: 'Boss', address: 'boss@x.test' }, to: [], at: ctx.now, body: '私密正文', read: true,
          attachments: [], links: [{ kind: 'customer', id: 'c1' }], extracted: [{ field: '备注', value: '私密', source: 'body' }], submissions: [], followUpTaskIds: [], example: true,
        } as any,
        {
          id: 'm-sh', accountId: 'acc-sh', folder: 'inbox',
          subject: '共享核对：毛利率 28.5%，退税额 15000 CNY，收款账户 6222021234567890123 SWIFT ICBKCNBJSHG',
          from: { name: 'Partner', address: 'p@x.test' }, to: [], at: ctx.now,
          body: '详见附件：单件成本 55 USD，毛利率 28.5%，专票税额 12000 CNY，收款账户 6222021234567890123 SWIFT ICBKCNBJSHG',
          read: true,
          attachments: [
            { id: 'att-1', name: '面料底价成本表.xlsx', size: 1024, fileId: 'f-cost' },
            { id: 'att-2', name: '收款银行水单.pdf', size: 2048, fileId: 'f-bank' },
            { id: 'att-3', name: '专票退税申报明细.pdf', size: 3072, fileId: 'f-tax' },
          ],
          links: [{ kind: 'customer', id: 'c1' }], extracted: [], submissions: [], followUpTaskIds: [],
        } as any,
        {
          id: 'm-sh-clean', accountId: 'acc-sh', folder: 'inbox',
          subject: '色卡确认', from: { name: 'Design', address: 'd@x.test' }, to: [], at: ctx.now,
          body: '请查收秋季面料色卡照片。', read: true,
          attachments: [{ id: 'att-4', name: '秋季色卡照片.jpg', size: 4096, fileId: 'f-swatch' }],
          links: [{ kind: 'customer', id: 'c1' }], extracted: [], submissions: [], followUpTaskIds: [],
        } as any,
      ],
      drafts: [],
      sends: [],
      templates: [],
    };

    const actorACtx: MistContext = { ...ctx, actorId: 'u-a', actorName: '成员A' };
    // A creates followUp + extraction submission from personal email, plus followUp from shared email
    let s = applyMistCommand(state, { type: 'email.followUp', payload: { id: 'm-priv', due: '2026-12-25', note: '私密跟进说明' } }, actorACtx).state;
    s = applyMistCommand(s, { type: 'email.submitExtraction', payload: { id: 'm-priv', link: { kind: 'customer', id: 'c1' } } }, actorACtx).state;
    s = applyMistCommand(s, { type: 'email.followUp', payload: { id: 'm-sh', due: '2026-12-26', note: '核对毛利率 28.5% 与 6222021234567890123' } }, actorACtx).state;

    // 1) User B with crm:read + emails:read + orders:read (NO profit/bank/tax/cost) cannot see A's personal followUp or submission event
    const actorB = makeActor(['crm:read', 'emails:read', 'orders:read', 'relations:read'], 'u-b');
    const bView = projectState(s, actorB, empty).state;
    const bDump = JSON.stringify({ followUps: bView.crm.followUps, events: bView.events, tasks: bView.tasks, calendar: bView.calendar });
    expect(bDump).not.toContain('A私密主题：独家底价');
    expect(bDump).not.toContain('私密跟进说明');
    // Shared mail derived task / calendar / crm.followUp / events are all masked for B
    expect(bDump).not.toContain('28.5%');
    expect(bDump).not.toContain('15000 CNY');
    expect(bDump).not.toContain('6222021234567890123');
    expect(bDump).not.toContain('ICBKCNBJSHG');

    // User C with crm:read ONLY (no emails:read!) also cannot see A's personal email followUp or extraction event
    const actorC = makeActor(['crm:read', 'relations:read'], 'u-c');
    const cView = projectState(s, actorC, empty).state;
    expect(JSON.stringify(cView.crm.followUps)).not.toContain('A私密主题：独家底价');
    expect(JSON.stringify(cView.events)).not.toContain('A私密主题：独家底价');

    // 2) P1-4: restrictedSensitiveFiles blocks sensitive shared-mail attachments for actorB while allowing ordinary swatch photo
    const deniedForB = restrictedSensitiveFiles(s, actorB);
    expect(deniedForB.has('f-cost')).toBe(true);
    expect(deniedForB.has('f-bank')).toBe(true);
    expect(deniedForB.has('f-tax')).toBe(true);
    expect(deniedForB.has('f-swatch')).toBe(false);
    expect(bView.files.map(f => f.id)).toEqual(['f-swatch']);

    // 3) P1-2: email.purge cleans up derived crm.followUps & events
    const sPurgeable = structuredClone(s);
    const privMsg = sPurgeable.email.messages.find(m => m.id === 'm-priv')!;
    privMsg.submissions = [];
    privMsg.folder = 'trash';
    const purged = applyMistCommand(sPurgeable, { type: 'email.purge', payload: { ids: ['m-priv'] } }, actorACtx).state;
    expect(purged.crm.followUps.some(f => f.sourceEmailId === 'm-priv')).toBe(false);
    expect(purged.events.some(ev => ev.sourceEmailId === 'm-priv')).toBe(false);

    // 4) P1-3: analyzeEmail on shared mailbox containing bank/tax/profit masks them & sets persisted: false for actor lacking those scopes
    const local = createMistLocalRuntime({ directory: dir });
    await local.ready;
    const owner = await local.actorForProfile('local-operator');
    const repo = new MistRepository(local.database, contract as MistContract, new MistPrivateFiles(path.join(dir, 'files')), local.authorize);
    const ws = await repo.create(owner, { name: 'Shared Mail AI Mask', seed: 'empty' });
    const st = structuredClone(ws.state);
    st.email.accounts = [{ id: 'acc-sh', kind: 'shared', ownerId: 'other-owner', address: 'sh@example.test', displayName: '共享', connection: 'connected', credentialSet: true, memberIds: [owner.userId] } as any];
    st.email.messages = [{
      id: 'm-bank-tax', accountId: 'acc-sh', folder: 'inbox',
      subject: '退税与打款确认',
      body: '退税额 18500 CNY，请打款至收款账户 6222021234567890123，SWIFT ICBKCNBJSHG，毛利率 24%。',
      from: { name: 'Vendor', address: 'v@x.test' }, to: [], at: ctx.now, read: true, attachments: [], links: [], extracted: [], submissions: [], followUpTaskIds: [],
    } as any];
    await local.database.mistWorkspace.update({ where: { id: ws.id }, data: { state: st } });
    const limitedMailActor = { ...owner, permissionCeiling: ['ai:chat', 'emails:read', 'emails:write', 'pricing:read', 'procurement:write'] };
    const complete = vi.fn(async () => JSON.stringify({
      category: '收付款',
      summary: '退税额 18500 CNY，收款账户 6222021234567890123，毛利率 24%',
      fields: [],
      warnings: ['请核对 SWIFT ICBKCNBJSHG'],
    }));
    const analyzed = await analyzeEmail(repo, limitedMailActor, ws.id, 'm-bank-tax', { consent: true }, undefined, {
      complete,
      providers: () => [{ id: 't', baseUrl: 'https://m.test', apiKey: 'k', model: 'm' }],
      subscription: () => null,
    });
    const sentPrompt = JSON.stringify(complete.mock.calls[0][0].messages);
    expect(sentPrompt).not.toContain('18500 CNY');
    expect(sentPrompt).not.toContain('6222021234567890123');
    expect(sentPrompt).not.toContain('ICBKCNBJSHG');
    expect(sentPrompt).not.toContain('24%');
    expect(analyzed.persisted).toBe(false);
    const outAnalysis = JSON.stringify(analyzed.workspace.state.email.messages[0].analysis);
    expect(outAnalysis).not.toContain('18500 CNY');
    expect(outAnalysis).not.toContain('6222021234567890123');
    expect(outAnalysis).not.toContain('ICBKCNBJSHG');
    expect(outAnalysis).not.toContain('24%');
  });
});
