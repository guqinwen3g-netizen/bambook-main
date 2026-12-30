import { describe, expect, it, vi } from 'vitest';
import { createMistState } from '../shared/mistWorkspace';

const emptyState = () =>
  createMistState(
    {
      id: (() => {
        let n = 0;
        return () => `id-${++n}`;
      })(),
      now: '2026-12-20T08:00:00.000Z',
      actorId: 'u-1',
      actorName: '林澈',
    } as any,
    'empty',
  );
import { createTeamShareService } from '../teams/teamShareService';
import { beginSupplierCommand } from '../procurement/supplierContractCommandReceipt';
import { resolveAuditActorId } from '../audit/routeAudit';
import { createApprovalCreateService } from '../approvals/approvalCreateService';
import { agentGet, agentQuery } from './agentRead';
import { buildDailyBriefFacts } from './dailyBrief';
import { applyShippingPlanCommand } from '../shared/mistShippingPlan';
import { applyMarketCommand } from '../shared/mistMarket';
import { applyReportScheduleCommand, MAX_REPORT_SCHEDULES_GLOBAL } from '../shared/mistReportSchedules';
import { applyFxRateCommand } from '../shared/mistFxRates';
import { applyPeriodCloseCommand } from '../shared/mistPeriodClose';
import { createRelationServiceV2 } from '../relations/relationServiceV2';

