import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { TokenPayload } from '../auth/service';
import { createMistState, type MistContext } from '../shared/mistWorkspace';
import * as workspaceContract from '../shared/mistWorkspace';
import {
  applyDevelopmentTaskEnd,
  applyDevelopmentTaskReopen,
} from '../shared/mistDevelopmentTaskLifecycle';
import { projectState } from './access';
import {
  developmentNoticeFileIds,
  garmentTrimNoticeFileIds,
  restrictedSensitiveFiles,
  sensitiveOriginalFileIds,
} from './filePrivacy';
import { erpReadKeys, MistRepository } from './repository';
import { MemoryMistDatabase, testActor, testAuthority } from './__tests__/support';
import { createExceptionService, EXCEPTION_STATUS } from '../exceptions/exceptionService';
import { createCrmService, CrmValidationError } from '../crm/crmService';
import {
  assertPlannedMoqRequestFact,
  requireProposedPlanMoq,
} from '../orderChanges/quantityPlanMoqGate';
import { createRelationServiceV2 } from '../relations/relationServiceV2';
import { SYSTEM_AUDIT_ACTOR } from '../audit/routeAudit';
import {
  createMoqValidationService,
  MOQ_INVALID_VALUE,
  MOQ_ORDER_NOT_FOUND,
} from '../moq/moqValidationService';
import { MOQ_SCOPE_DENIED } from '../moq/moqConfigService';

const NOW = '2026-10-20T09:00:00.000Z';
function makeCtx(actorId = 'u-owner', actorName = 'Owner'): MistContext {
  let seq = 1;
  return {
    id: (prefix = 'id') => `${prefix}-br2-${seq++}`,
    now: NOW,
    actorId,
    actorName,
    members: [
      { id: 'u-owner', name: 'Owner', groups: ['fabric', 'garment'] },
      { id: 'u-sales', name: 'Sales', groups: ['garment'] },
    ],
  };
}
const emptyFactory = () => createMistState(makeCtx(), 'empty');

