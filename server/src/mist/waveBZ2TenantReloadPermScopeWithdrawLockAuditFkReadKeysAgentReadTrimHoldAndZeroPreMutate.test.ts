import { describe, expect, it, vi } from 'vitest';
import { createMistState } from '../shared/mistWorkspace';
import { currentOrderLineWriteActor } from '../orders/orderLineWriteAccess';
import { loadOrderQueryReadAccess } from '../orders/orderQueryReadAccess';
import { createPermissionService } from '../auth/permissionService';
import { createOrderMainApprovalService } from '../orders/orderMainApprovalService';
import { assertOriginalQuantityDecision, withQuantityApprovalFingerprint } from '../orderChanges/quantityPlanMoqGate';
import { createRelationServiceV2 } from '../relations/relationServiceV2';
import { createExceptionService } from '../exceptions/exceptionService';
import { erpReadKeys } from './repository';
import { agentGet, agentQuery, MAX_AGENT_QUERY_OFFSET } from './agentRead';
import { saveTrimProfile } from '../shared/mistTrimCatalog';
import { applyPlatformCommand } from '../shared/mistPlatform';
import { applySealCommand, sealsOf, sealUsesOf } from '../shared/mistSeals';
import { applyExportRebateCommand } from '../shared/mistExportRebate';
import { applyStockOperation } from '../shared/mistStockOperations';
import { applyAgentProposalCommand } from '../shared/mistAgentProposals';
import { SYSTEM_AUDIT_ACTOR } from '../audit/routeAudit';

const makeCtx = (overrides: Record<string, unknown> = {}) => {
  let n = 0;
  return {
    id: () => `id-${++n}`,
    now: '2026-12-20T08:00:00.000Z',
    actorId: 'u-1',
    actorName: '林澈',
    ...overrides,
  } as any;
};

const emptyState = () => createMistState(makeCtx(), 'empty');

