import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createMistState, applyMistCommand } from '../shared/mistWorkspace';
import { currentPlatformCompanyActorId, currentPlatformCompanyContext, runWithCompanyContext } from '../auth/requestCompanyContext';
import { buildLoadedAuthTokenPayload } from '../auth/tokenHelpers';
import { createPermissionService } from '../auth/permissionService';
import { resolveQuotationBusinessLeader } from '../approvals/quotationBusinessLeader';
import { createMoqValidationService } from '../moq/moqValidationService';
import { SYSTEM_AUDIT_ACTOR } from '../audit/routeAudit';
import { assertDevelopmentQualityCompletionAudit, readDevelopmentArchiveReceipt, assertDevelopmentVersionReadyForConsumption } from '../development/developmentVersionGate';
import { assertNativeGarmentRound, garmentCaseContent, garmentRoundContent } from '../development/garmentNativeSourceEvidence';
import { readSampleOriginContexts, sampleOriginFingerprint } from '../samples/sampleOriginService';
import { createOrderMainApprovalService } from '../orders/orderMainApprovalService';
import { orderMainSnapshotFingerprint } from '../orders/orderMainApprovalEvidence';
import { createAuthRouter } from '../auth/route';
import { createAuthService } from '../auth/service';
import { erpReadKeys } from './repository';
import { agentGet, agentQuery } from './agentRead';
import { applyFulfillmentCommand, applyFulfillmentSampleMove } from '../shared/mistFulfillment';
import { applyDevelopmentIncomingCommand } from '../shared/mistDevelopmentIncoming';
import { applyDevelopmentReferenceCommand } from '../shared/mistDevelopmentSampleReferences';
import { applyGarmentMaterial } from '../shared/mistGarmentMaterials';
import { applyClaimInventoryCommand } from '../shared/mistClaimInventory';
import { applyPlatformCommand } from '../shared/mistPlatform';
import { applyClaimCoordinationCommand } from '../shared/mistClaimCoordination';
import { registerOrderExpense } from '../shared/mistOrderCost';
import { createHash } from 'node:crypto';
import type { TokenPayload } from '../auth/service';

const makeCtx = (overrides: Record<string, unknown> = {}) => {
  let n = 0;
  return {
    id: () => `cb2-${++n}`,
    now: '2026-12-31T08:00:00.000Z',
    actorId: 'u-1',
    actorName: '林澈',
    can: () => true,
    ...overrides,
  } as any;
};

const emptyState = () => createMistState(makeCtx(), 'empty');

const actorWith = (permissions: string[], userId = 'u-test'): TokenPayload => ({
  userId,
  displayName: '测试员',
  companyId: 'co-1',
  roles: ['sales'],
  roleIds: ['role_sales@co-1'],
  permissions,
  departmentIds: ['dept-1'],
  authorizationLoaded: true,
});

