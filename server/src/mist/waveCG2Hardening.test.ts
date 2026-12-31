import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { createMoqValidationService } from '../moq/moqValidationService';
import { assertCurrentMoqApproval } from '../moq/moqApprovalBasis';
import { assertOriginalQuantityDecision, assertPlannedMoqRequestFact, currentOrderMoqReasons } from '../orderChanges/quantityPlanMoqGate';
import { assertNativeGarmentRound } from '../development/garmentNativeSourceEvidence';
import { readSampleOriginContexts } from '../samples/sampleOriginService';
import { SYSTEM_AUDIT_ACTOR } from '../audit/routeAudit';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyEmailCommand } from '../shared/mistEmail';
import { applyLcCommand } from '../shared/mistLetterOfCredit';
import { applyStockOperation } from '../shared/mistStockOperations';
import { applyPayablesCommand } from '../shared/mistPayables';
import { maskSensitiveCommandInput, projectState } from './access';
import { runMistAssistant } from './assistant';
import { assertSafeAuthEmailAddress, assertSafeAuthEmailFrom, buildAccountAccessEmail, sanitizeAuthEmailSubject } from '../auth/email';
import type { TokenPayload } from '../auth/tokenHelpers';

function makeCtx(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 1;
  return {
    id: () => `cg2-${seq++}`,
    now: '2026-05-15T10:00:00.000Z',
    actorId: 'u-actor',
    actorName: '测试经办',
    can: () => true,
    ...overrides,
  };
}

function makeEmptyState(): MistState {
  return createMistState(makeCtx(), 'empty');
}

function makeActor(scopes: string[], overrides: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: 'u-test',
    username: 'tester',
    displayName: '测试账号',
    roles: ['staff'],
    permissions: scopes,
    companyId: 'co-cg2',
    ...overrides,
  } as TokenPayload;
}

