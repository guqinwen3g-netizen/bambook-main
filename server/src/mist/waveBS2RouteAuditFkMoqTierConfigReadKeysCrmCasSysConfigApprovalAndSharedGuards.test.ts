import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SYSTEM_AUDIT_ACTOR,
  resolveAuditActorId,
  writeFieldAuditDiff,
  writeRouteAuditLog,
} from '../audit/routeAudit';
import { deleteRelation, updateRelation } from '../relations/relationMutationService';
import { createMoqConfigService } from '../moq/moqConfigService';
import { createMoqResolutionService } from '../moq/moqResolutionService';
import { buildActualMoqLines } from '../moq/moqApprovalBasis';
import { erpReadKeys } from './repository';
import { createCrmService } from '../crm/crmService';
import {
  __resetEncryptionKeyCache_for_tests,
  createSystemConfigService,
} from '../config/systemConfigService';
import { createOrderMainApprovalService } from '../orders/orderMainApprovalService';
import { createApprovalRoutingService } from '../approvals/approvalRoutingService';
import { createApprovalCreateService } from '../approvals/approvalCreateService';
import { applyShippingPlanCommand } from '../shared/mistShippingPlan';
import { applyOrderSplitCommand } from '../shared/mistOrderSplit';
import { applyProductionIntake } from '../shared/mistProductionIntake';
import { applyDocumentGeneration } from '../shared/mistDocumentGeneration';
import { MAX_PERIOD_CLOSES, applyPeriodClose } from '../shared/mistPeriodClose';
import { createFulfillmentState } from '../shared/mistFulfillment';
import { createMarketState } from '../shared/mistMarket';

function makeBaseMistState(): any {
  return {
    orders: [],
    orderLines: [],
    productions: [],
    events: [],
    notifications: [],
    fulfillment: createFulfillmentState(),
    market: createMarketState(),
  };
}

