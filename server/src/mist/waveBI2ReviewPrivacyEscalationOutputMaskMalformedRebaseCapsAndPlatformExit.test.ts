import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import {
  applyMistCommand,
  createMistState,
  type MistContext,
  type MistState,
} from '../shared/mistWorkspace';
import { applyFulfillmentCommand } from '../shared/mistFulfillment';
import { applyClaimInventoryCommand, createClaimReturnReceipt } from '../shared/mistClaimInventory';
import { applyOrderFundingCommand } from '../shared/mistOrderFunding';
import { applyInternalFabricCommand, confirmMaterialDelivery } from '../shared/mistInternalFabric';
import { applyInternalDeliveryCommand } from '../shared/mistInternalDelivery';
import { applyClaimCoordinationCommand } from '../shared/mistClaimCoordination';
import { applyDocumentGeneration } from '../shared/mistDocumentGeneration';
import { applySealCommand, applySealedCommand } from '../shared/mistSeals';
import { applyQcDispositionCommand } from '../shared/mistQcDisposition';
import { applyCrmCommand } from '../shared/mistCrm';
import { applyRfqCommand } from '../shared/mistSourcing';
import { applyLcCommand } from '../shared/mistLetterOfCredit';
import { maskCommandOutputText, projectReviewTask, projectState } from './access';
import { erpReadKeys } from './repository';
import { createPlatformRouter } from '../platform/route';
import { createAuthService } from '../auth/service';
import type { TokenPayload } from '../auth/tokenService';

const NOW = '2026-12-29T09:00:00.000Z';
const COMPANY_A = '99999999-9999-4999-8999-999999999994';

function makeState(seed: 'empty' | 'demo' = 'demo'): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `bi2-${++seq}`, actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };
  return createMistState(ctx, seed);
}

function makeCtx(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 0;
  return {
    id: () => `ctx-${++seq}`,
    actorId: 'u-1',
    actorName: '测试员',
    now: NOW,
    can: () => true,
    members: [{ id: 'u-1', name: '测试员', active: true, groups: ['garment', 'fabric'] } as any],
    ...overrides,
  };
}

function makeActor(id: string, permissions: string[], overrides: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: id,
    email: `${id}@demo.local`,
    displayName: id,
    companyId: COMPANY_A,
    roles: ['member'],
    departmentIds: [],
    permissions: permissions as any,
    ...overrides,
  } as TokenPayload;
}

