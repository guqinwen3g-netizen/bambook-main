import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import http from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import type { TokenPayload } from '../auth/service';
import { createMistState, type MistState } from '../shared/mistWorkspace';
import { projectSeals } from '../shared/mistSeals';
import { projectState } from './access';
import { agentGet, agentQuery, registerAgentReadCompanyBankHints, registerAgentReadSupplierBankHints } from './agentRead';
import { projectAgentAudit } from './agentAuditRead';
import { mistChangeKeys } from './changeKeys';
import { restrictedSensitiveFiles, sensitiveOriginalFileIds } from './filePrivacy';
import { analyzeEmail } from './mail/intelligence';
import { createExceptionService } from '../exceptions/exceptionService';
import { cancelClaimCase } from '../claims/claimCaseService';
import { createAdminRouter } from '../admin/route';
import { createDataDictionaryService } from '../dictionaries/dataDictionaryService';
import { BOUNDED_USER_ROLES_INCLUDE, loadUserWithRoles } from '../auth/tokenHelpers';
import { taskHasPendingMail } from './mail/stateQueue';
import { buildActualMoqLines } from '../moq/moqApprovalBasis';

const readServerFile = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

function makeActor(permissions: string[], opts?: { userId?: string; displayName?: string; isAgent?: boolean; leaseOnlyAgent?: boolean }): TokenPayload {
  const base: any = {
    userId: opts?.userId ?? 'u-cz2',
    email: 'cz2@co.test',
    displayName: opts?.displayName ?? 'CZ2 Tester',
    roles: ['merchandiser'],
    permissions,
    companyId: 'co-1',
    credentialVersion: 'v1',
  };
  if (opts?.isAgent) {
    base.actorKind = 'agent';
    base.agentSessionId = 'as-cz2';
    base.agentMode = 'read';
  } else if (opts?.leaseOnlyAgent) {
    // Only agentSessionId without actorKind
    base.agentSessionId = 'as-lease-only';
  }
  return base as TokenPayload;
}

