import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TokenPayload } from '../auth/service';
import { createMistState } from '../shared/mistWorkspace';
import {
  isAgentPrincipalLike,
  maskCommandOutputResult,
  maskCommandOutputText,
  maskSensitiveCommandInput,
  projectState,
  shouldMaskSharedMailForActor,
} from './access';
import { agentGet, agentQuery } from './agentRead';
import { mistChangeKeys } from './changeKeys';
import { restrictedSensitiveFiles, sensitiveOriginalFileIds } from './filePrivacy';
import { createSystemConfigService } from '../config/systemConfigService';

const readServerFile = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

function makeActor(permissions: string[], opts?: { userId?: string; isAgent?: boolean }): TokenPayload {
  const base: any = {
    userId: opts?.userId ?? 'u-cy2',
    email: 'cy2@co.test',
    displayName: 'CY2 Tester',
    roles: ['merchandiser'],
    permissions,
    companyId: 'co-1',
    credentialVersion: 'v1',
  };
  if (opts?.isAgent) {
    base.actorKind = 'agent';
    base.agentSessionId = 'as-cy2';
    base.agentMode = 'read';
  }
  return base as TokenPayload;
}

function buildState() {
  const state = createMistState({ id: () => 'cy2-id', now: '2027-01-02T00:00:00Z', actorName: 'Owner' }, 'empty');
  state.customers = [{ id: 'c1', code: 'CUST-01', name: 'SecretCustomerCorp' } as any];
  state.market.suppliers = [{
    id: 's1',
    code: 'SUP-01',
    name: 'HiddenFactoryLtd',
    type: '面料厂',
    status: 'active',
    address: '绍兴市柯桥区秘密工业园99号',
    contacts: [{ id: 'sc1', name: 'SupRep', email: 'rep@hiddenfactory.test', primary: true }],
    bankAccounts: [{
      id: 'sb1',
      currency: 'USD',
      accountName: 'HiddenFactoryLtd',
      bankName: 'China Merchants Bank',
      accountNo: '6225880199998888',
      swift: 'CMBCCNBSXXX',
      state: 'active',
      addedAt: '2027-01-01T00:00:00Z',
      addedBy: 'Owner',
    }, {
      id: 'sb2',
      currency: 'USD',
      accountName: 'HiddenFactoryLtd',
      bankName: 'Unique Supplier Bank',
      accountNo: '6225880177776666',
      swift: 'SUPBKKTHXXX',
      state: 'active',
      addedAt: '2027-01-01T00:00:00Z',
      addedBy: 'Owner',
    }],
  } as any];
  state.bankAccounts = [{
    id: 'ba1',
    name: '本公司招行美元户',
    bankName: 'China Merchants Bank',
    currency: 'USD',
    accountNo: '755912345610888',
    swift: 'CMBCCNBSXXX',
    active: true,
  } as any];
  state.market.relations = [
    { id: 'rel-c1', category: 'Customer', customerId: 'c1', name: 'SecretCustomerCorp', hold: { frozen: true, reason: '涉及 HiddenFactoryLtd 纠纷', at: '2027-01-01T00:00:00Z' } } as any,
    { id: 'rel-s1', category: 'Supplier', supplierId: 's1', name: 'HiddenFactoryLtd' } as any,
  ];
  state.files = [
    { id: 'f-orphan', name: 'costing-sheet.pdf', mimeType: 'application/pdf', size: 1024 } as any,
    { id: 'f-analysis', name: 'doc.pdf', mimeType: 'application/pdf', size: 1024 } as any,
  ];
  state.email = {
    accounts: [
      { id: 'acc-own', displayName: 'Own', address: 'u@co.test', kind: 'personal', ownerId: 'u-cy2' } as any,
      { id: 'acc-shared', displayName: 'Shared', address: 'team@co.test', kind: 'shared', memberIds: ['u-cy2'] } as any,
    ],
    messages: [
      {
        id: 'em-shared',
        accountId: 'acc-shared',
        folder: 'inbox',
        subject: 'SecretCustomerCorp 报价成本 18.5 USD，采购价 12.0 USD',
        body: '供应商 HiddenFactoryLtd，底价 15 USD，毛利 22%，SWIFT: SUPBKKTHXXX',
        from: { name: 'External', address: 'ext@example.test' },
        to: [],
        cc: [],
        at: '2027-01-02T01:00:00Z',
        links: [],
        attachments: [{ id: 'att-sh', fileId: 'f-orphan', name: 'SecretCustomerCorp-报价成本明细.pdf', size: 1024 }],
        analysis: { id: 'an1', summary: 'SecretCustomerCorp 含毛利分析', fields: [{ field: '价格', value: 'SecretCustomerCorp 18 USD', quote: 'HiddenFactoryLtd 底价' }], warnings: ['SecretCustomerCorp 提醒'] },
        extractionReview: { analysisId: 'an1', note: '核对 SecretCustomerCorp', fields: [{ field: '备注', value: 'SecretCustomerCorp', quote: 'HiddenFactoryLtd' }] },
        extracted: [{ field: '客户', value: 'SecretCustomerCorp' }],
        submissions: [{ id: 'sub1', resolution: { note: '交由 SecretCustomerCorp 核对' } }],
      } as any,
      {
        id: 'em-orphan',
        accountId: 'acc-deleted',
        folder: 'inbox',
        subject: 'SecretCustomerCorp 报价成本 18.5 USD，采购价 12.0 USD',
        body: '供应商 HiddenFactoryLtd，底价 15 USD，毛利 22%，SWIFT: SUPBKKTHXXX',
        from: { name: 'External', address: 'ext@example.test' },
        to: [],
        cc: [],
        at: '2027-01-02T01:00:00Z',
        links: [],
        attachments: [{ id: 'att1', fileId: 'f-orphan', name: 'SecretCustomerCorp-报价成本明细.pdf', size: 1024 }],
        analysis: { id: 'an1', summary: 'SecretCustomerCorp 含毛利分析', fields: [{ field: '价格', value: 'SecretCustomerCorp 18 USD', quote: 'HiddenFactoryLtd 底价' }], warnings: ['SecretCustomerCorp 提醒'] },
        extractionReview: { analysisId: 'an1', note: '核对 SecretCustomerCorp', fields: [{ field: '备注', value: 'SecretCustomerCorp', quote: 'HiddenFactoryLtd' }] },
        extracted: [{ field: '客户', value: 'SecretCustomerCorp' }],
        submissions: [{ id: 'sub1', resolution: { note: '交由 SecretCustomerCorp 核对' } }],
      } as any,
      {
        id: 'em-analysis-only',
        accountId: 'acc-deleted',
        folder: 'inbox',
        subject: '普通邮件',
        body: '请查收附件',
        from: { name: 'External', address: 'ext@example.test' },
        to: [],
        cc: [],
        at: '2027-01-02T01:05:00Z',
        links: [],
        attachments: [{ id: 'att2', fileId: 'f-analysis', name: 'attachment.pdf', size: 1024 }],
        analysis: { id: 'an2', summary: '包含供应商底价与毛利核价明细', fields: [], warnings: [] },
      } as any,
    ],
    drafts: [],
    sends: [],
  } as any;
  state.devs = [{
    id: 'dev-1',
    code: 'DEV-01',
    name: 'SecretCustomerCorp 专属面料',
    customerId: 'c1',
    customer: 'SecretCustomerCorp',
    factory: 'HiddenFactoryLtd',
    goal: '供 SecretCustomerCorp 使用，SWIFT SUPBKKTHXXX',
    values: { customerId: 'c1', customer: 'SecretCustomerCorp', customerName: 'SecretCustomerCorp', name: 'SecretCustomerCorp 方案', style: 'SecretCustomerCorp 款', fabric: 'HiddenFactoryLtd 坯布', requestNote: 'SecretCustomerCorp 要求' },
    billing: { expenses: [{ id: 'be1', description: 'SecretCustomerCorp 打样费' }] },
    trimTasks: [{ id: 'tt1', requirements: 'SecretCustomerCorp 定制拉链' }],
    closure: { taskResolutions: [{ factory: 'HiddenFactoryLtd', reason: 'SecretCustomerCorp 取消' }] },
  } as any];
  state.versions = [{
    id: 'ver-1',
    devId: 'dev-1',
    label: 'V1',
    factory: 'HiddenFactoryLtd',
    note: 'SecretCustomerCorp 打样要求',
    qc: { result: 'pass', opinion: '符合 SecretCustomerCorp 标准', report: 'RPT-1' },
  } as any];
  state.market.products = [{
    id: 'prod-1',
    sku: 'SKU-01',
    name: 'SecretCustomerCorp 定制牛津布',
    note: '专供 SecretCustomerCorp，工厂 HiddenFactoryLtd',
    customerCodes: [{ customerId: 'c1', code: 'CC-1' }],
    sources: [{ id: 'src-1', supplierId: 's1', price: '12.5', note: 'SecretCustomerCorp 专项价' }],
    priceHistory: [{ id: 'ph-1', from: '12', to: '13', note: 'SecretCustomerCorp 调价' }],
  } as any];
  state.fulfillment.samples = [{
    id: 'smp-1',
    code: 'SMP-01',
    name: 'SecretCustomerCorp 样衣',
    location: 'HiddenFactoryLtd 样衣间',
    note: '发给 SecretCustomerCorp，SWIFT SUPBKKTHXXX',
    materialPlan: [{ item: 'SecretCustomerCorp 专用扣', note: '由 HiddenFactoryLtd 提供' }],
  } as any];
  state.fulfillment.customsClassifications = [{
    id: 'cc-1',
    code: 'CC-01',
    hsCode: '620520',
    declaredName: 'SecretCustomerCorp 衬衫',
    elements: ['品牌: SecretCustomerCorp', '工厂: HiddenFactoryLtd'],
    note: 'HiddenFactoryLtd 代工',
    voided: { at: '2027-01-02T00:00:00Z', actor: 'Ops', reason: 'SecretCustomerCorp 取消申报' },
  } as any];
  state.fulfillment.receivedRecords = [{
    id: 'rr-1',
    stockId: 'st-1',
    location: 'HiddenFactoryLtd 仓',
    note: 'SecretCustomerCorp 退货',
    disposal: { reason: 'SecretCustomerCorp 确认报废' },
  } as any];
  state.platform.invoiceDrafts = [{ id: 'id-1', orderId: 'ord-1', note: 'SecretCustomerCorp 草稿发票' } as any];
  state.platform.pricing = [{ id: 'pr-1', name: 'SecretCustomerCorp 试算', basis: 'HiddenFactoryLtd 报价', deviationReason: 'SecretCustomerCorp 特批折扣' } as any];
  state.periodCloses = [{ month: '2026-12', note: '含 SecretCustomerCorp 结转', reopened: { at: '2027-01-02T00:00:00Z', actor: 'Fin', reason: 'SecretCustomerCorp 补录调整' } } as any];
  state.payables.bills = [{
    id: 'bill-1',
    code: 'AP-01',
    supplierId: 's1',
    supplier: 'HiddenFactoryLtd',
    note: '对应 SecretCustomerCorp 订单，SWIFT SUPBKKTHXXX',
    reason: 'SecretCustomerCorp 补单',
  } as any];
  state.payables.requests = [{
    id: 'prq-1',
    code: 'PAY-01',
    supplierId: 's1',
    supplier: 'HiddenFactoryLtd',
    purpose: '代付 SecretCustomerCorp 样品物流费 SWIFT: SUPBKKTHXXX',
    note: '汇款至 6225880177776666',
    reason: '支付给 SecretCustomerCorp 关联运费',
    reversed: { at: '2027-01-02T00:00:00Z', actor: 'Fin', reason: '退回 SUPBKKTHXXX 账号错误' },
    payee: { accountName: 'HiddenFactoryLtd', bankName: 'Unique Supplier Bank', accountNo: '6225880177776666', swift: 'SUPBKKTHXXX' },
  } as any];
  state.productions = [{
    id: 'prod-job-1',
    code: 'PRD-01',
    orderId: 'ord-1',
    factory: 'HiddenFactoryLtd',
    due: '2027-02-01',
  } as any];
  state.fulfillment.productionFacts = [{
    productionId: 'prod-job-1',
    hold: { category: 'quality', reason: '等待 SecretCustomerCorp 与 HiddenFactoryLtd 确认', at: '2027-01-02T00:00:00Z', actor: 'QC' },
  } as any];
  state.fulfillment.shippingPlans = [{
    id: 'sp-1',
    code: 'SP-01',
    customerId: 'c1',
    targetDate: '2027-02-10',
  } as any];
  state.platform.fabricCostStandards = [{
    id: 'fcs-1',
    version: 1,
    active: true,
    seriesAddons: [{ id: 'sa-1', name: 'SecretCustomerCorp 专属系列' }],
    finishAddons: [{ id: 'fa-1', name: 'HiddenFactoryLtd 特殊整理' }],
  } as any];
  state.agentProposals = [{
    id: 'prop-cust',
    state: 'pending',
    ownerId: 'u-cy2',
    summary: ['为 SecretCustomerCorp 创建订单，发货至收件人 Alice'],
    command: {
      type: 'order.create',
      payload: { customerId: 'c1', customer: 'SecretCustomerCorp', consignee: 'SecretCustomerCorp NY', note: '供 SecretCustomerCorp 使用' },
    },
  } as any];
  return state;
}