describe('Wave BI2: review privacy, approval escalation UUID resolution, shared mail output mask, malformed payloads, rebate rebase keys, JSONB caps & platform exit tx', () => {
  it('BI2-01: projectReviewTask strips order sale ref without orders:read/scope and masks supplier names & payment procurement price prose', () => {
    const state = makeState('demo');
    const order = state.orders[0];
    const purchase = state.fulfillment.purchases[0];
    purchase.orderId = order.id;
    purchase.supplier = '极密针织工厂';
    const rawPayReq = {
      id: 'pay-bi2-1',
      code: 'PR-2026-088',
      supplier: '极密针织工厂',
      supplierId: purchase.supplierId,
      amount: 12000,
      currency: 'CNY',
      state: 'pending',
      payee: { accountName: '极密针织工厂', bankName: '测试银行', accountNo: '6222021001999888777', swift: 'ICBKCNBJ' },
    } as any;
    state.payables.requests.push(rawPayReq);

    const noOrderNoSupActor = makeActor('u-rev', ['procurement:approve']);
    const procTask = projectReviewTask(
      state,
      {
        id: `procurement:${purchase.id}`,
        kind: 'procurement',
        entityId: purchase.id,
        title: `${purchase.code} · 极密针织工厂`,
        requesterId: 'u-other',
        reviewerIds: ['u-rev'],
        status: 'pending',
        submittedAt: NOW,
        requiredPermission: 'procurement:approve',
        fileIds: [],
        target: { view: 'procurement', id: purchase.id },
        details: [
          { label: '供应商', value: '极密针织工厂' },
          { label: '当前订单售价参考', value: '100 件 × 45 = 4,500.00 USD' },
          { label: '备注', value: '由极密针织工厂交货' },
        ],
        decision: { actor: '主管', at: NOW, note: '极密针织工厂需降价' },
      },
      noOrderNoSupActor,
    );
    expect(procTask.details.some(d => d.label === '当前订单售价参考')).toBe(false);
    expect(procTask.title).not.toContain('极密针织工厂');
    expect(procTask.details.find(d => d.label === '供应商')?.value).toBe('已隐藏');
    expect(procTask.details.find(d => d.label === '备注')?.value).not.toContain('极密针织工厂');
    expect(procTask.decision?.note).not.toContain('极密针织工厂');

    // Out-of-scope order also strips sale reference even with orders:read
    const scopedActor = makeActor('u-scoped', ['orders:read', 'suppliers:read', 'procurement:approve', 'procurement:write']);
    const scopedTask = projectReviewTask(
      state,
      {
        id: `procurement:${purchase.id}`,
        kind: 'procurement',
        entityId: purchase.id,
        title: `${purchase.code} · 极密针织工厂`,
        requesterId: 'u-other',
        reviewerIds: ['u-scoped'],
        status: 'pending',
        submittedAt: NOW,
        requiredPermission: 'procurement:approve',
        fileIds: [],
        target: { view: 'procurement', id: purchase.id },
        details: [{ label: '当前订单售价参考', value: '100 件 × 45 = 4,500.00 USD' }],
      },
      scopedActor,
      { mode: 'restricted', ownerIds: ['someone-else'], customerIds: [], departmentIds: [] } as any,
    );
    expect(scopedTask.details.some(d => d.label === '当前订单售价参考')).toBe(false);

    // Payment review masks supplier name when !suppliers:read and explicit procurement price when !canReadProcurementPrice
    const payActor = makeActor('u-pay', ['vouchers:approve']);
    const payTask = projectReviewTask(
      state,
      {
        id: 'payment:pay-bi2-1',
        kind: 'payment',
        entityId: 'pay-bi2-1',
        title: 'PR-2026-088 · 极密针织工厂 · 12,000.00 CNY',
        requesterId: 'u-other',
        reviewerIds: ['u-pay'],
        status: 'pending',
        submittedAt: NOW,
        requiredPermission: 'vouchers:approve',
        fileIds: [],
        target: { view: 'payment-vouchers', id: 'pay-bi2-1' },
        details: [
          { label: '供应商', value: '极密针织工厂' },
          { label: '付款说明', value: '采购单价 88.50 CNY 结算，极密针织工厂确认' },
        ],
        decision: { actor: '财务', at: NOW, note: '采购单价 88.50 CNY 核对无误，付极密针织工厂' },
      },
      payActor,
    );
    expect(payTask.title).not.toContain('极密针织工厂');
    expect(payTask.details.find(d => d.label === '供应商')?.value).toBe('已隐藏');
    expect(payTask.details.find(d => d.label === '付款说明')?.value).not.toContain('88.50');
    expect(payTask.details.find(d => d.label === '付款说明')?.value).not.toContain('极密针织工厂');
    expect(payTask.decision?.note).not.toContain('88.50');
    expect(payTask.decision?.note).not.toContain('极密针织工厂');
  });

  it('BI2-02: approval escalation events with bare UUID entityId resolve target kind/payee/supplier for masking', () => {
    const state = makeState('demo');
    const purchase = state.fulfillment.purchases[0];
    purchase.supplier = '机密印染厂';
    state.payables.requests.push({
      id: 'bare-pay-uuid',
      code: 'PR-2026-999',
      supplier: '机密印染厂',
      supplierId: purchase.supplierId,
      amount: 50000,
      currency: 'CNY',
      state: 'pending',
      payee: { accountName: '机密印染厂', bankName: '测试银行', accountNo: '6222021001888777666', swift: 'BOCHCNBJ' },
    } as any);
    state.events.unshift(
      { id: 'ev-bare-pay', entityType: 'approval', entityId: 'bare-pay-uuid', actor: '主管', at: NOW, text: '付款提级：机密印染厂 账号 6222021001888777666 SWIFT BOCHCNBJ', fileIds: [] },
      { id: 'ev-bare-po', entityType: 'approval', entityId: purchase.id, actor: '主管', at: NOW, text: '采购提级：机密印染厂 100 × 65.50 = 6,550.00 CNY', fileIds: [] },
    );

    const humanLimited = makeActor('u-low', ['orders:read', 'procurement:read', 'vouchers:read']);
    const projectedHuman = projectState(state, humanLimited, () => makeState('empty'), 'owner-1');
    const poEv = projectedHuman.state.events.find(e => e.id === 'ev-bare-po');
    expect(poEv).toBeTruthy();
    expect(poEv!.text).not.toContain('机密印染厂');
    expect(poEv!.text).not.toContain('65.50');

    const agentActor = makeActor('u-agent', ['orders:read', 'procurement:read', 'vouchers:read', 'invoices:read'], { actorKind: 'agent' } as any);
    const projectedAgent = projectState(state, agentActor, () => makeState('empty'), 'owner-1');
    const payEv = projectedAgent.state.events.find(e => e.id === 'ev-bare-pay');
    expect(payEv).toBeTruthy();
    expect(payEv!.text).not.toContain('机密印染厂');
    expect(payEv!.text).not.toContain('6222021001888777666');
    expect(payEv!.text).not.toContain('BOCHCNBJ');
  });

  it('BI2-03: maskCommandOutputText masks shared-mail sensitive prose on undefined commandType and agent.proposal.create', () => {
    const restricted = makeActor('u-mail', ['emails:read']);
    const prose = '邮件摘要：计税金额 100000 CNY，应退税额 13000 CNY，报价成本 42.50 USD，毛利率 28%';
    const maskedUndef = maskCommandOutputText(restricted, undefined, prose);
    const maskedProposal = maskCommandOutputText(restricted, 'agent.proposal.create', prose);
    for (const out of [maskedUndef, maskedProposal]) {
      expect(out).not.toContain('100000');
      expect(out).not.toContain('13000');
      expect(out).not.toContain('42.50');
      expect(out).not.toContain('28%');
    }
  });

  it('BI2-04: malformed fulfillment.qc.report sizeChecks and fulfillment.samples.move shipping fields return VALIDATION instead of TypeError', () => {
    const state = makeState('demo');
    const ctx = makeCtx();
    const sample = state.fulfillment.samples[0];
    sample.available = 10;
    sample.positions = [{ location: 'A1', quantity: 10, available: 10 } as any];

    expect(() => applyFulfillmentCommand(state, {
      type: 'fulfillment.samples.move',
      payload: { id: sample.id, kind: 'send', quantity: 1, person: '测试收件人', trackingNo: 12345 as any },
    }, ctx)).toThrow(/运单号|有效|字符串|填写/);

    expect(() => applyFulfillmentCommand(state, {
      type: 'fulfillment.samples.move',
      payload: { id: sample.id, kind: 'send', quantity: 1, person: '测试收件人', carrier: {} as any },
    }, ctx)).toThrow(/快递公司|有效|字符串|填写/);

    // Fabric production QC task with non-array sizeChecks should fail with VALIDATION, not TypeError
    const order = state.orders.find(o => o.type === 'fabric') || state.orders[0];
    const line = state.orderLines.find(l => l.orderId === order.id)!;
    const prod = state.productions.find(p => p.orderId === order.id && p.lineId === line.id) || state.productions[0];
    const qcTask = {
      id: 'qc-bi2-malformed',
      code: 'QC-BI2-1',
      kind: 'production' as const,
      domain: 'fabric' as const,
      source: { kind: 'orderLine' as const, orderId: prod.orderId, lineId: prod.lineId, productionId: prod.id },
      factory: '测试工厂',
      location: '现场',
      contact: '',
      due: '2026-12-30',
      state: 'in_progress' as const,
      assigneeId: 'u-1',
      assignee: '测试员',
      reportIds: [],
      createdAt: NOW,
    };
    state.fulfillment.qcTasks.push(qcTask as any);
    expect(() => applyFulfillmentCommand(state, {
      type: 'fulfillment.qc.report',
      payload: {
        id: qcTask.id,
        domain: 'fabric',
        result: 'pass',
        report: 'FINAL',
        opinion: '通过',
        measurements: [],
        sizeChecks: 'not-an-array' as any,
        fileIds: [],
        reviewedAt: NOW,
      },
    }, ctx)).toThrow(/尺码检查明细格式无效/);
  });

  it('BI2-05: erpReadKeys for rebate.claim.reverseReceipt matches p.entryId and locks targeted receipt + bankAccount without whole-table locks', () => {
    const state = makeState('empty');
    state.bankAccounts = [
      { id: 'ba-1', code: 'BA-1', name: '账户1', currency: 'CNY', balance: 1000 } as any,
      { id: 'ba-2', code: 'BA-2', name: '账户2', currency: 'CNY', balance: 2000 } as any,
    ];
    state.receipts = [
      { id: 'rec-1', code: 'R-1', accountId: 'ba-1', currency: 'CNY', amount: 1000, remaining: 0, date: '2026-12-10', payer: '国库' } as any,
      { id: 'rec-2', code: 'R-2', accountId: 'ba-2', currency: 'CNY', amount: 2000, remaining: 0, date: '2026-12-11', payer: '国库' } as any,
    ];
    state.exportRebate = {
      rates: [],
      claims: [{
        id: 'clm-1',
        code: 'RB-1',
        customsId: 'cus-1',
        receipts: [
          { id: 'ent-1', receiptId: 'rec-1', amount: 1000 },
          { id: 'ent-2', receiptId: 'rec-2', amount: 2000 },
        ],
      } as any],
    } as any;

    const keys = erpReadKeys(state, {
      type: 'rebate.claim.reverseReceipt',
      payload: { id: 'clm-1', entryId: 'ent-1', reason: '冲回' },
    } as any);
    const keyStrings = keys.map(k => k.join('/'));
    expect(keyStrings).toContain('k:periodCloses');
    expect(keyStrings).toContain('k:receipts/i:rec-1');
    expect(keyStrings).toContain('k:bankAccounts/i:ba-1');
    expect(keyStrings).not.toContain('k:bankAccounts');
    expect(keyStrings).not.toContain('k:receipts');
    expect(keyStrings).not.toContain('k:receipts/i:rec-2');
    expect(keyStrings).not.toContain('k:bankAccounts/i:ba-2');
  });

  it('BI2-06: create/append-only JSONB caps enforce LIMIT_EXCEEDED while leaving release/close/cancel/disable paths unblocked', () => {
    const ctx = makeCtx();

    // 1. Order funding: 50k cap on create + 500 history cap on update, while funding.release stays unblocked
    const sFund = makeState('demo');
    sFund.receipts = [{ id: 'rec-f1', code: 'R-F1', accountId: sFund.bankAccounts?.[0]?.id || 'ba-1', currency: 'USD', amount: 5000, remaining: 5000, date: '2026-12-10', payer: sFund.customers[0].name } as any];
    sFund.orderFunding = { assignments: Array.from({ length: 50000 }, (_, i) => ({ id: `a-${i}`, receiptId: 'other', customerId: 'other', orderId: null, amount: 1, currency: 'USD', note: 'n', state: 'released', createdAt: NOW, updatedAt: NOW, actor: 'a', history: [] })) } as any;
    expect(() => applyOrderFundingCommand(sFund, {
      type: 'funding.assign',
      payload: { receiptId: 'rec-f1', customerId: sFund.customers[0].id, amount: 100, note: '新归属' },
    }, ctx)).toThrow(/上限/);

    const activeAssign = { id: 'a-live', receiptId: 'rec-f1', customerId: sFund.customers[0].id, orderId: null, amount: 100, currency: 'USD', note: 'n', state: 'active' as const, createdAt: NOW, updatedAt: NOW, actor: 'a', history: Array.from({ length: 500 }, () => ({ at: NOW, actor: 'a', orderId: null, amount: 100, note: 'n', state: 'active' as const })) };
    sFund.orderFunding = { assignments: [activeAssign] } as any;
    expect(() => applyOrderFundingCommand(sFund, {
      type: 'funding.assign',
      payload: { id: 'a-live', receiptId: 'rec-f1', customerId: sFund.customers[0].id, amount: 200, note: '调增' },
    }, ctx)).toThrow(/上限/);
    // Release MUST remain unblocked even at 500 history
    const rel = applyOrderFundingCommand(sFund, {
      type: 'funding.release',
      payload: { id: 'a-live', note: '正常释放' },
    }, ctx);
    expect(rel.id).toBe('a-live');

    // 2. Seals: 200 seal cap on create, while seal.disable stays unblocked
    const sSeal = makeState('empty');
    sSeal.files.push({ id: 'f-png', name: 'seal.png', mimeType: 'image/png', size: 1024, uploadedAt: NOW, uploadedBy: '测试员' } as any);
    sSeal.seals = Array.from({ length: 200 }, (_, i) => ({
      id: `seal-${i}`, name: `章${i}`, kind: 'company' as const, fileId: `file-${i}`, userIds: ['u-1'], status: 'active' as const, createdAt: NOW, createdBy: '测试员', updatedAt: NOW,
    }));
    expect(() => applySealCommand(sSeal, {
      type: 'seal.save',
      payload: { name: '新章', kind: 'company', fileId: 'f-png', userIds: ['u-1'] },
    }, ctx)).toThrow(/上限/);
    const dis = applySealCommand(sSeal, {
      type: 'seal.disable',
      payload: { id: 'seal-0', reason: '停用旧章' },
    }, ctx);
    expect(dis.id).toBe('seal-0');

    // 3. CRM opportunity history cap (500): blocks non-terminal stage & reopen, leaves closing to 'lost' unblocked
    const sCrm = makeState('demo');
    const opp = {
      id: 'opp-cap',
      customerId: sCrm.customers[0].id,
      title: '商机上限测试',
      stage: 'intent' as const,
      quotationIds: [],
      orderIds: [],
      history: Array.from({ length: 500 }, () => ({ at: NOW, actor: 'a', from: 'intent' as const, to: 'sampling' as const, note: '' })),
      createdAt: NOW,
      updatedAt: NOW,
    };
    sCrm.crm.opportunities.push(opp as any);
    expect(() => applyCrmCommand(sCrm, {
      type: 'crm.opportunity.stage',
      payload: { id: 'opp-cap', stage: 'sampling', note: '推进' },
    }, ctx)).toThrow(/上限/);
    const closed = applyCrmCommand(sCrm, {
      type: 'crm.opportunity.stage',
      payload: { id: 'opp-cap', stage: 'lost', note: '客户取消' },
    }, ctx);
    expect(closed.id).toBe('opp-cap');
    expect(() => applyCrmCommand(sCrm, {
      type: 'crm.opportunity.reopen',
      payload: { id: 'opp-cap', stage: 'intent', note: '尝试重开' },
    }, ctx)).toThrow(/上限/);

    // 4. Shipment documentDispatches cap (500)
    const sShip = makeState('demo');
    const sh = sShip.fulfillment.shipments[0];
    sh.state = 'ready';
    sh.documentDispatches = Array.from({ length: 500 }, (_, i) => ({ id: `d-${i}`, at: NOW, actor: 'a', documentIds: [] }));
    sShip.fulfillment.documents.push(
      { id: 'doc-pl', shipmentId: sh.id, orderId: '', type: 'PL', number: 'PL-1', version: 1, title: 'PL', dueDate: '', content: 'c', fileIds: ['f1'], status: 'issued', createdAt: NOW, actor: 'a' } as any,
      ...Array.from(new Set(sh.lines.map(l => l.orderId))).map(oid => ({ id: `doc-ci-${oid}`, shipmentId: sh.id, orderId: oid, type: 'CI', number: `CI-${oid}`, version: 1, title: 'CI', dueDate: '2027-01-10', content: 'c', fileIds: ['f1'], status: 'issued', createdAt: NOW, actor: 'a' } as any)),
    );
    expect(() => applyFulfillmentCommand(sShip, {
      type: 'fulfillment.shipments.sent',
      payload: { id: sh.id, at: NOW },
    }, ctx)).toThrow(/上限/);

    // 5. Claim coordination caps (notices 200 / verifications 200 / recoveries 100 / settlements 200)
    const sClaim = makeState('demo');
    const claim = {
      id: 'cl-cap',
      code: 'CL-2026-099',
      orderId: sClaim.orders[0].id,
      customerId: sClaim.orders[0].customerId,
      state: 'Open',
      fileIds: [],
      coordination: {
        notices: Array.from({ length: 200 }, (_, i) => ({ id: `n-${i}` })),
        verifications: Array.from({ length: 200 }, (_, i) => ({ id: `v-${i}` })),
        recoveries: Array.from({ length: 100 }, (_, i) => ({ id: `r-${i}`, supplierId: `other-${i}`, state: 'Settled' })),
      },
    } as any;
    expect(() => applyClaimCoordinationCommand(sClaim, [claim], {
      type: 'platform.claim.notify',
      payload: { id: claim.id, supplierId: sClaim.market.suppliers[0].id, factoryChannel: '邮件', note: '' },
    }, ctx)).toThrow(/上限/);
    expect(() => applyClaimCoordinationCommand(sClaim, [claim], {
      type: 'platform.claim.verify',
      payload: { id: claim.id, result: 'confirmed', scope: '批次1', affectedQuantity: 1, unit: '件', goodsLocation: 'customer', fileIds: [] },
    }, ctx)).toThrow(/上限/);
    expect(() => applyClaimCoordinationCommand(sClaim, [claim], {
      type: 'platform.claim.recovery.open',
      payload: { claimId: claim.id, supplierId: sClaim.market.suppliers[0].id, currency: 'USD', requested: 100, basis: '质量问题' },
    }, ctx)).toThrow(/上限/);

    // 6. LC presentation history cap (200) blocks discrepancy action / non-terminal update, keeps terminal 'honoured' unblocked
    const sLc = makeState('demo');
    const lc = {
      id: 'lc-cap',
      lcNo: 'LC-2026-009',
      customerId: sLc.customers[0].id,
      orderIds: [sLc.orders[0].id],
      currency: 'USD',
      amount: 10000,
      expiryDate: '2027-01-31',
      cancelled: false,
      presentations: [{
        id: 'pres-1',
        no: 1,
        amount: 1000,
        presentedAt: '2026-12-20',
        result: 'discrepant',
        resultAt: '2026-12-22',
        history: Array.from({ length: 200 }, () => ({ at: NOW, actor: 'a', result: 'discrepant', date: '2026-12-22', note: '' })),
      }],
    };
    (sLc as any).letterOfCredits = [lc];
    expect(() => applyLcCommand(sLc, {
      type: 'lc.discrepancy.action',
      payload: { id: 'lc-cap', presentationId: 'pres-1', kind: 'waiverRequested', date: '2026-12-23', note: '继续申请' },
    }, ctx)).toThrow(/上限/);
    const honoured = applyLcCommand(sLc, {
      type: 'lc.presentation.result',
      payload: { id: 'lc-cap', presentationId: 'pres-1', result: 'honoured', date: '2026-12-24', honouredAmount: 1000, note: '银行最终承付' },
    }, ctx);
    expect(honoured.id).toBe('lc-cap');

    // Keep unused imports exercised cleanly via type/reference checks
    expect(typeof applyClaimInventoryCommand).toBe('function');
    expect(typeof createClaimReturnReceipt).toBe('function');
    expect(typeof applyInternalFabricCommand).toBe('function');
    expect(typeof confirmMaterialDelivery).toBe('function');
    expect(typeof applyInternalDeliveryCommand).toBe('function');
    expect(typeof applyDocumentGeneration).toBe('function');
    expect(typeof applySealedCommand).toBe('function');
    expect(typeof applyQcDispositionCommand).toBe('function');
    expect(typeof applyRfqCommand).toBe('function');
    expect(typeof applyMistCommand).toBe('function');
  });

  it('BI2-07: POST /api/platform/management-session/exit enforces atomic $transaction + lockAndVerifyPlatformAdminInTx', async () => {
    const auth = createAuthService();
    const adminId = 'platform-admin-bi2';
    const token = auth.signToken({
      userId: adminId,
      roles: [],
      departmentIds: [],
      permissions: ['*'],
      platformCompany: { companyId: COMPANY_A, companyName: '演示公司', startedAt: NOW },
    } as any);

    const makeAdminRow = (active: boolean) => ({
      id: adminId,
      email: 'admin@demo.local',
      displayName: '平台管理员',
      status: active ? 'active' : 'disabled',
      platformRole: 'platform_admin',
      deletedAt: null,
      metadata: {},
      companyMembers: [],
      roles: [],
      departmentMembers: [],
    });

    let inTx = false;
    let txActive = false;
    let txThrowAudit = false;
    const txCalls: string[] = [];
    const prisma: any = {
      $executeRaw: vi.fn(async () => {
        if (inTx) txCalls.push('lockAdmin');
        return 0;
      }),
      userAccount: {
        findUnique: vi.fn(async () => makeAdminRow(inTx ? txActive : true)),
        findFirst: vi.fn(async () => makeAdminRow(inTx ? txActive : true)),
      },
      authSessionRevocation: {
        findFirst: vi.fn(async () => null),
        createMany: vi.fn(async () => { txCalls.push('revoke'); return { count: 1 }; }),
      },
      auditLog: {
        create: vi.fn(async () => {
          txCalls.push('audit');
          if (txThrowAudit) throw new Error('audit db down');
          return { id: 'aud-1' };
        }),
      },
      $transaction: vi.fn(async (fn: (tx: any) => Promise<any>) => {
        txCalls.push('tx');
        inTx = true;
        try {
          return await fn(prisma);
        } finally {
          inTx = false;
        }
      }),
    };

    const app = express();
    app.use(express.json());
    app.use('/api/platform', createPlatformRouter({
      prisma,
      publicUrl: 'https://example.invalid',
      email: { isReal: true, send: vi.fn(async () => undefined) } as any,
    }));

    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (server.address() as { port: number }).port;
    const callExit = () => fetch(`http://127.0.0.1:${port}/api/platform/management-session/exit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    }).then(async r => ({ status: r.status, body: await r.json() }));

    try {
      // Case 1: admin deactivated inside tx -> 403 PLATFORM_ADMIN_INACTIVE, no token issued, no audit/revoke
      txActive = false;
      txThrowAudit = false;
      txCalls.length = 0;
      const rInactive = await callExit();
      expect(rInactive.status).toBe(403);
      expect(rInactive.body.error).toBe('PLATFORM_ADMIN_INACTIVE');
      expect(rInactive.body.token).toBeUndefined();
      expect(txCalls).toEqual(['tx', 'lockAdmin']);

      // Case 2: audit write fails inside tx -> 503 AUDIT_UNAVAILABLE, no revoke, no token issued
      txActive = true;
      txThrowAudit = true;
      txCalls.length = 0;
      const rAuditErr = await callExit();
      expect(rAuditErr.status).toBe(503);
      expect(rAuditErr.body.error).toBe('AUDIT_UNAVAILABLE');
      expect(rAuditErr.body.token).toBeUndefined();
      expect(txCalls).toEqual(['tx', 'lockAdmin', 'audit']);

      // Case 3: healthy tx -> commits lockAdmin + audit + revoke in single tx, returns exit token
      txActive = true;
      txThrowAudit = false;
      txCalls.length = 0;
      const rOk = await callExit();
      expect(rOk.status).toBe(200);
      expect(rOk.body.ok).toBe(true);
      expect(typeof rOk.body.token).toBe('string');
      expect(txCalls).toEqual(['tx', 'lockAdmin', 'audit', 'revoke']);

      // Case 4 (BI-B6): session already revoked inside tx -> 401 SESSION_REVOKED, no duplicate audit/token
      txActive = true;
      txThrowAudit = false;
      txCalls.length = 0;
      prisma.authSessionRevocation.findUnique = vi.fn(async () => ({ expiresAt: new Date(Date.now() + 60_000) }));
      const rRevoked = await callExit();
      expect(rRevoked.status).toBe(401);
      expect(rRevoked.body.error).toBe('SESSION_REVOKED');
      expect(rRevoked.body.token).toBeUndefined();
      expect(txCalls).toEqual(['tx', 'lockAdmin']);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('BI-B1..B5 red-team: single-pass boundary supplier replacement, qcConcession factory masking, no state mutation on invalid sample move, and terminal settlement cap exemption', () => {
    const state = makeState('demo');
    const purchase = state.fulfillment.purchases[0];
    purchase.supplier = 'PR';
    const noSupActor = makeActor('u-nosup', ['procurement:approve']);
    // BI-B1: ASCII short supplier 'PR' must NOT mangle 'PR-2026-088' or 'CNY', nor double-mangle placeholder
    const payTask = projectReviewTask(
      state,
      {
        id: 'payment:short-sup',
        kind: 'payment',
        entityId: 'short-sup',
        title: 'PR-2026-088 · PR · 1,000.00 CNY',
        requesterId: 'u-other',
        reviewerIds: ['u-nosup'],
        status: 'pending',
        submittedAt: NOW,
        requiredPermission: 'vouchers:approve',
        fileIds: [],
        target: { view: 'payment-vouchers', id: 'short-sup' },
        details: [{ label: '供应商', value: 'PR' }, { label: '说明', value: '由 PR 供货，单号 PR-2026-088，CNY 结算' }],
      },
      noSupActor,
    );
    expect(payTask.title).toBe('PR-2026-088 · 已隐藏 · 1,000.00 CNY');
    expect(payTask.details.find(d => d.label === '说明')?.value).toBe('由 已隐藏 供货，单号 PR-2026-088，CNY 结算');

    // BI-B3: qcConcession masks factory name without suppliers:read
    const qcTask = projectReviewTask(
      state,
      {
        id: 'qc-concession:disp-1',
        kind: 'qcConcession',
        entityId: 'disp-1',
        title: 'QC-1 让步接收 · 机密加工厂',
        requesterId: 'u-other',
        reviewerIds: ['u-nosup'],
        status: 'pending',
        submittedAt: NOW,
        requiredPermission: 'orders:write',
        fileIds: [],
        target: { view: 'qc-workbench', id: 'qc-1' },
        details: [{ label: '工厂', value: '机密加工厂' }, { label: '说明', value: '机密加工厂返修，采购单价 99.00 CNY' }],
      },
      noSupActor,
    );
    expect(qcTask.title).not.toContain('机密加工厂');
    expect(qcTask.details.find(d => d.label === '工厂')?.value).toBe('已隐藏');
    expect(qcTask.details.find(d => d.label === '说明')?.value).not.toContain('机密加工厂');
    expect(qcTask.details.find(d => d.label === '说明')?.value).not.toContain('99.00');

    // BI-B4: invalid shipping field on samples.move MUST NOT mutate sample.available
    const sMove = makeState('demo');
    const sample = sMove.fulfillment.samples[0];
    sample.available = 10;
    sample.positions = [{ location: 'A1', quantity: 10, available: 10 } as any];
    expect(() => applyFulfillmentCommand(sMove, {
      type: 'fulfillment.samples.move',
      payload: { id: sample.id, kind: 'send', quantity: 2, person: '收件人', trackingNo: 999 as any },
    }, makeCtx())).toThrow();
    expect(sample.available).toBe(10);

    // BI-B5: claim recovery settlement at 200 entries blocks partial settlement, allows full-clearing terminal settlement
    const sRec = makeState('demo');
    const recClaim: any = {
      id: 'cl-settle',
      code: 'CL-SET-1',
      orderId: sRec.orders[0].id,
      customerId: sRec.orders[0].customerId,
      state: 'Open',
      fileIds: [],
      coordination: {
        notices: [],
        verifications: [],
        recoveries: [{
          id: 'rec-200',
          supplierId: sRec.market.suppliers[0].id,
          supplierName: sRec.market.suppliers[0].name,
          currency: 'USD',
          requested: 100,
          agreed: 100,
          method: 'credit',
          state: 'Agreed',
          createdAt: NOW,
          createdBy: '测试员',
          createdById: 'u-1',
          settlements: Array.from({ length: 200 }, (_, i) => ({
            id: `st-${i}`, kind: 'noncash', amount: 1, currency: 'USD', date: '2026-12-20', reference: `R-${i}`, at: NOW, by: 'a', byId: 'u-1', reversed: { at: NOW, by: 'a', byId: 'u-1', reason: '冲回' },
          })),
          events: [],
        }],
      },
    };
    expect(() => applyClaimCoordinationCommand(sRec, [recClaim], {
      type: 'platform.claim.recovery.settle',
      payload: { id: 'rec-200', amount: 50, date: '2026-12-28', reference: 'PARTIAL' },
    }, makeCtx())).toThrow(/上限/);
    const settled = applyClaimCoordinationCommand(sRec, [recClaim], {
      type: 'platform.claim.recovery.settle',
      payload: { id: 'rec-200', amount: 100, date: '2026-12-28', reference: 'FINAL-CLEAR' },
    }, makeCtx());
    expect(settled.id).toBe('rec-200');
    expect(recClaim.coordination.recoveries[0].state).toBe('Settled');
  });
});
