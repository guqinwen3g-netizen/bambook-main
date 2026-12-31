import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createMistState, type MistState } from '../shared/mistWorkspace';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { createApprovalRoutingService, NO_REVIEWER_RESOLVED } from '../approvals/approvalRoutingService';
import { createExceptionService } from '../exceptions/exceptionService';
import { createCreditExceptionService } from '../credit/creditExceptionGate';
import { createCreditService } from '../credit/creditService';
import { findCurrentMoqApproval } from '../moq/moqApprovalBasis';
import { listTeamMemberCandidates } from '../hr/teamMembershipService';
import { projectState } from './access';
import { agentGet } from './agentRead';
import { applyMarketCommand } from '../shared/mistMarket';
import { erpReadKeys } from './repository';
import { executeFulfillment } from '../shared/mistFulfillment';
import { assertDevelopmentQualityCompletionAudit } from '../development/developmentVersionGate';
import { assertFabricBatchEvidence } from '../development/fabricBatchHistory';
import { selfRegistrationRouter } from '../auth/selfRegistration';
import { createAuthRouter } from '../auth/route';
import { composeMail, MailTransportError } from './mail/transport';
import { SYSTEM_AUDIT_ACTOR } from '../audit/routeAudit';
import type { TokenPayload } from '../auth/service';

function makeActor(perms: string[], userId = 'u-ce2'): TokenPayload {
  return {
    userId,
    email: 'tester@example.test',
    displayName: '测试员',
    roles: [],
    roleIds: [],
    permissions: perms as any,
    departmentIds: [],
    authorizationLoaded: true,
  };
}

function makeCtx(perms: string[] = ['suppliers:read', 'suppliers:write', 'relations:read', 'relations:write', 'products:read', 'products:write', 'sample:room:write']) {
  const set = new Set(perms);
  let seq = 1;
  return {
    now: '2026-06-15T10:00:00Z',
    actorId: 'u-ce2',
    actorName: '测试员',
    id: () => `id-ce2-${seq++}`,
    can: (scope: string) => set.has(scope),
  };
}