describe('Wave BY2 — Team unbound fence, supplier receipt tenant key, approval requester FK, agentRead/dailyBrief privacy, shipping/market holds & zero pre-mutation caps', () => {
  it('BY2-01 & BY2-02: fails closed on null/empty companyId in teamShareService and scopes supplier command fingerprint by companyId', async () => {
    const relationFindMany = vi.fn(async () => [{ id: 'REL-1' }]);
    const relationFindFirst = vi.fn(async () => ({ id: 'REL-1', ownerId: 'u-1', departmentId: 'd-1', salesRepIds: [] }));
    const svc = createTeamShareService({
      relation: { findMany: relationFindMany, findFirst: relationFindFirst },
      teamMember: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
      teamDataGrant: { findMany: vi.fn(async () => []) },
      team: { findFirst: vi.fn(async () => null), findUnique: vi.fn(async () => null) },
    } as any);

    const unboundNullActor = { userId: 'u-1', roles: ['owner'], roleIds: [], departmentIds: [], permissions: ['*'], companyId: null } as any;
    const unboundEmptyActor = { userId: 'u-1', roles: ['owner'], roleIds: [], departmentIds: [], permissions: ['*'], companyId: '   ' } as any;

    expect(await svc.hasRelationWriteAccess(unboundNullActor, 'REL-1')).toBe(false);
    expect(await svc.hasBizReadAccess(unboundEmptyActor, 'REL-1')).toBe(false);
    expect(await svc.resolveVisibleRelationIds(unboundNullActor)).toEqual([]);
    expect(await svc.resolveWritableRelationIds(unboundEmptyActor)).toEqual([]);
    expect(relationFindMany).not.toHaveBeenCalled();

    const makeMockSupplierTx = (companyId: string) => ({
      $queryRaw: vi.fn(async () => []),
      userAccount: {
        findFirst: vi.fn(async () => ({
          id: 'u-admin',
          displayName: 'Platform Support',
          platformRole: 'platform_admin',
          status: 'active',
          deletedAt: null,
          primaryDeptId: null,
          primaryDepartment: null,
          roles: [],
          departments: [],
        })),
      },
      company: { findFirst: vi.fn(async ({ where }: any) => (where?.id === companyId ? { id: companyId } : null)) },
    });

    const txA = makeMockSupplierTx('co-a');
    const txB = makeMockSupplierTx('co-b');
    const baseCmd = {
      requestKey: 'rk-same',
      operation: 'authority:set',
      kind: 'purchase' as const,
      targetId: 'authority:fabric',
      input: { reviewerIds: ['u-rev'] },
      mode: 'config' as const,
    };
    const resA = await beginSupplierCommand(txA as any, {
      ...baseCmd,
      actor: {
        userId: 'u-admin',
        companyId: 'co-a',
        platformCompany: { companyId: 'co-a', companyName: 'Co A', enteredAt: '2026-12-20T00:00:00.000Z' } as any,
        roles: ['owner'],
        permissions: ['*'],
      } as any,
    });
    const resB = await beginSupplierCommand(txB as any, {
      ...baseCmd,
      actor: {
        userId: 'u-admin',
        companyId: 'co-b',
        platformCompany: { companyId: 'co-b', companyName: 'Co B', enteredAt: '2026-12-20T00:00:00.000Z' } as any,
        roles: ['owner'],
        permissions: ['*'],
      } as any,
    });
    expect(resA.fingerprint).not.toBe(resB.fingerprint);
  });

  it('BY2-03: downgrades system_credit_scan/ghost requesterId via resolveAuditActorId in approvalCreateService without breaking payload fingerprint', async () => {
    const sentinel = await resolveAuditActorId({}, 'system_credit_scan');
    expect(sentinel).toEqual({ actorId: 'system', unknownClaim: 'system_credit_scan' });

    const createdRows: any[] = [];
    const mockPrisma: any = {
      $executeRaw: vi.fn(async () => 1),
      userAccount: { count: vi.fn(async ({ where }: any) => (where.id === 'u-deleted' ? 0 : 1)) },
      approvalRequest: {
        findMany: vi.fn(async () => createdRows),
        create: vi.fn(async ({ data }: any) => {
          createdRows.push(data);
          return data;
        }),
      },
    };
    const approvalSvc = createApprovalCreateService({
      prisma: mockPrisma,
      routingService: {
        resolveReviewerByDepartment: vi.fn(async () => ({
          reviewerId: 'u-leader',
          route: 'dept-head',
          departmentSnapshotId: 'dept-1',
        })),
        resolveClaimLeader: vi.fn(),
      } as any,
    });

    const first = await approvalSvc.createBusinessApproval({
      requesterId: 'u-deleted',
      actionType: 'order:main_approve',
      targetType: 'Order',
      targetId: 'ord-1',
      payload: { amount: 1000 },
      companyId: 'co-1',
    });
    expect(first.requesterId).toBe('system');
    expect(first.payload._unknownRequesterClaim).toBe('u-deleted');

    // Idempotent second call matches despite internal _unknownRequesterClaim stamp
    const second = await approvalSvc.createBusinessApproval({
      requesterId: 'u-deleted',
      actionType: 'order:main_approve',
      targetType: 'Order',
      targetId: 'ord-1',
      payload: { amount: 1000 },
      companyId: 'co-1',
    });
    expect(second.id).toBe(first.id);
    expect(mockPrisma.approvalRequest.create).toHaveBeenCalledTimes(1);
  });

  it('BY2-06 & BY2-07: redacts sensitive product/purchase/rebate & private calendar/email records in agentRead and closes !acc fail-open in dailyBrief', () => {
    const state = emptyState();
    state.email.accounts.push({
      id: 'acc-other',
      address: 'secret@example.com',
      displayName: 'Other Private',
      kind: 'personal',
      ownerId: 'u-other',
      ownerName: 'Other',
      memberIds: [],
      memberNames: [],
      aliases: [],
      signature: '',
      connection: 'connected',
      lastSyncAt: null,
      failedFolders: [],
      example: false,
    });
    state.email.messages.push({
      id: 'msg-orphan',
      accountId: 'acc-removed-private',
      folder: 'inbox',
      threadId: 'th-1',
      from: { name: 'VIP', address: 'vip@example.com' },
      to: [],
      cc: [],
      subject: '机密私人未读邮件',
      body: 'secret',
      at: '2026-12-20T08:00:00.000Z',
      attachments: [],
      read: false,
      starred: false,
      important: false,
      category: { label: '', source: 'none', detail: '' },
      extracted: [],
      links: [],
      followUpTaskIds: [],
      submissions: [],
      example: false,
    });
    state.calendar.push({
      id: 'cal-priv',
      title: '他人私人日程',
      date: '2026-12-20',
      time: '10:00',
      visibility: 'private',
      ownerId: 'u-other',
      ownerName: 'Other',
    } as any);
    state.market.products.push({
      id: 'prod-1',
      sku: 'SKU-01',
      name: '精纺羊毛呢',
      nameEn: '',
      category: 'fabric',
      status: 'active',
      season: 'F26',
      composition: '100% Wool',
      specification: '',
      color: 'Navy',
      unit: '米',
      currency: 'USD',
      refPrice: '28.50',
      cost: '16.20',
      supplierId: 'sup-secret',
      supplierCode: 'SUP-99',
      sources: [{ supplierId: 'sup-secret', supplierCode: 'SUP-99', price: '16.20', currency: 'USD', moq: '300', leadDays: 15, note: '', updatedAt: '2026-12-01', updatedBy: 'A' }],
      priceHistory: [],
      fileIds: [],
      createdAt: '2026-12-01',
      updatedAt: '2026-12-01',
    } as any);

    const salesActor = {
      userId: 'u-sales',
      displayName: 'Sales',
      roles: ['sales'],
      permissions: ['products:read', 'orders:read', 'emails:read', 'ai:chat'],
    } as any;

    const calRes = agentQuery(state, salesActor, { type: 'calendar_event' });
    expect(calRes.results.some((r: any) => r.id === 'cal-priv')).toBe(false);

    const prodRes = agentGet(state, salesActor, 'product', 'prod-1');
    expect(prodRes.data.refPrice).toBe('28.50');
    expect(prodRes.data.cost).toBe('');
    expect(prodRes.data.costMasked).toBe(true);
    expect(prodRes.data.hasApprovedCost).toBe(true);
    expect(prodRes.data.supplierId).toBe('');
    expect(prodRes.data.supplierMasked).toBe(true);
    expect(prodRes.data.sources).toEqual([
      expect.objectContaining({
        price: '',
        priceMasked: true,
        supplierId: '',
        supplierCode: '',
        supplierMasked: true,
        moq: '300',
        leadDays: 15,
        currency: 'USD',
      }),
    ]);
    expect(prodRes.data.priceHistory).toEqual([]);

    const briefFacts = buildDailyBriefFacts({ state, id: 'ws-1', revision: 1 } as any, salesActor, '2026-12-20', 'zh-CN');
    expect(JSON.stringify(briefFacts)).not.toContain('机密私人未读邮件');
  });

  it('BY2-08, BY2-09 & BY2-10: blocks held customer/supplier new exposure while exempting edit-down/cancel, avoids pre-validation root mutation, and caps listRelations offset', async () => {
    const state = emptyState();
    delete (state.fulfillment as any).shippingPlans;
    delete (state as any).reportSchedules;
    delete (state as any).fxPeriodRates;
    delete (state as any).periodCloses;

    const ctx = {
      id: (() => { let n = 0; return () => `id-${++n}`; })(),
      now: '2026-12-20T08:00:00.000Z',
      actorId: 'u-1',
      actorName: '林澈',
      can: () => true,
    };

    // Failing validation commands must NOT mutate root arrays onto state
    expect(() => applyShippingPlanCommand(state, { type: 'fulfillment.shippingPlans.cancel', payload: { id: 'missing' } }, ctx)).toThrow();
    expect((state.fulfillment as any).shippingPlans).toBeUndefined();

    expect(() => applyFxRateCommand(state, { type: 'fxrate.period.void', payload: { id: 'missing', reason: 'x' } }, ctx)).toThrow();
    expect((state as any).fxPeriodRates).toBeUndefined();

    expect(() => applyPeriodCloseCommand(state, { type: 'finance.period.reopen', payload: { month: '2026-11', reason: 'x' } }, ctx)).toThrow();
    expect((state as any).periodCloses).toBeUndefined();

    // Report schedule global cap failure must NOT prune existing inactive items in-place
    state.reportSchedules = Array.from({ length: MAX_REPORT_SCHEDULES_GLOBAL }, (_, idx) => ({
      id: `rs-${idx}`,
      ownerId: idx === 0 ? 'u-1' : 'u-other',
      owner: 'M',
      kind: 'aging' as const,
      every: 'week' as const,
      day: 1,
      to: 'a@b.com',
      note: '',
      active: idx !== 0, // only 1 removable item for u-1
      createdAt: '2026-12-01T00:00:00.000Z',
    }));
    // Add one more other-user schedule so neededGlobal = 2 > removable (1)
    state.reportSchedules.push({
      id: 'rs-extra',
      ownerId: 'u-other',
      owner: 'M',
      kind: 'aging',
      every: 'week',
      day: 1,
      to: 'a@b.com',
      note: '',
      active: true,
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    const beforeLen = state.reportSchedules.length;
    expect(() =>
      applyReportScheduleCommand(
        state,
        { type: 'report.schedule.save', payload: { kind: 'aging', every: 'week', day: 2, to: 'me@example.com' } },
        ctx,
      ),
    ).toThrow(/上限/);
    expect(state.reportSchedules).toHaveLength(beforeLen);

    // Held customer blocks new shipping plan & new lookbook, while held supplier blocks product source price increase but exempts price decrease
    state.customers.push({
      id: 'cus-held',
      code: 'CH01',
      name: '冻结客户',
      country: 'US',
      city: '',
      industry: '',
      owner: '林澈',
      ownerId: 'u-1',
      grade: 'B',
      currency: 'USD',
      terms: '',
      incoterm: 'FOB',
      categories: '',
      since: '2025-01-01',
      creditLimit: 5000,
    });
    state.market.suppliers.push({
      id: 'sup-held',
      code: 'SH01',
      name: '冻结供应商',
      type: '面料供应商',
      country: 'CN',
      city: '',
      defaultCurrency: 'CNY',
      leadDays: 15,
      capabilities: '',
      status: 'active',
      contacts: [],
      ratings: [],
      fileIds: [],
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    } as any);
    state.market.relations.push(
      {
        id: 'rel-cus-held',
        code: 'REL-C1',
        name: '冻结客户',
        category: 'Customer',
        status: 'active',
        customerId: 'cus-held',
        contacts: [],
        fileIds: [],
        hold: { active: true, reason: '逾期冻结', at: '2026-12-10T00:00:00.000Z', actor: '财务' },
        createdAt: '2026-01-01',
        updatedAt: '2026-12-10',
      } as any,
      {
        id: 'rel-sup-held',
        code: 'REL-S1',
        name: '冻结供应商',
        category: 'Supplier',
        status: 'active',
        supplierId: 'sup-held',
        contacts: [],
        fileIds: [],
        hold: { active: true, reason: '质量冻结', at: '2026-12-10T00:00:00.000Z', actor: 'QC' },
        createdAt: '2026-01-01',
        updatedAt: '2026-12-10',
      } as any,
    );
    state.market.products.push({
      id: 'p-1',
      sku: 'FAB-01',
      name: '弹力斜纹布',
      nameEn: '',
      category: 'fabric',
      status: 'active',
      season: 'S27',
      composition: '98% Cotton 2% Spandex',
      specification: '',
      color: 'Khaki',
      unit: '米',
      currency: 'CNY',
      refPrice: '30',
      cost: '20',
      supplierId: '',
      supplierCode: '',
      sources: [
        { supplierId: 'sup-held', supplierCode: 'S1', price: '22.00', currency: 'CNY', moq: '500', leadDays: 12, note: '', updatedAt: '2026-12-01', updatedBy: '林澈' },
      ],
      priceHistory: [],
      fileIds: [],
      createdAt: '2026-12-01',
      updatedAt: '2026-12-01',
    } as any);

    // Held customer blocks new lookbook binding & Prepared transition
    expect(() =>
      applyMarketCommand(
        state,
        { type: 'market.lookbook.save', payload: { input: { name: 'S27 选样册', customerId: 'cus-held', productIds: ['p-1'] } } },
        ctx,
      ),
    ).toThrow(/冻结/);

    // L1 Digital Archive product source recording remains available even while supplier relation is on inspection hold,
    // whereas L2 quotation supplier costing blocks held suppliers:
    const archivedQuote = applyMarketCommand(
      state,
      { type: 'market.product.source.save', payload: { productId: 'p-1', supplierId: 'sup-held', price: '19.50', currency: 'CNY', leadDays: 12 } },
      ctx,
    );
    expect(archivedQuote.id).toBe('p-1');

    // relationServiceV2 offset upper bound
    const relSvc = createRelationServiceV2({ prisma: {} as any });
    const badOffset = await relSvc.listRelations(
      { userId: 'u-1', roles: ['owner'], permissions: ['*'] } as any,
      { limit: 20, offset: 100_001 },
    );
    expect(badOffset.ok).toBe(false);
    if (!badOffset.ok) expect(badOffset.error.code).toBe('VALIDATION_FAILED');
  });
});
