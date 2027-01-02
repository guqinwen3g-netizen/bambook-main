import { describe, expect, it, vi } from 'vitest';
import type { TokenPayload } from '../auth/service';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyMarketCommand } from '../shared/mistMarket';
import { createRelationServiceV2 } from '../relations/relationServiceV2';
import { createTeamShareService } from '../teams/teamShareService';
import { createExceptionService, EXCEPTION_STATUS } from '../exceptions/exceptionService';
import { authorizeSupplierSources, freshSupplierActor } from '../procurement/supplierContractAccess';
import { creditDocumentFileIds, restrictedSensitiveFiles } from './filePrivacy';
import { projectState } from './access';
import { agentGet } from './agentRead';
import { runQuoteCostAdvisor } from './quoteCostAdvisor';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

let seq = 0;
const makeCtx = (): MistContext => ({
  id: () => `ck2-${++seq}`,
  now: '2027-01-01T08:00:00Z',
  actorId: 'u-1',
  actorName: 'CK2Tester',
});

function makeActor(overrides: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: 'u-1',
    username: 'tester',
    roles: ['sales'],
    roleIds: ['role-sales'],
    departmentIds: ['d-1'],
    permissions: ['orders:read', 'qc:read', 'products:read', 'procurement:read', 'quotations:read', 'invoices:read', 'vouchers:read', 'aftersales:read', 'relations:read'],
    authorizationLoaded: true,
    companyId: 'co-1',
    ...overrides,
  };
}

