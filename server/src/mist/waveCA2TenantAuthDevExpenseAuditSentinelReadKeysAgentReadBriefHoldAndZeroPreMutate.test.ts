import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createMistState } from '../shared/mistWorkspace';
import { buildAuthTokenPayload, buildLoadedAuthTokenPayload, companyScopedUser } from '../auth/tokenHelpers';
import { createPermissionService, loadEffectivePermissionScopes } from '../auth/permissionService';
import { freshSupplierActor } from '../procurement/supplierContractAccess';
import { assertDevelopmentExpenseAccess, assertDevelopmentFinanceWriteAccess } from '../development/developmentExpenseAccess';
import { assertFabricBatchEvidence, assertFabricCurrentWrite } from '../development/fabricBatchHistory';
import { findCurrentMoqApproval, hashMoqBasis } from '../moq/moqApprovalBasis';
import { moqApprovalFingerprint } from '../orderChanges/quantityPlanMoqGate';
import { buildClaimApprovalPayload, CLAIM_APPROVAL_ACTION, CLAIM_APPROVAL_TARGET, readClaimApprovedFact } from '../claims/claimApprovalFact';
import { readOrderMainRejection, readOrderMainWithdrawal } from '../orders/orderMainApprovalEvidence';
import { SYSTEM_AUDIT_ACTOR } from '../audit/routeAudit';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { erpReadKeys, shipmentReadKeys } from './repository';
import { agentGet, agentQuery, MAX_AGENT_QUERY_OFFSET } from './agentRead';
import { buildDailyBriefFacts } from './dailyBrief';
import { applyMarketCommand } from '../shared/mistMarket';
import { applyGarmentTrimTask } from '../shared/mistGarmentTrimTasks';
import { applyClaimInventoryCommand } from '../shared/mistClaimInventory';
import { applyPayablesCommand } from '../shared/mistPayables';
import { applyOpeningCommand } from '../shared/mistOpeningBalance';
import { applyDevelopmentReferenceCommand } from '../shared/mistDevelopmentSampleReferences';
import type { TokenPayload } from '../auth/service';

const makeCtx = (overrides: Record<string, unknown> = {}) => {
  let n = 0;
  return {
    id: () => `id-${++n}`,
    now: '2026-12-30T08:00:00.000Z',
    actorId: 'u-1',
    actorName: '林澈',
    ...overrides,
  } as any;
};

const emptyState = () => createMistState(makeCtx(), 'empty');

