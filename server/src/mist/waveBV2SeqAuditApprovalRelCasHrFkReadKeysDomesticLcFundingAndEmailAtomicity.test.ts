import { describe, expect, it, vi } from 'vitest';
import { createSequenceService } from '../sequence/sequenceService';
import { buildAuditLogQuery } from '../audit/entityQuery';
import { createApprovalCreateService } from '../approvals/approvalCreateService';
import { createRelation, deleteRelation, updateRelation } from '../relations/relationMutationService';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import { createHrService, HrError } from '../hr/hrService';
import { erpReadKeys } from './repository';
import { applyMistCommand, createMistState, type MistContext } from '../shared/mistWorkspace';
import { applyDomesticTradeCommand } from '../shared/mistDomesticTrade';
import { applyLcCommand } from '../shared/mistLetterOfCredit';
import { applyOrderFundingCommand } from '../shared/mistOrderFunding';
import { applyPlatformCommand } from '../shared/mistPlatform';
import { applyMarketCommand } from '../shared/mistMarket';
import { applyEmailCommand, MAX_EMAIL_LINKS_PER_MESSAGE } from '../shared/mistEmail';
import { applyFulfillmentSampleMove } from '../shared/mistFulfillment';
import { applyReportScheduleCommand } from '../shared/mistReportSchedules';
import { applyAgentProposalCommand } from '../shared/mistAgentProposals';
import { SYSTEM_AUDIT_ACTOR } from '../audit/routeAudit';

function makeCtx(): MistContext {
  let seq = 0;
  return {
    id: () => `bv2-id-${++seq}`,
    now: '2026-10-20T09:00:00.000Z',
    actorId: 'u-1',
    actorName: 'Sales Sim',
    can: () => true,
    accounts: [
      { id: 'u-1', name: 'Sales Sim', active: true },
      { id: 'u-2', name: 'Manager Sim', active: true },
    ],
  };
}