function makeState(): MistState {
  const s = createMistState(makeCtx(), 'empty');
  s.customers = [
    { id: 'c1', code: 'C-01', name: 'SecretClientCorp', country: 'US', city: 'NY', currency: 'USD', status: 'active' } as any,
  ];
  s.market.suppliers = [
    { id: 's1', code: 'S-01', name: 'SecretMillCo', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', address: '绍兴柯桥保密工厂路88号', contacts: [] } as any,
  ];
  s.market.relations = [
    { id: 'rel-c1', name: 'SecretClientCorp', category: 'Customer', customerId: 'c1', status: 'active', aliases: [] } as any,
    { id: 'rel-s1', name: 'SecretMillCo', category: 'Supplier', supplierId: 's1', status: 'active', aliases: [] } as any,
  ];
  return s;
}

describe('Wave CK2 — Backend 0-DDL Security, Privacy, Bounded Queries & Quotation Hold Hardening (CK2-01..CK2-10)', () => {
  it('CK2-01: relationServiceV2 listRelations/getRelation enforce category scope isolation & bound teamDataGrant', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const count = vi.fn().mockResolvedValue(0);
    const findFirst = vi.fn().mockResolvedValue({ id: 'rel-sup', category: 'Supplier', ownerId: 'u-1', departmentId: 'd-1', salesRepIds: ['u-1'], deletedAt: null });
    const teamGrantFindMany = vi.fn().mockResolvedValue([]);
    const prisma: any = {
      relation: { findMany, count, findFirst },
      teamDataGrant: { findMany: teamGrantFindMany },
      teamMember: { findMany: vi.fn().mockResolvedValue([]) },
      dataScopeRule: { findMany: vi.fn().mockResolvedValue([]) },
      rolePermission: { findMany: vi.fn().mockResolvedValue([]) },
      userRole: { findMany: vi.fn().mockResolvedValue([]) },
      userPermissionOverrides: { findMany: vi.fn().mockResolvedValue([]) },
      companyMember: { findFirst: vi.fn().mockResolvedValue({ id: 'cm-1', company: { status: 'active' } }) },
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'u-1',
          status: 'active',
          primaryDeptId: 'd-1',
          primaryDepartment: { id: 'd-1', companyId: 'co-1' },
          roles: [{
            departmentId: 'd-1',
            department: { id: 'd-1', companyId: 'co-1' },
            role: { id: 'role-super-admin@co-1', permissions: [{ permission: { scope: 'relations:read' } }] },
          }],
        }),
        findMany: vi.fn().mockResolvedValue([]),
      },
      department: { findMany: vi.fn().mockResolvedValue([]) },
      creditLimit: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const svc = createRelationServiceV2(prisma);

    // No suppliers:read requesting Supplier category returns empty without DB query
    const noSupActor = makeActor({ permissions: ['relations:read'] });
    const rSupList = await runWithCompanyContext('co-1', () => svc.listRelations(noSupActor, { category: 'Supplier' }));
    expect(rSupList.ok).toBe(true);
    expect(rSupList.data?.items).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();

    // No suppliers:read fetching Supplier detail returns NOT_FOUND
    const rSupDetail = await runWithCompanyContext('co-1', () => svc.getRelation(noSupActor, 'rel-sup'));
    expect(rSupDetail.ok).toBe(false);
    expect(rSupDetail.error?.code).toBe('NOT_FOUND');

    // Part A A-04: No suppliers:read fetching Supplier team shares returns NOT_FOUND
    const rSupShares = await runWithCompanyContext('co-1', () => svc.getRelationTeamShares(noSupActor, 'rel-sup'));
    expect(rSupShares.ok).toBe(false);
    expect(rSupShares.error?.code).toBe('NOT_FOUND');

    // No relations:read & no suppliers:read returns empty
    const noBoth = makeActor({ permissions: ['orders:read'] });
    const rEmpty = await runWithCompanyContext('co-1', () => svc.listRelations(noBoth, {}));
    expect(rEmpty.ok).toBe(true);
    expect(rEmpty.data?.items).toEqual([]);

    // teamId query uses bounded ordered teamDataGrant.findMany
    await runWithCompanyContext('co-1', () => svc.listRelations(noSupActor, { teamId: 'team-1' }));
    expect(teamGrantFindMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ grantedAt: 'desc' }, { id: 'asc' }],
      take: 5001,
    }));
  });

  it('CK2-02: filePrivacy gates all credit printVersions regardless of bankAccount/swift & downloadCreditDocument guards agent/scopes', () => {
    const state = makeState();
    state.files = [{ id: 'f-cn', name: 'CN-001.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k1', createdAt: '2027-01-01T00:00:00Z' } as any];
    state.platform.credits = [{
      id: 'cn-1',
      code: 'CN-001',
      claimId: 'clm-1',
      dispositionId: 'd-1',
      customerId: 'c1',
      currency: 'USD',
      amount: 100,
      createdAt: '2027-01-01T00:00:00Z',
      printVersions: [{ id: 'pv-1', fileId: 'f-cn', fileName: 'CN-001.pdf', snapshot: { issuer: {} } }],
    } as any];
    expect(creditDocumentFileIds(state).has('f-cn')).toBe(true);

    const agentActor = makeActor({ permissions: ['*'], actorKind: 'agent' } as any);
    expect(restrictedSensitiveFiles(state, agentActor).has('f-cn')).toBe(true);

    const missingAftersales = makeActor({ permissions: ['relations:read', 'invoices:read'] });
    expect(restrictedSensitiveFiles(state, missingAftersales).has('f-cn')).toBe(true);

    const aftersalesNoRelHuman = makeActor({ permissions: ['aftersales:read'] });
    expect(restrictedSensitiveFiles(state, aftersalesNoRelHuman).has('f-cn')).toBe(true);

    const aftersalesHuman = makeActor({ permissions: ['aftersales:read', 'relations:read'] });
    expect(restrictedSensitiveFiles(state, aftersalesHuman).has('f-cn')).toBe(false);

    const repoSrc = readFileSync(resolve(process.cwd(), 'src/mist/repository.ts'), 'utf8');
    const dlIdx = repoSrc.indexOf('async downloadCreditDocument(');
    const dlSlice = repoSrc.slice(dlIdx, dlIdx + 700);
    expect(dlSlice).toContain('isAgentActor(prior)');
    expect(dlSlice).toContain("'aftersales:read'");
  });

  it('CK2-03 & CK2-04: access.ts & agentRead.ts redact supplier tokens in qcReports, qc_task, sample, purchase, rfq, fabric_sourcing & payables', () => {
    const state = makeState();
    state.fulfillment.qcTasks = [{
      id: 'qt-1', code: 'QC-1', kind: 'production', domain: 'fabric', factory: 'SecretMillCo', location: 'SecretMillCo 车间三楼',
      due: '2027-01-10', assignee: 'QC1', state: 'blocked', reportIds: ['qr-1'], source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1', productionId: 'p1' },
      businessConfirmation: { note: '已确认 secretmillco 整改方案' },
      businessContinued: { note: '继续跟踪 SECRETMILLCO 交期' },
      businessHistory: [{ confirmation: { note: '历史 SecretMillCo 备注' }, continued: { note: '历史复查 SecretMillCo' } }],
      dispositions: [{ id: 'd1', kind: 'rework', status: 'open', factory: 'AuxReworkMill', due: '2027-01-15', note: '通知 SecretMillCo 与 AuxReworkMill 返修', fileIds: [] }],
    } as any];
    state.fulfillment.qcReports = [{
      id: 'qr-1', taskId: 'qt-1', report: 'SecretMillCo 尾检报告', location: 'SecretMillCo 验货间', opinion: 'secretmillco 色差超标',
      summary: 'AuxReworkMill 摘要', note: 'SECRETMILLCO 备注',
      aql: { defects: 'SecretMillCo AQL 严重疵点' },
      garmentChecks: { note: 'secretmillco 检针包装异常' },
      fabricInspection: { lab: { shade: 'SecretMillCo 缸差', colourfastness: 'AuxReworkMill 干摩3级' } },
      sizeChecks: [{ point: '幅宽', evidence: 'SecretMillCo 抽检记录' }],
      defects: [{ location: 'SecretMillCo 卷头', note: 'SecretMillCo 污渍', description: 'SecretMillCo 织疵' }],
    } as any];
    state.fulfillment.samples = [{
      id: 'smp-1', code: 'SMP-1', name: '样布', location: 'SecretMillCo 样品架', note: 'secretmillco 寄来', unit: '米', available: 2,
      positions: [{ location: 'SECRETMILLCO 二号架', quantity: 2 }],
      materialPlan: [{ item: '坯布', remark: '来自 SecretMillCo 批次' }],
    } as any];
    state.fulfillment.purchases = [{
      id: 'po-1', code: 'PO-1', supplierId: 's1', supplier: 'SecretMillCo', note: 'SecretMillCo 交期备注',
      decision: { note: 'SecretMillCo 审批备注' }, cancellation: { reason: 'SecretMillCo 取消原因' },
      dueChanges: [{ reason: 'SecretMillCo 改期' }],
      offlineSend: { evidence: '发往 SecretMillCo 微信' }, supplierConfirmation: { evidence: 'SecretMillCo 回签' },
      amendments: [{ reason: 'SecretMillCo 改价', evidence: 'SecretMillCo 确认函', note: 'SecretMillCo 备注', decision: { note: '同意 SecretMillCo 变更' } }],
      revisionHistory: [{ note: '修订说明 SecretMillCo', evidence: '凭证 secretmillco', reason: '原因 SECRETMILLCO', snapshot: { supplier: 'SecretMillCo', note: 'SecretMillCo 历史备注' } }],
    } as any];
    state.rfqs = [{
      id: 'rfq-1', code: 'RFQ-1', supplierIds: ['s1'],
      quotes: [{ supplierId: 's1', supplier: 'SecretMillCo', supplierName: 'SecretMillCo', price: 10, note: 'SecretMillCo 报价含税' }],
      award: { supplierId: 's1', supplier: 'SecretMillCo', reason: '选用 SecretMillCo' },
    } as any];
    state.fabrics = [{
      id: 'fs-1', code: 'FS-1', supplier: 'SecretMillCo', answer: 'SecretMillCo 回复现货', sub: 'SecretMillCo 摘要',
      candidates: [{ supplierId: 's1', supplier: 'SecretMillCo', note: 'SecretMillCo 候选备注' }],
    } as any];
    state.payables.bills = [{
      id: 'bill-1', supplierId: 's1', supplier: 'SecretMillCo', note: 'SecretMillCo 发票备注', reason: 'SecretMillCo 原因',
      voided: { reason: '作废 secretmillco 账单' }, reversed: { reason: '冲回 SecretMillCo' },
      invoiceTypeHistory: [{ reason: '改票 SECRETMILLCO' }],
    } as any];
    state.payables.deductions = [{ id: 'ded-1', supplierId: 's1', supplier: 'SecretMillCo', note: '扣 SecretMillCo 质量款', reason: 'SecretMillCo 违约' } as any];

    const noSup = makeActor({ permissions: ['qc:read', 'products:read', 'procurement:read', 'invoices:read', 'vouchers:read', 'relations:read'] });
    const projected = projectState(state, noSup, () => createMistState(makeCtx(), 'empty'));
    const projQcJson = JSON.stringify({ tasks: projected.state.fulfillment.qcTasks, reports: projected.state.fulfillment.qcReports });
    expect(projQcJson).not.toMatch(/secretmillco|auxreworkmill/i);
    expect(JSON.stringify(projected.state.payables)).not.toMatch(/secretmillco/i);

    for (const [type, id] of [
      ['qc_task', 'qt-1'],
      ['qc_report', 'qr-1'],
      ['sample', 'smp-1'],
      ['purchase', 'po-1'],
      ['rfq', 'rfq-1'],
      ['fabric_sourcing', 'fs-1'],
      ['payable_bill', 'bill-1'],
      ['payable_deduction', 'ded-1'],
    ] as const) {
      const rec = agentGet(state, noSup, type as any, id);
      expect(JSON.stringify(rec), `type=${type}`).not.toMatch(/secretmillco|auxreworkmill/i);
    }
  });

  it('CK2-05: platform/route.ts enforces agent/ceiling/revocation guards in requirePlatformAdmin & unconditional tx checks in management-session', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/platform/route.ts'), 'utf8');
    const reqAdminSlice = src.slice(src.indexOf('async function requirePlatformAdmin'), src.indexOf('async function writeCompanyAudit'));
    expect(reqAdminSlice).toContain("actorKind === 'agent'");
    expect(reqAdminSlice).toContain('payload.permissionCeiling');
    expect(reqAdminSlice).toContain('isCurrentSessionRevoked');

    const settingsSrc = readFileSync(resolve(process.cwd(), 'src/platform/settings.ts'), 'utf8');
    const verifySlice = settingsSrc.slice(settingsSrc.indexOf('export async function verifyPlatformAdminInTx'), settingsSrc.indexOf('export async function isActivePlatformAdminInTx'));
    expect(verifySlice).toContain('isTokenRevoked(');
    expect(verifySlice).toContain('isCurrentSessionRevoked(');

    const mgmtSlice = src.slice(src.indexOf("router.post('/companies/:id/management-session'"), src.indexOf("router.post('/management-session/exit'"));
    expect(mgmtSlice).toContain('lockAndVerifyPlatformAdminInTx(');

    // Part A A-03: /management-session/exit also unconditionally verifies admin & revocation in tx before checking prior.platformCompany
    const exitIdx = src.indexOf("router.post('/management-session/exit'");
    const exitSlice = src.slice(exitIdx, exitIdx + 2200);
    expect(exitSlice).toContain('lockAndVerifyPlatformAdminInTx(');
    expect(exitSlice.indexOf('lockAndVerifyPlatformAdminInTx(')).toBeLessThan(exitSlice.indexOf('if (prior.platformCompany)'));
  });

  it('CK2-06: supplierContractAccess rejects agent/platformOnly/null ALS and caps authorizeSupplierSources ids <= 200', async () => {
    const tx: any = {};
    const agentPrior = makeActor({ permissions: ['*'], roles: ['admin'], actorKind: 'agent' } as any);
    await expect(freshSupplierActor(tx, agentPrior, 'config')).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    await expect(freshSupplierActor(tx, agentPrior, 'write')).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    const platformOnlyPrior = makeActor({ permissions: ['*'], roles: ['admin'], platformOnly: true } as any);
    await expect(freshSupplierActor(tx, platformOnlyPrior, 'write')).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    await expect(
      runWithCompanyContext(null, () => freshSupplierActor(tx, makeActor({ permissions: ['*'], roles: ['admin'], companyId: 'co-1' }), 'write')),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    const tooManyIds = Array.from({ length: 201 }, (_, i) => `line-${i}`);
    await expect(authorizeSupplierSources(tx, makeActor(), tooManyIds, { mode: 'write' })).rejects.toMatchObject({
      code: 'TOO_MANY_SOURCES',
      statusCode: 400,
    });

    // Part A A-07: source check for preserveAgentIdentity & write/approve empty companyId guard
    const scaSrc = readFileSync(resolve(process.cwd(), 'src/procurement/supplierContractAccess.ts'), 'utf8');
    expect(scaSrc).toContain('preserveAgentIdentity(');
    expect(scaSrc).toContain("(rawCtxCompanyId === null || mode === 'config' || mode === 'write' || mode === 'approve') && rawCtxCompanyId !== undefined && !current.companyId");
  });

  it('CK2-07: costingSnapshots & quoteCostAdvisor redact supplier names and block agent actors', async () => {
    const state = makeState();
    state.market.quotations = [{
      id: 'q-1', code: 'QT-1', customerId: 'c1', currency: 'USD', status: 'Draft', revision: 1,
      deliveryTerms: 'FOB', paymentTerms: 'TT', validUntil: '2027-06-01', season: 'SS27',
      lines: [{ id: 'ql-1', style: 'ST-1', name: '棉布', specification: 'SecretMillCo 40S', qty: '100', unit: '米', price: '10' }],
      costingSnapshots: [{
        id: 'cs-1', lineId: 'ql-1', actor: 'Mia', createdAt: '2027-01-01T00:00:00Z',
        supplier: { id: 's1', code: 'S-01', name: 'SecretMillCo' },
        files: [{ id: 'f1', name: 'SecretMillCo-quote.pdf' }],
        input: {
          mode: 'supplier', supplierId: 's1', basis: 'SecretMillCo 报单 8 元', sourceTerms: 'SecretMillCo 出厂价',
          strategyBasis: '对标 SecretMillCo', conversion: { currency: 'USD', unit: '米', rate: '7.2', unitFactor: '1', basis: 'SecretMillCo 汇率' },
          components: [{ kind: 'fabric', description: 'SecretMillCo 坯布', basis: 'SecretMillCo 核价' }],
        },
        result: { cost: '8', components: [{ kind: 'fabric', description: 'SecretMillCo 坯布', basis: 'SecretMillCo 核价', amount: '8' }] },
        target: { deliveryTerms: 'secretmillco FOB', paymentTerms: 'SECRETMILLCO TT', line: { name: 'SecretMillCo 定制款', specification: 'secretmillco 40S' } },
        historyEvidence: {
          reason: '参考 SecretMillCo 上季',
          source: {
            costing: { id: 'c0', basis: 'SecretMillCo 历史价' },
            line: { name: 'SECRETMILLCO 旧品名', specification: 'secretmillco 旧规格', skipped: { reason: '转由 SecretMillCo 报价' } },
            feedback: [{
              input: { evidence: 'SecretMillCo 反馈函', reasonDetail: 'secretmillco 涨价', lines: [{ conditions: 'SECRETMILLCO 交期' }] },
              target: { lines: [{ name: 'SecretMillCo 反馈品名', specification: 'secretmillco 反馈规格' }] },
            }],
          },
        },
      }],
    } as any];

    const noSup = makeActor({ permissions: ['quotations:read', 'quotations:write', 'pricing:read', 'sensitive:cost', 'sensitive:profit', 'ai:chat', 'relations:read'] });
    const proj = projectState(state, noSup, () => createMistState(makeCtx(), 'empty'));
    expect(JSON.stringify(proj.state.market.quotations[0].costingSnapshots)).not.toMatch(/secretmillco/i);

    const agentRec = agentGet(state, noSup, 'quotation', 'q-1');
    expect(Array.isArray((agentRec.data as any).costingSnapshots)).toBe(true);
    expect(JSON.stringify((agentRec.data as any).costingSnapshots)).not.toMatch(/secretmillco/i);

    const agentActor = makeActor({ permissions: ['*'], actorKind: 'agent' } as any);
    await expect(runQuoteCostAdvisor({
      workspace: { id: 'ws-1', ownerId: 'u-1', revision: 1, state } as any,
      actor: agentActor,
      body: {},
    })).rejects.toMatchObject({ status: 403 });
  });

  it('CK2-08: teamShareService blocks agent & unloaded auth in hasManagerRole/canManageTeam and bounds findMany queries', async () => {
    const relationFindMany = vi.fn().mockResolvedValue([{ id: 'r1' }]);
    const teamGrantFindMany = vi.fn().mockResolvedValue([]);
    const prisma: any = {
      team: { findUnique: vi.fn().mockResolvedValue({ id: 't1', deletedAt: null, status: 'active' }), findFirst: vi.fn().mockResolvedValue({ id: 't1' }) },
      teamMember: { findMany: vi.fn().mockResolvedValue([{ teamId: 't1' }]), findFirst: vi.fn().mockResolvedValue({ id: 'tm1' }) },
      teamDataGrant: { findMany: teamGrantFindMany },
      relation: { findMany: relationFindMany },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };
    const svc = createTeamShareService(prisma);

    const agentActor = makeActor({ permissions: ['*'], roles: ['admin'], actorKind: 'agent' } as any);
    expect(await svc.canManageTeam(agentActor, 't1')).toBe(false);

    const unloadedActor = makeActor({ permissions: [], roles: ['admin'], authorizationLoaded: false as any });
    expect(await svc.canManageTeam(unloadedActor, 't1')).toBe(false);

    const loadedNoManagerPerm = makeActor({ permissions: [], roles: ['manager'], authorizationLoaded: true, companyId: 'co-1' });
    expect(await svc.canManageTeam(loadedNoManagerPerm, 't1')).toBe(true); // teamMember leader mock returns true; check dissolveTeam for hasManagerRole
    const rDissolve = await svc.dissolveTeam(loadedNoManagerPerm, 't1');
    expect(rDissolve.ok).toBe(false);
    expect(rDissolve.error?.code).toBe('FORBIDDEN');

    await runWithCompanyContext('co-1', () => svc.resolveVisibleRelationIds(makeActor()));
    expect(relationFindMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: { id: 'asc' },
      take: 2000,
    }));
  });

  it('CK2-09: exceptionService enforces maxUses <= 100, files <= 50, consumptions < 200 and bounded ordered queries', async () => {
    const findManyApprovals = vi.fn().mockResolvedValue([]);
    const findManyMembers = vi.fn().mockResolvedValue([{ id: 'cm-1', userId: 'u-1' }]);
    const findManyExceptions = vi.fn().mockResolvedValue([]);
    const prisma: any = {
      companyMember: { findMany: findManyMembers },
      approvalRequest: { findMany: findManyApprovals },
      dr013ExceptionRequest: {
        findMany: findManyExceptions,
        findUnique: vi.fn().mockResolvedValue({
          id: 'exc-1',
          exceptionNumber: 'EXC-20270101-001',
          status: EXCEPTION_STATUS.REVIEWER_APPROVED,
          deletedAt: null,
          requesterId: 'u-1',
          attachments: {
            _scopeCompanyId: 'co-1',
            scope: {
              targetType: 'Order',
              targetId: 'o1',
              action: 'ship',
              validUntil: null,
              maxUses: 250,
              usedCount: 200,
              consumptions: Array.from({ length: 200 }, (_, i) => ({ consumedBy: 'u-1', consumedAt: `2027-01-01T00:00:${String(i % 60).padStart(2, '0')}Z` })),
              responsibleOwnerId: 'u-1',
            },
          },
        }),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'exc-1' }]),
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };
    const svc = createExceptionService({ prisma });

    const longReason = '这是一个超过三十个字的正式受控例外申请说明，用于验证核销次数上限与附件数量上限门禁。';
    const rUses = await svc.createExceptionRequest({
      exceptionCategory: 'credit_exemption',
      exceptionReason: longReason,
      riskMitigationPlan: '已安排回款担保与风险跟踪',
      targetType: 'Order',
      targetId: 'o1',
      action: 'ship',
      maxUses: 101,
      responsibleOwnerId: 'u-1',
      requesterId: 'u-1',
      companyId: 'co-1',
    });
    expect(rUses.ok).toBe(false);
    expect(rUses.error?.code).toBe('INVALID_MAX_USES');

    const rFiles = await svc.createExceptionRequest({
      exceptionCategory: 'credit_exemption',
      exceptionReason: longReason,
      riskMitigationPlan: '已安排回款担保与风险跟踪',
      targetType: 'Order',
      targetId: 'o1',
      action: 'ship',
      maxUses: 1,
      attachments: Array.from({ length: 51 }, (_, i) => `file-${i}`),
      responsibleOwnerId: 'u-1',
      requesterId: 'u-1',
      companyId: 'co-1',
    });
    expect(rFiles.ok).toBe(false);
    expect(rFiles.error?.code).toBe('INVALID_INPUT');

    const rCap = await svc.consumeException({
      exceptionId: 'exc-1',
      targetType: 'Order',
      targetId: 'o1',
      action: 'ship',
      consumedBy: 'u-1',
      companyId: 'co-1',
    });
    expect(rCap.ok).toBe(false);
    expect(rCap.error?.code).toBe('LIMIT_EXCEEDED');

    await svc.listExceptionsReadonly({ status: EXCEPTION_STATUS.PENDING, companyId: 'co-1' });
    expect(findManyApprovals).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ requesterId: { in: ['u-1'] } }),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 2001,
    }));

    await svc.syncFromApprovalDecision({ approvalRequestId: 'apr-1' });
    expect(findManyExceptions).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
    }));
  });

  it('CK2-10: mistMarket market.quotation.status blocks Accepted on archived or held customer while exempting Rejected/Expired', () => {
    const state = makeState();
    state.market.quotations = [{
      id: 'q-1', code: 'QT-1', customerId: 'c1', currency: 'USD', status: 'Sent', revision: 1,
      validUntil: '2027-06-01', lines: [{ id: 'ql-1', style: 'ST-1', name: '样衣', qty: '100', unit: '件', price: '10', amount: '1000' }],
    } as any];
    // Hold customer
    (state.market.relations[0] as any).hold = { status: 'paused', reason: '欠款逾期暂停', at: '2027-01-01T00:00:00Z', actor: '财务' };
    expect(() =>
      applyMarketCommand(state, { type: 'market.quotation.status', payload: { id: 'q-1', status: 'Accepted', evidence: '客户确认邮件' } } as any, makeCtx()),
    ).toThrow();

    // Archived customer also blocks Accepted
    delete (state.market.relations[0] as any).hold;
    state.market.relations[0].status = 'archived';
    expect(() =>
      applyMarketCommand(state, { type: 'market.quotation.status', payload: { id: 'q-1', status: 'Accepted', evidence: '客户确认邮件' } } as any, makeCtx()),
    ).toThrow('客户已停用');

    // Rejected remains exempt on archived customer
    const res = applyMarketCommand(state, { type: 'market.quotation.status', payload: { id: 'q-1', status: 'Rejected', evidence: '客户拒绝' } } as any, makeCtx());
    expect(res.id).toBe('q-1');
    expect(state.market.quotations[0].status).toBe('Rejected');
  });
});
