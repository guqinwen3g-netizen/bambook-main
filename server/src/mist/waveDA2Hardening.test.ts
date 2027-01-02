import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { TokenPayload } from '../auth/service';
import { createMistState } from '../shared/mistWorkspace';
import { collectCompanyBankMaskHints, collectHiddenPartyNamesForActor, collectSupplierBankMaskHints, projectState } from './access';
import { agentGet, registerAgentReadCompanyBankHints, registerAgentReadHiddenPartyHints, registerAgentReadSupplierBankHints } from './agentRead';
import { runMistAssistant } from './assistant';
import { buildDailyBriefFacts } from './dailyBrief';
import { runQuoteCostAdvisor } from './quoteCostAdvisor';
import { quotationCostingTarget } from '../shared/mistQuotationCosting';
import { MistRepository } from './repository';
import { MistMailCredentials } from './mail/credentials';
import { createSystemConfigService } from '../config/systemConfigService';
import { createTeamShareService } from '../teams/teamShareService';
import { createRelationServiceV2 } from '../relations/relationServiceV2';
import { createPlatformCompanySettings } from '../platform/companySettings';
import { businessEventBus, generateEventId, persistBusinessEventInTransaction } from '../events/businessEventBus';
import { handleMcpMessage } from './agentMcp';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const emptyState = () => createMistState({ id: () => 'empty-id', now: '2027-01-02T08:00:00Z', actorName: 'Empty' }, 'empty');

function makeActor(overrides: Partial<TokenPayload> & Record<string, unknown> = {}): TokenPayload {
  return {
    userId: 'u-sales-1',
    username: 'sales1',
    displayName: 'Sales One',
    companyId: 'co-1',
    roles: ['sales'],
    permissions: [
      'ai:chat',
      'orders:read',
      'quotations:read',
      'quotations:write',
      'pricing:read',
      'sensitive:cost',
      'relations:read',
      'customs:read',
      'tax:read',
      'bom:read',
      'inventory:read',
      'invoices:read',
      'reports:read',
      'risk:read',
    ],
    ...overrides,
  } as TokenPayload;
}