describe('Wave CY2 Backend 0-DDL Hardening (CY2-01..CY2-10)', () => {
  it('CY2-01: agentGet redacts email (orphan/shared), development/product without early-return bypass, payment_request.purpose, sample, payable_bill, customs_classification & period_close', () => {
    const state = buildState();
    // Actor with suppliers:read + products:read + emails:read + customs:read + invoices:read + vouchers:read + sensitive:cost, WITHOUT relations:read
    const actorNoCust = makeActor([
      'emails:read', 'products:read', 'suppliers:read', 'customs:read', 'invoices:read', 'vouchers:read', 'sensitive:cost', 'pricing:read',
    ]);

    const em = agentGet(state, actorNoCust, 'email', 'em-shared');
    const emJson = JSON.stringify(em);
    expect(emJson).not.toContain('SecretCustomerCorp');

    const agentWithVouchers = makeActor([
      'emails:read', 'products:read', 'suppliers:read', 'relations:read', 'invoices:read', 'vouchers:read',
    ], { isAgent: true });
    const emAgent = agentGet(state, agentWithVouchers, 'email', 'em-shared');
    expect(JSON.stringify(emAgent)).not.toContain('SUPBKKTHXXX');
    const reqAgent = agentGet(state, agentWithVouchers, 'payment_request', 'prq-1');
    expect(JSON.stringify(reqAgent)).not.toContain('SUPBKKTHXXX');

    const dev = agentGet(state, actorNoCust, 'development', 'dev-1');
    const devJson = JSON.stringify(dev);
    expect(devJson).not.toContain('SecretCustomerCorp');

    const prod = agentGet(state, actorNoCust, 'product', 'prod-1');
    const prodJson = JSON.stringify(prod);
    expect(prodJson).not.toContain('SecretCustomerCorp');

    const req = agentGet(state, actorNoCust, 'payment_request', 'prq-1');
    const reqJson = JSON.stringify(req);
    expect(reqJson).not.toContain('SecretCustomerCorp');
    expect(reqJson).not.toContain('SUPBKKTHXXX');

    const smp = agentGet(state, actorNoCust, 'sample', 'smp-1');
    expect(JSON.stringify(smp)).not.toContain('SecretCustomerCorp');

    const bill = agentGet(state, actorNoCust, 'payable_bill', 'bill-1');
    expect(JSON.stringify(bill)).not.toContain('SecretCustomerCorp');

    const cls = agentGet(state, actorNoCust, 'customs_classification', 'cc-1');
    const clsJson = JSON.stringify(cls);
    expect(clsJson).not.toContain('SecretCustomerCorp');
    expect((cls.data as any).elements).toBeInstanceOf(Array);

    const pc = agentGet(state, actorNoCust, 'period_close', '2026-12');
    expect(JSON.stringify(pc)).not.toContain('SecretCustomerCorp');

    // Part A P-A1: agentGet on orphan email (empty accounts), productionFact.hold.reason, customer.hold.reason, fabric_cost_standard addons
    const emptyAccState = structuredClone(state);
    emptyAccState.email.accounts = [];
    const emOrphan = agentGet(emptyAccState, makeActor(['emails:read', 'relations:read', 'suppliers:read']), 'email', 'em-orphan');
    expect(JSON.stringify(emOrphan)).not.toContain('底价 15 USD');
    expect(JSON.stringify(emOrphan)).not.toContain('毛利 22%');

    const prodJob = agentGet(state, makeActor(['production:read', 'suppliers:read']), 'production', 'prod-job-1');
    expect(JSON.stringify(prodJob.productionFact)).not.toContain('SecretCustomerCorp');

    const custDetail = agentGet(state, makeActor(['relations:read']), 'customer', 'c1');
    expect(JSON.stringify(custDetail.hold)).not.toContain('HiddenFactoryLtd');

    const fcsDetail = agentGet(state, makeActor(['pricing:read', 'sensitive:cost', 'suppliers:read']), 'fabric_cost_standard', 'fcs-1');
    expect(JSON.stringify(fcsDetail)).not.toContain('SecretCustomerCorp');
  });

  it('CY2-02: projectState covers agentProposals customer privacy, non-supplier maskSensitiveCommandInput, shared/orphan email fail-closed, lease-only agent & 10 CQ2 collections', () => {
    const state = buildState();
    const emptyState = () => createMistState({ id: () => 'cy2-empty', now: '2027-01-02T00:00:00Z', actorName: 'Owner' }, 'empty');
    const actorNoCust = makeActor([
      'orders:read', 'products:read', 'suppliers:read', 'emails:read', 'customs:read', 'invoices:read', 'vouchers:read', 'pricing:read', 'inventory:read', 'ai:chat',
    ]);
    const proj = projectState(state, actorNoCust, emptyState).state;

    // agentProposals customer privacy
    const propJson = JSON.stringify(proj.agentProposals);
    expect(propJson).not.toContain('SecretCustomerCorp');

    // CQ2 10 collections + Part A P-A6 fields (devs.values.{style,fabric,requestNote}, samples.materialPlan, pricing.deviationReason, payables.requests.{purpose,note,reversed.reason})
    expect(JSON.stringify(proj.devs)).not.toContain('SecretCustomerCorp');
    expect(JSON.stringify(proj.versions)).not.toContain('SecretCustomerCorp');
    expect(JSON.stringify(proj.market.products)).not.toContain('SecretCustomerCorp');
    expect(JSON.stringify(proj.fulfillment.samples)).not.toContain('SecretCustomerCorp');
    expect(JSON.stringify(proj.fulfillment.customsClassifications)).not.toContain('SecretCustomerCorp');
    expect(JSON.stringify(proj.fulfillment.receivedRecords)).not.toContain('SecretCustomerCorp');
    expect(JSON.stringify(proj.platform.invoiceDrafts)).not.toContain('SecretCustomerCorp');
    expect(JSON.stringify(proj.platform.pricing)).not.toContain('SecretCustomerCorp');
    expect(JSON.stringify(proj.periodCloses)).not.toContain('SecretCustomerCorp');
    expect(JSON.stringify(proj.payables.bills)).not.toContain('SecretCustomerCorp');

    // Non-supplier command embeds hidden supplier name -> redacted by maskSensitiveCommandInput
    const actorNoSup = makeActor(['orders:write', 'relations:read']);
    const maskedCmd = maskSensitiveCommandInput(
      actorNoSup,
      'order.create',
      { note: '工厂 HiddenFactoryLtd 承接' },
      { state },
    );
    expect(JSON.stringify(maskedCmd)).not.toContain('HiddenFactoryLtd');

    // Shared mail fail-closed (non-vacuous assertion)
    const actorNoCost = makeActor(['emails:read', 'relations:read', 'suppliers:read']);
    const projMail = projectState(state, actorNoCost, emptyState).state;
    const sharedMsg = projMail.email?.messages?.find(m => m.id === 'em-shared');
    expect(sharedMsg).toBeDefined();
    expect(sharedMsg!.body).not.toContain('底价 15 USD');
    expect(sharedMsg!.body).not.toContain('毛利 22%');

    // Part A P-A4 + P-A6: lease-only agent (without actorKind='agent') recognized by isAgentPrincipalLike & masks bank/requests.purpose/note/reversed
    const leaseOnlyAgent = { ...makeActor(['orders:read', 'relations:read', 'suppliers:read', 'invoices:read', 'vouchers:read', 'emails:read']), agentSessionId: 'lease-only-1' } as TokenPayload;
    expect(isAgentPrincipalLike(leaseOnlyAgent)).toBe(true);
    expect(shouldMaskSharedMailForActor(leaseOnlyAgent)).toBe(true);
    const projLease = projectState(state, leaseOnlyAgent, emptyState).state;
    expect(JSON.stringify(projLease.payables.requests)).not.toContain('SUPBKKTHXXX');
    expect(JSON.stringify(projLease.payables.requests)).not.toContain('6225880177776666');
    expect(JSON.stringify(projLease.bankAccounts)).not.toContain('CMBCCNBSXXX');
  });

  it('CY2-03: dailyBrief, quoteCostAdvisor & assistant standardize isAgentActor, subtract company SWIFT in human mode, and align explicit masks', () => {
    const briefSrc = readServerFile('mist/dailyBrief.ts');
    expect(briefSrc).toContain('isAgentPrincipalLike(actor)');
    expect(briefSrc).toContain('filterSupplierBankHintsForHuman(rawSup, briefCompanyHints)');
    expect(briefSrc).toContain('if (!canReadTaxBase) out = maskExplicitTaxBaseText(out);');
    expect(briefSrc).toContain('redactBriefText(firstPurchase.supplier)');
    expect(briefSrc).toContain('redactBriefText(first.declarationNo)');
    expect(briefSrc).toContain('redactBriefText(o.customer)');
    expect(briefSrc).toContain('redactBriefText(first.customer)');
    expect(briefSrc).toContain("isAgentBrief || !firstAcc || firstAcc.kind !== 'personal'");

    const advisorSrc = readServerFile('mist/quoteCostAdvisor.ts');
    expect(advisorSrc).toContain('const isAgentForBankMask = isAgentPrincipalLike(actor);\n  const canReadBank = canReadSupplierBank(actor) && !isAgentForBankMask;');
    expect(advisorSrc).toContain('filterSupplierBankHintsForHuman');
    expect(advisorSrc).toContain('maskExplicitFabricCostText');
    expect(advisorSrc).toContain('maskExplicitProcurementPriceText');
    expect(advisorSrc).toContain('maskExplicitTaxBaseText');

    const asstSrc = readServerFile('mist/assistant.ts');
    expect(asstSrc).toContain('const hideSupplierBankInAssistant = !canReadSupplierBank(actor) || isAgentAssistant;');
    expect(asstSrc).toContain('if (hideSupplierBankInAssistant) out = maskAssistantBankText(out);');
    expect(asstSrc).toContain('if (!hideSupplierBankInAssistant) return value;');
    expect(asstSrc).toContain('const needsStreamPartyMask = hiddenNamesForReply.length > 0 || hideSupplierBankInAssistant;');
    expect(asstSrc).toContain('hideSupplierBankInAssistant ? 32 : 8');
    expect(asstSrc).toContain('filterSupplierBankHintsForHuman(rawAssistantBankHints, companyBankHintsForAssistant)');
  });

  it('CY2-04: filePrivacy fails closed on orphan email accounts & scans analysis/review/attempts/replies; repository buildFileTextMaskPolicy preserves human company SWIFT', () => {
    const state = buildState();
    const allSens = sensitiveOriginalFileIds(state);
    expect(allSens.has('f-orphan')).toBe(true);
    expect(allSens.has('f-analysis')).toBe(true);

    const actorNoCost = makeActor(['emails:read', 'relations:read', 'suppliers:read']);
    const denied = restrictedSensitiveFiles(state, actorNoCost);
    expect(denied.has('f-orphan')).toBe(true);
    expect(denied.has('f-analysis')).toBe(true);

    const repoSrc = readServerFile('mist/repository.ts');
    expect(repoSrc).toContain('isAgentPrincipalLike(actorForMask)');
    expect(repoSrc).toContain('filterSupplierBankHintsForHuman({ accountNos, swifts }, { accountNos: companyAccountNos, swifts: companySwifts })');
  });

  it('CY2-05: agentRead summary() redacts production holdReason, relation/customer/supplier holdReason, fabric_cost_standard addons & guards shipping_plan customer lookup', () => {
    const state = buildState();
    const actorNoCust = makeActor(['production:read', 'shipments:read', 'pricing:read', 'suppliers:read']);

    // Production holdReason redacted + q oracle blocked
    const prodSearch = agentQuery(state, actorNoCust, { type: 'production', q: 'SecretCustomerCorp' });
    expect(prodSearch.results).toEqual([]);
    const prodList = agentQuery(state, actorNoCust, { type: 'production' });
    expect(JSON.stringify(prodList.results)).not.toContain('SecretCustomerCorp');

    // Shipping plan does NOT lookup state.customers when !relations:read
    const spList = agentQuery(state, actorNoCust, { type: 'shipping_plan' });
    expect(JSON.stringify(spList.results)).not.toContain('SecretCustomerCorp');

    // Fabric cost standard addon names redacted
    const fcsList = agentQuery(state, actorNoCust, { type: 'fabric_cost_standard' });
    expect(JSON.stringify(fcsList.results)).not.toContain('SecretCustomerCorp');
  });

  it('CY2-06: mistChangeKeys emits symmetric parent/related conflict keys for all 16 newly-covered stateful collections using real schema fields', () => {
    const base = buildState();
    const next: any = structuredClone(base);
    (next.orders ||= []).push({ id: 'o-new', customerId: 'c1', quotationId: 'q-1', originOrderId: 'o-0', replacementSource: { sourceOrderId: 'o-orig', sourceLineId: 'ol-orig', goodsId: 'cg-1', claimId: 'clm-1' } });
    (next.devs ||= []).push({ id: 'd-new', customerId: 'c1', values: { sourceProductId: 'prod-1', sourceDevId: 'dev-0', sourceVersionId: 'ver-0' }, billing: { invoices: [{ invoiceId: 'inv-dev-1' }] } });
    (next.versions ||= []).push({ id: 'v-new', devId: 'dev-1', roundId: 'rnd-1' });
    (next.rounds ||= []).push({ id: 'rnd-new', devId: 'dev-1' });
    (next.rfqs ||= []).push({ id: 'rfq-new', orderId: 'o-0', lineId: 'ol-1', devId: 'dev-2', award: { purchaseId: 'po-1' } });
    (next.fabrics ||= []).push({ id: 'fab-new', candidates: [{ id: 'cand-1', supplierId: 's-fab', productId: 'prod-fab' }] });
    (next.customerStatements ||= []).push({ id: 'cs-new', customerId: 'c1' });
    (next.platform.risks ||= []).push({ id: 'rk-new', orderId: 'o-0', source: { kind: 'supplier', id: 's1' } });
    (next.platform.fabricCostSnapshots ||= []).push({ id: 'snap-new', standardId: 'fcs-1', supplierId: 's-snap' });
    (next.crm.opportunities ||= []).push({ id: 'opp-new', customerId: 'c1', devIds: ['dev-opp'], quotationIds: ['q-opp'], orderIds: ['o-opp'] });
    (next.crm.followUps ||= []).push({ id: 'fu-new', customerId: 'c1', link: { kind: 'invoice', id: 'inv-fu-1' }, sourceEmailId: 'em-1', nextTaskId: 'tk-1' });
    (next.market.leads ||= []).push({ id: 'ld-new', customerId: 'c1', opportunityId: 'opp-lead' });
    (next.market.lookbooks ||= []).push({ id: 'lb-new', customerId: 'c1', productIds: ['prod-lb'] });
    (next.fulfillment.shippingTerms ||= []).push({ id: 'st-new', orderId: 'o-0' });
    (next.email.drafts ||= []).push({ id: 'dr-new', accountId: 'acc-own', replyToId: 'em-orphan' });
    (next.email.sends ||= []).push({ id: 'sd-new', accountId: 'acc-own', draftId: 'dr-1', sentMessageId: 'em-sent', replyToId: 'em-r1', forwardOfId: 'em-f1', supersededById: 'sd-prev' });

    const rawKeys = mistChangeKeys(base, next)!;
    expect(rawKeys).not.toBeNull();
    const keys = rawKeys.map(k => JSON.stringify(k));
    expect(keys).toContain(JSON.stringify(['k:customers', 'i:c1']));
    expect(keys).toContain(JSON.stringify(['k:market', 'k:quotations', 'i:q-1']));
    expect(keys).toContain(JSON.stringify(['k:orders', 'i:o-0']));
    expect(keys).toContain(JSON.stringify(['k:orders', 'i:o-orig']));
    expect(keys).toContain(JSON.stringify(['k:orderLines', 'i:ol-orig']));
    expect(keys).toContain(JSON.stringify(['k:platform', 'k:claimGoods', 'i:cg-1']));
    expect(keys).toContain(JSON.stringify(['k:platform', 'k:claims', 'i:clm-1']));
    expect(keys).toContain(JSON.stringify(['k:devs', 'i:dev-0']));
    expect(keys).toContain(JSON.stringify(['k:versions', 'i:ver-0']));
    expect(keys).toContain(JSON.stringify(['k:invoices', 'i:inv-dev-1']));
    expect(keys).toContain(JSON.stringify(['k:devs', 'i:dev-1']));
    expect(keys).toContain(JSON.stringify(['k:devs', 'i:dev-2']));
    expect(keys).toContain(JSON.stringify(['k:fulfillment', 'k:purchases', 'i:po-1']));
    expect(keys).toContain(JSON.stringify(['k:rounds', 'i:rnd-1']));
    expect(keys).toContain(JSON.stringify(['k:orderLines', 'i:ol-1']));
    expect(keys).toContain(JSON.stringify(['k:market', 'k:suppliers', 'i:s1']));
    expect(keys).toContain(JSON.stringify(['k:market', 'k:suppliers', 'i:s-fab']));
    expect(keys).toContain(JSON.stringify(['k:market', 'k:products', 'i:prod-fab']));
    expect(keys).toContain(JSON.stringify(['k:platform', 'k:fabricCostStandards', 'i:fcs-1']));
    expect(keys).toContain(JSON.stringify(['k:market', 'k:suppliers', 'i:s-snap']));
    expect(keys).toContain(JSON.stringify(['k:devs', 'i:dev-opp']));
    expect(keys).toContain(JSON.stringify(['k:market', 'k:quotations', 'i:q-opp']));
    expect(keys).toContain(JSON.stringify(['k:orders', 'i:o-opp']));
    expect(keys).toContain(JSON.stringify(['k:invoices', 'i:inv-fu-1']));
    expect(keys).toContain(JSON.stringify(['k:crm', 'k:opportunities', 'i:opp-lead']));
    expect(keys).toContain(JSON.stringify(['k:market', 'k:products', 'i:prod-lb']));
    expect(keys).toContain(JSON.stringify(['k:email', 'k:messages', 'i:em-1']));
    expect(keys).toContain(JSON.stringify(['k:tasks', 'i:tk-1']));
    expect(keys).toContain(JSON.stringify(['k:email', 'k:accounts', 'i:acc-own']));
    expect(keys).toContain(JSON.stringify(['k:email', 'k:drafts', 'i:dr-1']));
    expect(keys).toContain(JSON.stringify(['k:email', 'k:messages', 'i:em-sent']));
    expect(keys).toContain(JSON.stringify(['k:email', 'k:messages', 'i:em-r1']));
    expect(keys).toContain(JSON.stringify(['k:email', 'k:messages', 'i:em-f1']));
    expect(keys).toContain(JSON.stringify(['k:email', 'k:sends', 'i:sd-prev']));
  });

  it('CY2-07: exceptionService, supplierContractAccess & systemConfigService batch FOR UPDATE locks, guard cross-tenant pre-lock, and reject >500 duplicate items', async () => {
    const excSrc = readServerFile('exceptions/exceptionService.ts');
    expect(excSrc).toContain('WHERE "id" IN (${Prisma.join(chunk)}) ORDER BY "id" ASC FOR UPDATE');
    expect(excSrc.match(/const pre = await tx\.dr013ExceptionRequest\.findUnique/g)?.length).toBeGreaterThanOrEqual(2);

    const supSrc = readServerFile('procurement/supplierContractAccess.ts');
    expect(supSrc).toContain('if (deduped.length > 200)');
    expect(supSrc).toContain('WHERE "id" IN (${Prisma.join(purchaseIds)}) AND "deletedAt" IS NULL ORDER BY "id" ASC FOR UPDATE');
    expect(supSrc).toContain('WHERE "id" IN (${Prisma.join(processingIds)}) AND "deletedAt" IS NULL ORDER BY "id" ASC FOR UPDATE');

    const cfgSrc = readServerFile('config/systemConfigService.ts');
    expect(cfgSrc).toContain('if (items.length > 500)');
    expect(cfgSrc).toContain('if (sortedIds.length > 500)');
    expect(cfgSrc).toContain('WHERE "id" IN (${Prisma.join(chunk)}) ORDER BY "id" ASC FOR UPDATE');

    // Part A P-A9 runtime test: 501 duplicate items targeting 1 key must be rejected before looping
    const svc = createSystemConfigService({} as any);
    const dupItems = Array.from({ length: 501 }, () => ({ key: 'dup.key', value: 'v' }));
    await expect(svc.batchSet(dupItems)).rejects.toThrow('exceeds 500-item limit');
  });

  it('CY2-08: devPanel, approvalCreateService, agent/tools & repository bound all remaining findMany queries and eliminate O(N^2) filtering', () => {
    const devSrc = readServerFile('devPanel/route.ts');
    expect(devSrc).toContain('DEV_ACCOUNTS_CAP = 500');
    expect(devSrc).toContain('teamsByUser.get(a.id)');
    expect(devSrc).not.toContain('memberships.filter(');

    const appSrc = readServerFile('approvals/approvalCreateService.ts');
    expect(appSrc).toContain('take: chunk.length + 1');

    const toolSrc = readServerFile('agent/tools.ts');
    expect(toolSrc).toContain('take: referenced.size + 1');

    const repoSrc = readServerFile('mist/repository.ts');
    expect(repoSrc).toContain('take: ids.length + 1');
    expect(repoSrc).toContain('take:audits.length+1');
    expect(repoSrc).toContain('orderBy:{id:\'asc\'},take:2');
  });

  it('CY2-09: hrService, repository/local, companyEmploymentService & admin/route add { id } tie-breakers and nested include caps', () => {
    const hrSrc = readServerFile('hr/hrService.ts');
    expect(hrSrc).toContain("orderBy: [{ effectiveDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }]");

    const repoSrc = readServerFile('mist/repository.ts');
    expect(repoSrc).toContain("orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }]");

    const localSrc = readServerFile('mist/local.ts');
    expect(localSrc).toContain('const orders=Array.isArray(orderBy)?orderBy:orderBy?[orderBy]:[];');

    const empSrc = readServerFile('hr/companyEmploymentService.ts');
    expect(empSrc).toContain("roles: { orderBy: { id: 'asc' }, take: 100");
    expect(empSrc).toContain("roles: { where: { role: { companyId } }, orderBy: { id: 'asc' }, take: 100");

    const admSrc = readServerFile('admin/route.ts');
    expect(admSrc).toContain("permissions: { orderBy: { id: 'asc' }, take: 500");
  });

  it('CY2-10: admin/route tool-permissions validate strings & empty patch, wrap audit in transaction; maskCommandOutputText preserves human company bank, HS codes & normal CNY while masking agent/supplier secrets', () => {
    const admSrc = readServerFile('admin/route.ts');
    expect(admSrc).toContain('toolId.trim().length > 128');
    expect(admSrc).toContain('if (Object.keys(data).length === 0)');
    expect(admSrc).toContain("include: { permissions: { orderBy: { id: 'asc' }, take: 500, include: { role: true } } }");
    expect(admSrc).toContain("action: 'upsert_tool_permission'");
    expect(admSrc).toContain('options.prisma.$transaction(async tx => runUpsert');
    expect(admSrc).toContain('options.prisma.$transaction(async tx => runPatch');
    expect(admSrc).toContain('options.prisma.$transaction(async tx => runDelete');

    const repoSrc = readServerFile('mist/repository.ts');
    expect(repoSrc).toContain('maskCommandOutputResult(actor, outputCommandType, applied.result, { state: applied.state })');
    expect(repoSrc).toContain('maskCommandOutputText(actor, outputCommandType, error.message, { state: row.state })');

    const state = buildState();
    const humanNoBank = makeActor(['orders:read', 'relations:read']);
    const sampleText = '订单金额 CNY 12,000，HS 编码 62052000，公司招行 755912345610888 SWIFT: CMBCCNBSXXX，供应商账号 6225880177776666 SWIFT: SUPBKKTHXXX，工厂 HiddenFactoryLtd';
    const humanOut = maskCommandOutputText(humanNoBank, 'order.create', sampleText, { state });
    expect(humanOut).toContain('CNY 12,000');
    expect(humanOut).toContain('62052000');
    expect(humanOut).toContain('755912345610888');
    expect(humanOut).toContain('CMBCCNBSXXX');
    expect(humanOut).not.toContain('6225880177776666');
    expect(humanOut).not.toContain('SUPBKKTHXXX');
    expect(humanOut).not.toContain('HiddenFactoryLtd');

    const nestedRes = maskCommandOutputResult(humanNoBank, 'order.create', { note: sampleText }, { state }) as { note: string };
    expect(nestedRes.note).toContain('62052000');
    expect(nestedRes.note).not.toContain('SUPBKKTHXXX');
    expect(nestedRes.note).not.toContain('HiddenFactoryLtd');

    const agentWithBankScope = makeActor(['orders:read', 'vouchers:read', 'relations:read', 'suppliers:read'], { isAgent: true });
    const agentOut = maskCommandOutputText(agentWithBankScope, undefined, sampleText, { state });
    expect(agentOut).not.toContain('755912345610888');
    expect(agentOut).not.toContain('CMBCCNBSXXX');
    expect(agentOut).not.toContain('6225880177776666');
    expect(agentOut).not.toContain('SUPBKKTHXXX');
  });
});