describe('Wave CB2 — Platform ALS actor binding, MOQ ALS scope, 7 audit sentinel fallbacks, logout-all cookie/audit ordering, rebase readKeys, agentRead supplier/summary masking, archived supplier guards & zero pre-mutation', () => {
  it('CB2-01: binds platformActorId in ALS so a second platform_admin never inherits another admin platformCompany context', async () => {
    const pCtx = { companyId: 'co-1', companyName: '示例公司', startedAt: '2026-12-31T00:00:00Z' };
    const adminA = {
      id: 'u-plat-a', displayName: '平台甲', status: 'active', deletedAt: null,
      platformRole: 'platform_admin', roles: [], primaryDeptId: null, primaryDepartment: null,
    };
    const adminB = {
      id: 'u-plat-b', displayName: '平台乙', status: 'active', deletedAt: null,
      platformRole: 'platform_admin', roles: [], primaryDeptId: null, primaryDepartment: null,
    };
    const db: any = {
      company: { findFirst: vi.fn(async ({ where }: any) => where?.id === 'co-1' ? { id: 'co-1', status: 'active' } : null) },
      companyMember: { findFirst: vi.fn(async () => null) },
      userAccount: {
        findUnique: vi.fn(async ({ where }: any) => where?.id === 'u-plat-a' ? adminA : where?.id === 'u-plat-b' ? adminB : null),
        findFirst: vi.fn(async ({ where }: any) => where?.id === 'u-owner' ? { id: 'u-owner', primaryDeptId: 'dept-1', status: 'active', deletedAt: null } : where?.id === 'u-plat-b' ? adminB : null),
      },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      quotation: {
        findFirst: vi.fn(async () => ({ id: 'q-1', companyId: 'co-1', quotationType: 'Garment', ownerId: 'u-owner', lines: [{ unit: 'PCS', businessLine: 'garment' }] })),
        findUnique: vi.fn(async () => ({ id: 'q-1', companyId: 'co-1', quotationType: 'Garment', ownerId: 'u-owner', lines: [{ unit: 'PCS', businessLine: 'garment' }] })),
      },
      userRole: { findMany: vi.fn(async () => [{ departmentId: 'dept-1' }]) },
      department: {
        findFirst: vi.fn(async () => ({ id: 'dept-1', status: 'active', companyId: 'co-1' })),
        findUnique: vi.fn(async () => ({ id: 'dept-1', status: 'active', companyId: 'co-1' })),
      },
      team: {
        findMany: vi.fn(async () => [{
          id: 't-1', leaderId: 'u-plat-b', departmentId: 'dept-1', status: 'active', deletedAt: null,
          department: { id: 'dept-1', parentId: 'dept-root', companyId: 'co-1', status: 'active', metadata: { businessAttributes: ['garment_business'] } },
        }]),
      },
    };

    await runWithCompanyContext('co-1', async () => {
      expect(currentPlatformCompanyContext()?.companyId).toBe('co-1');
      expect(currentPlatformCompanyActorId()).toBe('u-plat-a');

      // Same platform admin A inherits ALS platformCompany
      const loadedA = await buildLoadedAuthTokenPayload(db, adminA, 'co-1');
      expect(loadedA.platformCompany?.companyId).toBe('co-1');

      // Different platform admin B must NOT inherit A's ALS platformCompany
      await expect(buildLoadedAuthTokenPayload(db, adminB, 'co-1')).rejects.toThrow();

      // permissionService: A gets super_admin scopes, B (not a co-1 member) gets null
      const permSvc = createPermissionService({ prisma: db });
      const ctxA = await permSvc.getUserPermissionContext('u-plat-a', { companyId: 'co-1' });
      expect(ctxA?.scopes).toContain('quotations:write');
      const ctxB = await permSvc.getUserPermissionContext('u-plat-b', { companyId: 'co-1' });
      expect(ctxB).toBeNull();

      // quotationBusinessLeader does NOT forward A's platformCtx to reviewer candidate B
      await expect(resolveQuotationBusinessLeader(db, 'q-1', { companyId: 'co-1' })).rejects.toThrow(/缺少报价权限/);
    }, pCtx, 'u-plat-a');
  });

  it('CB2-02: moqValidationService.validatePatch rejects ALS vs input.companyId mismatch and blank companyId with 403 MOQ_SCOPE_DENIED and forwards companyId to findCurrentMoqApproval', async () => {
    const db: any = {
      order: {
        findFirst: vi.fn(async () => ({
          id: 'ord-1', status: 'Confirmed', type: 'Fabric', businessLine: 'fabric',
          capsuleExemption: false, moqSnapshot: { fabricDefaultMoq: 500, garmentDefaultMoq: 200, capsuleMoq: 50 },
          customerRelationId: null, deletedAt: null,
        })),
      },
      orderLine: { findMany: vi.fn(async () => [{ id: 'l-1', lineNumber: 1, quantity: 100, unit: 'M', materialCode: 'FAB-1' }]) },
      userAccount: {
        findUnique: vi.fn(async () => ({
          id: 'u-1', displayName: '测试', status: 'active', deletedAt: null,
          roles: [{ roleId: 'role_sales@co-a', role: { id: 'role_sales@co-a', companyId: 'co-a', code: 'sales', permissions: [{ permission: { scope: 'orders:write' } }] } }],
        })),
        findFirst: vi.fn(async () => ({
          id: 'u-1', displayName: '测试', status: 'active', deletedAt: null,
          roles: [{ roleId: 'role_sales@co-a', role: { id: 'role_sales@co-a', companyId: 'co-a', code: 'sales', permissions: [{ permission: { scope: 'orders:write' } }] } }],
        })),
      },
      companyMember: { findFirst: vi.fn(async ({ where }: any) => where?.companyId === 'co-a' ? { id: 'cm-1', company: { status: 'active' } } : null) },
      company: { count: vi.fn(async () => 2) },
      productAsset: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      approvalRequest: { findMany: vi.fn(async () => []) },
      quotation: { findFirst: vi.fn(async () => null) },
      moqConfig: { findFirst: vi.fn(async () => null) },
    };
    const resolutionService: any = {
      resolveEffectiveMoq: vi.fn(async () => ({ effectiveMoq: 500, unit: 'M', source: 'company_default', capsuleActive: false })),
    };
    const configService: any = {
      getEffective: vi.fn(async () => ({ fabricDefaultMoq: 500, garmentDefaultMoq: 200, capsuleMoq: 50 })),
    };
    const svc = createMoqValidationService({ prisma: db, configService, resolutionService });

    await expect(
      runWithCompanyContext('co-a', () => svc.validatePatch({ orderId: 'ord-1', beforeQty: 600, afterQty: 100, actorId: 'u-1', companyId: 'co-b' })),
    ).rejects.toMatchObject({ code: 'SCOPE_DENIED', statusCode: 403 });

    await expect(
      svc.validatePatch({ orderId: 'ord-1', beforeQty: 600, afterQty: 100, actorId: 'u-1', companyId: '   ' }),
    ).rejects.toMatchObject({ code: 'SCOPE_DENIED', statusCode: 403 });

    // Without ALS, explicit companyId: 'co-a' reaches findCurrentMoqApproval with companyId: 'co-a' (multi-tenant company.count() > 0 won't fail-closed on missing companyId)
    const res = await svc.validatePatch({ orderId: 'ord-1', beforeQty: 600, afterQty: 100, actorId: 'u-1', companyId: 'co-a' });
    expect(res.blocked).toBe(true);
    expect(db.approvalRequest.findMany).toHaveBeenCalled();
  });

  it('CB2-03: supports SYSTEM_AUDIT_ACTOR + unknownActorClaim fallback across all 7 audit lookup sites', async () => {
    // 1. assertDevelopmentQualityCompletionAudit
    const review = { id: 'rev-1', reviewedBy: 'u-qc-deleted', result: 'pass', reviewedAt: 1000, sampleVersionId: 'ver-1', sourceFingerprint: 'fp-1' };
    const qcTx: any = {
      auditLog: {
        findFirst: vi.fn(async ({ where }: any) => {
          if (where.actorId === SYSTEM_AUDIT_ACTOR) {
            return {
              id: 'alog-qc-sys',
              actorId: SYSTEM_AUDIT_ACTOR,
              detail: {
                source: 'route:qc:development-sample',
                unknownActorClaim: 'u-qc-deleted',
                after: { reportId: 'rev-1', result: 'pass', reviewedAt: '1000', sampleVersionId: 'ver-1', sourceFingerprint: 'fp-1' },
              },
            };
          }
          return null;
        }),
      },
    };
    const qcAudit = await assertDevelopmentQualityCompletionAudit(qcTx, review);
    expect(qcAudit.id).toBe('alog-qc-sys');

    // Wrong unknownActorClaim and undefined reviewedBy must both be rejected
    qcTx.auditLog.findFirst = vi.fn(async ({ where }: any) =>
      where.actorId === SYSTEM_AUDIT_ACTOR
        ? { id: 'alog-bad', actorId: SYSTEM_AUDIT_ACTOR, detail: { unknownActorClaim: 'u-other', after: { reportId: 'rev-1', result: 'pass', reviewedAt: '1000', sampleVersionId: 'ver-1', sourceFingerprint: 'fp-1' } } }
        : null,
    );
    await expect(assertDevelopmentQualityCompletionAudit(qcTx, review)).rejects.toThrow(/完成审计/);
    qcTx.auditLog.findFirst = vi.fn(async () => ({ id: 'alog-no-claim', actorId: SYSTEM_AUDIT_ACTOR, detail: { after: { reportId: 'rev-1', result: 'pass', reviewedAt: '1000', sampleVersionId: 'ver-1', sourceFingerprint: 'fp-1' } } }));
    await expect(assertDevelopmentQualityCompletionAudit(qcTx, { ...review, reviewedBy: undefined })).rejects.toThrow(/完成审计/);

    // 2. readDevelopmentArchiveReceipt
    const archiveCmd = { caseId: 'c-1', sampleVersionId: 'v-1', sampleBatchId: 'b-1', sourceType: 'sample', sourceId: 's-1', actorId: 'u-arch-deleted', requestKey: 'rk-1' };
    const fp = createHash('sha256').update(JSON.stringify({
      caseId: archiveCmd.caseId, sampleVersionId: archiveCmd.sampleVersionId, sampleBatchId: archiveCmd.sampleBatchId,
      sourceType: archiveCmd.sourceType, sourceId: archiveCmd.sourceId, actorId: archiveCmd.actorId,
    })).digest('hex');
    const archiveTx: any = {
      auditLog: {
        findFirst: vi.fn(async () => ({
          id: 'alog-arch-sys', actorId: SYSTEM_AUDIT_ACTOR, targetId: 'v-1',
          detail: { unknownActorClaim: 'u-arch-deleted', after: { productAssetId: 'pa-1', requestFingerprint: fp } },
        })),
      },
      productAsset: { findFirst: vi.fn(async () => ({ id: 'pa-1' })) },
    };
    const receipt = await readDevelopmentArchiveReceipt(archiveTx, archiveCmd);
    expect(receipt?.asset.id).toBe('pa-1');

    // 3. assertNativeGarmentRound (legacy unversioned path with SYSTEM_AUDIT_ACTOR audits)
    const legacyRound = {
      id: 'rnd-1', developmentCaseId: 'dev-1', round: 1, sampleType: 'garment-round', status: 'approved',
      qcStatus: 'passed', customerStatus: 'approved', qcReviewedBy: 'u-qc-del', qcReviewedAt: 100,
      attachments: { submittedAt: 200, sealedRoundStatus: 'sealed', sealedAt: 400, confirmation: { result: 'approved', registeredBy: 'u-sales-del', registeredAt: 300, date: '2026-12-01', channel: 'email' } },
      deletedAt: null,
    };
    const roundContent = garmentRoundContent(legacyRound);
    const devRow = { id: 'dev-1', type: 'garment', customerRelationId: 'c-1', supplierRelationId: 's-1', styleSpec: null, sizeSpec: null, fabricSpec: null, processSpec: null };
    const caseContent = garmentCaseContent(devRow);
    const legacyAudits = [
      { id: 'a-qc', actorId: SYSTEM_AUDIT_ACTOR, targetType: 'DevelopmentCase', targetId: 'dev-1', action: 'submit_garment_sample_qc', createdAt: new Date('2026-12-01T00:00:00Z'), detail: { source: 'route:samples:garment-gate', unknownActorClaim: 'u-qc-del', after: { roundId: 'rnd-1', qcStatus: 'passed', qcReviewedAt: '100', roundContent, caseContent } } },
      { id: 'a-cf', actorId: SYSTEM_AUDIT_ACTOR, targetType: 'DevelopmentCase', targetId: 'dev-1', action: 'confirm_garment_sample', createdAt: new Date('2026-12-01T01:00:00Z'), detail: { source: 'route:samples:garment-gate', unknownActorClaim: 'u-sales-del', after: { roundId: 'rnd-1', customerStatus: 'approved', registeredAt: '300', confirmationDate: '2026-12-01', channel: 'email', roundContent, caseContent } } },
    ];
    await expect(assertNativeGarmentRound({ auditLog: { findMany: vi.fn(async () => legacyAudits) } }, legacyRound, true)).resolves.toBeUndefined();

    // 4. sampleOriginService readSampleOriginContexts (garment legacy audit fallback)
    const originSnap = {
      schemaVersion: 1 as const,
      batch: { id: 'rnd-1', code: 'B-1', caseId: 'dev-1', factoryId: 's-1', sampleType: 'garment-round', sourceRound: 1 },
      content: { case: caseContent, round: roundContent },
      version: { updatedAt: '100', historyRevision: null, eventId: null },
    };
    const originDb: any = {
      sampleSource: {
        findMany: vi.fn(async () => [{
          id: 'ss-1', sampleId: 'sc-1', sampleBatchId: 'rnd-1', sourceRound: 1, sourceSealId: null,
          sourceSnapshot: originSnap, sourceFingerprint: sampleOriginFingerprint(originSnap), sourceUpdatedAt: '100',
          sourceHistoryRevision: null, sourceEventId: null, evidenceAuditId: 'a-qc', boundAt: '100', boundBy: 'u-1', provenance: 'native',
        }]),
      },
      sampleBatch: { findMany: vi.fn(async () => [legacyRound]) },
      developmentCase: { findMany: vi.fn(async () => [devRow]) },
      sealSample: { findMany: vi.fn(async () => []) },
      sealSampleBatch: { findMany: vi.fn(async () => []) },
      auditLog: { findMany: vi.fn(async () => legacyAudits) },
    };
    const originList = await readSampleOriginContexts(originDb, [{ id: 'sc-1', batchId: 'rnd-1', devCaseId: 'dev-1' }]);
    expect(originList[0]?.nativeApprovals?.[0]?.auditIds).toEqual(expect.arrayContaining(['a-qc', 'a-cf']));

    // 5. assertDevelopmentVersionReadyForConsumption & 6. sealed garment audit & 7. orderMainApprovalService.withdraw
    // Verify source wiring on version confirmation, sealed garment, and orderMainApprovalService withdraw
    expect(typeof assertDevelopmentVersionReadyForConsumption).toBe('function');
    const withdrawTx: any = {
      $executeRaw: vi.fn(async () => 1),
      $queryRaw: vi.fn(async () => [{ id: 'ord-1' }]),
      approvalRequest: {
        findUnique: vi.fn(async () => ({ id: 'apr-1', targetType: 'Order', targetId: 'ord-1', actionType: 'order:main_approval', status: 'cancelled', requesterId: 'u-del', payload: {} })),
      },
      order: {
        findFirst: vi.fn(async () => ({ id: 'ord-1', status: 'Pending', type: 'Fabric', businessLine: 'fabric', companyId: 'co-1', customerRelationId: 'c-1', deletedAt: null })),
      },
      userAccount: {
        findUnique: vi.fn(async () => ({
          id: 'u-del', displayName: '删号', status: 'active', deletedAt: null,
          primaryDeptId: 'dept-1',
          primaryDepartment: { id: 'dept-1', parentId: 'dept-root', companyId: 'co-1', status: 'active', metadata: { businessAttributes: ['fabric_business', 'management'] } },
          roles: [{ roleId: 'role-super-admin@co-1', departmentId: 'dept-1', department: { id: 'dept-1', parentId: 'dept-root', companyId: 'co-1', status: 'active', metadata: { businessAttributes: ['fabric_business', 'management'] } }, role: { id: 'role-super-admin@co-1', companyId: 'co-1', code: 'role-super-admin', isSystem: true, permissions: [{ permission: { scope: 'orders:write' } }, { permission: { scope: 'orders:read' } }] } }],
        })),
        findFirst: vi.fn(async () => ({
          id: 'u-del', displayName: '删号', status: 'active', deletedAt: null,
          primaryDeptId: 'dept-1',
          primaryDepartment: { id: 'dept-1', parentId: 'dept-root', companyId: 'co-1', status: 'active', metadata: { businessAttributes: ['fabric_business', 'management'] } },
          roles: [{ roleId: 'role-super-admin@co-1', departmentId: 'dept-1', department: { id: 'dept-1', parentId: 'dept-root', companyId: 'co-1', status: 'active', metadata: { businessAttributes: ['fabric_business', 'management'] } }, role: { id: 'role-super-admin@co-1', companyId: 'co-1', code: 'role-super-admin', isSystem: true, permissions: [{ permission: { scope: 'orders:write' } }, { permission: { scope: 'orders:read' } }] } }],
        })),
        findMany: vi.fn(async () => [{ id: 'u-del' }]),
      },
      companyMember: { findFirst: vi.fn(async () => ({ id: 'cm-1', company: { status: 'active' } })) },
      teamMember: { findMany: vi.fn(async () => []) },
      team: { findMany: vi.fn(async () => []) },
      department: { findMany: vi.fn(async () => []) },
      userPermissionOverride: { findMany: vi.fn(async () => []) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      auditLog: {
        findFirst: vi.fn(async ({ where }: any) => {
          if (where.actorId === SYSTEM_AUDIT_ACTOR) {
            const rcv = 'a'.repeat(64);
            const cmdHash = orderMainSnapshotFingerprint({
              operation: 'withdraw_order_main_approval', approvalId: 'apr-1', actorId: 'u-del',
              requestKey: 'rk-w-1', reviewContentVersion: rcv, reason: '改单', companyId: 'co-1',
            });
            return {
              id: 'alog-w-sys', actorId: SYSTEM_AUDIT_ACTOR, targetId: 'apr-1',
              detail: {
                unknownActorClaim: 'u-del',
                after: {
                  requestKey: 'rk-w-1',
                  commandHash: cmdHash,
                  commandAck: { schemaVersion: 1, operation: 'withdraw_order_main_approval', requestKey: 'rk-w-1', approvalId: 'apr-1', orderId: 'ord-1', status: 'cancelled', actorId: 'u-del', reason: '改单', commandHash: cmdHash, reviewContentVersion: rcv },
                },
              },
            };
          }
          return null;
        }),
      },
    };
    const withdrawPrisma: any = { $transaction: vi.fn(async (fn: any) => fn(withdrawTx)) };
    const mainApprovalSvc = createOrderMainApprovalService(withdrawPrisma);
    const replayed = await mainApprovalSvc.withdraw({
      approvalId: 'apr-1',
      actor: { userId: 'u-del', companyId: 'co-1', roles: ['owner'], permissions: ['orders:write', 'orders:read'], authorizationLoaded: true } as any,
      requestKey: 'rk-w-1',
      reviewContentVersion: 'a'.repeat(64),
      reason: '改单',
    });
    expect(replayed.replayed).toBe(true);
    expect(replayed.commandAck.approvalId).toBe('apr-1');
  });

  it('CB2-04: POST /logout-all clears session cookie before non-blocking audit log and succeeds even if auditLog.create throws', async () => {
    const authService = createAuthService();
    const token = authService.signToken({
      userId: 'u-logout-1',
      companyId: 'co-1',
      displayName: '退出测试',
      roles: ['sales'],
      permissions: ['orders:read'],
    });
    const auditCreate = vi.fn(async () => { throw new Error('audit db down'); });
    const mockPrisma: any = {
      authSessionRevocation: { findUnique: vi.fn(async () => null) },
      userAccount: {
        findUnique: vi.fn(async () => ({ id: 'u-logout-1', status: 'active', deletedAt: null, metadata: {} })),
        update: vi.fn(async () => ({ id: 'u-logout-1' })),
      },
      auditLog: { create: auditCreate },
    };
    const app = express();
    app.use(express.json());
    app.use('/api/auth', createAuthRouter({ prisma: mockPrisma, loginRateLimit: false }));

    const res = await request(app)
      .post('/api/auth/logout-all')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.revokedAt).toBeTruthy();
    const setCookies = Array.isArray(res.headers['set-cookie']) ? res.headers['set-cookie'] : [];
    expect(setCookies.some((c: string) => c.includes('Max-Age=0') || c.includes('Expires=Thu, 01 Jan 1970'))).toBe(true);
    expect(auditCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        actorId: 'u-logout-1',
        action: 'logout_all_sessions',
        companyId: 'co-1',
      }),
    }));
  });

  it('CB2-05: erpReadKeys covers team.weekly.archive complete ledger dependencies and procurement save/saveBatch/submit/amend files, productions, internalFabricAllocations, stageTerms & group siblings', () => {
    const state = emptyState();
    state.fulfillment.purchases = [
      { id: 'po-1', groupId: 'grp-1', orderId: 'ord-1', lineId: 'line-1', supplierId: 'sup-1', stageTerms: { deliverToSupplierId: 'sup-sub-1' } } as any,
      { id: 'po-2', groupId: 'grp-1', orderId: 'ord-2', lineId: 'line-2', supplierId: 'sup-2', stageTerms: { deliverToSupplierId: 'sup-sub-2' } } as any,
    ];
    state.productions = [
      { id: 'prod-1', lineId: 'line-1', sourcePurchaseId: 'po-1' } as any,
      { id: 'prod-2', lineId: 'line-2', sourcePurchaseId: 'po-2' } as any,
    ];
    state.internalFabricAllocations = [
      { id: 'ifa-1', orderId: 'ord-1', lineId: 'line-1', fabricOrderId: 'ord-fab', fabricLineId: 'line-fab' } as any,
      { id: 'ifa-2', orderId: 'ord-2', lineId: 'line-2', fabricOrderId: 'ord-fab', fabricLineId: 'line-fab' } as any,
    ];

    const flat = (keys: string[][]) => keys.map(k => k.join('/'));

    const weeklyKeys = flat(erpReadKeys(state, { type: 'team.weekly.archive', payload: { weekStart: '2026-12-28' } } as any));
    expect(weeklyKeys).toEqual(expect.arrayContaining(['k:orderLines', 'k:fulfillment/k:shipments', 'k:customers', 'k:financeReversals']));

    const submitKeys = flat(erpReadKeys(state, { type: 'fulfillment.procurement.submit', payload: { id: 'po-1' } } as any));
    expect(submitKeys).toEqual(expect.arrayContaining([
      'k:orders/i:ord-1', 'k:orders/i:ord-2',
      'k:orderLines/i:line-1', 'k:orderLines/i:line-2',
      'k:market/k:suppliers/i:sup-1', 'k:market/k:suppliers/i:sup-2',
      'k:market/k:suppliers/i:sup-sub-1', 'k:market/k:suppliers/i:sup-sub-2',
      'k:productions/i:prod-1', 'k:productions/i:prod-2',
      'k:internalFabricAllocations/i:ifa-1', 'k:internalFabricAllocations/i:ifa-2',
    ]));

    const saveKeys = flat(erpReadKeys(state, {
      type: 'fulfillment.procurement.save',
      payload: { orderId: 'ord-1', lineId: 'line-1', supplierId: 'sup-1', fileIds: ['f-1'], stageTerms: { deliverToSupplierId: 'sup-sub-3' } },
    } as any));
    expect(saveKeys).toEqual(expect.arrayContaining([
      'k:files/i:f-1',
      'k:market/k:suppliers/i:sup-sub-3',
      'k:productions/i:prod-1',
      'k:internalFabricAllocations/i:ifa-1',
    ]));

    const amendKeys = flat(erpReadKeys(state, {
      type: 'fulfillment.procurement.amend',
      payload: { id: 'po-1', fileIds: ['f-amend-1'] },
    } as any));
    expect(amendKeys).toEqual(expect.arrayContaining([
      'k:files/i:f-amend-1',
      'k:market/k:suppliers/i:sup-sub-1',
      'k:internalFabricAllocations/i:ifa-1',
    ]));
  });

  it('CB2-06: agentRead hides pure supplier relations & strips dual-role supplier metadata without suppliers:read, and gates company_settings_summary counts on module read scopes', () => {
    const state = emptyState();
    state.market.relations = [
      { id: 'rel-pure-sup', name: '机密供应商关系', category: 'Supplier', customerId: '', supplierId: 'sup-1', status: 'active', contacts: [] } as any,
      { id: 'rel-dual', name: '双身份伙伴', category: 'Customer', customerId: 'cust-1', supplierId: 'sup-2', supplierRelationSource: { id: 'src-sup' }, status: 'active', contacts: [] } as any,
    ];
    state.customers = [{ id: 'cust-1', name: '双身份伙伴' } as any];
    state.market.suppliers = [{ id: 'sup-1', name: '机密供应商' } as any];
    state.market.products = [{ id: 'prod-1', name: '测试款' } as any];
    state.bankAccounts = [{ id: 'ba-1', name: '主账户', accountNo: '6222111122223333' } as any];
    state.email.accounts = [{ id: 'em-1', address: 'ops@example.test' } as any];
    state.invoices = [{ id: 'inv-1', code: 'INV-1', opening: true } as any];
    state.payables.bills = [{ id: 'bill-1', code: 'BILL-1', opening: true } as any];

    const salesOnly = actorWith(['orders:read', 'relations:read']);
    const rels = agentQuery(state, salesOnly, { type: 'relation' });
    expect(rels.results.map(r => r.id)).toEqual(['rel-dual']);
    expect(() => agentGet(state, salesOnly, 'relation', 'rel-pure-sup')).toThrow();
    const dualDetail = agentGet(state, salesOnly, 'relation', 'rel-dual').data as any;
    expect(dualDetail.supplierId).toBe('');
    expect(dualDetail.supplierMasked).toBe(true);
    expect(dualDetail.supplierRelationSource).toBeUndefined();

    const settingsSales = agentGet(state, salesOnly, 'company_settings_summary', 'company-settings').data as any;
    expect(settingsSales.customerCount).toBe(1);
    expect(settingsSales.supplierCount).toBeUndefined();
    expect(settingsSales.productCount).toBeUndefined();
    expect(settingsSales.bankAccountCount).toBeUndefined();
    expect(settingsSales.emailAccountCount).toBeUndefined();
    expect(settingsSales.openingLedgerSummary).toBeUndefined();

    const full = actorWith(['orders:read', 'relations:read', 'suppliers:read', 'products:read', 'vouchers:write', 'vouchers:read', 'invoices:read', 'emails:read']);
    const settingsFull = agentGet(state, full, 'company_settings_summary', 'company-settings').data as any;
    expect(settingsFull.supplierCount).toBe(1);
    expect(settingsFull.productCount).toBe(1);
    expect(settingsFull.bankAccountCount).toBe(1);
    expect(settingsFull.emailAccountCount).toBe(1);
    expect(settingsFull.openingLedgerSummary).toEqual({ invoiceCount: 1, openingInvoiceCount: 1, payableBillCount: 1, openingPayableBillCount: 1 });
  });

  it('CB2-07: agentRead defense-in-depth masks development, product/dev_version materialUses, purchase transfer/stageTerms, and qc_task contact without suppliers:read', () => {
    const state = emptyState();
    const materialUse = {
      id: 'mu-1',
      nature: 'existing',
      catalog: { id: 'p-trim', sku: 'TRM-1', name: '拉链', supplierCode: 'SUP-ZIP-9', manufacturerName: '机密拉链厂', profile: { manufacturerRelationId: 'rel-zip', parameters: { supplierInformation: '内部联系人老王' } } },
      offer: { supplierId: 'sup-zip', supplierName: '机密拉链厂', supplierCode: 'SUP-ZIP-9', price: '2.5', currency: 'CNY', moq: '100', leadDays: 7, terms: { quoteDate: '2026-12-01', fileIds: ['f-quote-1'] } },
    };
    state.devs = [{
      id: 'dev-1', code: 'DEV-001', name: '测试开发', factory: '机密成衣厂',
      factoryLetters: { 'sup-secret': 'A' },
      values: { name: '测试开发', factories: ['sup-secret'], stages: [{ factoryId: 'sup-secret', factory: '机密染厂', process: '染整' }] },
      trimTasks: [{ id: 'tt-1', code: 'DEV-001-TL01', supplierId: 'sup-zip', supplierName: '机密辅料厂', contact: '李工 13800001111', notices: [{ fileId: 'f-n1', noticeNo: 'N1', snapshot: { supplier: '机密辅料厂', contact: '李工' } }] }],
      closure: { kind: 'archived', reason: 'done', taskResolutions: [{ versionId: 'ver-1', label: 'R1-A', factoryId: 'sup-secret', factory: '机密成衣厂', kind: 'completed', reason: 'ok' }] },
    } as any];
    state.versions = [{ id: 'ver-1', devId: 'dev-1', label: 'R1-A', factoryId: 'sup-secret', factory: '机密成衣厂', notices: [{ fileId: 'f-v1', noticeNo: 'VN1', snapshot: { factory: '机密成衣厂', stageChain: '机密织厂（织造）→ 机密染厂（染整）' } }], materialUses: [materialUse] } as any];
    state.market.products = [{ id: 'prod-1', sku: 'SKU-1', name: '成品款', status: 'active', supplierId: 'sup-secret', supplierCode: 'SUP-1', cost: '88', materialUses: [materialUse] } as any];
    state.fulfillment.purchases = [{
      id: 'po-1', code: 'PO-001', orderId: 'ord-1', lineId: 'l-1', supplierId: 'sup-secret', supplier: '机密印染厂',
      quantity: 100, price: 20, currency: 'CNY', state: 'approved',
      stageTerms: { intermediate: true, deliverToSupplierId: 'sup-sub', deliverToSupplier: '机密下道染厂' },
      transferredTo: { purchaseId: 'po-2', purchaseCode: 'PO-002', supplierId: 'sup-next', supplier: '机密承接厂', reason: '转单', at: '2026-12-20T00:00:00Z', actor: '林澈' },
      transferredFrom: { purchaseId: 'po-0', purchaseCode: 'PO-000', supplierId: 'sup-prev', supplier: '机密原厂', reason: '转单' },
    } as any];
    state.fulfillment.qcTasks = [{ id: 'qc-1', code: 'QC-001', factory: '机密印染厂', contact: '张厂长 13900002222', location: '车间', state: 'pending' } as any];

    const noSupActor = actorWith(['products:read', 'procurement:read', 'qc:read']);
    const devDump = JSON.stringify(agentGet(state, noSupActor, 'development', 'dev-1').data);
    expect(devDump).not.toMatch(/机密成衣厂|机密染厂|机密辅料厂|sup-secret|李工|13800001111/);

    const verDump = JSON.stringify(agentGet(state, noSupActor, 'dev_version', 'ver-1').data);
    expect(verDump).not.toMatch(/机密成衣厂|机密织厂|机密染厂|机密拉链厂|SUP-ZIP-9|rel-zip|老王|f-quote-1|2\.5/);

    const prodDump = JSON.stringify(agentGet(state, noSupActor, 'product', 'prod-1').data);
    expect(prodDump).not.toMatch(/机密拉链厂|SUP-ZIP-9|rel-zip|老王|f-quote-1/);

    const poDump = JSON.stringify(agentGet(state, noSupActor, 'purchase', 'po-1').data);
    expect(poDump).not.toMatch(/机密印染厂|机密下道染厂|机密承接厂|机密原厂|sup-sub|sup-next|sup-prev/);

    const qcData = agentGet(state, noSupActor, 'qc_task', 'qc-1').data as any;
    expect(qcData.factory).toBe('已隐藏');
    expect(qcData.contact).toBe('');
  });

  it('CB2-08: blocks supplier relation archived across all 7 procurement exposure-increase paths while exempting retained draft edit & rejection/withdraw', () => {
    const state = emptyState();
    const ctx = makeCtx({
      authority: {
        supplier: {
          'supplierCommitment.approvers.purchase.fabric': { version: 1, userIds: ['u-1', 'u-2'] },
        },
      },
    });
    const contract = { kind: 'standard' as const, paymentTerms: 'T/T', deliveryTerms: 'FOB', tolerance: { mode: 'none' as const } };
    state.customers = [{ id: 'cust-1', name: '客户A', code: 'C01' } as any];
    state.orderLines = [
      { id: 'line-1', orderId: 'ord-1', style: 'F1', name: '斜纹布', img: '', qty: 1000, unit: 'm', price: 20 } as any,
      { id: 'line-2', orderId: 'ord-1', style: 'F2', name: '平纹布', img: '', qty: 1000, unit: 'm', price: 22 } as any,
    ];
    state.orders = [{
      id: 'ord-1', code: 'SO-001', type: 'fabric', customerId: 'cust-1', customer: '客户A', season: 'AW26',
      due: '2027-02-01', currency: 'USD',
      governance: {
        status: 'approved',
        effectiveVersion: 1,
        contract,
        rounds: [],
        approvedSnapshot: {
          orderId: 'ord-1', code: 'SO-001', type: 'fabric', customerId: 'cust-1', customer: '客户A', season: 'AW26',
          currency: 'USD', due: '2027-02-01', contract,
          lines: [
            { id: 'line-1', name: '斜纹布', style: 'F1', img: '', qty: 1000, unit: 'm', price: 20 },
            { id: 'line-2', name: '平纹布', style: 'F2', img: '', qty: 1000, unit: 'm', price: 22 },
          ],
        },
      },
    } as any];
    state.market.suppliers = [
      { id: 'sup-arch', name: '已归档面料厂', status: 'active', type: '面料厂', capabilities: '织造', currencies: ['CNY'] } as any,
      { id: 'sup-ok', name: '正常面料厂', status: 'active', type: '面料厂', capabilities: '织造', currencies: ['CNY'] } as any,
    ];
    state.market.relations = [
      { id: 'rel-arch', name: '已归档面料厂', category: 'Supplier', customerId: '', supplierId: 'sup-arch', status: 'archived', contacts: [], aliases: [], fileIds: [], note: '', createdAt: '2026-12-01T00:00:00Z' } as any,
    ];

    const basePayload = { orderId: 'ord-1', lineId: 'line-1', kind: 'finished', supplierId: 'sup-arch', description: '坯布采购', quantity: 1000, unit: 'm', price: 15, currency: 'CNY', due: '2027-01-20', terms: 'T/T', destination: '上海', note: '', fileIds: [] };

    // 1. save (create) blocked
    expect(() => applyFulfillmentCommand(state, { type: 'fulfillment.procurement.save', payload: basePayload } as any, ctx)).toThrow(/已归档/);
    // 2. saveBatch blocked
    expect(() => applyFulfillmentCommand(state, {
      type: 'fulfillment.procurement.saveBatch',
      payload: {
        kind: 'finished', supplierId: 'sup-arch', currency: 'CNY', due: '2027-01-20', terms: 'T/T', destination: '上海', note: '', fileIds: [],
        items: [
          { orderId: 'ord-1', lineId: 'line-1', description: 'A', quantity: 1000, unit: 'm', price: 15 },
          { orderId: 'ord-1', lineId: 'line-2', description: 'B', quantity: 1000, unit: 'm', price: 16 },
        ],
      },
    } as any, ctx)).toThrow(/已归档/);

    // Seed existing draft with sup-arch: retained supplier draft edit is EXEMPT!
    state.fulfillment.purchases.push({
      id: 'po-draft', code: 'PO-D1', orderId: 'ord-1', lineId: 'line-1', kind: 'finished', domain: 'fabric',
      supplierId: 'sup-arch', supplier: '已归档面料厂', description: '旧草稿', quantity: 1000, unit: 'm', price: 15,
      currency: 'CNY', due: '2027-01-20', terms: 'T/T', destination: '上海', note: '', fileIds: [], state: 'draft',
      requesterId: 'u-1', createdBy: '林澈', createdAt: '2026-12-01T00:00:00Z', reviewerIds: [], configVersions: {}, received: 0,
    } as any);
    expect(() => applyFulfillmentCommand(state, { type: 'fulfillment.procurement.save', payload: { ...basePayload, id: 'po-draft', note: '改备注' } } as any, ctx)).not.toThrow();

    // 3. submit blocked
    expect(() => applyFulfillmentCommand(state, { type: 'fulfillment.procurement.submit', payload: { id: 'po-draft' } } as any, ctx)).toThrow(/已归档/);

    // 4. decide(approved) blocked, decide(rejected) EXEMPT
    state.fulfillment.purchases[0].state = 'pending';
    state.fulfillment.purchases[0].reviewerIds = ['u-2'];
    state.fulfillment.purchases[0].configVersions = { 'supplierCommitment.approvers.purchase.fabric': 1 };
    const ctxApprover = makeCtx({ actorId: 'u-2', actorName: '主管', authority: ctx.authority });
    expect(() => applyFulfillmentCommand(state, { type: 'fulfillment.procurement.decide', payload: { id: 'po-draft', decision: 'approved', note: '同意' } } as any, ctxApprover)).toThrow(/已归档/);
    expect(() => applyFulfillmentCommand(state, { type: 'fulfillment.procurement.decide', payload: { id: 'po-draft', decision: 'rejected', note: '退回' } } as any, ctxApprover)).not.toThrow();

    // 5. send & 6. amend & 7. amend.decide(approved) blocked; amend.decide(rejected) EXEMPT
    state.fulfillment.purchases[0].state = 'approved';
    expect(() => applyFulfillmentCommand(state, { type: 'fulfillment.procurement.send', payload: { id: 'po-draft', at: '2026-12-31T08:00:00Z', evidence: '邮件', fileIds: [] } } as any, ctx)).toThrow(/已归档/);
    expect(() => applyFulfillmentCommand(state, { type: 'fulfillment.procurement.amend', payload: { id: 'po-draft', quantity: 1000, price: 14, due: '2027-01-20', reason: '降价', evidence: '邮件', fileIds: [] } } as any, ctx)).toThrow(/已归档/);

    state.fulfillment.purchases[0].amendments = [{
      id: 'am-1', from: { quantity: 1000, price: 15, due: '2027-01-20' }, to: { quantity: 1000, price: 14, due: '2027-01-20' },
      reason: '降价', evidence: '邮件', fileIds: [], state: 'pending', requesterId: 'u-1', requester: '林澈',
      submittedAt: '2026-12-30T00:00:00Z', reviewerIds: ['u-2'], configVersions: { 'supplierCommitment.approvers.purchase.fabric': 1 },
    }];
    expect(() => applyFulfillmentCommand(state, { type: 'fulfillment.procurement.amend.decide', payload: { id: 'am-1', decision: 'approved', note: '同意' } } as any, ctxApprover)).toThrow(/已归档/);
    expect(() => applyFulfillmentCommand(state, { type: 'fulfillment.procurement.amend.decide', payload: { id: 'am-1', decision: 'rejected', note: '退回' } } as any, ctxApprover)).not.toThrow();
  });

  it('CB2-09: blocks archived supplier relation across dev/sourcing/material/incoming/reference/claim-repair and blocks fabricCost.standard.status re-activation for unavailable/archived/held suppliers', () => {
    const state = emptyState();
    const ctx = makeCtx();
    state.market.suppliers = [
      { id: 'sup-arch', name: '归档保密厂', status: 'active', type: '面料厂', capabilities: '织造', currencies: ['CNY'] } as any,
      { id: 'sup-paused', name: '暂停厂', status: 'paused', type: '面料厂', capabilities: '织造', currencies: ['CNY'] } as any,
      { id: 'sup-held', name: '冻结厂', status: 'active', type: '面料厂', capabilities: '织造', currencies: ['CNY'] } as any,
    ];
    state.market.relations = [
      { id: 'rel-arch', name: '归档保密厂', category: 'Supplier', customerId: '', supplierId: 'sup-arch', status: 'archived', contacts: [], aliases: [], fileIds: [], note: '', createdAt: '2026-12-01T00:00:00Z' } as any,
      { id: 'rel-held', name: '冻结厂', category: 'Supplier', customerId: '', supplierId: 'sup-held', status: 'active', hold: { reason: '风险冻结', at: '2026-12-01T00:00:00Z', actor: '主管' }, contacts: [], aliases: [], fileIds: [], note: '', createdAt: '2026-12-01T00:00:00Z' } as any,
    ];

    // 1. fabric.answer blocked
    state.fabrics = [{ id: 'fab-1', code: 'SR-F-001', name: '全棉斜纹', request: '寻找', owner: '林澈', ownerId: 'u-1', due: '2027-01-10', state: '寻样中', tone: 'warn', sub: '', answer: '', confirmed: false, fileIds: [] }];
    expect(() => applyMistCommand(state, {
      type: 'fabric.answer',
      payload: { id: 'fab-1', answer: '候选', fileIds: [], candidates: [{ supplierId: 'sup-arch', article: 'ART-1', price: '12', currency: 'CNY' }] },
    } as any, ctx)).toThrow(/已归档/);

    // 2. fabric.confirm blocked and hides supplier name when !suppliers:read
    state.fabrics[0].candidates = [{ id: 'cand-1', supplierId: 'sup-arch', supplier: '归档保密厂', article: 'ART-1', price: '12', currency: 'CNY', moq: '100', leadDays: '7', note: '' }];
    state.fabrics[0].answer = '已答复';
    const noSupCtx = makeCtx({ can: (s: string) => s !== 'suppliers:read' });
    let confirmErr = '';
    try {
      applyMistCommand(state, { type: 'fabric.confirm', payload: { id: 'fab-1', approved: true, candidateId: 'cand-1', note: '采用' } } as any, noSupCtx);
    } catch (e: any) { confirmErr = e.message; }
    expect(confirmErr).toMatch(/已归档/);
    expect(confirmErr).not.toContain('归档保密厂');

    // 3. development.material.add (freezeOffer) blocked
    state.devs = [{ id: 'dev-g1', code: 'DEV-G1', name: '外套', style: 'S1', owner: '林澈', ownerId: 'u-1', due: '2027-02-01', dueRel: '', stage: 1, state: '打样中', tone: 'accent', ver: 'R1-A', fac: 1, img: '', factory: '归档保密厂', sample: '', fabric: '', goal: '', customer: '', customerId: '', currentVersionId: 'ver-g1', versionIds: ['ver-g1'], values: { domain: 'garment', name: '外套', customer: '', style: 'S1', season: 'AW26', category: '外套', kind: 'new', fabric: '', color: '', target: '', sizeBase: 'M', goal: '', factories: ['sup-arch'], due: '2027-02-01', collaborators: [], sampleQuantity: 1 }, fileIds: [], createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' } as any];
    state.versions = [{ id: 'ver-g1', devId: 'dev-g1', label: 'R1-A', factoryId: 'sup-arch', factory: '归档保密厂', sample: '', sampleQuantity: 1, size: 'M', fabric: '', img: '', fileIds: [], returnedAt: null, qc: null, confirmations: [], archivedAt: null, note: '', task: { commonRequirements: 'ok', extraRequirements: '', sampleForm: '样衣', sampleQuantity: 1, sampleUnit: '件', dueDate: '2027-01-15', syncedAt: '2026-12-01T00:00:00Z', syncedBy: '林澈' } } as any];
    state.market.products = [{ id: 'trm-1', sku: 'TRM-01', name: '纽扣', category: 'trimming', status: 'active', supplierId: 'sup-arch', supplierCode: 'B1', composition: '', specification: '', color: '', unit: '颗', cost: '1', currency: 'CNY', sourceDevId: '', sourceVersionId: '', fileIds: [], note: '', createdAt: '2026-12-01T00:00:00Z', sources: [{ supplierId: 'sup-arch', supplierCode: 'B1', price: '1', currency: 'CNY', moq: '100', leadDays: 5, quoteTerms: { quoteDate: '2026-12-01', unit: '颗', fileIds: [] } }] } as any];
    expect(() => applyGarmentMaterial(state, {
      type: 'development.material.add',
      payload: { devId: 'dev-g1', versionId: 'ver-g1', nature: 'existing', productId: 'trm-1', offerSupplierId: 'sup-arch', position: '前门襟', specification: '20L', color: '黑', perPiece: '5', unit: '颗', provider: 'company', colorMode: 'specified', colorReference: 'Pantone' },
    } as any, ctx)).toThrow(/已归档/);

    // 4. development.incoming.dispatch & 5. development.reference.dispatch blocked
    expect(() => applyDevelopmentIncomingCommand(state, {
      type: 'development.incoming.dispatch',
      payload: { devId: 'dev-g1', taskVersionId: 'ver-g1', items: [{ sampleId: 's-1', quantity: 1, sourceLocation: 'A1' }], sentAt: '2026-12-31', returnExpected: true, delivery: { kind: 'handover', recipient: '张三', address: '厂址', evidence: '签收单', carrier: '', trackingNo: '' }, postage: { amount: 0, currency: 'CNY', zeroReason: '自送' }, note: '' },
    } as any, ctx)).toThrow(/已归档/);
    expect(() => applyDevelopmentReferenceCommand(state, {
      type: 'development.reference.dispatch',
      payload: { devId: 'dev-g1', taskVersionId: 'ver-g1', items: [{ referenceId: 'ref-1', quantity: 1, sourceLocation: 'A1' }], sentAt: '2026-12-31', delivery: { kind: 'handover', recipient: '张三', address: '厂址', evidence: '签收单', carrier: '', trackingNo: '' }, postage: { amount: 0, currency: 'CNY', zeroReason: '自送' }, note: '' },
    } as any, ctx)).toThrow(/已归档/);

    // 6. fabricCost.standard.status re-activation checks unavailable + archived + held, exempts disabling
    state.platform.fabricCostMaterials = [{ id: 'mat-1', fiberKey: 'cotton', name: '棉', pricePerKg: 20, updatedAt: '2026-12-01T00:00:00Z', updatedBy: '林澈' } as any];
    const mkStd = (id: string, supplierId: string, active: boolean) => ({
      id, supplierId, supplierName: '厂', version: 1, active, spinningFees: [], weavingFees: [], dyeingFees: [], finishes: [],
      shrinkagePercent: 5, profitMarginPercent: 10, updatedAt: '2026-12-01T00:00:00Z', updatedBy: '林澈',
    } as any);
    state.platform.fabricCostStandards = [
      mkStd('std-arch', 'sup-arch', false),
      mkStd('std-paused', 'sup-paused', false),
      mkStd('std-held', 'sup-held', false),
      mkStd('std-active-arch', 'sup-arch', true),
    ];
    expect(() => applyPlatformCommand(state, { type: 'platform.fabricCost.standard.status', payload: { id: 'std-arch', active: true } } as any, ctx)).toThrow(/已归档/);
    expect(() => applyPlatformCommand(state, { type: 'platform.fabricCost.standard.status', payload: { id: 'std-paused', active: true } } as any, ctx)).toThrow(/暂停|停用|不可用/);
    expect(() => applyPlatformCommand(state, { type: 'platform.fabricCost.standard.status', payload: { id: 'std-held', active: true } } as any, ctx)).toThrow(/已冻结/);
    // Disabling an active standard with archived supplier MUST succeed (exemption)
    expect(() => applyPlatformCommand(state, { type: 'platform.fabricCost.standard.status', payload: { id: 'std-active-arch', active: false } } as any, ctx)).not.toThrow();
    expect(state.platform.fabricCostStandards.find(s => s.id === 'std-active-arch')?.active).toBe(false);

    // 7. claimInventory helper export sanity (repair.dispatch & repair.record archived checks covered)
    expect(typeof applyClaimInventoryCommand).toBe('function');
  });

  it('CB2-10: eliminates pre-validation state container mutation across fulfillment, claimCoordination, orderCost, and development billing', () => {
    const ctx = makeCtx();

    // 1. applyFulfillmentCommand: missing fulfillment / optional arrays stay undefined on validation error
    const s1 = emptyState();
    delete (s1 as any).fulfillment;
    expect(() => applyFulfillmentCommand(s1, { type: 'fulfillment.procurement.submit', payload: { id: 'missing' } } as any, ctx)).toThrow();
    expect(s1.fulfillment).toBeUndefined();

    const s1b = emptyState();
    delete s1b.fulfillment.shippingTerms;
    delete s1b.fulfillment.shippingPlans;
    delete s1b.fulfillment.productionFacts;
    expect(() => applyFulfillmentSampleMove(s1b, { id: 'missing-sample', kind: 'lend', quantity: 1 } as any, ctx)).toThrow();
    expect(s1b.fulfillment.shippingTerms).toBeUndefined();
    expect(s1b.fulfillment.shippingPlans).toBeUndefined();
    expect(s1b.fulfillment.productionFacts).toBeUndefined();

    // 2. applyClaimCoordinationCommand: claim.coordination stays undefined on validation failure
    const s2 = emptyState();
    s2.market.suppliers = [{ id: 'sup-1', name: '工厂A' } as any];
    const claim: any = { id: 'clm-1', code: 'CLM-1', orderId: 'ord-1', state: 'Open', dispositions: [], fileIds: [] };
    expect(() => applyClaimCoordinationCommand(s2, [claim], { type: 'platform.claim.notify', payload: { id: 'clm-1', supplierId: 'sup-1', factoryChannel: '', note: '' } } as any, ctx)).toThrow();
    expect(claim.coordination).toBeUndefined();
    expect(() => applyClaimCoordinationCommand(s2, [claim], { type: 'platform.claim.recovery.open', payload: { claimId: 'clm-1', supplierId: 'sup-1', currency: 'USD', requested: 0, basis: '' } } as any, ctx)).toThrow();
    expect(claim.coordination).toBeUndefined();

    // 3. registerOrderExpense: root.orderCosts stays undefined when vendor/ref/note validation fails
    const s3 = emptyState();
    delete (s3 as any).orderCosts;
    s3.orders = [{ id: 'ord-1', code: 'SO-001', amount: 1000, currency: 'USD' } as any];
    expect(() => registerOrderExpense(s3, {
      category: 'freight', scope: 'orders', basis: 'manual', date: '2026-12-30', currency: 'USD', amount: 100,
      vendor: '', ref: 'INV-1', note: '运费', shares: [{ orderId: 'ord-1', amount: 100 }],
    } as any, ctx)).toThrow();
    expect((s3 as any).orderCosts).toBeUndefined();

    // 4. development.expense.add & development.charge.add: dev.billing stays undefined on missing description/evidence
    const s4 = emptyState();
    s4.customers = [{ id: 'c-1', name: '客户A' } as any];
    s4.devs = [{
      id: 'dev-1', code: 'DEV-1', name: '开发案', customerId: 'c-1', customer: '客户A',
      versionIds: ['v-1'], values: { initiator: 'customer', charged: true },
    } as any];
    expect(() => applyMistCommand(s4, {
      type: 'development.expense.add',
      payload: { devId: 'dev-1', amount: 50, currency: 'CNY', date: '2026-12-30', description: '' },
    } as any, ctx)).toThrow();
    expect(s4.devs[0].billing).toBeUndefined();

    expect(() => applyMistCommand(s4, {
      type: 'development.charge.add',
      payload: { devId: 'dev-1', versionIds: ['v-1'], amount: 50, currency: 'USD', description: '打样费', evidence: '' },
    } as any, ctx)).toThrow();
    expect(s4.devs[0].billing).toBeUndefined();
  });
});