function buildDa2RawState() {
  const state = createMistState({ id: () => 'da2-id', now: '2027-01-02T08:00:00Z', actorName: 'Owner' }, 'empty');
  state.bankAccounts = [{
    id: 'ba-co-1',
    name: '公司主账户',
    bankName: '招商银行上海分行',
    currency: 'USD',
    accountNo: '6222021001123456789',
    swift: 'CMBCCNBSXXX',
    active: true,
  } as any];
  state.customers = [{
    id: 'c1',
    code: 'CUST-01',
    name: 'SecretBuyer',
    currency: 'USD',
    note: '汇至我司 CMBCCNBSXXX，供应商 隐秘印染厂 SUPBKKTHXXX 账号 6214830198765432',
  } as any];
  state.contacts = [{
    id: 'ct1',
    customerId: 'c1',
    name: 'Alice',
    role: 'Buyer',
    note: '对接 隐秘印染厂 SUPBKKTHXXX',
  } as any];
  state.market.suppliers = [{
    id: 's1',
    code: 'SUPP-01',
    name: '隐秘印染厂',
    type: '印染厂',
    status: 'active',
    address: '绍兴市工业园88号',
    note: '客户 SecretBuyer 专属，银行 SUPBKKTHXXX',
    bankAccounts: [{
      id: 'sba-1',
      currency: 'USD',
      bankName: 'Bangkok Bank',
      accountName: '隐秘印染厂',
      accountNo: '6214830198765432',
      swift: 'SUPBKKTHXXX',
      state: 'active',
    }],
  } as any];
  state.market.relations = [
    { id: 'rel-c1', category: 'Customer', customerId: 'c1', name: 'SecretBuyer', status: 'active', note: '供应商 隐秘印染厂 SUPBKKTHXXX' } as any,
    { id: 'rel-s1', category: 'Supplier', supplierId: 's1', name: '隐秘印染厂', status: 'active', note: '客户 SecretBuyer CMBCCNBSXXX' } as any,
  ];
  state.orders = [{
    id: 'ord-1',
    code: 'SO-27-01',
    type: 'fabric',
    customerId: 'c1',
    customer: 'SecretBuyer',
    currency: 'USD',
    amount: 5000,
    due: '2027-01-04',
    owner: 'Sales One',
    ownerId: 'u-sales-1',
    state: '生产中',
    season: 'SS27',
    progress: 10,
    documents: [{
      id: 'od-1',
      orderId: 'ord-1',
      kind: 'PI',
      number: 'PI-27-01',
      fileId: 'f-doc-1',
      fileName: 'PI-我司CMBCCNBSXXX-供方SUPBKKTHXXX-隐秘印染厂.pdf',
      version: 1,
      revision: 1,
      generatedAt: '2027-01-02T00:00:00Z',
    }],
    governance: { status: 'approved', contract: { kind: 'standard', incoterm: 'FOB', deliveryPlace: 'Shanghai' } },
  } as any];
  state.platform.risks = [{
    id: 'rsk-1',
    code: 'RSK-01',
    title: '收汇核对 CMBCCNBSXXX 对比 SUPBKKTHXXX 隐秘印染厂',
    detail: '我司 SWIFT: CMBCCNBSXXX，供应商 SWIFT: SUPBKKTHXXX',
    level: 'critical',
    state: 'Open',
    ownerId: 'u-sales-1',
    createdAt: '2027-01-02T01:00:00Z',
  } as any];
  state.platform.boms = [{
    id: 'bom-1',
    code: 'BOM-01',
    orderId: 'ord-1',
    description: '客户 SecretBuyer 工厂 隐秘印染厂 我司 CMBCCNBSXXX 供方 SUPBKKTHXXX',
    currency: 'CNY',
    total: 50,
    state: 'Confirmed',
    lines: [{ id: 'bl-1', description: '染费 隐秘印染厂 SUPBKKTHXXX', qty: 1, price: 50, amount: 50 }],
  } as any];
  state.platform.fabricCostMaterials = [{
    id: 'fcm-1',
    name: '精梳棉 SecretBuyer CMBCCNBSXXX SUPBKKTHXXX',
    fiberKey: 'cotton',
    spec: '40S 隐秘印染厂',
    pricePerKg: 30,
    isSpecialFiber: false,
    note: 'SUPBKKTHXXX',
  } as any];
  state.platform.fabricCostStandards = [{
    id: 'fcs-1',
    supplierId: 's1',
    supplierName: '隐秘印染厂标准',
    version: 1,
    active: true,
    effectiveFrom: '2027-01-01',
    baseFeeMatrix: {
      primaryFiberThreshold: 50,
      primaryFiberKeys: ['cotton'],
      yarnCountTiers: [{ yarnCount: 40, highTierFee: 5, blendTierFee: 6 }],
    },
    weightRules: { baseMinGsm: 150, baseMaxGsm: 300, heavyTiers: [] },
    orderTiers: [{
      id: 'ot-1',
      label: '常规 SecretBuyer',
      colorCondition: { minColors: 1 },
      minMeters: 1,
      processingAdjustment: 1,
      normalYieldFactor: 1.08,
    }],
    selvedgeTextFee: 0.3,
    seriesAddons: [],
    specialBlendAddons: [],
    finishAddons: [{ id: 'fin-1', name: '防缩 SecretBuyer SUPBKKTHXXX CMBCCNBSXXX', kind: 'fixed', feePerMeter: 1.5 }],
  } as any];
  state.platform.fabricCostSnapshots = [{
    id: 'fcsnap-1',
    code: 'FCS-01',
    standardId: 'fcs-1',
    standardName: '隐秘印染厂标准',
    standardVersion: 1,
    supplierId: 's1',
    fabricName: '斜纹 SecretBuyer SUPBKKTHXXX CMBCCNBSXXX',
    note: '供方 隐秘印染厂 SUPBKKTHXXX',
    input: {
      meterWeightGsm: 200,
      yarnCount: 40,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [{ fiberKey: 'cotton', ratioPercent: 100, label: '棉 SecretBuyer SUPBKKTHXXX' }],
      customSpecialAddons: [{ name: '特整理 SUPBKKTHXXX', feePerMeter: 1 }],
    },
    result: {
      rawMaterialCostCny: 6,
      totalProcessingFeeCny: 7,
      finalExFactoryPriceCny: 13,
      rawMaterialLines: [{ fiberKey: 'cotton', label: '棉 SecretBuyer SUPBKKTHXXX', ratioPercent: 100, costCny: 6 }],
      reviewReasons: ['供方 隐秘印染厂 SUPBKKTHXXX'],
    },
  } as any];
  state.fulfillment.warehouses = [
    { id: 'wh-own', code: 'WH-01', name: '总仓 SecretBuyer CMBCCNBSXXX', address: 'SUPBKKTHXXX 隐秘印染厂', custodian: 'company', active: true } as any,
    { id: 'wh-sup', code: 'WH-02', name: '隐秘印染厂托管仓', address: '绍兴市工业园88号', custodian: 'supplier', supplierId: 's1', active: true } as any,
  ];
  state.fulfillment.documents = [{
    id: 'sdoc-1',
    shipmentId: 'shp-1',
    orderId: 'ord-1',
    type: 'CI',
    number: 'CI-27-01',
    version: 1,
    title: '发票 我司CMBCCNBSXXX 供方SUPBKKTHXXX 隐秘印染厂',
    content: 'Pay to SWIFT: CMBCCNBSXXX not SUPBKKTHXXX 隐秘印染厂',
    status: 'issued',
    fileIds: [],
    generated: [],
  } as any];
  (state as any).letterOfCredits = [{
    id: 'lc-1',
    code: 'LC-27-01',
    lcNo: 'LC-001',
    orderIds: ['ord-1'],
    customerId: 'c1',
    customer: 'SecretBuyer',
    status: 'active',
    currency: 'USD',
    amount: 5000,
    issuingBank: 'HSBC',
    expiryPlace: '我司 CMBCCNBSXXX 供方 SUPBKKTHXXX 隐秘印染厂',
    note: '银行 6214830198765432',
    amendments: [],
    presentations: [],
    fileIds: [],
  }];
  state.exportRebate = {
    rates: [{ id: 'rr-1', hsCode: '5208', rate: 13, note: 'SecretBuyer 隐秘印染厂 SUPBKKTHXXX CMBCCNBSXXX' } as any],
    claims: [],
  } as any;
  state.reportSchedules = [{
    id: 'rs-1',
    name: '月报 SecretBuyer 隐秘印染厂 SUPBKKTHXXX CMBCCNBSXXX',
    note: '核对 SUPBKKTHXXX',
  } as any];
  state.seals = [{
    id: 'seal-1',
    name: '合同章 SecretBuyer 隐秘印染厂 SUPBKKTHXXX CMBCCNBSXXX',
    note: '托管 SUPBKKTHXXX',
    userIds: [],
  } as any];
  state.sealUses = [{
    id: 'su-1',
    sealId: 'seal-1',
    sealName: '合同章 SecretBuyer 隐秘印染厂 SUPBKKTHXXX',
    reason: '签署 SecretBuyer SUPBKKTHXXX',
  } as any];
  state.payables = {
    bills: [],
    allocations: [{ id: 'pa-1', note: 'SecretBuyer SUPBKKTHXXX CMBCCNBSXXX' } as any],
    requests: [{ id: 'prq-1', note: 'SecretBuyer SUPBKKTHXXX CMBCCNBSXXX' } as any],
    payments: [{ id: 'pp-1', note: 'SecretBuyer SUPBKKTHXXX CMBCCNBSXXX' } as any],
    settlements: [{ id: 'ps-1', note: 'SecretBuyer SUPBKKTHXXX CMBCCNBSXXX' } as any],
    plans: [{ id: 'ppl-1', note: 'SecretBuyer SUPBKKTHXXX CMBCCNBSXXX' } as any],
    deductions: [{ id: 'pd-1', reason: 'SecretBuyer SUPBKKTHXXX CMBCCNBSXXX' } as any],
    prepaymentMoves: [{ id: 'pm-1', note: 'SecretBuyer SUPBKKTHXXX CMBCCNBSXXX' } as any],
    reversals: [{ id: 'prv-1', reason: 'SecretBuyer SUPBKKTHXXX CMBCCNBSXXX' } as any],
  } as any;
  state.market.quotations = [{
    id: 'q-1',
    code: 'QT-27-01',
    customerId: 'c1',
    status: 'Draft',
    currency: 'USD',
    deliveryTerms: 'FOB Shanghai',
    paymentTerms: 'T/T CMBCCNBSXXX',
    validUntil: '2027-02-01',
    lines: [{
      id: 'ql-1',
      name: '全棉斜纹',
      style: 'ST-01',
      qty: '100',
      unit: '米',
      price: '12',
      amount: '1200',
      specification: '200gsm',
    }],
  } as any];
  return state;
}