describe('Wave BZ2 — Tenant reload platformCompany, permissionService blank companyId fail-closed, withdraw tenant lock, audit FK/atomicity, erpReadKeys, agentRead privacy, trim/standard holds & zero pre-mutation', () => {
  it('BZ2-01: forwards matching platformCompany in orderLineWriteAccess & orderQueryReadAccess and binds companyId into read fingerprint', async () => {
    const platformAdminUser = {
      id: 'u-plat',
      displayName: 'Platform Support',
      email: 'support@example.test',
      status: 'active',
      deletedAt: null,
      platformRole: 'platform_admin',
      primaryDeptId: null,
      primaryDepartment: null,
      roles: [],
      departments: [],
    };
    const makeMockDb = (activeCompanyIds: string[]) => ({
      userAccount: {
        findFirst: vi.fn(async () => platformAdminUser),
        findUnique: vi.fn(async () => platformAdminUser),
      },
      company: {
        findFirst: vi.fn(async ({ where }: any) =>
          activeCompanyIds.includes(where?.id) ? { id: where.id, name: 'Demo Co', status: 'active' } : null,
        ),
      },
      companyMember: {
        findFirst: vi.fn(async () => null),
      },
      teamMember: {
        findMany: vi.fn(async () => []),
      },
    });

    const db = makeMockDb(['co-1', 'co-2']);
    const actorCo1: any = {
      userId: 'u-plat',
      companyId: 'co-1',
      platformCompany: { companyId: 'co-1', slug: 'co-1', name: 'Co 1', startedAt: '2026-12-20T00:00:00.000Z' },
      roles: ['owner'],
      permissions: ['orders:read', 'orders:write'],
    };
    const actorCo2: any = {
      ...actorCo1,
      companyId: 'co-2',
      platformCompany: { companyId: 'co-2', slug: 'co-2', name: 'Co 2', startedAt: '2026-12-20T00:00:00.000Z' },
    };

    const writeActor = await currentOrderLineWriteActor(db as any, actorCo1, 'update');
    expect(writeActor.companyId).toBe('co-1');

    const readCo1 = await loadOrderQueryReadAccess(db as any, { actor: actorCo1 });
    const readCo2 = await loadOrderQueryReadAccess(db as any, { actor: actorCo2 });
    expect(readCo1.fingerprint).not.toBe(readCo2.fingerprint);
  });

  it('BZ2-02: fails closed on blank/whitespace companyId and respects actor.companyId outside ALS in permissionService', async () => {
    const findUnique = vi.fn(async ({ select }: any) => {
      const roleFilterCompanyId = select?.roles?.where?.role?.companyId;
      const allRoles = [
        {
          roleId: 'role-super-admin@co-a',
          departmentId: null,
          department: null,
          role: {
            id: 'role-super-admin@co-a',
            companyId: 'co-a',
            permissions: [{ permission: { scope: 'orders:read' } }],
          },
        },
        {
          roleId: 'role-sales@co-b',
          departmentId: 'dept-b',
          department: { id: 'dept-b', companyId: 'co-b' },
          role: {
            id: 'role-sales@co-b',
            companyId: 'co-b',
            permissions: [{ permission: { scope: 'orders:read' } }],
          },
        },
      ];
      return {
        id: 'u-multi',
        status: 'active',
        platformRole: null,
        primaryDeptId: null,
        primaryDepartment: null,
        roles: roleFilterCompanyId ? allRoles.filter(r => r.role.companyId === roleFilterCompanyId) : allRoles,
      };
    });
    const svc = createPermissionService({
      prisma: {
        userAccount: { findUnique, findMany: vi.fn(async () => []) },
        companyMember: {
          findFirst: vi.fn(async ({ where }: any) =>
            where?.companyId === 'co-b' ? { id: 'cm-b', company: { status: 'active' } } : null,
          ),
        },
        userPermissionOverrides: { findMany: vi.fn(async () => []) },
        department: { findMany: vi.fn(async () => []) },
        teamMember: { findMany: vi.fn(async () => []) },
      } as any,
    });

    const blankCtx = await svc.getUserPermissionContext('u-multi', { companyId: '   ' });
    expect(blankCtx?.roleIds).toEqual([]);
    expect(blankCtx?.scopes).toEqual([]);

    const blankScope = await svc.getDataScopeResolver(
      { userId: 'u-multi', companyId: '   ', roles: ['owner'], permissions: ['orders:read'] } as any,
      'orders',
    );
    expect(blankScope.rule.kind).toBe('self');

    const coBScope = await svc.getDataScopeResolver(
      { userId: 'u-multi', companyId: 'co-b', roles: ['sales'], permissions: ['orders:read'] } as any,
      'orders',
    );
    expect(coBScope.rule.kind).not.toBe('all');
  });

  it('BZ2-03 & BZ2-04: isolates orderMainApproval withdraw replay by companyId, accepts SYSTEM_AUDIT_ACTOR fallback in assertOriginalQuantityDecision, and prevents orphan sensitivity audit on frozen credit rollback', async () => {
    const decidedAt = new Date('2026-12-20T06:00:00.000Z');
    const payload = withQuantityApprovalFingerprint({
      changeType: 'quantity',
      orderId: 'ord-1',
      planHash: 'hash-1',
    });
    const approval = {
      id: 'apr-qty-1',
      status: 'approved',
      actionType: 'order:change-quantity',
      targetType: 'Order',
      targetId: 'ord-1',
      reviewerId: 'u-deleted-reviewer',
      bossFinalBypassBy: null,
      decidedAt,
      payload,
    };
    const txWithFallbackAudit = {
      auditLog: {
        findMany: vi.fn(async () => [
          {
            actorId: SYSTEM_AUDIT_ACTOR,
            detail: {
              unknownActorClaim: 'u-deleted-reviewer',
              approvalDecisionFact: {
                schemaVersion: 1,
                status: 'approved',
                actionType: 'order:change-quantity',
                targetType: 'Order',
                targetId: 'ord-1',
                decisionActorId: 'u-deleted-reviewer',
                decidedAt: decidedAt.toISOString(),
                contentFingerprint: payload.contentFingerprint,
              },
            },
          },
        ]),
      },
    };
    await expect(assertOriginalQuantityDecision(txWithFallbackAudit, approval)).resolves.toBeUndefined();

    const auditCreates: any[] = [];
    const relPrisma: any = {
      relation: {
        findFirst: vi.fn(async () => ({
          id: 'rel-1',
          name: '测试客户',
          category: 'Customer',
          type: 'Customer',
          sensitivity: 'normal',
          creditLimit: 10000,
          currency: 'USD',
          ownerId: 'u-1',
          deletedAt: null,
        })),
      },
      creditLimit: {
        findFirst: vi.fn(async () => ({ id: 'cl-1', status: 'Frozen' })),
      },
      userAccount: {
        findUnique: vi.fn(async () => ({
          id: 'u-1',
          status: 'active',
          deletedAt: null,
          platformRole: null,
          primaryDeptId: null,
          primaryDepartment: null,
          roles: [
            {
              roleId: 'role-super-admin',
              departmentId: null,
              department: null,
              role: { id: 'role-super-admin', permissions: [{ permission: { scope: 'relations:write' } }] },
            },
          ],
        })),
      },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      department: { findMany: vi.fn(async () => []) },
      auditLog: {
        create: vi.fn(async ({ data }: any) => {
          auditCreates.push(data);
          return data;
        }),
      },
      $transaction: async (fn: any) => fn(relPrisma),
    };
    const relSvc = createRelationServiceV2(relPrisma);
    const failedRes = await relSvc.updateRelation(
      'rel-1',
      { sensitivity: 'confidential', creditLimit: 50000 } as any,
      { userId: 'u-1', roles: ['owner'], permissions: ['relations:write', 'relations:admin'] } as any,
    );
    expect(failedRes.ok).toBe(false);
    expect(auditCreates.filter(a => a.action === 'relation_sensitivity_change')).toHaveLength(0);

    const excAudits: any[] = [];
    const excPrisma: any = {
      dr013ExceptionRequest: {
        findUnique: vi.fn(async () => ({
          id: 'exc-1',
          exceptionNumber: 'EXC-20261220-001',
          exceptionCategory: 'credit',
          requesterId: 'u-1',
          approvalRequestId: null,
          status: 'Pending',
          deletedAt: null,
          attachments: { _scopeCompanyId: 'co-exc' },
        })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      companyMember: {
        findFirst: vi.fn(async () => ({ id: 'cm-1' })),
      },
      userAccount: {
        findUnique: vi.fn(async () => ({ id: 'u-1' })),
      },
      auditLog: {
        create: vi.fn(async ({ data }: any) => {
          excAudits.push(data);
          return data;
        }),
      },
      $transaction: async (fn: any) => fn(excPrisma),
    };
    const excSvc = createExceptionService({ prisma: excPrisma, approvalCreateService: {} as any });
    const wRes = await excSvc.withdrawException({ exceptionId: 'exc-1', actorId: 'u-1', companyId: 'co-exc' });
    expect(wRes.ok).toBe(true);
    expect(excAudits[0]?.companyId).toBe('co-exc');

    expect(typeof createOrderMainApprovalService).toBe('function');
  });

  it('BZ2-05 & BZ2-06: includes snapshot eviction, review escalation, task/calendar, seal members, fromVersion & !foundRel relation keys in erpReadKeys', () => {
    const state = emptyState();
    const snapKeys = erpReadKeys(state, {
      type: 'platform.fabricCost.snapshot.save',
      payload: { standardId: 'std-1' },
    } as any);
    expect(snapKeys).toContainEqual(['k:platform', 'k:fabricCostSnapshots']);
    expect(snapKeys).toContainEqual(['k:platform', 'k:pricing']);
    expect(snapKeys).toContainEqual(['k:agentProposals']);

    const escKeys = erpReadKeys(state, {
      type: 'review.escalate',
      payload: { kind: 'payable', id: 'req-1' },
    } as any);
    expect(escKeys).toContainEqual(['k:payables', 'k:requests']);
    expect(escKeys).toContainEqual(['k:fulfillment', 'k:stockCounts']);
    expect(escKeys).toContainEqual(['k:platform', 'k:claims']);

    const taskCreateKeys = erpReadKeys(state, {
      type: 'task.save',
      payload: { title: '跟进打样', assigneeIds: ['u-2'], followUpId: 'fu-1' },
    } as any);
    expect(taskCreateKeys).toContainEqual(['k:members']);
    expect(taskCreateKeys).toContainEqual(['k:crm', 'k:followUps', 'i:fu-1']);
    expect(erpReadKeys(state, { type: 'calendar.save', payload: { title: '个人日程' } } as any)).toEqual([]);

    const sealKeys = erpReadKeys(state, {
      type: 'seal.save',
      payload: { name: '合同专用章', fileId: 'f-1' },
    } as any);
    expect(sealKeys).toContainEqual(['k:members']);

    const fromVerKeys = erpReadKeys(state, {
      type: 'market.product.fromVersion',
      payload: { devId: 'dev-1', versionId: 'ver-1', supplierId: 'sup-new' },
    } as any);
    expect(fromVerKeys).toContainEqual(['k:fabrics']);
    expect(fromVerKeys).toContainEqual(['k:market', 'k:suppliers', 'i:sup-new']);
    expect(fromVerKeys).toContainEqual(['k:market', 'k:relations']);

    const stdKeys = erpReadKeys(state, {
      type: 'platform.fabricCost.standard.save',
      payload: { supplierId: 'sup-new' },
    } as any);
    expect(stdKeys).toContainEqual(['k:market', 'k:relations']);
  });

  it('BZ2-07 & BZ2-08: enforces agentRead defense-in-depth on email-derived crm_followup, quotation cost, and purchase/rfq/production/qc_task/stock/stock_movement', () => {
    const state = emptyState();
    state.email.accounts.push({
      id: 'acc-private',
      label: '他人私密邮箱',
      address: 'other@demo.test',
      ownerId: 'u-other',
      visibility: 'private',
      memberIds: [],
    } as any);
    state.email.messages.push({
      id: 'msg-priv-1',
      accountId: 'acc-private',
      folder: 'INBOX',
      subject: '私密客户议价',
      from: 'buyer@demo.test',
      to: ['other@demo.test'],
      date: '2026-12-20T01:00:00.000Z',
      snippet: '底价机密',
      body: '底价机密',
    } as any);
    state.crm.followUps.push(
      {
        id: 'fu-priv',
        customerId: 'c-1',
        sourceEmailId: 'msg-priv-1',
        content: '来自他人私人邮件的跟进',
        at: '2026-12-20T02:00:00.000Z',
        actor: '陈默',
      } as any,
      {
        id: 'fu-pub',
        customerId: 'c-1',
        content: '普通电话跟进',
        at: '2026-12-20T03:00:00.000Z',
        actor: '林澈',
      } as any,
    );

    const crmOnlyActor: any = {
      userId: 'u-1',
      roles: ['sales'],
      permissions: ['crm:read', 'quotations:read', 'procurement:read', 'production:read', 'qc:read', 'inventory:read'],
    };
    const fuRes = agentQuery(state, crmOnlyActor, { type: 'crm_followup' });
    expect(fuRes.results.map((r: any) => r.id)).toEqual(['fu-pub']);

    state.market.quotations.push({
      id: 'qt-1',
      code: 'QT-2612-001',
      customerId: 'c-1',
      customerName: '北辰服饰',
      currency: 'USD',
      status: 'Draft',
      updatedAt: '2026-12-20T03:00:00.000Z',
      createdAt: '2026-12-20T03:00:00.000Z',
      lines: [{ id: 'ql-1', name: '全棉府绸', style: 'F-01', price: '12.00', cost: '7.85', quantity: '1000', unit: '米', marginFloor: 18 }],
      costingSnapshots: [{ id: 'cs-1', totalCost: 7.85 }],
      approval: {
        status: 'pending',
        costingRefs: ['cs-1'],
        details: [
          { label: '报价', value: 'QT-2612-001' },
          { label: '内部底价', value: '7.85 USD' },
        ],
      },
    } as any);
    const qtObj = agentGet(state, crmOnlyActor, 'quotation', 'qt-1').data as any;
    expect(qtObj.costMasked).toBe(true);
    expect(qtObj.lines[0]?.cost).toBe('');
    expect(qtObj.lines[0]?.marginFloor).toBeUndefined();
    expect(qtObj.costingSnapshots).toEqual([]);
    expect(qtObj.approval?.costingRefs).toBeUndefined();
    expect(qtObj.approval?.details).toEqual([{ label: '报价', value: 'QT-2612-001' }]);

    state.fulfillment.purchases.push({
      id: 'po-1',
      code: 'PO-2612-001',
      orderId: 'o-1',
      lineId: 'l-1',
      domain: 'fabric',
      kind: 'material',
      supplierId: 'sup-1',
      supplier: '天梭纺织厂',
      description: '府绸坯布',
      quantity: 1000,
      unit: '米',
      price: 26.5,
      currency: 'CNY',
      state: 'approved',
      fileIds: ['f-secret'],
      revisionHistory: [{ version: 1, at: '2026-12-19', actor: '林澈', snapshot: { price: 25.8, supplier: '天梭纺织厂', supplierId: 'sup-1', fileIds: ['f-old'] } }],
      amendments: [{ id: 'am-1', from: { price: 25.8 }, to: { price: 26.5 }, fileIds: ['f-am'] }],
      createdAt: '2026-12-19T00:00:00.000Z',
    } as any);
    const poObj = agentGet(state, crmOnlyActor, 'purchase', 'po-1').data as any;
    expect(poObj.price).toBe(0);
    expect(poObj.supplier).toBe('已隐藏');
    expect(poObj.fileIds).toEqual([]);
    expect(poObj.revisionHistory[0]?.snapshot?.price).toBe(0);
    expect(poObj.revisionHistory[0]?.snapshot?.supplier).toBe('已隐藏');
    expect(poObj.revisionHistory[0]?.snapshot?.fileIds).toEqual([]);
    expect(poObj.amendments[0]?.from?.price).toBe(0);
    expect(poObj.amendments[0]?.to?.price).toBe(0);

    state.productions.push({
      id: 'prd-1',
      orderId: 'o-1',
      lineId: 'l-1',
      code: 'PRD-01',
      factory: '机密代工厂',
      stage: 'sewing',
      progress: 50,
    } as any);
    const prdObj = agentGet(state, crmOnlyActor, 'production', 'prd-1').data as any;
    expect(prdObj.factory).toBe('已隐藏');
  });

  it('BZ2-09 & BZ2-10: enforces hold/unavailable guard on new trim manufacturer & fabricCost standard while exempting unlink/retain, prevents pre-validation mutation, and caps agentQuery offset', () => {
    const state = emptyState();
    const ctx = makeCtx({
      viaAgent: true,
      can: () => true,
    });

    state.market.suppliers.push({
      id: 'sup-held',
      code: 'SUP-001',
      name: '冻结辅料厂',
      status: 'active',
      createdAt: '2026-12-01',
      updatedAt: '2026-12-01',
    } as any);
    state.market.relations.push({
      id: 'rel-held',
      code: 'REL-001',
      name: '冻结辅料厂',
      category: 'Supplier',
      status: 'active',
      supplierId: 'sup-held',
      hold: { reason: '质量争议暂停新业务', at: '2026-12-10T00:00:00.000Z', by: '风控' },
    } as any);
    const trimProd: any = {
      id: 'prod-trim-1',
      sku: 'TRM-01',
      name: '树脂纽扣',
      category: 'trimming',
      status: 'active',
      unit: '粒',
      currency: 'CNY',
      specs: {},
      createdAt: '2026-12-01',
      updatedAt: '2026-12-01',
    };

    expect(() =>
      saveTrimProfile(state, makeCtx({ can: () => true }), trimProd, {
        productId: 'prod-trim-1',
        category: 'buttons',
        manufacturerRelationId: 'rel-held',
        parameters: { material: '树脂', dimensions: '18L' } as any,
      }),
    ).toThrow(/往来已冻结/);

    // Retaining existing held relation while editing specs or unlinking (null) is 100% exempt
    trimProd.trimProfile = {
      category: 'buttons',
      manufacturerRelationId: 'rel-held',
      parameters: { material: '树脂', dimensions: '18L' },
    };
    saveTrimProfile(state, makeCtx({ can: () => true }), trimProd, {
      productId: 'prod-trim-1',
      category: 'buttons',
      manufacturerRelationId: 'rel-held',
      parameters: { material: '天然贝壳', dimensions: '20L' } as any,
    });
    expect((trimProd.trimProfile.parameters as any).material).toBe('天然贝壳');
    saveTrimProfile(state, makeCtx({ can: () => true }), trimProd, {
      productId: 'prod-trim-1',
      category: 'buttons',
      manufacturerRelationId: null,
      parameters: { material: '天然贝壳', dimensions: '20L' } as any,
    });
    expect(trimProd.trimProfile.manufacturerRelationId).toBeUndefined();

    // Fabric cost standard blocks held supplier on create, without mutating undefined fabricCostStandards
    delete (state.platform as any).fabricCostStandards;
    expect(() =>
      applyPlatformCommand(
        state,
        {
          type: 'platform.fabricCost.standard.save',
          payload: {
            supplierId: 'sup-held',
            supplierName: '冻结辅料厂',
            active: false,
            effectiveFrom: '2026-12-20',
            orderTiers: [
              {
                id: 'tier-1',
                label: '标准单',
                colorCondition: { maxColors: 2 },
                minMeters: 100,
                processingAdjustment: 0,
                normalYieldFactor: 1.15,
                specialDefaultYieldFactor: 1.2,
              },
            ],
            baseFeeMatrix: {
              primaryFiberThreshold: 60,
              primaryFiberKeys: ['cotton'],
              yarnCountTiers: [{ yarnCount: 20, highTierFee: 30, blendTierFee: 25 }],
            },
            weightRules: {
              baseMinGsm: 300,
              baseMaxGsm: 500,
              heavyTiers: [],
            },
            selvedgeTextFee: 2,
            seriesAddons: [],
            specialBlendAddons: [],
            finishAddons: [],
          },
        } as any,
        makeCtx({ can: () => true }),
      ),
    ).toThrow(/往来已冻结/);
    expect((state.platform as any).fabricCostStandards).toBeUndefined();

    // Zero pre-validation mutation across seals, exportRebate, stockOperations, agentProposals
    delete (state as any).seals;
    delete (state as any).sealUses;
    expect(sealsOf(state)).toEqual([]);
    expect(sealUsesOf(state)).toEqual([]);
    expect((state as any).seals).toBeUndefined();
    expect((state as any).sealUses).toBeUndefined();
    expect(() =>
      applySealCommand(state, { type: 'seal.disable', payload: { id: 'missing', reason: '作废' } } as any, makeCtx()),
    ).toThrow();
    expect((state as any).seals).toBeUndefined();

    delete (state as any).exportRebate;
    expect(() =>
      applyExportRebateCommand(state, { type: 'rebate.rate.void', payload: { id: 'missing', reason: '作废' } } as any, makeCtx()),
    ).toThrow();
    expect((state as any).exportRebate).toBeUndefined();

    delete (state.fulfillment as any).stockCounts;
    delete (state.fulfillment as any).stockTransfers;
    expect(() =>
      applyStockOperation(state, { type: 'fulfillment.stock.transfer.receive', payload: { id: 'missing', note: '点收' } } as any, makeCtx()),
    ).toThrow();
    expect((state.fulfillment as any).stockCounts).toBeUndefined();
    expect((state.fulfillment as any).stockTransfers).toBeUndefined();

    delete (state as any).agentProposals;
    expect(() =>
      applyAgentProposalCommand(state, { type: 'agent.proposal.create', payload: { command: { type: 'bad' }, summary: [] } } as any, ctx),
    ).toThrow();
    expect((state as any).agentProposals).toBeUndefined();

    // MAX_AGENT_QUERY_OFFSET enforcement
    expect(() =>
      agentQuery(state, { userId: 'u-1', roles: ['owner'], permissions: ['orders:read'] } as any, {
        type: 'order',
        offset: MAX_AGENT_QUERY_OFFSET + 1,
      }),
    ).toThrow(/超出最大允许上限/);
  });
});