function buildState(): MistState {
  const state = createMistState({ id: () => 'cz2-id', now: '2027-01-02T00:00:00Z', actorName: 'Owner' }, 'empty');
  state.customers = [{ id: 'c1', code: 'CUST-01', name: 'SecretCustomerCorp' } as any];
  state.market.suppliers = [{
    id: 's1',
    code: 'SUP-01',
    name: 'HiddenFactoryLtd',
    type: '面料厂',
    status: 'active',
    address: '绍兴市柯桥区秘密工业园99号',
    contacts: [{ id: 'sc1', name: 'SupRep', email: 'rep@hiddenfactory.test', primary: true }],
    bankAccounts: [
      {
        id: 'sb1',
        currency: 'USD',
        accountName: 'HiddenFactoryLtd',
        bankName: 'China Merchants Bank',
        accountNo: '6225880199998888',
        swift: 'CMBCCNBSXXX',
        state: 'active',
        addedAt: '2027-01-01T00:00:00Z',
        addedBy: 'Owner',
      },
      {
        id: 'sb2',
        currency: 'USD',
        accountName: 'HiddenFactoryLtd',
        bankName: 'Unique Supplier Bank',
        accountNo: '6225880177776666',
        swift: 'SUPBKKTHXXX',
        state: 'active',
        addedAt: '2027-01-01T00:00:00Z',
        addedBy: 'Owner',
      },
    ],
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
    {
      id: 'rel-c1',
      category: 'Customer',
      customerId: 'c1',
      name: 'SecretCustomerCorp',
      note: '关联 HiddenFactoryLtd 与 SUPBKKTHXXX',
      hold: { frozen: true, reason: '涉及 HiddenFactoryLtd 纠纷', at: '2027-01-01T00:00:00Z' },
    } as any,
    { id: 'rel-s1', category: 'Supplier', supplierId: 's1', name: 'HiddenFactoryLtd' } as any,
  ];
  state.contacts = [{
    id: 'ct-1',
    customerId: 'c1',
    name: 'Alice (HiddenFactoryLtd)',
    role: 'Buyer',
    email: 'alice@secret.test',
    note: '联系 HiddenFactoryLtd SUPBKKTHXXX',
  } as any];
  state.orders = [{
    id: 'ord-1',
    code: 'SO-27-01',
    type: 'fabric',
    customerId: 'c1',
    customer: 'SecretCustomerCorp',
    currency: 'USD',
    amount: 1000,
    due: '2027-02-01',
    owner: 'Owner',
    ownerId: 'u-owner',
    state: '生产中',
    fileIds: ['f-att-1'],
  } as any];
  state.files = [
    { id: 'f-att-1', name: 'SecretCustomerCorp-HiddenFactoryLtd-SUPBKKTHXXX.pdf', mimeType: 'application/pdf', size: 256, storageKey: 'ws/f-att-1', createdAt: '2027-01-02T00:00:00Z' } as any,
    { id: 'f-sub-att', name: 'plain-memo.pdf', mimeType: 'application/pdf', size: 512, storageKey: 'ws/f-sub-att', createdAt: '2027-01-02T00:00:00Z' } as any,
    { id: 'f-seal-img', name: 'seal.png', mimeType: 'image/png', size: 128, storageKey: 'ws/f-seal-img', createdAt: '2027-01-02T00:00:00Z' } as any,
    { id: 'f-stamped-doc', name: 'CI-stamped.pdf', mimeType: 'application/pdf', size: 300, storageKey: 'ws/f-stamped-doc', createdAt: '2027-01-02T00:00:00Z' } as any,
  ];
  state.seals = [{
    id: 'seal-1',
    name: '公章',
    kind: 'company',
    fileId: 'f-seal-img',
    userIds: ['u-cz2'],
    status: 'active',
    createdAt: '2027-01-01T00:00:00Z',
    createdBy: 'Owner',
    updatedAt: '2027-01-01T00:00:00Z',
  } as any];
  state.fulfillment.documents = [{
    id: 'doc-1',
    shipmentId: 'sh-1',
    orderId: 'ord-1',
    type: 'CI',
    number: 'CI-27-01',
    status: 'issued',
    fileIds: ['f-stamped-doc'],
  } as any];
  state.sealUses = [{
    id: 'use-1',
    sealId: 'seal-1',
    sealName: '公章',
    documentKind: 'CI',
    documentId: 'doc-1',
    documentNumber: 'CI-27-01',
    fileId: 'f-stamped-doc',
    actorId: 'u-cz2',
    actor: 'CZ2 Tester',
    at: '2027-01-02T00:00:00Z',
    reason: '发给 SecretCustomerCorp 银行 SUPBKKTHXXX 用印',
  } as any];
  return state;
}

async function sendReq(app: express.Express, method: string, urlPath: string, body?: unknown) {
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    return await new Promise<{ status: number; json: any }>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: urlPath,
          method,
          headers: payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {},
        },
        res => {
          let data = '';
          res.on('data', chunk => { data += chunk; });
          res.on('end', () => {
            try { resolve({ status: res.statusCode ?? 0, json: JSON.parse(data || '{}') }); }
            catch { resolve({ status: res.statusCode ?? 0, json: data }); }
          });
        },
      );
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe('Wave CZ2 Backend 0-DDL Hardening (CZ2-01..CZ2-10)', () => {
  it('CZ2-01: analyzeEmail preserves company shared SWIFT for human without bank scope, masks supplier-only SWIFT, treats unknown account kind fail-closed, and prevents overwriting other-actor analysis when missing sensitive scopes', async () => {
    const state = buildState();
    state.email = {
      accounts: [{ id: 'acc-weird', displayName: 'Team', address: 'team@co.test', kind: 'legacy_team' as any, ownerId: 'u-cz2' }],
      messages: [{
        id: 'm-1',
        accountId: 'acc-weird',
        folder: 'inbox',
        subject: '付款路线核对',
        body: '我司招行 SWIFT CMBCCNBSXXX 收款，供应商 SWIFT SUPBKKTHXXX 待核实。',
        attachments: [],
        extracted: [],
        submissions: [],
        links: [],
        from: { name: 'A', address: 'a@b.test' },
        to: [],
        cc: [],
        at: '2027-01-02T01:00:00Z',
        analysis: {
          id: 'prev-boss-analysis',
          actor: '总经理',
          at: '2027-01-02T00:30:00Z',
          category: '收付款',
          summary: '原高权分析含毛利率 28%',
          fields: [],
          warnings: [],
          sourceHash: 'h',
          truncated: false,
          attachmentCount: 0,
        },
      } as any],
      drafts: [],
      sends: [],
    };
    const humanNoBank = makeActor(['ai:chat', 'emails:read', 'emails:write', 'pricing:read', 'procurement:write', 'relations:read', 'suppliers:read']);
    // Simulate real aiReadView projection where bankAccounts was stripped for non-vouchers:write human,
    // while getForAssistant forwards companyBankHints + supplierBankHints + restrictedSensitiveFileIds from raw row.state
    const projectedStateForHuman = structuredClone(state);
    projectedStateForHuman.bankAccounts = [];
    const executeMail = vi.fn();
    const repo = {
      getForAssistant: vi.fn().mockResolvedValue({
        actor: humanNoBank,
        workspace: { id: 'ws-1', companyId: 'co-1', ownerId: 'u-cz2', access: { role: 'member' }, revision: 3, state: projectedStateForHuman },
        companyBankHints: { accountNos: [], swifts: ['CMBCCNBSXXX'] },
        supplierBankHints: { accountNos: ['6225880177776666'], swifts: ['CMBCCNBSXXX', 'SUPBKKTHXXX'] },
        restrictedSensitiveFileIds: new Set<string>(),
      }),
      executeMail,
    } as any;
    const complete = vi.fn().mockResolvedValue(JSON.stringify({
      category: '收付款',
      summary: '我司招行 SWIFT CMBCCNBSXXX 收款，供应商待核实。',
      fields: [{ field: '我司SWIFT', value: 'CMBCCNBSXXX', source: 'body', quote: '我司招行 SWIFT CMBCCNBSXXX 收款' }],
      warnings: [],
    }));
    const deps = {
      complete,
      providers: () => [{ id: 'p1', baseUrl: 'https://llm.test', apiKey: 'k', model: 'm' }],
      subscription: () => null,
    };

    // Lease-only agent MUST be rejected 403 by analyzeEmail
    const leaseOnlyAgent = makeActor(['ai:chat', 'emails:read', 'emails:write'], { leaseOnlyAgent: true });
    await expect(analyzeEmail(repo, leaseOnlyAgent, 'ws-1', 'm-1', { consent: true }, undefined, deps)).rejects.toMatchObject({ status: 403 });

    const res = await analyzeEmail(repo, humanNoBank, 'ws-1', 'm-1', { consent: true }, undefined, deps);
    const sentPrompt = JSON.stringify(complete.mock.calls[0][0].messages);
    expect(sentPrompt).toContain('CMBCCNBSXXX');
    expect(sentPrompt).not.toContain('SUPBKKTHXXX');
    const savedAnalysis = res.workspace.state.email.messages[0].analysis!;
    expect(savedAnalysis.summary).toContain('CMBCCNBSXXX');
    expect(savedAnalysis.summary).not.toContain('SUPBKKTHXXX');
    expect(res.persisted).toBe(false);
    expect(executeMail).not.toHaveBeenCalled();

    // Missing sensitive:profit trying to overwrite Boss's existing sensitive analysis on an unmasked shared email -> persisted: false
    state.email.messages[0].body = '普通订单 100 件交期下月';
    const salesNoProfit = makeActor(['ai:chat', 'emails:read', 'emails:write', 'pricing:read', 'procurement:write', 'relations:read', 'suppliers:read', 'vouchers:read']);
    const repo2 = {
      getForAssistant: vi.fn().mockResolvedValue({
        actor: salesNoProfit,
        workspace: { id: 'ws-1', companyId: 'co-1', ownerId: 'u-cz2', access: { role: 'member' }, revision: 3, state },
      }),
      executeMail: vi.fn(),
    } as any;
    const complete2 = vi.fn().mockResolvedValue(JSON.stringify({
      category: '订单往来',
      summary: '普通订单 100 件',
      fields: [{ field: '数量', value: '100 件', source: 'body', quote: '普通订单 100 件' }],
      warnings: [],
    }));
    const res2 = await analyzeEmail(repo2, salesNoProfit, 'ws-1', 'm-1', { consent: true }, undefined, { ...deps, complete: complete2 });
    expect(res2.persisted).toBe(false);
    expect(repo2.executeMail).not.toHaveBeenCalled();
  });

  it('CZ2-02: agentRead redacts pending_review payment requests, top-level attachments[].name, relation/contact/report_schedule/payment_allocation, and unified human bank redaction', () => {
    const state = buildState();
    state.payables = {
      bills: [],
      payments: [],
      settlements: [],
      plans: [],
      deductions: [],
      prepaymentMoves: [],
      allocations: [],
      reversals: [],
      requests: [{
        id: 'pr-1',
        code: 'PR-27-01',
        state: 'pending',
        purpose: 'bill',
        supplierId: 's1',
        supplier: 'HiddenFactoryLtd',
        amount: 500,
        currency: 'USD',
        payee: { accountName: 'HiddenFactoryLtd', bankName: 'Bank', accountNo: '6225880177776666', swift: 'SUPBKKTHXXX' },
        note: '为 SecretCustomerCorp 订单代付，汇至 SUPBKKTHXXX',
        requestedBy: 'Owner',
        requestedAt: '2027-01-02T00:00:00Z',
        lines: [],
      } as any],
    };
    state.orderCosts = {
      expenses: [{
        id: 'exp-1',
        code: 'EXP-1',
        orderId: 'ord-1',
        vendor: '货代A',
        ref: '我司 CMBCCNBSXXX / 供应商 SUPBKKTHXXX / 账号 6222021099998888',
        note: '代收 SecretCustomerCorp 运费',
        amount: 200,
        currency: 'USD',
        date: '2027-01-02',
      } as any],
    };
    state.fxRecords = [{
      id: 'fx-1',
      code: 'FX-1',
      date: '2027-01-02',
      ref: '我司 CMBCCNBSXXX / 供应商 SUPBKKTHXXX',
      note: '结汇 SecretCustomerCorp',
      amount: 100,
      currency: 'USD',
    } as any];
    state.crm = {
      opportunities: [{
        id: 'opp-1',
        customerId: 'c1',
        title: '机会 CMBCCNBSXXX / SUPBKKTHXXX / 账号 6222021099998888',
        stage: 'quoting',
        amount: 5000,
        currency: 'USD',
      } as any],
      followUps: [],
    };
    state.payables.allocations = [{
      id: 'alloc-1',
      supplierPaymentId: 'sp-1',
      billId: 'b-1',
      amount: 100,
      currency: 'USD',
      payerBasis: '经 HiddenFactoryLtd SUPBKKTHXXX 代付',
      rateBasis: '按合同',
      note: '经 HiddenFactoryLtd SUPBKKTHXXX 核销',
      createdAt: '2027-01-02',
      actor: 'Fin',
    } as any];

    // 1) pending_review passes state + hiddenCustNames to paymentRequestReadRecord
    const noCustNoBank = makeActor(['orders:read', 'suppliers:read', 'invoices:read', 'finance:payment_request:approve']);
    const pendingRes = agentQuery(state, noCustNoBank, { type: 'pending_review' });
    const pendingStr = JSON.stringify(pendingRes);
    expect(pendingStr).not.toContain('SecretCustomerCorp');
    expect(pendingStr).not.toContain('SUPBKKTHXXX');

    // 2) attachmentsOf masks fallback filenames
    const orderRes = agentGet(state, noCustNoBank, 'order', 'ord-1');
    const attNames = (orderRes.attachments || []).map(a => a.name).join(' ');
    expect(attNames).not.toContain('SecretCustomerCorp');
    expect(attNames).not.toContain('SUPBKKTHXXX');

    // 3) rebate_claim / opportunity preserve company shared SWIFT CMBCCNBSXXX while masking SUPBKKTHXXX & labeled account even without supplier bank hints;
    //    order_expense & fx_record (which require vouchers:read) mask hidden customer for human without relations:read AND mask all bank numbers for agent.
    state.exportRebate = {
      claims: [{
        id: 'reb-1',
        code: 'REB-1',
        state: 'draft',
        note: '我司 CMBCCNBSXXX / 供应商 SUPBKKTHXXX / 账号 6222021099998888 / SecretCustomerCorp',
        amount: 1000,
        currency: 'CNY',
      } as any],
    } as any;
    const stateNoSupBanks = structuredClone(state);
    stateNoSupBanks.market.suppliers[0].bankAccounts = [];
    // Simulate real aiReadView stripping bankAccounts for non-vouchers:write human while getForAgent registers companyBankHints
    const stateStrippedBanks = structuredClone(state);
    stateStrippedBanks.bankAccounts = [];
    registerAgentReadCompanyBankHints(stateStrippedBanks, { accountNos: [], swifts: ['CMBCCNBSXXX'] });
    registerAgentReadSupplierBankHints(stateStrippedBanks, { accountNos: ['6225880177776666'], swifts: ['CMBCCNBSXXX', 'SUPBKKTHXXX'] });
    const noBankHuman = makeActor(['orders:read', 'relations:read', 'suppliers:read', 'crm:read', 'invoices:read', 'tax:read', 'sensitive:tax_base']);
    const oppRes = agentGet(stateNoSupBanks, noBankHuman, 'opportunity', 'opp-1');
    expect((oppRes.data as any).title).toContain('CMBCCNBSXXX');
    expect((oppRes.data as any).title).not.toContain('6222021099998888');
    const rebRes = agentGet(stateStrippedBanks, noBankHuman, 'rebate_claim', 'reb-1');
    expect((rebRes.data as any).note).toContain('CMBCCNBSXXX');
    expect((rebRes.data as any).note).not.toContain('SUPBKKTHXXX');
    expect((rebRes.data as any).note).not.toContain('6222021099998888');
    // Lease-only agent (no actorKind) MUST mask BOTH company & supplier bank codes
    const leaseOnlyAgent = makeActor(['orders:read', 'relations:read', 'suppliers:read', 'invoices:read', 'vouchers:read'], { leaseOnlyAgent: true });
    const expLeaseRes = agentGet(stateStrippedBanks, leaseOnlyAgent, 'order_expense', 'exp-1');
    expect((expLeaseRes.data as any).ref).not.toContain('CMBCCNBSXXX');
    expect((expLeaseRes.data as any).ref).not.toContain('SUPBKKTHXXX');
    expect((expLeaseRes.data as any).ref).not.toContain('6222021099998888');
    const expAgent = makeActor(['orders:read', 'relations:read', 'suppliers:read', 'invoices:read', 'vouchers:read'], { isAgent: true });
    const expAgentRes = agentGet(stateNoSupBanks, expAgent, 'order_expense', 'exp-1');
    expect((expAgentRes.data as any).ref).not.toContain('CMBCCNBSXXX');
    expect((expAgentRes.data as any).ref).not.toContain('6222021099998888');
    const fxAgentRes = agentGet(state, expAgent, 'fx_record', 'fx-1');
    expect((fxAgentRes.data as any).ref).not.toContain('CMBCCNBSXXX');
    expect((fxAgentRes.data as any).ref).not.toContain('SUPBKKTHXXX');
    const expNoCustHuman = makeActor(['orders:read', 'suppliers:read', 'invoices:read', 'vouchers:read']);
    const expNoCustRes = agentGet(state, expNoCustHuman, 'order_expense', 'exp-1');
    expect((expNoCustRes.data as any).note).not.toContain('SecretCustomerCorp');
    const fxNoCustRes = agentGet(state, expNoCustHuman, 'fx_record', 'fx-1');
    expect((fxNoCustRes.data as any).note).not.toContain('SecretCustomerCorp');

    // 4) relation & contact & payment_allocation redaction
    const noSupHuman = makeActor(['relations:read', 'invoices:read', 'crm:read']);
    const relRes = agentGet(state, noSupHuman, 'relation', 'rel-c1');
    expect(JSON.stringify(relRes.data)).not.toContain('HiddenFactoryLtd');
    expect(JSON.stringify(relRes.data)).not.toContain('SUPBKKTHXXX');
    const ctRes = agentGet(state, noSupHuman, 'contact', 'ct-1');
    expect(JSON.stringify(ctRes.data)).not.toContain('HiddenFactoryLtd');
    expect(JSON.stringify(ctRes.data)).not.toContain('SUPBKKTHXXX');
    const noSupVoucherHuman = makeActor(['relations:read', 'invoices:read', 'vouchers:read']);
    const allocRes = agentGet(state, noSupVoucherHuman, 'payment_allocation', 'alloc-1');
    expect(JSON.stringify(allocRes.data)).not.toContain('HiddenFactoryLtd');
    const allocAgentRes = agentGet(state, expAgent, 'payment_allocation', 'alloc-1');
    expect(JSON.stringify(allocAgentRes.data)).not.toContain('SUPBKKTHXXX');
  });

  it('CZ2-03: projectState redacts drafts, rounds, boms, fabricCost*, orderFunding.assignments, fxRevaluations, and sealUses.reason while keeping W58/W151 fabricCost standard compatibility', () => {
    const state = buildState();
    state.drafts = [{
      id: 'dr-1',
      values: {
        customer: 'SecretCustomerCorp',
        customerId: 'c1',
        name: 'SecretCustomerCorp 专供开发案 CMBCCNBSXXX',
        goal: '送往 SUPBKKTHXXX',
        note: '备注 SecretCustomerCorp',
        requester: 'SecretCustomerCorp 买手',
        color: 'SecretCustomerCorp 定制色',
        factories: [],
      },
      fileIds: [],
    } as any];
    state.rounds = [{
      id: 'rd-1',
      devId: 'dev-1',
      number: 1,
      requirements: 'SecretCustomerCorp 工艺要求 SUPBKKTHXXX',
      factories: [],
      fileIds: [],
      referenceVersionIds: [],
      targetDate: '2027-02-01',
    } as any];
    state.platform.boms = [{
      id: 'bom-1',
      code: 'BOM-1',
      state: 'Confirmed',
      description: 'SecretCustomerCorp 大衣 BOM SUPBKKTHXXX',
      currency: 'CNY',
      labor: 10,
      overhead: 5,
      total: 35,
      lines: [{ description: 'SecretCustomerCorp 辅料 CMBCCNBSXXX', quantity: 1, unit: '米', wastagePercent: 0, unitCost: 20 }],
    } as any];
    state.platform.fabricCostStandards = [{
      id: 'std-1',
      version: 1,
      active: true,
      effectiveFrom: '2027-01-01',
      supplierId: 's1',
      supplierName: 'HiddenFactoryLtd',
      note: 'SecretCustomerCorp 核价标准备注 SUPBKKTHXXX',
      seriesAddons: [{ id: 'sa1', name: 'SecretCustomerCorp 定制系列 SUPBKKTHXXX', feePerMeter: 2 }],
      finishAddons: [{ id: 'fa1', name: 'SecretCustomerCorp 后整 CMBCCNBSXXX', kind: 'fixed', feePerMeter: 3 }],
      orderTiers: [],
      baseFeeMatrix: { primaryFiberThreshold: 50, primaryFiberKeys: [], yarnCountTiers: [] },
      weightRules: { baseMinGsm: 200, baseMaxGsm: 400, heavyTiers: [] },
      specialBlendAddons: [],
      updatedAt: '2027-01-01',
      updatedBy: 'Owner',
    } as any];
    state.platform.fabricCostMaterials = [{
      id: 'mat-1',
      name: 'SecretCustomerCorp 专用羊毛',
      spec: 'SUPBKKTHXXX 批次',
      fiberKey: 'wool',
      pricePerKg: 100,
      currency: 'CNY',
      updatedAt: '2027-01-01',
      updatedBy: 'Owner',
    } as any];
    state.platform.fabricCostSnapshots = [{
      id: 'snap-1',
      code: 'FCS-1',
      standardId: 'std-1',
      fabricName: 'SecretCustomerCorp 专属双面呢',
      note: '附注 SecretCustomerCorp SUPBKKTHXXX',
      input: {
        compositions: [{ fiberKey: 'wool', percent: 100, label: 'SecretCustomerCorp 定制羊毛' }],
        customSpecialAddons: [{ name: 'SecretCustomerCorp 特殊加项', feePerMeter: 1 }],
      },
      result: { standardId: 'std-1', standardName: 'HiddenFactoryLtd', standardVersion: 1, finalExFactoryPriceCny: 60, needsManualReview: true, reviewReasons: ['SecretCustomerCorp 特批核价 SUPBKKTHXXX'] },
      createdAt: '2027-01-01',
      createdBy: 'Owner',
    } as any];
    state.orderFunding = {
      assignments: [{
        id: 'ofa-1',
        orderId: 'ord-1',
        receiptId: 'r-1',
        amount: 100,
        currency: 'USD',
        state: 'active',
        note: 'SecretCustomerCorp 预付归属 SUPBKKTHXXX',
        createdAt: '2027-01-01',
        actor: 'Fin',
      } as any],
    };
    state.fxRevaluations = [{
      id: 'reval-1',
      month: '2026-12',
      note: 'SecretCustomerCorp 期末重估 CMBCCNBSXXX',
      voided: { reason: '冲回 SecretCustomerCorp 重估', at: '2027-01-02', actor: 'Fin' },
      lines: [],
    } as any];

    // Human with products/bom/pricing/finance/vouchers/sensitive:cost but NO relations:read
    const noCustActor = makeActor([
      'products:read', 'bom:read', 'pricing:read', 'sensitive:cost', 'finance:read', 'invoices:read', 'vouchers:read', 'customs:read', 'orders:read',
    ]);
    const projHuman = projectState(state, noCustActor, () => createMistState({ id: () => '', now: '2027-01-02T00:00:00Z', actorName: '' }, 'empty'), 'u-owner');
    const hs = projHuman.state;
    // Human with products:read preserves CD2-03 draft customer contract while redacting all free-text fields
    expect(hs.drafts[0].values.customer).toBe('SecretCustomerCorp');
    expect(hs.drafts[0].values.name).not.toContain('SecretCustomerCorp');
    // Agent without relations:read (even with products:read) MUST still hide draft customer & customerId
    const agentNoCust = makeActor(['products:read'], { isAgent: true });
    const projAgentNoCust = projectState(state, agentNoCust, () => createMistState({ id: () => '', now: '2027-01-02T00:00:00Z', actorName: '' }, 'empty'), 'u-owner').state;
    expect(projAgentNoCust.drafts[0].values.customer).toBe('已隐藏');
    expect((projAgentNoCust.drafts[0].values as any).customerId).toBe('');
    expect(hs.rounds[0].requirements).not.toContain('SecretCustomerCorp');
    expect(hs.platform.boms[0].description).not.toContain('SecretCustomerCorp');
    expect(hs.platform.boms[0].lines[0].description).not.toContain('SecretCustomerCorp');
    expect(hs.platform.fabricCostStandards![0].seriesAddons[0].name).not.toContain('SecretCustomerCorp');
    expect(hs.platform.fabricCostStandards![0].finishAddons[0].name).not.toContain('SecretCustomerCorp');
    expect(hs.platform.fabricCostMaterials![0].name).not.toContain('SecretCustomerCorp');
    expect(hs.platform.fabricCostSnapshots![0].fabricName).not.toContain('SecretCustomerCorp');
    expect(hs.platform.fabricCostSnapshots![0].note).not.toContain('SecretCustomerCorp');
    expect(hs.platform.fabricCostSnapshots![0].input.customSpecialAddons![0].name).not.toContain('SecretCustomerCorp');
    expect(hs.orderFunding!.assignments[0].note).not.toContain('SecretCustomerCorp');
    expect(hs.fxRevaluations![0].note).not.toContain('SecretCustomerCorp');
    expect(hs.fxRevaluations![0].voided!.reason).not.toContain('SecretCustomerCorp');
    expect((hs.drafts[0].values as any).requester).not.toContain('SecretCustomerCorp');
    expect((hs.drafts[0].values as any).color).not.toContain('SecretCustomerCorp');
    expect((hs.platform.fabricCostStandards![0] as any).note).not.toContain('SecretCustomerCorp');
    expect((hs.platform.fabricCostSnapshots![0].input.compositions[0] as any).label).not.toContain('SecretCustomerCorp');
    expect(hs.platform.fabricCostSnapshots![0].result.reviewReasons[0]).not.toContain('SecretCustomerCorp');
    expect(hs.sealUses![0].reason).not.toContain('SecretCustomerCorp');

    // Agent principal: all company & supplier bank codes masked across all 7 slices + sealUses
    const agentActor = makeActor([
      'products:read', 'bom:read', 'pricing:read', 'sensitive:cost', 'finance:read', 'invoices:read', 'vouchers:read', 'relations:read', 'suppliers:read', 'customs:read', 'orders:read',
    ], { isAgent: true });
    const projAgent = projectState(state, agentActor, () => createMistState({ id: () => '', now: '2027-01-02T00:00:00Z', actorName: '' }, 'empty'), 'u-owner');
    const agentSlicesJson = JSON.stringify({
      drafts: projAgent.state.drafts,
      rounds: projAgent.state.rounds,
      boms: projAgent.state.platform.boms,
      stds: projAgent.state.platform.fabricCostStandards,
      mats: projAgent.state.platform.fabricCostMaterials,
      snaps: projAgent.state.platform.fabricCostSnapshots,
      funding: projAgent.state.orderFunding,
      reval: projAgent.state.fxRevaluations,
      sealUses: projAgent.state.sealUses,
    });
    expect(agentSlicesJson).not.toContain('CMBCCNBSXXX');
    expect(agentSlicesJson).not.toContain('SUPBKKTHXXX');
  });

  it('CZ2-04: projectAgentAudit recognizes lease-only agent principals, masks fabricCost/delta party names, settings bankChangeReason, references, and targets[].label', () => {
    const state = buildState();
    state.platform.fabricCostStandards = [{
      id: 'std-1',
      version: 1,
      active: true,
      effectiveFrom: '2027-01-01',
      supplierName: 'Factory',
      seriesAddons: [{ id: 'sa1', name: 'SecretCustomerCorp 定制系列', feePerMeter: 2 }],
      finishAddons: [],
      orderTiers: [],
      baseFeeMatrix: { primaryFiberThreshold: 50, primaryFiberKeys: [], yarnCountTiers: [] },
      weightRules: { baseMinGsm: 200, baseMaxGsm: 400, heavyTiers: [] },
      specialBlendAddons: [],
      updatedAt: '2027-01-01',
      updatedBy: 'Owner',
    } as any];
    state.devs = [{
      id: 'dev-1',
      code: 'DEV-1',
      name: 'SecretCustomerCorp 专供风衣',
      customerId: 'c1',
      values: {},
    } as any];

    const auditEntry: any = {
      id: 'aud-1',
      at: '2027-01-02T00:00:00Z',
      actor: { id: 'u-owner', name: 'Owner' },
      command: {
        type: 'settings.update',
        payload: { bankChangeReason: '切换至招行 CMBCCNBSXXX / 供应商 SUPBKKTHXXX / 6225880177776666，为 SecretCustomerCorp 收款' },
      },
      changes: [
        {
          path: ['k:platform', 'k:fabricCostStandards', 'i:std-1', 'k:seriesAddons'],
          operation: 'replace',
          before: [{ id: 'sa1', name: 'SecretCustomerCorp 旧系列', feePerMeter: 1 }],
          after: [{ id: 'sa1', name: 'SecretCustomerCorp 定制系列', feePerMeter: 2 }],
        },
        {
          path: ['k:devs', 'i:dev-1', 'k:name'],
          operation: 'replace',
          before: 'SecretCustomerCorp 旧风衣',
          after: 'SecretCustomerCorp 专供风衣',
        },
      ],
    };

    // Lease-only agent (no actorKind) MUST mask bank SWIFT in bankChangeReason
    const leaseAgent = makeActor(['settings:system:read', 'audit:read', 'pricing:read', 'products:read', 'relations:read', 'suppliers:read'], { leaseOnlyAgent: true });
    const resAgent = projectAgentAudit(auditEntry, {
      actor: leaseAgent,
      current: state,
      visible: state,
      project: s => s,
      permission: () => null,
      unrestricted: false,
      offset: 0,
      limit: 20,
      includeCommand: true,
    });
    expect(JSON.stringify(resAgent)).not.toContain('CMBCCNBSXXX');
    expect(JSON.stringify(resAgent)).not.toContain('SUPBKKTHXXX');
    expect(JSON.stringify(resAgent)).not.toContain('6225880177776666');

    // Human without relations:read MUST NOT see SecretCustomerCorp in fabricCostStandards delta, references, or targets[].label
    const noCustHuman = makeActor(['settings:system:read', 'audit:read', 'pricing:read', 'products:read', 'suppliers:read']);
    const resNoCust = projectAgentAudit(auditEntry, {
      actor: noCustHuman,
      current: state,
      visible: state,
      project: s => s,
      permission: () => null,
      unrestricted: false,
      offset: 0,
      limit: 20,
      includeCommand: true,
    });
    expect(JSON.stringify(resNoCust)).not.toContain('SecretCustomerCorp');
  });

  it('CZ2-05: filePrivacy scans email submissions review/resolution notes and isolates sealUses[].fileId for agents while keeping W160 human cross-module visibility', () => {
    const state = buildState();
    state.email = {
      accounts: [{ id: 'acc-shared', displayName: 'Shared', address: 'ops@co.test', kind: 'shared' }],
      messages: [{
        id: 'm-sub',
        accountId: 'acc-shared',
        folder: 'inbox',
        subject: '普通邮件',
        body: '常规沟通，无数字。',
        attachments: [{ id: 'a1', name: 'plain-memo.pdf', fileId: 'f-sub-att', size: 512 }],
        extracted: [],
        submissions: [{
          id: 'sub-1',
          taskId: 't-1',
          review: { note: '复核确认', fields: [] },
          resolution: { outcome: 'handled', note: '含底价与毛利核价，待财务复核' },
        }],
        links: [],
        from: { name: 'A', address: 'a@b.test' },
        to: [],
        cc: [],
        at: '2027-01-02T01:00:00Z',
      } as any],
      drafts: [],
      sends: [],
    };

    const origSensitive = sensitiveOriginalFileIds(state);
    expect(origSensitive.has('f-sub-att')).toBe(true);
    expect(origSensitive.has('f-stamped-doc')).toBe(true);

    const noProfitActor = makeActor(['emails:read', 'orders:read', 'relations:read', 'suppliers:read']);
    const restricted = restrictedSensitiveFiles(state, noProfitActor);
    expect(restricted.has('f-sub-att')).toBe(true);

    // Agent cannot see sealUses[].fileId even when doc is visible, and projectSeals adds it to hidden + filePrivacy denies it
    const agentActor = makeActor(['customs:read', 'orders:read', 'relations:read', 'suppliers:read'], { isAgent: true });
    const nextAgent = structuredClone(state);
    const hiddenForAgent = projectSeals(state, nextAgent, agentActor.userId, false, true);
    expect(hiddenForAgent.has('f-stamped-doc')).toBe(true);
    expect(nextAgent.sealUses![0]).not.toHaveProperty('fileId');
    expect(restrictedSensitiveFiles(state, agentActor).has('f-stamped-doc')).toBe(true);
  });

  it('CZ2-06: changeKeys emits symmetric parent keys for 9 remaining collections without triggering account conflicts on email read updates', () => {
    const base = buildState();
    base.email = {
      accounts: [{ id: 'acc-1', displayName: 'Shared', address: 'ops@co.test', kind: 'shared' } as any],
      messages: [{ id: 'm-existing', accountId: 'acc-1', sendId: 'send-0', unread: true, subject: 'Hi' } as any],
      drafts: [],
      sends: [],
    };
    base.fulfillment.purchases = [{ id: 'po-99', amendments: [{ id: 'amend-1' }] } as any];
    const next = structuredClone(base);
    next.fulfillment.productionFacts = [{ productionId: 'prod-9', hold: { reason: '待料' } } as any];
    next.sealUses = [...(next.sealUses || []), { id: 'use-2', sealId: 'seal-9', documentId: 'doc-9' } as any];
    next.decisionSignatures = [
      { id: 'sig-1', entityId: 'ord-9#cancel:c1', commandType: 'order.governance.decide', actorId: 'u1', at: '2027-01-02' } as any,
      { id: 'sig-2', entityId: 'amend-1', commandType: 'fulfillment.procurement.amend.decide', actorId: 'u1', at: '2027-01-02' } as any,
    ];
    next.market.relations.push({ id: 'rel-9', category: 'Customer', customerId: 'c-9', supplierId: 's-9', name: 'Dual' } as any);
    next.contacts.push({ id: 'ct-9', customerId: 'c-9', name: 'C9' } as any);
    next.email.messages.push({ id: 'm-new', accountId: 'acc-1', sendId: 'send-9', unread: true, subject: 'New' } as any);
    next.platform.fabricCostStandards = [{ id: 'std-9', supplierId: 's-9', version: 1 } as any];
    next.fulfillment.warehouses = [{ id: 'wh-9', supplierId: 's-9', name: 'WH9', active: true } as any];
    next.platform.assistantDrafts = [{ id: 'ad-9', orderId: 'ord-9', title: 'D' } as any];

    const keys = (mistChangeKeys(base, next) || []).map(k => k.join('/'));
    expect(keys).toContain('k:productions/i:prod-9');
    expect(keys).toContain('k:seals/i:seal-9');
    expect(keys).toContain('k:fulfillment/k:documents/i:doc-9');
    expect(keys).toContain('k:orders/i:ord-9');
    expect(keys).toContain('k:fulfillment/k:purchases/i:po-99');
    expect(keys).not.toContain('k:fulfillment/k:purchases/i:amend-1');
    expect(keys).toContain('k:customers/i:c-9');
    expect(keys).toContain('k:market/k:suppliers/i:s-9');
    expect(keys).toContain('k:email/k:accounts/i:acc-1');
    expect(keys).toContain('k:email/k:sends/i:send-9');

    // In-place update on existing email message (e.g., mark read) MUST NOT emit account conflict key
    const readOnlyNext = structuredClone(base);
    readOnlyNext.email.messages[0].unread = false;
    const readKeys = (mistChangeKeys(base, readOnlyNext) || []).map(k => k.join('/'));
    expect(readKeys).not.toContain('k:email/k:accounts/i:acc-1');
  });

  it('CZ2-07: exceptionService blocks cross-tenant bypassed approvals BEFORE FOR UPDATE lock and batches companyMember check; cancelClaimCase locks ClaimCase -> ClaimDisposition -> ApprovalRequest', async () => {
    // 1) Cross-tenant pre-lock rejection (0 $queryRaw calls, no status oracle)
    const queryRaw = vi.fn();
    const companyMemberFindMany = vi.fn().mockResolvedValue([]);
    const prismaCross: any = {
      $transaction: async (fn: any) => fn(prismaCross),
      $queryRaw: queryRaw,
      approvalRequest: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'ar_b', status: 'pending', bypassedApprovalId: null, targetType: 'Other', targetId: 'OTHER', requesterId: 'u_other_co', payload: { _scopeCompanyId: 'comp_B' } },
        ]),
      },
      companyMember: { findMany: companyMemberFindMany },
    };
    const svcCross = createExceptionService({ prisma: prismaCross, approvalCreateService: { createBusinessApproval: vi.fn() } as any });
    const crossRes = await svcCross.createExceptionRequest({
      companyId: 'comp_A',
      requesterId: 'u_a',
      exceptionCategory: 'shipment_release',
      riskMitigationPlan: '已补充替代检验方案并由负责人全程跟踪复核，确保交付风险受控',
      targetType: 'Shipment',
      targetId: 'SHIP_1',
      action: 'shipment:bypass',
      exceptionReason: '这是一段超过三十个字符的非常详细的例外申请原因说明用于测试校验',
      validUntil: new Date(Date.now() + 86400_000).toISOString(),
      maxUses: 1,
      responsibleOwnerId: 'u_owner',
      bypassedApprovalIds: ['ar_b'],
    } as any);
    expect(crossRes.ok).toBe(false);
    if (!crossRes.ok) {
      expect(crossRes.error.code).toBe('BYPASSED_APPROVAL_COMPANY_MISMATCH');
      expect(crossRes.error.statusCode).toBe(403);
      expect(crossRes.error.message).not.toContain('pending');
      expect(crossRes.error.message).not.toContain('不一致');
    }
    expect(queryRaw).not.toHaveBeenCalled();

    // 2) Batched companyMember.findMany (1 call per phase, not N per approval)
    const batchedFindMany = vi.fn().mockResolvedValue([{ userId: 'u_1' }, { userId: 'u_2' }]);
    const batchedQueryRaw = vi.fn().mockResolvedValue([]);
    const prismaBatch: any = {
      $transaction: async (fn: any) => fn(prismaBatch),
      $queryRaw: batchedQueryRaw,
      approvalRequest: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'ar_1', status: 'pending', bypassedApprovalId: null, targetType: 'Shipment', targetId: 'SHIP_1', requesterId: 'u_1' },
          { id: 'ar_2', status: 'pending', bypassedApprovalId: null, targetType: 'Shipment', targetId: 'SHIP_1', requesterId: 'u_2' },
          { id: 'ar_3', status: 'pending', bypassedApprovalId: null, targetType: 'Shipment', targetId: 'SHIP_1', requesterId: 'u_1' },
        ]),
      },
      companyMember: { findMany: batchedFindMany },
    };
    const batchRes = await createExceptionService({ prisma: prismaBatch, approvalCreateService: { createBusinessApproval: vi.fn() } as any }).createExceptionRequest({
      companyId: 'comp_A',
      requesterId: 'u_a',
      exceptionCategory: 'shipment_release',
      riskMitigationPlan: '已补充替代检验方案并由负责人全程跟踪复核，确保交付风险受控',
      targetType: 'Shipment',
      targetId: 'SHIP_1',
      action: 'shipment:bypass',
      exceptionReason: '这是一段超过三十个字符的非常详细的例外申请原因说明用于测试校验',
      validUntil: new Date(Date.now() + 86400_000).toISOString(),
      maxUses: 1,
      responsibleOwnerId: 'u_owner',
      bypassedApprovalIds: ['ar_1', 'ar_2', 'ar_3'],
    } as any);
    expect(batchRes.ok).toBe(false);
    // Called once pre-lock + once post-lock = 2 batched calls (NOT 3 or 6 N+1 calls!)
    expect(batchedFindMany).toHaveBeenCalledTimes(2);
    expect(batchedQueryRaw).toHaveBeenCalledTimes(1);

    // 3) cancelClaimCase locks ClaimCase -> ClaimDisposition ORDER BY id ASC FOR UPDATE -> ApprovalRequest ORDER BY id ASC FOR UPDATE
    const lockSqls: string[] = [];
    const txMock: any = {
      $queryRawUnsafe: vi.fn(async (sql: string) => { lockSqls.push(sql); return []; }),
      claimCase: {
        findUnique: vi.fn().mockResolvedValue({ id: 'case-1', status: 'Open', deletedAt: null, notes: '' }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      claimDisposition: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'disp-b', status: 'Draft' },
          { id: 'disp-a', status: 'Draft' },
        ]),
        updateMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
      approvalRequest: {
        findMany: vi.fn().mockResolvedValue([{ id: 'app-2' }, { id: 'app-1' }]),
        updateMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'al-1' }) },
    };
    const prismaCancel: any = { $transaction: async (fn: any) => fn(txMock) };
    const cancelRes = await cancelClaimCase(prismaCancel, 'case-1', '客户撤回投诉', 'u-actor');
    expect(cancelRes.ok).toBe(true);
    expect(lockSqls).toHaveLength(3);
    expect(lockSqls[0]).toContain('"ClaimCase"');
    expect(lockSqls[1]).toContain('"ClaimDisposition"');
    expect(lockSqls[1]).toContain('ORDER BY id ASC FOR UPDATE');
    expect(lockSqls[2]).toContain('"ApprovalRequest"');
    expect(lockSqls[2]).toContain('ORDER BY id ASC FOR UPDATE');
  });

  it('CZ2-08: admin/route validates suggestion CAS, knowledge-acl bounds/empty-PATCH, and runs business write + audit atomically in $transaction', async () => {
    const calls: string[] = [];
    let rollbackObserved = false;
    const prismaMock: any = {
      $transaction: async (fn: any) => {
        calls.push('tx:begin');
        try {
          const out = await fn(prismaMock);
          calls.push('tx:commit');
          return out;
        } catch (err) {
          rollbackObserved = true;
          calls.push('tx:rollback');
          throw err;
        }
      },
      agentSuggestion: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findUnique: vi.fn().mockResolvedValue({ id: 'sug-1', status: 'accepted' }),
      },
      knowledgeAcl: {
        create: vi.fn().mockResolvedValue({ id: 'kacl-1' }),
        update: vi.fn().mockResolvedValue({ id: 'kacl-1' }),
        delete: vi.fn().mockResolvedValue({ id: 'kacl-1' }),
      },
      permission: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'perm-1' }),
      },
      auditLog: {
        create: vi.fn().mockRejectedValue(new Error('audit write failed')),
      },
    };
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as any).actor = { userId: 'u-admin', roles: ['owner'], platformRole: 'platform_admin', permissions: ['*'] };
      next();
    });
    app.use('/admin', createAdminRouter({ prisma: prismaMock, requireAuth: false }));

    // 1) Already-decided suggestion -> 409 and no audit write
    const sugRes = await sendReq(app, 'PATCH', '/admin/suggestions/sug-1', { status: 'rejected' });
    expect(sugRes.status).toBe(409);
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled();

    // 2) Empty PATCH /knowledge-acl/:id -> 400 and no DB touch
    const emptyPatch = await sendReq(app, 'PATCH', '/admin/knowledge-acl/kacl-1', {});
    expect(emptyPatch.status).toBe(400);
    expect(prismaMock.knowledgeAcl.update).not.toHaveBeenCalled();

    // 3) Overlong documentId -> 400
    const longDoc = await sendReq(app, 'POST', '/admin/knowledge-acl', {
      documentId: 'x'.repeat(129),
      scope: 'global',
      access: 'read',
    });
    expect(longDoc.status).toBe(400);
    expect(prismaMock.knowledgeAcl.create).not.toHaveBeenCalled();

    // 4) Audit failure inside $transaction triggers rollback on POST /knowledge-acl and POST /permissions
    rollbackObserved = false;
    const aclFail = await sendReq(app, 'POST', '/admin/knowledge-acl', {
      documentId: 'doc-1',
      scope: 'global',
      access: 'read',
    });
    expect(aclFail.status).toBe(500);
    expect(rollbackObserved).toBe(true);

    rollbackObserved = false;
    const permFail = await sendReq(app, 'POST', '/admin/permissions', {
      scope: 'custom:test_perm',
      description: 'Test',
    });
    expect(permFail.status).toBe(500);
    expect(rollbackObserved).toBe(true);

    // 5) PATCH & DELETE /knowledge-acl/:id audit failure inside $transaction triggers rollback
    rollbackObserved = false;
    const patchFail = await sendReq(app, 'PATCH', '/admin/knowledge-acl/kacl-1', { access: 'write' });
    expect(patchFail.status).toBe(500);
    expect(rollbackObserved).toBe(true);

    rollbackObserved = false;
    const delFail = await sendReq(app, 'DELETE', '/admin/knowledge-acl/kacl-1');
    expect(delFail.status).toBe(500);
    expect(rollbackObserved).toBe(true);

    // 6) Missing suggestion -> 404
    prismaMock.agentSuggestion.findUnique.mockResolvedValueOnce(null);
    const sug404 = await sendReq(app, 'PATCH', '/admin/suggestions/sug-missing', { status: 'accepted' });
    expect(sug404.status).toBe(404);
  });

  it('CZ2-09: dataDictionaryService enforces deterministic getByCode orderBy, input bounds, UUID historyId, and atomic rollback on history failure', async () => {
    const findManySpy = vi.fn().mockResolvedValue([]);
    const historyCreateSpy = vi.fn().mockResolvedValue({});
    const txSpy = vi.fn(async (fn: any) => fn(mockPrisma));
    const mockPrisma: any = {
      $transaction: txSpy,
      $queryRaw: vi.fn().mockResolvedValue([]),
      dataDictionary: {
        findMany: findManySpy,
        findUnique: vi.fn().mockResolvedValue({
          id: 'DICT_global_order_status',
          code: 'order_status',
          name: '订单状态',
          category: 'order',
          scope: 'global',
          isSystem: false,
          version: 1,
          entries: [{ key: 'draft', label: '草稿', order: 1 }],
          updatedAt: BigInt(1000),
        }),
        findFirst: vi.fn().mockResolvedValue(null),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        upsert: vi.fn(),
      },
      dataDictionaryHistory: { create: historyCreateSpy },
    };
    const svc = createDataDictionaryService(mockPrisma);

    // 1) getByCode with non-global scope passes orderBy: { id: 'asc' }
    await svc.getByCode('order_status', undefined, { scope: 'tenant-1', skipCache: true });
    expect(findManySpy).toHaveBeenCalledWith(expect.objectContaining({
      where: { code: 'order_status', scope: 'tenant-1' },
      orderBy: { id: 'asc' },
      take: 1,
    }));

    // 2) Input length / type guards -> 400 INVALID_INPUT
    await expect(svc.upsert({ code: 'a'.repeat(129), name: 'N', category: 'order', entries: [] })).rejects.toMatchObject({ code: 'INVALID_INPUT', statusCode: 400 });
    await expect(svc.upsert({ code: 'ok', name: 'N', category: 123 as any, entries: [] })).rejects.toMatchObject({ code: 'INVALID_INPUT', statusCode: 400 });
    await expect(svc.upsert({ code: 'ok', name: 'N', category: 'order', entries: [{ key: 'k'.repeat(129), label: 'L', order: 1 }] })).rejects.toMatchObject({ code: 'INVALID_INPUT', statusCode: 400 });

    // 3) Valid update runs inside $transaction with UUID historyId
    const okRes = await svc.upsert({
      code: 'order_status',
      name: '订单状态',
      category: 'order',
      entries: [{ key: 'draft', label: '草稿2', order: 1 }],
    });
    expect(txSpy).toHaveBeenCalledTimes(1);
    expect(okRes.historyId).toMatch(/^DDH_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

    // 4) History failure throws and preserves cache (does NOT return fake historyId)
    await svc.getByCode('order_status');
    historyCreateSpy.mockRejectedValueOnce(new Error('history boom'));
    await expect(svc.upsert({
      code: 'order_status',
      name: '订单状态',
      category: 'order',
      entries: [{ key: 'draft', label: '草稿3', order: 1 }],
    })).rejects.toThrow('history boom');
    expect(svc.__cacheSize()).toBeGreaterThan(0);

    // 5) Concurrent first-create uses create() so duplicate race returns 409 CONFLICT instead of silent overwrite
    const createSpy = vi.fn().mockRejectedValueOnce(Object.assign(new Error('Unique constraint'), { code: 'P2002' }));
    const mockCreatePrisma: any = {
      $transaction: vi.fn(async (fn: any) => fn(mockCreatePrisma)),
      $queryRaw: vi.fn().mockResolvedValue([]),
      dataDictionary: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue(null),
        findFirst: vi.fn().mockResolvedValue(null),
        create: createSpy,
        upsert: vi.fn(),
      },
      dataDictionaryHistory: { create: vi.fn() },
    };
    await expect(createDataDictionaryService(mockCreatePrisma).upsert({
      code: 'brand_new_code',
      name: '新字典',
      category: 'order',
      entries: [{ key: 'a', label: 'A', order: 1 }],
    })).rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(mockCreatePrisma.dataDictionary.upsert).not.toHaveBeenCalled();
  });

  it('CZ2-10: auth/mist hot paths use BOUNDED_USER_ROLES_INCLUDE and deterministic orderBy on take-1/2 queries', async () => {
    expect(BOUNDED_USER_ROLES_INCLUDE.roles.orderBy).toEqual({ id: 'asc' });
    expect(BOUNDED_USER_ROLES_INCLUDE.roles.take).toBe(100);
    expect(BOUNDED_USER_ROLES_INCLUDE.roles.include.role.include.permissions.orderBy).toEqual({ id: 'asc' });
    expect(BOUNDED_USER_ROLES_INCLUDE.roles.include.role.include.permissions.take).toBe(500);

    // loadUserWithRoles passes bounded include
    const findFirst = vi.fn().mockResolvedValue(null);
    await loadUserWithRoles({ userAccount: { findFirst } } as any, 'u-1');
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: 'u-1', deletedAt: null },
      include: BOUNDED_USER_ROLES_INCLUDE,
    });

    // taskHasPendingMail passes orderBy: { id: 'asc' }
    const receiptFindMany = vi.fn().mockResolvedValue([]);
    await taskHasPendingMail({ mistCommandReceipt: { findMany: receiptFindMany } }, 'ws-1', 't-1');
    expect(receiptFindMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: { id: 'asc' },
      take: 1,
    }));

    // buildActualMoqLines passes orderBy: { id: 'asc' } on sku lookup
    const assetFindMany = vi.fn().mockResolvedValue([]);
    await buildActualMoqLines({ productAsset: { findMany: assetFindMany } }, [{ materialCode: 'SKU-1', quantity: 10, unit: '米' }]);
    expect(assetFindMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: { id: 'asc' },
      take: 2,
    }));

    // Source verification for all remaining hot paths + PATCH /auth/me permissionCeiling preservation
    const authRouteSrc = readServerFile('auth/route.ts');
    expect(authRouteSrc).toContain('BOUNDED_USER_ROLES_INCLUDE');
    expect(authRouteSrc).toContain('permissionCeiling');
    expect(readServerFile('auth/accountAccess.ts')).toContain("companyMembers: { orderBy: { id: 'asc' as const }, take: 100");
    expect(readServerFile('platform/route.ts')).toContain("orderBy:{id:'asc'},take:100");
    expect(readServerFile('mist/repository.ts')).toContain('BOUNDED_USER_ROLES_INCLUDE');
    expect(readServerFile('mist/context.ts')).toContain('BOUNDED_USER_ROLES_INCLUDE');
    expect(readServerFile('auth/selfRegistration.ts')).toContain("orderBy: { id: 'asc' }, take: 2");
  });
});