describe('Wave CA2 — Tenant auth fail-closed, dev expense/fabric scope, audit sentinel fallback & companyId stamping, rebase readKeys, agentRead tax/supplier/fileIds, dailyBrief/assistant/offset parity, supplier holds & zero pre-mutation', () => {
  it('CA2-01: normalizes blank companyId to null fail-closed in tokenHelpers/permissionService and blocks ALS vs prior company mismatch in freshSupplierActor', async () => {
    const user = {
      id: 'u-1',
      displayName: '周桐',
      email: 'u1@example.test',
      status: 'active',
      deletedAt: null,
      primaryDeptId: null,
      roles: [
        { roleId: 'role_owner', role: { id: 'role_owner', companyId: 'co-1', code: 'owner', name: '老板', permissions: [{ permission: { scope: 'orders:read' } }] } },
      ],
      departments: [],
    };
    const scopedBlank = companyScopedUser(user, '   ');
    expect(scopedBlank.roles).toHaveLength(0);
    const payloadBlank = buildAuthTokenPayload(user, '   ');
    expect(payloadBlank.permissions).toEqual([]);
    expect(payloadBlank.companyId).toBeUndefined();

    const dbBlank: any = {
      userAccount: {
        findUnique: vi.fn(async ({ select }: any) => {
          const cid = select?.roles?.where?.role?.companyId;
          return {
            ...user,
            roles: cid !== undefined ? user.roles.filter(r => (r.role.companyId ?? null) === cid) : user.roles,
          };
        }),
      },
      companyMember: { findFirst: vi.fn(async () => null) },
      teamMember: { findMany: vi.fn(async () => []) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
    };
    await expect(buildLoadedAuthTokenPayload(dbBlank, user, '   ')).rejects.toThrow(/公司归属/);

    const permSvc = createPermissionService({ prisma: dbBlank });
    const ctxBlank = await permSvc.getUserPermissionContext('u-1', { companyId: '   ' });
    expect(ctxBlank?.scopes).toEqual([]);
    await loadEffectivePermissionScopes(dbBlank, 'u-1', [], '   ');
    expect(dbBlank.userPermissionOverrides.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ companyId: null }),
      }),
    );

    await expect(
      runWithCompanyContext('co-2', () =>
        freshSupplierActor(
          dbBlank,
          { userId: 'u-1', companyId: 'co-1', roles: ['owner'], permissions: ['procurement:read'] } as any,
          'read',
        ),
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
  });

  it('CA2-02: forwards { companyId, platformCompany } in developmentExpenseAccess & fabricBatchHistory and rejects cross-company ALS mismatch', async () => {
    const platUser = {
      id: 'u-plat',
      displayName: 'Support',
      email: 'sup@example.test',
      status: 'active',
      deletedAt: null,
      platformRole: 'platform_admin',
      primaryDeptId: null,
      primaryDepartment: null,
      roles: [],
      departments: [],
    };
    const companyFindFirst = vi.fn(async ({ where }: any) =>
      where?.id === 'co-1' ? { id: 'co-1', name: 'Co 1', status: 'active' } : null,
    );
    const tx: any = {
      developmentCase: {
        findFirst: vi.fn(async () => ({ id: 'dev-1', companyId: 'co-1', ownerId: 'u-plat', customerRelationId: 'rel-c1' })),
      },
      relation: {
        findFirst: vi.fn(async () => ({ id: 'rel-c1' })),
        findUnique: vi.fn(async () => ({ id: 'rel-c1', ownerId: 'u-plat', status: 'active', deletedAt: null })),
      },
      teamShare: { findMany: vi.fn(async () => []) },
      userAccount: {
        findFirst: vi.fn(async () => platUser),
        findUnique: vi.fn(async () => platUser),
      },
      company: { findFirst: companyFindFirst },
      companyMember: { findFirst: vi.fn(async () => null) },
      teamMember: { findMany: vi.fn(async () => []) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
    };
    const prior: any = {
      userId: 'u-plat',
      companyId: 'co-1',
      platformCompany: { companyId: 'co-1', companyName: 'Co 1', startedAt: '2026-12-30T00:00:00Z' },
      roles: ['owner'],
      permissions: ['products:read', 'products:write', 'invoices:read', 'invoices:write'],
      permissionCeiling: ['products:read', 'products:write', 'invoices:read', 'invoices:write'],
    };

    const devCase = await assertDevelopmentExpenseAccess(tx, prior, 'dev-1', 'read');
    expect(devCase.id).toBe('dev-1');
    expect(companyFindFirst).toHaveBeenCalled();

    const finRecipient = await assertDevelopmentFinanceWriteAccess(tx, prior, 'dev-1');
    expect(finRecipient.id).toBe('u-plat');

    await expect(assertFabricCurrentWrite(tx, 'dev-1', 'u-plat', prior)).resolves.toBeUndefined();

    // Cross-company ALS mismatch is rejected fail-closed
    await expect(
      runWithCompanyContext('co-2', () => assertFabricCurrentWrite(tx, 'dev-1', 'u-plat', prior)),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
  });

  it('CA2-03: verifies SYSTEM_AUDIT_ACTOR + detail.unknownActorClaim fallback across MOQ, claim disposition, order main rejection/withdrawal, and fabric batch evidence', async () => {
    const decidedAt = new Date('2026-12-30T08:00:00.000Z');
    const moqBasis = {
      schemaVersion: 1,
      targetType: 'Order',
      targetId: 'ord-1',
      items: [{ key: 'ln-1', label: '主面料', quantity: '50', minimum: '100', unit: '米' }],
    };
    const basisHash = hashMoqBasis(moqBasis);
    const check = {
      applicable: true,
      required: true,
      violated: true,
      basisHash,
      lines: [],
    } as any;
    const basePayload: any = {
      moqBasisVersion: 1,
      moqBasis,
      moqBasisHash: basisHash,
    };
    const fp = moqApprovalFingerprint(basePayload);
    basePayload.contentFingerprint = fp;

    const moqDb: any = {
      approvalRequest: {
        findMany: vi.fn(async () => [
          {
            id: 'ap-moq',
            actionType: 'order:moq-exemption',
            targetType: 'Order',
            targetId: 'ord-1',
            status: 'approved',
            requesterId: 'u-req',
            reviewerId: 'u-legacy',
            bossFinalBypassBy: null,
            decidedAt,
            payload: basePayload,
          },
        ]),
      },
      auditLog: {
        findMany: vi.fn(async () => [
          {
            id: 'aud-moq',
            actorId: SYSTEM_AUDIT_ACTOR,
            detail: {
              unknownActorClaim: 'u-legacy',
              approvalDecisionFact: {
                schemaVersion: 1,
                decisionActorId: 'u-legacy',
                status: 'approved',
                actionType: 'order:moq-exemption',
                targetType: 'Order',
                targetId: 'ord-1',
                decidedAt: decidedAt.toISOString(),
                contentFingerprint: fp,
              },
            },
          },
        ]),
      },
      userAccount: {
        findUnique: vi.fn(async () => ({ status: 'active', deletedAt: null })),
      },
    };
    const moqHit = await findCurrentMoqApproval(moqDb, 'Order', 'ord-1', check);
    expect(moqHit).toBe('ap-moq');

    const claimDisp = { id: 'disp-1', claimCaseId: 'clm-1', dispositionType: 'credit', amount: '100', currency: 'USD', status: 'approved', updatedAt: decidedAt };
    const claimCase = { id: 'clm-1', orderId: 'ord-1', customerRelationId: 'rel-1', status: 'open', claimNo: 'CLM-1' };
    const claimPayload = buildClaimApprovalPayload(claimDisp, claimCase);
    const claimDb: any = {
      $queryRawUnsafe: vi.fn(async () => []),
      approvalRequest: {
        findMany: vi.fn(async () => [
          {
            id: 'ap-claim',
            actionType: CLAIM_APPROVAL_ACTION,
            targetType: CLAIM_APPROVAL_TARGET,
            targetId: 'disp-1',
            status: 'approved',
            requesterId: 'u-req',
            reviewerId: 'u-legacy',
            bossFinalBypassBy: null,
            createdAt: decidedAt,
            decidedAt,
            payload: claimPayload,
          },
        ]),
      },
      auditLog: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([{ id: 'aud-other', actorId: 'u-legacy', detail: { note: 'non-decision' } }])
          .mockResolvedValueOnce([
            {
              id: 'aud-claim',
              actorId: SYSTEM_AUDIT_ACTOR,
              companyId: null,
              detail: {
                unknownActorClaim: 'u-legacy',
                decisionActorAuthority: { authorizationLoaded: true, userId: 'u-legacy', roleIds: ['role_admin'] },
                approvalDecisionFact: {
                  schemaVersion: 1,
                  status: 'approved',
                  actionType: CLAIM_APPROVAL_ACTION,
                  targetType: CLAIM_APPROVAL_TARGET,
                  targetId: 'disp-1',
                  contentFingerprint: claimPayload.contentFingerprint,
                  decisionActorId: 'u-legacy',
                  decidedAt: decidedAt.toISOString(),
                },
              },
            },
          ]),
      },
    };
    const claimFact = await readClaimApprovedFact(claimDb, claimDisp, claimCase);
    expect(claimFact.decisionAuditId).toBe('aud-claim');

    const orderDb: any = {
      auditLog: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({
            id: 'aud-rej',
            actorId: SYSTEM_AUDIT_ACTOR,
            createdAt: decidedAt,
            detail: { unknownActorClaim: 'u-legacy', after: { rejectionReason: '价格未核实', requestedChanges: '请补单价' } },
          })
          .mockResolvedValueOnce({
            id: 'aud-wd',
            actorId: SYSTEM_AUDIT_ACTOR,
            createdAt: decidedAt,
            detail: {
              unknownActorClaim: 'u-legacy',
              after: {
                withdrawnBy: 'u-legacy',
                reason: '客户改单',
                commandAck: { approvalId: 'ap-wd', actorId: 'u-legacy', status: 'cancelled' },
              },
            },
          }),
      },
    };
    const rej = await readOrderMainRejection(orderDb, { id: 'ap-rej', status: 'rejected', reviewerId: 'u-legacy' });
    expect(rej.rejectionReason).toBe('价格未核实');
    const wd = await readOrderMainWithdrawal(orderDb, { id: 'ap-wd', status: 'cancelled' });
    expect(wd.withdrawalReason).toBe('客户改单');
    expect(wd.withdrawnBy).toBe('u-legacy');

    const fabDb: any = {
      auditLog: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({
            id: 'aud-fab',
            actorId: SYSTEM_AUDIT_ACTOR,
            detail: {
              unknownActorClaim: 'u-legacy',
              after: {
                roundFact: { kind: 'approve', before: { status: 'sent' }, after: { status: 'approved' } },
              },
            },
          }),
      },
    };
    await expect(
      assertFabricBatchEvidence(fabDb, {
        id: 'fb-1',
        developmentCaseId: 'dev-1',
        status: 'approved',
        round: 1,
        approvedAt: decidedAt,
        approvedBy: 'u-legacy',
        specSnapshot: {
          fabricHistory: {
            schemaVersion: 1,
            revision: 1,
            events: [
              {
                kind: 'approve',
                round: 1,
                actorId: 'u-legacy',
                auditId: 'aud-fab',
                before: { status: 'sent' },
                after: { status: 'approved' },
              },
            ],
          },
        },
      }),
    ).resolves.toBeUndefined();
  });

  it('CA2-04: verifies companyId + resolveAuditActorId stamping across crmService, teamShareService, quantityPlanMoqGate, platform/settings, and companySettings', () => {
    const readSrv = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf-8');
    const crmSrc = readSrv('crm/crmService.ts');
    expect(crmSrc).toContain('unknownActorClaim');
    expect(crmSrc).toContain('resolveAuditActorId');
    expect(crmSrc).toContain('companyId');

    const teamSrc = readSrv('teams/teamShareService.ts');
    expect(teamSrc).toContain('companyId');

    const qtySrc = readSrv('orderChanges/quantityPlanMoqGate.ts');
    expect(qtySrc).toContain('companyId');

    const platSettingsSrc = readSrv('platform/settings.ts');
    expect(platSettingsSrc).toContain('resolveAuditActorId');

    const compSettingsSrc = readSrv('platform/companySettings.ts');
    expect(compSettingsSrc).toContain('resolveAuditActorId');
  });

  it('CA2-05: completes rebase read keys for warehouse.save, stock.count.decide, team.nudge, and shipments.save', () => {
    const state = emptyState();
    state.fulfillment.warehouses = [
      { id: 'wh-1', code: 'WH-01', name: '厂外仓', custodian: 'supplier', supplierId: 'sup-old', active: true } as any,
    ];
    state.fulfillment.stockTransfers = [
      { id: 'stf-1', stockId: 'stk-1', fromWarehouseId: 'wh-1', toWarehouseId: 'wh-2', quantity: 10 } as any,
    ];
    state.fulfillment.stockCounts = [
      { id: 'sc-1', code: 'CNT-01', warehouseId: 'wh-1', lines: [{ stockId: 'stk-1' }] } as any,
    ];
    state.fulfillment.stock = [
      { id: 'stk-1', warehouseId: 'wh-1', location: 'A-1', quantity: 100 } as any,
    ];
    state.fulfillment.shipments = [
      {
        id: 'shp-1',
        code: 'SHP-01',
        customerId: 'c-1',
        orderId: 'ord-1',
        lines: [{ orderId: 'ord-1', lineId: 'ln-1', stockId: 'stk-1' }],
        fileIds: ['f-1'],
      } as any,
    ];
    state.orders = [{ id: 'ord-1', code: 'SO-01', customerId: 'c-1', type: 'garment' } as any];

    const keyStrings = (keys: string[][]) => keys.map(k => k.join('/'));

    const whKeys = keyStrings(
      erpReadKeys(state, { type: 'fulfillment.claimInventory.warehouse.save', payload: { id: 'wh-1', supplierId: 'sup-new' } } as any),
    );
    expect(whKeys).toContain('k:market/k:suppliers/i:sup-old');
    expect(whKeys).toContain('k:market/k:suppliers/i:sup-new');
    expect(whKeys).toContain('k:fulfillment/k:warehouses/i:wh-1');
    expect(whKeys).toContain('k:fulfillment/k:sampleMovements');

    const newWhKeys = keyStrings(
      erpReadKeys(state, { type: 'fulfillment.claimInventory.warehouse.save', payload: { name: '新仓', supplierId: 'sup-new' } } as any),
    );
    expect(newWhKeys).toContain('k:fulfillment/k:stock');
    expect(newWhKeys).toContain('k:fulfillment/k:sampleMovements');

    const cntKeys = keyStrings(
      erpReadKeys(state, { type: 'fulfillment.stock.count.decide', payload: { id: 'sc-1', decision: 'approve' } } as any),
    );
    expect(cntKeys).toContain('k:fulfillment/k:stockCounts/i:sc-1');
    expect(cntKeys).toContain('k:fulfillment/k:stock/i:stk-1');
    expect(cntKeys).toContain('k:fulfillment/k:warehouses/i:wh-1');

    const nudgeKeys = keyStrings(
      erpReadKeys(state, { type: 'team.nudge', payload: { taskId: 't-1' } } as any),
    );
    expect(nudgeKeys).toContain('k:members');

    const shipKeys = keyStrings(
      shipmentReadKeys(state, {
        type: 'fulfillment.shipments.save',
        payload: {
          id: 'shp-1',
          customerId: 'c-1',
          orderId: 'ord-1',
          lines: [{ orderId: 'ord-1', lineId: 'ln-1', sources: [{ kind: 'warehouse', stockId: 'stk-1' }] }],
          fileIds: ['f-1'],
        },
      } as any),
    );
    expect(shipKeys).toContain('k:market/k:relations');
    expect(shipKeys).toContain('k:fulfillment/k:warehouses');
    expect(shipKeys).toContain('k:fulfillment/k:stockTransfers/i:stf-1');
    expect(shipKeys).toContain('k:fulfillment/k:stockCounts/i:sc-1');
    expect(shipKeys).toContain('k:files/i:f-1');
  });

  it('CA2-06 & CA2-07: applies defense-in-depth sensitive:tax_base, payable fileIds, !suppliers:read masking, and supplier partyHold relations:read gating in agentRead', () => {
    const state = emptyState();
    state.files = [
      { id: 'f-bill', name: 'vat-special.pdf', mimeType: 'application/pdf', size: 100 } as any,
      { id: 'f-pay', name: 'bank-slip.pdf', mimeType: 'application/pdf', size: 100 } as any,
      { id: 'f-req', name: 'req.pdf', mimeType: 'application/pdf', size: 100 } as any,
      { id: 'f-set', name: 'settle.pdf', mimeType: 'application/pdf', size: 100 } as any,
    ];
    state.exportRebate = {
      rates: [],
      claims: [
        {
          id: 'rc-1',
          code: 'RB-01',
          state: 'approved',
          taxable: 50000,
          expected: 6500,
          note: '含进项税 6500',
          approved: { amount: 6500, by: '财务', reason: '按 13% 核准' },
          billAllocations: [{ billId: 'b-1', amount: 50000 }],
          receipts: [
            { id: 'rr-1', receiptId: 'rec-rebate-active', amount: 6500 },
            { id: 'rr-2', receiptId: 'rec-rebate-rev', amount: 1200, reversed: { reason: '退回核查' } },
          ],
          lines: [{ id: 'rl-1', supplier: '华东织造厂', taxable: 50000, rebate: 6500, parts: [{ x: 1 }], inputTaxCap: 6500 }],
        } as any,
      ],
    };
    state.receipts = [
      { id: 'rec-rebate-active', code: 'REC-TAX', currency: 'CNY', amount: 6500, remaining: 6500, payer: '税局' } as any,
      { id: 'rec-cust', code: 'REC-CUST', currency: 'USD', amount: 1000, remaining: 1000, payer: '星辰客户' } as any,
    ];
    state.payables = {
      bills: [
        {
          id: 'b-1',
          code: 'BILL-01',
          supplier: '华东织造厂',
          supplierId: 'sup-1',
          invoiceType: 'vat-special',
          taxAmount: 1300,
          taxRate: '13%',
          note: '专票税额 1300',
          fileIds: ['f-bill'],
          invoiceTypeHistory: [{ at: '2026-12-20', reason: '专票改核', fileIds: ['f-bill'] }],
        } as any,
      ],
      settlements: [
        {
          id: 'st-1',
          code: 'SET-01',
          supplier: '华东织造厂',
          fileIds: ['f-set'],
          confirmation: { deductionFileIds: ['f-set'] },
        } as any,
      ],
      requests: [
        {
          id: 'pr-1',
          code: 'PR-01',
          supplier: '华东织造厂',
          fileIds: ['f-req'],
          payee: { accountName: '华东织造厂', accountNo: '6222021234567890', swift: 'ICBKCNBJ' },
          snapshot: [{ label: '供应商', value: '华东织造厂' }],
        } as any,
      ],
      payments: [
        { id: 'sp-1', code: 'PAY-01', supplier: '华东织造厂', fileIds: ['f-pay'] } as any,
      ],
      plans: [{ id: 'pl-1', code: 'PLAN-01', supplier: '华东织造厂' } as any],
      allocations: [],
      deductions: [{ id: 'ded-1', code: 'DED-01', supplier: '华东织造厂' } as any],
      reversals: [],
      prepaymentMoves: [{ id: 'pm-1', code: 'PM-01', supplier: '华东织造厂' } as any],
    };
    state.productions = [{ id: 'prod-1', code: 'PRD-01', factory: '华东织造厂', factoryId: 'sup-1' } as any];
    state.fulfillment.productionFacts = [
      {
        productionId: 'prod-1',
        revision: 1,
        intakes: [{ id: 'in-1', scope: { factory: '华东织造厂', factoryId: 'sup-1' } }],
      } as any,
    ];
    state.fulfillment.warehouses = [
      { id: 'wh-sup', code: 'WH-S', name: '寄放仓', custodian: 'supplier', supplierId: 'sup-1', active: true } as any,
    ];
    state.versions = [
      {
        id: 'ver-1',
        devId: 'dev-1',
        factoryId: 'sup-1',
        factory: '华东织造厂',
        stages: [{ process: '织造', factoryId: 'sup-1', factory: '华东织造厂' }],
        notices: [{ id: 'n-1', fileId: 'f-notice', snapshot: { factory: '华东织造厂' } }],
      } as any,
    ];
    state.fulfillment.sampleMovements = [
      {
        id: 'sm-1',
        sampleId: 'smp-1',
        kind: 'returnFactory',
        person: '华东织造厂',
        incomingTransfer: { supplierId: 'sup-1', supplierName: '华东织造厂' },
      } as any,
    ];
    state.fulfillment.receipts = [
      {
        id: 'grn-1',
        purchaseId: 'po-1',
        destination: 'supplier',
        location: '华东织造厂',
        materialDelivery: { supplierId: 'sup-1', supplier: '华东织造厂' },
      } as any,
    ];
    state.fulfillment.stockMovements = [
      {
        id: 'stm-1',
        stockId: 'stk-1',
        materialDelivery: { supplierId: 'sup-1', supplier: '华东织造厂' },
      } as any,
    ];
    state.platform.claims = [
      {
        id: 'clm-1',
        code: 'CLM-01',
        coordination: {
          notices: [{ id: 'cn-1', supplierId: 'sup-1', supplierName: '华东织造厂' }],
          recoveries: [{ id: 'cr-1', supplierId: 'sup-1', supplierName: '华东织造厂' }],
        },
      } as any,
    ];
    state.market.suppliers = [{ id: 'sup-1', code: 'SUP-01', name: '华东织造厂' } as any];
    state.market.relations = [
      { id: 'rel-sup', supplierId: 'sup-1', category: 'Supplier', name: '华东织造厂', hold: { reason: '合规冻结', at: '2026-12-20', by: '管理员' } } as any,
    ];

    const restrictedAgent: TokenPayload = {
      userId: 'u-agent',
      actorKind: 'agent',
      roles: ['staff'],
      permissions: [
        'tax:read',
        'invoices:read',
        'vouchers:read',
        'production:read',
        'inventory:read',
        'products:read',
        'procurement:read',
        'aftersales:read',
      ],
    } as any;

    const rc = agentGet(state, restrictedAgent, 'rebate_claim', 'rc-1');
    const rcData = rc.data as any;
    expect(rcData.taxMasked).toBe(true);
    expect(rcData.taxable).toBe(0);
    expect(rcData.expected).toBe(0);
    expect(rcData.billAllocations).toBeUndefined();
    expect(rcData.approved).toEqual({ amount: 0, by: '财务', reason: '' });
    expect(rcData.receipts[0].receiptId).toBe('');
    expect(rcData.receipts[0].amount).toBe(0);
    expect(rcData.receipts[1].reversed.reason).toBe('');
    expect(rcData.lines[0].supplier).toBe('已隐藏');
    expect(rcData.lines[0].parts).toBeUndefined();

    // Active rebate receipt hidden from receipt_record query without sensitive:tax_base
    const recList = agentQuery(state, restrictedAgent, { type: 'receipt_record' });
    expect(recList.results.map(r => r.id)).toEqual(['rec-cust']);

    const bill = agentGet(state, restrictedAgent, 'payable_bill', 'b-1');
    expect((bill.data as any).taxMasked).toBe(true);
    expect((bill.data as any).taxAmount).toBe(0);
    expect((bill.data as any).note).toBe('');
    expect((bill.data as any).fileIds).toEqual([]);
    expect((bill.data as any).invoiceTypeHistory[0].fileIds).toEqual([]);
    expect((bill.data as any).supplier).toBe('已隐藏');
    expect(bill.attachments).toBeUndefined();

    const settle = agentGet(state, restrictedAgent, 'payable_settlement', 'st-1');
    expect((settle.data as any).fileIds).toEqual([]);
    expect((settle.data as any).confirmation.deductionFileIds).toEqual([]);
    expect((settle.data as any).supplier).toBe('已隐藏');

    const req = agentGet(state, restrictedAgent, 'payment_request', 'pr-1');
    expect((req.data as any).fileIds).toEqual([]);
    expect((req.data as any).supplier).toBe('已隐藏');
    expect((req.data as any).payee.accountName).toBe('已隐藏');
    expect((req.data as any).snapshot[0].value).toBe('已隐藏');

    const pay = agentGet(state, restrictedAgent, 'supplier_payment', 'sp-1');
    expect((pay.data as any).fileIds).toEqual([]);
    expect((pay.data as any).supplier).toBe('已隐藏');

    const prod = agentGet(state, restrictedAgent, 'production', 'prod-1');
    expect((prod.productionFact as any).intakes[0].scope.factory).toBe('已隐藏');
    expect((prod.productionFact as any).intakes[0].scope.factoryId).toBe('');

    const wh = agentGet(state, restrictedAgent, 'warehouse', 'wh-sup');
    expect((wh.data as any).supplierId).toBe('');
    expect((wh.data as any).supplierMasked).toBe(true);

    const ver = agentGet(state, restrictedAgent, 'dev_version', 'ver-1');
    expect((ver.data as any).factory).toBe('已隐藏');
    expect((ver.data as any).stages[0].factory).toBe('已隐藏');
    expect((ver.data as any).notices[0].fileId).toBe('');
    expect((ver.data as any).notices[0].snapshot.factory).toBe('已隐藏');

    const sm = agentGet(state, restrictedAgent, 'sample_movement', 'sm-1');
    expect((sm.data as any).person).toBe('已隐藏');
    expect((sm.data as any).incomingTransfer.supplierName).toBe('已隐藏');

    const grn = agentGet(state, restrictedAgent, 'receipt', 'grn-1');
    expect((grn.data as any).location).toBe('已隐藏');
    expect((grn.data as any).materialDelivery.supplier).toBe('已隐藏');

    const stm = agentGet(state, restrictedAgent, 'stock_movement', 'stm-1');
    expect((stm.data as any).materialDelivery.supplier).toBe('已隐藏');

    const clm = agentGet(state, restrictedAgent, 'claim', 'clm-1');
    expect((clm.data as any).coordination.notices[0].supplierName).toBe('已隐藏');
    expect((clm.data as any).coordination.recoveries[0].supplierName).toBe('已隐藏');

    const supOnlyActor: TokenPayload = { userId: 'u-sup', roles: ['staff'], permissions: ['suppliers:read'] } as any;
    const supNoRel = agentGet(state, supOnlyActor, 'supplier', 'sup-1');
    expect(supNoRel.hold).toBeUndefined();
    const supQueryNoRel = agentQuery(state, supOnlyActor, { type: 'supplier' });
    expect((supQueryNoRel.results[0]?.summary as any)?.hold).toBeUndefined();
    expect((supQueryNoRel.results[0]?.summary as any)?.holdReason).toBeUndefined();
    const supWithRel = agentGet(state, { ...supOnlyActor, permissions: ['suppliers:read', 'relations:read'] } as any, 'supplier', 'sup-1');
    expect(supWithRel.hold).toMatchObject({ frozen: true, reason: '合规冻结' });
    const supQueryWithRel = agentQuery(state, { ...supOnlyActor, permissions: ['suppliers:read', 'relations:read'] } as any, { type: 'supplier' });
    expect((supQueryWithRel.results[0]?.summary as any)?.holdReason).toBe('合规冻结');
  });

  it('CA2-08: gates dailyBrief payables/receipts on invoices:read && vouchers:read, hides rebate receipts without sensitive:tax_base, and aligns offset cap constant', () => {
    const state = emptyState();
    state.payables = {
      bills: [],
      settlements: [],
      requests: [{ id: 'pr-1', code: 'PR-01', state: 'pending', amount: 500, currency: 'USD' } as any],
      payments: [],
      plans: [],
      allocations: [],
      deductions: [],
      reversals: [],
      prepaymentMoves: [],
    };
    state.exportRebate = {
      rates: [],
      claims: [{ id: 'rc-1', code: 'RB-1', state: 'received', receipts: [{ id: 'rr-1', receiptId: 'rec-tax', amount: 9000 }] } as any],
    };
    state.receipts = [
      { id: 'rec-tax', code: 'REC-TAX', currency: 'CNY', amount: 9000, remaining: 9000, payer: '税局' } as any,
    ];
    state.customers = [{ id: 'c-1', name: '秘密客户名' } as any];
    state.market.quotations = [
      { id: 'q-1', code: 'QT-01', customerId: 'c-1', status: 'Sent', validUntil: '2026-12-31', approval: { status: 'pending' } } as any,
    ];
    const ws: any = { id: 'ws-1', name: 'Demo', revision: 1, state };

    const noVoucherActor: TokenPayload = {
      userId: 'u-1',
      roles: ['staff'],
      permissions: ['invoices:read', 'quotations:read'],
    } as any;
    const briefNoVoucher = buildDailyBriefFacts(ws, noVoucherActor, '2026-12-30', 'zh-CN');
    expect(briefNoVoucher.facts.find(f => f.category === 'payments_pending')).toBeUndefined();
    expect(briefNoVoucher.facts.find(f => f.category === 'unmatched_receipts')).toBeUndefined();
    expect(JSON.stringify(briefNoVoucher.facts)).not.toContain('秘密客户名');

    const withVoucherNoTax: TokenPayload = {
      userId: 'u-2',
      roles: ['staff'],
      permissions: ['invoices:read', 'vouchers:read'],
    } as any;
    const briefNoTax = buildDailyBriefFacts(ws, withVoucherNoTax, '2026-12-30', 'zh-CN');
    expect(briefNoTax.facts.find(f => f.category === 'payments_pending')).toBeDefined();
    expect(briefNoTax.facts.find(f => f.category === 'unmatched_receipts')).toBeUndefined();
    expect(MAX_AGENT_QUERY_OFFSET).toBe(100_000);
  });

  it('CA2-09: enforces supplier relation hold/archive checks on new/changed supplier links in mistMarket, mistGarmentTrimTasks, and mistClaimInventory while exempting retained/disable', () => {
    const state = emptyState();
    state.market.suppliers = [
      { id: 'sup-hold', code: 'S-H', name: '冻结厂', status: 'active' } as any,
      { id: 'sup-arch', code: 'S-A', name: '归档厂', status: 'active' } as any,
    ];
    state.market.relations = [
      { id: 'r-h', supplierId: 'sup-hold', category: 'Supplier', name: '冻结厂', status: 'active', hold: { reason: '黑名单冻结', at: '2026-12-20', by: '管理员' } } as any,
      { id: 'r-a', supplierId: 'sup-arch', category: 'Supplier', name: '归档厂', status: 'archived' } as any,
    ];

    expect(() =>
      applyMarketCommand(
        state,
        {
          type: 'market.product.save',
          payload: { input: { name: '新面料', sku: 'FAB-01', category: '面料', unit: '米', currency: 'CNY', cost: '10', supplierCode: 'S-H', supplierId: 'sup-hold' } },
        } as any,
        makeCtx(),
      ),
    ).toThrow(/冻结/);

    state.devs = [
      { id: 'dev-1', code: 'DEV-01', name: '风衣', values: { domain: 'garment' }, trimTasks: [] } as any,
    ];
    expect(() =>
      applyGarmentTrimTask(
        state,
        {
          type: 'development.trimTask.save',
          payload: { devId: 'dev-1', name: '纽扣', category: 'buttons', supplierId: 'sup-arch', quantity: 100, unit: '粒' },
        } as any,
        makeCtx({ can: () => true }),
      ),
    ).toThrow(/归档/);

    expect(() =>
      applyClaimInventoryCommand(
        state,
        {
          type: 'fulfillment.claimInventory.warehouse.save',
          payload: { code: 'WH-H1', name: '冻结厂仓库', address: '苏州', custodian: 'supplier', supplierId: 'sup-hold', active: true },
        } as any,
        makeCtx(),
      ),
    ).toThrow(/冻结/);

    // Existing warehouse disabling is exempt from supplier hold/archive
    state.fulfillment.warehouses = [
      { id: 'ciw-1', code: 'CIW-1', name: '冻结厂旧仓', address: '苏州', custodian: 'supplier', supplierId: 'sup-hold', active: true, createdAt: '2026-12-01', updatedAt: '2026-12-01' },
    ];
    const disabled = applyClaimInventoryCommand(
      state,
      {
        type: 'fulfillment.claimInventory.warehouse.save',
        payload: { id: 'ciw-1', code: 'CIW-1', name: '冻结厂旧仓', address: '苏州', custodian: 'supplier', supplierId: 'sup-hold', active: false },
      } as any,
      makeCtx(),
    );
    expect(disabled.id).toBe('ciw-1');
    expect(state.fulfillment.warehouses[0].active).toBe(false);
  });

  it('CA2-10: leaves state unmutated when applyPayablesCommand, applyOpeningCommand, applyClaimInventoryCommand, or applyDevelopmentReferenceCommand rejects before mutation', () => {
    const s1 = emptyState();
    delete (s1 as any).payables;
    expect(() =>
      applyPayablesCommand(s1 as any, { type: 'payables.bill.create', payload: {} } as any, makeCtx()),
    ).toThrow();
    expect((s1 as any).payables).toBeUndefined();

    const s2 = emptyState();
    delete (s2 as any).payables;
    expect(() =>
      applyOpeningCommand(
        s2,
        { type: 'opening.payable.import', payload: { items: [{ supplier: '', amount: -10, currency: 'USD' }] } } as any,
        makeCtx(),
      ),
    ).toThrow();
    expect((s2 as any).payables).toBeUndefined();

    const s3 = emptyState();
    delete (s3.fulfillment as any).warehouses;
    expect(() =>
      applyClaimInventoryCommand(
        s3,
        { type: 'fulfillment.claimInventory.warehouse.save', payload: { code: '', name: '', address: '', active: true } } as any,
        makeCtx(),
      ),
    ).toThrow();
    expect((s3.fulfillment as any).warehouses).toBeUndefined();

    const s4 = emptyState();
    s4.devs = [{ id: 'dev-1', code: 'DEV-01', name: '大衣', values: { domain: 'garment' } } as any];
    expect(() =>
      applyDevelopmentReferenceCommand(
        s4,
        { type: 'development.reference.add', payload: { devId: 'dev-1', sampleId: 'missing-sample', purpose: '版型参考' } } as any,
        makeCtx(),
      ),
    ).toThrow();
    expect((s4.devs[0] as any).sampleReferences).toBeUndefined();
  });
});