describe('Wave BS2 — RouteAudit FK guard, MOQ tier/config statusCodes, erpReadKeys, CRM CAS/validation, SystemConfig tx/cache, and shared command guards (0-DDL)', () => {
  beforeEach(() => {
    __resetEncryptionKeyCache_for_tests();
  });

  it('BS2-01: writeRouteAuditLog & writeFieldAuditDiff downgrade deleted JWT actors and legacy api sentinel to SYSTEM_AUDIT_ACTOR while preserving unknownActorClaim', async () => {
    const createdLogs: any[] = [];
    const mockTx = {
      userAccount: {
        findUnique: vi.fn(async () => null),
      },
      auditLog: {
        create: vi.fn(async ({ data }: any) => {
          createdLogs.push(data);
          return data;
        }),
      },
    };

    const sys = await resolveAuditActorId(mockTx, SYSTEM_AUDIT_ACTOR);
    expect(sys).toEqual({ actorId: 'system', unknownClaim: null });
    expect(mockTx.userAccount.findUnique).not.toHaveBeenCalled();

    await writeRouteAuditLog({
      prisma: mockTx,
      actorId: 'usr_deleted_99',
      source: 'route:test',
      operation: 'test_op',
      targetType: 'Order',
      targetId: 'ord-1',
    });
    expect(createdLogs[0].actorId).toBe(SYSTEM_AUDIT_ACTOR);
    expect(createdLogs[0].detail.unknownActorClaim).toBe('usr_deleted_99');

    await writeFieldAuditDiff({
      prisma: mockTx,
      actorId: 'api',
      source: 'route:test',
      operation: 'diff_op',
      targetType: 'Relation',
      targetId: 'rel-1',
      before: { name: 'A' },
      after: { name: 'B' },
    });
    expect(createdLogs[1].actorId).toBe(SYSTEM_AUDIT_ACTOR);
    expect(createdLogs[1].detail.note).toContain('api');

    const relTx = {
      relation: {
        findUnique: vi.fn(async () => ({
          id: 'rel-1',
          name: 'Old',
          category: 'Customer',
          type: 'customer',
          isOrganization: true,
          deletedAt: null,
        })),
        update: vi.fn(async ({ data }: any) => ({
          id: 'rel-1',
          name: data.name ?? 'Old',
          category: 'Customer',
          type: 'customer',
        })),
      },
      entityReference: {
        findMany: vi.fn(async () => []),
        deleteMany: vi.fn(async () => ({})),
        createMany: vi.fn(async () => ({})),
      },
      entityLink: {
        findMany: vi.fn(async () => []),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      auditLog: { create: vi.fn(async ({ data }: any) => data) },
    };
    const relPrisma: any = {
      $transaction: async (fn: any) => fn(relTx),
      entityReference: relTx.entityReference,
      entityLink: relTx.entityLink,
    };
    const updRes = await updateRelation({ prisma: relPrisma, relationId: 'rel-1', input: { name: 'New' } });
    expect(updRes.ok).toBe(true);
    expect(relTx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ actorId: SYSTEM_AUDIT_ACTOR }) }),
    );
    const delRes = await deleteRelation({ prisma: relPrisma, relationId: 'rel-1' });
    expect(delRes.ok).toBe(true);
  });

  it('BS2-02 & BS2-03: loadTierRatio respects active/downgraded CustomerTier without resurrecting superseded discounts, and MOQ errors carry explicit HTTP statusCodes', async () => {
    const cfgSvc = createMoqConfigService({
      prisma: {
        moqThresholdConfig: {
          findFirst: vi.fn(async () => ({
            id: 'cfg-1',
            fabricDefaultMoq: 800,
            garmentDefaultMoq: 200,
            capsuleMoq: 20,
            isActive: true,
          })),
        },
        moqThresholdConfigHistory: {
          findMany: vi.fn(async ({ take }: any) => [{ take }]),
        },
      } as any,
    });

    const hist = await cfgSvc.listHistory({ limit: Number.NaN });
    expect(hist[0].take).toBe(50);

    await expect(cfgSvc.updateConfig({ userId: '' }, {} as any)).rejects.toMatchObject({
      code: 'SCOPE_DENIED',
      statusCode: 403,
    });
    await expect(
      cfgSvc.updateConfig({ userId: 'u1', roles: ['owner'] }, null as any),
    ).rejects.toMatchObject({
      code: 'MOQ_INVALID_VALUE',
      statusCode: 400,
    });

    const resSvc = createMoqResolutionService({
      prisma: {
        customerTier: {
          findFirst: vi.fn(async () => ({
            level: 'Standard',
            moqOverrideRatio: null,
            validUntil: null,
            deletedAt: null,
          })),
        },
        relation: { findFirst: vi.fn(async () => null) },
      } as any,
      configService: cfgSvc,
    });
    const resolved = await resSvc.resolveEffectiveMoq({
      businessLine: 'garment',
      customerRelationId: 'rel-downgraded',
    });
    expect(resolved.source).toBe('moq_config');
    expect(resolved.effectiveMoq).toBe(200);

    const expiredSvc = createMoqResolutionService({
      prisma: {
        customerTier: {
          findFirst: vi.fn(async () => ({
            level: 'Platinum',
            moqOverrideRatio: 0.5,
            validUntil: '2020-01-01',
            deletedAt: null,
          })),
        },
        relation: { findFirst: vi.fn(async () => null) },
      } as any,
      configService: cfgSvc,
    });
    const expiredRes = await expiredSvc.resolveEffectiveMoq({
      businessLine: 'garment',
      customerRelationId: 'rel-expired',
    });
    expect(expiredRes.source).toBe('moq_config');
    expect(expiredRes.effectiveMoq).toBe(200);

    await expect(
      buildActualMoqLines(
        {
          productAsset: {
            findMany: vi.fn(async () => {
              throw new Error('db down');
            }),
          },
        },
        [{ materialCode: 'SKU-1', quantity: 100 }],
        'fabric',
      ),
    ).rejects.toMatchObject({ code: 'MOQ_SOURCE_UNAVAILABLE', statusCode: 503 });
  });

  it('BS2-04: erpReadKeys includes collection, fxRevaluations, sibling shipments/orderLines, sources[].supplierId, and fileIds', () => {
    const state = makeBaseMistState();
    state.orders.push({ id: 'ord-a', code: 'SO-A' });
    state.orderLines.push({ id: 'ol-a1', orderId: 'ord-a' }, { id: 'ol-a2', orderId: 'ord-a' });
    state.fulfillment.shipments.push(
      { id: 'shp-1', lines: [{ orderId: 'ord-a', lineId: 'ol-a1' }] },
      { id: 'shp-2', lines: [{ orderId: 'ord-a', lineId: 'ol-a2' }] },
    );
    state.fulfillment.documents.push({ id: 'doc-1', shipmentId: 'shp-1', orderId: 'ord-a' });
    state.market.relations.push({ id: 'mrel-1', supplierId: 'sup-2' });

    const domKeys = erpReadKeys(state, {
      type: 'finance.domesticInvoice.issue',
      payload: { shipmentId: 'shp-1', fileIds: ['f-dom-1'] },
    } as any);
    expect(domKeys).toContainEqual(['k:fxRevaluations']);
    expect(domKeys).toContainEqual(['k:orders', 'i:ord-a']);
    expect(domKeys).toContainEqual(['k:orderLines', 'i:ol-a2']);
    expect(domKeys).toContainEqual(['k:files', 'i:f-dom-1']);

    const docKeys = erpReadKeys(state, {
      type: 'fulfillment.documents.issue',
      payload: { id: 'doc-1' },
    } as any);
    expect(docKeys).toContainEqual(['k:fxRevaluations']);
    expect(docKeys).toContainEqual(['k:orderLines', 'i:ol-a2']);
    expect(docKeys).toContainEqual(['k:fulfillment', 'k:shipments', 'i:shp-2']);

    const prodKeys = erpReadKeys(state, {
      type: 'market.product.save',
      payload: {
        id: 'prod-1',
        input: {
          sources: [{ supplierId: 'sup-2' }],
          fileIds: ['f-prod-1'],
        },
      },
    } as any);
    expect(prodKeys).toContainEqual(['k:market', 'k:products', 'i:prod-1']);
    expect(prodKeys).toContainEqual(['k:market', 'k:suppliers', 'i:sup-2']);
    expect(prodKeys).toContainEqual(['k:market', 'k:relations', 'i:mrel-1']);
    expect(prodKeys).toContainEqual(['k:files', 'i:f-prod-1']);
  });

  it('BS2-05: crmService enforces CAS 409 on concurrent updateCreditLimitStatus, 404 on missing contact, and strict input validation', async () => {
    const crm = createCrmService({
      $transaction: async (fn: any) =>
        fn({
          contact: { findFirst: vi.fn(async () => null) },
          creditLimit: {
            findUnique: vi.fn(async () => ({ id: 'cl-1', status: 'Active', deletedAt: null })),
            updateMany: vi.fn(async () => ({ count: 0 })),
          },
        }),
    } as any);

    await expect(crm.updateContact('missing-c', { name: 'X' }, 'u1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      statusCode: 404,
    });
    await expect(crm.deleteContact('missing-c', 'u1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      statusCode: 404,
    });
    await expect(crm.updateCreditLimitStatus('cl-1', 'Frozen', 'u1')).rejects.toMatchObject({
      code: 'CONFLICT',
      statusCode: 409,
    });
    await expect(
      crm.createFollowUp('rel-1', { type: 'InvalidType', content: 'hi', followUpAt: '2026-12-30' }, 'u1'),
    ).rejects.toMatchObject({
      code: 'CRM_VALIDATION_FAILED',
      statusCode: 400,
    });
    await expect(
      crm.createOpportunity('rel-1', { title: 'Deal', amount: true as any }, 'u1'),
    ).rejects.toMatchObject({
      code: 'CRM_VALIDATION_FAILED',
      statusCode: 400,
    });
    await expect(
      crm.createOpportunity('rel-1', { title: 'Deal', amount: 100, probability: 150 }, 'u1'),
    ).rejects.toMatchObject({
      code: 'CRM_VALIDATION_FAILED',
      statusCode: 400,
    });
    await expect(
      crm.assignCustomerTier('rel-1', { level: 'VIP', evaluatedAt: '2026-12-30', discountRate: 150 }, 'u1'),
    ).rejects.toMatchObject({
      code: 'CRM_VALIDATION_FAILED',
      statusCode: 400,
    });
  });

  it('BS2-06: systemConfigService clones cached JSON values to block cache poisoning, runs batchSet in a transaction, and rejects non-hex ciphertexts', async () => {
    const store = new Map<string, any>();
    let txCalls = 0;
    const mockPrisma: any = {
      $transaction: async (fn: any) => {
        txCalls += 1;
        return fn({
          $queryRaw: vi.fn(async () => []),
          systemConfig: mockPrisma.systemConfig,
          systemConfigHistory: { create: vi.fn(async () => ({})) },
        });
      },
      systemConfig: {
        findUnique: vi.fn(async ({ where }: any) => store.get(where.id) ?? null),
        upsert: vi.fn(async ({ where, create, update }: any) => {
          const prev = store.get(where.id);
          const next = prev ? { ...prev, ...update } : { ...create };
          store.set(where.id, next);
          return next;
        }),
      },
      systemConfigHistory: { create: vi.fn(async () => ({})) },
    };

    const svc = createSystemConfigService(mockPrisma);
    await svc.set('feature.flags', { beta: true }, { valueType: 'json' });
    expect(txCalls).toBe(1);

    const first = await svc.get('feature.flags');
    (first!.value as any).beta = false;
    const second = await svc.get('feature.flags');
    expect((second!.value as any).beta).toBe(true);

    const batchRes = await svc.batchSet([
      { key: 'k1', value: 'v1' },
      { key: 'k2', value: 'v2' },
    ]);
    expect(batchRes).toEqual({ created: 2, updated: 0 });
    expect(txCalls).toBe(2);

    store.set('global::sec.bad', {
      id: 'global::sec.bad',
      scope: 'global',
      key: 'sec.bad',
      group: 'sec',
      label: 'sec.bad',
      valueType: 'string',
      value: `${'zz'.repeat(12)}.abcd.${'00'.repeat(16)}`,
      encrypted: true,
      version: 1,
    });
    const bad = await svc.get('sec.bad');
    expect(bad?.value).toBeNull();
  });

  it('BS2-07 & BS2-08: orderMainApprovalService validates replaceAuthorityConfig input, and approval routing/create errors carry HTTP statusCodes without leaking 5xx SQL messages', async () => {
    const orderAppSvc = createOrderMainApprovalService({} as any);
    await expect(orderAppSvc.replaceAuthorityConfig(null as any)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      statusCode: 400,
    });
    await expect(
      orderAppSvc.replaceAuthorityConfig({ businessLine: 'invalid' as any, userIds: [], actorId: 'u1' }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      statusCode: 400,
    });
    await expect(
      orderAppSvc.replaceAuthorityConfig({ businessLine: 'fabric', userIds: [''] as any, actorId: 'u1' }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      statusCode: 400,
    });

    const routing = createApprovalRoutingService({
      prisma: {
        userAccount: { findFirst: vi.fn(async () => null) },
        userRole: { findMany: vi.fn(async () => []) },
      } as any,
    });
    await expect(routing.resolveReviewerByDepartment('missing-req')).rejects.toMatchObject({
      code: 'NO_REVIEWER_RESOLVED',
      statusCode: 409,
    });

    const createSvc = createApprovalCreateService({
      prisma: {
        approvalRequest: {
          findFirst: vi.fn(async () => {
            throw Object.assign(new Error('bad input'), { statusCode: 422 });
          }),
        },
      } as any,
      routingService: {
        resolveReviewerByDepartment: vi.fn(async () => ({
          reviewerId: 'rev-1',
          route: 'direct',
          departmentSnapshotId: 'd1',
        })),
      } as any,
    });
    await expect(
      createSvc.createBusinessApproval({
        actionType: 'order:main',
        targetType: 'Order',
        targetId: 'ord-1',
        requesterId: 'req-1',
        payload: {},
      }),
    ).rejects.toMatchObject({
      code: 'APPROVAL_CREATE_FAILED',
      statusCode: 422,
    });

    const dbFailSvc = createApprovalCreateService({
      prisma: {
        approvalRequest: {
          findFirst: vi.fn(async () => {
            throw new Error('SELECT * FROM "ApprovalRequest" SECRET_PG_DETAIL');
          }),
        },
      } as any,
      routingService: {
        resolveReviewerByDepartment: vi.fn(async () => ({
          reviewerId: 'rev-1',
          route: 'direct',
          departmentSnapshotId: 'd1',
        })),
      } as any,
    });
    await expect(
      dbFailSvc.createBusinessApproval({
        actionType: 'order:main',
        targetType: 'Order',
        targetId: 'ord-1',
        requesterId: 'req-1',
        payload: {},
      }),
    ).rejects.toSatisfy((err: any) => {
      return (
        err?.code === 'APPROVAL_CREATE_FAILED' &&
        err?.statusCode === 500 &&
        !String(err?.message).includes('SECRET_PG_DETAIL')
      );
    });
  });

  it('BS2-09 & BS2-10: shared command handlers reject non-plain-object payloads before mutating state and enforce MAX_PERIOD_CLOSES on close without blocking reopen', () => {
    const state = makeBaseMistState();
    delete (state.fulfillment as any).shippingPlans;
    delete (state as any).periodCloses;
    const ctx: any = {
      actorId: 'u-fin',
      actorName: '财务甲',
      now: '2026-12-30T10:00:00.000Z',
      id: () => 'id-1',
    };

    expect(() =>
      applyShippingPlanCommand(state, { type: 'fulfillment.shippingPlans.save', payload: null as any }, ctx),
    ).toThrow();
    expect((state.fulfillment as any).shippingPlans).toBeUndefined();

    expect(() => applyOrderSplitCommand(state as any, { type: 'order.split', payload: [] as any }, ctx)).toThrow();
    expect(() =>
      applyProductionIntake(state, { type: 'fulfillment.production.intake', payload: null as any }, ctx),
    ).toThrow();
    expect(() =>
      applyDocumentGeneration(state, { type: 'fulfillment.documents.generateCI', payload: [] as any } as any, ctx),
    ).toThrow();
    expect(() => applyPeriodClose(state as any, { type: 'finance.period.close', payload: null as any }, ctx)).toThrow();
    expect((state as any).periodCloses).toBeUndefined();

    (state as any).periodCloses = Array.from({ length: MAX_PERIOD_CLOSES }, (_, i) => ({
      month: i === MAX_PERIOD_CLOSES - 1 ? '2026-10' : '2020-01',
      closedAt: '2026-11-01T00:00:00.000Z',
      closedBy: '财务甲',
      note: 'ok',
      ...(i === MAX_PERIOD_CLOSES - 1
        ? {}
        : { reopened: { at: '2026-11-02T00:00:00.000Z', actor: '财务甲', reason: 'r' } }),
    }));
    expect(() =>
      applyPeriodClose(
        state as any,
        { type: 'finance.period.close', payload: { month: '2026-11', note: '结账核对完成' } },
        ctx,
      ),
    ).toThrow(/上限/);

    const reopenRes = applyPeriodClose(
      state as any,
      { type: 'finance.period.reopen', payload: { month: '2026-10', reason: '补登凭证反结账' } },
      ctx,
    );
    expect(reopenRes.id).toBe('2026-10');
  });
});