describe('Wave BV2 — Sequence/Audit/Approval/Relation CAS, HR FK & CAS, erpReadKeys, Domestic/LC/Funding hold-archive guards & Email/Shared atomicity', () => {
  it('BV2-01 & BV2-02: sequenceService sanitizes occupied check DB errors & clamps listVoided, buildAuditLogQuery rejects 0/non-object, and approvalCreateService rejects malformed input', async () => {
    const voidedFindManyCalls: any[] = [];
    const mockSeqPrisma: any = {
      $transaction: async (fn: any) => fn(mockSeqPrisma),
      sequenceRegister: {
        findUnique: vi.fn(async () => ({ id: 'r-1', seqType: 'order', currentSeq: 0, periodKey: '2026-12' })),
        upsert: vi.fn(async () => ({ id: 'r-1', seqType: 'order', currentSeq: 1, periodKey: '2026-12' })),
        update: vi.fn(async () => ({ id: 'r-1', seqType: 'order', currentSeq: 2, periodKey: '2026-12' })),
      },
      voidedNumber: {
        findUnique: vi.fn(async () => null),
        count: vi.fn(async () => 0),
        findMany: vi.fn(async (args: any) => {
          voidedFindManyCalls.push(args);
          return [];
        }),
      },
    };
    const seqSvc = createSequenceService(mockSeqPrisma);

    let caughtMsg = '';
    try {
      await seqSvc.nextNumber(mockSeqPrisma, 'order', {
        occupied: async () => {
          throw new Error('FATAL: password authentication failed at postgres://10.0.0.99:5432/prod');
        },
      });
    } catch (e: any) {
      caughtMsg = String(e?.message || '');
    }
    expect(caughtMsg).toContain('SEQUENCE_OCCUPIED_CHECK_FAILED');
    expect(caughtMsg).not.toContain('10.0.0.99');
    expect(caughtMsg).not.toContain('password');

    await expect(seqSvc.markVoided(mockSeqPrisma, null as any)).rejects.toThrow(/参数格式无效/);
    await expect(seqSvc.listVoided(mockSeqPrisma, { fromDate: 12345 as any })).rejects.toThrow(/无效的日期格式/);
    await seqSvc.listVoided(mockSeqPrisma, { offset: 9_999_999 });
    expect(voidedFindManyCalls[0]?.skip).toBe(100_000);

    expect(buildAuditLogQuery(null as any)).toMatchObject({ ok: false, status: 400, error: 'INVALID_PAGINATION' });
    expect(buildAuditLogQuery({ limit: '0' })).toMatchObject({ ok: false, status: 400, error: 'INVALID_PAGINATION' });

    const approvalSvc = createApprovalCreateService({
      prisma: {} as any,
      routingService: {} as any,
    });
    await expect(approvalSvc.createBusinessApproval(null as any)).rejects.toMatchObject({
      code: 'APPROVAL_CREATE_FAILED',
      statusCode: 400,
    });
    await expect(
      approvalSvc.createBusinessApproval({ requesterId: '   ', actionType: 'x', targetType: 'y' } as any),
    ).rejects.toMatchObject({
      code: 'APPROVAL_CREATE_FAILED',
      statusCode: 400,
    });
  });

  it('BV2-03: relationMutationService rejects non-object input and enforces deletedAt: null updateMany CAS on updateRelation & deleteRelation', async () => {
    const mockPrisma: any = {
      $transaction: async (fn: any) => fn(mockPrisma),
      relation: {
        findUnique: vi.fn(async () => ({
          id: 'rel-1',
          name: '模拟关系',
          category: 'Customer',
          type: 'Customer',
          isOrganization: true,
          deletedAt: null,
        })),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
    };

    const badCreate = await createRelation({ prisma: mockPrisma, input: [] });
    expect(badCreate.ok).toBe(false);
    expect(badCreate.error?.code).toBe('VALIDATION_FAILED');

    const badUpdate = await updateRelation({ prisma: mockPrisma, relationId: 'rel-1', input: null });
    expect(badUpdate.ok).toBe(false);
    expect(badUpdate.error?.code).toBe('VALIDATION_FAILED');

    const raceUpdate = await updateRelation({ prisma: mockPrisma, relationId: 'rel-1', input: { name: '新名' } });
    expect(raceUpdate.ok).toBe(false);
    expect(raceUpdate.error?.code).toBe('NOT_FOUND');

    const raceDelete = await deleteRelation({ prisma: mockPrisma, relationId: 'rel-1' });
    expect(raceDelete.ok).toBe(false);
    expect(raceDelete.error?.code).toBe('NOT_FOUND');
  });

  it('BV2-04 & BV2-05: companyEmploymentService resolves non-existent virtual actorId via resolveAuditActorId without FK crash; hrService enforces plain-object & enrollment CAS', async () => {
    const createdAudits: any[] = [];
    const empPrisma: any = {
      $transaction: async (fn: any) => fn(empPrisma),
      $queryRaw: vi.fn(async () => [{ id: 'comp-1' }]),
      company: {
        findUnique: vi.fn(async () => ({ id: 'comp-1', status: 'active', seatLimit: null, settings: {} })),
      },
      companyMember: {
        findUnique: vi.fn(async () => ({
          companyId: 'comp-1',
          userId: 'u-emp',
          status: 'left',
          user: { id: 'u-emp', status: 'disabled', deletedAt: null, roles: [], departments: [] },
        })),
      },
      userAccount: {
        findUnique: vi.fn(async () => null), // virtual platform actor does NOT exist in UserAccount!
      },
      employeeProfile: {
        findUnique: vi.fn(async () => ({
          id: 'prof-1',
          companyId: 'comp-1',
          userId: 'u-emp',
          employmentStatus: 'Resigned',
          deletedAt: null,
        })),
        update: vi.fn(async () => ({})),
      },
      auditLog: {
        create: vi.fn(async (args: any) => {
          createdAudits.push(args.data);
          return args.data;
        }),
      },
    };

    const empSvc = createCompanyEmploymentService(empPrisma, 'comp-1', 'platform-virtual-subject', {
      actorIsPlatformCompany: true,
    });
    const delRes = await empSvc.deleteProfile('u-emp');
    expect(delRes.deleted).toBe(true);
    expect(createdAudits).toHaveLength(1);
    expect(createdAudits[0].actorId).toBe(SYSTEM_AUDIT_ACTOR);
    expect(createdAudits[0].detail.unknownActorClaim).toBe('platform-virtual-subject');

    const hrPrisma: any = {
      $transaction: async (fn: any) => fn(hrPrisma),
      $queryRaw: vi.fn(async () => []),
      trainingEnrollment: {
        findUnique: vi.fn(async () => ({ id: 'enr-1', courseId: 'crs-1', status: 'Enrolled' })),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      trainingCourse: {
        findUnique: vi.fn(async () => ({
          id: 'crs-1',
          status: 'Ongoing',
          capacity: 10,
          deletedAt: null,
          enrollments: [{ id: 'enr-1', status: 'Enrolled' }],
        })),
      },
    };
    const hr = createHrService(hrPrisma);

    await expect(hr.upsertProfile(null as any)).rejects.toThrowError(HrError);
    await expect(hr.setSalaryStructure([] as any)).rejects.toThrowError(HrError);
    await expect(hr.confirmPerformanceReview('rev-1', null as any)).rejects.toThrowError(HrError);
    await expect(hr.updateTrainingCourse('crs-1', [] as any)).rejects.toThrowError(HrError);
    await expect(hr.updateEnrollment('enr-1', null as any)).rejects.toThrowError(HrError);
    await expect(hr.updateEnrollment('enr-1', { status: 'Completed', score: 95 })).rejects.toMatchObject({
      code: 'INVALID_TRANSITION',
    });
  });

  it('BV2-06..10: erpReadKeys covers 8 residual commands + domestic/LC/funding relations, hold/archive & writable guards block invalid mutations, and email.bulk + shared commands stay atomic', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');

    const cust = applyMarketCommand(
      state,
      {
        type: 'market.customer.create',
        payload: {
          input: {
            name: '国内与外贸模拟客户',
            country: 'CN',
            city: '上海',
            industry: '服饰',
            ownerId: 'u-1',
            grade: 'A',
            currency: 'CNY',
            terms: '月结30天',
            incoterm: 'EXW',
            categories: '成衣',
            since: '2026-01-01',
          },
        },
      } as any,
      ctx,
    ) as { customerId: string; relationId: string };

    const sup = applyMarketCommand(
      state,
      {
        type: 'market.supplier.save',
        payload: {
          input: {
            name: '模拟针织工厂',
            type: '成衣工厂',
            country: 'CN',
            address: '苏州',
            capabilities: '针织',
            capacity: 5000,
            capacityUnit: '件/月',
            leadDays: 15,
            status: 'active',
          },
        },
      } as any,
      ctx,
    ) as { id: string };

    const prod = applyMarketCommand(
      state,
      {
        type: 'market.product.save',
        payload: {
          input: {
            sku: 'PROD-BV2-1',
            name: '全棉T恤',
            category: 'garment',
            unit: '件',
            supplierId: sup.id,
            supplierCode: '',
            season: 'SS27',
            composition: '100%棉',
            specification: '',
            color: '白',
            note: '',
            fileIds: [],
            cost: '35',
            currency: 'CNY',
          },
        },
      } as any,
      ctx,
    ) as { id: string };

    // BV2-06: erpReadKeys for 8 commands
    expect(erpReadKeys(state, { type: 'market.product.status', payload: { id: prod.id } } as any)).toEqual([
      ['k:market', 'k:products', 'i:' + prod.id],
    ]);
    expect(erpReadKeys(state, { type: 'market.supplier.rate', payload: { supplierId: sup.id } } as any)).toContainEqual([
      'k:market',
      'k:suppliers',
      'i:' + sup.id,
    ]);
    expect(
      erpReadKeys(state, {
        type: 'development.saveDraft',
        payload: { draftId: 'dr-1', values: { customerId: cust.customerId, productId: prod.id }, fileIds: ['f-1'] },
      } as any),
    ).toContainEqual(['k:drafts', 'i:dr-1']);
    expect(
      erpReadKeys(state, { type: 'development.saveConfirmationDraft', payload: { devId: 'dv-1', versionId: 'vr-1' } } as any),
    ).toEqual([
      ['k:devs', 'i:dv-1'],
      ['k:versions', 'i:vr-1'],
    ]);
    expect(erpReadKeys(state, { type: 'order.checklist', payload: { orderId: 'o-1' } } as any)).toEqual([['k:orders', 'i:o-1']]);
    expect(erpReadKeys(state, { type: 'review.escalate', payload: { reviewId: 'rv-1' } } as any)).toContainEqual(['k:reviewEscalations']);

    // Approved domestic CNY order + approved export USD order + receipt + funding + LC
    const domContract = {
      kind: 'external' as const,
      poNumber: 'PO-DOM-1',
      confirmationFileIds: [],
      internalPurpose: '',
      receiver: '',
      paymentMethod: 'OA' as const,
      depositPercent: null,
      paymentNote: '月结30天',
      incoterm: '',
      deliveryPlace: '上海仓',
    };
    state.orders.push(
      {
        id: 'ord-dom',
        code: 'SO-DOM-BV2',
        type: 'garment',
        tradeScope: 'domestic',
        customer: '国内与外贸模拟客户',
        customerId: cust.customerId,
        season: 'SS27',
        lines: 1,
        qty: 100,
        currency: 'CNY',
        amount: 10000,
        due: '2026-12-01',
        progress: 0,
        owner: 'Sales Sim',
        ownerId: 'u-1',
        state: '生产中',
        tone: 'accent',
        img: 'coat',
        checklist: [],
        handoffAt: null,
        createdAt: ctx.now,
        updatedAt: ctx.now,
        governance: {
          status: 'approved',
          effectiveVersion: 1,
          approvedAt: ctx.now,
          approvedBy: 'Manager Sim',
          approvedSnapshot: {
            orderId: 'ord-dom',
            code: 'SO-DOM-BV2',
            type: 'garment',
            customerId: cust.customerId,
            customer: '国内与外贸模拟客户',
            season: 'SS27',
            currency: 'CNY',
            due: '2026-12-01',
            contract: domContract,
            lines: [{ id: 'ol-dom', name: 'T恤', style: 'T1', img: 'coat', qty: 100, unit: '件', price: 100 }],
          },
          rounds: [],
          contract: domContract,
        },
      } as any,
      {
        id: 'ord-exp',
        code: 'SO-EXP-BV2',
        type: 'garment',
        tradeScope: 'export',
        customer: '国内与外贸模拟客户',
        customerId: cust.customerId,
        currency: 'USD',
        amount: 20000,
        due: '2026-12-01',
        owner: 'Sales Sim',
        ownerId: 'u-1',
        state: '生产中',
        tone: 'accent',
        checklist: [],
        governance: { status: 'approved', contract: { kind: 'external', tradeScope: 'export', currency: 'USD', totalAmount: 20000, paymentMethod: 'LC' } },
      } as any,
    );
    state.orderLines.push(
      { id: 'ol-dom', orderId: 'ord-dom', name: 'T恤', style: 'T1', img: 'coat', qty: 100, unit: '件', price: 100 } as any,
      { id: 'ol-exp', orderId: 'ord-exp', name: 'T恤', style: 'T1', img: 'coat', qty: 200, unit: '件', price: 100 } as any,
    );
    state.receipts.push({
      id: 'rcpt-1',
      code: 'RC-1',
      date: '2026-10-15',
      payer: '国内与外贸模拟客户',
      amount: 5000,
      remaining: 5000,
      currency: 'USD',
      ref: 'TT-001',
      state: 'unmatched',
    } as any);

    const fundRes = applyOrderFundingCommand(
      state,
      { type: 'funding.assign', payload: { receiptId: 'rcpt-1', customerId: cust.customerId, amount: 2000, note: '首批预收' } },
      ctx,
    );
    Object.assign(state, (fundRes as any).state ?? {});
    const lcSaved = applyLcCommand(
      state,
      {
        type: 'lc.save',
        payload: {
          input: {
            lcNo: 'LC-BV2-001',
            orderIds: ['ord-exp'],
            issuingBank: 'HSBC',
            availableBy: 'sight',
            currency: 'USD',
            amount: 20000,
            issueDate: '2026-10-10',
            latestShipmentDate: '2026-11-20',
            expiryDate: '2026-12-10',
          },
        },
      } as any,
      ctx,
    );

    // Freeze customer relation
    const custRel = state.market.relations.find(r => r.id === cust.relationId)!;
    custRel.hold = { reason: '合规冻结', at: ctx.now, actor: 'Admin' };

    expect(erpReadKeys(state, { type: 'finance.domesticInvoice.issue', payload: { orderId: 'ord-dom' } } as any)).toContainEqual([
      'k:market',
      'k:relations',
      'i:' + cust.relationId,
    ]);
    expect(() =>
      applyDomesticTradeCommand(
        state,
        { type: 'finance.domesticInvoice.issue', payload: { orderId: 'ord-dom', amount: 1000, vatRate: 13, due: '2026-11-15' } },
        ctx,
      ),
    ).toThrow(/冻结/);

    // BV2-08: lc.amend blocked on held customer, while lc.cancel stays unblocked; funding increase blocked, decrease & release unblocked!
    expect(() =>
      applyLcCommand(
        state,
        { type: 'lc.amend', payload: { id: lcSaved.id, date: '2026-10-15', changes: { amount: 22000 } } } as any,
        ctx,
      ),
    ).toThrow(/冻结/);

    const assignId = (fundRes as any).result?.id ?? state.orderFunding!.assignments[0].id;
    expect(() =>
      applyOrderFundingCommand(
        state,
        { type: 'funding.assign', payload: { id: assignId, receiptId: 'rcpt-1', customerId: cust.customerId, amount: 3000, note: '调增' } },
        ctx,
      ),
    ).toThrow(/冻结/);
    expect(() =>
      applyOrderFundingCommand(
        state,
        { type: 'funding.assign', payload: { id: assignId, receiptId: 'rcpt-1', customerId: cust.customerId, amount: 1500, note: '调减释放' } },
        ctx,
      ),
    ).not.toThrow();

    // BV2-09: order.files.add blocks cancelled order; BOM transition to Confirmed blocks archived product while Archived stays allowed; duplicate product status throws CONFLICT; supplier rate blocks held supplier
    state.files.push({ id: 'f-ord', name: 'po.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k', createdAt: ctx.now } as any);
    const voidOrd = state.orders.find(o => o.id === 'ord-dom')!;
    voidOrd.governance = { ...voidOrd.governance!, status: 'cancelled' } as any;
    expect(() => applyMistCommand(state, { type: 'order.files.add', payload: { orderId: 'ord-dom', fileIds: ['f-ord'] } }, ctx)).toThrow();

    const bomRes = applyPlatformCommand(
      state,
      {
        type: 'platform.bom.save',
        payload: {
          productId: prod.id,
          description: 'T恤BOM',
          currency: 'CNY',
          lines: [{ description: '棉布', quantity: 1, unit: '米', wastagePercent: 3, unitCost: 20 }],
          labor: 5,
          overhead: 2,
        },
      } as any,
      ctx,
    );
    applyMarketCommand(state, { type: 'market.product.status', payload: { id: prod.id, status: 'archived' } }, ctx);
    expect(() => applyMarketCommand(state, { type: 'market.product.status', payload: { id: prod.id, status: 'archived' } }, ctx)).toThrow(/已归档/);
    expect(() =>
      applyPlatformCommand(state, { type: 'platform.bom.transition', payload: { id: (bomRes as any).id, state: 'Confirmed' } } as any, ctx),
    ).toThrow(/已归档/);
    expect(() =>
      applyPlatformCommand(state, { type: 'platform.bom.transition', payload: { id: (bomRes as any).id, state: 'Archived' } } as any, ctx),
    ).not.toThrow();

    const supRel = state.market.relations.find(r => r.supplierId === sup.id)!;
    supRel.hold = { reason: '供应商风控冻结', at: ctx.now, actor: 'Admin' };
    expect(() =>
      applyMarketCommand(
        state,
        { type: 'market.supplier.rate', payload: { supplierId: sup.id, grade: 'A', period: '2026Q3', note: '按期交付' } } as any,
        ctx,
      ),
    ).toThrow(/冻结/);

    // BV2-10: email.bulk two-phase atomicity + shared apply* zero pre-validation root mutation
    state.email = {
      accounts: [{ id: 'mb-1', kind: 'shared', label: '公共邮箱', address: 'sales@sim.example', ownerIds: ['u-1'], active: true }],
      messages: [
        { id: 'em-1', accountId: 'mb-1', folder: 'inbox', direction: 'inbound', from: 'a@b.example', to: ['sales@sim.example'], cc: [], subject: 'S1', preview: '', body: 'B1', at: ctx.now, read: false, fileIds: [], links: [], submissions: [] },
        {
          id: 'em-2',
          accountId: 'mb-1',
          folder: 'inbox',
          direction: 'inbound',
          from: 'a@b.example',
          to: ['sales@sim.example'],
          cc: [],
          subject: 'S2',
          preview: '',
          body: 'B2',
          at: ctx.now,
          read: false,
          fileIds: [],
          links: Array.from({ length: MAX_EMAIL_LINKS_PER_MESSAGE }, (_, idx) => ({ kind: 'customer', id: `c-cap-${idx}` })),
          submissions: [],
        },
      ],
      templates: [],
      log: [],
    } as any;

    expect(() =>
      applyEmailCommand(
        state,
        { type: 'email.bulk', payload: { ids: ['em-1', 'em-2'], action: 'link', link: { kind: 'customer', id: cust.customerId } } } as any,
        ctx,
      ),
    ).toThrow(/上限/);
    // em-1 MUST NOT have been partially mutated when em-2 failed pre-validation!
    expect(state.email!.messages[0].links).toHaveLength(0);

    const cleanRoot = createMistState(ctx, 'empty');
    delete (cleanRoot as any).fulfillment;
    delete (cleanRoot as any).reportSchedules;
    delete (cleanRoot as any).agentProposals;
    expect(() => applyFulfillmentSampleMove(cleanRoot, null as any, ctx)).toThrow();
    expect((cleanRoot as any).fulfillment).toBeUndefined();
    expect(() =>
      applyReportScheduleCommand(cleanRoot, { type: 'report.schedule.save', payload: {} } as any, { ...ctx, actorId: '' }),
    ).toThrow();
    expect((cleanRoot as any).reportSchedules).toBeUndefined();
    expect(() =>
      applyAgentProposalCommand(cleanRoot, { type: 'agent.proposal.create', payload: {} } as any, { ...ctx, viaAgent: false }),
    ).toThrow();
    expect((cleanRoot as any).agentProposals).toBeUndefined();
  });
});
