import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRelationServiceV2 } from '../relations/relationServiceV2';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { createCrmService } from '../crm/crmService';
import { createCreditService } from '../credit/creditService';
import { erpReadKeys } from './repository';
import { normalizeTtsRequest, resetMeloCircuitForTesting, synthesizeMeloSpeech } from '../ai/tts';
import { createMistState, applyMistCommand, type MistContext } from '../shared/mistWorkspace';
import { applyMarketCommand } from '../shared/mistMarket';
import { applyAgentProposalCommand } from '../shared/mistAgentProposals';
import { applyClaimInventoryCommand } from '../shared/mistClaimInventory';
import { applyReportScheduleCommand } from '../shared/mistReportSchedules';
import { applySampleRequestCommand } from '../shared/mistSampleRequests';
import { applyInternalFabricCommand } from '../shared/mistInternalFabric';
import { applyClaimCoordinationCommand } from '../shared/mistClaimCoordination';
import { applyCrmCommand } from '../shared/mistCrm';
import { applyDevelopmentIncomingCommand } from '../shared/mistDevelopmentIncoming';
import { applyGarmentMaterial } from '../shared/mistGarmentMaterials';
import { applyGarmentTrimTask } from '../shared/mistGarmentTrimTasks';
import { applyRiskCommand } from '../shared/mistRisk';
import { applyStockOperation } from '../shared/mistStockOperations';
import { MistCommandError } from '../shared/mistWorkspacePure';

const originalTtsMaxChars = process.env.BAMBOOK_TTS_MAX_CHARS;
const originalMeloUrl = process.env.BAMBOOK_MELO_URL;

afterEach(() => {
  if (originalTtsMaxChars === undefined) delete process.env.BAMBOOK_TTS_MAX_CHARS;
  else process.env.BAMBOOK_TTS_MAX_CHARS = originalTtsMaxChars;
  if (originalMeloUrl === undefined) delete process.env.BAMBOOK_MELO_URL;
  else process.env.BAMBOOK_MELO_URL = originalMeloUrl;
  resetMeloCircuitForTesting();
  vi.restoreAllMocks();
});

function makeAdminToken(): any {
  return {
    userId: 'u-admin',
    username: 'admin_sim',
    role: 'admin',
    companyId: 'comp-sim',
  };
}