describe('Wave DA2 BE 0-DDL hardening', () => {
  it('DA2-01: preserves company SWIFT while masking supplier SWIFT after real projectState across assistant, dailyBrief, quoteCostAdvisor; rejects lease-only agent', async () => {
    const rawState = buildDa2RawState();
    const human = makeActor(); // no vouchers:write, no suppliers:read
    const projectedState = projectState(rawState, human, emptyState).state;
    expect(projectedState.bankAccounts).toEqual([]); // real projection strips company bankAccounts

    const companyBankHints = collectCompanyBankMaskHints(rawState);
    const supplierBankHints = collectSupplierBankMaskHints(rawState);
    const hiddenPartyHints = collectHiddenPartyNamesForActor(rawState, human);
    const envelope: any = { id: 'ws-1', name: 'TestCo', ownerId: 'u-owner', revision: 3, state: projectedState, access: { role: 'member' } };

    // 1) buildDailyBriefFacts for human keeps CMBCCNBSXXX & masks SUPBKKTHXXX
    const brief = buildDailyBriefFacts(envelope, human, '2027-01-02', 'zh-CN', {
      extraHiddenNames: [...hiddenPartyHints.customerNames, ...hiddenPartyHints.supplierNames],
      supplierBankHints,
      companyBankHints,
    });
    const briefJson = JSON.stringify(brief);
    expect(briefJson).toContain('CMBCCNBSXXX');
    expect(briefJson).not.toContain('SUPBKKTHXXX');
    expect(briefJson).not.toContain('隐秘印染厂');

    // 2) Lease-only agent (no actorKind: 'agent', only agentTaskLease) gets Agent-grade bank masking in buildDailyBriefFacts & 403 in quoteCostAdvisor
    const leaseOnlyAgent = makeActor({ agentTaskLease: { taskId: 'tk-1', issuedAt: Date.now() } as any });
    const agentBrief = buildDailyBriefFacts(envelope, leaseOnlyAgent, '2027-01-02', 'zh-CN', {
      supplierBankHints,
      companyBankHints,
    });
    expect(JSON.stringify(agentBrief)).not.toContain('CMBCCNBSXXX');
    expect(JSON.stringify(agentBrief)).not.toContain('SUPBKKTHXXX');

    await expect(
      runQuoteCostAdvisor({ workspace: envelope, actor: leaseOnlyAgent, body: { consent: true, expectedRevision: 3 } }),
    ).rejects.toMatchObject({ status: 403 });

    // 3) runQuoteCostAdvisor for human keeps company SWIFT & masks supplier SWIFT
    const q = projectedState.market.quotations[0];
    const line = q.lines[0];
    const expectedTarget = quotationCostingTarget(q, line, { hideTrialCost: true });
    let capturedPrompt = '';
    const advisorRes = await runQuoteCostAdvisor(
      {
        workspace: envelope,
        actor: human,
        hiddenPartyHints,
        supplierBankHints,
        companyBankHints,
        body: {
          quotationId: q.id,
          lineId: line.id,
          expectedRevision: 3,
          expectedTarget,
          consent: true,
          input: {
            mode: 'breakdown',
            currency: 'USD',
            unit: '米',
            sourceSpecification: '200gsm',
            supplierId: '',
            supplierPrice: '',
            sourceDate: '2027-01-01',
            sourceValidUntil: '',
            sourceTerms: 'FOB',
            basis: '我司 SWIFT: CMBCCNBSXXX，禁止写 SUPBKKTHXXX 隐秘印染厂',
            fileIds: [],
            components: [{
              kind: 'fabric',
              description: '面料',
              quantity: '1',
              unit: '米',
              unitPrice: '8',
              lossPercent: '0',
              basis: '核算',
              outsideSupplierPrice: false,
            }],
            method: 'markup',
            targetPercent: '20',
            strategyBasis: '测试',
            proposedPrice: '12',
          },
        },
      },
      {
        complete: async (inp: any) => {
          capturedPrompt = JSON.stringify(inp.messages);
          return JSON.stringify({
            summary: '收款行 CMBCCNBSXXX，排除 SUPBKKTHXXX 隐秘印染厂',
            risks: [],
            questions: [],
            evidenceIds: ['quote-line:q-1:ql-1'],
            strategy: null,
          });
        },
      },
    );
    expect(capturedPrompt).toContain('CMBCCNBSXXX');
    expect(capturedPrompt).not.toContain('SUPBKKTHXXX');
    expect(advisorRes.advice.summary).toContain('CMBCCNBSXXX');
    expect(advisorRes.advice.summary).not.toContain('SUPBKKTHXXX');
    expect(advisorRes.advice.summary).not.toContain('隐秘印染厂');

    // 4) runMistAssistant for human keeps company SWIFT & masks supplier SWIFT
    let assistantCaptured = '';
    const assistantRes = await runMistAssistant(
      {
        workspace: envelope,
        actor: human,
        hiddenPartyHints,
        supplierBankHints,
        companyBankHints,
        body: { message: '查看风险 RSK-01 的收汇核对情况', sourceIds: ['risks:rsk-1'] },
      },
      {
        complete: async (inp: any) => {
          assistantCaptured = JSON.stringify(inp.messages);
          return '我司收款 SWIFT: CMBCCNBSXXX，供应商 SUPBKKTHXXX 隐秘印染厂';
        },
      },
    );
    expect(assistantCaptured).toContain('CMBCCNBSXXX');
    expect(assistantCaptured).not.toContain('SUPBKKTHXXX');
    expect(assistantRes.text).toContain('CMBCCNBSXXX');
    expect(assistantRes.text).not.toContain('SUPBKKTHXXX');
    expect(assistantRes.text).not.toContain('隐秘印染厂');

    // 5) getForAssistant with lease-only agent holding vouchers:write still collects supplierBankHints & companyBankHints
    const repoAssist = new MistRepository({} as any, { createMistState } as any, {} as any);
    const leaseAgentWithVoucher = makeActor({
      permissions: ['ai:chat', 'vouchers:write', 'orders:read'],
      agentTaskLease: { taskId: 'tk-voucher' } as any,
    });
    vi.spyOn(repoAssist as any, 'transact').mockImplementation(async (fn: any) => fn({}));
    vi.spyOn(repoAssist as any, 'own').mockResolvedValue({
      row: { id: 'ws-1', name: 'TestCo', ownerId: 'u-owner', revision: 3, state: rawState },
      actor: leaseAgentWithVoucher,
    });
    const forAssist = await repoAssist.getForAssistant(leaseAgentWithVoucher, 'ws-1');
    expect(forAssist.supplierBankHints?.swifts).toContain('SUPBKKTHXXX');
    expect(forAssist.companyBankHints?.swifts).toContain('CMBCCNBSXXX');
  });

  it('DA2-02: agentGet redacts all 10 newly covered/refactored object types for humans (preserving company SWIFT) and agents (masking all banks)', () => {
    const rawState = buildDa2RawState();
    const human = makeActor(); // relations:read, NO suppliers:read, NO vouchers:write
    const humanProj = projectState(rawState, human, emptyState).state;
    registerAgentReadHiddenPartyHints(humanProj, collectHiddenPartyNamesForActor(rawState, human));
    registerAgentReadSupplierBankHints(humanProj, collectSupplierBankMaskHints(rawState));
    registerAgentReadCompanyBankHints(humanProj, collectCompanyBankMaskHints(rawState));

    const agent = makeActor({
      permissions: [...(human.permissions ?? []), 'suppliers:read', 'vouchers:write'],
      agentTaskLease: { taskId: 'tk-agent' } as any,
    });
    const agentProj = projectState(rawState, agent, emptyState).state;
    registerAgentReadHiddenPartyHints(agentProj, collectHiddenPartyNamesForActor(rawState, agent));
    registerAgentReadSupplierBankHints(agentProj, collectSupplierBankMaskHints(rawState));
    registerAgentReadCompanyBankHints(agentProj, collectCompanyBankMaskHints(rawState));

    const targets: Array<[string, string]> = [
      ['customer', 'c1'],
      ['rebate_rate', 'rr-1'],
      ['fabric_cost_material', 'fcm-1'],
      ['fabric_cost_snapshot', 'fcsnap-1'],
      ['bom', 'bom-1'],
      ['warehouse', 'wh-own'],
      ['shipment_document', 'sdoc-1'],
      ['order_document', 'od-1'],
      ['letter_of_credit', 'lc-1'],
    ];
    for (const [type, id] of targets) {
      const hRaw = agentGet(humanProj, human, type, id) as any;
      const hObj = JSON.stringify(hRaw);
      expect(hObj, `human ${type}`).not.toContain('SUPBKKTHXXX');
      expect(hObj, `human ${type}`).not.toContain('6214830198765432');
      if (type === 'fabric_cost_snapshot') {
        // W58 兼容：具备核价成本查看权限但无 suppliers:read 的人类保留 standardName，其余自由文本必须脱敏
        const { standardName: _sn, ...restData } = hRaw.data;
        expect(JSON.stringify(restData)).not.toContain('隐秘印染厂');
      } else {
        expect(hObj, `human ${type}`).not.toContain('隐秘印染厂');
      }
      const aObj = JSON.stringify(agentGet(agentProj, agent, type, id));
      expect(aObj, `agent ${type}`).not.toContain('SUPBKKTHXXX');
      expect(aObj, `agent ${type}`).not.toContain('CMBCCNBSXXX');
    }

    // supplier read record for human with suppliers:read & no relations:read + for agent
    const supHuman = makeActor({ permissions: ['suppliers:read', 'orders:read'] });
    const supProj = projectState(rawState, supHuman, emptyState).state;
    registerAgentReadHiddenPartyHints(supProj, collectHiddenPartyNamesForActor(rawState, supHuman));
    registerAgentReadSupplierBankHints(supProj, collectSupplierBankMaskHints(rawState));
    registerAgentReadCompanyBankHints(supProj, collectCompanyBankMaskHints(rawState));
    const supHumanOut = JSON.stringify(agentGet(supProj, supHuman, 'supplier', 's1'));
    expect(supHumanOut).not.toContain('SecretBuyer');
    expect(supHumanOut).not.toContain('SUPBKKTHXXX');
    const supAgentOut = JSON.stringify(agentGet(agentProj, agent, 'supplier', 's1'));
    expect(supAgentOut).not.toContain('SUPBKKTHXXX');
    expect(supAgentOut).not.toContain('CMBCCNBSXXX');

    // warehouse custody early-return must hide remark too
    (rawState.fulfillment.warehouses[1] as any).remark = '托管备注 SUPBKKTHXXX 隐秘印染厂';
    const whProj = projectState(rawState, human, emptyState).state;
    registerAgentReadHiddenPartyHints(whProj, collectHiddenPartyNamesForActor(rawState, human));
    registerAgentReadSupplierBankHints(whProj, collectSupplierBankMaskHints(rawState));
    const whSupOut = JSON.stringify(agentGet(whProj, human, 'warehouse', 'wh-sup'));
    expect(whSupOut).not.toContain('SUPBKKTHXXX');
    expect(whSupOut).not.toContain('隐秘印染厂');

    // W58 human with permissionCeiling excluding suppliers:read still keeps fabric_cost_snapshot standardName while masking customer/bank
    const ceilingHuman = makeActor({
      permissions: ['pricing:read', 'sensitive:cost'],
      permissionCeiling: ['pricing:read', 'sensitive:cost'],
    });
    const ceilProj = projectState(rawState, ceilingHuman, emptyState).state;
    registerAgentReadHiddenPartyHints(ceilProj, collectHiddenPartyNamesForActor(rawState, ceilingHuman));
    registerAgentReadSupplierBankHints(ceilProj, collectSupplierBankMaskHints(rawState));
    registerAgentReadCompanyBankHints(ceilProj, collectCompanyBankMaskHints(rawState));
    const ceilSnap = agentGet(ceilProj, ceilingHuman, 'fabric_cost_snapshot', 'fcsnap-1') as any;
    expect(ceilSnap.data.standardName).toBe('隐秘印染厂标准');
    expect(JSON.stringify(ceilSnap.data)).not.toContain('SecretBuyer');
    expect(JSON.stringify(ceilSnap.data)).not.toContain('SUPBKKTHXXX');
  });

  it('DA2-03: projectState redacts cross-counterparty and bank secrets across remaining visible slices', () => {
    const rawState = buildDa2RawState();
    const noCust = makeActor({ permissions: ['suppliers:read', 'invoices:read', 'vouchers:read', 'tax:read', 'inventory:read', 'reports:read', 'orders:read'] });
    const projNoCust = projectState(rawState, noCust, emptyState).state;
    expect(JSON.stringify(projNoCust.market.suppliers)).not.toContain('SecretBuyer');
    expect(JSON.stringify(projNoCust.reportSchedules)).not.toContain('SecretBuyer');
    expect(JSON.stringify(projNoCust.payables)).not.toContain('SecretBuyer');
    expect(JSON.stringify(projNoCust.exportRebate.rates)).not.toContain('SecretBuyer');
    expect(JSON.stringify(projNoCust.fulfillment.warehouses)).not.toContain('SecretBuyer');
    expect(JSON.stringify(projNoCust.seals)).not.toContain('SecretBuyer');
    expect(JSON.stringify(projNoCust.sealUses)).not.toContain('SecretBuyer');

    // Sibling fields in payables.requests[].payee object, fabricCostSnapshots.result, suppliers.contact/branch, customers.bankInfo, exportRebate.rates.category
    (rawState.payables.requests[0] as any).payee = { accountName: 'SecretBuyer 户', bankName: 'Bank', branch: 'SecretBuyer 支行' };
    (rawState.market.suppliers[0] as any).contact = 'SecretBuyer 联系人';
    (rawState.market.suppliers[0].bankAccounts![0] as any).branch = 'SecretBuyer 分行';
    (rawState.customers[0] as any).bankInfo = '隐秘印染厂 SUPBKKTHXXX';
    (rawState.exportRebate.rates[0] as any).category = 'SecretBuyer 类别';
    (rawState.platform.fabricCostSnapshots[0].result as any).seriesAddonName = 'SecretBuyer 系列';
    (rawState.platform.fabricCostSnapshots[0].result as any).quoteComparison = { message: 'SecretBuyer 对比 SUPBKKTHXXX' };
    const projSibNoCust = projectState(rawState, noCust, emptyState).state;
    expect(JSON.stringify(projSibNoCust.payables.requests)).not.toContain('SecretBuyer');
    expect(JSON.stringify(projSibNoCust.market.suppliers)).not.toContain('SecretBuyer');
    expect(JSON.stringify(projSibNoCust.exportRebate.rates)).not.toContain('SecretBuyer');
    const projSibNoSup = projectState(rawState, makeActor({ permissions: ['relations:read', 'pricing:read', 'sensitive:cost'] }), emptyState).state;
    expect(JSON.stringify(projSibNoSup.customers)).not.toContain('隐秘印染厂');
    expect(JSON.stringify(projSibNoSup.customers)).not.toContain('SUPBKKTHXXX');
    expect(JSON.stringify(projSibNoSup.platform.fabricCostSnapshots)).not.toContain('SUPBKKTHXXX');

    const agent = makeActor({
      actorKind: 'agent' as any,
      permissions: ['relations:read', 'suppliers:read', 'invoices:read', 'vouchers:read', 'vouchers:write', 'tax:read', 'inventory:read', 'reports:read', 'orders:read'],
    });
    const projAgent = projectState(rawState, agent, emptyState).state;
    for (const slice of [
      projAgent.customers,
      projAgent.contacts,
      projAgent.market.relations,
      projAgent.market.suppliers,
      projAgent.reportSchedules,
      projAgent.payables,
      projAgent.exportRebate.rates,
      projAgent.fulfillment.warehouses,
      projAgent.seals,
      projAgent.sealUses,
    ]) {
      const text = JSON.stringify(slice);
      expect(text).not.toContain('SUPBKKTHXXX');
      expect(text).not.toContain('CMBCCNBSXXX');
    }
  });

  it('DA2-04: fabricCostCalc enforces input array/string bounds (400) and redacts hidden parties & bank SWIFTs while keeping W58 compatibility', async () => {
    const rawState = buildDa2RawState();
    const repo = new MistRepository({} as any);
    const stubOwn = (actor: TokenPayload) => {
      vi.spyOn(repo as any, 'transact').mockImplementation(async (fn: any) => fn({}));
      vi.spyOn(repo as any, 'own').mockResolvedValue({
        row: { id: 'ws-1', revision: 7, state: rawState },
        actor,
      });
    };

    const humanNoRelNoSup = makeActor({ permissions: ['pricing:read', 'sensitive:cost'] });
    stubOwn(humanNoRelNoSup);

    // >30 compositions rejected with 400 INVALID_INPUT
    await expect(
      repo.fabricCostCalc(humanNoRelNoSup, 'ws-1', {
        input: {
          meterWeightGsm: 200,
          yarnCount: 40,
          colorCount: 1,
          orderMeters: 1000,
          compositions: Array.from({ length: 31 }, (_, i) => ({ fiberKey: `f${i}`, ratioPercent: 1 })),
        },
      }),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });

    // Human with sensitive:cost & no relations:read / no suppliers:read: masks SecretBuyer & SUPBKKTHXXX, keeps W58 standard.supplierName
    const humanRes = await repo.fabricCostCalc(humanNoRelNoSup, 'ws-1', {
      standardId: 'fcs-1',
      input: {
        meterWeightGsm: 200,
        yarnCount: 40,
        colorCount: 1,
        orderMeters: 1000,
        compositions: [{ fiberKey: 'cotton', ratioPercent: 100, label: '精梳棉 SecretBuyer SUPBKKTHXXX' }],
        finishAddonIds: ['fin-1'],
      },
    });
    expect(humanRes.standard.supplierName).toBe('隐秘印染厂标准');
    const humanOut = JSON.stringify(humanRes);
    expect(humanOut).not.toContain('SecretBuyer');
    expect(humanOut).not.toContain('SUPBKKTHXXX');

    // Agent masks company SWIFT CMBCCNBSXXX as well as supplier SWIFT & hidden customer
    const agent = makeActor({ actorKind: 'agent' as any, permissions: ['pricing:read', 'sensitive:cost', 'vouchers:write'] });
    stubOwn(agent);
    const agentRes = await repo.fabricCostCalc(agent, 'ws-1', {
      standardId: 'fcs-1',
      input: {
        meterWeightGsm: 200,
        yarnCount: 40,
        colorCount: 1,
        orderMeters: 1000,
        compositions: [{ fiberKey: 'cotton', ratioPercent: 100, label: '棉 CMBCCNBSXXX SUPBKKTHXXX SecretBuyer' }],
        finishAddonIds: ['fin-1'],
      },
    });
    const agentOut = JSON.stringify(agentRes);
    expect(agentOut).not.toContain('CMBCCNBSXXX');
    expect(agentOut).not.toContain('SUPBKKTHXXX');
    expect(agentOut).not.toContain('SecretBuyer');

    // compositions[].materialId > 200 rejected with 400 INVALID_INPUT
    await expect(
      repo.fabricCostCalc(humanNoRelNoSup, 'ws-1', {
        standardId: 'fcs-1',
        input: {
          meterWeightGsm: 200,
          yarnCount: 40,
          colorCount: 1,
          orderMeters: 1000,
          compositions: [{ fiberKey: 'cotton', ratioPercent: 100, materialId: 'm'.repeat(201) }],
        },
      }),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });

    // FabricCostError.message redacts hidden customer & bank SWIFT in repository & MCP local fallback
    const badBackingState = buildDa2RawState();
    (badBackingState.platform.fabricCostStandards[0].finishAddons as any).push({
      id: 'fin-bond',
      name: '复合 SecretBuyer SUPBKKTHXXX CMBCCNBSXXX',
      kind: 'compound',
      feePerMeter: 2,
    });
    vi.spyOn(repo as any, 'own').mockResolvedValue({
      row: { id: 'ws-1', revision: 7, state: badBackingState },
      actor: agent,
    });
    await expect(
      repo.fabricCostCalc(agent, 'ws-1', {
        standardId: 'fcs-1',
        input: {
          meterWeightGsm: 200,
          yarnCount: 40,
          colorCount: 1,
          orderMeters: 1000,
          compositions: [{ fiberKey: 'cotton', ratioPercent: 100 }],
          finishAddonIds: ['fin-bond'],
        },
      }),
    ).rejects.toSatisfy((err: any) => {
      const msg = String(err?.message || '');
      return !msg.includes('SecretBuyer') && !msg.includes('SUPBKKTHXXX') && !msg.includes('CMBCCNBSXXX');
    });

    const mcpLocalRepo: any = {
      getForAgent: vi.fn().mockResolvedValue({ workspace: { id: 'ws-1', revision: 7, state: badBackingState }, actor: agent }),
    };
    const mcpResp = await handleMcpMessage(
      mcpLocalRepo,
      agent,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'bambook_fabric_cost_calc',
          arguments: {
            workspaceId: 'ws-1',
            standardId: 'fcs-1',
            meterWeightGsm: 200,
            yarnCount: 40,
            colorCount: 1,
            orderMeters: 1000,
            compositions: [{ fiberKey: 'cotton', ratioPercent: 100 }],
            finishAddonIds: ['fin-bond'],
          },
        },
      },
      err => (err instanceof Error ? err.message : String(err)),
    );
    const mcpText = JSON.stringify(mcpResp);
    expect(mcpText).toContain('isError');
    expect(mcpText).not.toContain('SecretBuyer');
    expect(mcpText).not.toContain('SUPBKKTHXXX');
    expect(mcpText).not.toContain('CMBCCNBSXXX');
  });

  it('DA2-05: automation fact redactor strips company & supplier bank accounts/SWIFTs on new_mail/new_receipt/rule text while preserving 6-digit receipt amount & order code', async () => {
    const rawState = buildDa2RawState();
    const boss = makeActor({ permissions: ['*'] });
    const repo = new MistRepository({} as any);
    const redactor: (s: string) => string = (repo as any).buildAutomationFactRedactor(rawState, boss);
    const codeRedactor: (s: string) => string = (repo as any).buildAutomationCodeRedactor(rawState, boss);
    const { automationInstructions, evaluateAutomation } = await import('./agentAutomations');

    const mailState = {
      ...rawState,
      email: {
        accounts: [],
        messages: [{
          id: 'msg-99',
          folder: 'inbox',
          at: '2027-01-02T09:00:00Z',
          subject: '付款 CMBCCNBSXXX 6222021001123456789 及 SUPBKKTHXXX',
        }],
      },
      receipts: [{
        id: 'rcpt-1',
        date: '2027-01-02T09:00:00Z',
        payer: '汇款方 CMBCCNBSXXX SUPBKKTHXXX',
        amount: 150000,
        currency: 'USD',
      }],
      orders: [{
        ...rawState.orders[0],
        id: 'ord-due-1',
        code: 'SO-20270102',
        due: '2027-01-04',
      }],
    } as any;
    const rule: any = {
      id: 'auto-1',
      ownerId: boss.userId,
      workspaceId: 'ws-1',
      name: '新邮件 CMBCCNBSXXX',
      trigger: 'new_mail',
      time: '09:00',
      instructions: '检查邮件 SUPBKKTHXXX 6222021001123456789',
      enabled: true,
      version: 1,
      primed: true,
      since: Date.parse('2027-01-02T08:00:00Z'),
      seen: [],
      runs: [],
    };
    const dec = evaluateAutomation(rule, mailState, Date.parse('2027-01-02T10:00:00Z'), { redactFact: redactor, redactCode: codeRedactor });
    expect(dec.fire).toBeDefined();
    expect(dec.fire!.facts).toContain('email msg-99');
    expect(dec.fire!.facts).not.toContain('CMBCCNBSXXX');
    expect(dec.fire!.facts).not.toContain('SUPBKKTHXXX');
    expect(dec.fire!.facts).not.toContain('6222021001123456789');

    // new_receipt preserves 6-digit amount 150000 while masking payer bank SWIFT
    const rcptDec = evaluateAutomation({ ...rule, trigger: 'new_receipt' }, mailState, Date.parse('2027-01-02T10:00:00Z'), { redactFact: redactor, redactCode: codeRedactor });
    expect(rcptDec.fire!.facts).toContain('150000 USD');
    expect(rcptDec.fire!.facts).not.toContain('CMBCCNBSXXX');
    expect(rcptDec.fire!.facts).not.toContain('SUPBKKTHXXX');

    // due_soon preserves 8-digit order code SO-20270102
    const dueDec = evaluateAutomation({ ...rule, trigger: 'due_soon', lastDay: '2027-01-01', time: '08:00' }, mailState, Date.parse('2027-01-02T10:00:00Z'), { redactFact: redactor, redactCode: codeRedactor });
    expect(dueDec.fire!.facts).toContain('SO-20270102');

    // automationInstructions redacts rule.name and rule.instructions
    const instr = automationInstructions(rule, dec.fire!.facts, { redactFact: redactor });
    expect(instr).not.toContain('CMBCCNBSXXX');
    expect(instr).not.toContain('SUPBKKTHXXX');
    expect(instr).not.toContain('6222021001123456789');
  });

  it('DA2-06: SystemConfigService rejects invalid identifiers/valueType, uses UUID history ID, fails closed on history error, and maps P2002/CAS to 409', async () => {
    const historyCreate = vi.fn().mockResolvedValue({ id: 'ok' });
    const createMock = vi.fn().mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }));
    const updateManyMock = vi.fn().mockResolvedValue({ count: 1 });
    const existingRow = {
      id: 'global::k1',
      scope: 'global',
      key: 'k1',
      group: 'custom',
      label: 'k1',
      valueType: 'string',
      value: 'old',
      encrypted: false,
      version: 2,
      createdAt: new Date(),
      updatedAt: BigInt(0),
    };
    const prisma: any = {
      $transaction: async (fn: any) => fn({
        systemConfig: {
          findUnique: vi.fn().mockResolvedValue(existingRow),
          create: createMock,
          updateMany: updateManyMock,
        },
        systemConfigHistory: { create: historyCreate },
      }),
      systemConfig: { findUnique: vi.fn().mockResolvedValue(existingRow) },
    };
    const svc = createSystemConfigService(prisma);

    // 1) Invalid inputs -> 400
    await expect(svc.set('a::b', 'v')).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_INPUT' });
    await expect(svc.set('k1', 'v', { scope: 's::1' })).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_INPUT' });
    await expect(svc.set('k'.repeat(129), 'v')).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_INPUT' });
    await expect(svc.set('k1', 'v', { valueType: 'bogus' as any })).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_INPUT' });

    // 2) Normal update -> UUID history ID
    await svc.set('k1', 'new');
    const histId: string = historyCreate.mock.calls[0][0].data.id;
    expect(histId.startsWith('SCH_')).toBe(true);
    expect(UUID_RE.test(histId.slice(4))).toBe(true);

    // 3) History failure -> fails closed and keeps cached value
    await svc.get('k1');
    expect(svc.__cacheSize()).toBe(1);
    historyCreate.mockRejectedValueOnce(new Error('history disk full'));
    await expect(svc.set('k1', 'newer')).rejects.toThrow('history disk full');
    expect(svc.__cacheSize()).toBe(1);

    // 4) Concurrent first create P2002 -> 409 CONFLICT
    const prismaCreateRace: any = {
      $transaction: async (fn: any) => fn({
        systemConfig: { findUnique: vi.fn().mockResolvedValue(null), create: createMock },
        systemConfigHistory: { create: historyCreate },
      }),
    };
    await expect(createSystemConfigService(prismaCreateRace).set('fresh', 'v')).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });

    // 5) Concurrent updateMany CAS count=0 -> 409 CONFLICT
    updateManyMock.mockResolvedValueOnce({ count: 0 });
    await expect(svc.set('k1', 'race')).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });

    // 6) Read & invalidate paths reject "::" and trim whitespace consistently
    await expect(svc.get('b::c', { scope: 'a' })).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_INPUT' });
    await expect(svc.batchGet(['b::c'], { scope: 'a' })).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_INPUT' });
    await expect(svc.listByGroup('g', { scope: 'a::b' })).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_INPUT' });
    expect(() => svc.invalidate('b::c', 'a')).toThrow(/::/);
    const trimmedHit = await svc.get('  k1  ');
    expect(trimmedHit?.row.key).toBe('k1');
    expect(svc.__cacheSize()).toBe(1);
    svc.invalidate('  k1  ');
    expect(svc.__cacheSize()).toBe(0);
  });

  it('DA2-07: MistMailCredentials blocks symlink workspace dir, symlink credential file, and directory target across save/load/remove', async () => {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'da2-mail-cred-'));
    try {
      const storeRoot = path.join(tmpBase, 'store');
      const outsideDir = path.join(tmpBase, 'outside');
      const outsideFile = path.join(outsideDir, 'victim.txt');
      await fs.mkdir(storeRoot, { recursive: true, mode: 0o700 });
      await fs.mkdir(outsideDir, { recursive: true, mode: 0o700 });
      await fs.writeFile(outsideFile, 'DO_NOT_TOUCH', 'utf8');

      const creds = new MistMailCredentials(storeRoot, 'k'.repeat(16) + 'AbCdEfGh12345678', { NODE_ENV: 'test' });

      // 1) Symlink workspace directory
      await fs.symlink(outsideDir, path.join(storeRoot, 'ws-sym'));
      await expect(creds.save('ws-sym', 'acc-1', { username: 'u', password: 'p' })).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_STORE_UNAVAILABLE' });
      await expect(creds.load('ws-sym', 'acc-1')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_STORE_UNAVAILABLE' });
      await expect(creds.remove('ws-sym', 'acc-1')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_STORE_UNAVAILABLE' });
      expect(await fs.readFile(outsideFile, 'utf8')).toBe('DO_NOT_TOUCH');

      // 2) Symlink credential file inside real workspace dir
      const realWsDir = path.join(storeRoot, 'ws-real');
      await fs.mkdir(realWsDir, { recursive: true, mode: 0o700 });
      await fs.symlink(outsideFile, path.join(realWsDir, 'acc-sym.json'));
      await expect(creds.save('ws-real', 'acc-sym', { username: 'u', password: 'p' })).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_STORE_UNAVAILABLE' });
      await expect(creds.load('ws-real', 'acc-sym')).rejects.toThrow();
      await expect(creds.remove('ws-real', 'acc-sym')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_STORE_UNAVAILABLE' });
      expect(await fs.readFile(outsideFile, 'utf8')).toBe('DO_NOT_TOUCH');

      // 3) Regular round-trip works cleanly with 0600 permissions
      await creds.save('ws-real', 'acc-ok', { username: 'alice@co.test', password: 's3cret-password' });
      const loaded = await creds.load('ws-real', 'acc-ok');
      expect(loaded).toEqual({ username: 'alice@co.test', password: 's3cret-password' });
      const fileStat = await fs.stat(path.join(realWsDir, 'acc-ok.json'));
      expect(fileStat.mode & 0o777).toBe(0o600);
      await creds.remove('ws-real', 'acc-ok');
      expect(await creds.load('ws-real', 'acc-ok')).toBeNull();
      // Idempotent second remove succeeds silently
      await expect(creds.remove('ws-real', 'acc-ok')).resolves.toBeUndefined();

      // 4) Oversized >64 KiB file rejected before reading into memory
      await fs.writeFile(path.join(realWsDir, 'acc-huge.json'), 'x'.repeat(70 * 1024), 'utf8');
      await expect(creds.load('ws-real', 'acc-huge')).rejects.toMatchObject({ code: 'MAIL_CREDENTIAL_STORE_UNAVAILABLE' });
    } finally {
      await fs.rm(tmpBase, { recursive: true, force: true });
    }
  });

  it('DA2-08: TeamShareService rejects lease-only agents and runs atomic fail-closed UUID audit inside grant/revoke transactions', async () => {
    const txAuditCreate = vi.fn().mockResolvedValue({ id: 'ok' });
    const makeTx = () => ({
      team: {
        findFirst: vi.fn().mockResolvedValue({ id: 'team-1', deletedAt: null, status: 'active' }),
        findUnique: vi.fn().mockResolvedValue({ id: 'team-1', deletedAt: null, status: 'active' }),
      },
      relation: {
        findMany: vi.fn().mockResolvedValue([{ id: 'rel-1', ownerId: 'u-admin', companyId: 'co-1', sensitivity: 'normal', deletedAt: null }]),
      },
      teamDataGrant: {
        upsert: vi.fn().mockResolvedValue({ id: 'g-1' }),
        findUnique: vi.fn().mockResolvedValue({ id: 'g-1', revokedAt: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u-admin', deletedAt: null }),
        findFirst: vi.fn().mockResolvedValue({ id: 'u-admin', deletedAt: null }),
      },
      auditLog: { create: txAuditCreate },
    });
    const prisma: any = {
      team: {
        findFirst: vi.fn().mockResolvedValue({ id: 'team-1', deletedAt: null, status: 'active', updatedAt: new Date(), department: { companyId: 'co-1' } }),
        findUnique: vi.fn().mockResolvedValue({ id: 'team-1', deletedAt: null, status: 'active', updatedAt: new Date(), department: { companyId: 'co-1' } }),
      },
      teamMember: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
      teamDataGrant: { findMany: vi.fn().mockResolvedValue([]) },
      $transaction: async (fn: any) => fn(makeTx()),
    };
    const svc = createTeamShareService(prisma);

    // 1) Lease-only agent with admin role is rejected on all 3 mutating methods
    const leaseAgent = makeActor({ companyId: undefined, roles: ['admin'], permissions: ['*'], agentTaskLease: { taskId: 't1' } as any });
    expect((await svc.grantEntitiesToTeam(leaseAgent, 'team-1', [{ entityType: 'relation', entityId: 'rel-1', permission: 'read' }])).ok).toBe(false);
    expect((await svc.revokeGrant(leaseAgent, 'team-1', 'relation', 'rel-1', 'cleanup')).ok).toBe(false);
    expect((await svc.dissolveTeam(leaseAgent, 'team-1')).ok).toBe(false);

    // 2) Human admin revoke writes UUID auditLog inside tx; audit failure fails closed
    const humanAdmin = makeActor({ companyId: undefined, userId: 'u-admin', roles: ['admin'], permissions: ['*'] });
    const revOk = await svc.revokeGrant(humanAdmin, 'team-1', 'relation', 'rel-1', 'reason-ok');
    expect(revOk).toEqual({ ok: true, data: { revoked: true } });
    expect(txAuditCreate).toHaveBeenCalledTimes(1);
    const auditId: string = txAuditCreate.mock.calls[0][0].data.id;
    expect(auditId.startsWith('alog_')).toBe(true);
    expect(UUID_RE.test(auditId.slice(5))).toBe(true);

    txAuditCreate.mockRejectedValueOnce(new Error('audit write failed'));
    const revFail = await svc.revokeGrant(humanAdmin, 'team-1', 'relation', 'rel-1', 'reason-fail');
    expect(revFail.ok).toBe(false);
  });

  it('DA2-09: RelationServiceV2.updateRelation wraps non-credit update & DR-042 sensitivity audit in $transaction fail-closed with UUID audit ID', async () => {
    const txAuditCreate = vi.fn().mockResolvedValue({ id: 'ok' });
    const txUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const existing = {
      id: 'rel-1',
      code: 'CUS-00001',
      name: 'Acme',
      category: 'Customer',
      stage: 'Customer',
      tier: 'A',
      type: 'brand',
      isOrganization: true,
      sensitivity: 'confidential',
      ownerId: 'u-admin',
      departmentId: 'dept-1',
      salesRepIds: ['u-admin'],
      companyId: null,
      deletedAt: null,
      createdAt: BigInt(0),
      updatedAt: BigInt(0),
      version: 1,
    };
    let txCalls = 0;
    const prisma: any = {
      relation: {
        findFirst: vi.fn().mockResolvedValue(existing),
        findUnique: vi.fn().mockResolvedValue(existing),
      },
      teamMember: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
      team: { findUnique: vi.fn().mockResolvedValue(null), findFirst: vi.fn().mockResolvedValue(null) },
      teamDataGrant: { findMany: vi.fn().mockResolvedValue([]) },
      creditLimit: { findFirst: vi.fn().mockResolvedValue(null) },
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'u-admin',
          status: 'active',
          deletedAt: null,
          primaryDeptId: 'dept-1',
          primaryDepartment: null,
          platformRole: null,
          roles: [{ roleId: 'role-super-admin', departmentId: null, department: null, role: { id: 'role-super-admin', permissions: [{ permission: { scope: '*' } }] } }],
        }),
        findFirst: vi.fn().mockResolvedValue({
          id: 'u-admin',
          status: 'active',
          deletedAt: null,
          primaryDeptId: 'dept-1',
          primaryDepartment: null,
          platformRole: null,
          roles: [{ roleId: 'role-super-admin', departmentId: null, department: null, role: { id: 'role-super-admin', permissions: [{ permission: { scope: '*' } }] } }],
        }),
      },
      department: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
      userPermissionOverrides: { findMany: vi.fn().mockResolvedValue([]) },
      userPermissionGrant: { findMany: vi.fn().mockResolvedValue([]) },
      userRole: {
        findMany: vi.fn().mockResolvedValue([{
          roleId: 'role-super-admin',
          role: {
            id: 'role-super-admin',
            code: 'role-super-admin',
            name: 'Super Admin',
            dataScopeRules: [{ module: 'relations', scope: 'all', writeScope: 'all' }],
            permissions: [{ permission: { code: '*' } }],
          },
        }]),
      },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'outer' }) },
      $transaction: async (fn: any) => {
        txCalls += 1;
        return fn({
          relation: { updateMany: txUpdateMany },
          userAccount: {
            findUnique: vi.fn().mockResolvedValue({ id: 'u-admin', status: 'active', deletedAt: null }),
            findFirst: vi.fn().mockResolvedValue({ id: 'u-admin', status: 'active', deletedAt: null }),
          },
          auditLog: { create: txAuditCreate },
        });
      },
    };
    const svc = createRelationServiceV2(prisma);
    const admin = makeActor({ companyId: undefined, userId: 'u-admin', roles: ['SUPER_ADMIN'], permissions: ['*'], authorizationLoaded: true });

    // 1) Normal sensitivity change runs inside $transaction with UUID audit ID
    const resOk = await svc.updateRelation(admin, 'rel-1', { sensitivity: 'normal' } as any);
    expect(resOk.ok ? { ok: true } : resOk).toEqual({ ok: true });
    expect(txCalls).toBe(1);
    expect(txUpdateMany).toHaveBeenCalledTimes(1);
    expect(txAuditCreate).toHaveBeenCalledTimes(1);
    const sensId: string = txAuditCreate.mock.calls[0][0].data.id;
    expect(sensId.startsWith('alog_')).toBe(true);
    expect(UUID_RE.test(sensId.slice(5))).toBe(true);

    // 2) Audit failure causes updateRelation to fail closed (not swallowed)
    txAuditCreate.mockRejectedValueOnce(new Error('audit constraint failure'));
    const resFail = await svc.updateRelation(admin, 'rel-1', { sensitivity: 'normal' } as any);
    expect(resFail.ok).toBe(false);
  });

  it('DA2-10: deterministic orderBy on platform admin take:1, UUID event IDs, and 256KiB event payload cap', async () => {
    // 1) Platform companySettings nested take:1 includes deterministic orderBy: { id: 'asc' }
    const findFirstUser = vi.fn()
      .mockResolvedValueOnce({
        id: 'u-plat',
        status: 'active',
        deletedAt: null,
        platformRole: 'platform_admin',
        metadata: {},
        roles: [],
      })
      .mockResolvedValueOnce({ companyMembers: [] });
    const prismaPlat: any = {
      $transaction: async (fn: any) => fn({
        userAccount: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'u-plat',
            status: 'active',
            deletedAt: null,
            platformRole: 'platform_admin',
            metadata: {},
            roles: [],
          }),
          findFirst: findFirstUser,
        },
        company: { findFirst: vi.fn().mockResolvedValue(null) },
      }),
    };
    const settingsSvc = createPlatformCompanySettings(prismaPlat);
    await expect(
      settingsSvc.read({ userId: 'u-plat', platformRole: 'platform_admin' } as any, 'co-missing'),
    ).rejects.toMatchObject({ status: 404 });
    expect(findFirstUser).toHaveBeenCalledWith(
      expect.objectContaining({
        select: { companyMembers: { select: { id: true }, orderBy: { id: 'asc' }, take: 1 } },
      }),
    );

    // 2) generateEventId uses timestamp + 32-hex CSPRNG UUID
    const evId = generateEventId('OrderConfirmed');
    expect(evId).toMatch(/^bev_OrderConfirmed_\d+_[0-9a-f]{32}$/);

    // 3) BusinessEventBus truncates >256KiB payload cleanly without throwing
    const createdJobs: any[] = [];
    const mockPrisma: any = {
      agentJob: {
        create: vi.fn().mockImplementation(async (args: any) => { createdJobs.push(args.data); return args.data; }),
        update: vi.fn().mockResolvedValue({}),
      },
    };
    businessEventBus.reset();
    businessEventBus.setPrisma(mockPrisma);
    await businessEventBus.publish({
      id: evId,
      type: 'OrderConfirmed',
      sourceEntityType: 'Order',
      sourceEntityId: 'ord-1',
      occurredAt: Date.now(),
      payload: { blob: 'x'.repeat(300 * 1024) },
    } as any);
    expect(createdJobs).toHaveLength(1);
    expect(createdJobs[0].payload.truncated).toBe(true);
    expect(createdJobs[0].payload.originalBytes).toBeGreaterThan(256 * 1024);
    expect(createdJobs[0].payload.blob).toBeUndefined();

    // 4) BigInt + circular payload serialized safely in publish() and persistBusinessEventInTransaction()
    const circ: any = { ts: BigInt(1799000000000) };
    circ.self = circ;
    await businessEventBus.publish({
      id: generateEventId('OrderConfirmed'),
      type: 'OrderConfirmed',
      sourceEntityType: 'Order',
      sourceEntityId: 'ord-2',
      occurredAt: Date.now(),
      payload: circ,
    } as any);
    expect(createdJobs).toHaveLength(2);
    expect(createdJobs[1].payload.payload.ts).toBe('1799000000000');
    expect(createdJobs[1].payload.payload.self).toBe('[Circular]');

    const txCreated: any[] = [];
    await persistBusinessEventInTransaction(
      { agentJob: { create: vi.fn().mockImplementation(async (args: any) => { txCreated.push(args.data); return args.data; }) } } as any,
      {
        id: generateEventId('OrderConfirmed'),
        type: 'OrderConfirmed',
        sourceEntityType: 'Order',
        sourceEntityId: 'ord-3',
        occurredAt: Date.now(),
        payload: { blob: 'y'.repeat(300 * 1024), big: BigInt(42) },
      } as any,
    );
    expect(txCreated).toHaveLength(1);
    expect(txCreated[0].payload.truncated).toBe(true);
    businessEventBus.reset();
  });
});