describe('Wave CE2: Routing/Exception/Team Context, Access/AgentRead Masking, Archived Supplier Guards, erpReadKeys, Sample Edit Atomicity, Audit Selection, Auth 429 & Mail Injection', () => {
  it('CE2-01: approvalRoutingService rejects blank, unbound-null ALS, or null-downgrade companyId with NO_REVIEWER_RESOLVED across all 6 entrypoints', async () => {
    const prisma: any = {
      userAccount: { findFirst: vi.fn().mockResolvedValue({ id: 'u-req', primaryDeptId: 'd-1' }), findMany: vi.fn().mockResolvedValue([{ id: 'u-boss' }]) },
      department: { findUnique: vi.fn().mockResolvedValue({ id: 'd-1', companyId: 'co-a', parentId: null, headId: 'u-mgr', status: 'active' }) },
      userRole: { findMany: vi.fn().mockResolvedValue([{ userId: 'u-boss' }]) },
    };
    const blankSvc = createApprovalRoutingService({ prisma, companyId: '   ' });
    await expect(blankSvc.resolveReviewerByDepartment('u-req')).rejects.toMatchObject({ code: NO_REVIEWER_RESOLVED });
    await expect(blankSvc.resolveReviewerChainByDepartment('u-req')).rejects.toMatchObject({ code: NO_REVIEWER_RESOLVED });
    await expect(blankSvc.resolveOrderMainReviewers('u-req')).rejects.toMatchObject({ code: NO_REVIEWER_RESOLVED });
    await expect(blankSvc.resolveRequesterDepartmentSnapshot('u-req')).rejects.toMatchObject({ code: NO_REVIEWER_RESOLVED });
    await expect(blankSvc.resolveSubmittedOrderMainReviewers('d-1')).rejects.toMatchObject({ code: NO_REVIEWER_RESOLVED });
    await expect(blankSvc.resolveClaimLeader('u-req')).rejects.toMatchObject({ code: NO_REVIEWER_RESOLVED });

    const ambientSvc = createApprovalRoutingService({ prisma });
    await runWithCompanyContext('   ', async () => {
      await expect(ambientSvc.resolveReviewerByDepartment('u-req')).rejects.toMatchObject({ code: NO_REVIEWER_RESOLVED });
    });
    await runWithCompanyContext(null, async () => {
      await expect(ambientSvc.resolveClaimLeader('u-req')).rejects.toMatchObject({ code: NO_REVIEWER_RESOLVED });
      // A-1: rawCtx === null must NOT be bypassed by explicit null or explicit companyId
      await expect(createApprovalRoutingService({ prisma, companyId: null }).resolveReviewerByDepartment('u-req')).rejects.toMatchObject({ code: NO_REVIEWER_RESOLVED });
      await expect(createApprovalRoutingService({ prisma, companyId: 'co-a' }).resolveReviewerByDepartment('u-req')).rejects.toMatchObject({ code: NO_REVIEWER_RESOLVED });
    });
    const nullDowngradeSvc = createApprovalRoutingService({ prisma, companyId: null });
    await runWithCompanyContext('co-a', async () => {
      await expect(nullDowngradeSvc.resolveReviewerByDepartment('u-req')).rejects.toMatchObject({ code: NO_REVIEWER_RESOLVED });
    });
    expect(prisma.userAccount.findFirst).not.toHaveBeenCalled();
  });

  it('CE2-02: exceptionService, creditExceptionGate & moqApprovalBasis fail closed on blank or ALS-mismatched companyId', async () => {
    const prisma: any = {
      dr013ExceptionRequest: {
        findUnique: vi.fn().mockResolvedValue({ id: 'exc-1', requesterId: 'u-1', deletedAt: null, attachments: { _scopeCompanyId: 'co-b' } }),
        findMany: vi.fn().mockResolvedValue([]),
      },
      companyMember: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
      approvalRequest: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const excSvc = createExceptionService({ prisma });
    const blankRes = await excSvc.getExceptionById('exc-1', { companyId: '   ' });
    expect(blankRes.ok).toBe(false);
    if (!blankRes.ok) expect(blankRes.error.statusCode).toBe(403);

    await runWithCompanyContext('co-a', async () => {
      const crossGet = await excSvc.getExceptionById('exc-1', { companyId: 'co-b' });
      expect(crossGet.ok).toBe(false);
      if (!crossGet.ok) expect(crossGet.error.statusCode).toBe(403);

      const crossList = await excSvc.listExceptions({ companyId: 'co-b' });
      expect(crossList.ok).toBe(false);
      if (!crossList.ok) expect(crossList.error.statusCode).toBe(403);

      const crossActive = await excSvc.hasActiveException({ targetType: 'Order', targetId: 'o-1', action: 'order:confirm', companyId: 'co-b' });
      expect(crossActive.active).toBe(false);

      expect(() => createCreditExceptionService(prisma, '   ')).toThrow(/无效/);
      expect(() => createCreditExceptionService(prisma, null)).toThrow(/不一致/);
      expect(await findCurrentMoqApproval(prisma, 'Order', 'o-1', { basisHash: 'h1', lines: [] }, { companyId: 'co-b' })).toBeNull();
    });
    // A-2 / A-3 / A-4: unbound null ALS fails closed across exceptionService, creditExceptionGate & creditService without DB probe oracle
    const creditPrisma: any = { creditLimit: { findMany: vi.fn(), findFirst: vi.fn() } };
    const creditSvc = createCreditService(creditPrisma);
    await runWithCompanyContext(null, async () => {
      const nullGet = await excSvc.getExceptionById('exc-1');
      expect(nullGet.ok).toBe(false);
      if (!nullGet.ok) expect(nullGet.error.statusCode).toBe(403);
      const nullActive = await excSvc.hasActiveException({ targetType: 'Order', targetId: 'o-1', action: 'order:confirm' });
      expect(nullActive.active).toBe(false);
      expect(() => createCreditExceptionService(prisma, null)).toThrow(/未绑定/);
      expect(() => createCreditExceptionService(prisma, 'co-a')).toThrow(/未绑定/);
      const freezeRes = await creditSvc.freezeCredit({ relationId: 'rel-1', reason: '风控冻结', actorId: 'u-1' });
      expect(freezeRes.ok).toBe(false);
      if (!freezeRes.ok) expect(freezeRes.error.statusCode).toBe(403);
      const thawRes = await creditSvc.thawCredit({ relationId: 'rel-1', reason: '审核解冻', actorId: 'u-1' });
      expect(thawRes.ok).toBe(false);
      if (!thawRes.ok) expect(thawRes.error.statusCode).toBe(403);
    });
    expect(creditPrisma.creditLimit.findMany).not.toHaveBeenCalled();
    expect(prisma.dr013ExceptionRequest.findUnique).not.toHaveBeenCalled();
  });

  it('CE2-03: teamMembershipService rejects blank/null ALS and trims padded companyId before querying', async () => {
    const prisma: any = {
      team: {
        findUnique: vi.fn().mockResolvedValue({
          id: 't-1',
          status: 'active',
          deletedAt: null,
          departmentId: 'd-1',
          department: { id: 'd-1', parentId: 'd-root', status: 'active', companyId: 'co-trim' },
        }),
      },
      userAccount: { findMany: vi.fn().mockResolvedValue([]) },
      teamMember: { findMany: vi.fn().mockResolvedValue([]) },
      employeeProfile: { findMany: vi.fn().mockResolvedValue([]) },
    };
    await runWithCompanyContext('   ', async () => {
      await expect(listTeamMemberCandidates(prisma, 't-1')).rejects.toMatchObject({ status: 403 });
    });
    await runWithCompanyContext(null, async () => {
      await expect(listTeamMemberCandidates(prisma, 't-1')).rejects.toMatchObject({ status: 403 });
    });
    await runWithCompanyContext('  co-trim  ', async () => {
      const list = await listTeamMemberCandidates(prisma, 't-1');
      expect(list).toEqual([]);
    });
    expect(prisma.userAccount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ companyMembers: { some: { companyId: 'co-trim', status: 'active' } } }),
      }),
    );
  });

  it('CE2-04: access.ts & agentRead.ts mask partialPayableBills, orderCosts.expenses, sample/cost logs, development_draft, sample & order_expense when !suppliers:read', () => {
    const state = createMistState(makeCtx(), 'empty') as MistState;
    state.market.suppliers = [{ id: 'sup-sec', code: 'SUP-S', name: '隐秘染整厂', type: '印染厂', country: 'CN', address: '', capabilities: '', capacity: 0, capacityUnit: '', leadDays: 7, status: 'active', blockReason: '', contacts: [], fileIds: [], note: '', createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-01T00:00:00Z' } as any];
    state.payables = {
      bills: [{ id: 'bill-1', code: 'PB-1', supplierId: 'sup-sec', supplier: '隐秘染整厂', currency: 'CNY', amount: 1000, taxAmount: 0, total: 1000, invoiceNo: 'INV-S', due: '2026-07-01', lines: [], state: 'open', note: '付 隐秘染整厂', fileIds: [], createdAt: '2026-06-01T00:00:00Z', createdBy: 'u', createdById: 'u' } as any],
      settlements: [], requests: [], payments: [], plans: [], deductions: [], prepaymentMoves: [],
    };
    state.partialPayableBills = [{ id: 'bill-p1', code: 'PB-P1', supplier: '隐秘染整厂', currency: 'CNY', lines: [], hiddenCount: 1, voided: false }];
    state.orderCosts = {
      expenses: [{ id: 'exp-1', code: 'EXP-1', category: 'freight', vendor: '隐秘货代社', ref: 'BL-1', date: '2026-06-02', currency: 'USD', amount: 500, note: '付给 隐秘染整厂 运费', scope: 'orders', basis: 'equal', shares: [], createdAt: '2026-06-02T00:00:00Z', createdBy: 'u', createdById: 'u', voided: { at: '2026-06-03T00:00:00Z', actor: 'u', reason: '隐秘染整厂 重开' } }],
    };
    state.events = [
      { id: 'ev-s', at: '2026-06-02T00:00:00Z', actor: 'u', entityType: 'sample', entityId: 'smp-1', text: '收到 隐秘染整厂 寄来大货样' },
      { id: 'ev-c', at: '2026-06-02T00:00:00Z', actor: 'u', entityType: 'cost', entityId: 'exp-1', text: '登记 隐秘染整厂 杂费' },
    ];
    state.notifications = [
      { id: 'n-s', at: '2026-06-02T00:00:00Z', title: '隐秘染整厂 样品到库', detail: '来自 隐秘染整厂', target: { view: 'samples', id: 'smp-1' } } as any,
      { id: 'n-c', at: '2026-06-02T00:00:00Z', title: '隐秘染整厂 费用登记', detail: '关联 隐秘染整厂', target: { view: 'costs', id: 'exp-1' } } as any,
    ];
    state.tasks = [
      { id: 't-s', title: '核对 隐秘染整厂 样品', note: '隐秘染整厂 来样', target: { view: 'samples', id: 'smp-1' }, done: false } as any,
      { id: 't-c', title: '复核 隐秘染整厂 费用', note: '隐秘染整厂 账单', target: { view: 'costs', id: 'exp-1' }, done: false } as any,
    ];
    state.drafts = [{ id: 'dr-1', values: { name: '新面料开发', factoryId: 'sup-sec', supplierId: 'sup-sec', factory: '隐秘染整厂', supplier: '隐秘染整厂', stages: [{ factoryId: 'sup-sec', supplierId: 'sup-sec', factory: '隐秘染整厂', supplierName: '隐秘染整厂' }] }, updatedAt: '2026-06-02T00:00:00Z' } as any];
    state.fulfillment.samples = [{
      id: 'smp-1', code: 'SM-1', name: '坯布样', category: '面料', form: '开发样', unit: '米', quantity: 2, location: 'A1',
      incoming: { providerKind: 'supplier', providerId: 'sup-sec', providerName: '隐秘染整厂', contact: '13800000000' },
      materialPlan: { main: { supplierId: 'sup-sec', supplierName: '隐秘染整厂', factoryName: '隐秘染整厂' } },
      supplierName: '隐秘染整厂',
      fileIds: [], note: '', createdAt: '2026-06-02T00:00:00Z',
    } as any];

    const actor = makeActor(['invoices:read', 'vouchers:read', 'products:read', 'relations:read']);
    const projected = projectState(state, actor, () => createMistState(makeCtx(), 'empty')).state;
    expect(projected.partialPayableBills?.[0].supplier).toBe('已隐藏');
    expect(projected.payables?.bills?.[0].supplierId).toBe('sup-sec'); // preserved opaque ID for FinancePayables
    expect(projected.orderCosts?.expenses?.[0].vendor).toBe('已隐藏');
    expect(projected.orderCosts?.expenses?.[0].note).not.toContain('隐秘染整厂');
    expect(projected.orderCosts?.expenses?.[0].voided?.reason).not.toContain('隐秘染整厂');
    expect(projected.events.map(e => e.text).join('|')).not.toContain('隐秘染整厂');
    expect(JSON.stringify(projected.notifications)).not.toContain('隐秘染整厂');
    expect(JSON.stringify(projected.tasks)).not.toContain('隐秘染整厂');

    const draftRes = agentGet(state, actor, 'development_draft', 'dr-1');
    expect(JSON.stringify(draftRes.data)).not.toContain('隐秘染整厂');
    expect(JSON.stringify(draftRes.data)).not.toContain('sup-sec');

    const sampleRes = agentGet(state, actor, 'sample', 'smp-1');
    expect(JSON.stringify(sampleRes.data)).not.toContain('隐秘染整厂');
    expect(JSON.stringify(sampleRes.data)).not.toContain('sup-sec');

    const expRes = agentGet(state, actor, 'order_expense', 'exp-1');
    expect((expRes.data as any).vendor).toBe('已隐藏');
    expect(JSON.stringify(expRes.data)).not.toContain('隐秘染整厂');
  });

  it('CE2-05: mistMarket blocks archived-supplier mutations & blocked-supplier bank save while preserving disable/delete/status exemptions', () => {
    const state = createMistState(makeCtx(), 'empty') as MistState;
    const ctx = makeCtx();
    state.customers = [{ id: 'cust-1', code: 'C-01', name: '测试客户', country: 'US', city: 'NY', industry: 'Apparel', owner: '测试员', ownerId: 'u-ce2', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '', creditLimit: 10000, since: '2026-01-01' } as any];
    const custRel = { id: 'rel-c1', name: '测试客户', category: 'Customer', customerId: 'cust-1', supplierId: '', country: 'US', address: 'NY', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now } as any;
    const sup = {
      id: 'sup-1', code: 'SUP-0001', name: '归档测试厂', type: '面料厂', country: 'CN', address: '', capabilities: '', capacity: 100, capacityUnit: '米', leadDays: 10,
      status: 'active', blockReason: '', contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now,
      bankAccounts: [{ id: 'ba-1', currency: 'CNY', accountName: '归档测试厂', bankName: '测试银行', accountNo: '6222021234567890', verification: '电话核实通过', addedAt: ctx.now, addedBy: '测试员', state: 'active' }],
      certificates: [{ id: 'cert-1', name: 'OEKO-TEX', number: 'C001', issuer: 'Inst', validUntil: '2027-01-01', fileIds: [], updatedAt: ctx.now }],
    } as any;
    const supRel = { id: 'rel-s1', name: '归档测试厂', category: 'Supplier', customerId: '', supplierId: 'sup-1', country: 'CN', address: '', aliases: [], status: 'archived', contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now } as any;
    state.market.suppliers = [sup];
    state.market.relations = [custRel, supRel];

    expect(() => applyMarketCommand(state, { type: 'market.supplier.save', payload: { id: 'sup-1', input: { name: '改名厂', type: '面料厂' } } }, ctx)).toThrow(/已归档/);
    expect(() => applyMarketCommand(state, { type: 'market.supplier.bank.save', payload: { supplierId: 'sup-1', currency: 'USD', accountName: 'A', bankName: 'B', accountNo: '12345678', verification: '回签函核实通过' } }, ctx)).toThrow(/已归档/);
    expect(() => applyMarketCommand(state, { type: 'market.supplier.certificate.save', payload: { supplierId: 'sup-1', name: 'GRS', number: 'G1', issuer: 'CU', validUntil: '2027-06-01', fileIds: [] } }, ctx)).toThrow(/已归档/);
    expect(() => applyMarketCommand(state, { type: 'market.attachment.set', payload: { kind: 'supplier', id: 'sup-1', fileIds: [] } }, ctx)).toThrow(/已归档/);

    // Exemptions stay allowed on archived supplier: bank disable, cert delete, status change, relation restore
    expect(() => applyMarketCommand(state, { type: 'market.supplier.bank.disable', payload: { supplierId: 'sup-1', accountId: 'ba-1', reason: '账户停用核销' } }, ctx)).not.toThrow();
    expect(() => applyMarketCommand(state, { type: 'market.supplier.certificate.delete', payload: { supplierId: 'sup-1', id: 'cert-1' } }, ctx)).not.toThrow();
    expect(() => applyMarketCommand(state, { type: 'market.supplier.status', payload: { id: 'sup-1', status: 'blocked', reason: '风险停用' } }, ctx)).not.toThrow();
    expect(() => applyMarketCommand(state, { type: 'market.relation.status', payload: { id: 'rel-s1', status: 'active' } }, ctx)).not.toThrow();
    // Now relation is active, but supplier is blocked -> bank.save still blocked
    expect(() => applyMarketCommand(state, { type: 'market.supplier.bank.save', payload: { supplierId: 'sup-1', currency: 'USD', accountName: 'A', bankName: 'B', accountNo: '12345678', verification: '回签函核实通过' } }, ctx)).toThrow(/已停用/);
  });

  it('CE2-06: erpReadKeys covers market.supplier.save, market.attachment.set(supplier), market.supplier.status/bank & platform.bom version.devId', () => {
    const state = createMistState(makeCtx(), 'empty') as MistState;
    state.market.suppliers = [{ id: 'sup-k1' } as any];
    state.market.relations = [{ id: 'rel-k1', supplierId: 'sup-k1' } as any];
    state.versions = [{ id: 'ver-k1', devId: 'dev-k1' } as any];

    const saveNewKeys = erpReadKeys(state, { type: 'market.supplier.save', payload: { input: { code: 'SUP-EXPLICIT', name: '新厂', type: '面料厂', handlerIds: ['u-1'] } } } as any);
    expect(saveNewKeys).toContainEqual(['k:market', 'k:suppliers']);
    expect(saveNewKeys).toContainEqual(['k:members']);
    const saveEditFallbackKeys = erpReadKeys(state, { type: 'market.supplier.save', payload: { id: 'sup-no-rel', input: { name: '改名厂', type: '面料厂' } } } as any);
    expect(saveEditFallbackKeys).toContainEqual(['k:market', 'k:relations']);

    const attKeys = erpReadKeys(state, { type: 'market.attachment.set', payload: { kind: 'supplier', id: 'sup-k1', fileIds: [] } } as any);
    expect(attKeys).toContainEqual(['k:market', 'k:relations', 'i:rel-k1']);

    const statusFallback = erpReadKeys(state, { type: 'market.supplier.bank.save', payload: { supplierId: 'sup-no-rel' } } as any);
    expect(statusFallback).toContainEqual(['k:market', 'k:relations']);

    const bomKeys = erpReadKeys(state, { type: 'platform.bom.save', payload: { versionId: 'ver-k1' } } as any);
    expect(bomKeys).toContainEqual(['k:devs', 'i:dev-k1']);
  });

  it('CE2-07: fulfillment.samples.edit performs zero pre-mutation when downstream validation throws', () => {
    const state = createMistState(makeCtx(), 'empty') as MistState;
    const ctx = makeCtx();
    state.market.products = [{ id: 'prod-atom', sku: 'SKU-A1', name: '原产品', category: 'fabric', status: 'active' } as any];
    state.fulfillment.samples = [{
      id: 'smp-atom', code: 'SM-A1', name: '原样品名', category: '面料', form: '开发样', unit: '米', quantity: 5,
      location: 'A1', size: 'M', color: '本白', note: '原备注', fileIds: [],
      source: { kind: 'manual', description: '手工样' },
      manualLinks: { productId: 'prod-atom' }, createdAt: ctx.now,
    } as any];

    // Valid manualLinks clear ({ productId: null }) + new name/note + nonexistent fileId -> normalizeManualSampleLinks succeeds, files() throws with ZERO pre-mutation!
    expect(() => executeFulfillment(state, {
      type: 'fulfillment.samples.edit',
      payload: { id: 'smp-atom', manualLinks: { productId: null }, name: '篡改名', location: 'A1', note: '篡改备注', fileIds: ['missing-file-id'] },
    } as any, ctx)).toThrow();

    const after = state.fulfillment.samples[0];
    expect(after.manualLinks).toEqual({ productId: 'prod-atom' });
    expect(after.name).toBe('原样品名');
    expect(after.note).toBe('原备注');
    expect(after.fileIds).toEqual([]);
  });

  it('CE2-08: audit gates trim actorId/unknownActorClaim and skip newer malformed rows via findMany (with findFirst mock fallback)', async () => {
    const review = {
      id: 'rev-1',
      reviewedBy: '  u-qc  ',
      result: 'pass',
      reviewedAt: 1700000000000,
      sampleVersionId: 'sv-1',
      sourceFingerprint: 'fp-1',
    };
    const badNewer = {
      id: 'aud-bad',
      actorId: 'u-qc',
      createdAt: new Date('2026-06-15T12:00:00Z'),
      detail: { source: 'route:qc:development-sample', after: { reportId: 'rev-1', result: 'fail', reviewedAt: 1700000000000, sampleVersionId: 'sv-1', sourceFingerprint: 'fp-1' } },
    };
    const validOlder = {
      id: 'aud-good',
      actorId: ' u-qc ',
      createdAt: new Date('2026-06-15T11:00:00Z'),
      detail: { source: 'route:qc:development-sample', after: { reportId: 'rev-1', result: 'pass', reviewedAt: 1700000000000, sampleVersionId: 'sv-1', sourceFingerprint: 'fp-1' } },
    };
    const txMany: any = {
      auditLog: {
        findMany: vi.fn().mockImplementation(async ({ where }: any) => (where.actorId === 'u-qc' ? [badNewer, validOlder] : [])),
      },
    };
    const matched = await assertDevelopmentQualityCompletionAudit(txMany, review);
    expect(matched.id).toBe('aud-good');

    // Also verify fabricBatchHistory trims unknownActorClaim under SYSTEM_AUDIT_ACTOR and falls back to findFirst
    const batch = {
      id: 'b-1',
      round: 1,
      status: 'approved',
      sampleType: 'bulk',
      attachments: {
        fabricHistory: {
          schemaVersion: 1,
          revision: 1,
          events: [{ id: 'e-1', kind: 'approve', round: 1, actorId: ' u-fab ', at: '2026-06-01T00:00:00Z', auditId: 'aud-f1', requestKey: null, requestFingerprint: null, commandInput: null, before: { status: 'sent' }, after: { status: 'approved' } }],
        },
      },
    };
    const dbFirstOnly: any = {
      auditLog: {
        findFirst: vi.fn().mockImplementation(async ({ where }: any) =>
          where.actorId === SYSTEM_AUDIT_ACTOR
            ? { id: 'aud-f1', actorId: SYSTEM_AUDIT_ACTOR, detail: { unknownActorClaim: '  u-fab  ', after: { roundFact: { kind: 'approve', before: { status: 'sent' }, after: { status: 'approved' } } } } }
            : null,
        ),
      },
    };
    await expect(assertFabricBatchEvidence(dbFirstOnly, batch, false)).resolves.toBeUndefined();
  });

  it('CE2-09: POST /send-code and GET /register/companies include Retry-After header and structured RATE_LIMITED on 429', async () => {
    // 1. GET /register/companies 429
    const prismaReg: any = { company: { findMany: vi.fn().mockResolvedValue([]) } };
    const appReg = express();
    appReg.use(express.json());
    appReg.use('/auth', selfRegistrationRouter({ prisma: prismaReg, verification: {} as any, mail: {} as any, registerRateLimit: false } as any));
    for (let i = 0; i < 30; i++) {
      await request(appReg).get('/auth/register/companies').query({ q: '测试商贸' });
    }
    const reg429 = await request(appReg).get('/auth/register/companies').query({ q: '测试商贸' });
    expect(reg429.status).toBe(429);
    expect(Number(reg429.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(reg429.body.error).toBe('RATE_LIMITED');
    expect(typeof reg429.body.retryAfterMs).toBe('number');

    // 2. POST /send-code 429 sets Retry-After
    const prismaAuth: any = { userAccount: { findFirst: vi.fn().mockResolvedValue(null) } };
    const appAuth = express();
    appAuth.use(express.json());
    appAuth.use('/auth', createAuthRouter({
      authService: {} as any,
      prisma: prismaAuth,
      verification: {
        issueCode: vi.fn().mockResolvedValue({ ok: false, error: 'RATE_LIMITED', message: '发送过于频繁', retryAfterMs: 45_000 }),
      } as any,
      email: { isReal: true, describe: () => 'smtp', send: vi.fn() } as any,
    } as any));
    const code429 = await request(appAuth).post('/auth/send-code').send({ email: 'newuser@example.test', purpose: 'register' });
    expect(code429.status).toBe(429);
    expect(code429.headers['retry-after']).toBe('45');
  });

  it('CE2-10: composeMail rejects CRLF/control chars in from/to/cc addresses and sanitizes attachment filenames', async () => {
    const base = {
      from: { name: 'Sender', address: 'sender@example.test' },
      to: ['buyer@example.test'],
      cc: [],
      subject: 'Quotation',
      text: 'Hello',
      messageId: '<ce2-test-1@example.test>',
      date: new Date('2026-06-15T10:00:00Z'),
      attachments: [],
    };
    await expect(composeMail({ ...base, from: { name: 'Sender', address: 'sender@example.test\r\nBcc: evil@example.test' } })).rejects.toBeInstanceOf(MailTransportError);
    await expect(composeMail({ ...base, to: ['buyer@example.test\nX-Injected: 1'] })).rejects.toBeInstanceOf(MailTransportError);
    await expect(composeMail({ ...base, cc: ['cc@example.test\r\nBcc: evil@example.test'] })).rejects.toBeInstanceOf(MailTransportError);
    await expect(composeMail({ ...base, to: ['buyer@example.test, bcc@evil.test'] })).rejects.toBeInstanceOf(MailTransportError);
    await expect(composeMail({ ...base, to: ['buyer@example.test; evil@example.test'] })).rejects.toBeInstanceOf(MailTransportError);
    await expect(composeMail({ ...base, to: ['buyer@example.test>, <evil@example.test'] })).rejects.toBeInstanceOf(MailTransportError);

    const raw = await composeMail({
      ...base,
      attachments: [{ filename: '../evil";\r\nX-Bad: 1.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-1.4') }],
    });
    const text = raw.toString('utf8');
    expect(text).not.toMatch(/\r\nX-Bad:/i);
    expect(text).not.toContain('../');
    expect(text).toContain('filename=');
  });
});