function makeMistCtx(): MistContext {
  let seq = 0;
  return {
    now: '2026-10-15T08:00:00.000Z',
    actorId: 'u-1',
    actorName: 'Sales Sim',
    id: () => `id-${++seq}`,
    can: () => true,
    members: [
      { id: 'u-1', name: 'Sales Sim', role: 'admin', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-2', name: 'Manager Sim', role: 'admin', active: true, groups: ['fabric', 'garment'] },
    ],
  };
}

describe('Wave BT2 — RelationV2 error sanitization & CAS, Market customer hold/archive guard, CustomerTier tie-break, erpReadKeys, TTS bounds, pagination & apply* guards', () => {
  it('BT2-01, BT2-04, BT2-05 & BT2-09: relationServiceV2 sanitizes raw DB errors, validates plain-object input, clamps NaN/float pagination, excludes ClosedWon/ClosedLost from activeOpportunities, and enforces stage CAS + audit + batch <= 200', async () => {
    const rawDbSecret = 'FATAL: password authentication failed for postgres at 10.24.88.9:5432 SELECT * FROM "Relation"';
    let lastRelationFindManyArgs: any = null;
    const auditCreates: any[] = [];
    let casCount = 1;

    const mockPrisma: any = {
      $transaction: async (fn: any) => (typeof fn === 'function' ? fn(mockPrisma) : Promise.all(fn)),
      userAccount: {
        findUnique: vi.fn(async () => ({
          id: 'u-admin',
          role: 'admin',
          status: 'active',
          primaryDeptId: null,
          roles: [{ roleId: 'role_super_admin', departmentId: null, department: null, role: { id: 'role_super_admin', permissions: [] } }],
        })),
        findFirst: vi.fn(async () => ({
          id: 'u-admin',
          role: 'admin',
          status: 'active',
          primaryDeptId: null,
          roles: [{ roleId: 'role_super_admin', departmentId: null, department: null, role: { id: 'role_super_admin', permissions: [] } }],
        })),
      },
      companyMember: {
        findFirst: vi.fn(async () => ({ id: 'cm-1', company: { status: 'active' } })),
      },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      userRole: { findMany: vi.fn(async () => [{ roleId: 'role_super_admin' }]) },
      userDepartment: { findMany: vi.fn(async () => []) },
      department: { findMany: vi.fn(async () => []) },
      role: { findMany: vi.fn(async () => []) },
      userRoleAssignment: { findMany: vi.fn(async () => []) },
      dataDictionary: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
      dataDictionaryEntry: { findMany: vi.fn(async () => []) },
      systemConfig: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
      teamMember: { findMany: vi.fn(async () => []) },
      teamDataGrant: { findMany: vi.fn(async () => []) },
      auditLog: {
        create: vi.fn(async (args: any) => {
          auditCreates.push(args);
          return { id: 'alog-1' };
        }),
      },
      relation: {
        findMany: vi.fn(async (args: any) => {
          lastRelationFindManyArgs = args;
          if (args?.where?.id?.in) {
            return args.where.id.in.map((id: string) => ({
              id,
              name: `Org ${id}`,
              category: 'Customer',
              stage: 'Lead',
              deletedAt: null,
            }));
          }
          return [];
        }),
        count: vi.fn(async () => 0),
        findFirst: vi.fn(async (args: any) => {
          if (args?.where?.id === 'rel-sql-boom') throw new Error(rawDbSecret);
          return {
            id: args?.where?.id || 'rel-1',
            code: 'CUS-0001',
            name: 'Sim Customer',
            category: 'Customer',
            stage: 'Lead',
            isOrganization: true,
            sensitivity: 'normal',
            ownerId: 'u-admin',
            salesRepIds: ['u-admin'],
            followedBy: ['u-admin'],
            createdBy: 'u-admin',
            deletedAt: null,
            contacts: [],
            creditLimits: [],
            followUpRecords: [],
            opportunities: [
              { id: 'op-1', title: 'Active Opp', stage: 'Proposal', amount: 1000 },
              { id: 'op-2', title: 'Won Opp', stage: 'ClosedWon', amount: 2000 },
              { id: 'op-3', title: 'Lost Opp', stage: 'ClosedLost', amount: 500 },
            ],
            customerTiers: [],
            factoryProfile: null,
          };
        }),
        findUnique: vi.fn(async (args: any) => ({
          id: args?.where?.id || 'rel-1',
          code: 'CUS-0001',
          name: 'Sim Customer',
          category: 'Customer',
          stage: 'Opportunity',
          isOrganization: true,
          sensitivity: 'normal',
          followedBy: ['u-admin'],
          createdBy: 'u-admin',
          deletedAt: null,
        })),
        updateMany: vi.fn(async () => ({ count: casCount })),
        update: vi.fn(async () => {
          throw new Error(rawDbSecret);
        }),
      },
      order: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
      invoice: {
        findMany: vi.fn(async () => []),
        aggregate: vi.fn(async () => ({ _sum: { amount: 0 }, _count: { _all: 0 } })),
      },
      paymentVoucher: {
        findMany: vi.fn(async () => []),
        aggregate: vi.fn(async () => ({ _sum: { amount: 0 }, _count: { _all: 0 } })),
      },
    };

    const svc = createRelationServiceV2(mockPrisma);
    const admin = makeAdminToken();

    await runWithCompanyContext('comp-sim', async () => {
      // Plain-object input guards on createRelation(actor, input) & updateRelation(actor, id, input)
      const badCreate = await svc.createRelation(admin, null as any);
      expect(badCreate.ok).toBe(false);
      expect(badCreate.error?.code).toBe('VALIDATION_FAILED');

      const badUpdate = await svc.updateRelation(admin, 'rel-1', [] as any);
      expect(badUpdate.ok).toBe(false);
      expect(badUpdate.error?.code).toBe('VALIDATION_FAILED');

      // Raw DB error sanitization on catch blocks (zero SQL/IP leak)
      const boomRes = await svc.deleteRelation(admin, 'rel-sql-boom');
      expect(boomRes.ok).toBe(false);
      expect(boomRes.error?.code).toBe('INTERNAL_ERROR');
      expect(boomRes.error?.message).not.toContain('postgres');
      expect(boomRes.error?.message).not.toContain('10.24.88.9');
      expect(boomRes.error?.message).not.toContain('SELECT');

      // Pagination NaN / float / negative clamping on listRelations(actor, filter)
      const pageRes = await svc.listRelations(admin, { limit: Number.NaN, offset: -7.8 });
      expect(pageRes.ok).toBe(true);
      expect(lastRelationFindManyArgs.take).toBe(50);
      expect(lastRelationFindManyArgs.skip).toBe(0);

      const floatPageRes = await svc.listRelations(admin, { limit: 25.9, offset: 4.7 });
      expect(floatPageRes.ok).toBe(true);
      expect(lastRelationFindManyArgs.take).toBe(25);
      expect(lastRelationFindManyArgs.skip).toBe(4);

      // get360View(actor, id) activeOpportunityCount must exclude BOTH ClosedWon and ClosedLost
      const viewRes = await svc.get360View(admin, 'rel-1');
      expect(viewRes.ok).toBe(true);
      expect(viewRes.data?.summary?.activeOpportunityCount).toBe(1);

      // batchChangeStage(actor, ids, newStage) validates array & <= 200 cap
      const nonArrBatch = await svc.batchChangeStage(admin, null as any, 'Customer');
      expect(nonArrBatch.ok).toBe(false);
      expect(nonArrBatch.error?.code).toBe('VALIDATION_FAILED');

      const oversizedIds = Array.from({ length: 201 }, (_, i) => `rel-${i}`);
      const overCapBatch = await svc.batchChangeStage(admin, oversizedIds, 'Customer');
      expect(overCapBatch.ok).toBe(false);
      expect(overCapBatch.error?.code).toBe('VALIDATION_FAILED');

      // changeStage(actor, id, newStage) uses updateMany CAS and writes route audit log
      const stageOk = await svc.changeStage(admin, 'rel-1', 'Opportunity');
      expect(stageOk.ok).toBe(true);
      expect(mockPrisma.relation.updateMany).toHaveBeenCalled();
      expect(auditCreates.length).toBeGreaterThanOrEqual(1);

      casCount = 0;
      const stageMiss = await svc.changeStage(admin, 'rel-1', 'Opportunity');
      expect(stageMiss.ok).toBe(false);
      expect(stageMiss.error?.code).toBe('NOT_FOUND');
    });
  });

  it('BT2-02: market.customer.update & customer.update block edits on archived relations and block credit/currency changes on held relations', () => {
    const ctx = makeMistCtx();
    const state = createMistState(ctx, 'empty');
    const created = applyMarketCommand(
      state,
      {
        type: 'market.customer.create',
        payload: {
          input: {
            name: '模拟纺织客户',
            country: 'US',
            city: 'LA',
            industry: 'Apparel',
            ownerId: 'u-1',
            grade: 'A',
            currency: 'USD',
            terms: 'T/T 30',
            incoterm: 'FOB',
            categories: '成衣',
            creditLimit: 20000,
            since: '2026-01-10',
          },
        },
      } as any,
      ctx,
    ) as { customerId: string; relationId: string };

    const rel = state.market.relations.find(r => r.id === created.relationId)!;

    // 1. Held customer: creditLimit or currency change is blocked with PRECONDITION, while city update still works
    rel.hold = { reason: '合规复核冻结', at: ctx.now, actor: 'Manager Sim' };
    expect(() =>
      applyMarketCommand(
        state,
        { type: 'market.customer.update', payload: { id: created.customerId, patch: { creditLimit: 50000 } } } as any,
        ctx,
      ),
    ).toThrowError(/冻结/);
    expect(() =>
      applyMistCommand(
        state,
        { type: 'customer.update', payload: { id: created.customerId, patch: { currency: 'EUR' } } } as any,
        ctx,
      ),
    ).toThrowError(/冻结/);

    applyMarketCommand(
      state,
      { type: 'market.customer.update', payload: { id: created.customerId, patch: { city: 'Seattle' } } } as any,
      ctx,
    );
    expect(state.customers.find(c => c.id === created.customerId)?.city).toBe('Seattle');

    // 2. Archived customer: ANY update via market.customer.update or customer.update is blocked
    rel.hold = null;
    rel.status = 'archived';
    expect(() =>
      applyMarketCommand(
        state,
        { type: 'market.customer.update', payload: { id: created.customerId, patch: { city: 'Boston' } } } as any,
        ctx,
      ),
    ).toThrowError(/停用/);
    expect(() =>
      applyMistCommand(
        state,
        { type: 'customer.update', payload: { id: created.customerId, patch: { name: '改名绕过' } } } as any,
        ctx,
      ),
    ).toThrowError(/停用/);
  });

  it('BT2-03: crmService.assignCustomerTier validates strict YYYY-MM-DD dates, validUntil >= evaluatedAt, moqOverrideRatio in (0, 1], and deterministic tie-breaker orderBy', async () => {
    let findFirstArgs: any = null;
    let findManyArgs: any = null;
    const createdTiers: any[] = [];
    const mockPrisma: any = {
      $transaction: async (fn: any) => fn(mockPrisma),
      userAccount: { findUnique: vi.fn(async () => ({ id: 'u-1' })) },
      auditLog: { create: vi.fn(async () => ({ id: 'alog-1' })) },
      customerTier: {
        updateMany: vi.fn(async () => ({ count: 1 })),
        create: vi.fn(async (args: any) => {
          createdTiers.push(args.data);
          return args.data;
        }),
        findFirst: vi.fn(async (args: any) => {
          findFirstArgs = args;
          return createdTiers[createdTiers.length - 1] ?? null;
        }),
        findMany: vi.fn(async (args: any) => {
          findManyArgs = args;
          return [...createdTiers].reverse();
        }),
      },
    };

    const crm = createCrmService(mockPrisma);

    await expect(
      crm.assignCustomerTier('rel-1', { level: 'Gold', evaluatedAt: '2026-02-30' }, 'u-1'),
    ).rejects.toThrow(/evaluatedAt/);

    await expect(
      crm.assignCustomerTier('rel-1', { level: 'Gold', evaluatedAt: '2026-10-15', validUntil: '2026-10-14' }, 'u-1'),
    ).rejects.toThrow(/validUntil/);

    await expect(
      crm.assignCustomerTier('rel-1', { level: 'Gold', evaluatedAt: '2026-10-15', moqOverrideRatio: 0 } as any, 'u-1'),
    ).rejects.toThrow(/moqOverrideRatio/);

    await expect(
      crm.assignCustomerTier('rel-1', { level: 'Gold', evaluatedAt: '2026-10-15', moqOverrideRatio: 1.2 } as any, 'u-1'),
    ).rejects.toThrow(/moqOverrideRatio/);

    const okTier = await crm.assignCustomerTier(
      'rel-1',
      { level: 'Silver', evaluatedAt: '2026-10-15', validUntil: '2026-12-31', moqOverrideRatio: 0.8 } as any,
      'u-1',
    );
    expect(okTier.level).toBe('Silver');
    expect(okTier.validUntil).toBe('2026-12-31');

    await crm.getActiveCustomerTier('rel-1');
    expect(findFirstArgs.orderBy).toEqual([{ evaluatedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }]);

    await crm.listCustomerTierHistory('rel-1');
    expect(findManyArgs.orderBy).toEqual([{ evaluatedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }]);
  });

  it('BT2-06 & BT2-07: erpReadKeys emits item-scoped keys for market commands (preserving concurrent contact.save across distinct customers) and fxRevaluations/periodCloses/serial keys for finance commands', () => {
    const ctx = makeMistCtx();
    const state = createMistState(ctx, 'demo');
    const [c0, c1] = state.customers;
    expect(c0 && c1 && c0.id !== c1.id).toBeTruthy();

    const overlap = (a: string[], b: string[]) => a.every((seg, idx) => idx >= b.length || b[idx] === seg);
    const anyOverlap = (setA: string[][], setB: string[][]) =>
      setA.some(a => setB.some(b => overlap(a, b) || overlap(b, a)));

    const contactKeys0 = erpReadKeys(state, {
      type: 'contact.save',
      payload: { customerId: c0.id, name: 'A', role: '', email: '', phone: '' },
    } as any);
    const contactKeys1 = erpReadKeys(state, {
      type: 'contact.save',
      payload: { customerId: c1.id, name: 'B', role: '', email: '', phone: '' },
    } as any);
    expect(contactKeys0).toContainEqual(['k:customers', 'i:' + c0.id]);
    expect(contactKeys1).toContainEqual(['k:customers', 'i:' + c1.id]);
    expect(anyOverlap(contactKeys0, contactKeys1)).toBe(false);

    state.market.products.push({
      id: 'prod-lb-1',
      sku: 'SKU-LB-1',
      name: '画册样衣',
      category: 'garment',
      status: 'active',
      season: 'SS27',
      supplierId: '',
      supplierCode: '',
      composition: 'Cotton',
      specification: 'M',
      color: 'Blue',
      specs: {},
      refPrice: '20',
      unit: '件',
      cost: '10',
      currency: 'USD',
      sourceDevId: '',
      sourceVersionId: '',
      fileIds: ['file-lb-img'],
      note: '',
      createdAt: ctx.now,
      updatedAt: ctx.now,
    });
    state.market.lookbooks.push({
      id: 'lb-1',
      name: 'SS27 Lookbook',
      customerId: c0.id,
      productIds: ['prod-lb-1'],
      status: 'Draft',
      preparedAt: null,
      snapshots: [],
      fileIds: ['file-lb-cover'],
      note: '',
      createdAt: ctx.now,
      updatedAt: ctx.now,
    });
    const lbKeys = erpReadKeys(state, { type: 'market.lookbook.status', payload: { id: 'lb-1', status: 'Prepared' } } as any);
    expect(lbKeys).toContainEqual(['k:market', 'k:lookbooks', 'i:lb-1']);
    expect(lbKeys).toContainEqual(['k:customers', 'i:' + c0.id]);
    expect(lbKeys).toContainEqual(['k:market', 'k:products', 'i:prod-lb-1']);
    expect(lbKeys).toContainEqual(['k:files', 'i:file-lb-img']);
    expect(lbKeys).toContainEqual(['k:files', 'i:file-lb-cover']);

    expect(erpReadKeys(state, { type: 'cost.expense.register', payload: { scope: 'order', orderIds: [] } } as any)).toEqual(
      expect.arrayContaining([['k:periodCloses'], ['k:orderCosts', 'k:expenses']]),
    );
    expect(erpReadKeys(state, { type: 'cost.expense.payable', payload: { id: 'exp-1' } } as any)).toEqual(
      expect.arrayContaining([['k:periodCloses'], ['k:fxRevaluations'], ['k:payables', 'k:bills']]),
    );
    expect(erpReadKeys(state, { type: 'funding.release', payload: { id: 'assign-1' } } as any)).toContainEqual(['k:periodCloses']);
    for (const type of [
      'finance.importReceipts',
      'platform.invoice.issue',
      'development.billing.issue',
      'opening.receivable.import',
      'opening.payable.import',
    ]) {
      expect(erpReadKeys(state, { type, payload: { id: 'x-1', devId: 'd-1' } } as any)).toContainEqual(['k:fxRevaluations']);
    }
  });

  it('BT2-08 & BT2-09: TTS guards MAX_TTS_CHARS against NaN/<=0 and releases reader locks cleanly; creditService.getCreditHistory clamps NaN/float pagination', async () => {
    process.env.BAMBOOK_TTS_MAX_CHARS = 'not-a-number';
    const longInput = '竹'.repeat(2500);
    expect(normalizeTtsRequest({ input: longInput }).input.length).toBe(2000);

    process.env.BAMBOOK_TTS_MAX_CHARS = '-50';
    expect(normalizeTtsRequest({ input: longInput }).input.length).toBe(2000);

    process.env.BAMBOOK_TTS_MAX_CHARS = '15';
    expect(normalizeTtsRequest({ input: longInput }).input.length).toBe(15);

    process.env.BAMBOOK_MELO_URL = 'http://127.0.0.1:19999';
    let released = false;
    const fakeStream = {
      getReader: () => ({
        closed: Promise.reject(new Error('aborted stream closed rejection')),
        read: async () => ({ done: false, value: new Uint8Array(6000).fill(65) }),
        cancel: async () => undefined,
        releaseLock: () => {
          released = true;
        },
      }),
    };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: false,
      status: 502,
      headers: new Headers({ 'content-length': '6000' }),
      body: fakeStream,
    } as any);

    await expect(synthesizeMeloSpeech({ input: '测试语音' })).rejects.toThrow(/Melo service failed: 502/);
    expect(released).toBe(true);

    // Credit history NaN & float pagination guard (single params object: { relationId, limit, offset })
    let historyFindManyArgs: any = null;
    const creditPrisma: any = {
      creditLimitHistory: {
        findMany: vi.fn(async (args: any) => {
          historyFindManyArgs = args;
          return [];
        }),
        count: vi.fn(async () => 0),
      },
    };
    const creditSvc = createCreditService({ prisma: creditPrisma } as any);
    const histRes1 = await creditSvc.getCreditHistory({ relationId: 'rel-1', limit: Number.NaN, offset: Number.NaN });
    expect(histRes1.ok).toBe(true);
    expect(historyFindManyArgs.take).toBe(100);
    expect(historyFindManyArgs.skip).toBe(0);

    const histRes2 = await creditSvc.getCreditHistory({ relationId: 'rel-1', limit: 18.9, offset: 3.7 });
    expect(histRes2.ok).toBe(true);
    expect(historyFindManyArgs.take).toBe(18);
    expect(historyFindManyArgs.skip).toBe(3);
  });

  it('BT2-10: all 12 shared apply*Command entrypoints reject null/missing/array payloads with MistCommandError(VALIDATION) before mutating state', () => {
    const ctx = makeMistCtx();
    const baseState = createMistState(ctx, 'empty');
    delete (baseState as any).agentProposals;
    delete (baseState as any).reportSchedules;
    delete (baseState as any).sampleRequests;
    delete (baseState as any).internalFabricAllocations;
    const snapshot = JSON.stringify(baseState);

    const invocations: Array<() => unknown> = [
      () => applyAgentProposalCommand(baseState, null as any, ctx),
      () => applyAgentProposalCommand(baseState, { type: 'agent.proposal.create', payload: [] } as any, ctx),
      () => applyClaimInventoryCommand(baseState, { type: 'fulfillment.claimInventory.receive', payload: null } as any, ctx),
      () => applyReportScheduleCommand(baseState, { type: 'report.schedule.save', payload: [] } as any, ctx),
      () => applySampleRequestCommand(baseState, { type: 'sample.request.save', payload: null } as any, ctx),
      () => applyInternalFabricCommand(baseState, { type: 'order.fabric.allocate', payload: 'bad' } as any, ctx),
      () => applyClaimCoordinationCommand(baseState, [], { type: 'platform.claim.notify', payload: [] } as any, ctx),
      () => applyCrmCommand(baseState, { type: 'crm.followUp.save', payload: null } as any, ctx),
      () => applyDevelopmentIncomingCommand(baseState, { type: 'development.incoming.receive', payload: [] } as any, ctx),
      () => applyGarmentMaterial(baseState, { type: 'development.material.add', payload: null } as any, ctx),
      () => applyGarmentTrimTask(baseState, { type: 'development.trimTask.save', payload: [] } as any, ctx),
      () => applyRiskCommand(baseState, [], { type: 'platform.risk.save', payload: null } as any, ctx),
      () => applyStockOperation(baseState, { type: 'fulfillment.stock.reserve', payload: [] } as any, ctx),
    ];

    for (const run of invocations) {
      let caught: unknown;
      try {
        run();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(MistCommandError);
      expect((caught as MistCommandError).code).toBe('VALIDATION');
    }
    expect(JSON.stringify(baseState)).toBe(snapshot);
  });
});