describe('Wave CG2 后端 0-DDL 深度加固回归 (CG2-01..CG2-10)', () => {
  it('CG2-01: MOQ validatePatch / assertCurrentMoqApproval / resolveStrictMoqCompanyId 对 null 或空白 ALS fail-closed', async () => {
    const dummyDb: any = {
      order: { findFirst: vi.fn(), findUnique: vi.fn() },
      quotation: { findUnique: vi.fn() },
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u1', status: 'active', deletedAt: null, roles: [] }),
        findFirst: vi.fn().mockResolvedValue({ id: 'u1', status: 'active', deletedAt: null, roles: [] }),
      },
    };
    const svc = createMoqValidationService({
      prisma: dummyDb,
      configService: { getActiveConfig: vi.fn() } as any,
      resolutionService: { resolveLine: vi.fn() } as any,
    });

    await expect(
      runWithCompanyContext(null, () => svc.validatePatch({ orderId: 'o1', beforeQty: 100, afterQty: 50, actorId: 'u1' })),
    ).rejects.toMatchObject({ code: 'SCOPE_DENIED' });

    await expect(
      runWithCompanyContext('   ', () => svc.validatePatch({ orderId: 'o1', beforeQty: 100, afterQty: 50, actorId: 'u1' })),
    ).rejects.toMatchObject({ code: 'SCOPE_DENIED' });

    await expect(
      runWithCompanyContext('co-a', () => svc.validatePatch({ orderId: 'o1', beforeQty: 100, afterQty: 50, actorId: 'u1', companyId: null })),
    ).rejects.toMatchObject({ code: 'SCOPE_DENIED' });

    // A-2: rawCtx === undefined 时显式 input.companyId === null 同样 fail-closed
    await expect(
      svc.validatePatch({ orderId: 'o1', beforeQty: 100, afterQty: 50, actorId: 'u1', companyId: null }),
    ).rejects.toMatchObject({ code: 'SCOPE_DENIED' });

    const { hashMoqBasis } = await import('../moq/moqApprovalBasis');
    const basis = { family: 'garment', lines: [] };
    const basisHash = hashMoqBasis(basis);
    const approval = {
      id: 'ap-1',
      targetType: 'Order',
      targetId: 'o1',
      actionType: 'order:moq-exemption',
      requesterId: 'u1',
      payload: { moqBasisVersion: 1, moqBasis: basis, moqBasisHash: basisHash, contentFingerprint: basisHash },
    };
    dummyDb.order.findUnique.mockResolvedValue({ id: 'o1', deletedAt: null, lines: [] });
    await expect(
      runWithCompanyContext(null, () => assertCurrentMoqApproval(dummyDb, approval)),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    dummyDb.order.findUnique.mockResolvedValue({
      id: 'o1',
      deletedAt: null,
      moqSnapshot: { fabricDefaultMoq: 100, garmentDefaultMoq: 200, capsuleMoq: 50 },
      lines: [],
    });
    const reasons = await runWithCompanyContext(null, () => currentOrderMoqReasons(dummyDb, 'o1'));
    expect(reasons.length).toBeGreaterThan(0);
  });

  it('CG2-02: assistant runMistAssistant 无 relations:read 或 suppliers:read 时脱敏往来方且阻止搜索预言机命中', async () => {
    const state = makeEmptyState();
    state.memberIds = ['u-test'];
    state.customers = [{ id: 'c1', code: 'C001', name: '机密客户海燕', country: 'US', currency: 'USD', creditLimit: 0, status: 'active' } as any];
    state.orders = [{ id: 'o1', code: 'SO-CG2-1', type: 'garment', customerId: 'c1', customer: '机密客户海燕', owner: '张三', state: '生产中', currency: 'USD', amount: 1000, due: '2026-06-01', progress: 10, qty: 100 } as any];
    state.invoices = [{ id: 'inv1', code: 'CI-CG2-1', orderId: 'o1', order: 'SO-CG2-1', customer: '机密客户海燕', due: '2026-06-15', amount: 1000, open: 1000, currency: 'USD' } as any];
    state.market.quotations = [{ id: 'q1', code: 'QT-CG2-1', customerId: 'c1', status: 'Sent', currency: 'USD', total: 1000, validUntil: '2026-06-01', revision: 1, lines: [] } as any];
    state.fulfillment.shipments = [{ id: 'sh1', code: 'SH-CG2-1', customerId: 'c1', customer: '机密客户海燕', mode: 'sea', portOfLoading: 'SHA', portOfDischarge: 'LAX', plannedDate: '2026-06-01', state: 'preparing', lines: [{ orderId: 'o1', lineId: 'l1', quantity: 10 }] } as any];
    state.fulfillment.shippingPlans = [{ id: 'sp1', code: 'SP-CG2-1', customerId: 'c1', customer: '机密客户海燕', consignee: '机密收货方海鸥', domain: 'garment', targetDate: '2026-06-01', mode: 'sea', portOfDischarge: 'LAX', state: 'planned', lines: [{ orderId: 'o1', lineId: 'l1', quantity: 10 }] } as any];
    state.receipts = [{ id: 'rc1', code: 'REC-CG2-1', date: '2026-05-10', payer: '机密付款方海豚', currency: 'USD', amount: 500, remaining: 500, state: 'unmatched', ref: 'REF-1' } as any];

    const workspace = { id: 'ws-cg2', name: '测试公司', ownerId: 'u-test', revision: 1, state } as any;
    const makeDeps = () => {
      const complete = vi.fn(async () => 'ok');
      return { complete, deps: { providers: () => [{ id: 'p1', name: 'test', model: 'test-model', baseUrl: 'https://example.invalid', apiKey: 'k' } as any], complete } };
    };

    const noRelActor = makeActor(['ai:chat', 'orders:read', 'invoices:read', 'vouchers:read', 'quotations:read', 'shipments:read', 'suppliers:read']);
    const d1 = makeDeps();
    await runMistAssistant({
      workspace,
      actor: noRelActor,
      body: { message: '请查一下 SO-CG2-1 CI-CG2-1 QT-CG2-1 SH-CG2-1 SP-CG2-1 REC-CG2-1' },
    }, d1.deps);
    const sent1 = JSON.stringify(d1.complete.mock.calls[0][0].messages);
    expect(sent1).toContain('SO-CG2-1');
    expect(sent1).not.toContain('机密客户海燕');
    expect(sent1).not.toContain('机密收货方海鸥');
    expect(sent1).not.toContain('机密付款方海豚');

    // 搜索预言机：仅用隐藏客户名/收货方名提问不应命中任何业务单据
    const d2 = makeDeps();
    const probeCustomer = await runMistAssistant({ workspace, actor: noRelActor, body: { message: '机密客户海燕 情况如何' } }, d2.deps);
    expect(probeCustomer.sources.filter(s => ['orders:o1', 'invoices:inv1', 'quotations:q1', 'shipments:sh1', 'shippingPlans:sp1'].includes(s.id))).toEqual([]);

    const d3 = makeDeps();
    const probeConsignee = await runMistAssistant({ workspace, actor: noRelActor, body: { message: '机密收货方海鸥 情况如何' } }, d3.deps);
    expect(probeConsignee.sources.filter(s => s.id === 'shippingPlans:sp1')).toEqual([]);

    // 有 relations:read 但无 suppliers:read 时，receipts.payer 仍不可探测且脱敏
    const noSupActor = makeActor(['ai:chat', 'relations:read', 'invoices:read', 'vouchers:read']);
    const d4 = makeDeps();
    const probeReceipt = await runMistAssistant({ workspace, actor: noSupActor, body: { message: '机密付款方海豚 情况如何' } }, d4.deps);
    expect(probeReceipt.sources.filter(s => s.id === 'receipts:rc1')).toEqual([]);

    const d5 = makeDeps();
    await runMistAssistant({ workspace, actor: noSupActor, body: { message: '查一下 REC-CG2-1' } }, d5.deps);
    const sent5 = JSON.stringify(d5.complete.mock.calls[0][0].messages);
    expect(sent5).toContain('REC-CG2-1');
    expect(sent5).not.toContain('机密付款方海豚');
    // A-4: 无完整收款方读权时 r.ref 同样脱敏且不可搜索命中
    expect(sent5).not.toContain('REF-1');
    const d6 = makeDeps();
    const probeRef = await runMistAssistant({ workspace, actor: noSupActor, body: { message: 'REF-1 情况如何' } }, d6.deps);
    expect(probeRef.sources.filter(s => s.id === 'receipts:rc1')).toEqual([]);
  });

  it('CG2-03: maskSensitiveCommandInput 对扩展的供应商隐私命令与键集合脱敏，且 sample.move 仅 returnFactory 遮蔽 person', () => {
    const actor = makeActor(['orders:read', 'aftersales:read', 'products:read', 'procurement:read']);
    const maskedClaim = maskSensitiveCommandInput(actor, 'platform.claim.notify', {
      claimId: 'cl-1',
      supplierId: 'sup-1',
      factoryChannel: '密厂微信群',
      factoryResponse: '密厂答复',
      note: '通知内容',
    });
    expect(maskedClaim.supplierId).toBeUndefined();
    expect(maskedClaim.factoryChannel).toBeUndefined();
    expect(maskedClaim.factoryResponse).toBeUndefined();

    const maskedDev = maskSensitiveCommandInput(actor, 'development.create', {
      name: '新品',
      factory: '保密染厂',
      factoryId: 'sup-9',
      factories: ['sup-9'],
    });
    expect(maskedDev.factory).toBeUndefined();
    expect(maskedDev.factoryId).toBeUndefined();
    expect(maskedDev.factories).toBeUndefined();

    const maskedProc = maskSensitiveCommandInput(actor, 'fulfillment.procurement.save', {
      deliverToSupplierId: 'sup-2',
      deliverToSupplier: '保密成衣厂',
      vendor: '保密货代',
      payee: '保密收款方',
    });
    expect(maskedProc.deliverToSupplierId).toBeUndefined();
    expect(maskedProc.deliverToSupplier).toBeUndefined();
    expect(maskedProc.vendor).toBeUndefined();
    expect(maskedProc.payee).toBeUndefined();

    const maskedReturnFactory = maskSensitiveCommandInput(actor, 'sample.move', {
      kind: 'returnFactory',
      person: '保密厂长',
    });
    expect(maskedReturnFactory.person).toBeUndefined();

    // A-4: platform.claim.verify 与真实售后返修命令均脱敏
    const maskedVerify = maskSensitiveCommandInput(actor, 'platform.claim.verify', {
      claimId: 'cl-1',
      factoryResponse: '保密厂复核回复',
    });
    expect(maskedVerify.factoryResponse).toBeUndefined();
    const maskedRepair = maskSensitiveCommandInput(actor, 'fulfillment.claimInventory.repair.dispatch', {
      supplierId: 'sup-9',
      supplierName: '保密返修厂',
    });
    expect(maskedRepair.supplierId).toBeUndefined();
    expect(maskedRepair.supplierName).toBeUndefined();

    const keptCustomerLoan = maskSensitiveCommandInput(actor, 'sample.move', {
      kind: 'loan',
      person: '张业务',
    });
    expect(keptCustomerLoan.person).toBe('张业务');
  });

  it('CG2-04: 审计取证使用有界 orderBy+take 并阻断 SYSTEM_AUDIT_ACTOR 直接匹配绕过', async () => {
    const findMany = vi.fn().mockResolvedValue([
      {
        id: 'aud-sys',
        actorId: SYSTEM_AUDIT_ACTOR,
        action: 'request_quantity_plan_moq_exemption',
        detail: {
          source: 'service:order-change:quantity-moq',
          unknownActorClaim: 'other-user',
          approvalDecisionFact: {
            schemaVersion: 1,
            status: 'approved',
            actionType: 'order:change',
            targetType: 'OrderChangeRequest',
            targetId: 'o1',
            decisionActorId: SYSTEM_AUDIT_ACTOR,
            decidedAt: '2026-05-01T00:00:00.000Z',
            contentFingerprint: 'fp',
          },
          plannedQuantityMoqRequestFact: {
            schemaVersion: 1,
            creationActorId: SYSTEM_AUDIT_ACTOR,
            authority: { scope: 'order:change_request:apply' },
            changeRequestId: 'cr1',
            orderId: 'o1',
            requesterId: 'u1',
            lineQuantityPlanHash: 'h1',
            originalMoqBasisHash: 'h2',
            proposedMoqBasisHash: 'h3',
            contentFingerprint: 'fp',
          },
        },
      },
    ]);
    const tx = { auditLog: { findMany } };

    // SYSTEM_AUDIT_ACTOR 不得通过 direct match 绕过 unknownActorClaim
    await expect(
      assertPlannedMoqRequestFact(
        tx,
        { id: 'ap1', payload: { moqBasisHash: 'h3', contentFingerprint: 'fp', plannedQuantityChange: { lineQuantityPlanHash: 'h1', originalMoqBasisHash: 'h2' } } },
        { id: 'cr1', orderId: 'o1', requesterId: 'u1' },
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
    }));

    // A-1: 即使 unknownActorClaim 也是 SYSTEM_AUDIT_ACTOR，仍必须阻断绕过
    const findManySelfClaim = vi.fn().mockResolvedValue([
      {
        id: 'aud-sys-self',
        actorId: SYSTEM_AUDIT_ACTOR,
        action: 'request_quantity_plan_moq_exemption',
        detail: {
          source: 'service:order-change:quantity-moq',
          unknownActorClaim: SYSTEM_AUDIT_ACTOR,
          plannedQuantityMoqRequestFact: {
            schemaVersion: 1,
            creationActorId: SYSTEM_AUDIT_ACTOR,
            authority: { scope: 'order:change_request:apply' },
            changeRequestId: 'cr1',
            orderId: 'o1',
            requesterId: 'u1',
            lineQuantityPlanHash: 'h1',
            originalMoqBasisHash: 'h2',
            proposedMoqBasisHash: 'h3',
            contentFingerprint: 'fp',
          },
        },
      },
    ]);
    await expect(
      assertPlannedMoqRequestFact(
        { auditLog: { findMany: findManySelfClaim } },
        { id: 'ap1', payload: { moqBasisHash: 'h3', contentFingerprint: 'fp', plannedQuantityChange: { lineQuantityPlanHash: 'h1', originalMoqBasisHash: 'h2' } } },
        { id: 'cr1', orderId: 'o1', requesterId: 'u1' },
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    // 确认 5 个审计取证文件均带有有界 take
    for (const rel of [
      '../orderChanges/quantityPlanMoqGate.ts',
      '../moq/moqApprovalBasis.ts',
      '../claims/claimApprovalFact.ts',
      '../development/garmentNativeSourceEvidence.ts',
      '../samples/sampleOriginService.ts',
    ]) {
      const content = fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
      expect(content).toContain('take:');
      expect(content).toMatch(/===\s*SYSTEM_AUDIT_ACTOR/);
    }
    expect(typeof assertOriginalQuantityDecision).toBe('function');
    expect(typeof assertNativeGarmentRound).toBe('function');
    expect(typeof readSampleOriginContexts).toBe('function');
  });

  it('CG2-05: 零预变异原子性 — contact.save/delete、production.hold、account.save、fx.lock、beginSend 校验失败零脏写', () => {
    const state = makeEmptyState();
    state.customers = [{ id: 'c1', code: 'C1', name: '测试客户', country: 'CN', city: '上海', currency: 'CNY', creditLimit: 0, status: 'active' } as any];
    const relBefore = state.market.relations.length;
    // market.contact.save 邮箱非法 -> 不得提前向 m.relations push
    expect(() => applyMistCommand(state, {
      type: 'market.contact.save',
      payload: { kind: 'customer', parentId: 'c1', name: '李四', email: 'not-an-email' },
    } as any, makeCtx())).toThrow();
    expect(state.market.relations.length).toBe(relBefore);

    // market.contact.delete 不存在的联系人 -> 不得提前向 m.relations push
    expect(() => applyMistCommand(state, {
      type: 'market.contact.delete',
      payload: { kind: 'customer', parentId: 'c1', id: 'missing-contact' },
    } as any, makeCtx())).toThrow();
    expect(state.market.relations.length).toBe(relBefore);

    // fulfillment.production.hold 未放行分支 -> 不得提前向 productionFacts push
    state.productions = [{ id: 'prod-1', code: 'PR-1', orderId: 'o1', lineId: 'l1', name: '夹克', factory: '甲厂', qty: 100, due: '2026-06-01', pct: 0, col: 'plan' } as any];
    state.fulfillment.productionFacts = [];
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.production.hold',
      payload: { productionId: 'prod-1', category: 'material', reason: '缺料' },
    } as any, makeCtx())).toThrow();
    expect(state.fulfillment.productionFacts.length).toBe(0);

    // finance.account.save 校验失败 -> 不得初始化 state.bankAccounts
    delete (state as any).bankAccounts;
    expect(() => applyMistCommand(state, {
      type: 'finance.account.save',
      payload: { name: '测试账户', bankName: '测试银行', accountNo: '!!invalid!!', currency: 'CNY', openingDate: '2026-05-01', openingBalance: 0 },
    } as any, makeCtx())).toThrow();
    expect(state.bankAccounts).toBeUndefined();

    // finance.fx.lock 校验失败 -> 不得初始化 state.fxRecords
    delete (state as any).fxRecords;
    expect(() => applyMistCommand(state, {
      type: 'finance.fx.lock',
      payload: { date: '2099-01-01', amount: 100, ref: 'FX-1', currency: 'USD', localCurrency: 'CNY', rate: '7.2', settleBy: '2099-02-01', bankName: '测试银行' },
    } as any, makeCtx())).toThrow();
    expect(state.fxRecords).toBeUndefined();

    // email.server.send.begin (retry) 全部已接收失败 -> 不得提前改写 row.recipients
    state.email = {
      accounts: [{ id: 'acc-1', email: 'a@example.test', ownerId: 'u-actor', connection: 'imap', credentialSet: true, removed: false, example: false } as any],
      messages: [],
      sends: [{
        id: 'send-1',
        accountId: 'acc-1',
        createdById: 'u-actor',
        status: 'failed',
        subject: '测试主题',
        to: [{ address: 'to@example.test', name: 'To' }],
        cc: [],
        recipients: [{ address: 'to@example.test', kind: 'to', status: 'accepted', reply: '250 OK', at: '2026-05-10T00:00:00Z' }],
        attempts: [],
        updatedAt: '2026-05-10T00:00:00Z',
      } as any],
    } as any;
    const origRecipientsRef = state.email.sends[0].recipients;
    expect(() => applyEmailCommand(state, {
      type: 'email.server.send.begin',
      payload: { mode: 'retry', id: 'send-1' },
    } as any, makeCtx())).toThrow(/所有收件人都已被服务器接收/);
    expect(state.email.sends[0].recipients).toBe(origRecipientsRef);
  });

  it('CG2-06: 已注销信用证、已取消开发案、已归档供应商联系人阻断，且保留 lc.receipt.link 合法豁免', () => {
    const state = makeEmptyState();
    state.letterOfCredits = [{
      id: 'lc-1',
      code: 'LC-001',
      lcNo: 'LCNO-1',
      currency: 'USD',
      amount: 1000,
      expiryDate: '2026-07-01',
      cancelled: { at: '2026-05-12T00:00:00Z', actor: '主管', reason: '注销未用余额' },
      presentations: [
        { id: 'pr-1', no: 1, shipmentId: 'sh-1', shipmentCode: 'SH-1', shipmentDate: '2026-05-01', presentedAt: '2026-05-02', deadline: '2026-05-20', amount: 500, documents: 'CI', autoDiscrepancies: [], discrepancies: '单证差异', result: 'discrepant', resultAt: '2026-05-03', history: [], createdAt: '2026-05-02T00:00:00Z', actor: '经办' },
        { id: 'pr-2', no: 2, shipmentId: 'sh-1', shipmentCode: 'SH-1', shipmentDate: '2026-05-01', presentedAt: '2026-05-02', deadline: '2026-05-20', amount: 500, documents: 'CI', autoDiscrepancies: [], discrepancies: '', result: 'honoured', resultAt: '2026-05-05', honouredAmount: 500, history: [], createdAt: '2026-05-02T00:00:00Z', actor: '经办' },
      ],
    } as any];
    state.receipts = [{ id: 'rc-1', code: 'REC-1', date: '2026-05-13', payer: '测试客户', currency: 'USD', amount: 500, remaining: 500, state: 'unmatched', ref: 'R1' } as any];

    expect(() => applyLcCommand(state, {
      type: 'lc.presentation.result',
      payload: { id: 'lc-1', presentationId: 'pr-1', result: 'complying', date: '2026-05-14' },
    } as any, makeCtx())).toThrow(/已注销/);

    expect(() => applyLcCommand(state, {
      type: 'lc.discrepancy.action',
      payload: { id: 'lc-1', presentationId: 'pr-1', kind: 'waiverRequested', date: '2026-05-14', note: '请接受' },
    } as any, makeCtx())).toThrow(/已注销/);

    // lc.receipt.link 对已注销信用证下已承付交单必须保持畅通
    expect(() => applyLcCommand(state, {
      type: 'lc.receipt.link',
      payload: { id: 'lc-1', presentationId: 'pr-2', receiptId: 'rc-1' },
    } as any, makeCtx())).not.toThrow();

    // 已取消开发案阻断 development.sample.dispatchFee
    state.devs = [{ id: 'dev-1', code: 'DEV-1', name: '开发案', versionIds: ['ver-1'], closure: { kind: 'cancelled', reason: '客户取消', at: '2026-05-10T00:00:00Z', actor: '经办' } } as any];
    state.versions = [{ id: 'ver-1', devId: 'dev-1', label: 'V1', dispatches: [{ id: 'disp-1', sampleCode: 'S1', recordedAt: '2026-05-05' }] } as any];
    expect(() => applyMistCommand(state, {
      type: 'development.sample.dispatchFee',
      payload: { devId: 'dev-1', versionId: 'ver-1', dispatchId: 'disp-1', fee: { amount: 50, currency: 'CNY' } },
    } as any, makeCtx())).toThrow(/已取消开发案/);

    // 已归档供应商关系档案阻断 market.contact.save，但保留 market.contact.delete 清理豁免
    state.market.suppliers = [{ id: 'sup-1', code: 'S1', name: '测试供应商', status: 'active', contacts: [{ id: 'ct-1', name: '王工', role: '跟单', email: '', phone: '', primary: true }] } as any];
    state.market.relations = [{ id: 'rel-sup-1', kind: 'supplier', supplierId: 'sup-1', name: '测试供应商', status: 'archived', contacts: [] } as any];
    expect(() => applyMistCommand(state, {
      type: 'market.contact.save',
      payload: { kind: 'supplier', parentId: 'sup-1', name: '新联系人', role: '跟单' },
    } as any, makeCtx())).toThrow(/已归档/);
    expect(() => applyMistCommand(state, {
      type: 'market.contact.delete',
      payload: { kind: 'supplier', parentId: 'sup-1', id: 'ct-1' },
    } as any, makeCtx())).not.toThrow();
  });

  it('CG2-07: JSONB 无界数组上限 (attempts/reservations/holdLog/financeReviews/reversedArrivals/reversedDeliveries) 且保留释放/恢复/撤回豁免', () => {
    const state = makeEmptyState();
    // 1. beginSend retry >= 100
    state.email = {
      accounts: [{ id: 'acc-1', email: 'a@example.test', ownerId: 'u-actor', connection: 'imap', credentialSet: true, removed: false, example: false } as any],
      messages: [],
      sends: [{
        id: 'send-cap',
        accountId: 'acc-1',
        createdById: 'u-actor',
        status: 'failed',
        subject: '重试上限测试',
        to: [{ address: 'to@example.test', name: 'To' }],
        cc: [],
        recipients: [{ address: 'to@example.test', kind: 'to', status: 'failed', reply: '550', at: '2026-05-10T00:00:00Z' }],
        attempts: Array.from({ length: 100 }, (_, i) => ({ at: `2026-05-01T00:00:${String(i % 60).padStart(2, '0')}Z`, actor: 'a', outcome: 'failed', code: 'ERR', message: 'fail', recipients: ['to@example.test'] })),
        updatedAt: '2026-05-10T00:00:00Z',
      } as any],
    } as any;
    expect(() => applyEmailCommand(state, { type: 'email.server.send.begin', payload: { mode: 'retry', id: 'send-cap' } } as any, makeCtx())).toThrow(/上限/);

    // 2. stock.reservations >= 500 阻断 reserve，但 release 保持豁免
    state.orders = [{ id: 'o1', code: 'SO-1', type: 'fabric', customerId: 'c1', customer: '客户', state: '生产中', currency: 'USD', governance: { status: 'approved', contract: { kind: 'external' } } } as any];
    state.orderLines = [{ id: 'l1', orderId: 'o1', name: '面料', unit: '米', qty: 100, price: 10 } as any];
    state.fulfillment.stock = [{
      id: 'st-1',
      name: '面料批',
      unit: '米',
      quantity: 100,
      available: 100,
      location: 'A1',
      orderId: 'o1',
      lineId: 'l1',
      reservations: [
        { id: 'res-open', orderId: 'o1', lineId: 'l1', purpose: '测试', quantity: 10, at: '2026-05-01T00:00:00Z', actor: '经办' },
        ...Array.from({ length: 499 }, (_, i) => ({ id: `res-${i}`, orderId: 'o1', lineId: 'l1', purpose: '旧', quantity: 1, at: '2026-05-01T00:00:00Z', actor: '经办', releasedAt: '2026-05-02T00:00:00Z' })),
      ],
    } as any];
    expect(() => applyStockOperation(state, {
      type: 'fulfillment.stock.reserve',
      payload: { stockId: 'st-1', orderId: 'o1', lineId: 'l1', quantity: 5, purpose: '新增预留' },
    } as any, makeCtx())).toThrow(/上限/);
    expect(() => applyStockOperation(state, {
      type: 'fulfillment.stock.release',
      payload: { stockId: 'st-1', reservationId: 'res-open', reason: '释放测试' },
    } as any, makeCtx())).not.toThrow();

    // 3. production.hold >= 200 阻断 hold，但 resume 保持豁免
    state.productions = [{ id: 'pr-cap', code: 'PR-CAP', orderId: 'o1', lineId: 'l1', name: '面料', factory: '甲厂', qty: 100, due: '2026-06-01', pct: 10, col: 'doing' } as any];
    state.fulfillment.productionFacts = [{
      productionId: 'pr-cap',
      sizes: [],
      revision: 1,
      release: { at: '2026-05-01T00:00:00Z', actor: '经办', note: '放行', sampleChecks: [] },
      holdLog: Array.from({ length: 200 }, (_, i) => ({ at: '2026-05-01T00:00:00Z', actor: '经办', category: 'material', reason: `r${i}`, resumedAt: '2026-05-02T00:00:00Z', resumedBy: '经办', resumeNote: '恢复' })),
    } as any];
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.production.hold',
      payload: { productionId: 'pr-cap', category: 'material', reason: '再次暂停' },
    } as any, makeCtx())).toThrow(/上限/);

    // 4. payable.disposal.review >= 200 阻断 review
    state.fulfillment.purchases = [{ id: 'po-1', code: 'PO-1', state: 'approved', supplierId: 'sup-1', supplier: '甲厂', unit: '米', currency: 'CNY', quantity: 100, price: 10 } as any];
    state.fulfillment.stock.push({ id: 'st-q', purchaseId: 'po-1', receiptId: 'rec-po-1', unit: '米', quantity: 10, available: 0 } as any);
    state.payables = {
      bills: [],
      settlements: [{ id: 'set-1', purchaseId: 'po-1', receiptIds: ['rec-po-1'], state: 'confirmed', quantity: 10, amount: 100 } as any],
      deductions: [],
      payments: [],
      requests: [],
      plans: [],
      allocations: [],
      prepaymentMoves: [],
    } as any;
    state.fulfillment.stockMovements = [{
      id: 'mv-q1',
      stockId: 'st-q',
      kind: 'return',
      quarantinedQuantity: 10,
      quarantineDisposition: {
        decision: 'scrap',
        noRecoveryDecision: { actorId: 'u-other', actor: '主管', at: '2026-05-01T00:00:00Z', reason: '无补偿' },
        financeReviews: Array.from({ length: 200 }, (_, i) => ({ id: `fr-${i}`, outcome: 'noRecovery', evidence: '核对', actorId: 'u-fin', actor: '财务', at: '2026-05-02T00:00:00Z', reversed: { actorId: 'u-fin', actor: '财务', at: '2026-05-03T00:00:00Z', reason: '撤回' } })),
      },
    } as any];
    expect(() => applyPayablesCommand(state, {
      type: 'payable.disposal.review',
      payload: { returnId: 'mv-q1', evidence: '第201次核对' },
    } as any, makeCtx({ actorId: 'u-fin2' }))).toThrow(/上限/);

    // 5. shipments.arrive / deliver >= 100 阻断，reverse 保持豁免
    state.fulfillment.shipments = [{
      id: 'sh-cap',
      code: 'SH-CAP',
      customerId: 'c1',
      customer: '客户',
      state: 'departed',
      departedAt: '2026-05-01T00:00:00Z',
      lines: [{ orderId: 'o1', lineId: 'l1', quantity: 10 }],
      reversedArrivals: Array.from({ length: 100 }, () => ({ at: '2026-05-02T00:00:00Z', evidence: 'e', actor: 'a', reversedAt: '2026-05-03T00:00:00Z', reversedBy: 'a', reason: 'r' })),
      reversedDeliveries: Array.from({ length: 100 }, () => ({ at: '2026-05-04T00:00:00Z', receiver: 'r', evidence: 'e', fileIds: [], actor: 'a', reversedAt: '2026-05-05T00:00:00Z', reversedBy: 'a', reason: 'r' })),
    } as any];
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.shipments.arrive',
      payload: { id: 'sh-cap', at: '2026-05-10T00:00:00Z', evidence: '到港单' },
    } as any, makeCtx())).toThrow(/上限/);
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.shipments.deliver',
      payload: { id: 'sh-cap', at: '2026-05-10T00:00:00Z', receiver: '签收人', evidence: 'POD', fileIds: [] },
    } as any, makeCtx())).toThrow(/上限/);
  });

  it('CG2-08: repository.ts erpReadKeys 覆盖 order.create / claim.* / risk.save / rfq.quote / stock 近上限', () => {
    const repoSrc = fs.readFileSync(path.resolve(__dirname, 'repository.ts'), 'utf8');
    expect(repoSrc).toContain("if (command.type === 'order.create') {\n    const keys: string[][] = [['k:orders'], ['k:market', 'k:relations']];");
    expect(repoSrc).toContain("const needClaimsCollection = command.type === 'platform.claim.create' || !cid || (state.platform?.claims?.length ?? 0) >= 9990;");
    expect(repoSrc).toContain("if (command.type === 'platform.claim.submit') {\n      keys.push(['k:fulfillment', 'k:documents']);");
    expect(repoSrc).toContain("if (command.type === 'rfq.quote' && Array.isArray(p.fileIds))");
    expect(repoSrc).toContain("else if (command.type === 'platform.risk.save') keys.push(['k:platform', 'k:risks']);");
    expect(repoSrc).toContain("(state.fulfillment?.stockMovements?.length ?? 0) >= 49990");
    expect(repoSrc).toContain("command.type === 'fulfillment.stock.transfer' && (state.fulfillment?.stockTransfers?.length ?? 0) >= 4990");
  });

  it('CG2-09: auth/email.ts 防御 SMTP/Resend 邮件头注入 (CRLF/控制字符/逗号多址)', () => {
    expect(assertSafeAuthEmailAddress(' user@example.test ')).toBe('user@example.test');
    expect(() => assertSafeAuthEmailAddress('user@example.test\r\nBcc: evil@example.test')).toThrow();
    expect(() => assertSafeAuthEmailAddress('a@example.test, b@example.test')).toThrow();
    expect(() => assertSafeAuthEmailAddress('bad<user@example.test>')).toThrow();
    expect(() => assertSafeAuthEmailAddress('grp:a@example.test')).toThrow();
    expect(() => assertSafeAuthEmailAddress('a(comment)@example.test')).toThrow();
    expect(assertSafeAuthEmailFrom('Bambook <noreply@example.test>')).toBe('Bambook <noreply@example.test>');
    expect(() => assertSafeAuthEmailFrom('Bambook\r\nBcc: evil@example.test <noreply@example.test>')).toThrow();
    expect(sanitizeAuthEmailSubject('测试公司\r\nBcc: evil@example.test\x00')).toBe('测试公司 Bcc: evil@example.test');

    const invite = buildAccountAccessEmail({
      to: 'invitee@example.test',
      label: '华盛测试\r\nX-Injected: 1',
      kind: 'invite',
      setup: true,
      url: 'https://example.test/setup',
    });
    expect(invite.subject).not.toMatch(/[\r\n]/);
    expect(() => buildAccountAccessEmail({
      to: 'bad\n@example.test',
      label: '测试公司',
      kind: 'invite',
      setup: true,
      url: 'https://example.test/setup',
    })).toThrow();
  });

  it('CG2-10: projectState 无 suppliers:read 时脱敏 factoryChannel / recoveries.settlements / receipts / devs.billing / sampleMovements', () => {
    const state = makeEmptyState();
    state.customers = [{ id: 'c1', code: 'C1', name: '正常客户甲', country: 'US', currency: 'USD', creditLimit: 0, status: 'active' } as any];
    state.market.suppliers = [{ id: 'sup-1', code: 'S1', name: '机密面料工厂', type: '面料厂', country: '中国', status: 'active', contacts: [], certificates: [] } as any];
    state.receipts = [
      { id: 'rc-sup', code: 'REC-1', date: '2026-05-10', payer: '机密面料工厂退回预付', ref: '机密面料工厂水单', currency: 'CNY', amount: 100, remaining: 100, state: 'unmatched' } as any,
      { id: 'rc-cust', code: 'REC-2', date: '2026-05-10', payer: '正常客户甲', ref: '客户汇款', currency: 'USD', amount: 200, remaining: 200, state: 'unmatched' } as any,
    ];
    state.platform.claims = [{
      id: 'cl-1',
      code: 'CL-1',
      orderId: 'o1',
      invoiceId: 'inv1',
      state: 'Open',
      problem: '色差',
      fileIds: [],
      dispositions: [],
      coordination: {
        notices: [{ id: 'n1', supplierId: 'sup-1', supplierName: '机密面料工厂', factoryChannel: '机密面料工厂微信群-王厂长', note: '通知' }],
        verifications: [],
        recoveries: [{
          id: 'rec-1',
          supplierId: 'sup-1',
          supplierName: '机密面料工厂',
          basis: '扣款依据',
          settlements: [{
            id: 'st-1',
            kind: 'receipt',
            receiptId: 'rc-sup',
            payerBasis: '机密面料工厂代付说明',
            reference: '机密面料工厂回单001',
            reversed: { reason: '机密面料工厂撤回重付', at: '2026-05-11T00:00:00Z', actor: '财务' },
          }],
        }],
      },
    } as any];
    state.devs = [{
      id: 'dev-1',
      code: 'DEV-1',
      name: '风衣开发',
      ownerId: 'u-test',
      customerId: 'c1',
      customer: '正常客户甲',
      values: { category: '外套' },
      billing: {
        makingFees: [],
        expenses: [{ id: 'e1', description: '参考实物寄厂邮费 · 机密面料工厂' }],
        charges: [{ id: 'ch1', description: '机密面料工厂打样费', evidence: '机密面料工厂收据', voided: { reason: '机密面料工厂免收' } }],
        invoices: [{ id: 'bi1', lines: [{ description: '机密面料工厂加急费', evidence: '机密面料工厂对账单' }] }],
        requestHistory: [{ id: 'rh1', reason: '机密面料工厂退回重算', lines: [{ label: '机密面料工厂打样' }] }],
      },
    } as any];
    state.fulfillment.sampleMovements = [{
      id: 'sm-1',
      kind: 'transfer',
      sourceLocation: '机密面料工厂样衣间',
      commercialReturn: { location: '机密面料工厂仓' },
      commercialLoan: { sampleLocation: '机密面料工厂借样区', quantity: 1, unit: '件' },
      note: '流转',
    } as any];

    const actor = makeActor([
      'relations:read', 'orders:read', 'invoices:read', 'vouchers:read',
      'aftersales:read', 'products:read', 'inventory:read',
    ]);
    const { state: projected } = projectState(state, actor, makeEmptyState);
    const json = JSON.stringify(projected);
    expect(json).not.toContain('机密面料工厂');
    // 客户名称必须完整保留
    expect(projected.receipts.find(r => r.id === 'rc-cust')?.payer).toBe('正常客户甲');
    expect(projected.platform.claims[0].coordination?.notices?.[0].factoryChannel).toBe('已隐藏');
  });
});