describe('Wave BR2: DevNotice/Version/Procurement/Production/QC/Payable supplier masking, Exception multi-tenant isolation, CRM stage CAS & deletedAt/audit guards, MOQ audit FK & override gates, Rebate readKeys & payload plain-record guards', () => {
  it('BR2-01 [P0]: filePrivacy denies developmentNoticeFileIds without suppliers:read and projectState masks versions, rounds, notices, stages, and task lifecycle factory identity', () => {
    const state = createMistState(makeCtx(), 'empty');
    const facA = '宏泰成衣打样厂';
    const facB = '锦绣印染工坊';
    state.files.push(
      { id: 'f-dev-notice-1', name: '服装开发通知单-N01.pdf', mimeType: 'application/pdf', size: 512, storageKey: 'k/dn1', sha256: 'a'.repeat(64), createdAt: NOW },
      { id: 'f-trim-notice-1', name: '辅料开发通知单-T01.pdf', mimeType: 'application/pdf', size: 512, storageKey: 'k/tn1', sha256: 'b'.repeat(64), createdAt: NOW },
    );
    state.devs.push({
      id: 'dev-1', code: 'DEV-001', name: '双面呢大衣', style: 'ST-01', stage: 1, state: '打样中', tone: 'accent',
      customerId: '', customer: '', versionIds: ['ver-1'], fileIds: [],
      values: {
        name: '双面呢大衣', style: 'ST-01', factories: [facA],
        stages: [{ id: 'st-1', name: '成衣缝制', factoryId: 'sup-a', factory: facA, output: `${facA} 出样`, handoff: `交 ${facB}` }],
      } as any,
      closure: {
        id: 'cl-1', kind: 'closed', reason: '结案', at: NOW, by: 'Owner', byId: 'u-owner',
        taskResolutions: [{ versionId: 'ver-1', label: 'R1-A-1', factoryId: 'sup-a', factory: facA, kind: 'completed', reason: `${facA} 已完成` }],
      } as any,
      trimTasks: [{
        id: 'tt-1', code: 'TRM-01', supplierId: 'sup-b', supplierName: facB, contact: '张经理',
        notices: [{ id: 'tn-1', fileId: 'f-trim-notice-1', snapshot: { supplier: facB, contact: '张经理' } }],
      }] as any,
    } as any);
    state.rounds.push({
      id: 'rnd-1', devId: 'dev-1', number: 1, factoryIds: ['sup-a', 'sup-b'], fileIds: [],
      stages: [{ id: 'rst-1', name: '印染', factoryId: 'sup-b', factory: facB, output: `${facB} 色卡`, handoff: `送 ${facA}` }],
    } as any);
    state.versions.push({
      id: 'ver-1', devId: 'dev-1', roundId: 'rnd-1', label: 'R1-A-1', factoryId: 'sup-a', factory: facA,
      fileIds: [],
      stages: [{ id: 'vst-1', name: '缝制', factoryId: 'sup-a', factory: facA, output: `${facA} 样衣`, handoff: '' }],
      notices: [{
        id: 'dn-1', versionId: 'ver-1', seq: 1, noticeNo: 'DEV-001-R1-A-1-N01',
        fileId: 'f-dev-notice-1', fileName: '服装开发通知单.pdf', sha256: 'a'.repeat(64), bytes: 512,
        templateVersion: 4, contentFingerprint: 'fp1', snapshotFingerprint: 'fp2',
        generatedAt: NOW, generatedBy: 'Owner', generatedById: 'u-owner',
        snapshot: { factory: facA, stageChain: `${facB} → ${facA}` } as any,
      }],
    } as any);
    state.events.push({
      id: 'ev-dev-1', entityType: 'development', entityId: 'dev-1', actor: 'Owner', at: NOW,
      text: `完成任务 R1-A-1：${facA} 已返样`, fileIds: [],
      developmentTaskLifecycle: { action: 'ended', versionId: 'ver-1', label: 'R1-A-1', factoryId: 'sup-a', end: { id: 'e1', kind: 'completed', reason: 'ok', at: NOW, by: 'Owner', byId: 'u-owner' } },
    } as any);

    expect(developmentNoticeFileIds(state).has('f-dev-notice-1')).toBe(true);
    expect(garmentTrimNoticeFileIds(state).has('f-trim-notice-1')).toBe(true);
    expect(sensitiveOriginalFileIds(state).has('f-dev-notice-1')).toBe(true);

    const noSupActor: TokenPayload = {
      userId: 'u-sales', displayName: 'Sales', roles: [], departmentIds: [],
      permissions: ['products:read'],
    } as any;
    const withSupActor: TokenPayload = {
      ...noSupActor,
      permissions: ['products:read', 'suppliers:read'],
    } as any;

    const privacyCtx = {
      digests: new Map([['f-dev-notice-1', 'a'.repeat(64)], ['f-trim-notice-1', 'b'.repeat(64)]]),
      unavailable: new Set<string>(),
    };
    const deniedForNoSup = restrictedSensitiveFiles(state, noSupActor, 'u-owner', privacyCtx);
    expect(deniedForNoSup.has('f-dev-notice-1')).toBe(true);
    expect(deniedForNoSup.has('f-trim-notice-1')).toBe(true);
    const deniedForWithSup = restrictedSensitiveFiles(state, withSupActor, 'u-owner', privacyCtx);
    expect(deniedForWithSup.has('f-dev-notice-1')).toBe(false);

    const projected = projectState(state, noSupActor, emptyFactory, 'u-owner').state;
    expect(projected.files.map(f => f.id)).toEqual([]);
    const dump = JSON.stringify({
      devs: projected.devs,
      rounds: projected.rounds,
      versions: projected.versions,
      events: projected.events,
    });
    expect(dump).not.toContain(facA);
    expect(dump).not.toContain(facB);
    expect(dump).not.toContain('sup-a');
    expect(dump).not.toContain('sup-b');
    expect(dump).not.toContain('f-dev-notice-1');
    expect(dump).not.toContain('f-trim-notice-1');
    expect(projected.versions[0].factory).toBe('已隐藏');
    expect(projected.versions[0].notices![0].snapshot.factory).toBe('已隐藏');
  });

  it('BR2-02 [P0]: projectState redacts supplier and factory identity across purchases, rfqs, productions, qcTasks, payables, payments and events without suppliers:read', () => {
    const state = createMistState(makeCtx(), 'empty');
    const supName = '瑞丰精纺实业有限公司';
    state.fulfillment.purchases.push({
      id: 'po-1', code: 'PO-001', orderId: 'o-1', lineId: 'l-1', domain: 'fabric',
      supplierId: 'sup-rf', supplier: supName, state: 'approved', currency: 'CNY', price: 50, quantity: 100, unit: '米',
      note: `向 ${supName} 采购精纺面料`, fileIds: [],
      revisionHistory: [{ revision: 1, at: NOW, by: 'Owner', reason: `${supName} 调期`, snapshot: { supplierId: 'sup-rf', supplier: supName, note: `${supName} 原合同` } }],
      documents: [{ id: 'doc-1', fileId: '', snapshot: { supplier: { name: supName, code: 'SUP-RF', contact: '李厂长', phone: '1380000', email: 'rf@acme.example', address: '绍兴' } } }],
    } as any);
    state.rfqs = [{
      id: 'rfq-1', code: 'RFQ-001', orderId: 'o-1', supplierIds: ['sup-rf'],
      quotes: [{ id: 'rq-1', supplierId: 'sup-rf', supplier: supName, supplierName: supName, price: 50, currency: 'CNY', note: `${supName} 含税报价`, fileIds: [] }],
      award: { supplierId: 'sup-rf', supplier: supName, reason: `选定 ${supName}` },
    }] as any;
    state.productions.push({ id: 'prd-1', code: 'PRD-001', orderId: 'o-1', lineId: 'l-1', factory: supName, supplierId: 'sup-rf', state: 'producing' } as any);
    state.fulfillment.qcTasks.push({
      id: 'qc-1', code: 'QC-001', kind: 'production', domain: 'fabric', state: 'blocked', factory: supName, reportIds: [],
      source: { kind: 'orderLine', orderId: 'o-1', lineId: 'l-1', productionId: 'prd-1' },
      dispositions: [{ id: 'qd-1', kind: 'rework', status: 'open', factory: supName, due: '2026-11-01', note: `${supName} 返修`, requester: 'QC', at: NOW, fileIds: [] }],
    } as any);
    state.payables = {
      bills: [{ id: 'b-1', code: 'BILL-01', supplierId: 'sup-rf', supplier: supName, currency: 'CNY', amount: 5000, status: 'open', note: `${supName} 专票`, lines: [], fileIds: [] }],
      settlements: [{ id: 'st-1', code: 'SET-01', purchaseId: 'po-1', supplierId: 'sup-rf', supplier: supName, state: 'confirmed', note: `${supName} 结算`, fileIds: [] }],
      requests: [{
        id: 'req-1', code: 'REQ-01', supplierId: 'sup-rf', supplier: supName, state: 'approved', reason: `付 ${supName} 货款`,
        payee: { id: 'ba-1', currency: 'CNY', accountName: supName, bankName: '示例银行', accountNo: '6222000012345678' },
        snapshot: [{ label: '供应商', value: supName }, { label: '申请说明', value: `${supName} 首期款` }],
        lines: [], fileIds: [],
      }],
      payments: [{ id: 'pay-1', code: 'PAY-01', supplierId: 'sup-rf', supplier: supName, amount: 2000, currency: 'CNY', note: `${supName} 打款`, fileIds: [] }],
      plans: [{ id: 'pl-1', code: 'PLN-01', purchaseId: 'po-1', supplierId: 'sup-rf', supplier: supName, state: 'active', note: `${supName} 计划` }],
      deductions: [{ id: 'dd-1', code: 'DED-01', billId: 'b-1', supplierId: 'sup-rf', supplier: supName, amount: 100, note: `${supName} 扣款` }],
      prepaymentMoves: [{ id: 'pm-1', code: 'PM-01', purchaseId: 'po-1', supplierId: 'sup-rf', supplier: supName, reason: `${supName} 预付结转` }],
      allocations: [],
      reversals: [],
    } as any;
    state.events.push({ id: 'ev-po-1', entityType: 'procurement', entityId: 'po-1', actor: 'Owner', at: NOW, text: `向 ${supName} 下达采购合同 PO-001`, fileIds: [] });

    const actor: TokenPayload = {
      userId: 'u-fin', displayName: 'FinanceLimited', roles: [], departmentIds: [],
      permissions: ['procurement:read', 'procurement:write', 'production:read', 'qc:read', 'invoices:read', 'vouchers:read'], // NO suppliers:read
    } as any;
    const projected = projectState(state, actor, emptyFactory, 'u-owner').state;
    const dump = JSON.stringify({
      purchases: projected.fulfillment.purchases,
      rfqs: projected.rfqs,
      productions: projected.productions,
      qcTasks: projected.fulfillment.qcTasks,
      payables: projected.payables,
      events: projected.events,
    });
    expect(dump).not.toContain(supName);
    expect(JSON.stringify({ rfqs: projected.rfqs, productions: projected.productions })).not.toContain('sup-rf');
    // Opaque foreign-key supplierId is preserved on purchases & payables for per-supplier payable bucketing and bill/payment submission, while supplier master remains empty
    expect(projected.market.suppliers).toEqual([]);
    expect(projected.fulfillment.purchases[0].supplierId).toBe('sup-rf');
    expect(projected.payables!.bills[0].supplierId).toBe('sup-rf');
    expect(projected.fulfillment.purchases[0].supplier).toBe('已隐藏');
    expect(projected.productions[0].factory).toBe('已隐藏');
    expect(projected.fulfillment.qcTasks[0].factory).toBe('已隐藏');
    expect(projected.payables!.requests[0].supplier).toBe('已隐藏');
    expect(projected.payables!.requests[0].payee?.accountName).toBe('已隐藏');
  });

  it('BR2-03 [P1]: exceptionService enforces companyId tenant isolation across get/list/hasActiveException/consumeException while preserving single-DB compatibility', async () => {
    const rows = new Map<string, any>([
      ['exc-a', {
        id: 'exc-a',
        exceptionNumber: 'EXC-20261020-001',
        exceptionCategory: 'shipment_release',
        requesterId: 'u-comp-a',
        status: EXCEPTION_STATUS.REVIEWER_APPROVED,
        deletedAt: null,
        attachments: {
          files: [],
          scope: {
            targetType: 'Shipment',
            targetId: 'shp-shared-id',
            action: 'shipment:release',
            validUntil: null,
            maxUses: 1,
            usedCount: 0,
            consumptions: [],
            responsibleOwnerId: 'u-comp-a',
          },
        },
      }],
    ]);
    const membersByCompany: Record<string, string[]> = {
      'comp-a': ['u-comp-a'],
      'comp-b': ['u-comp-b'],
    };
    const prisma: any = {
      companyMember: {
        findMany: vi.fn(async ({ where }: any) => (membersByCompany[where.companyId] || []).map(userId => ({ userId }))),
        findFirst: vi.fn(async ({ where }: any) => (membersByCompany[where.companyId]?.includes(where.userId) ? { id: `cm-${where.userId}` } : null)),
      },
      dr013ExceptionRequest: {
        findUnique: vi.fn(async ({ where }: any) => rows.get(where.id) ?? null),
        findMany: vi.fn(async ({ where }: any) => {
          const all = [...rows.values()];
          const inList: string[] | undefined = where?.requesterId?.in;
          if (Array.isArray(inList)) return all.filter(r => inList.includes(r.requesterId));
          if (typeof where?.requesterId === 'string') return all.filter(r => r.requesterId === where.requesterId);
          return all;
        }),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      approvalRequest: { findUnique: vi.fn(async () => null), findMany: vi.fn(async () => []) },
      userAccount: { count: vi.fn(async () => 1) },
      auditLog: { create: vi.fn(async () => ({})) },
      $queryRaw: vi.fn(async () => [{ id: 'exc-a' }]),
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };

    const svc = createExceptionService({ prisma, approvalCreateService: { createBusinessApproval: vi.fn() } as any });

    // Cross-tenant comp-b is fail-closed across all 6 read/gate/consume paths
    expect(await svc.getExceptionById('exc-a', { companyId: 'comp-b' })).toMatchObject({ ok: false, error: { code: 'EXCEPTION_NOT_FOUND', statusCode: 404 } });
    expect(await svc.getExceptionReadonly('exc-a', { companyId: 'comp-b' })).toMatchObject({ ok: false, error: { code: 'EXCEPTION_NOT_FOUND', statusCode: 404 } });
    expect((await svc.listExceptions({ companyId: 'comp-b' })).ok && (await svc.listExceptions({ companyId: 'comp-b' }))).toMatchObject({ ok: true, data: { items: [] } });
    expect(await svc.listExceptionsReadonly({ companyId: 'comp-b' })).toMatchObject({ ok: true, data: { items: [] } });
    expect(await svc.hasActiveException({ targetType: 'Shipment', targetId: 'shp-shared-id', action: 'shipment:release', companyId: 'comp-b' })).toEqual({
      active: false,
      reason: 'NO_ACTIVE_EXCEPTION',
    });
    expect(await svc.consumeException({
      exceptionId: 'exc-a', targetType: 'Shipment', targetId: 'shp-shared-id', action: 'shipment:release', consumedBy: 'u-comp-b', companyId: 'comp-b',
    })).toMatchObject({ ok: false, error: { code: 'EXCEPTION_NOT_FOUND', statusCode: 404 } });

    // Same-tenant comp-a and single-DB undefined companyId both succeed
    expect((await svc.getExceptionById('exc-a', { companyId: 'comp-a' })).ok).toBe(true);
    expect((await svc.hasActiveException({ targetType: 'Shipment', targetId: 'shp-shared-id', action: 'shipment:release', companyId: 'comp-a' })).active).toBe(true);
    expect((await svc.getExceptionById('exc-a')).ok).toBe(true);
  });

  it('BR2-04 [P1]: crmService.transitionOpportunityStage performs in-transaction CAS updateMany and rejects concurrent stage drift with 409 CONFLICT', async () => {
    let stageInDb = 'Prospecting';
    const tx: any = {
      userAccount: { count: vi.fn(async () => 1) },
      auditLog: { create: vi.fn(async () => ({})) },
      entityReference: { upsert: vi.fn(async () => ({})), findMany: vi.fn(async () => []), update: vi.fn(async () => ({})) },
      entityLink: { upsert: vi.fn(async () => ({})), findMany: vi.fn(async () => []), update: vi.fn(async () => ({})) },
      opportunity: {
        findFirst: vi.fn(async () => ({
          id: 'opp-cas', relationId: 'rel-1', title: '秋冬外套订单', amount: 80000, currency: 'USD',
          stage: stageInDb, probability: 10, deletedAt: null,
        })),
        updateMany: vi.fn(async ({ where }: any) => {
          // Simulate a concurrent transition changing stage before updateMany CAS runs
          if (where.stage !== 'Qualification') {
            stageInDb = 'Qualification';
            return { count: 0 };
          }
          return { count: 1 };
        }),
      },
    };
    const prisma: any = { ...tx, $transaction: vi.fn(async (fn: any) => fn(tx)) };
    const svc = createCrmService(prisma);

    await expect(svc.transitionOpportunityStage('opp-cas', 'Qualification', 'u-1')).rejects.toMatchObject({
      code: 'CONFLICT',
      statusCode: 409,
    });
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('BR2-05 [P1]: crmService validates updateOpportunity inputs (title/amount/probability), rejects soft-deleted/missing mutations with 404, and audits updates/deletes', async () => {
    const audits: any[] = [];
    const tx: any = {
      userAccount: { count: vi.fn(async () => 0) }, // triggers resolveAuditActorId SYSTEM_AUDIT_ACTOR fallback
      auditLog: { create: vi.fn(async ({ data }: any) => { audits.push(data); return data; }) },
      entityReference: { upsert: vi.fn(async () => ({})), findMany: vi.fn(async () => []), update: vi.fn(async () => ({})) },
      entityLink: { upsert: vi.fn(async () => ({})), findMany: vi.fn(async () => []), update: vi.fn(async () => ({})) },
      followUpRecord: {
        findFirst: vi.fn(async ({ where }: any) => (where.id === 'fu-live' ? { id: 'fu-live', relationId: 'rel-1', type: 'Call', deletedAt: null } : null)),
        updateMany: vi.fn(async ({ where }: any) => ({ count: where.id === 'fu-live' ? 1 : 0 })),
      },
      opportunity: {
        findFirst: vi.fn(async ({ where }: any) => (where.id === 'opp-live' ? { id: 'opp-live', relationId: 'rel-1', title: '原商机', amount: 1000, probability: 25, stage: 'Prospecting', deletedAt: null } : null)),
        updateMany: vi.fn(async ({ where }: any) => ({ count: where.id === 'opp-live' ? 1 : 0 })),
      },
      customerTier: {
        findFirst: vi.fn(async ({ where }: any) => (where.id === 'tier-live' ? { id: 'tier-live', relationId: 'rel-1', level: 'Gold', deletedAt: null } : null)),
        updateMany: vi.fn(async ({ where }: any) => ({ count: where.id === 'tier-live' ? 1 : 0 })),
      },
    };
    const prisma: any = { ...tx, $transaction: vi.fn(async (fn: any) => fn(tx)) };
    const svc = createCrmService(prisma);

    await expect(svc.updateOpportunity('opp-live', { title: '   ' }, 'ghost-actor')).rejects.toThrow(CrmValidationError);
    await expect(svc.updateOpportunity('opp-live', { amount: 0 }, 'ghost-actor')).rejects.toThrow(CrmValidationError);
    await expect(svc.updateOpportunity('opp-live', { amount: true as any }, 'ghost-actor')).rejects.toThrow(CrmValidationError);
    await expect(svc.updateOpportunity('opp-live', { probability: 120 }, 'ghost-actor')).rejects.toThrow(CrmValidationError);
    await expect(svc.updateOpportunity('opp-deleted', { notes: 'x' }, 'ghost-actor')).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
    await expect(svc.updateFollowUp('fu-deleted', { content: 'x' }, 'ghost-actor')).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
    await expect(svc.deleteFollowUp('fu-deleted', 'ghost-actor')).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
    await expect(svc.deleteOpportunity('opp-deleted', 'ghost-actor')).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
    await expect(svc.deleteCustomerTier('tier-deleted', 'ghost-actor')).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });

    await svc.updateOpportunity('opp-live', { title: '  新标题  ', amount: 2500, probability: 60 }, 'ghost-actor');
    await svc.deleteCustomerTier('tier-live', 'ghost-actor');
    expect(audits.map(a => a.action)).toEqual(['update_opportunity', 'delete_customer_tier']);
    expect(audits.every(a => a.actorId === SYSTEM_AUDIT_ACTOR)).toBe(true);
  });

  it('BR2-06 [P1]: quantityPlanMoqGate and relationServiceV2 sensitivity change route audit writes through resolveAuditActorId while preserving assertPlannedMoqRequestFact', async () => {
    const auditRows: any[] = [];
    const tx: any = {
      userAccount: {
        count: vi.fn(async () => 0), // unresolvable actorId -> SYSTEM_AUDIT_ACTOR + unknownActorClaim
        findFirst: vi.fn(async ({ where }: any) => ({
          id: where.id,
          displayName: 'Synthetic Agent Actor',
          status: 'active',
          deletedAt: null,
          primaryDeptId: 'dept-1',
          primaryDepartment: { id: 'dept-1', companyId: 'comp-1' },
          roles: [
            {
              roleId: 'role-1',
              departmentId: 'dept-1',
              department: { id: 'dept-1', companyId: 'comp-1' },
              role: {
                id: 'role-1',
                code: 'merchandiser',
                companyId: 'comp-1',
                permissions: [{ permission: { code: 'order:change_request:apply' } }],
              },
            },
          ],
        })),
      },
      moqThresholdConfig: {
        findFirst: vi.fn(async () => ({
          id: 'cfg-1', isActive: true, effectiveFrom: new Date(NOW), updatedAt: new Date(NOW),
          fabricDefaultMoq: 500, garmentDefaultMoq: 300, capsuleMoq: 100,
        })),
      },
      productAsset: { findMany: vi.fn(async () => []) },
      quotation: { findFirst: vi.fn(async () => null) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      relation: { findUnique: vi.fn(async () => null) },
      approvalRequest: {
        findMany: vi.fn(async () => []),
        findFirst: vi.fn(async () => null),
      },
      auditLog: {
        create: vi.fn(async ({ data }: any) => { auditRows.push(data); return data; }),
        findMany: vi.fn(async () => auditRows),
      },
      $queryRawUnsafe: vi.fn(async () => []),
    };
    const cr = { id: 'cr-1', orderId: 'ord-1', requesterId: 'synthetic-agent-actor', afterDelta: {} };
    const validated = {
      hash: 'plan-hash-1',
      actor: { userId: 'synthetic-agent-actor', companyId: 'comp-1', permissions: ['order:change_request:apply'], permissionCeiling: null },
      order: {
        id: 'ord-1', type: 'Garment', businessLine: 'garment', capsuleExemption: false, customerRelationId: null,
        moqSnapshot: { fabricDefaultMoq: 500, garmentDefaultMoq: 300, capsuleMoq: 100, snapshotAt: NOW, configId: 'cfg-1', source: 'moq_config' },
      },
      actual: [{ id: 'line-1', lineNumber: 1, quantity: 400, unit: 'PCS', unitPrice: 20, netValue: 8000 }],
      plan: { lines: [{ lineId: 'line-1', beforeQuantity: '400', afterQuantity: '120', unitPrice: '20', afterLineNet: '2400' }], afterTotalNet: '2400' },
    };
    const approvalCreateService = {
      createBusinessApproval: vi.fn(async (req: any) => ({ id: 'apr-moq-1', payload: req.payload })),
    };

    const gateRes = await requireProposedPlanMoq(tx, cr, validated, approvalCreateService);
    expect(gateRes?.approvalRequestId).toBe('apr-moq-1');
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0].actorId).toBe(SYSTEM_AUDIT_ACTOR);
    expect(auditRows[0].detail.unknownActorClaim).toBe('synthetic-agent-actor');

    const createdPayload = approvalCreateService.createBusinessApproval.mock.calls[0][0].payload;
    const verifiedFact = await assertPlannedMoqRequestFact(tx, { id: 'apr-moq-1', payload: createdPayload }, cr);
    expect(verifiedFact.creationActorId).toBe('synthetic-agent-actor');

    // Also verify relationServiceV2 sensitivity change uses resolveAuditActorId
    const relAudits: any[] = [];
    const relPrisma: any = {
      userAccount: {
        count: vi.fn(async () => 0),
        findUnique: vi.fn()
          .mockResolvedValueOnce({
            id: 'ephemeral-actor',
            status: 'active',
            primaryDeptId: null,
            primaryDepartment: null,
            platformRole: null,
            roles: [{ roleId: 'role_super_admin', departmentId: null, department: null, role: { id: 'role_super_admin', permissions: [] } }],
          })
          .mockResolvedValue(null),
      },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      userRole: { findMany: vi.fn(async () => [{ roleId: 'role_super_admin' }]) },
      userDepartment: { findMany: vi.fn(async () => []) },
      department: { findMany: vi.fn(async () => []) },
      relation: {
        findFirst: vi.fn(async () => ({ id: 'rel-sens', name: 'Sample Customer', category: 'Customer', ownerId: 'ephemeral-actor', sensitivity: 'normal', deletedAt: null })),
        update: vi.fn(async ({ data }: any) => ({ id: 'rel-sens', name: 'Sample Customer', category: 'Customer', isOrganization: true, ownerId: 'ephemeral-actor', ...data })),
      },
      teamDataGrant: { findMany: vi.fn(async () => []) },
      auditLog: { create: vi.fn(async ({ data }: any) => { relAudits.push(data); return data; }) },
    };
    const relSvc = createRelationServiceV2(relPrisma);
    const upd = await relSvc.updateRelation(
      { userId: 'ephemeral-actor', roles: ['role_super_admin'], permissions: ['*'], departmentIds: [] } as any,
      'rel-sens',
      { sensitivity: 'confidential' } as any,
    );
    expect(upd.ok).toBe(true);
    const sensAudit = relAudits.find(a => a.action === 'relation_sensitivity_change');
    expect(sensAudit?.actorId).toBe(SYSTEM_AUDIT_ACTOR);
    expect(sensAudit?.detail?.unknownActorClaim).toBe('ephemeral-actor');
  });

  it('BR2-07 [P1]: moqValidationService attaches statusCode, enforces moq:line_override on zero/negative overrides, validates non-array lines, and filters deletedAt on validatePatch', async () => {
    const snapshot = { fabricDefaultMoq: 500, garmentDefaultMoq: 300, capsuleMoq: 100, snapshotAt: NOW, configId: 'cfg-1', source: 'moq_config' as const };
    const prisma: any = {
      order: {
        findFirst: vi.fn(async ({ where }: any) => (where.id === 'ord-deleted' || where.deletedAt !== null ? null : { id: where.id, status: 'Confirmed', deletedAt: null })),
      },
      orderLine: { findMany: vi.fn(async () => []) },
    };
    const svc = createMoqValidationService({
      prisma,
      configService: { buildSnapshot: vi.fn(async () => snapshot) } as any,
      resolutionService: {
        resolveEffectiveMoq: vi.fn(async () => ({ effectiveMoq: 300, unit: '件', source: 'global_default', capsuleActive: false })),
      } as any,
    });

    await expect(svc.validateCreate({ lines: null as any })).rejects.toMatchObject({
      code: MOQ_INVALID_VALUE,
      statusCode: 400,
    });

    // Unauthorized actor sending moqOverride: 0 or -5 must hit 403 SCOPE_DENIED (not bypass via <= 0)
    await expect(
      svc.validateCreate(
        { type: 'Garment', lines: [{ quantity: 400, unit: '件', moqOverride: 0 }] },
        { actor: { userId: 'u-no-scope', permissions: [] } as any },
      ),
    ).rejects.toMatchObject({ code: MOQ_SCOPE_DENIED, statusCode: 403 });

    // Authorized actor sending moqOverride: 0 or -5 gets 400 MOQ_INVALID_VALUE
    await expect(
      svc.validateCreate(
        { type: 'Garment', lines: [{ quantity: 400, unit: '件', moqOverride: 0 }] },
        { actor: { userId: 'u-admin', permissions: ['moq:line_override'] } as any },
      ),
    ).rejects.toMatchObject({ code: MOQ_INVALID_VALUE, statusCode: 400 });

    // Soft-deleted order on validatePatch gets 404 MOQ_ORDER_NOT_FOUND
    await expect(
      svc.validatePatch({ orderId: 'ord-deleted', beforeQty: 500, afterQty: 100, actorId: 'u-admin' }),
    ).rejects.toMatchObject({ code: MOQ_ORDER_NOT_FOUND, statusCode: 404 });
    expect(prisma.order.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'ord-deleted', deletedAt: null } }),
    );
  });

  it('BR2-08 [P1]: erpReadKeys for rebate.claim.file covers purchases, settlements, shipments, orders, orderLines, productions and fileIds', () => {
    const state = createMistState(makeCtx(), 'empty');
    state.fulfillment.customs.push({ id: 'cus-1', shipmentId: 'shp-1' } as any);
    const keys = erpReadKeys(state, {
      type: 'rebate.claim.file',
      payload: { customsId: 'cus-1', fileIds: ['f-reb-1', 'f-reb-2'] },
    } as any);
    expect(keys).toEqual(
      expect.arrayContaining([
        ['k:payables', 'k:settlements'],
        ['k:fulfillment', 'k:purchases'],
        ['k:fulfillment', 'k:shipments'],
        ['k:orders'],
        ['k:orderLines'],
        ['k:productions'],
        ['k:fulfillment', 'k:customs', 'i:cus-1'],
        ['k:fulfillment', 'k:shipments', 'i:shp-1'],
        ['k:files'],
        ['k:files', 'i:f-reb-1'],
        ['k:files', 'i:f-reb-2'],
      ]),
    );
  });

  it('BR2-09 [P2]: MistRepository.execute rejects malformed agent.proposal.create inner command/payload and non-plain manualLinks with 422 VALIDATION', async () => {
    const db = new MemoryMistDatabase();
    const auth = testAuthority();
    const repo = new MistRepository(db, workspaceContract, undefined, auth.authorize, () => new Date(NOW));
    const actor = testActor();
    const created = await repo.create(actor, { name: 'BR2-09 校验空间', seed: 'empty' });

    await expect(
      repo.execute(actor, created.id, {
        requestId: randomUUID(),
        expectedRevision: 0,
        command: { type: 'agent.proposal.create', payload: { command: [] } } as any,
      }),
    ).rejects.toMatchObject({ status: 422, code: 'VALIDATION' });

    await expect(
      repo.execute(actor, created.id, {
        requestId: randomUUID(),
        expectedRevision: 0,
        command: { type: 'agent.proposal.create', payload: { command: { type: 'orders.create', payload: ['not-object'] } } } as any,
      }),
    ).rejects.toMatchObject({ status: 422, code: 'VALIDATION' });

    await expect(
      repo.execute(actor, created.id, {
        requestId: randomUUID(),
        expectedRevision: 0,
        command: { type: 'fulfillment.samples.create', payload: { name: '样布', manualLinks: ['bad-array'] } } as any,
      }),
    ).rejects.toMatchObject({ status: 422, code: 'VALIDATION' });
  });

  it('BR2-10 [P2]: applyDevelopmentTaskEnd and applyDevelopmentTaskReopen reject null, undefined, or array payloads with 422 VALIDATION instead of TypeError', () => {
    const state = createMistState(makeCtx(), 'empty');
    const ctx = makeCtx();
    for (const badPayload of [null, undefined, [], 'bad']) {
      expect(() =>
        applyDevelopmentTaskEnd(state, { type: 'development.task.end', payload: badPayload } as any, ctx),
      ).toThrowError(expect.objectContaining({ code: 'VALIDATION', status: 422 }));
      expect(() =>
        applyDevelopmentTaskReopen(state, { type: 'development.task.reopen', payload: badPayload } as any, ctx),
      ).toThrowError(expect.objectContaining({ code: 'VALIDATION', status: 422 }));
    }
  });

  it('BR2-11 [Red-Team RB-01..03]: masks MistRound.factories, MistDev.factory/factoryLetters, receipt/stock materialDelivery & repository.view top-level fields without suppliers:read; isolates multi-company shared-account & departed-employee exceptions via _scopeCompanyId; and guards non-object CRM update inputs', async () => {
    // RB-01: real MistRound.factories, MistDev.factory & factoryLetters, materialDelivery, and repository.view top-level fields
    const state = createMistState(makeCtx(), 'empty');
    const supName = '盛泽经编染整厂';
    state.market.suppliers.push({
      id: 'sup-rb1', code: 'SUP-RB1', name: supName, type: '面料工厂', country: 'CN', address: '苏州',
      capabilities: '染整', capacity: 2000, capacityUnit: '米', leadDays: 10, status: 'active', blockReason: '',
      contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW,
    });
    state.devs.push({
      id: 'dev-rb1', code: 'DEV-RB1', name: '弹力经编布', style: 'ST-RB1', owner: 'Owner', ownerId: 'u-owner',
      due: '2026-12-01', dueRel: '', stage: 1, state: '打样中', tone: 'accent', ver: 'R1-A', fac: 1, img: 'coat',
      factory: supName, sample: '', fabric: '', goal: '', customer: 'A', customerId: 'c-1',
      currentVersionId: 'ver-rb1', versionIds: ['ver-rb1'],
      values: { name: '弹力经编布', factories: ['sup-rb1'] } as any,
      factoryLetters: { 'sup-rb1': 'A' },
      fileIds: [], createdAt: NOW, updatedAt: NOW,
    });
    state.versions.push({
      id: 'ver-rb1', devId: 'dev-rb1', roundId: 'rnd-rb1', round: 1, letter: 'A', sub: 1, label: 'R1-A-1',
      factoryId: 'sup-rb1', factory: supName, stage: 1, state: '打样中', tone: 'accent', sample: '', due: '2026-12-01',
      note: '', createdAt: NOW, fileIds: [], qcs: [], reviews: [], samples: [],
    } as any);
    state.rounds.push({
      id: 'rnd-rb1', devId: 'dev-rb1', number: 1, requirements: '首样', fileIds: [],
      referenceVersionIds: [], factories: ['sup-rb1'], targetDate: '2026-12-01', createdAt: NOW, createdBy: 'Owner',
    });
    state.fulfillment.purchases.push({
      id: 'po-rb1', code: 'PO-RB1', orderId: 'ord-1', lineId: 'ln-1', kind: 'material',
      supplierId: 'sup-rb1', supplier: supName, description: '底布', quantity: 100, unit: '米', price: 20, currency: 'CNY',
      due: '2026-12-01', terms: 'T/T', destination: '苏州', note: '', fileIds: [], state: 'approved',
      transferredFrom: { purchaseId: 'po-old', purchaseCode: 'PO-OLD', supplierId: 'sup-rb1', supplier: supName, reason: `由 ${supName} 转单` },
      requesterId: 'u-owner', createdBy: 'Owner', createdAt: NOW, reviewerIds: [], configVersions: {}, received: 50,
    } as any);
    state.fulfillment.receipts.push({
      id: 'rc-rb1', purchaseId: 'po-rb1', quantity: 50, rejected: 0, destination: 'supplier', location: supName,
      date: '2026-10-20', evidence: `${supName} 直送签收`, fileIds: [], actor: 'Owner', createdAt: NOW,
      materialDelivery: { orderId: 'ord-1', lineId: 'ln-1', supplierId: 'sup-rb1', supplier: supName, confirmation: { at: NOW, actor: 'A', evidence: `${supName} 确认` } } as any,
    } as any);

    const limitedActor: TokenPayload = {
      userId: 'u-lim', displayName: 'Limited', roles: [], departmentIds: [],
      permissions: ['products:read', 'products:write', 'procurement:read', 'inventory:read', 'invoices:read', 'vouchers:read'],
    } as any;
    const proj = projectState(state, limitedActor, emptyFactory, 'u-owner').state;
    expect(proj.rounds[0].factories).toEqual([]);
    expect(proj.devs[0].factory).toBe('已隐藏');
    expect(proj.devs[0].factoryLetters).toBeUndefined();
    expect(proj.fulfillment.purchases[0].transferredFrom?.supplier).toBe('已隐藏');
    expect(proj.fulfillment.receipts[0].location).toBe('已隐藏');
    expect(proj.fulfillment.receipts[0].materialDelivery?.supplierId).toBe('');
    expect(proj.fulfillment.receipts[0].materialDelivery?.supplier).toBe('已隐藏');

    // Also verify MistRepository.get masks developmentTaskClosePlans without suppliers:read
    const memDb = new MemoryMistDatabase();
    const auth = testAuthority();
    const repo = new MistRepository(memDb, workspaceContract, undefined, auth.authorize, () => new Date(NOW));
    const ownerActor = testActor();
    const ws = await repo.create(ownerActor, { name: 'RB-01 空间', seed: 'empty' });
    const row = memDb.workspaces.get(ws.id)!;
    row.state = structuredClone(state);
    row.state.memberIds = ['u-lim'];
    row.state.members = [{ userId: 'u-lim', name: 'Limited', addedBy: ownerActor.userId, addedByName: 'Owner', addedAt: NOW }];
    auth.users.set('u-lim', { active: true, permissions: ['products:read', 'products:write'] });
    const viewPkg = await repo.get({ ...limitedActor, userId: 'u-lim' }, ws.id);
    expect(JSON.stringify(viewPkg.developmentTaskClosePlans)).not.toContain(supName);

    // RB-02: shared user across comp-a & comp-b cannot leak/withdraw comp-a exception from comp-b; departed employee's unstamped historical exception in comp-a remains active
    const excStore = new Map<string, any>([
      ['exc-stamped-a', {
        id: 'exc-stamped-a', exceptionNumber: 'EXC-A-01', exceptionCategory: 'shipment_release',
        requesterId: 'u-shared', status: EXCEPTION_STATUS.PENDING, deletedAt: null,
        attachments: {
          _scopeCompanyId: 'comp-a',
          files: [],
          scope: { targetType: 'Shipment', targetId: 'shp-1', action: 'shipment:release', validUntil: null, maxUses: 1, usedCount: 0, consumptions: [], responsibleOwnerId: 'u-shared' },
        },
      }],
      ['exc-departed-a', {
        id: 'exc-departed-a', exceptionNumber: 'EXC-A-02', exceptionCategory: 'shipment_release',
        requesterId: 'u-left', status: EXCEPTION_STATUS.REVIEWER_APPROVED, deletedAt: null,
        attachments: {
          files: [],
          scope: { targetType: 'Shipment', targetId: 'shp-left', action: 'shipment:release', validUntil: null, maxUses: 1, usedCount: 0, consumptions: [], responsibleOwnerId: 'u-left' },
        },
      }],
    ]);
    const excPrisma: any = {
      companyMember: {
        findMany: vi.fn(async ({ where }: any) => {
          if (where.companyId === 'comp-a') return [{ userId: 'u-shared', status: 'active' }, { userId: 'u-left', status: 'left' }];
          if (where.companyId === 'comp-b') return [{ userId: 'u-shared', status: 'active' }];
          return [];
        }),
        findFirst: vi.fn(async ({ where }: any) => {
          if (where.companyId === 'comp-a' && (where.userId === 'u-shared' || where.userId === 'u-left')) return { id: 'cm-a' };
          if (where.companyId === 'comp-b' && where.userId === 'u-shared') return { id: 'cm-b' };
          return null;
        }),
      },
      dr013ExceptionRequest: {
        findUnique: vi.fn(async ({ where }: any) => excStore.get(where.id) ?? null),
        findMany: vi.fn(async () => [...excStore.values()]),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      approvalRequest: { findUnique: vi.fn(async () => null), findMany: vi.fn(async () => []) },
      $queryRaw: vi.fn(async () => []),
      $transaction: vi.fn(async (fn: any) => fn(excPrisma)),
    };
    const excSvc = createExceptionService({ prisma: excPrisma, approvalCreateService: { createBusinessApproval: vi.fn() } as any });
    // Shared user in comp-b cannot see or withdraw comp-a stamped exception
    const crossWithdraw = await excSvc.withdrawException({ exceptionId: 'exc-stamped-a', actorId: 'u-shared', companyId: 'comp-b' });
    expect(crossWithdraw.ok).toBe(false);
    if (!crossWithdraw.ok) expect(crossWithdraw.error.statusCode).toBe(404);
    // Departed employee's historical approved exception in comp-a stays active
    const departedActive = await excSvc.hasActiveException({ targetType: 'Shipment', targetId: 'shp-left', action: 'shipment:release', companyId: 'comp-a' });
    expect(departedActive.active).toBe(true);

    // RB-03: non-object inputs to crmService.updateOpportunity / updateFollowUp throw 400 CrmValidationError instead of TypeError
    const crm = createCrmService({} as any);
    await expect(crm.updateOpportunity('opp-1', null as any, 'u-1')).rejects.toMatchObject({ statusCode: 400, code: 'CRM_VALIDATION_FAILED' });
    await expect(crm.updateFollowUp('fu-1', [] as any, 'u-1')).rejects.toMatchObject({ statusCode: 400, code: 'CRM_VALIDATION_FAILED' });
    await expect(crm.updateFollowUp('fu-1', { type: 'invalid_type' as any }, 'u-1')).rejects.toMatchObject({ statusCode: 400, code: 'CRM_VALIDATION_FAILED' });
  });
});
